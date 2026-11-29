from __future__ import annotations

from datetime import UTC, datetime

__all__ = ["iso", "iso_micro", "iso_z", "naive_utc", "utcnow"]


def utcnow() -> datetime:
    """返回 naive UTC 时间，便于 SQLite 存储与比较。"""
    return datetime.now(UTC).replace(tzinfo=None)


def naive_utc(value: datetime | None) -> datetime | None:
    """时区归一的**唯一**实现：带时区的值先换算到 UTC，再去掉时区。"""
    if value is None or value.tzinfo is None:
        return value
    return value.astimezone(UTC).replace(tzinfo=None)


def iso(value: datetime | None) -> str | None:
    """序列化为参考站风格的无时区 ISO 字符串。"""
    normalized = naive_utc(value)
    return None if normalized is None else normalized.strftime("%Y-%m-%dT%H:%M:%S")


def iso_micro(value: datetime | None) -> str | None:
    """带微秒的无时区 ISO 字符串。"""
    normalized = naive_utc(value)
    return None if normalized is None else normalized.strftime("%Y-%m-%dT%H:%M:%S.%f")


def iso_z(value: datetime | None) -> str | None:
    """带 Z 后缀的 ISO 字符串，授权协议要求。"""
    text = iso_micro(value)
    return None if text is None else f"{text}Z"
