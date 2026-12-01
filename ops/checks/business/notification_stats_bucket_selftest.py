#!/usr/bin/env python3

from __future__ import annotations

from datetime import UTC, datetime

from _selftest_support import check, ensure_repo_on_path, report

ensure_repo_on_path()

from homeos.backend.src.domains.notification.pipeline_support import build_notification_time_series_in_zone

TZ = "Asia/Shanghai"


def ts_ms(text: str) -> int:
    return int(datetime.strptime(text, "%Y-%m-%dT%H:%M:%S").replace(tzinfo=UTC).timestamp() * 1000)


def bucket_for(series: list[dict], timestamp_ms: int) -> dict | None:
    return next((item for item in series if item["ts"] == timestamp_ms), None)


def test_hour_bucket_uses_home_timezone() -> None:
    # 2026-01-01T15:30Z = 东八区 23:30，必须落在本地 23:00 的桶。
    now = ts_ms("2026-01-01T16:00:00")  # 本地 2026-01-02 00:00
    series = build_notification_time_series_in_zone(["2026-01-01T15:30:00.123Z"], 6, TZ, now_ms=now)
    labels = [item["label"] for item in series]
    check("最后一个桶是本地午夜 00:00", labels[-1] == "00:00", str(labels))
    check("23:30 的通知落在本地 23:00 桶", labels[-2] == "23:00", str(labels))
    target = bucket_for(series, ts_ms("2026-01-01T15:00:00"))
    check("本地 23:00 桶计数为 1", target is not None and target["count"] == 1, str(series))


def test_utc_bucketing_would_have_been_wrong() -> None:
    """反向断言：按 UTC 取整会落到 15:00，本实现不得出现该桶。"""
    now = ts_ms("2026-01-01T16:00:00")
    series = build_notification_time_series_in_zone(["2026-01-01T15:30:00Z"], 6, TZ, now_ms=now)
    labels = [item["label"] for item in series]
    check("不出现 UTC 的 15:00 桶", "15:00" not in labels, str(labels))


def test_day_bucket_boundary_is_local_midnight() -> None:
    # 2026-01-01T16:30Z = 本地 2026-01-02 00:30，属于**本地 1 月 2 日**。
    now = ts_ms("2026-01-03T00:00:00")
    series = build_notification_time_series_in_zone(["2026-01-01T16:30:00Z"], 72, TZ, now_ms=now)
    labels = [item["label"] for item in series]
    check("本地跨日后归到 1/2", labels[-2] == "1/2", str(labels))


def test_series_is_monotonic_and_filled() -> None:
    # 本地 21:00 为「现在」，取 4 小时窗口：桶 17:00…21:00（5 个）。
    now = ts_ms("2026-01-01T13:00:00")  # 东八区 21:00
    series = build_notification_time_series_in_zone(
        ["2026-01-01T10:00:00Z", "2026-01-01T12:00:00Z"], 4, TZ, now_ms=now
    )
    stamps = [item["ts"] for item in series]
    check("桶按时间升序", stamps == sorted(stamps), str(stamps))
    check("补齐空桶（4 小时窗口 → 5 个桶）", len(series) == 5, str(len(series)))
    check("总计等于输入条数", sum(item["count"] for item in series) == 2, str(series))
    check("窗口外的时间戳不补刻度", len({item["ts"] for item in series}) == 5, str(stamps))


def test_invalid_timestamp_is_ignored() -> None:
    now = ts_ms("2026-01-01T13:00:00")  # 东八区 21:00
    series = build_notification_time_series_in_zone(["not-a-time", None, "2026-01-01T10:00:00Z"], 4, TZ, now_ms=now)
    check("脏数据不计数也不抛错", sum(item["count"] for item in series) == 1, str(series))


def test_orm_str_datetime_is_parsed() -> None:
    """回归 P1：应用实际传入的是 ``str(datetime)``（空格分隔），不是 ``...Z``。

    旧解析器只用 ``%Y-%m-%dT%H:%M:%S``，于是每条时间戳都解析失败、图表整条为零线。
    这里用 SQLAlchemy/ORM 真实产生的形状建断言。
    """
    now = ts_ms("2026-01-01T13:00:00")  # 东八区 21:00
    orm_text = str(datetime(2026, 1, 1, 10, 30, 0))  # "2026-01-01 10:30:00"
    check("构造的样本是空格分隔", " " in orm_text and "T" not in orm_text, orm_text)

    series = build_notification_time_series_in_zone([orm_text], 4, TZ, now_ms=now)
    check("空格分隔的时间戳被计入", sum(item["count"] for item in series) == 1, str(series))
    # 10:30Z = 本地 18:30，应落在本地 18:00 桶。
    target = bucket_for(series, ts_ms("2026-01-01T10:00:00"))
    check("空格分隔的时间戳落到正确桶", target is not None and target["count"] == 1, str(series))

    # 带微秒的 ORM 输出同样要能解析（SQLite 默认保留微秒）。
    micro = str(datetime(2026, 1, 1, 10, 30, 0, 225286))
    series_micro = build_notification_time_series_in_zone([micro], 4, TZ, now_ms=now)
    check("带微秒的 ORM 输出被计入", sum(item["count"] for item in series_micro) == 1, str(series_micro))

    # 直接传 datetime 对象也要成立（调用方已改为透传 ORM 值）。
    series_obj = build_notification_time_series_in_zone([datetime(2026, 1, 1, 10, 30)], 4, TZ, now_ms=now)
    check("datetime 对象被计入", sum(item["count"] for item in series_obj) == 1, str(series_obj))


def main() -> int:
    test_hour_bucket_uses_home_timezone()
    test_utc_bucketing_would_have_been_wrong()
    test_day_bucket_boundary_is_local_midnight()
    test_series_is_monotonic_and_filled()
    test_invalid_timestamp_is_ignored()
    test_orm_str_datetime_is_parsed()
    report("通知统计分桶")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
