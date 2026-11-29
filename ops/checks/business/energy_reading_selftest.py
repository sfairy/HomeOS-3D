#!/usr/bin/env python3

from __future__ import annotations

from datetime import UTC, datetime

from _selftest_support import check, ensure_repo_on_path, report

ensure_repo_on_path()

from homeos.backend.src.domains.client_power.energy_meter import reading_kwh_or_none
from homeos.backend.src.domains.energy.aggregate import accumulate_energy_totals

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
    test_unavailable_does_not_zero_day_reading()
    report("能耗读数")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
