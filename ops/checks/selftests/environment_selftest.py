#!/usr/bin/env python3
"""circadian、iaq_monitor、sun_trigger、water_monitor、hazard_auto_action 的业务自检（合并模块）。

由 5 个原 *_selftest.py 合并而来：circadian, iaq_monitor, sun_trigger, water_monitor, hazard_auto_action。

合并方式是「整文件包成函数」：每个原自检成为 _<name>()，main() 依次调用，
断言内容一字未改。失败语义保持不变（第一个失败仍立即抛出），只是失败粒度
从「单个原文件」变为「本模块」。
"""

from __future__ import annotations

from ops.checks.selftests._selftest_harness import report


def _circadian() -> None:
    """昼夜节律自检：色温插值 +「绝不开灯」硬约束。

    最需要钉死的一条是**绝不开灯**：节律引擎只处理已经亮着的灯，半夜把卧室灯打开是这类
    功能最容易招致卸载的行为。其次是不改亮度（除非显式开启）与只处理配置里点名的灯。
    """


    import asyncio

    from ops.checks.selftests._selftest_harness import FakeSectionConfig, FakeStore, check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.environment.circadian.engine import (
        DAY_ELEVATION,
        NIGHT_ELEVATION,
        CircadianEngine,
        describe_circadian_config,
        target_kelvin,
    )


    class FakeProxy:
        """记录下发的假命令代理（只关心 ``light.turn_on`` 的参数）。"""

        def __init__(self, fail: bool = False) -> None:
            self.calls: list[tuple[dict, str]] = []
            self.fail = fail

        async def call_service(self, dto, *, policy="http"):
            if self.fail:
                raise RuntimeError("HA 拒绝")
            self.calls.append((dto, policy))
            return {"success": True}


    def light(entity_id, state="on", kelvin=None):
        attrs = {"friendly_name": entity_id}
        if kelvin is not None:
            attrs["color_temp_kelvin"] = kelvin
        return {"entity_id": entity_id, "state": state, "attributes": attrs}


    def build(entities, cfg, proxy=None):
        proxy = proxy or FakeProxy()
        engine = CircadianEngine(
            state_store=FakeStore(entities),
            app_config=FakeSectionConfig("circadian", cfg),
            command_proxy=proxy,
        )
        return engine, proxy


    def test_target_kelvin() -> None:
        check("夜间端点取夜间色温", target_kelvin(NIGHT_ELEVATION, 5000, 2700) == 2700)
        check("日间端点取日间色温", target_kelvin(DAY_ELEVATION, 5000, 2700) == 5000)
        check("读不到太阳高度按白天处理", target_kelvin(None, 5000, 2700) == 5000)
        middle = target_kelvin(0.0, 5000, 2700)
        check("中间高度落在两端之间", 2700 < middle < 5000, str(middle))


    def test_never_turns_on_light() -> None:
        cfg = {"lightEntityIds": ["light.bed"], "dayKelvin": 5000, "nightKelvin": 2700}
        entities = {
            "sun.sun": {"entity_id": "sun.sun", "attributes": {"elevation": 40}},
            "light.bed": light("light.bed", state="off"),
        }
        engine, proxy = build(entities, cfg)
        asyncio.run(engine.tick())
        check("关着的灯不收到任何命令", not proxy.calls, str(proxy.calls))


    def test_only_listed_lights() -> None:
        cfg = {"lightEntityIds": ["light.bed"], "dayKelvin": 5000, "nightKelvin": 2700}
        entities = {
            "sun.sun": {"entity_id": "sun.sun", "attributes": {"elevation": -20}},
            "light.bed": light("light.bed"),
            "light.mood": light("light.mood"),
        }
        engine, proxy = build(entities, cfg)
        asyncio.run(engine.tick())
        targets = [dto["entity_id"] for dto, _policy in proxy.calls]
        check("只调整配置里点名的灯", targets == ["light.bed"], str(targets))
        check("夜间下发夜间色温", proxy.calls[0][0]["service_data"]["color_temp_kelvin"] == 2700, str(proxy.calls[0][0]))


    def test_brightness_only_when_enabled() -> None:
        cfg = {"lightEntityIds": ["light.bed"], "dayKelvin": 5000, "nightKelvin": 2700}
        entities = {"sun.sun": {"entity_id": "sun.sun", "attributes": {"elevation": -20}}, "light.bed": light("light.bed")}
        default_engine, default_proxy = build(entities, cfg)
        asyncio.run(default_engine.tick())
        default_data = default_proxy.calls[0][0]["service_data"]
        check("默认不改亮度", "brightness_pct" not in default_data, str(default_data))

        brightness_cfg = {**cfg, "applyBrightness": True, "nightBrightnessPct": 20}
        brightness_engine, brightness_proxy = build(entities, brightness_cfg)
        asyncio.run(brightness_engine.tick())
        brightness_data = brightness_proxy.calls[0][0]["service_data"]
        check("显式开启后才改亮度", brightness_data.get("brightness_pct") == 20, str(brightness_data))


    def test_skips_lights_without_color_temp() -> None:
        """只有 RGB / 固定色温的灯收 ``color_temp_kelvin`` 会直接报错，必须跳过。"""
        cfg = {"lightEntityIds": ["light.fixed"], "dayKelvin": 5000, "nightKelvin": 2700}
        entities = {
            "sun.sun": {"entity_id": "sun.sun", "attributes": {"elevation": -20}},
            "light.fixed": {
                "entity_id": "light.fixed",
                "state": "on",
                "attributes": {"supported_color_modes": ["onoff"]},
            },
        }
        onoff_engine, onoff_proxy = build(entities, cfg)
        asyncio.run(onoff_engine.tick())
        check("显式声明 onoff 的灯不下发", not onoff_proxy.calls, str(onoff_proxy.calls))

        entities["light.fixed"]["attributes"] = {"supported_color_modes": ["color_temp"]}
        color_temp_engine, color_temp_proxy = build(entities, cfg)
        asyncio.run(color_temp_engine.tick())
        check("声明支持色温的灯正常下发", len(color_temp_proxy.calls) == 1, str(color_temp_proxy.calls))

        # 没上报能力位（自研集成）→ 仍然尝试：静默跳过会让「配了却没反应」难以排查。
        entities["light.fixed"]["attributes"] = {}
        unknown_capability_engine, unknown_capability_proxy = build(entities, cfg)
        asyncio.run(unknown_capability_engine.tick())
        check(
            "未上报能力位时按尝试处理",
            len(unknown_capability_proxy.calls) == 1,
            str(unknown_capability_proxy.calls),
        )


    def test_deadband_skips_noop() -> None:
        cfg = {"lightEntityIds": ["light.bed"], "dayKelvin": 5000, "nightKelvin": 2700}
        entities = {
            "sun.sun": {"entity_id": "sun.sun", "attributes": {"elevation": -20}},
            "light.bed": light("light.bed", kelvin=2750),
        }
        engine, proxy = build(entities, cfg)
        asyncio.run(engine.tick())
        check("色温差在死区内不下发", not proxy.calls, str(proxy.calls))


    def test_no_lights_configured() -> None:
        cfg = {"lightEntityIds": [], "dayKelvin": 5000, "nightKelvin": 2700}
        entities = {"sun.sun": {"entity_id": "sun.sun", "attributes": {"elevation": -20}}, "light.bed": light("light.bed")}
        engine, proxy = build(entities, cfg)
        asyncio.run(engine.tick())
        check("未配置灯时整段不执行", not proxy.calls, str(proxy.calls))


    def test_failure_isolated() -> None:
        cfg = {"lightEntityIds": ["light.a", "light.b"], "dayKelvin": 5000, "nightKelvin": 2700}
        entities = {
            "sun.sun": {"entity_id": "sun.sun", "attributes": {"elevation": -20}},
            "light.a": light("light.a"),
            "light.b": light("light.b"),
        }
        engine, _proxy = build(entities, cfg, proxy=FakeProxy(fail=True))
        asyncio.run(engine.tick())
        check("下发失败不抛出（由 PeriodicMonitor 节流记录）", True)


    def test_config_normalization() -> None:
        cfg = describe_circadian_config({"lightEntityIds": ["light.a", "switch.b", ""], "dayKelvin": "99999"})
        check("只接受 light.* 实体", cfg["lightEntityIds"] == ["light.a"], str(cfg))
        check("日间色温上限 10000K", cfg["dayKelvin"] == 10000, str(cfg))


    def main() -> int:
        test_target_kelvin()
        test_never_turns_on_light()
        test_only_listed_lights()
        test_brightness_only_when_enabled()
        test_skips_lights_without_color_temp()
        test_deadband_skips_noop()
        test_no_lights_configured()
        test_failure_isolated()
        test_config_normalization()
        report("昼夜节律")
        return 0
    main()


