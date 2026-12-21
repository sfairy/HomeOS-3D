"""UTC 时间真源：``utc_now`` 带时区，``naive_utc_now`` / ``naive_utc`` 供 SQLite 列使用。"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import overload

__all__ = ["naive_utc", "naive_utc_now", "utc_now"]


def utc_now() -> datetime:
    """当前 UTC 时间（带时区）。"""
    return datetime.now(UTC)


def naive_utc_now() -> datetime:
    """当前 UTC 时间（naive，与 SQLite 的无时区 ``DateTime`` 列同口径）。"""
    return datetime.now(UTC).replace(tzinfo=None)


@overload
def naive_utc(value: datetime) -> datetime: ...


@overload
def naive_utc(value: None) -> None: ...


def naive_utc(value: datetime | None) -> datetime | None:
    """带时区的值换算到 UTC 后去掉时区；``None`` 与 naive 原样返回。"""
    if value is None or value.tzinfo is None:
        return value
    return value.astimezone(UTC).replace(tzinfo=None)
