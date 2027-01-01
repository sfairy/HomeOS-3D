"""时间序列分桶：把 SQL 的桶键文本聚合成补零的 ``(ts, count, label)`` 序列。

为什么单独成模块：通知统计（``homeos/backend/api/modules/notifications/config_loader.py``）与事件日志报表
（``homeos/backend/api/modules/logs/event_log_report.py``）各有一份逐字相同的实现——同一段
``strptime(text[:13], "%Y-%m-%d %H")`` 去重解析、同一个补齐空桶的 while 循环、同一套
``HH:00`` / ``M/D`` 刻度文本。两份实现分别演进后，同一个 24 小时窗口在两个页面会出现
不同的刻度或总点数，而这类「差一个小时」的偏差在截图对比里几乎看不出来。

坐标轴约定（与前端 ``homeos/frontend/src/modules/events/model/analytics.ts`` / ``homeos/frontend/src/modules/notifications/model/analytics.ts`` 一致）：
- 桶键是**墙钟文本**，按 UTC 解释成毫秒（SQL 侧先把 UTC 存储值平移家庭时区偏移再截取，
  两者相抵，因此坐标轴也必须是「墙钟字段按 UTC 解释」的毫秒）；
- 小时粒度窗口 ≤48 小时，更长按天；
- 空桶补零，但**窗口外**的桶不补（SQL 已按时间过滤，多出来的只会是取整溢出的半桶）。

本模块不 import 任何后端模块：依赖方向只能是「后端 → shared_py」。
"""

from __future__ import annotations

from collections.abc import Callable
from datetime import UTC, datetime, timedelta, tzinfo
from typing import Any

#: 小时粒度。
HOUR = "hour"
#: 天粒度。
DAY = "day"

HOUR_MS = 3_600_000
DAY_MS = 86_400_000
#: 窗口不超过 48 小时按小时看，更长按天看：通知统计与事件日志报表共用这一分档。
HOUR_BUCKET_WINDOW_LIMIT_HOURS = 48


def resolve_granularity(window_hours: int) -> str:
    """按窗口长度选择颗粒度：≤48 小时用小时桶，否则用天桶。"""
    return HOUR if window_hours <= HOUR_BUCKET_WINDOW_LIMIT_HOURS else DAY


def granularity_ms(granularity: str) -> int:
    """桶宽度（毫秒）。"""
    return HOUR_MS if granularity == HOUR else DAY_MS


def parse_bucket_key(bucket_key: Any, granularity: str) -> int | None:
    """桶键文本 → 毫秒时间戳；空值或格式不符返回 ``None``。

    小时桶只取前 13 个字符（``2026-10-15 20``），天桶取前 10 个（``2026-10-15``）；
    被丢弃的后缀总是 0，所以按 UTC 解释即为该桶起点。
    """
    if not bucket_key:
        return None
    text = str(bucket_key)
    try:
        if granularity == HOUR:
            parsed = datetime.strptime(text[:13], "%Y-%m-%d %H")
        else:
            parsed = datetime.strptime(text[:10], "%Y-%m-%d")
    except ValueError:
        return None
    return int(parsed.replace(tzinfo=UTC).timestamp() * 1000)


def floor_local(moment: datetime, granularity: str) -> datetime:
    """按**墙上时钟**取整到小时 / 天的起点（时区由入参的 aware datetime 决定）。"""
    if granularity == HOUR:
        return moment.replace(minute=0, second=0, microsecond=0)
    return moment.replace(hour=0, minute=0, second=0, microsecond=0)


def format_time_label(timestamp_ms: int, granularity: str) -> str:
    """UTC 坐标轴上的刻度文本：小时桶 ``HH:00``，天桶 ``M/D``。"""
    moment = datetime.fromtimestamp(timestamp_ms / 1000, tz=UTC)
    if granularity == HOUR:
        return f"{moment.hour:02d}:00"
    return f"{moment.month}/{moment.day}"


def format_local_label(timestamp_ms: int, granularity: str, tz: tzinfo | None) -> str:
    """家庭时区墙钟上的刻度文本；``tz`` 为 ``None`` 时用本机时区。"""
    moment = datetime.fromtimestamp(timestamp_ms / 1000, tz=UTC)
    local = moment.astimezone(tz) if tz is not None else moment.astimezone()
    if granularity == HOUR:
        return f"{local.hour:02d}:00"
    return f"{local.month}/{local.day}"


def format_series(buckets: dict[int, int], label: Callable[[int], str]) -> list[dict[str, Any]]:
    """把 ``ts → count`` 排成升序的三字段序列。"""
    return [{"ts": ts, "count": count, "label": label(ts)} for ts, count in sorted(buckets.items())]


def build_time_series(
    rows: list[tuple[Any, int]],
    window_hours: int,
    now_ms: int,
    *,
    granularity: str | None = None,
) -> list[dict[str, Any]]:
    """UTC 坐标轴：``rows`` 是 SQL 产出的 ``(桶键文本, 计数)``，``now_ms`` 与桶键同坐标。

    窗口外的桶不补；窗口内空桶补零，因此返回长度固定为「窗口覆盖的桶数」。
    """
    gran = granularity or resolve_granularity(window_hours)
    step = granularity_ms(gran)
    start = (now_ms - window_hours * HOUR_MS) // step * step
    end = now_ms // step * step
    buckets: dict[int, int] = dict.fromkeys(range(start, end + 1, step), 0)
    overflow: dict[int, int] = {}
    for bucket_key, count in rows:
        parsed = parse_bucket_key(bucket_key, gran)
        if parsed is None:
            continue
        key = parsed // step * step
        if key in buckets:
            buckets[key] += int(count)
        else:
            overflow[key] = overflow.get(key, 0) + int(count)
    if overflow:
        buckets.update(overflow)
        return format_series(buckets, lambda ts: format_time_label(ts, gran))
    moment = datetime.fromtimestamp(start / 1000, tz=UTC)
    hour_step = gran == HOUR
    series: list[dict[str, Any]] = []
    for ts in range(start, end + 1, step):
        label = f"{moment.hour:02d}:00" if hour_step else f"{moment.month}/{moment.day}"
        series.append({"ts": ts, "count": buckets[ts], "label": label})
        moment += timedelta(hours=1) if hour_step else timedelta(days=1)
    return series


__all__ = [
    "DAY",
    "DAY_MS",
    "HOUR",
    "HOUR_BUCKET_WINDOW_LIMIT_HOURS",
    "HOUR_MS",
    "build_time_series",
    "floor_local",
    "format_local_label",
    "format_series",
    "format_time_label",
    "granularity_ms",
    "parse_bucket_key",
    "resolve_granularity",
]
