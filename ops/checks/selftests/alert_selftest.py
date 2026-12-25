#!/usr/bin/env python3
"""alert_escalation、alert_rule_timing 的业务自检（合并模块）。

由 2 个原 *_selftest.py 合并而来：alert_escalation, alert_rule_timing。

合并方式是「整文件包成函数」：每个原自检成为 _<name>()，main() 依次调用，
断言内容一字未改。失败语义保持不变（第一个失败仍立即抛出），只是失败粒度
从「单个原文件」变为「本模块」。
"""

from __future__ import annotations

from ops.checks.selftests._selftest_harness import report


def _alert_escalation() -> None:
    """告警生命周期、规则字段归一与 EEW 去重自检。

    覆盖三条 P1：

    1. ``due_escalations`` 在**收集时就**置 ``escalated`` —— 推送抛错或投递失败后这条告警
       永远不会再补发，而界面已经显示「已升级」。
    2. ``update_rule`` 把 ``entityId: ""`` 原样写入 —— ``_rule_row`` 因 falsy 省略该键，
       ``evaluate_rules`` 就把它当成「匹配所有实体」。
    3. EEW 同事件用 ``abs(震级差)`` 判升级 —— 震级**下调**也会再触发一次全屏预警。
    """


    import time
    from types import SimpleNamespace
    from typing import Any

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.earthquake.eew_eval import evaluate_eew_for_alert
    from homeos.backend.api.modules.earthquake.types import (
        EarthquakeRuntimeConfig,
        EewDedupeState,
        EewRawMessage,
    )
    from homeos.backend.api.modules.notifications.pipeline import _RULE_FIELD_APPLIERS
    from homeos.backend.api.modules.security.alerts.lifecycle import AlertLifecycle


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
        report("告警生命周期与 EEW 去重")
        return 0
    main()


