#!/usr/bin/env python3
"""时区口径与「过程数据」口径自检。

三处都曾经写死或被漏掉，且都是**静默**错误（不报错、只是数据不对）：

1. 推送时间戳写死 ``Asia/Shanghai`` —— 非东八区部署的推送正文时间与通知中心 /
   事件日志 / 报表全部对不上；
2. MoviePilot 入库时间戳对带偏移的输入直接 ``replace(tzinfo=None)`` ——
   ``+08:00`` 的记录被当成 UTC，通知晚 8 小时、清理边界偏移；
3. ``event_log_stats_hourly.bucketUtc`` 默认空串，而清理用字符串比较 ——
   空串恒小于任何 cutoff，第一轮就把历史行整批删掉。
"""

from __future__ import annotations

from _selftest_harness import check, ensure_repo_on_path, report

ensure_repo_on_path()

from homeos.backend.src.domains.backup.scope import EXCLUDED_DB_TABLES
from homeos.backend.src.domains.media.service import _parse_time
from homeos.backend.src.platform.core.runtime import home_time as push_time


def test_push_timezone_provider() -> None:
    push_time.configure_default_timezone_provider(lambda: "America/New_York")
    ny = push_time.format_push_timestamp("2026-01-01T00:00:00+00:00")
    check("推送时间跟随注入的家庭时区", ny == "2025-12-31 19:00:00", ny)

    # 显式 timezone 参数优先于 provider
    explicit = push_time.format_push_timestamp("2026-01-01T00:00:00+00:00", timezone="Asia/Tokyo")
    check("显式 timezone 优先", explicit == "2026-01-01 09:00:00", explicit)

    # provider 抛错 / 返回非法值：回落兜底，不能崩
    def boom():
        raise RuntimeError("config unavailable")

    push_time.configure_default_timezone_provider(boom)
    fallback = push_time.format_push_timestamp("2026-01-01T00:00:00+00:00")
    check("provider 抛错时回落到兜底时区", fallback == "2026-01-01 08:00:00", fallback)

    push_time.configure_default_timezone_provider(lambda: "Not/AZone")
    check("非法时区名回落兜底", push_time.format_push_timestamp("2026-01-01T00:00:00+00:00") == "2026-01-01 08:00:00")

    push_time.configure_default_timezone_provider(None)
    check("取消注入后回落兜底", push_time.format_push_timestamp("2026-01-01T00:00:00+00:00") == "2026-01-01 08:00:00")


def test_moviepilot_time_keeps_offset() -> None:
    shifted = _parse_time("2026-01-01T10:00:00+08:00")
    check("+08:00 换算成 UTC（不再当成本地时刻）", str(shifted) == "2026-01-01 02:00:00", str(shifted))
    zulu = _parse_time("2026-01-01T10:00:00Z")
    check("Z 结尾按 UTC", str(zulu) == "2026-01-01 10:00:00", str(zulu))
    naive = _parse_time("2026-01-01T10:00:00")
    check("无时区按 UTC 解释", str(naive) == "2026-01-01 10:00:00", str(naive))


def test_process_data_backup_scope() -> None:
    """小时能耗与日用水都是「观测历史」，与 daily/monthly 同一判据。"""
    check("能耗小时行不进备份", "energy_usage_hourly" in EXCLUDED_DB_TABLES)
    check("日用水不进备份", "water_usage_daily" in EXCLUDED_DB_TABLES)
    check("日/月能耗仍不进备份", "energy_usage_daily" in EXCLUDED_DB_TABLES and "energy_usage_monthly" in EXCLUDED_DB_TABLES)


def main() -> int:
    test_push_timezone_provider()
    test_moviepilot_time_keeps_offset()
    test_process_data_backup_scope()
    report("时区与过程数据口径")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
