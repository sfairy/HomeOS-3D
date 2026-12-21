from __future__ import annotations

from datetime import datetime

from shared_python.runtime.clock import naive_utc, naive_utc_now

__all__ = ["iso", "iso_micro", "iso_z", "naive_utc", "utcnow"]


def utcnow() -> datetime:
    """返回 naive UTC 时间，便于 SQLite 存储与比较。"""
    return naive_utc_now()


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