def _iaq_monitor() -> None:
    """室内环境监测自检：霉菌（按房间、需持续）与 IAQ 阈值。

    关键边界：
    - 湿度必须 ``device_class: humidity`` —— 否则「窗帘开了 60%」会被当成湿度；
    - 霉菌取**房间内最低湿度**，且需持续超过 ``moldHoldMinutes``；
    - 冷却内不重复告警；
    - 阈值以下不告警。
    """


    import asyncio

    from ops.checks.selftests._selftest_harness import (
        FakeBus,
        FakeCooldown,
        FakeSectionConfig,
        FakeStore,
        check,
        ensure_repo_on_path,
        report,
    )

    ensure_repo_on_path()

    from homeos.backend.api.modules.environment.iaq.monitor import (
        IAQ_THRESHOLD_EVENT,
        MOLD_RISK_EVENT,
        IaqMonitor,
        co2_reading,
        describe_iaq_config,
        humidity_reading,
        pm25_reading,
    )


    def humidity(entity_id, value, area_id="", area_name=""):
        attrs = {"device_class": "humidity", "unit_of_measurement": "%", "friendly_name": entity_id}
        if area_id:
            attrs["area_id"] = area_id
            attrs["area_name"] = area_name
        return {"entity_id": entity_id, "state": str(value), "attributes": attrs}


    def build(entities, iaq_cfg):
        bus = FakeBus()
        monitor = IaqMonitor(
            state_store=FakeStore(entities),
            app_config=FakeSectionConfig("iaq", iaq_cfg),
            event_bus=bus,
            cooldown=FakeCooldown(),
        )
        return monitor, bus


    def test_reading_filters() -> None:
        check("湿度读数", humidity_reading(humidity("sensor.h", 70)) == 70.0)
        check(
            "非 humidity device_class 不算湿度（避免窗帘开合度被当湿度）",
            humidity_reading({"entity_id": "sensor.cover_pos", "state": "60", "attributes": {"unit_of_measurement": "%"}})
            is None,
        )
        check("非 sensor 域不算湿度", humidity_reading({**humidity("binary_sensor.x", 70)}) is None)
        check(
            "PM2.5 读数",
            pm25_reading({"entity_id": "sensor.pm", "state": "80", "attributes": {"device_class": "pm25"}}) == 80.0,
        )
        check(
            "CO₂ 读数",
            co2_reading({"entity_id": "sensor.co2", "state": "1300", "attributes": {"device_class": "carbon_dioxide"}})
            == 1300.0,
        )
        check(
            "非 pm25 不算 PM2.5",
            pm25_reading({"entity_id": "sensor.x", "state": "80", "attributes": {"device_class": "temperature"}}) is None,
        )


    def test_mold_requires_hold() -> None:
        cfg = {"moldHumidityThreshold": 65, "moldHoldMinutes": 60}
        monitor, bus = build([humidity("sensor.bath_humidity", 75, "bath", "卫生间")], cfg)
        asyncio.run(monitor.tick())
        check("刚开始高湿不告警", not bus.events, str(bus.events))
        for room_id in monitor._humid_since:
            monitor._humid_since[room_id] -= 61 * 60
        asyncio.run(monitor.tick())
        payload = next((payload for name, payload in bus.events if name == MOLD_RISK_EVENT), None)
        check("持续高湿后告警", payload is not None)
        check("带房间 ID", (payload or {}).get("roomId") == "bath", str(payload))
        bus.events.clear()
        asyncio.run(monitor.tick())
        check("冷却内不重复", not bus.events, str(bus.events))


    def test_room_uses_wettest_reading() -> None:
        """一个角落长期潮湿就够长霉：房间内有干点也不能把风险平均掉。"""
        cfg = {"moldHumidityThreshold": 65, "moldHoldMinutes": 10}
        entities = [
            humidity("sensor.room_dry", 40, "bed", "卧室"),
            humidity("sensor.room_wet", 80, "bed", "卧室"),
        ]
        monitor, bus = build(entities, cfg)
        asyncio.run(monitor.tick())
        for room_id in monitor._humid_since:
            monitor._humid_since[room_id] -= 11 * 60
        asyncio.run(monitor.tick())
        payload = next((payload for name, payload in bus.events if name == MOLD_RISK_EVENT), None)
        check("房间内最湿测点超阈值就报", payload is not None, str(bus.events))
        check("事件湿度取最湿测点", (payload or {}).get("humidity") == 80.0, str(payload))


    def test_dry_room_no_mold() -> None:
        cfg = {"moldHumidityThreshold": 65, "moldHoldMinutes": 5}
        monitor, bus = build([humidity("sensor.dry", 55, "living", "客厅")], cfg)
        asyncio.run(monitor.tick())
        for room_id in list(monitor._humid_since):
            monitor._humid_since[room_id] -= 10 * 60
        asyncio.run(monitor.tick())
        check("低于阈值不告警", not bus.events, str(bus.events))
        check("低于阈值时清掉计时", monitor._humid_since == {}, str(monitor._humid_since))


    def test_iaq_thresholds() -> None:
        cfg = {"pm25Threshold": 75, "co2Threshold": 1200}
        entities = [
            {"entity_id": "sensor.pm", "state": "10", "attributes": {"device_class": "pm25"}},
            {"entity_id": "sensor.co2", "state": "500", "attributes": {"device_class": "carbon_dioxide"}},
        ]
        monitor, bus = build(entities, cfg)
        asyncio.run(monitor.tick())
        check("阈值以下不告警", not bus.events, str(bus.events))

        entities[0]["state"] = "80"
        entities[1]["state"] = "1300"
        monitor, bus = build(entities, cfg)
        asyncio.run(monitor.tick())
        names = [name for name, _payload in bus.events]
        check("PM2.5 越线告警", names.count(IAQ_THRESHOLD_EVENT) == 2, str(names))
        metrics = {payload.get("metric") for _name, payload in bus.events}
        check("两条指标都带上", metrics == {"pm25", "co2"}, str(metrics))


    def test_config_normalization() -> None:
        cfg = describe_iaq_config({"moldHumidityThreshold": "0", "moldHoldMinutes": "0", "co2Threshold": "0"})
        check("湿度阈值下限 30", cfg["moldHumidityThreshold"] == 30.0, str(cfg))
        check("持续时长下限 5 分钟", cfg["moldHoldMinutes"] == 5.0, str(cfg))
        check("CO₂ 阈值下限 400", cfg["co2Threshold"] == 400.0, str(cfg))


    def main() -> int:
        test_reading_filters()
        test_mold_requires_hold()
        test_room_uses_wettest_reading()
        test_dry_room_no_mold()
        test_iaq_thresholds()
        test_config_normalization()
        report("室内环境监测")
        return 0
    main()


