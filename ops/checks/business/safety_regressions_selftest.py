#!/usr/bin/env python3
"""安全与可观测性收尾自检：演练不吞真实预警、指标可见、内嵌目标解析复检。

## 三个问题

1. **演练指纹污染真实去重表（最严重）**

   ``try_fire_simulated_alert`` 用 ``家庭坐标 + 0.15°``（约 20km）、震级固定 6.0，
   然后走**完整**的去重链路。跨源指纹的判定是「150km / 10 分钟 / 震级差 ≤0.5」——
   演练正好落在这个窗口的正中央。于是：点一次演练，之后 10 分钟内附近任何震级相近的
   **真实地震都会被判「跨源去重」而静默丢弃**。
   这不是「演练不准」，是「演练关掉了真实预警」。

2. **``notify_state_failed`` 采集了但不输出**

   ``service.py`` 每失败一次就 ``record_ha_counter('notify_state_failed')``，但
   ``/metrics`` 只遍历 ``HA_COUNTER_NAMES`` 白名单，名字不在里面 → 这条链路唯一的
   机器可读信号**永远是空的**。而它的故障表现是「界面显示已连接，状态再也不刷新」。

3. **``.local`` 主机名没有解析后复检**

   ``is_lan_origin`` 只拦字面量 ``127.0.0.1`` / ``localhost``，``nas.local`` 直接放行。
   而 ``.local`` 的答案是 mDNS 给的，网内任意设备都能伪造 → 反代可被指向
   ``127.0.0.1:8801``（本应用自己）或只监听回环的管理接口。

用法：
    node ops/lib/py.mjs ops/checks/business/safety_regressions_selftest.py
"""

from __future__ import annotations

import sys

from _selftest_support import check, ensure_repo_on_path, report

ensure_repo_on_path()

import logging

# 本自检刻意触发「解析到本机」的拒绝路径，保留 WARNING 会淹没门禁输出。
logging.getLogger("homeos.system.embed_proxy").setLevel(logging.CRITICAL)

from homeos.backend.src.domains.earthquake.eval_parts import (
    _is_simulation_eew,
    evaluate_eew_for_alert,
)
from homeos.backend.src.domains.earthquake.types import (
    EarthquakeRuntimeConfig,
    EewDedupeState,
    EewRawMessage,
)
from homeos.backend.src.platform.core.http.embed_proxy_util import (
    host_is_ip_literal,
    resolves_to_local_machine,
)
from homeos.backend.src.platform.core.runtime.observability import (
    HA_COUNTER_NAMES,
    _ha_counter_metric_lines,
)

CFG = EarthquakeRuntimeConfig(
    home_lat=43.86,
    home_lon=87.49,
    min_magnitude=3.0,
    max_distance=500,
    min_local_intensity=1.0,
)
BASE_T = 1_700_000_000_000.0
EMPTY = EewDedupeState(activeEventId=None, lastMagnitude=0, recent=[])


def _eew(event_id: str, source: str, *, lat: float, lon: float, magnitude: float, at: float) -> EewRawMessage:
    return EewRawMessage(
        type="eew",
        source=source,
        event_id=event_id,
        report_id=1,
        origin_time=at,
        latitude=lat,
        longitude=lon,
        magnitude=magnitude,
        depth=10,
        epicenter="test",
    )


def _drill(at: float = BASE_T) -> EewRawMessage:
    """与 ``try_fire_simulated_alert`` 同参数：家庭坐标 +0.15°、M6.0。"""
    return _eew(f"test_{int(at)}", "test", lat=CFG.home_lat + 0.15, lon=CFG.home_lon + 0.15, magnitude=6.0, at=at)


def _real(at: float, *, magnitude: float = 6.2, offset: float = 0.2) -> EewRawMessage:
    """演练窗口内（150km / 10 分钟 / M±0.5）的真实地震。"""
    return _eew("cenc_20261130", "cenc_eew", lat=CFG.home_lat + offset, lon=CFG.home_lon + offset, magnitude=magnitude, at=at)


# ── 1. 演练与真实去重隔离 ─────────────────────────────────────────────


def test_simulation_detection() -> None:
    check("test_ 前缀被识别为演练", _is_simulation_eew(_drill()))
    check("source=test 被识别为演练", _is_simulation_eew(_eew("abc", "test", lat=1, lon=1, magnitude=6, at=1)))
    check("普通事件不是演练", not _is_simulation_eew(_real(BASE_T)))


def test_drill_never_pollutes_dedupe() -> None:
    """核心回归：演练不得写指纹、不得改 activeEventId。"""
    result = evaluate_eew_for_alert(_drill(), CFG, EMPTY)
    check("演练本身必须触发", result["kind"] == "alert")
    next_dedupe = result["nextDedupe"]
    check("演练不写入任何指纹", list(next_dedupe.recent) == [])
    check("演练不改 activeEventId", next_dedupe.activeEventId is None)
    check("演练不改 lastMagnitude", next_dedupe.lastMagnitude == 0)


