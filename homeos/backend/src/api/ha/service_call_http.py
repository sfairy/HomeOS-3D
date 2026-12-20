"""HA 服务调用的 HTTP 适配器：统一来源校验、授权校验与拒绝映射（主接口与 3D 交互入口共用）。"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any

from fastapi import HTTPException

from ...domains.ha.integration.service_call import ServiceCallRejected, execute_service_call
from ...platform.core.http.ha_source import require_ha_source
from ...platform.security.viewer_scope import ViewerPrincipal, require_viewer_entity


async def dispatch_service_call_http(
    request: Any,
    command: Any,
    *,
    viewer: ViewerPrincipal,
    on_success: Callable[[], None] | None = None,
) -> dict[str, Any]:
    """执行一次控制服务调用，保持两处入口的状态码与 detail 文案完全一致。"""
    require_ha_source(request, command.expected_ha_source)
    try:
        result = await execute_service_call(
            request,
            command,
            access_check=lambda database, entity_id: require_viewer_entity(database, viewer, entity_id),
        )
    except ServiceCallRejected as error:
        raise HTTPException(status_code=error.status_code, detail=error.detail) from error
    if on_success is not None:
        on_success()
    return result


__all__ = ["dispatch_service_call_http"]