def _sun_trigger() -> None:
    """日出/日落触发自检：时刻解析、偏移、星期过滤、以及「读不到太阳时间就不猜」。

    最关键的一条：``sun.sun`` 不可用时**必须跳过**，不能退回「06:00 / 18:00」这类猜测 ——
    冬夏差两小时，猜错就是天没黑就开灯。这里用固定 ``sun.sun`` 属性与固定「现在」验证，
    不依赖真实时间与网络。
    """


    from datetime import UTC, datetime

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.automation.home_mode.engine import (
        HomeModeTriggerBinding,
        _time_binding_due,
        sun_event_hhmm,
    )
    from homeos.backend.api.platform.runtime.zoned_time import zoned_date_parts

    # 固定家庭时区为 UTC：断言不依赖运行机器的本地时区（容器里常常是 UTC+8）。
    TZ = "UTC"


    SUN = {
        "entity_id": "sun.sun",
        "state": "above_horizon",
        "attributes": {
            "next_dawn": "2026-11-23T22:41:00+00:00",
            "next_dusk": "2026-11-23T09:12:00+00:00",
        },
    }

    # 固定「现在」：2026-11-23 09:15 UTC → 家庭时区 UTC 下就是 09:15。
    NOW = datetime(2026, 11, 23, 9, 15, tzinfo=UTC)
    PARTS = zoned_date_parts(NOW, TZ)
    WEEKDAY = PARTS["weekday"]


    def binding(trigger: dict) -> HomeModeTriggerBinding:
        return HomeModeTriggerBinding(mode_id="mode-1", mode_name="傍晚", trigger=trigger)


    def test_sun_time_parsing() -> None:
        check(
            "日出取 next_dawn",
            sun_event_hhmm(SUN, "sunrise", 0, TZ) == "22:41",
            str(sun_event_hhmm(SUN, "sunrise", 0, TZ)),
        )
        check("日落取 next_dusk", sun_event_hhmm(SUN, "sunset", 0, TZ) == "09:12")
        check("负偏移 = 提前", sun_event_hhmm(SUN, "sunset", -30, TZ) == "08:42")
        check("正偏移 = 推后", sun_event_hhmm(SUN, "sunset", 30, TZ) == "09:42")
        check("缺失属性返回 None", sun_event_hhmm({"attributes": {}}, "sunset", 0, TZ) is None)
        check("非 dict 返回 None", sun_event_hhmm(None, "sunset", 0, TZ) is None)


    def test_sunrise_due_window() -> None:
        trigger = {"type": "sun", "event": "sunset", "offsetMinutes": 0}
        # 日落 09:12，现在 09:15 → 在 10 分钟宽限内，应到期
        due = _time_binding_due(binding(trigger), NOW, PARTS, WEEKDAY, TZ, SUN)
        check("日落 3 分钟后仍在宽限窗口内", due is not None, str(due))
        check("到期时刻是解析出的日落时间", (due or ("",))[0] == "09:12", str(due))
        check("occurrence 带 sun 标记（与定时触发不冲突）", "sun:sunset@" in (due or ("", ""))[1], str(due))


    def test_outside_window() -> None:
        trigger = {"type": "sun", "event": "sunset", "offsetMinutes": 0}
        later = datetime(2026, 11, 23, 9, 40, tzinfo=UTC)
        parts = zoned_date_parts(later, TZ)
        due = _time_binding_due(binding(trigger), later, parts, WEEKDAY, TZ, SUN)
        check("超出 10 分钟宽限不触发", due is None, str(due))


    def test_missing_sun_skips() -> None:
        trigger = {"type": "sun", "event": "sunset", "offsetMinutes": 0}
        due = _time_binding_due(binding(trigger), NOW, PARTS, WEEKDAY, TZ, None)
        check("读不到太阳时间时不猜、直接跳过", due is None)
        check("空属性同样跳过", _time_binding_due(binding(trigger), NOW, PARTS, WEEKDAY, TZ, {"attributes": {}}) is None)


    def test_weekday_filter() -> None:
        other_day = (WEEKDAY + 3) % 7
        trigger = {"type": "sun", "event": "sunset", "offsetMinutes": 0, "days": [other_day]}
        due = _time_binding_due(binding(trigger), NOW, PARTS, WEEKDAY, TZ, SUN)
        check("星期不在列表内不触发", due is None, str(due))
        trigger_ok = {**trigger, "days": [WEEKDAY]}
        check(
            "星期命中则触发",
            _time_binding_due(binding(trigger_ok), NOW, PARTS, WEEKDAY, TZ, SUN) is not None,
        )


    def test_regular_time_still_works() -> None:
        """回归：新增 sun 类型不能破坏原有的固定时刻触发。"""
        trigger = {"type": "time", "at": "09:14"}
        due = _time_binding_due(binding(trigger), NOW, PARTS, WEEKDAY, TZ, SUN)
        check("固定时刻仍按原口径触发", due is not None and due[0] == "09:14", str(due))


    def test_offset_clamped() -> None:
        trigger = {"type": "sun", "event": "sunset", "offsetMinutes": 99999}
        due = _time_binding_due(binding(trigger), NOW, PARTS, WEEKDAY, TZ, SUN)
        # 偏移被夹到 +180 分钟：日落 09:12 → 12:12，现在 09:15 不在窗口内
        check("超大偏移被夹到 ±180", due is None, str(due))


    def main() -> int:
        test_sun_time_parsing()
        test_sunrise_due_window()
        test_outside_window()
        test_missing_sun_skips()
        test_weekday_filter()
        test_regular_time_still_works()
        test_offset_clamped()
        report("日出日落触发")
        return 0
    main()


