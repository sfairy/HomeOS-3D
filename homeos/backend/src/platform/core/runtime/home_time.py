"""家庭时区的时间戳格式化（口径对齐 ``common/utils/push-time.util.ts``）。

放在 platform 而非 ``domains/notification``：调用方横跨地震、通知渠道与装配层，
留在通知域会让 ``earthquake → notification → earthquake`` 形成环（本模块只有纯函数与
一次时区读取器注入，没有任何域语义）。

## 时区

默认 ``Asia/Shanghai``，但**优先读家庭时区**（``ops.homeTimezone``）：

推送正文里的时间戳是给住户看的。部署不在东八区时，写死上海会让「刚才 22:00 的告警」
显示成另一个时间 —— 与通知中心、事件日志、报表用的是同一份家庭时区，却只有推送这一处
不同口径。调用方可通过 ``timezone`` 参数显式指定；未指定时由 ``configure_default_timezone``
注入的家庭时区生效。
"""

from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Any
from zoneinfo import ZoneInfo

#: 推送时间戳的兜底时区（家庭时区未注入 / 非法时使用）。
PUSH_TIME_ZONE = "Asia/Shanghai"

#: 家庭时区读取器（``Callable[[], str | None]``）。由装配层注入为
#: ``lambda: app_config.get_home_timezone()`` —— 每次格式化现取，配置热更新
#: （改 ``ops.homeTimezone``）无需额外监听即可生效。
_time_zone_provider: Any = None


def configure_default_timezone_provider(provider: Any) -> None:
    """注入家庭时区读取器；传 ``None`` 取消注入（回落 ``PUSH_TIME_ZONE``）。"""
    global _time_zone_provider
    _time_zone_provider = provider if callable(provider) else None


def _active_time_zone(timezone: Any = None) -> str:
    explicit = str(timezone or "").strip()
    if explicit:
        return explicit
    provider = _time_zone_provider
    if callable(provider):
        try:
            from_provider = str(provider() or "").strip()
        except Exception:  # 配置读失败按兜底处理
            from_provider = ""
        if from_provider:
            try:
                ZoneInfo(from_provider)
            except Exception:
                pass
            else:
                return from_provider
    return PUSH_TIME_ZONE


_TIMESTAMP_PREFIX_RE = re.compile(r"^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\]")


def _to_valid_datetime(value: Any) -> datetime | None:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value if value.tzinfo is not None else value.replace(tzinfo=UTC)
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        try:
            return datetime.fromtimestamp(value / 1000, tz=UTC)
        except (OverflowError, OSError, ValueError):  # fmt: skip
            return None
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        try:
            numeric = float(text)
        except ValueError:
            numeric = None
        if numeric is not None:
            return _to_valid_datetime(numeric)
        try:
            parsed = datetime.fromisoformat(text)
        except ValueError:
            return None
        return parsed if parsed.tzinfo is not None else parsed.replace(tzinfo=UTC)
    return None


def _local(value: datetime, timezone: Any = None) -> datetime:
    try:
        return value.astimezone(ZoneInfo(_active_time_zone(timezone)))
    except Exception:
        return value.astimezone(UTC)


def format_push_timestamp(value: Any = None, *, timezone: Any = None) -> str:
    """推送时间戳：``YYYY-MM-DD HH:mm:ss``（家庭时区，兜底 Asia/Shanghai）。"""
    moment = _local(_to_valid_datetime(value) or datetime.now(UTC), timezone)
    return moment.strftime("%Y-%m-%d %H:%M:%S")


def format_time_only(value: Any = None, fallback: str | None = None, *, timezone: Any = None) -> str:
    """仅时间：``HH:mm:ss``（家庭时区）；缺失/非法时返回 fallback。"""
    valid = _to_valid_datetime(value)
    if valid is None:
        if fallback is None:
            return _local(datetime.now(UTC), timezone).strftime("%H:%M:%S")
        return str(fallback)
    return _local(valid, timezone).strftime("%H:%M:%S")


def with_push_timestamp(message: str, value: Any = None, *, timezone: Any = None) -> str:
    """为主动推送正文前置时间戳前缀 ``[YYYY-MM-DD HH:mm:ss] ``。"""
    text = str(message or "").strip()
    if not text:
        return ""
    if _TIMESTAMP_PREFIX_RE.match(text):
        return text
    return f"[{format_push_timestamp(value, timezone=timezone)}] {text}"


__all__ = [
    "PUSH_TIME_ZONE",
    "configure_default_timezone_provider",
    "format_push_timestamp",
    "format_time_only",
    "with_push_timestamp",
]
