#!/usr/bin/env python3
"""energy_cost、energy_guard、energy_hourly、energy_reading、energy_report_scope、energy_utility_month 的业务自检（合并模块）。

由 6 个原 *_selftest.py 合并而来：energy_cost, energy_guard, energy_hourly, energy_reading, energy_report_scope, energy_utility_month。

合并方式是「整文件包成函数」：每个原自检成为 _<name>()，main() 依次调用，
断言内容一字未改。失败语义保持不变（第一个失败仍立即抛出），只是失败粒度
从「单个原文件」变为「本模块」。
"""

from __future__ import annotations

from ops.checks.selftests._selftest_harness import report


def _energy_cost() -> None:
    """电价计费自检：峰谷/固定/阶梯三种口径的**算式断言**。

    为什么必须是算式：金额是「看起来对但算错」最难发现的一类缺陷 —— 数字永远是一个合理的
    小数，界面上没人能看出它错了 30%。这里用固定输入逐项核对，并对「估算」标记做断言：
    日粒度无法还原小时分布，峰谷模式必须标 ``estimated=True``，不允许假装精确。
    """


    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.energy.cost import (
        annotate_series,
        cost_of,
        resolve_prices,
        tou_minute_shares,
    )

    FIXED_CFG = {"pricingMode": "fixed", "fixedPrice": 0.5, "timeOfUseEnabled": False}

    # 峰谷：8–11 与 18–23 为峰（共 8 小时 = 480 分钟），23–7 为谷（480 分钟），其余（1440-480-480=480 分钟）为平 —— 三段各占 1/3，正好用来验算。
    TOU_CFG = {
        "pricingMode": "fixed",
        "timeOfUseEnabled": True,
        "peakStart1": "08:00",
        "peakEnd1": "11:00",
        "peakStart2": "18:00",
        "peakEnd2": "23:00",
        "valleyStart": "23:00",
        "valleyEnd": "07:00",
        "peakPrice": 1.0,
        "valleyPrice": 0.3,
        "flatPrice": 0.6,
    }

    TIER_CFG = {
        "pricingMode": "tiered",
        "timeOfUseEnabled": False,
        "tier1Kwh": 1200,
        "tier1Price": 0.5,
        "tier2Price": 0.6,
        "tier3Price": 0.9,
        "fixedPrice": 0.5,
    }


    def test_fixed_cost() -> None:
        result = cost_of(100, FIXED_CFG)
        check("固定单价按电量乘单价", abs(result["cost"] - 50.0) < 1e-6, str(result))
        check("固定单价不是估算", result["estimated"] is False)


    def test_tou_shares() -> None:
        shares = tou_minute_shares(TOU_CFG)
        check("峰段占比 1/3", abs(shares["peak"] - 1 / 3) < 1e-6, str(shares))
        check("谷段占比 1/3", abs(shares["valley"] - 1 / 3) < 1e-6, str(shares))
        check("平段占比 1/3", abs(shares["flat"] - 1 / 3) < 1e-6, str(shares))


    def test_tou_cost() -> None:
        result = cost_of(300, TOU_CFG)
        # 100 度 × 1.0 + 100 度 × 0.3 + 100 度 × 0.6 = 190
        check("峰谷费用按占比拆分", abs(result["cost"] - 190.0) < 0.02, str(result))
        check("峰谷模式必须标记为估算（日粒度无法还原小时分布）", result["estimated"] is True)
        by_period = result["byPeriod"] or {}
        check("分时段明细齐全", set(by_period) == {"peak", "valley", "flat"}, str(by_period))


    def test_tiered_cost() -> None:
        prices = resolve_prices(TIER_CFG)
        # 年度第一档 1200 kWh → 月度 100 kWh。用 150 kWh 验证跨档：100 × 0.5 + 50 × 0.6 = 80
        check("阶梯月度阈值按年度阈值 / 12", abs(prices["monthlyTier1Kwh"] - 100.0) < 1e-6, str(prices))
        result = cost_of(150, TIER_CFG)
        check("阶梯跨档累加", abs(result["cost"] - 80.0) < 1e-6, str(result))


    def test_daily_tiered_is_not_priced() -> None:
        """阶梯口径的日曲线不给金额（逐日套用会恒落在第一档，得到偏低的假数字）。"""
        series = [{"date": "2026-11-01", "label": "11/1", "value": 10}]
        result = annotate_series(series, TIER_CFG, monthly=False)
        check("阶梯日曲线不报价", result["cost"] is None, str(result["cost"]))
        check("阶梯日曲线逐点 cost 为 None", result["series"][0]["cost"] is None)
        monthly = annotate_series(series, TIER_CFG, monthly=True)
        check("阶梯月曲线报价", abs((monthly["cost"] or 0) - 5.0) < 1e-6, str(monthly["cost"]))


    def main() -> int:
        test_fixed_cost()
        test_tou_shares()
        test_tou_cost()
        test_tiered_cost()
        test_daily_tiered_is_not_priced()
        report("电价计费")
        return 0
    main()


