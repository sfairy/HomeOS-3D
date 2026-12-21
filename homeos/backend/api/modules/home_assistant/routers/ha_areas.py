"""HA 区域管理接口。"""

from __future__ import annotations

import json
import logging
from typing import Any

from fastapi import APIRouter, Request
from sqlalchemy import select

from ..ha.integration.area_admin import (
    persist_area_delete,
    persist_area_entity_order,
    persist_area_sort,
    persist_area_update,
    persist_area_upsert,
)
from ..ha.integration.connection_query import active_connection
from ....dependencies import (
    DatabaseSession,
    LicensedUser,
)
from ....platform.contracts.api_payloads import (
    HAAreaCreateRequest,
    HAAreaEntitiesRequest,
    HAAreaEntitySortRequest,
    HAAreaSortRequest,
    HAAreaUpdateRequest,
)
from ....platform.database.database import Database
from ....platform.database.exec import run_db
from ....platform.database.models import (
    HAArea,
)
from ....platform.runtime.concurrency import gather_map

logger = logging.getLogger(__name__)

router = APIRouter()


@router.get("/areas")
def list_areas(database: DatabaseSession, _user: LicensedUser) -> dict[str, Any]:
    connection = active_connection(database)
    if connection is None:
        return {"items": []}
    areas = database.scalars(
        select(HAArea)
        .where(HAArea.connection_id == connection.id, HAArea.sync_status == "active")
        .order_by(HAArea.sort_order, HAArea.name)
    )
    return {
        "items": [
            {
                "areaId": item.area_id,
                "name": item.name,
                "icon": item.icon or "",
                "sortOrder": int(item.sort_order or 0),
                "aliases": json.loads(item.aliases_json),
                "status": item.sync_status,
            }
            for item in areas
        ]
    }

def _with_db_session(database_manager: Database, operation: Any, *args: Any, **kwargs: Any) -> Any:
    """在线程内自建并关闭 Session，供异步路由调用同步领域写入函数。"""
    with database_manager.session_factory() as session:
        return operation(session, *args, **kwargs)

def _active_connection_id(database_manager: Database) -> str | None:
    with database_manager.session_factory() as session:
        connection = active_connection(session)
        return connection.id if connection is not None else None

def _persist_area_with_active_connection(database_manager: Database, operation: Any, *args: Any) -> None:
    with database_manager.session_factory() as session:
        connection = active_connection(session)
        if connection is not None:
            operation(session, connection.id, *args)

@router.post("/areas")
async def create_area(
    payload: HAAreaCreateRequest,
    request: Request,
    _user: LicensedUser,
) -> dict[str, Any]:
    """在 HA 建房间，并同步写入本地目录（不必等下一次全量同步）。"""
    connector = request.app.state.studio_ha
    created = await connector.create_area(payload.name.strip(), payload.icon.strip(), payload.aliases)
    area_id = str(created.get("area_id") or created.get("id") or "")
    database_manager = request.app.state.database
    connection_id = await run_db(_active_connection_id, database_manager)
    if connection_id is not None and area_id:
        await run_db(
            _with_db_session,
            database_manager,
            persist_area_upsert,
            connection_id,
            area_id,
            str(created.get("name") or payload.name).strip(),
            str(created.get("icon") or payload.icon or "") or None,
        )
    return {"success": True, "data": {"areaId": area_id, **created}}

@router.put("/areas/sort")
def sort_areas(payload: HAAreaSortRequest, database: DatabaseSession, _user: LicensedUser) -> dict[str, Any]:
    """房间排序：按数组顺序写本地 ``sortOrder``（HA 区域 registry 没有顺序字段）。"""
    connection = active_connection(database)
    if connection is None:
        return {"success": False, "message": "Home Assistant 未配置"}
    # 一次 IN 查询代替逐行 SELECT（原实现是每个 area_id 一条语句）。本路由是同步 `def`：FastAPI 已在线程池里执行，不需要再 to_thread。
    persist_area_sort(database, connection.id, payload.area_ids)
    return {"success": True, "count": len(payload.area_ids)}

@router.put("/areas/{area_id}/entities/sort")
async def sort_area_entities(
    area_id: str,
    payload: HAAreaEntitySortRequest,
    request: Request,
    _user: LicensedUser,
) -> dict[str, Any]:
    """房间内实体排序：按数组顺序写本地覆盖（HA 实体注册表没有排序字段）。"""
    database_manager = request.app.state.database
    connection_id = await run_db(_active_connection_id, database_manager)
    if connection_id is None:
        return {"success": False, "message": "Home Assistant 未配置"}
    await run_db(
        _with_db_session,
        database_manager,
        persist_area_entity_order,
        connection_id,
        area_id,
        payload.entity_ids,
    )
    return {"success": True, "count": len(payload.entity_ids)}

@router.put("/areas/{area_id}")
async def update_area(
    area_id: str,
    payload: HAAreaUpdateRequest,
    request: Request,
    _user: LicensedUser,
) -> dict[str, Any]:
    """改名 / 换图标：写 HA，再更新本地目录。"""
    connector = request.app.state.studio_ha
    updated = await connector.update_area(
        area_id,
        name=payload.name.strip() if payload.name is not None else None,
        icon=payload.icon.strip() if payload.icon is not None else None,
    )
    await run_db(
        _persist_area_with_active_connection,
        request.app.state.database,
        persist_area_update,
        area_id,
        payload.name.strip() if payload.name is not None else None,
        payload.icon.strip() if payload.icon is not None else None,
    )
    return {"success": True, "data": updated}

@router.delete("/areas/{area_id}")
async def delete_area(area_id: str, request: Request, _user: LicensedUser) -> dict[str, Any]:
    """删除房间：先删 HA，再清本地目录。"""
    connector = request.app.state.studio_ha
    await connector.delete_area(area_id)
    await run_db(
        _persist_area_with_active_connection,
        request.app.state.database,
        persist_area_delete,
        area_id,
    )
    return {"success": True}

@router.put("/areas/{area_id}/entities")
async def set_area_entities(
    area_id: str,
    payload: HAAreaEntitiesRequest,
    request: Request,
    _user: LicensedUser,
) -> dict[str, Any]:
    """批量把实体归入房间（逐个调用 HA ``config/entity_registry/update``）。"""
    connector = request.app.state.studio_ha

    async def update_one(entity_id: str, _index: int) -> str:
        try:
            await connector.update_entity_area(entity_id, area_id)
            return ""
        except Exception as exc:
            logger.debug("归区失败 entity=%s: %s", entity_id, exc)
            return entity_id

    results = await gather_map(list(payload.entity_ids), update_one, limit=8, return_exceptions=True)
    failed = [result if isinstance(result, str) and result else str(payload.entity_ids[idx])
              for idx, result in enumerate(results) if not isinstance(result, str) or result]
    updated = len(payload.entity_ids) - len(failed)
    return {"success": not failed, "updated": updated, "failed": failed}