def test_real_quake_after_drill_still_alerts() -> None:
    """演练之后 5 分钟、约 25km、M6.2 的真实地震：曾经被静默吞掉。"""
    drill_result = evaluate_eew_for_alert(_drill(), CFG, EMPTY)
    real = _real(BASE_T + 300_000)
    result = evaluate_eew_for_alert(real, CFG, drill_result["nextDedupe"])
    check("演练后真实地震仍然预警", result["kind"] == "alert", str(result.get("message")))


def test_real_dedupe_still_works() -> None:
    """隔离不能顺手把真实去重关掉。"""
    first = evaluate_eew_for_alert(_real(BASE_T), CFG, EMPTY)
    check("首个真实事件触发", first["kind"] == "alert")
    # 同一事件、震级未升（下调）→ 抑制
    again = _eew("cenc_20261130", "sc_eew", lat=CFG.home_lat, lon=CFG.home_lon, magnitude=6.1, at=BASE_T + 1000)
    second = evaluate_eew_for_alert(again, CFG, first["nextDedupe"])
    check("同事件震级未升仍被抑制", second["kind"] == "suppress_duplicate")
    # 跨源另一事件、时空相近 → 抑制
    other = _eew("sc_other", "sc_eew", lat=CFG.home_lat + 0.3, lon=CFG.home_lon + 0.3, magnitude=6.1, at=BASE_T + 5000)
    third = evaluate_eew_for_alert(other, CFG, first["nextDedupe"])
    check("跨源时空相近仍被抑制", third["kind"] == "suppress_duplicate")


# ── 2. 指标可见性 ─────────────────────────────────────────────────────


def test_notify_state_failed_is_exported() -> None:
    check("notify_state_failed 在白名单里", "notify_state_failed" in HA_COUNTER_NAMES)
    lines = _ha_counter_metric_lines({"notify_state_failed": 7})
    exported = [line for line in lines if "notify_state_failed" in line]
    check("指标行确实产出", len(exported) == 1, str(exported))
    check("指标名与期望一致", exported[0].startswith('homeos_ha_events_total{event="notify_state_failed"}'))


def test_every_recorded_counter_is_exported() -> None:
    """不变量：代码里 record 的每个计数名都必须在白名单里，否则采集等于没做。"""
    import re
    from pathlib import Path

    repo = Path(__file__).resolve().parents[3]
    recorded: set[str] = set()
    pattern = re.compile(r"record_ha_counter\(\s*['\"]([a-z0-9_]+)['\"]")
    for path in repo.glob("homeos/backend/src/**/*.py"):
        if "__pycache__" in str(path):
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeError):
            continue
        recorded.update(pattern.findall(text))
    check("扫描到至少若干计数名", len(recorded) >= 5, str(sorted(recorded)))
    missing = sorted(name for name in recorded if name not in HA_COUNTER_NAMES)
    check("所有 record 的计数都在 /metrics 白名单里", missing == [], str(missing))


# ── 3. 内嵌目标解析复检 ───────────────────────────────────────────────


def test_host_literal_detection() -> None:
    check("IPv4 字面量被识别", host_is_ip_literal("192.168.1.5"))
    check("IPv6 字面量被识别", host_is_ip_literal("[::1]"))
    check("主机名不是字面量", not host_is_ip_literal("nas.local"))


def test_loopback_resolution_detected() -> None:
    """``.local`` 可被 mDNS 指向 127.0.0.1 —— 必须按解析结果判定，而不是看字符串。"""
    check("localhost 判定为本机", resolves_to_local_machine("localhost", 80) is True)
    check("127.0.0.1 判定为本机", resolves_to_local_machine("127.0.0.1", 80) is True)


def test_unresolvable_host_is_not_blocked() -> None:
    """解析失败必须放行：判不了的时候也连不上，卡死用户只会让功能不可用。"""
    check("不可解析主机返回 None", resolves_to_local_machine("definitely-not-a-real-host.invalid", 80) is None)


def test_guard_rejects_localhost_target() -> None:
    """端到端：``_guard_loopback_target`` 对解析到本机的主机名抛 400。"""
    import asyncio

    from homeos.backend.src.domains.system.embed_proxy import EmbedProxyService

    service = EmbedProxyService(ui_config=None)
    rejected = False
    try:
        asyncio.run(service._guard_loopback_target("http://localhost:8801"))
    except Exception as error:  # 只看状态码
        rejected = getattr(error, "status_code", None) == 400
    check("localhost 目标被拒绝", rejected)

    # IP 字面量与不可解析主机名不受影响（不解析就不拦）
    asyncio.run(service._guard_loopback_target("http://192.168.1.5:8123"))
    check("局域网 IP 字面量放行", True)
    asyncio.run(service._guard_loopback_target("http://unresolvable.invalid:80"))
    check("不可解析主机名放行", True)


def main() -> int:
    test_simulation_detection()
    test_drill_never_pollutes_dedupe()
    test_real_quake_after_drill_still_alerts()
    test_real_dedupe_still_works()
    test_notify_state_failed_is_exported()
    test_every_recorded_counter_is_exported()
    test_host_literal_detection()
    test_loopback_resolution_detected()
    test_unresolvable_host_is_not_blocked()
    test_guard_rejects_localhost_target()
    report("安全与可观测性收尾")
    return 0


if __name__ == "__main__":
    sys.exit(main())