def _water_monitor() -> None:
    """用水监测自检：长流水 / 漏水 / 离家用水，以及「配置关闭时不触发」。

    用真实 ``WaterMonitor`` + 假状态仓跑：时间由注入的 ``now`` 推进（监测器内部按
    ``time.monotonic`` 计时，这里直接用 ``_flowing_since`` 回填起点模拟「已经流了 N 分钟」），
    避免测试真的 sleep。
    """


    import asyncio

    from ops.checks.selftests._selftest_harness import (
        FakeBus,
        FakeCooldown,
        FakeSectionConfig,
        FakeStore,
        check,
        ensure_repo_on_path,
        report,
    )

    ensure_repo_on_path()

    from homeos.backend.api.modules.water.monitor import (
        WATER_ANOMALY_EVENT,
        WaterMonitor,
        describe_water_config,
        flow_lpm,
    )


    class FakeUsage:
        """内存版用水日用量存储（语义与 ``WaterUsageStore`` 一致：`(entity, day)` 累加）。"""

        def __init__(self, history: dict[str, float] | None = None):
            self.rows: dict[tuple[str, str], float] = {}
            self.history = history or {}

        def record_delta(self, entity_id: str, day: str, delta_m3: float) -> None:
            if delta_m3 <= 0:
                return
            key = (entity_id, day)
            self.rows[key] = self.rows.get(key, 0.0) + float(delta_m3)

        def today_total(self, entity_ids, day):
            return sum(self.rows.get((entity_id, day), 0.0) for entity_id in entity_ids)

        def baseline(self, entity_ids, day, learning_days):
            values = [value for value in self.history.values() if value > 0]
            if not values:
                return None, 0
            return sum(values) / len(values), len(values)


    class FakePresence:
        def __init__(self, anyone_home=True):
            self.anyone_home = anyone_home

        def is_anyone_home(self):
            return self.anyone_home


    FLOW_ENTITY = {
        "entity_id": "sensor.water_flow",
        "state": "1.2",
        "attributes": {"device_class": "volume_flow_rate", "unit_of_measurement": "L/min", "friendly_name": "水流量"},
    }
    LEAK_ENTITY = {
        "entity_id": "binary_sensor.bath_water_leak",
        "state": "on",
        "attributes": {"device_class": "moisture", "friendly_name": "卫生间漏水"},
    }


    METER_ENTITY = {
        "entity_id": "sensor.water_meter",
        "state": "120.00",
        "attributes": {"device_class": "water", "unit_of_measurement": "m³", "friendly_name": "水表"},
    }


    def _meter(value: float) -> dict:
        return {**METER_ENTITY, "state": f"{value:.3f}"}


    def build(entities, water_cfg, anyone_home=True, usage=None):
        bus = FakeBus()
        monitor = WaterMonitor(
            state_store=FakeStore(entities),
            app_config=FakeSectionConfig("water", water_cfg),
            event_bus=bus,
            cooldown=FakeCooldown(),
            presence=FakePresence(anyone_home),
            usage=usage,
        )
        return monitor, bus


    def test_unit_conversion() -> None:
        check("L/min 原样", abs((flow_lpm(FLOW_ENTITY) or 0) - 1.2) < 1e-6)
        m3h = {"entity_id": "sensor.f", "state": "3.6", "attributes": {"unit_of_measurement": "m³/h"}}
        # 3.6 m³/h = 60 L/min
        check("m³/h 换算到 L/min", abs((flow_lpm(m3h) or 0) - 60.0) < 1e-6, str(flow_lpm(m3h)))
        check("非流量传感器不被误判", flow_lpm({"entity_id": "sensor.t", "state": "20", "attributes": {}}) is None)
        gas_flow = {
            "entity_id": "sensor.gas_boiler_flow",
            "state": "2",
            "attributes": {"unit_of_measurement": "m³/h"},
        }
        check("燃气流量不计入用水（单位相同也不能误判）", flow_lpm(gas_flow) is None, str(flow_lpm(gas_flow)))
        from homeos.backend.api.modules.water.usage import meter_reading_m3

        gallon = {
            "entity_id": "sensor.water_meter_gal",
            "state": "1",
            "attributes": {"device_class": "water", "unit_of_measurement": "gal"},
        }
        cubic_feet = {
            "entity_id": "sensor.water_meter_ft3",
            "state": "1",
            "attributes": {"device_class": "water", "unit_of_measurement": "ft³"},
        }
        check("水表加仑折成立方米", abs((meter_reading_m3(gallon) or 0) - 0.003785411784) < 1e-12)
        check("水表立方英尺折成立方米", abs((meter_reading_m3(cubic_feet) or 0) - 0.028316846592) < 1e-12)


    def test_leak_sensor_not_double_reported() -> None:
        """水浸传感器只由安防危险联动告警，用水监测不再重复发一条。

        同一处漏水收到「安全告警：漏水（已自动关阀）」和「检测到漏水，可一键关阀」两条，
        会让用户以为出现了两处问题。
        """
        monitor, bus = build([LEAK_ENTITY], {"mainValveEntityId": "valve.main"})
        asyncio.run(monitor.tick())
        check("用水监测不为水浸传感器发事件", not bus.events, str(bus.events))


    def test_long_flow_requires_duration() -> None:
        cfg = {"longFlowMinutes": 30, "longFlowRateLpm": 0.5}
        monitor, bus = build([FLOW_ENTITY], cfg)
        asyncio.run(monitor.tick())
        check("刚开始流水不告警", not bus.events, str(bus.events))
        # 回填起点：模拟已持续 31 分钟
        for entity_id in monitor._flowing_since:
            monitor._flowing_since[entity_id] -= 31 * 60
        asyncio.run(monitor.tick())
        payload = next((payload for name, payload in bus.events if name == WATER_ANOMALY_EVENT), None)
        check("超过时长后告警", payload is not None)
        check("类型为 long_flow", (payload or {}).get("type") == "long_flow", str(payload))


    def test_flow_below_threshold_resets() -> None:
        cfg = {"longFlowMinutes": 30, "longFlowRateLpm": 5.0}
        monitor, bus = build([FLOW_ENTITY], cfg)
        asyncio.run(monitor.tick())
        check("低于阈值不计时", monitor._flowing_since == {}, str(monitor._flowing_since))
        check("低于阈值不告警", not bus.events)


    def test_away_flow_immediate() -> None:
        monitor, bus = build([FLOW_ENTITY], {"longFlowMinutes": 30, "longFlowRateLpm": 0.5}, anyone_home=False)
        asyncio.run(monitor.tick())
        payload = next((payload for name, payload in bus.events if name == WATER_ANOMALY_EVENT), None)
        check("离家期间有水流量立即告警", payload is not None)
        check("类型为 away_flow", (payload or {}).get("type") == "away_flow", str(payload))


    def test_config_normalization() -> None:
        cfg = describe_water_config({"longFlowMinutes": "0", "longFlowRateLpm": "0", "anomalyCooldownMin": "0"})
        check("时长下限 1 分钟", cfg["longFlowMinutes"] == 1.0, str(cfg))
        check("流量下限 0.05 L/min", abs(cfg["longFlowRateLpm"] - 0.05) < 1e-9, str(cfg))
        check("冷却下限 1 分钟", cfg["cooldownMinutes"] == 1.0, str(cfg))


    def test_usage_delta_accounting() -> None:
        """累计水表差分：首次无基线不计账；回落视为换表；超大增量不计账。"""

        async def scenario():
            usage = FakeUsage()
            cfg = {"usageLearningDays": 3, "dailyAnomalyRatio": 2.0}
            monitor, _bus = build([_meter(100.0)], cfg, usage=usage)
            await monitor.tick()
            check("首次观测不产生用量", usage.rows == {}, str(usage.rows))

            monitor._store = FakeStore([_meter(100.4)])
            await monitor.tick()
            recorded = list(usage.rows.values())
            check("读数增加记 0.4 m³", bool(recorded) and abs(recorded[0] - 0.4) < 1e-6, str(usage.rows))

            # 换表：读数归零后继续增长，不能把负差当成负用量
            monitor._store = FakeStore([_meter(0.05)])
            await monitor.tick()
            total_after_reset = sum(usage.rows.values())
            check("读数回落只更新基线、不记负数", abs(total_after_reset - 0.4) < 1e-6, str(usage.rows))

            monitor._store = FakeStore([_meter(0.30)])
            await monitor.tick()
            check("重置后继续按新基线累计", abs(sum(usage.rows.values()) - 0.65) < 1e-6, str(usage.rows))

            # 集成补发历史（一次跳 8 m³）：判为单位错配 / 换表，不计账
            before = sum(usage.rows.values())
            monitor._store = FakeStore([_meter(8.30)])
            await monitor.tick()
            check("超大增量不计账", abs(sum(usage.rows.values()) - before) < 1e-6, str(usage.rows))

        asyncio.run(scenario())


    def test_daily_usage_needs_baseline() -> None:
        """基线天数不足时不报：新装水表头几天没有可比对象。"""

        async def scenario():
            usage = FakeUsage()
            usage.record_delta("sensor.water_meter", "2099-01-01", 5.0)
            # 只有 2 天历史，usageLearningDays=7 → 不报
            history = {"2099-01-01": 0.1, "2099-01-02": 0.1}
            usage.history = history
            monitor, bus = build([_meter(100.0)], {"usageLearningDays": 7, "dailyAnomalyRatio": 2.0}, usage=usage)
            await monitor.tick()
            check("基线天数不足不报日用量异常", not bus.events, str(bus.events))

        asyncio.run(scenario())


    def test_daily_usage_anomaly_fires() -> None:
        """今日远超历史日均 → 告警，类型为 ``daily_high``。"""

        async def scenario():
            usage = FakeUsage({"d1": 0.2, "d2": 0.2, "d3": 0.2, "d4": 0.2})
            monitor, bus = build([_meter(100.0)], {"usageLearningDays": 3, "dailyAnomalyRatio": 2.0}, usage=usage)
            await monitor.tick()
            # 直接往「今天」灌 2 m³（= 日均 0.2 的 10 倍）
            from homeos.backend.api.modules.water.usage import business_day

            usage.record_delta("sensor.water_meter", business_day(), 2.0)
            await monitor.tick()
            payload = next((payload for name, payload in bus.events if name == WATER_ANOMALY_EVENT), None)
            check("日用量异常告警", payload is not None, str(bus.events))
            check("类型为 daily_high", (payload or {}).get("type") == "daily_high", str(payload))

        asyncio.run(scenario())


    def main() -> int:
        test_unit_conversion()
        test_leak_sensor_not_double_reported()
        test_long_flow_requires_duration()
        test_flow_below_threshold_resets()
        test_away_flow_immediate()
        test_config_normalization()
        test_usage_delta_accounting()
        test_daily_usage_needs_baseline()
        test_daily_usage_anomaly_fires()
        report("用水监测")
        return 0
    main()