def _alert_rule_timing() -> None:
    """告警规则时序自检：``forSeconds`` 与 ``clearDelaySeconds`` 必须靠定时器收尾。

    ## 为什么需要它

    规则评估只发生在「实体状态变化」时。正常传感器只发两次状态（``on`` → ``off``），因此：

    - ``forSeconds``（持续 N 秒才报）：``on`` 之后没有后一次事件，只靠事件驱动就等不到那次评估，
      「门开 5 分钟」「燃气持续 5 分钟」这类规则实际上从不触发；
    - ``clearDelaySeconds``（回落去抖）：解锁只在「再一次不成立事件」里做，``off`` 之后没有
      后一次事件，锁存永远不放，下一次 ``on`` 被当成「还在告警中」永久跳过 —— 第二条
      燃气 / CO / 烟雾事件永远不会通知。

    两条都是静默的安全回归（不报错、不告警），只能靠自检钉住。
    """


    import asyncio
    from typing import Any, cast

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.notifications.pipeline import NotificationRulesHelper

    ENTITY = "binary_sensor.gas_kitchen"


    class Recorder:
        """记录 ``notify`` 调用（返回 True 表示投递成功）。"""

        def __init__(self) -> None:
            self.calls: list[tuple] = []

        async def __call__(self, level, message, kind, entity_id, meta=None) -> bool:
            self.calls.append((level, message, kind, entity_id, meta))
            return True

        def alerts(self) -> list[tuple]:
            """只数真实告警（排除「已恢复」这类 info 通知）。"""
            return [call for call in self.calls if call[0] != "info"]


    def build(*, for_seconds: float = 0, clear_delay: float = 0) -> tuple[NotificationRulesHelper, Recorder]:
        recorder = Recorder()
        helper = NotificationRulesHelper(
            session_factory=lambda: None,
            # 只实现 ``get`` 的假索引：cast 一次，避免构造签名被当成真实类型校验。
            alert_rule_watch_index=cast(Any, type("Idx", (), {"get": lambda self, _e: None})()),
            is_dnd_active=lambda: False,
            is_alert_bypass_dnd=lambda: False,
            is_in_cooldown=lambda _key: False,
            set_cooldown=lambda _key, _minutes: None,
            notify=recorder,
        )
        helper.rules_cache = [
            {
                "id": "rule-gas",
                "name": "燃气",
                "entityId": ENTITY,
                "condition": "== on",
                "level": "danger",
                "forSeconds": for_seconds,
                "clearDelaySeconds": clear_delay,
                "cooldownMinutes": 0,
            }
        ]
        return helper, recorder


    def test_for_seconds_fires_without_further_events() -> None:
        async def scenario():
            helper, recorder = build(for_seconds=0.05)
            await helper.evaluate_rules(ENTITY, "on", {"friendly_name": "厨房燃气"})
            check("未到持续时长不告警", recorder.alerts() == [], str(recorder.calls))
            await asyncio.sleep(0.15)
            check("到点自动复评并告警一次", len(recorder.alerts()) == 1, str(recorder.calls))
            # 复核不应把自己当成新边沿再报一次
            await asyncio.sleep(0.1)
            check("持续匹配期间不重复告警", len(recorder.alerts()) == 1, str(recorder.calls))

        asyncio.run(scenario())


    def test_for_seconds_aborted_by_falling_edge() -> None:
        async def scenario():
            helper, recorder = build(for_seconds=0.08)
            await helper.evaluate_rules(ENTITY, "on", {})
            await helper.evaluate_rules(ENTITY, "off", {})
            await asyncio.sleep(0.15)
            check("回落取消持续判定，不告警", recorder.alerts() == [], str(recorder.calls))

        asyncio.run(scenario())


    def test_clear_delay_releases_without_second_event() -> None:
        async def scenario():
            helper, recorder = build(clear_delay=0.05)
            await helper.evaluate_rules(ENTITY, "on", {})
            check("首次 on 告警", len(recorder.alerts()) == 1, str(recorder.calls))
            await helper.evaluate_rules(ENTITY, "off", {})
            await asyncio.sleep(0.15)
            check("去抖窗口到时自动解锁", helper._match_state.get(f"rule-gas:{ENTITY}") is False, str(helper._match_state))
            await helper.evaluate_rules(ENTITY, "on", {})
            check("解锁后第二次 on 能再次告警", len(recorder.alerts()) == 2, str(recorder.calls))

        asyncio.run(scenario())


    def test_clear_delay_survives_brief_blip() -> None:
        """去抖窗口内的短抖动不应解锁，也不应重复告警。"""

        async def scenario():
            helper, recorder = build(clear_delay=0.1)
            await helper.evaluate_rules(ENTITY, "on", {})
            await helper.evaluate_rules(ENTITY, "off", {})
            await asyncio.sleep(0.02)
            await helper.evaluate_rules(ENTITY, "on", {})
            await asyncio.sleep(0.15)
            check("抖动未解锁", helper._match_state.get(f"rule-gas:{ENTITY}") is True, str(helper._match_state))
            check("抖动不重复告警", len(recorder.alerts()) == 1, str(recorder.calls))

        asyncio.run(scenario())


    def test_dnd_defers_then_flushes_after_window() -> None:
        """免打扰拦下的边沿必须进 ``_deferred``，窗口结束后补投；条件解除则丢掉。"""

        async def scenario():
            recorder = Recorder()
            dnd_on = {"value": True}
            helper = NotificationRulesHelper(
                session_factory=lambda: None,
                alert_rule_watch_index=cast(Any, type("Idx", (), {"get": lambda self, _e: None})()),
                is_dnd_active=lambda: dnd_on["value"],
                is_alert_bypass_dnd=lambda: False,
                is_in_cooldown=lambda _key: False,
                set_cooldown=lambda _key, _minutes: None,
                notify=recorder,
            )
            helper.rules_cache = [
                {
                    "id": "rule-window",
                    "name": "开窗",
                    "entityId": ENTITY,
                    "condition": "== on",
                    "level": "warn",
                    "forSeconds": 0,
                    "clearDelaySeconds": 0,
                    "cooldownMinutes": 0,
                }
            ]
            await helper.evaluate_rules(ENTITY, "on", {})
            check("免打扰期间不立刻投递", recorder.alerts() == [], str(recorder.calls))
            check("被拦下的边沿进入 deferred", f"rule-window:{ENTITY}" in helper._deferred, str(helper._deferred))

            await helper.evaluate_rules(ENTITY, "off", {})
            check("条件解除后丢掉 deferred", helper._deferred == {}, str(helper._deferred))

            await helper.evaluate_rules(ENTITY, "on", {})
            check("再次成立仍先进入 deferred", f"rule-window:{ENTITY}" in helper._deferred, str(helper._deferred))
            helper._deferred[f"rule-window:{ENTITY}"]["due_at"] = 0
            dnd_on["value"] = False
            flushed = await helper.flush_deferred()
            check("窗口结束后补投一次", flushed == 1 and len(recorder.alerts()) == 1, str(recorder.calls))
            check("补投后清掉 deferred", helper._deferred == {}, str(helper._deferred))

        asyncio.run(scenario())


    def test_binary_sensor_open_matches_on_rule() -> None:
        """门磁 HA 报 ``open``，预设规则写 ``on``，必须算触发。"""
        from homeos.backend.api.modules.security.alerts.condition import evaluate_condition

        door = "binary_sensor.front_door_contact"
        check("门磁 open 命中预设 on", evaluate_condition("on", "open", {}, door) is True)
        check("门磁 open 命中 == on", evaluate_condition("== on", "open", {}, door) is True)
        check("门磁 open 不算 != on", evaluate_condition("!= on", "open", {}, door) is False)
        check("灯实体不把 open 当成 on", evaluate_condition("on", "open", {}, "light.kitchen") is False)
        check("无实体时保持精确匹配", evaluate_condition("on", "open") is False)

        async def scenario():
            helper, recorder = build()
            helper.rules_cache[0]["entityId"] = door
            helper.rules_cache[0]["condition"] = "on"
            await helper.evaluate_rules(door, "open", {"friendly_name": "大门"})
            check("门磁 open 触发规则告警", len(recorder.alerts()) == 1, str(recorder.calls))

        asyncio.run(scenario())


    def main() -> int:
        test_for_seconds_fires_without_further_events()
        test_for_seconds_aborted_by_falling_edge()
        test_clear_delay_releases_without_second_event()
        test_clear_delay_survives_brief_blip()
        test_dnd_defers_then_flushes_after_window()
        test_binary_sensor_open_matches_on_rule()
        report("告警规则时序")
        return 0
    main()


def main() -> int:
    _alert_escalation()
    _alert_rule_timing()
    report("告警")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