def _energy_guard() -> None:
    """用能监测自检：日用量异常 / 月度预算 / 预付费余额。

    三条硬边界都在这里钉死：
    - **基线不足不报**（新装机的头几天没有「日均」，报异常只会让用户关掉功能）；
    - **配置为 0 时不做预算告警**（0 = 未设置，而不是「预算为零元」）；
    - **余额只在跌破时提醒一次**（每小时重复「余额仍然不足」没有信息量）。
    """


    import asyncio
    import tempfile
    from datetime import datetime, timedelta
    from pathlib import Path
    from zoneinfo import ZoneInfo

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

    from sqlalchemy import create_engine
    from sqlalchemy.orm import sessionmaker

    from homeos.backend.api.modules.energy.monitor import (
        ENERGY_ANOMALY_EVENT,
        ENERGY_BALANCE_EVENT,
        ENERGY_BUDGET_EVENT,
        EnergyMonitor,
        describe_energy_config,
    )
    from homeos.backend.api.platform.database import models  # noqa: F401  # pyright: ignore[reportUnusedImport]
    from homeos.backend.api.platform.database.database import Base
    from homeos.backend.api.platform.database.models import EnergyUsageDaily

    MONITOR_ID = "sensor.ele_main"


    class FakeDatabase:
        def __init__(self, session_factory) -> None:
            self.session_factory = session_factory


    def build_db(tmp: Path):
        engine = create_engine(f"sqlite:///{tmp / 'energy.db'}", future=True)
        Base.metadata.create_all(engine)
        return FakeDatabase(sessionmaker(bind=engine, expire_on_commit=False))


    def seed_days(db, values: dict[str, float]):
        with db.session_factory() as session:
            for day, value in values.items():
                session.add(EnergyUsageDaily(entity_id=MONITOR_ID, day=day, kwh=value, sample_count=1))
            session.commit()


    def build(db, energy_cfg, entities=None, cooldown=None):
        bus = FakeBus()
        monitor = EnergyMonitor(
            database=db,
            state_store=FakeStore(entities or {}),
            app_config=FakeSectionConfig("energy", energy_cfg),
            event_bus=bus,
            cooldown=cooldown or FakeCooldown(),
            primary_entities=lambda: {MONITOR_ID},
        )
        return monitor, bus


    def day_key(offset_days: int) -> str:
        return (datetime.now(ZoneInfo("Asia/Shanghai")).date() - timedelta(days=offset_days)).isoformat()


    def test_anomaly_requires_baseline() -> None:
        with tempfile.TemporaryDirectory() as raw:
            db = build_db(Path(raw))
            # 只有 2 天历史，learningPeriodDays=7 → 基线不足
            seed_days(db, {day_key(1): 5.0, day_key(2): 5.0, day_key(0): 50.0})
            monitor, bus = build(db, {"learningPeriodDays": 7, "anomalyRatio": 2.0})
            asyncio.run(monitor.tick())
            check("基线天数不足不报异常", not bus.events, str(bus.events))


    def test_anomaly_fires_with_baseline() -> None:
        with tempfile.TemporaryDirectory() as raw:
            db = build_db(Path(raw))
            seed_days(db, {**{day_key(i): 5.0 for i in range(1, 8)}, day_key(0): 50.0})
            monitor, bus = build(db, {"learningPeriodDays": 7, "anomalyRatio": 2.0})
            asyncio.run(monitor.tick())
            payload = next((payload for name, payload in bus.events if name == ENERGY_ANOMALY_EVENT), None)
            check("今日 10 倍于基线时报异常", payload is not None, str(bus.events))
            check("异常事件带比值", (payload or {}).get("ratio") == 10.0, str(payload))
            # 冷却内不重复
            bus.events.clear()
            asyncio.run(monitor.tick())
            check("冷却内不重复", not bus.events, str(bus.events))


    def test_no_budget_no_alert() -> None:
        with tempfile.TemporaryDirectory() as raw:
            db = build_db(Path(raw))
            seed_days(db, {day_key(0): 500.0})
            monitor, bus = build(db, {"monthlyBudgetKwh": 0, "budgetWarnRatio": 1.0})
            asyncio.run(monitor.tick())
            names = [name for name, _payload in bus.events]
            check("未设置预算时不发预算告警", ENERGY_BUDGET_EVENT not in names, str(names))


    def test_budget_fires() -> None:
        with tempfile.TemporaryDirectory() as raw:
            db = build_db(Path(raw))
            today = datetime.now(ZoneInfo("Asia/Shanghai")).date()
            # 本月已有 150 kWh，预算 100 → 超预算比例触发
            seed_days(db, {today.replace(day=1).isoformat(): 150.0})
            monitor, bus = build(db, {"monthlyBudgetKwh": 100, "budgetWarnRatio": 1.0})
            asyncio.run(monitor.tick())
            payload = next((payload for name, payload in bus.events if name == ENERGY_BUDGET_EVENT), None)
            check("超过预算时报", payload is not None, str(bus.events))
            check("带已用量", (payload or {}).get("used") == 150.0, str(payload))


    def test_balance_fires_once() -> None:
        with tempfile.TemporaryDirectory() as raw:
            db = build_db(Path(raw))
            entities = {
                "sensor.balance": {
                    "entity_id": "sensor.balance",
                    "state": "8.5",
                    "attributes": {"friendly_name": "电费余额"},
                }
            }
            monitor, bus = build(
                db,
                {"balanceEntityId": "sensor.balance", "balanceLowThreshold": 20},
                entities=entities,
            )
            asyncio.run(monitor.tick())
            names = [name for name, _payload in bus.events]
            check("余额不足告警", ENERGY_BALANCE_EVENT in names, str(names))
            bus.events.clear()
            asyncio.run(monitor.tick())
            check("同一低余额不重复提醒", not bus.events, str(bus.events))

            # 充值回升 → 再次跌破应重新提醒
            entities["sensor.balance"]["state"] = "100"
            asyncio.run(monitor.tick())
            entities["sensor.balance"]["state"] = "5"
            asyncio.run(monitor.tick())
            check("回升后再次跌破会重新提醒", any(name == ENERGY_BALANCE_EVENT for name, _ in bus.events))


    def test_config_normalization() -> None:
        cfg = describe_energy_config({"monthlyBudgetKwh": "-5", "budgetWarnRatio": "0.1", "anomalyRatio": "0.1"})
        check("负预算按未设置处理", cfg["budgetKwh"] == 0.0, str(cfg))
        check("预算比例下限 0.5", cfg["budgetWarnRatio"] == 0.5, str(cfg))
        check("异常倍数下限 1.2", cfg["anomalyRatio"] == 1.2, str(cfg))


    def main() -> int:
        test_anomaly_requires_baseline()
        test_anomaly_fires_with_baseline()
        test_no_budget_no_alert()
        test_budget_fires()
        test_balance_fires_once()
        test_config_normalization()
        report("用能监测")
        return 0
    main()


