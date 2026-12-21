"""HA 路由聚合入口：组合连接、实体、区域与运行时 WebSocket 子路由。"""

from __future__ import annotations

from fastapi import APIRouter

from . import ha_areas, ha_connection, ha_entities, ha_runtime_ws
from .ha_connection import save_connection
from .ha_entities import ha_catalog_status
from .ha_runtime_ws import websocket_origin_allowed, websocket_viewer

router = APIRouter(prefix="/ha", tags=["home-assistant"])
router.include_router(ha_connection.router)
router.include_router(ha_entities.router)
router.include_router(ha_areas.router)
runtime_router = ha_runtime_ws.runtime_router

__all__ = [
    "ha_catalog_status",
    "router",
    "runtime_router",
    "save_connection",
    "websocket_origin_allowed",
    "websocket_viewer",
]
