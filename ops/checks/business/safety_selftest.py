#!/usr/bin/env python3
"""dangerous_control、control_outcome、safety_regressions 的业务自检（合并模块）。

由 3 个原 *_selftest.py 合并而来：dangerous_control, control_outcome, safety_regressions。

合并方式是「整文件包成函数」：每个原自检成为 _<name>()，main() 依次调用，
断言内容一字未改。失败语义保持不变（第一个失败仍立即抛出），只是失败粒度
从「单个原文件」变为「本模块」。
"""

from __future__ import annotations

from _selftest_harness import report


def _dangerous_control() -> None:
    """「HA 离线时拦截哪些动作」的规则表自检。

    判定只有**一处**实现：`domains/proxy/command_proxy_auth.py::is_dangerous_ha_control`
    （fail-closed 兜底，离线队列的前置闸门）。前端不再另写一份规则表 —— 早期版本在
    `domains/security/dangerous_control.py` 里有一份镜像，后来收敛到后端；
    前端改为调 `POST /api/v1/system/security/control-check` 拿结论，避免「前端放行并排队、
    后端补发时拒绝」这类双源分叉。

    本文件把后端判定表逐条钉住；改动规则时先跑这里。

    容易被混淆的另一张表是 `agent/tools/high_risk_denylist.py`（智能管家工具准入，额外拦
    scene/script/automation 全域）。本自检刻意验证「它**不**属于这里」——否则会有人
    以为漏拦而把这两套规则合并，反而放宽了管家侧。
    """


    from _selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.src.domains.proxy.command_proxy_auth import is_dangerous_ha_control


    def test_valve_and_lock() -> None:
        check("valve 任意服务都算高危", all(is_dangerous_ha_control("valve", s, "valve.gas_main") for s in ("open_valve", "close_valve", "set_position")))
        check("lock.unlock 高危", is_dangerous_ha_control("lock", "unlock", "lock.front"))
        check("lock.open 高危", is_dangerous_ha_control("lock", "open", "lock.front"))
        check("lock.lock 高危", is_dangerous_ha_control("lock", "lock", "lock.front"))
        # 查询类不算：门锁状态读取不应被离线拦截
        check("lock 查询类不算高危", not is_dangerous_ha_control("lock", "reload", "lock.front"))


    def test_alarm_and_siren() -> None:
        check("alarm_ 前缀高危", is_dangerous_ha_control("alarm_control_panel", "alarm_disarm", "alarm_control_panel.home"))
        check("alarm_ 前缀（arm）高危", is_dangerous_ha_control("alarm_control_panel", "alarm_arm_away", "alarm_control_panel.home"))
        check("非 alarm_ 服务不算", not is_dangerous_ha_control("alarm_control_panel", "reload", "alarm_control_panel.home"))
        check("siren 启停高危", all(is_dangerous_ha_control("siren", s, "siren.alarm") for s in ("turn_on", "turn_off", "toggle")))


    def test_disguised_valves() -> None:
        for entity in ("switch.gas_valve", "switch.water_main", "switch.gas_shut", "switch.water_shut"):
            check(f"{entity} 算高危", is_dangerous_ha_control("switch", "turn_on", entity))
        check("普通开关不算高危", not is_dangerous_ha_control("switch", "turn_on", "switch.den"))


    def test_exhaust_fan() -> None:
        check("排气扇开启高危", is_dangerous_ha_control("fan", "turn_on", "fan.exhaust"))
        check("排气扇关闭不算", not is_dangerous_ha_control("fan", "turn_off", "fan.exhaust"))
        check("普通风扇不算", not is_dangerous_ha_control("fan", "turn_on", "fan.bedroom"))


    def test_not_the_agent_denylist() -> None:
        """scene/script/automation 的拦截属于**管家工具准入**，不是这张表。

        这里明确验证它们在本函数里**不**算高危 —— 免得有人看到「脚本没被拦」
        就把两套规则合并，反而放宽管家侧的策略。
        """
        for domain in ("scene", "script", "automation"):
            check(f"{domain} 不在离线高危表里", not is_dangerous_ha_control(domain, "turn_on", f"{domain}.x"))


    def test_case_insensitive() -> None:
        check("大小写不敏感", is_dangerous_ha_control("VALVE", "TURN_ON", "VALVE.GAS_MAIN"))
        check("空值安全", not is_dangerous_ha_control("", "", ""))


    def main() -> int:
        test_valve_and_lock()
        test_alarm_and_siren()
        test_disguised_valves()
        test_exhaust_fan()
        test_not_the_agent_denylist()
        test_case_insensitive()
        report("HA 离线高危控制规则")
        return 0
    main()