def _energy_hourly() -> None:
    """能耗小时聚合与**精确峰谷计价**自检。

    为什么必须单独测：峰谷金额是「看起来对但算错」最难发现的一类缺陷。用日总量 × 时段占比
    估算，在家庭负荷集中在峰段时会系统性偏低 20%+，而界面上只是一个合理的小数。这里用
    固定的小时输入逐项核对，并钉死两条边界：

    - 小时覆盖不足（老库只有日行）时**必须回退到估算**并标 ``estimated``，不能假装精确；
    - 小时桶与日桶必须同口径（同一时区解析），否则跨零点那一小时会算错时段。
    """


    from datetime import UTC, datetime

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.energy.aggregate import accumulate_energy_totals
    from homeos.backend.api.modules.energy.cost import (
        cost_from_hourly,
        cost_of,
        hour_period,
        resolve_prices,
    )

    TZ = "Asia/Shanghai"

    #: 峰 08–11 与 18–23、谷 23–07、其余为平；单价峰 1.0 / 平 0.6 / 谷 0.3。
    TOU_CFG = {
        "pricingMode": "fixed",
        "timeOfUseEnabled": True,
        "peakStart1": "08:00",
        "peakEnd1": "11:00",
        "peakStart2": "18:00",
        "peakEnd2": "23:00",
        "valleyStart": "23:00",
        "valleyEnd": "07:00",
        "peakPrice": 1.0,
        "valleyPrice": 0.3,
        "flatPrice": 0.6,
        "fixedPrice": 0.5,
    }


    def _row(entity: str, old: str, new: str, at: datetime) -> dict:
        return {
            "entity_id": entity,
            "old_state": {"state": old, "attributes": {"device_class": "energy", "unit_of_measurement": "kWh"}},
            "new_state": {"state": new, "attributes": {"device_class": "energy", "unit_of_measurement": "kWh"}},
            "created_at": at,
            "old_state_ts": at,
            "new_state_ts": at,
        }


    def test_hour_keys_and_totals() -> None:
        """小时桶按家庭时区落键，且与日桶加总一致。"""
        # 东八区 10:00 与 10:30 各用 1 kWh；同日 23:30 再用 2 kWh（跨到谷段）
        rows = [
            _row("sensor.ele", "100.0", "101.0", datetime(2026, 11, 20, 2, 0, tzinfo=UTC)),
            _row("sensor.ele", "101.0", "102.0", datetime(2026, 11, 20, 2, 30, tzinfo=UTC)),
            _row("sensor.ele", "102.0", "104.0", datetime(2026, 11, 20, 15, 30, tzinfo=UTC)),
        ]
        day, _month, hour, resets = accumulate_energy_totals(rows, set(), {"primary": "", "scope": "total"}, TZ)
        hours = {key: value["kwh"] for (_eid, key), value in hour.items()}
        check("小时键按东八区落点", set(hours) == {"2026-11-20 10", "2026-11-20 23"}, str(sorted(hours)))
        check("同一小时多批累加", abs(hours.get("2026-11-20 10", 0) - 2.0) < 1e-9, str(hours))
        check("小时合计等于日合计", abs(sum(hours.values()) - 4.0) < 1e-9, str(hours))
        check("日桶仍然正确", abs(sum(v["kwh"] for v in day.values()) - 4.0) < 1e-9, str(day))
        check("月桶也一并产出", abs(sum(v["kwh"] for v in _month.values()) - 4.0) < 1e-9, str(_month))
        check("没有表底重置", resets == {}, str(resets))


    def test_hour_period_mapping() -> None:
        check("09 点属于峰段", hour_period("2026-11-20 09", TOU_CFG) == "peak")
        check("20 点属于峰段", hour_period("2026-11-20 20", TOU_CFG) == "peak")
        check("02 点属于谷段", hour_period("2026-11-20 02", TOU_CFG) == "valley")
        check("23 点属于谷段", hour_period("2026-11-20 23", TOU_CFG) == "valley")
        check("14 点属于平段", hour_period("2026-11-20 14", TOU_CFG) == "flat")
        check("只有日键时按平段", hour_period("2026-11-20", TOU_CFG) == "flat")


    def test_exact_vs_estimated() -> None:
        """同样的总量：逐小时计价与按时长占比估算会给出不同结果，前者才是真值。"""
        prices = resolve_prices(TOU_CFG)
        # 6 kWh 全部发生在峰段（09 点）
        hourly = [("2026-11-20 09", 6.0)]
        exact = cost_from_hourly(hourly, TOU_CFG, prices=prices)
        check("峰段电量按峰价计", abs(exact["cost"] - 6.0) < 1e-9, str(exact))
        check("逐小时计价不是估算", exact["estimated"] is False)
        check("峰段明细正确", exact["byPeriod"]["peak"] == 6.0, str(exact["byPeriod"]))

        estimated = cost_of(6.0, TOU_CFG, prices=prices)
        check("按时长占比估算会明显偏低", estimated["cost"] < exact["cost"], f"{estimated['cost']} vs {exact['cost']}")
        check("估算必须标记 estimated", estimated["estimated"] is True)


    def test_mixed_periods() -> None:
        prices = resolve_prices(TOU_CFG)
        hourly = [("2026-11-20 09", 2.0), ("2026-11-20 02", 4.0), ("2026-11-20 14", 1.0)]
        result = cost_from_hourly(hourly, TOU_CFG, prices=prices)
        # 2×1.0 + 4×0.3 + 1×0.6 = 3.8
        check("跨时段金额逐段累加", abs(result["cost"] - 3.8) < 1e-9, str(result))
        check("峰段金额", result["byPeriod"]["peak"] == 2.0, str(result["byPeriod"]))
        check("谷段金额", result["byPeriod"]["valley"] == 1.2, str(result["byPeriod"]))
        check("平段金额", result["byPeriod"]["flat"] == 0.6, str(result["byPeriod"]))


    def test_fixed_mode_needs_no_hourly() -> None:
        """固定单价本来就是精确的：不需要小时数据，也不该被标记成估算。"""
        cfg = {"pricingMode": "fixed", "fixedPrice": 0.5, "timeOfUseEnabled": False}
        result = cost_of(10.0, cfg)
        check("固定单价金额", abs(result["cost"] - 5.0) < 1e-9, str(result))
        check("固定单价不是估算", result["estimated"] is False)


    def main() -> int:
        test_hour_keys_and_totals()
        test_hour_period_mapping()
        test_exact_vs_estimated()
        test_mixed_periods()
        test_fixed_mode_needs_no_hourly()
        report("能耗小时聚合")
        return 0
    main()


