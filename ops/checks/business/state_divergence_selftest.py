#!/usr/bin/env python3
"""状态模型漂移度量自检：只报**真差异**，传播窗口与订阅缺口都不算。

## 背景

``StateHub``（对外读模型）与 ``StateStore``（L1 基线）本该满足 ``Hub ⊆ L1``，
偏离有三种，性质完全不同 —— 混在一起报会让告警失效：

| 现象 | 含义 | 该不该告警 |
|---|---|---|
| Hub 有、L1 无 | 实体只写进 Hub 没进基线 | **该** |
| 两边 state 不同，Hub 更新更晚 | 事件已到、L1 等批处理（16ms/4ms 批） | 不该 |
| 两边 state 不同，Hub 不更新 | 两边应用了不同事件 | **该** |
| L1 有、Hub 无 | Hub 只订阅 watched，预期内 | 不该（只作趋势量） |

实测症状：修好判据前 ``stateMismatch: 9`` 全是 ``sensor.fnnas_cpu_*`` 这类每秒
都在变的传感器 —— 每次采样几乎必然撞上传播窗口。代价是每次快照刷一条 WARNING，
且 ``/metrics`` 的 ``state_divergence_state_mismatch`` 永久非零。

本自检钉住四个判定，外加一条「宁可多报不可漏报」的兜底：时间戳缺失时按真差异算。

用法：
    node ops/lib/py.mjs ops/checks/business/state_divergence_selftest.py
"""

from __future__ import annotations

import sys

from _selftest_harness import check, ensure_repo_on_path, report

ensure_repo_on_path()

from homeos.backend.src.realtime.state_divergence import (
    compare_state_models,
    record_divergence,
)

T0 = '2026-11-30T10:00:00Z'
T5 = '2026-11-30T10:00:05Z'
T_M1 = '2026-11-30T09:59:00Z'


def _l1(**entities: tuple[str, str]) -> list[dict]:
    """``_l1(entity_id=(state, last_updated))`` → ``get_all()`` 形状。"""
    return [
        {'entity_id': entity_id, 'state': state, 'last_updated': updated}
        for entity_id, (state, updated) in entities.items()
    ]


def test_identical_models_are_clean() -> None:
    l1 = _l1(**{'light.a': ('on', T0), 'switch.b': ('off', T0)})
    hub = {'light.a': 'on', 'switch.b': 'off'}
    result = compare_state_models(hub, l1)
    check('完全一致时 total 为 0', result.total == 0)
    check('完全一致时三类计数都为 0',
          result.missing_in_l1_count == result.state_mismatch_count == result.pending_apply_count == 0)
    check('hubCount / l1Count 反映实际条数', (result.hub_count, result.l1_count) == (2, 2))


def test_missing_in_l1_is_real_divergence() -> None:
    """Hub 是 L1 的子集：多出来只能是「事件进了 Hub 没进基线」，正是要抓的事故。"""
    l1 = _l1(**{'light.a': ('on', T0)})
    hub = {'light.a': 'on', 'switch.ghost': 'off'}
    result = compare_state_models(hub, l1)
    check('Hub 独有的实体计入 missingInL1', result.missing_in_l1 == ['switch.ghost'])
    check('missingInL1 计入 total', result.total == 1)


def test_propagation_window_is_not_divergence() -> None:
    """核心回归：Hub 更新更晚 = 事件已到、L1 还没轮到批处理。"""
    l1 = _l1(**{'sensor.fnnas_cpu': ('42', T0)})
    hub = {'sensor.fnnas_cpu': '43'}
    result = compare_state_models(hub, l1, {'sensor.fnnas_cpu': T5})
    check('更新更晚不算 stateMismatch', result.state_mismatch_count == 0)
    check('单独计入 pendingApply', result.pending_apply == ['sensor.fnnas_cpu'])
    check('pendingApply 不计入 total', result.total == 0)
    # 指标也不能被它抬高：record_divergence 只认两个真差异计数
    before = dict(result.__dict__)
    record_divergence(result)
    check('记账不改变报告', result.__dict__ == before)


def test_stale_hub_is_real_divergence() -> None:
    """Hub 更新**早于** L1：L1 应用了 Hub 没应用的事件，是真差异，不能被宽容掉。"""
    l1 = _l1(**{'sensor.x': ('new', T5)})
    hub = {'sensor.x': 'old'}
    result = compare_state_models(hub, l1, {'sensor.x': T0})
    check('Hub 更新更早计入 stateMismatch', result.state_mismatch_count == 1)
    check('不被误判为传播窗口', result.pending_apply_count == 0)
    check('计入 total', result.total == 1)


def test_equal_timestamps_are_real_divergence() -> None:
    """同一时刻却不同 state：两边应用了不同事件（顺序反了或漏了一次）。"""
    l1 = _l1(**{'sensor.y': ('a', T0)})
    hub = {'sensor.y': 'b'}
    result = compare_state_models(hub, l1, {'sensor.y': T0})
    check('时间相同仍是真差异', result.state_mismatch_count == 1)
    check('时间相同不进传播窗口', result.pending_apply_count == 0)


