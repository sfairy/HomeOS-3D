"""ISO8601 → epoch 毫秒的唯一解析实现（返回 ``float | None``，失败不抛错）。"""

from __future__ import annotations

from datetime import UTC, datetime

__all__ = ["parse_iso_ms"]


def parse_iso_ms(value: object) -> float | None:
    """解析 ISO8601 字符串为浮点毫秒；空值 / 非法格式返回 ``None``。"""
    text = str(value or "").strip()
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text)
    except (TypeError, ValueError):
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=UTC)
    return parsed.timestamp() * 1000
