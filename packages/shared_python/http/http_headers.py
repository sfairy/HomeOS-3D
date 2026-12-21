"""HTTP 头解析原语（两个后端与中间件共用）。"""

from __future__ import annotations

__all__ = ["parse_content_length"]


def parse_content_length(raw: str | bytes | None) -> int | None:
    """解析 ``Content-Length``；缺失 / 非法 / 负数返回 ``None``。"""
    if raw is None:
        return None
    if isinstance(raw, bytes):
        try:
            raw = raw.decode("latin-1")
        except UnicodeDecodeError:
            return None
    text = raw.strip()
    if not text:
        return None
    try:
        value = int(text)
    except ValueError:
        return None
    return value if value >= 0 else None