def test_subset_gap_is_expected() -> None:
    """L1 收全量、Hub 只收 watched：这个差距是设计，不是缺陷。"""
    l1 = _l1(**{'light.a': ('on', T0), 'sensor.hidden': ('1', T0), 'update.core': ('off', T0)})
    hub = {'light.a': 'on'}
    result = compare_state_models(hub, l1)
    check('L1 独有的实体计入 hubSubsetGap', result.hub_subset_gap_count == 2)
    check('hubSubsetGap 不计入 total', result.total == 0)


def test_missing_timestamps_fail_loud() -> None:
    """时间戳缺失时判不了先后，必须按真差异报 —— 诊断工具宁多报不漏报。"""
    l1 = [
        {'entity_id': 'sensor.no_ts', 'state': 'old'},
        {'entity_id': 'sensor.bad_ts', 'state': 'old', 'last_updated': 'not-a-date'},
    ]
    hub = {'sensor.no_ts': 'new', 'sensor.bad_ts': 'new'}
    # 只有 Hub 侧给了时间戳，L1 侧缺失
    result = compare_state_models(hub, l1, {'sensor.no_ts': T5, 'sensor.bad_ts': T5})
    check('L1 时间戳缺失时按真差异报', result.state_mismatch_count == 2)
    check('缺失时不误判为传播窗口', result.pending_apply_count == 0)

    # 两侧都缺失（不传 hub_updates）也一样
    legacy = compare_state_models(hub, l1)
    check('不传 hub_updates 时保持旧行为', legacy.state_mismatch_count == 2)


def test_report_payload_shape() -> None:
    """日志 / 面板字段名是契约：改名会让既有排障文档失效。"""
    l1 = _l1(**{'light.a': ('on', T0), 'sensor.p': ('1', T0)})
    hub = {'light.a': 'off', 'sensor.p': '2'}
    result = compare_state_models(hub, l1, {'light.a': T0, 'sensor.p': T5})
    payload = result.as_dict()
    for key in ('hubCount', 'l1Count', 'missingInL1', 'hubSubsetGap', 'stateMismatch', 'pendingApply', 'total'):
        check(f'payload 含 {key}', key in payload)
    check('payload 的 total 与属性一致', payload['total'] == result.total)
    check('samples 也带 pendingApply', 'pendingApply' in payload['samples'])
    check('样本被 SAMPLE_LIMIT 截断', len(payload['samples']['stateMismatch']) <= 10)


def test_hub_projection_carries_updates() -> None:
    """Hub 侧必须能给出 last_updated，否则上面的判定永远退化成「全是真差异」。"""
    import asyncio
    import inspect

    from homeos.backend.src.domains.ha.integration.state_hub import StateHub

    method = getattr(StateHub, 'state_pairs_with_updates', None)
    check('StateHub 提供带时间戳的投影', method is not None)
    check('它是异步方法（与 state_pairs 同构）', inspect.iscoroutinefunction(method))

    # 真实替换一份状态，确认两个字典都覆盖同一批实体
    hub = StateHub()
    asyncio.run(
        hub.replace(
            [
                {'entity_id': 'light.a', 'state': 'on', 'last_updated': T0},
                {'entity_id': 'sensor.b', 'state': '7', 'last_changed': T5},
            ]
        )
    )
    states, updates = asyncio.run(hub.state_pairs_with_updates())
    check('状态投影覆盖全部实体', set(states) == {'light.a', 'sensor.b'})
    check('时间戳投影覆盖同一批实体', set(updates) == set(states))
    check('last_updated 原样透出', updates['light.a'] == T0)
    check('缺失 last_updated 时回退 last_changed', updates['sensor.b'] == T5)
    check('两者对得上', states['light.a'] == 'on' and states['sensor.b'] == '7')


def test_sync_once_replaces_hub_before_l1_snapshot() -> None:
    """漂移采样挂在 L1 ``set_all`` 之后：Hub 必须先 ``replace``，否则 fnnas 类传感器刷假阳性。"""
    from pathlib import Path

    source = Path(__file__).resolve().parents[3] / 'homeos/backend/src/domains/ha/integration/service_sync.py'
    text = source.read_text(encoding='utf-8')
    # 只看 sync_once 里对账那段，避免命中其它 replace / notify。
    start = text.find('async def sync_once')
    check('能定位 sync_once', start >= 0)
    body = text[start : text.find('\n    def _load_connection', start)]
    replace_at = body.find('await self.state_hub.replace(')
    notify_at = body.find('await self._notify_state(\n                        "initial"')
    if notify_at < 0:
        notify_at = body.find("await self._notify_state(\n                        'initial'")
    check('sync_once 里有 Hub.replace', replace_at >= 0)
    check('sync_once 里有 initial notify', notify_at >= 0)
    check('Hub.replace 在 initial notify 之前', 0 <= replace_at < notify_at)


def main() -> int:
    test_identical_models_are_clean()
    test_missing_in_l1_is_real_divergence()
    test_propagation_window_is_not_divergence()
    test_stale_hub_is_real_divergence()
    test_equal_timestamps_are_real_divergence()
    test_subset_gap_is_expected()
    test_missing_timestamps_fail_loud()
    test_report_payload_shape()
    test_hub_projection_carries_updates()
    test_sync_once_replaces_hub_before_l1_snapshot()
    report('状态模型漂移')
    return 0


if __name__ == '__main__':
    sys.exit(main())