def _energy_reading() -> None:


    from datetime import UTC, datetime

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.energy.aggregate import accumulate_energy_totals
    from homeos.backend.api.platform.contracts.energy_meter import reading_kwh_or_none, reading_to_kwh

    PRIMARY = "sensor.house_power_total"
    DAY_SOURCE = "sensor.house_energy_today"
    ATTRS = {
        "device_class": "energy",
        "unit_of_measurement": "kWh",
        "state_class": "total_increasing",
    }
    WHEN = datetime(2026, 11, 28, 10, 0, tzinfo=UTC)


    def reading(value: str) -> dict:
        return {"state": value, "attributes": dict(ATTRS)}


    def test_reading_helper_distinguishes_unreadable() -> None:
        check("unavailable 返回 None", reading_kwh_or_none(reading("unavailable")) is None)
        check("unknown 返回 None", reading_kwh_or_none(reading("unknown")) is None)
        check("空状态返回 None", reading_kwh_or_none({}) is None)
        check("真实 0 保留为 0", reading_kwh_or_none(reading("0")) == 0.0)
        check("正常读数解析", reading_kwh_or_none(reading("12.5")) == 12.5)


    def test_volume_and_gwh_units_convert() -> None:
        check("升折成立方米", reading_to_kwh(1000, {"unit_of_measurement": "L"}) == 1.0)
        check("加仑折成立方米", abs(reading_to_kwh(1, {"unit_of_measurement": "gal"}) - 0.003785411784) < 1e-12)
        check("立方英尺折成立方米", abs(reading_to_kwh(1, {"unit_of_measurement": "ft³"}) - 0.028316846592) < 1e-12)
        check("GWh 折成 kWh", reading_to_kwh(1, {"unit_of_measurement": "GWh"}) == 1_000_000)
        check("Wh 折成 kWh", reading_to_kwh(2500, {"unit_of_measurement": "Wh"}) == 2.5)


    def test_unavailable_does_not_zero_day_reading() -> None:
        batch = [
            {
                "entity_id": DAY_SOURCE,
                "old_state": reading("4.0"),
                "new_state": reading("5.0"),
                "created_at": WHEN,
            },
            {
                "entity_id": DAY_SOURCE,
                "old_state": reading("5.0"),
                "new_state": reading("unavailable"),
                "created_at": WHEN,
            },
        ]
        bindings = {"primary": PRIMARY, "scope": "total", "day": DAY_SOURCE}
        day_totals, _month, _hour, _resets = accumulate_energy_totals(batch, {PRIMARY}, bindings, "Asia/Shanghai")
        key = (PRIMARY, "2026-11-28")
        entry = day_totals.get(key)
        check("当天有读数行", entry is not None, str(day_totals))
        check("unavailable 不覆盖真实读数", entry is not None and entry["kwh"] == 5.0, str(entry))
        check("读数来源标记为 reading", entry is not None and entry["mode"] == "reading", str(entry))


    def main() -> int:
        test_reading_helper_distinguishes_unreadable()
        test_volume_and_gwh_units_convert()
        test_unavailable_does_not_zero_day_reading()
        report("能耗读数")
        return 0
    main()


