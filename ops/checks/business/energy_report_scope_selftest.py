#!/usr/bin/env python3
"""能耗报表口径与小时桶护栏自检。

覆盖两条 P1：

1. ``_read_energy_deltas`` 曾对**所有**电表做跨日 LAG 差分。日累计表（``meterScope=day``）
   的读数本身就是「今天用了多少」，再差分一次会得到 0 / 负数 —— 报表与首页卡片对不上。
2. 小时桶绕过异常跳变护栏。同一笔首次读数跳变被日护栏丢掉，却留在小时表里被峰谷计价，
   「本月电费」照样被放大。
"""

from __future__ import annotations

import sys
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from homeos.backend.src.domains.energy.store import _guard_hourly_rows
from homeos.backend.src.domains.logs.event_log_report import EventLogReportMixin

CHECKS: list[str] = []


def check(name: str, condition: bool, detail: str = "") -> None:
    if not condition:
        raise AssertionError(f"{name} 失败{('：' + detail) if detail else ''}")
    CHECKS.append(name)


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


class FakeReport(EventLogReportMixin):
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

    # 绑定读取失败要保守回落到「累计口径」，不能把日表当真值。
    # ``Any``：这是只提供 ``_resolve_energy_bindings`` 的替身，不是完整的报表宿主。
    broken: Any = SimpleNamespace()
    broken._resolve_energy_bindings = lambda: (_ for _ in ()).throw(RuntimeError("boom"))
    check("绑定读取失败时保守返回空集", EventLogReportMixin._energy_direct_grain_entities(broken) == set())


def main() -> int:
    test_day_scope_readings_are_not_double_diffed()
    test_total_scope_still_diffs()
    test_month_scope_reset_counts_new_value()
    test_guard_hourly_prunes_only_excess()
    test_guard_hourly_noop_when_all_accepted()
    test_direct_grain_entities_from_bindings()
    print(f"能耗报表口径与小时桶护栏自检通过：{len(CHECKS)} 项")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
