"""浏览器回传的 HA 连接身份校验（跨入口共享）。"""
from __future__ import annotations

from fastapi import Request

from .errors import BusinessException, ErrorCode, api_error

#: 浏览器回传的 HA 连接身份。与 `access_grant` 响应里的 `haSource` 同源。
HA_SOURCE_HEADER = 'x-habridge-ha-source'

#: 请求体/查询串里的同义字段（`expectedHaSource`，另兼容 snake_case）。
HA_SOURCE_FIELDS = ('expectedHaSource', 'expected_ha_source')


def declared_ha_source(request: Request, expected: str | None = None) -> str:
    """取出「调用方以为自己连的是哪台 HA」。"""
    if expected is not None and str(expected).strip():
        return str(expected).strip()
    header = request.headers.get(HA_SOURCE_HEADER, '')
    if header:
        return header
    for name in HA_SOURCE_FIELDS:
        value = request.query_params.get(name)
        if value:
            return value
    return ''


def require_ha_source(request: Request, expected: str | None = None) -> None:
    """写操作前核对「我以为连的那台 HA」是否仍是当前连接。"""
    hub = getattr(request.app.state, 'state_hub', None)
    if hub is None:
        return
    if hub.source_changed(declared_ha_source(request, expected)):
        raise BusinessException(ErrorCode.CONFLICT, api_error('HA_SOURCE_CHANGED'), 409)


__all__ = ["HA_SOURCE_FIELDS", "HA_SOURCE_HEADER", "declared_ha_source", "require_ha_source"]