def _energy_report_scope() -> None:


    from datetime import UTC, datetime
    from types import SimpleNamespace
    from typing import Any

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.energy.report import EnergyReportExtraMixin
    from homeos.backend.api.modules.energy.store import _guard_hourly_rows


    class FakeResult:
        def __init__(self, rows: list[tuple[Any, ...]]) -> None:
            self._rows = rows

        def all(self) -> list[tuple[Any, ...]]:
            return self._rows


    class FakeSession:
        def __init__(self, rows: list[tuple[Any, ...]]) -> None:
            self._rows = rows

        def execute(self, *_args: Any, **_kwargs: Any) -> FakeResult:
            return FakeResult(self._rows)


    class FakeReport(EnergyReportExtraMixin):
        """只提供报表层依赖的宿主替身（真实方法解析，便于验证 ``self.`` 调用）。"""

        def __init__(self, bindings: dict[str, Any]) -> None:
            self._ops = {"homeTimezone": "Asia/Shanghai"}
            self._bindings = bindings

        def _resolve_energy_bindings(self) -> dict[str, Any]:
            return self._bindings


    def report_owner(bindings: dict[str, Any]) -> FakeReport:
        return FakeReport(bindings)


    def period(start: datetime, end: datetime) -> dict[str, Any]:
        return {"start": start, "end": end}


    def rows_for(value_by_day: list[tuple[str, float]]) -> list[tuple[Any, ...]]:
        """构造 (entity_id, created_at, state_diff, new_state) 行；一天一条末次读数。"""
        rows: list[tuple[Any, ...]] = []
        for day, value in value_by_day:
            created = datetime.fromisoformat(f"{day}T12:00:00").replace(tzinfo=UTC)
            rows.append(("sensor.ele_daily", created, f"0→{value}", None))
        return rows


    def read(owner: FakeReport, value_by_day: list[tuple[str, float]]) -> list[dict[str, Any]]:
        session = FakeSession(rows_for(value_by_day))
        start = datetime(2026, 1, 1, tzinfo=UTC)
        end = datetime(2026, 1, 10, tzinfo=UTC)
        return owner._read_energy_deltas(session, period(start, end), ["sensor.ele_daily"])


    def test_day_scope_readings_are_not_double_diffed() -> None:
        """日累计表：每天读数就是当天用量，不能被再差分。"""
        owner = report_owner({"primary": "sensor.ele_daily", "scope": "day", "day": "", "month": ""})
        result = read(owner, [("2026-01-01", 12.0), ("2026-01-02", 15.0), ("2026-01-03", 9.0)])
        by_date = {item["date"]: item["delta"] for item in result}
        check("日口径 1/1 = 12", by_date["2026-01-01"] == 12.0, str(by_date))
        check("日口径 1/2 = 15（不是 3）", by_date["2026-01-02"] == 15.0, str(by_date))
        check("日口径 1/3 = 9（不是负数或 0）", by_date["2026-01-03"] == 9.0, str(by_date))


    def test_total_scope_still_diffs() -> None:
        """累计口径必须继续差分，否则会把表底当天用量。"""
        owner = report_owner({"primary": "sensor.ele_daily", "scope": "total", "day": "", "month": ""})
        result = read(owner, [("2026-01-01", 100.0), ("2026-01-02", 103.0), ("2026-01-03", 109.0)])
        by_date = {item["date"]: item["delta"] for item in result}
        check("首日无前序读数记 0", by_date["2026-01-01"] == 0.0, str(by_date))
        check("累计口径 1/2 = 3", by_date["2026-01-02"] == 3.0, str(by_date))
        check("累计口径 1/3 = 6", by_date["2026-01-03"] == 6.0, str(by_date))


    def test_month_scope_reset_counts_new_value() -> None:
        """月累计表在每月 1 日必然负跳变：那一天不能永远记 0。"""
        owner = report_owner({"primary": "sensor.ele_daily", "scope": "month", "day": "", "month": ""})
        result = read(
            owner,
            [("2026-01-30", 400.0), ("2026-01-31", 420.0), ("2026-02-01", 8.0), ("2026-02-02", 20.0)],
        )
        by_date = {item["date"]: item["delta"] for item in result}
        check("月口径正常增量", by_date["2026-01-31"] == 20.0, str(by_date))
        check("跨月复位日取复位后读数（8）而不是 0", by_date["2026-02-01"] == 8.0, str(by_date))
        check("复位次日恢复差分", by_date["2026-02-02"] == 12.0, str(by_date))


    def test_guard_hourly_prunes_only_excess() -> None:
        """被拒日只剪掉超量部分，同日正常小时必须保留。

        异常跳变只落在**一个**小时里；整日全扔会让同日其它小时的用电从峰谷计价里
        凭空消失（表现为「那天峰段电费莫名偏低」）。
        """
        accepted = {("sensor.ele", "2026-01-01"): {"kwh": 2.0, "count": 4}}
        hour_totals = {
            ("sensor.ele", "2026-01-01 10"): {"kwh": 1.0, "count": 2},
            ("sensor.ele", "2026-01-01 11"): {"kwh": 1.0, "count": 2},
            # 异常日：03 点那一桶是幻影电量，其余小时真实。
            ("sensor.ele", "2026-01-02 03"): {"kwh": 3000.0, "count": 1},
            ("sensor.ele", "2026-01-02 10"): {"kwh": 2.0, "count": 2},
            ("sensor.ele", "2026-01-02 11"): {"kwh": 3.0, "count": 2},
        }
        caps = {("sensor.ele", "2026-01-02"): 300.0}
        kept = _guard_hourly_rows(accepted, hour_totals, caps)
        check("幻影小时桶被剪掉", ("sensor.ele", "2026-01-02 03") not in kept, str(kept))
        check("同日正常小时保留", ("sensor.ele", "2026-01-02 10") in kept, str(kept))
        check("同日正常小时保留（2）", ("sensor.ele", "2026-01-02 11") in kept, str(kept))
        check("放行日不受影响", ("sensor.ele", "2026-01-01 10") in kept, str(kept))
        check("剪完不超上限", sum(v["kwh"] for k, v in kept.items() if k[1].startswith("2026-01-02")) <= 300.0)


    def test_guard_hourly_noop_when_all_accepted() -> None:
        accepted = {("sensor.ele", "2026-01-01"): {"kwh": 2.0, "count": 4}}
        hour_totals = {("sensor.ele", "2026-01-01 10"): {"kwh": 1.0, "count": 2}}
        kept = _guard_hourly_rows(accepted, hour_totals, {})
        check("没有异常日时小时桶原样保留", kept == hour_totals, str(kept))
        check("空输入不抛错", _guard_hourly_rows({}, {}, {}) == {})


    def test_direct_grain_entities_from_bindings() -> None:
        owner = report_owner({"primary": "sensor.p", "scope": "day", "day": "sensor.d", "month": "sensor.m"})
        direct = owner._energy_direct_grain_entities()
        check("day 口径主表视为直接读数", "sensor.p" in direct, str(direct))
        check("显式日佐证表视为直接读数", "sensor.d" in direct, str(direct))
        check("月佐证表不视为直接读数", "sensor.m" not in direct, str(direct))

        total_owner = report_owner({"primary": "sensor.p", "scope": "total", "day": "", "month": ""})
        check("累计口径主表不做直接读数", total_owner._energy_direct_grain_entities() == set())

        # 绑定读取失败要保守回落到「累计口径」，不能把日表当真值。``Any``：这是只提供 ``_resolve_energy_bindings`` 的替身，不是完整的报表宿主。
        broken: Any = SimpleNamespace()
        broken._resolve_energy_bindings = lambda: (_ for _ in ()).throw(RuntimeError("boom"))
        check("绑定读取失败时保守返回空集", EnergyReportExtraMixin._energy_direct_grain_entities(broken) == set())


    def main() -> int:
        test_day_scope_readings_are_not_double_diffed()
        test_total_scope_still_diffs()
        test_month_scope_reset_counts_new_value()
        test_guard_hourly_prunes_only_excess()
        test_guard_hourly_noop_when_all_accepted()
        test_direct_grain_entities_from_bindings()
        report("能耗报表口径与小时桶护栏")
        return 0
    main()


