#!/usr/bin/env python3
"""告警生命周期、规则字段归一与 EEW 去重自检。

覆盖三条 P1：

1. ``due_escalations`` 在**收集时就**置 ``escalated`` —— 推送抛错或投递失败后这条告警
   永远不会再补发，而界面已经显示「已升级」。
2. ``update_rule`` 把 ``entityId: ""`` 原样写入 —— ``_rule_row`` 因 falsy 省略该键，
   ``evaluate_rules`` 就把它当成「匹配所有实体」。
3. EEW 同事件用 ``abs(震级差)`` 判升级 —— 震级**下调**也会再触发一次全屏预警。
"""

from __future__ import annotations

import sys
import time
from pathlib import Path
from types import SimpleNamespace
from typing import Any

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from homeos.backend.src.domains.alerts.lifecycle import AlertLifecycle
from homeos.backend.src.domains.earthquake.eval_parts import evaluate_eew_for_alert
from homeos.backend.src.domains.earthquake.types import (
    EarthquakeRuntimeConfig,
    EewDedupeState,
    EewRawMessage,
)
from homeos.backend.src.domains.notification.pipeline import _RULE_FIELD_APPLIERS

CHECKS: list[str] = []


def check(name: str, condition: bool, detail: str = "") -> None:
    if not condition:
        raise AssertionError(f"{name} 失败{('：' + detail) if detail else ''}")
    CHECKS.append(name)


def lifecycle_with_alert(*, age_seconds: float = 600.0) -> tuple[AlertLifecycle, Any]:
    lifecycle = AlertLifecycle()
    alert = lifecycle.open_alert(
        rule_key="rule-1",
        entity_id="binary_sensor.door",
        level="warn",
        message="门开太久",
        channels=["in_app"],
        title="门口",
    )
    alert.triggered_at = time.monotonic() - age_seconds
    return lifecycle, alert


def test_escalation_not_marked_until_delivered() -> None:
    lifecycle, _alert = lifecycle_with_alert()
    due = lifecycle.due_escalations({"rule-1": 1.0})
    check("到期告警被收集", len(due) == 1, str(len(due)))
    check("收集阶段不打标（推送可能失败）", due[0].escalated is False)
    check("对外视图也显示未升级", lifecycle.snapshot()[0]["escalated"] is False)

    # 模拟推送失败：不调用 mark_escalated，下一轮必须仍能取到。
    again = lifecycle.due_escalations({"rule-1": 1.0})
    check("投递失败后仍会再次到期", len(again) == 1, str(len(again)))

    lifecycle.mark_escalated(again[0])
    check("成功投递后才标记已升级", lifecycle.snapshot()[0]["escalated"] is True)
    check("标记后不再重复升级", lifecycle.due_escalations({"rule-1": 1.0}) == [])


def test_escalation_mark_ignores_resolved_alert() -> None:
    lifecycle, alert = lifecycle_with_alert()
    due = lifecycle.due_escalations({"rule-1": 1.0})
    lifecycle.resolve(alert.edge_key)  # 推送期间告警恢复
    lifecycle.mark_escalated(due[0])  # 不应抛错，也不应复活
    check("推送期间已恢复时不复活告警", len(lifecycle) == 0, str(len(lifecycle)))


def test_escalation_skips_acknowledged_and_disabled() -> None:
    lifecycle, alert = lifecycle_with_alert()
    check("关闭升级的规则不收集", lifecycle.due_escalations({"rule-1": 0}) == [])
    lifecycle.acknowledge("rule-1", "binary_sensor.door")
    check("已确认的告警不升级", lifecycle.due_escalations({"rule-1": 1.0}) == [])
    check("确认标记生效", lifecycle.snapshot()[0]["acknowledged"] is True)
    _ = alert


def test_rule_entity_id_normalized() -> None:
    apply = _RULE_FIELD_APPLIERS["entityId"]
    row = SimpleNamespace(entity_id="sensor.old")
    apply(row, "")
    check("空串归一成 None", row.entity_id is None, repr(row.entity_id))
    apply(row, "  ")
    check("纯空白归一成 None", row.entity_id is None, repr(row.entity_id))
    apply(row, " sensor.kitchen ")
    check("正常值去空白", row.entity_id == "sensor.kitchen", repr(row.entity_id))
    apply(row, None)
    check("显式 None 保持 None", row.entity_id is None, repr(row.entity_id))


def eew(event_id: str, magnitude: float, *, origin: float = 1_700_000_000_000.0) -> EewRawMessage:
    return EewRawMessage(
        event_id=event_id,
        origin_time=origin,
        latitude=30.0,
        longitude=104.0,
        magnitude=magnitude,
    )


def cfg() -> EarthquakeRuntimeConfig:
    return EarthquakeRuntimeConfig(
        enabled=True,
        home_lat=30.5,
        home_lon=104.5,
        max_distance=500,
        min_magnitude=3,
        min_local_intensity=1,
    )


def test_eew_magnitude_downgrade_is_suppressed() -> None:
    dedupe = EewDedupeState(activeEventId="evt-1", lastMagnitude=5.6)
    result = evaluate_eew_for_alert(eew("evt-1", 4.9), cfg(), dedupe)
    check("同事件震级下调被抑制", result["kind"] == "suppress_duplicate", str(result))


def test_eew_magnitude_upgrade_alerts() -> None:
    dedupe = EewDedupeState(activeEventId="evt-1", lastMagnitude=4.9)
    result = evaluate_eew_for_alert(eew("evt-1", 5.6), cfg(), dedupe)
    check("同事件震级上调重新预警", result["kind"] == "alert", str(result))
    check("日志说明是升级", "重新触发预警" in str(result.get("message")), str(result.get("message")))
    check("去重状态推进到新震级", result["nextDedupe"].lastMagnitude == 5.6)


def test_eew_small_change_is_suppressed() -> None:
    dedupe = EewDedupeState(activeEventId="evt-1", lastMagnitude=5.0)
    check("小幅上调（≤0.5）仍抑制", evaluate_eew_for_alert(eew("evt-1", 5.3), cfg(), dedupe)["kind"] == "suppress_duplicate")
    check("小幅下调仍抑制", evaluate_eew_for_alert(eew("evt-1", 4.7), cfg(), dedupe)["kind"] == "suppress_duplicate")


def main() -> int:
    test_escalation_not_marked_until_delivered()
    test_escalation_mark_ignores_resolved_alert()
    test_escalation_skips_acknowledged_and_disabled()
    test_rule_entity_id_normalized()
    test_eew_magnitude_downgrade_is_suppressed()
    test_eew_magnitude_upgrade_alerts()
    test_eew_small_change_is_suppressed()
    print(f"告警生命周期与 EEW 去重自检通过：{len(CHECKS)} 项")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