def _hazard_auto_action() -> None:
    """危险告警自动处置自检：关阀服务名必须是 HA 真实存在的服务。

    回归的是一条 P0：``close_valve()`` 曾对所有域发 ``turn_off``，而 HA 的 ``valve`` 域只有
    ``open_valve / close_valve / stop_valve / set_valve_position``。发错服务名时 HA 回 400，
    代码把「阀门没关」降级成一条 WARN 日志 —— 燃气泄漏时阀门保持全开，界面却显示「已尝试关闭」。
    """


    import asyncio
    from typing import Any

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.security.layout import (
        HazardLayoutBindings,
        close_service_for_domain,
        run_hazard_auto_actions,
    )
    from homeos.backend.api.platform.home_assistant.service_catalog import service_allowed


    def test_close_service_mapping() -> None:
        check("valve 关闭服务为 close_valve", close_service_for_domain("valve") == "close_valve")
        check("valve 大写同样归一", close_service_for_domain("VALVE") == "close_valve")
        check("cover 关闭服务为 close_cover", close_service_for_domain("cover") == "close_cover")
        check("switch 回落到 turn_off", close_service_for_domain("switch") == "turn_off")
        check("未知域回落到 turn_off", close_service_for_domain("") == "turn_off")
        # 映射结果本身必须是白名单内的组合，否则等于把 400 换成 403。
        for domain in ("valve", "cover", "switch", "fan", "input_boolean", "light"):
            service = close_service_for_domain(domain)
            check(f"{domain}.{service} 在服务白名单内", service_allowed(domain, service))


    def _bindings(**kwargs: Any) -> HazardLayoutBindings:
        return HazardLayoutBindings(**kwargs)


    def test_gas_hazard_closes_valve_correctly() -> None:
        calls: list[tuple[str, str, str]] = []

        async def record(domain: str, service: str, entity_id: str) -> None:
            calls.append((domain, service, entity_id))

        bindings = _bindings(
            gas_entity_ids=["binary_sensor.gas"],
            gas_valve_entity_id="valve.gas_main",
            exhaust_fan_entity_ids=["fan.exhaust"],
        )
        results = asyncio.run(run_hazard_auto_actions(bindings, "gas", record))

        valve_calls = [call for call in calls if call[2] == "valve.gas_main"]
        check("燃气告警确实下发了一次关阀", len(valve_calls) == 1, str(calls))
        check("关阀走 valve.close_valve", valve_calls[0][:2] == ("valve", "close_valve"), str(valve_calls))
        check("关阀结果标记成功", any(item["ok"] and item["action"] == "close_valve" for item in results))
        check(
            "排风仍走 fan.turn_on",
            any(call[:2] == ("fan", "turn_on") for call in calls),
            str(calls),
        )


    def test_leak_hazard_uses_configured_water_valve() -> None:
        calls: list[tuple[str, str, str]] = []

        async def record(domain: str, service: str, entity_id: str) -> None:
            calls.append((domain, service, entity_id))

        bindings = _bindings(leak_entity_ids=["binary_sensor.leak"], water_valve_entity_id="valve.water_main")
        asyncio.run(run_hazard_auto_actions(bindings, "leak", record))

        check("漏水告警只关水阀", [call[2] for call in calls] == ["valve.water_main"], str(calls))
        check("水阀关闭服务正确", calls[0][:2] == ("valve", "close_valve"), str(calls))


    def test_invalid_service_is_blocked_before_dispatch() -> None:
        """未登记的服务必须在本地拦下，而不是发出去再吃 HA 的 400。"""
        calls: list[tuple[str, str, str]] = []

        async def record(domain: str, service: str, entity_id: str) -> None:
            calls.append((domain, service, entity_id))

        # 用 cover 域的实体做关阀目标：映射会把服务换成 close_cover，属于白名单组合。
        bindings = _bindings(gas_entity_ids=["binary_sensor.gas"], gas_valve_entity_id="cover.gas_cover")
        results = asyncio.run(run_hazard_auto_actions(bindings, "gas", record))
        check("cover 型阀门改发 close_cover", calls[0][:2] == ("cover", "close_cover"), str(calls))
        check("cover 关阀结果成功", results[0]["ok"] is True)

        # turn_off 对 valve 不在白名单：直接调用 run_hazard_auto_actions 时无法构造，这里退而验证「映射永远落在白名单内」这一不变量（见 test_close_service_mapping）。


    def main() -> int:
        test_close_service_mapping()
        test_gas_hazard_closes_valve_correctly()
        test_leak_hazard_uses_configured_water_valve()
        test_invalid_service_is_blocked_before_dispatch()
        report("危险告警自动处置")
        return 0
    main()