def _energy_utility_month() -> None:


    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.energy.sgcc import (
        UtilityAccount,
        collect_utility_series,
        parse_daily_graph,
        parse_list_attribute,
        parse_monthly_graph,
    )

    TODAY = "2026-11-28"
    PRIMARY = "sensor.house_ele_total"


    def build_account() -> UtilityAccount:
        return UtilityAccount(
            key="8107",
            family_key="8107",
            source_entity_id=PRIMARY,
            # 日列表只到昨天（国网常见口径），不含今天
            daily={"2026-11-26": 5.0, "2026-11-27": 4.0},
            monthly={"2026-10": 300.0, "2026-11": 110.0},
        )


    def test_current_month_is_soft() -> None:
        series = collect_utility_series({"8107": build_account()}, {PRIMARY}, today=TODAY)
        check("当月进入 current_months", series.current_months.get(PRIMARY, {}).get("2026-11") == 110.0, str(series.current_months))
        check(
            "当月不再进 authoritative_months（否则会下调实时月行）",
            "2026-11" not in series.authoritative_months.get(PRIMARY, {}),
            str(series.authoritative_months),
        )


    def test_history_month_stays_authoritative() -> None:
        series = collect_utility_series({"8107": build_account()}, {PRIMARY}, today=TODAY)
        check(
            "历史月仍是账单级权威值",
            series.authoritative_months.get(PRIMARY, {}).get("2026-10") == 300.0,
            str(series.authoritative_months),
        )


    def test_current_month_uses_explicit_value_not_partial_sum() -> None:
        """当月日列表只有两天：不能因为「读到几天」就把月总量算成那两天之和。"""
        series = collect_utility_series({"8107": build_account()}, {PRIMARY}, today=TODAY)
        month_value = series.current_months.get(PRIMARY, {}).get("2026-11")
        check("当月取月列表值而不是日行求和", month_value == 110.0, str(series.current_months))


    def test_yesterday_still_authoritative_day() -> None:
        series = collect_utility_series({"8107": build_account()}, {PRIMARY}, today=TODAY)
        check(
            "昨天仍是权威日",
            series.authoritative_days.get(PRIMARY, {}).get("2026-11-27") == 4.0,
            str(series.authoritative_days),
        )
        check("今天不在权威日里", "2026-11-28" not in series.authoritative_days.get(PRIMARY, {}), str(series.authoritative_days))


    def test_zero_usage_days_are_kept() -> None:
        daily = parse_daily_graph({"graph": [{"day": "20261101", "ele": 0}, {"day": "20261102", "ele": 3}]})
        monthly = parse_monthly_graph({"graph": [{"day": "202610", "ele": 0}, {"day": "202611", "ele": 4}]})
        listed = parse_list_attribute([{"day": "2026-11-01", "usage": 0}, {"day": "2026-11-02", "usage": 3}], "daylist")
        check("graph 日列表保留 0 用量", daily.get("2026-11-01") == 0.0, str(daily))
        check("graph 月列表保留 0 用量", monthly.get("2026-10") == 0.0, str(monthly))
        check("daylist 保留 0 用量", listed.get("2026-11-01") == 0.0, str(listed))

        account = UtilityAccount(
            key="8107",
            family_key="8107",
            source_entity_id=PRIMARY,
            daily={"2026-10-30": 0.0, "2026-10-31": 0.0},
            monthly={"2026-10": 0.0},
        )
        series = collect_utility_series({"8107": account}, {PRIMARY}, today=TODAY)
        check(
            "0 用量日仍写入权威日",
            series.authoritative_days.get(PRIMARY, {}).get("2026-10-31") == 0.0,
            str(series.authoritative_days),
        )
        check(
            "0 用量历史月仍写入权威月",
            series.authoritative_months.get(PRIMARY, {}).get("2026-10") == 0.0,
            str(series.authoritative_months),
        )


    def main() -> int:
        test_current_month_is_soft()
        test_history_month_stays_authoritative()
        test_current_month_uses_explicit_value_not_partial_sum()
        test_yesterday_still_authoritative_day()
        test_zero_usage_days_are_kept()
        report("电费账户当月口径")
        return 0
    main()


def main() -> int:
    _energy_cost()
    _energy_guard()
    _energy_hourly()
    _energy_reading()
    _energy_report_scope()
    _energy_utility_month()
    report("能耗")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
