"""JS ``JSON.stringify`` 兼容序列化：紧凑分隔符、不转义中文。"""

from __future__ import annotations

import json
from typing import Any

__all__ = ["js_stringify"]

_MISSING = object()


def js_stringify(
    value: Any,
    *,
    default: Any = _MISSING,
    fallback: str | None = "",
) -> str | None:
    """对齐 JS ``JSON.stringify``；序列化失败返回 ``fallback``（默认等价空串 / undefined）。"""
    kwargs: dict[str, Any] = {"ensure_ascii": False, "separators": (",", ":")}
    if default is not _MISSING:
        kwargs["default"] = default
    try:
        return json.dumps(value, **kwargs)
    except (TypeError, ValueError):
        return fallback