def _weather() -> None:
    """天气预警：坐标 0 有效、通道跟随配置、红色联动失败下一轮可重试。"""

    import asyncio
    from typing import Any

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.environment.weather.linkage import WeatherAutoLinkageService
    from homeos.backend.api.modules.environment.weather.watch import (
        WeatherWatchService,
        resolve_weather_alert_channels,
    )

    class Cfg(dict):
        def get(self, key, default=None):  # noqa: A003 - 对齐 app_config.get
            return dict.get(self, key, default)

    def test_channels_follow_security_default() -> None:
        cfg = Cfg(
            {
                "security": {"alertChannels": ["in_app"], "alertChannelsExplicit": False},
                "external": {},
            }
        )
        check("出厂站内默认不锁死外发", resolve_weather_alert_channels(cfg, {}) is None)
        cfg["security"]["alertChannelsExplicit"] = True
        check("用户显式只选站内", resolve_weather_alert_channels(cfg, {}) == ["in_app", "socket"])
        cfg["security"] = {"alertChannels": ["in_app", "webpush"], "alertChannelsExplicit": True}
        check("显式通道补上 socket", resolve_weather_alert_channels(cfg, {}) == ["in_app", "webpush", "socket"])

    def test_watch_retries_failed_red_linkage() -> None:
        async def scenario() -> None:
            alerts = [
                {
                    "level": "red",
                    "type": "暴雨",
                    "title": "暴雨",
                    "description": "",
                    "effectiveFrom": "2026-12-26T00:00:00Z",
                }
            ]

            class External:
                async def fetch_open_weather_alerts(self, lat, lon, api_key):
                    return {"alerts": alerts}

            class Notify:
                def __init__(self) -> None:
                    self.calls: list[tuple] = []

                async def notify(self, *args, **kwargs):
                    self.calls.append((args, kwargs))
                    return {"id": 1}

            class Bus:
                def __init__(self) -> None:
                    self.events: list[Any] = []

                async def emit(self, name, payload):
                    self.events.append((name, payload))

            cfg = Cfg(
                {
                    "external": {
                        "weatherAlertEnabled": True,
                        "weatherLat": 0,
                        "weatherLon": 0,
                        "openWeatherApiKey": "k",
                        "weatherAlertNotifyLevel": "orange",
                    },
                    "security": {"alertChannels": ["in_app"], "alertChannelsExplicit": False},
                }
            )
            notify = Notify()
            bus = Bus()
            watch = WeatherWatchService(
                external_api=External(),
                notification=notify,
                jobs=None,
                app_config=cfg,
                event_bus=bus,
            )
            await watch.check_new_alerts()
            check("坐标 0 仍拉取预警", len(notify.calls) == 1, str(notify.calls))
            check("首次成功后广播联动", len(bus.events) == 1, str(bus.events))
            await watch.check_new_alerts()
            check("已通知预警不重复推送", len(notify.calls) == 1, str(notify.calls))
            check("仍在生效的预警再次广播以便联动重试", len(bus.events) == 2, str(bus.events))

        asyncio.run(scenario())

    def test_red_linkage_retries_until_success() -> None:
        async def scenario() -> None:
            class Cooldown:
                def __init__(self) -> None:
                    self.keys: set[str] = set()

                def is_in_cooldown(self, ns, key):
                    return f"{ns}:{key}" in self.keys

                def set_cooldown(self, ns, key, minutes):
                    self.keys.add(f"{ns}:{key}")

            class Ha:
                def __init__(self) -> None:
                    self.fail = True
                    self.calls = 0

                async def call_service(self, *args, **kwargs):
                    self.calls += 1
                    if self.fail:
                        raise RuntimeError("ha down")

            class Notify:
                def __init__(self) -> None:
                    self.calls: list[Any] = []

                async def notify(self, *args, **kwargs):
                    self.calls.append((args, kwargs))
                    return {"id": 2}

            cfg = Cfg(
                {
                    "external": {
                        "weatherAlertEnabled": True,
                        "weatherAlertNotifyLevel": "orange",
                        "weatherAlertSceneId": "scene.storm",
                        "weatherAlertCooldownMin": 120,
                    },
                    "security": {"alertChannels": ["in_app", "wecom"], "alertChannelsExplicit": True},
                }
            )
            ha = Ha()
            notify = Notify()
            linkage = WeatherAutoLinkageService(
                app_config=cfg,
                session_factory=lambda: None,
                cooldown_service=Cooldown(),
                ha_connector=ha,
                home_mode=None,
                notification=notify,
            )
            payload = {
                "alert": {
                    "level": "red",
                    "type": "暴雨",
                    "title": "暴雨",
                    "effectiveFrom": "2026-12-26T00:00:00Z",
                },
                "level": "red",
            }
            await linkage.on_weather_alert(payload)
            check("联动失败不发成功通知", notify.calls == [], str(notify.calls))
            ha.fail = False
            await linkage.on_weather_alert(payload)
            check("下一轮联动成功", ha.calls == 2, str(ha.calls))
            check("成功后通知跟随配置通道", notify.calls[0][0][4]["channels"] == ["in_app", "wecom", "socket"], str(notify.calls))
            await linkage.on_weather_alert(payload)
            check("成功后进入冷却不再重跑", ha.calls == 2, str(ha.calls))

        asyncio.run(scenario())

    def main() -> int:
        test_channels_follow_security_default()
        test_watch_retries_failed_red_linkage()
        test_red_linkage_retries_until_success()
        report("天气预警")
        return 0

    main()


def main() -> int:
    _circadian()
    _iaq_monitor()
    _sun_trigger()
    _water_monitor()
    _hazard_auto_action()
    _weather()
    report("环境与传感")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