def _control_outcome() -> None:
    """控制结果判据（``ControlOutcome``）自检。

    回归背景：响应里有 ``success`` / ``ok`` / ``pending`` / ``queued`` / ``verified`` 多个
    字段，六个消费方各读各的 —— 于是同一次下发在快路径被判「已执行」、在审计里是「失败」，
    用户听到「好的，已关灯」而灯还亮着。

    这里钉住唯一定义：**只有 ``applied`` 才算生效**；``queued`` / ``verified is False`` /
    ``rejected`` 都不算；工具结果若没有 ``verified`` 字段（场景 / 家庭模式）则退回 ``success``。
    """


    from _selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.src.domains.proxy.outcome import (
        outcome_from_envelope,
        outcome_from_tool_result,
    )


    def test_envelope_confirmed() -> None:
        o = outcome_from_envelope(
            {"success": True, "verified": True, "verification": {"reason": "state_confirmed"}}
        )
        check('已确认 → applied', o.applied and o.verified is True)
        check('已确认 → 文案「已执行」', o.user_message() == "已执行")


    def test_envelope_queued_not_applied() -> None:
        o = outcome_from_envelope({"success": True, "queued": True, "pending": True, "verified": None})
        check('排队 → 不算 applied', not o.applied)
        check('排队 → needs_retry', o.needs_retry)
        check('排队 → 文案含排队', "排队" in o.user_message())


    def test_envelope_verified_false_not_applied() -> None:
        o = outcome_from_envelope(
            {"success": True, "verified": False, "verification": {"reason": "state_mismatch"}}
        )
        check('明确未生效 → 不算 applied', not o.applied)
        check('明确未生效 → 原因透传', o.reason == "state_mismatch")
        check('明确未生效 → 文案说明未变化', "未变化" in o.user_message())


    def test_envelope_unverified_not_applied() -> None:
        o = outcome_from_envelope({"success": True, "verified": None})
        check('未确认 → 不算 applied', not o.applied)
        check('未确认 → 文案「等待确认」', "等待" in o.user_message())


    def test_tool_result_without_verified_falls_back_to_success() -> None:
        """场景 / 家庭模式类工具只回 success：不能一律判失败。"""
        check('无 verified + success → applied', outcome_from_tool_result({"success": True}).applied)
        check('无 verified + 失败 → 不 applied', not outcome_from_tool_result({"success": False}).applied)


    def test_tool_result_with_verified_is_strict() -> None:
        check('verified=None → 不 applied', not outcome_from_tool_result({"success": True, "verified": None}).applied)
        check('verified=False → 不 applied', not outcome_from_tool_result({"success": True, "verified": False}).applied)
        check('verified=True → applied', outcome_from_tool_result({"success": True, "verified": True}).applied)


    def test_invalid_payloads() -> None:
        check('非 dict → 不 applied', not outcome_from_envelope(None).applied)
        check('非 dict 工具结果 → 不 applied', not outcome_from_tool_result(None).applied)


    def main() -> int:
        test_envelope_confirmed()
        test_envelope_queued_not_applied()
        test_envelope_verified_false_not_applied()
        test_envelope_unverified_not_applied()
        test_tool_result_without_verified_falls_back_to_success()
        test_tool_result_with_verified_is_strict()
        test_invalid_payloads()
        report('控制结果判据')
        return 0
    main()


def _safety_regressions() -> None:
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



    from _selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    import logging

    # 本自检刻意触发「解析到本机」的拒绝路径，保留 WARNING 会淹没门禁输出。
    logging.getLogger("homeos.system.embed_proxy").setLevel(logging.CRITICAL)

    from homeos.backend.src.domains.earthquake.eew_eval import (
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

    #: 家庭坐标单独留常量：``CFG.home_lat`` 是 ``float | None``，直接参与加法会在
    #: 静态检查里变成「None 不支持 +」（这正是测试夹具想表达的真实类型）。
    HOME_LAT = 43.86
    HOME_LON = 87.49
    CFG = EarthquakeRuntimeConfig(
        home_lat=HOME_LAT,
        home_lon=HOME_LON,
        min_magnitude=3.0,
        max_distance=500,
        min_local_intensity=1.0,
    )
    BASE_T = 1_700_000_000_000.0
    # 空态用空串：``activeEventId`` 的「无事件」哨兵就是 ``""``（类型也是 ``str``）。
    EMPTY = EewDedupeState(activeEventId="", lastMagnitude=0, recent=[])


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
        return _eew(f"test_{int(at)}", "test", lat=HOME_LAT + 0.15, lon=HOME_LON + 0.15, magnitude=6.0, at=at)


    def _real(at: float, *, magnitude: float = 6.2, offset: float = 0.2) -> EewRawMessage:
        """演练窗口内（150km / 10 分钟 / M±0.5）的真实地震。"""
        return _eew("cenc_20261130", "cenc_eew", lat=HOME_LAT + offset, lon=HOME_LON + offset, magnitude=magnitude, at=at)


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
        check("演练不改 activeEventId", not next_dedupe.activeEventId)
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
        again = _eew("cenc_20261130", "sc_eew", lat=HOME_LAT, lon=HOME_LON, magnitude=6.1, at=BASE_T + 1000)
        second = evaluate_eew_for_alert(again, CFG, first["nextDedupe"])
        check("同事件震级未升仍被抑制", second["kind"] == "suppress_duplicate")
        # 跨源另一事件、时空相近 → 抑制
        other = _eew("sc_other", "sc_eew", lat=HOME_LAT + 0.3, lon=HOME_LON + 0.3, magnitude=6.1, at=BASE_T + 5000)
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
    main()


def main() -> int:
    _dangerous_control()
    _control_outcome()
    _safety_regressions()
    report("危险动作与回归")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
