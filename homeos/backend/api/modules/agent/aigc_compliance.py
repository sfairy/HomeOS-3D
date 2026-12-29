"""AIGC 地区限制守卫（对齐上游 ``aigc-compliance.util.js``）。

地区定制版前端会在请求头带 ``x-aura-aigc-restricted: 1``，服务端在鉴权之后、
发起任何 LLM / TTS 外部请求或流式响应之前拒绝。上游 ``POST /agent/voice-chat``
未挂该守卫，本项目保持一致。
"""

from __future__ import annotations

from fastapi import Request

from ...platform.http.errors import BusinessException, ErrorCode

AIGC_RESTRICTED_HEADER = "x-aura-aigc-restricted"
AIGC_RESTRICTED_MESSAGE = "当前地区版本暂不支持此功能"


def assert_aigc_allowed(request: Request) -> None:
    """命中地区限制头时抛 403；多值头中任一值为 ``1`` 即命中。"""
    headers = getattr(request, "headers", None)
    if headers is None:
        return
    getlist = getattr(headers, "getlist", None)
    values: list[object]
    if callable(getlist):
        raw_values = getlist(AIGC_RESTRICTED_HEADER)
        values = list(raw_values) if isinstance(raw_values, (list, tuple)) else []
    else:
        raw = headers.get(AIGC_RESTRICTED_HEADER) if hasattr(headers, "get") else None
        values = list(raw) if isinstance(raw, (list, tuple)) else ([raw] if raw is not None else [])
    if any(str(value).strip() == "1" for value in values):
        raise BusinessException(ErrorCode.FORBIDDEN, AIGC_RESTRICTED_MESSAGE)


__all__ = ["AIGC_RESTRICTED_HEADER", "AIGC_RESTRICTED_MESSAGE", "assert_aigc_allowed"]
