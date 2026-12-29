"""HA 实体目录、历史、同步、健康检查与设备控制接口。"""

from __future__ import annotations

import asyncio
import json
import logging
import threading
import time
from datetime import UTC, datetime, timedelta
from typing import Any

from fastapi import APIRouter, HTTPException, Query, Request, status
from fastapi.responses import Response
from sqlalchemy import func, or_, select

from .service_call_http import dispatch_service_call_http
from ..ha.integration.client import HAClientError
from ..ha.integration.connection_diagnostics import connection_error_message, ha_http_detail
from ..ha.integration.connection_query import active_connection, load_active_connection_snapshot
from ..ha.integration.crypto import CredentialCipherError
from ..ha.integration.numeric_sources import numeric_sources
from ..ha.integration.percentage_sources import percentage_sources
from ..ha.integration.schema import HAServiceCallRequest
from ..ha.integration.state_hub import runtime_source_identity
from ..ha.integration.vacuum_position import RoborockPositionReads
from ...agent.runtime.attribution import mark_local_control_for_request
from ...dashboard.panel.action_rules import valid_ha_entity_id
from ...license import features as feature_codes
from ...studio.interaction3d.access import require_access
from ...studio.interaction3d.control_index import control_component
from ....dependencies import (
    DatabaseSession,
    LicensedUser,
    LicensedViewer,
    ViewerPrincipal,
    require_viewer_project,
    viewer_entity_ids,
)
from ....platform.contracts.api_payloads import (
    HABrowseMediaRequest,
)
from ....platform.database.database import Database
from ....platform.database.exec import run_db
from ....platform.database.models import (
    HAAreaEntityOrder,
    HAConnection,
    HADevice,
    HAEntity,
    HASyncState,
)
from ....platform.http.errors import BusinessException, ErrorCode, api_error
from ....platform.http.fast_json import json_response
from ....platform.security.viewer_scope import require_viewer_entity, revalidate_viewer

logger = logging.getLogger(__name__)

from .ha_connection import load_authorized_entity_context, load_translation_context

router = APIRouter()

#: /history 短期结果缓存：图表会被反复打开，15s 吸收"打开→关掉→再打开"不至于停滞。
HISTORY_CACHE_TTL_SECONDS = 15.0
HISTORY_CACHE_MAX_ENTRIES = 64
_history_cache: dict[tuple[str, int, str], tuple[float, list[dict[str, Any]]]] = {}
_history_cache_lock = threading.Lock()


@router.get("/entities")
def list_entities(
    database: DatabaseSession,
    viewer: LicensedViewer,
    search: str | None = Query(None, max_length=128),
    domain: str | None = Query(None, max_length=64),
    area_id: str | None = Query(None, alias="areaId", max_length=255),
    sync_status: str | None = Query(None, alias="status", max_length=32),
    limit: int = Query(200, ge=1, le=500),
    offset: int = Query(0, ge=0),
) -> dict[str, Any]:
    connection = active_connection(database)
    if connection is None:
        return {"items": [], "total": 0, "limit": limit, "offset": offset}
    filters = [HAEntity.connection_id == connection.id]
    allowed_entity_ids = viewer_entity_ids(database, viewer)
    if allowed_entity_ids is not None:
        if not allowed_entity_ids:
            return {"items": [], "total": 0, "limit": limit, "offset": offset}
        filters.append(HAEntity.entity_id.in_(allowed_entity_ids))
    if search:
        pattern = f"%{search.strip()}%"
        filters.append(or_(HAEntity.entity_id.ilike(pattern), HAEntity.name.ilike(pattern)))
    if domain:
        filters.append(HAEntity.domain == domain)
    if area_id:
        filters.append(HAEntity.area_id == area_id)
    if sync_status:
        filters.append(HAEntity.sync_status == sync_status)
    query = select(HAEntity).where(*filters)
    if area_id:
        # 房间内按本地顺序覆盖；没有覆盖的实体排在后面（再按域 + 实体名）。用子查询只取当前房间的行，避免大户型下 join 全表。
        order_sub = (
            select(HAAreaEntityOrder.entity_id, HAAreaEntityOrder.sort_order)
            .where(HAAreaEntityOrder.connection_id == connection.id, HAAreaEntityOrder.area_id == area_id)
            .subquery()
        )
        query = query.outerjoin(order_sub, order_sub.c.entity_id == HAEntity.entity_id).order_by(
            func.coalesce(order_sub.c.sort_order, 1_000_000),
            HAEntity.domain,
            HAEntity.entity_id,
        )
    else:
        query = query.order_by(HAEntity.domain, HAEntity.entity_id)
    rows = database.execute(query.offset(offset).limit(limit)).scalars().all()
    # 独立 COUNT 而不是 count() OVER：窗口函数会让 SQLite 先物化整个匹配集合再排序取页；分开查询 COUNT 只走 WHERE 索引、排序只作用于当前页，大户型下不再为取 200 行读上千行。
    total = int(database.scalar(select(func.count()).select_from(HAEntity).where(*filters)) or 0)
    return {
        "items": [
            {
                "entityId": item.entity_id,
                "domain": item.domain,
                "name": item.name,
                "icon": item.icon,
                "deviceId": item.device_id,
                "areaId": item.area_id,
                "platform": item.platform,
                "translationKey": item.translation_key,
                "hasEntityName": item.has_entity_name,
                "uniqueId": item.unique_id,
                "originalName": item.original_name,
                "displayPrecision": item.display_precision,
                "suggestedDisplayPrecision": item.suggested_display_precision,
                "disabledBy": item.disabled_by,
                "status": item.sync_status,
                "lastSeenAt": item.last_seen_at,
                "missingSince": item.missing_since,
            }
            for item in rows
        ],
        "total": total,
        "limit": limit,
        "offset": offset,
    }

def _history_cache_get(key: tuple[str, int, str]) -> list[dict[str, Any]] | None:
    with _history_cache_lock:
        entry = _history_cache.get(key)
        if entry is None:
            return None
        expires_at, points = entry
        if expires_at <= time.monotonic():
            _history_cache.pop(key, None)
            return None
        return points

def _history_cache_put(key: tuple[str, int, str], points: list[dict[str, Any]]) -> None:
    with _history_cache_lock:
        if len(_history_cache) >= HISTORY_CACHE_MAX_ENTRIES and key not in _history_cache:
            # 简单清理：先摘过期的，仍满就丢最早写入的那一条。
            now = time.monotonic()
            for stale_key in [k for k, (exp, _) in _history_cache.items() if exp <= now]:
                _history_cache.pop(stale_key, None)
            if len(_history_cache) >= HISTORY_CACHE_MAX_ENTRIES:
                _history_cache.pop(next(iter(_history_cache)), None)
        _history_cache[key] = (time.monotonic() + HISTORY_CACHE_TTL_SECONDS, points)

def _live_states(request: Request) -> list[dict[str, Any]] | None:
    store = getattr(getattr(request.app.state, "realtime", None), "state_store", None)
    if store is None:
        return None
    states = store.get_all()
    return states or None

async def _source_states(request: Request, connection: Any, *, phase: str = "ha-source-states") -> list[dict[str, Any]]:
    """状态源列表的数据来源：优先 StateStore，首帧未到时回退一次直连 HA。"""
    states = _live_states(request)
    if states is not None:
        return states
    try:
        return await (await request.app.state.studio_ha.client_for(connection)).fetch_all_states()
    except (HAClientError, CredentialCipherError) as error:
        raise HTTPException(
            status_code=502,
            detail=ha_http_detail(error, phase=phase, operation="读取实体状态"),
        ) from error

def _load_source_context(database_manager: Database, filter_entities: Any) -> tuple[HAConnection | None, set[str]]:
    """在线程内读取连接快照与允许的实体 ID，请求级 Session 不跨线程共享。"""
    with database_manager.session_factory() as session:
        connection = active_connection(session)
        if connection is None:
            return None, set()
        allowed_ids = set(session.scalars(select(HAEntity.entity_id).where(*filter_entities(connection))).all())
        session.expunge(connection)
        return connection, allowed_ids

@router.get("/percentage-sources")
async def list_percentage_sources(
    request: Request,
    _user: LicensedUser,
) -> dict[str, Any]:
    connection, allowed_ids = await run_db(
        _load_source_context,
        request.app.state.database,
        lambda connection: (
            HAEntity.connection_id == connection.id,
            HAEntity.sync_status != "missing",
            HAEntity.disabled_by.is_(None),
        ),
    )
    if connection is None:
        return {"items": []}
    states = await _source_states(request, connection, phase="ha-percentage")
    return {"items": percentage_sources(states, allowed_ids)}

@router.get("/numeric-sources")
async def list_numeric_sources(
    request: Request,
    _user: LicensedUser,
) -> dict[str, Any]:
    connection, allowed_ids = await run_db(
        _load_source_context,
        request.app.state.database,
        lambda connection: (
            HAEntity.connection_id == connection.id,
            HAEntity.sync_status.notin_(["missing", "disabled"]),
            HAEntity.disabled_by.is_(None),
            HAEntity.domain.in_(["sensor", "number", "input_number"]),
        ),
    )
    if connection is None:
        return {"items": []}
    states = await _source_states(request, connection, phase="ha-numeric")
    return {"items": numeric_sources(states, allowed_ids)}

@router.get("/weather/forecast")
async def weather_forecast(
    request: Request,
    viewer: LicensedViewer,
    entity_id: str = Query(alias="entityId", min_length=3, max_length=255),
    forecast_type: str = Query("auto", alias="type", max_length=16),
) -> Response:
    """只读天气预报（no-store 是硬要求：任何缓存都会让过期天气与实时无法区分）。"""
    database_manager = request.app.state.database

    def _load_weather_context() -> HAConnection | None:
        with database_manager.session_factory() as session:
            connection = active_connection(session)
            if connection is None:
                return None
            require_viewer_entity(session, viewer, entity_id)
            session.expunge(connection)
            return connection

    connection = await run_db(_load_weather_context)
    if connection is None:
        raise BusinessException(ErrorCode.CONFLICT, api_error("HA_CONNECTION_REQUIRED"))
    if forecast_type not in ("auto", "daily", "hourly", "twice_daily"):
        raise BusinessException(ErrorCode.VALIDATION_FAILED, api_error("HA_FORECAST_TYPE_INVALID"))
    try:
        payload = await request.app.state.studio_ha.fetch_weather_forecast(connection, entity_id, forecast_type)
    except (HAClientError, CredentialCipherError) as error:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=ha_http_detail(error, phase="ha-weather", operation="读取天气预报"),
        ) from error
    # 预报载荷常有几百个点：用 orjson 直接编码，绕开 jsonable_encoder 的递归复制。
    return json_response(payload, headers={"Cache-Control": "no-store"})

def _roborock_position_context(
    request: Request,
    viewer: ViewerPrincipal,
    project_id: str,
    component_id: str,
    binding_id: str,
    entity_id: str,
):
    """校验石头位置查询的访问权与绑定配置，返回已 expunge 的连接快照。"""
    require_viewer_project(viewer, project_id)
    with request.app.state.database.session_factory() as database:
        require_access(request, database=database)
        require_viewer_entity(database, viewer, entity_id)
        _, component = control_component(database, project_id, component_id)
        binding = component.vacuums.get((binding_id, entity_id)) if component is not None else None
        if (
            binding is None
            or binding.get("vacuumPlatform") != "roborock"
            or binding.get("roborockPolling") is not True
            or binding.get("visible") is False
            or binding.get("motionEnabled") is False
        ):
            raise HTTPException(403, detail="当前扫地机绑定未启用石头位置查询。")
        connection = active_connection(database)
        if connection is None:
            raise HTTPException(409, detail="请先配置 Home Assistant 连接。")
        entity = database.scalar(
            select(HAEntity.id).where(
                HAEntity.connection_id == connection.id,
                HAEntity.entity_id == entity_id,
                HAEntity.platform == "roborock",
                HAEntity.domain == "vacuum",
                HAEntity.sync_status == "active",
                HAEntity.disabled_by.is_(None),
            )
        )
        if entity is None:
            raise HTTPException(404, detail="石头官方扫地机实体不存在或未启用。")
        database.expunge(connection)
        return connection

async def _roborock_activity(hub: Any, source: str, epoch: int, entity_id: str):
    """返回正在清扫/回充时的活动标记；连接切换或离线时返回 None。"""
    states = await hub.snapshot({entity_id})
    if (
        not hub.runtime_online
        or hub.runtime_source_identity != source
        or hub.runtime_epoch != epoch
        or not states
    ):
        return None
    state = states[0].get("state")
    if state not in ("cleaning", "returning"):
        return None
    return state, states[0].get("lastChanged")

@router.get("/vacuum/position", response_model=None)
async def vacuum_position(
    request: Request,
    response: Response,
    viewer: LicensedViewer,
    entity_id: str = Query(alias="entityId", pattern=r"^vacuum\.[a-z0-9_]+$"),
    project_id: str = Query(alias="projectId", min_length=1, max_length=255),
    component_id: str = Query(alias="componentId", min_length=1, max_length=255),
    binding_id: str = Query(alias="bindingId", min_length=1, max_length=255),
    expected_source: str = Query(alias="haSource", pattern=r"^[0-9a-f]{64}$"),
) -> dict[str, Any] | Response:
    """读取石头官方扫地机当前位置（共享限流，严格来源与活动态双检）。"""
    connector = request.app.state.ha_connector
    hub = connector.state_hub
    args = (project_id, component_id, binding_id, entity_id)
    connection = await asyncio.to_thread(
        _roborock_position_context,
        request,
        viewer,
        *args,
    )
    source = runtime_source_identity(connection)
    epoch = hub.runtime_epoch
    activity = await _roborock_activity(hub, source, epoch, entity_id)
    if source != expected_source or activity is None:
        raise HTTPException(409, detail="扫地机当前未移动或 Home Assistant 来源已改变。")
    reads = getattr(request.app.state, "roborock_position_reads", None)
    if reads is None:
        reads = RoborockPositionReads()
        request.app.state.roborock_position_reads = reads
    try:
        client = await connector.client_for(connection)
        position = await reads.get(client, (source, epoch, activity), entity_id)
    except TimeoutError as error:
        detail = ha_http_detail(error, phase="ha-vacuum", operation="扫地机位置读取")
        detail["message"] = "读取石头扫地机位置超时。"
        raise HTTPException(status_code=status.HTTP_504_GATEWAY_TIMEOUT, detail=detail) from error
    except (HAClientError, CredentialCipherError) as error:
        detail = ha_http_detail(error, phase="ha-vacuum", operation="扫地机位置读取")
        detail["message"] = "石头集成暂时无法提供扫地机位置。"
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=detail) from error
    response.headers["Cache-Control"] = "private, no-store"
    if position is None:
        return Response(status_code=204, headers=response.headers)
    current_viewer = await asyncio.to_thread(revalidate_viewer, request)
    if not await asyncio.to_thread(request.app.state.license_service.allows, feature_codes.FEATURE_API):
        raise HTTPException(403, detail="当前授权状态不允许读取扫地机位置。")
    current = await asyncio.to_thread(
        _roborock_position_context,
        request,
        current_viewer,
        *args,
    )
    if (
        runtime_source_identity(current) != source
        or await _roborock_activity(hub, source, epoch, entity_id) != activity
    ):
        raise HTTPException(409, detail="扫地机已停止移动或 Home Assistant 来源已改变。")
    return {**position, "haSource": source, "haEpoch": epoch}

#: 独立动作编辑器只需要只读元数据，不暴露 input_text 当前文本。
_ACTION_OPTION_FIELDS: dict[str, tuple[str, ...]] = {
    "input_select": ("options",),
    "input_number": ("min", "max", "step"),
    "input_datetime": ("has_date", "has_time"),
    "counter": ("minimum", "maximum"),
    "input_text": ("min", "max", "mode"),
}


def _action_option_connection(request: Request, entity_id: str) -> HAConnection | None:
    """在独立会话中校验实体并返回 detach 后的连接，避免阻塞事件循环或泄漏 Session。"""
    database = request.app.state.database
    with database.session_factory() as session:
        connection = active_connection(session)
        if connection is None:
            return None
        found = session.scalar(
            select(HAEntity.id).where(
                HAEntity.connection_id == connection.id,
                HAEntity.entity_id == entity_id,
                HAEntity.sync_status == "active",
                HAEntity.disabled_by.is_(None),
            )
        )
        if not found:
            return None
        session.expunge(connection)
        return connection


@router.get("/action-options")
async def action_options(
    entity_id: str,
    request: Request,
    response: Response,
    _user: LicensedUser,
) -> dict[str, Any]:
    """读取一个编辑器控件需要的只读参数（范围 / 选项 / 日期时间开关）。"""
    domain = entity_id.partition(".")[0]
    if domain not in _ACTION_OPTION_FIELDS or len(entity_id) > 255 or not valid_ha_entity_id(entity_id):
        raise HTTPException(422, detail="该实体没有可选参数。")
    response.headers["Cache-Control"] = "no-store"
    connection = await asyncio.to_thread(_action_option_connection, request, entity_id)
    if connection is None:
        raise HTTPException(404, detail="实体不存在或已停用。")
    try:
        states = await request.app.state.ha_connector.client_for(connection).fetch_states({entity_id})
        state = next((row for row in states if row.get("entity_id") == entity_id), None)
        if state is None:
            raise HTTPException(404, detail="Home Assistant 未返回该实体。")
        attrs = state.get("attributes") or {}
        return {name: attrs[name] for name in _ACTION_OPTION_FIELDS[domain] if name in attrs}
    except HTTPException:
        raise
    except (HAClientError, CredentialCipherError) as error:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=ha_http_detail(error, phase="ha-action-options", operation="读取动作参数"),
        ) from error


@router.get("/translations")
async def entity_translations(
    request: Request,
    _database: DatabaseSession,
    _viewer: LicensedViewer,
) -> dict[str, Any]:
    connection, integrations = await asyncio.to_thread(load_translation_context, request.app.state.database)
    if connection is None:
        return {"language": "zh-Hans", "resources": {}}
    try:
        resources = await request.app.state.studio_ha.entity_translations(
            connection,
            integrations,
            language="zh-Hans",
        )
    except (HAClientError, CredentialCipherError) as error:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=ha_http_detail(error, phase="ha-translation", operation="读取实体翻译"),
        ) from error
    return {"language": "zh-Hans", "resources": resources}

@router.get("/history")
async def entity_history(
    request: Request,
    _database: DatabaseSession,
    viewer: LicensedViewer,
    entity_id: str = Query(alias="entityId", min_length=3, max_length=255),
    hours: int = Query(24, ge=1, le=168),
) -> dict[str, Any]:
    connection, entity_exists = await asyncio.to_thread(
        load_authorized_entity_context,
        request.app.state.database,
        viewer,
        entity_id,
    )
    if connection is None:
        raise BusinessException(ErrorCode.CONFLICT, api_error("HA_CONNECTION_REQUIRED"))
    if not entity_exists:
        raise BusinessException(ErrorCode.NOT_FOUND, api_error("HA_ENTITY_UNAVAILABLE"))
    cache_key = (str(connection.id), int(hours), entity_id)
    cached = _history_cache_get(cache_key)
    if cached is not None:
        return {"entityId": entity_id, "hours": hours, "points": cached}
    start_time = (datetime.now(UTC) - timedelta(hours=hours)).isoformat()
    try:
        history = await request.app.state.studio_ha.fetch_history(connection, entity_id, start_time, hours)
    except (HAClientError, CredentialCipherError) as error:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=ha_http_detail(error, phase="ha-history", operation="读取历史数据"),
        ) from error
    points = []
    for item in history:
        value = history_state_value(item.get("state"))
        if value is None:
            continue
        timestamp = item.get("last_updated") or item.get("last_changed")
        if not timestamp:
            continue
        points.append({"timestamp": str(timestamp), "value": value})
    if len(points) > 480:
        # 降采样保留首尾点：末点是最新状态，丢掉会让图表停在旧读数上
        step = (len(points) - 1) / 479
        points = [points[round(index * step)] for index in range(480)]
    _history_cache_put(cache_key, points)
    return {"entityId": entity_id, "hours": hours, "points": points}

def history_state_value(raw_state: Any) -> float | str | None:
    try:
        return float(raw_state)
    except (TypeError, ValueError):  # fmt: skip
        value = str(raw_state or "").strip()
        return value or None

@router.get("/devices")
def list_devices(database: DatabaseSession, viewer: LicensedViewer) -> dict[str, Any]:
    connection = active_connection(database)
    if connection is None:
        return {"items": []}
    filters = [
        HADevice.connection_id == connection.id,
        HADevice.sync_status == "active",
        HADevice.disabled_by.is_(None),
    ]
    allowed_entity_ids = viewer_entity_ids(database, viewer)
    if allowed_entity_ids is not None:
        if not allowed_entity_ids:
            return {"items": []}
        allowed_device_ids = select(HAEntity.device_id).where(
            HAEntity.connection_id == connection.id,
            HAEntity.entity_id.in_(allowed_entity_ids),
            HAEntity.device_id.is_not(None),
        )
        filters.append(HADevice.device_id.in_(allowed_device_ids))
    devices = database.scalars(select(HADevice).where(*filters).order_by(HADevice.name_by_user, HADevice.name))
    return {
        "items": [
            {
                "deviceId": item.device_id,
                "name": item.name_by_user or item.name,
                "manufacturer": item.manufacturer,
                "model": item.model,
                **(
                    {"registryMetadata": json.loads(item.registry_metadata_json)} if item.registry_metadata_json else {}
                ),
                "areaId": item.area_id,
                "status": item.sync_status,
            }
            for item in devices
        ]
    }

@router.get("/sync/status")
def sync_status(request: Request, database: DatabaseSession, _viewer: LicensedViewer) -> dict[str, Any]:
    connection = active_connection(database)
    if connection is None:
        return {"configured": False, "status": "not_configured", "connected": False}
    state = database.get(HASyncState, connection.id)
    return {
        "configured": True,
        "connected": request.app.state.studio_ha.connected,
        "status": state.status if state else "idle",
        "phase": state.phase if state else None,
        "lastFullSyncAt": state.last_full_sync_at if state else None,
        "lastIncrementalAt": state.last_incremental_at if state else None,
        "lastReconciledAt": state.last_reconciled_at if state else None,
        "catalogRevision": state.catalog_revision if state else 0,
        "counts": {
            "entities": state.entity_count if state else 0,
            "devices": state.device_count if state else 0,
            "areas": state.area_count if state else 0,
        },
        "lastError": None
        if request.app.state.studio_ha.connected
        else connection_error_message(
            request.app.state.studio_ha.runtime_error or (state.last_error if state else None)
        ),
    }

def _runtime_ha_source(request: Request) -> str:
    hub = getattr(request.app.state, "state_hub", None)
    if hub is None:
        hub = getattr(getattr(request.app.state, "studio_ha", None), "state_hub", None)
    return str(getattr(hub, "runtime_source_identity", "") or "")

def ha_catalog_status(request: Request, database: DatabaseSession) -> dict[str, Any]:
    """展示端 revision 轮询附带的 HA 目录摘要（上游 `ha_catalog_status`）。

    只给「来源 + 修订 + 连接 + 计数」：展示端拿到这份摘要就知道 HA 目录有没有变，
    没变就不必再开一条 ``/ha/sync/status`` 加全量实体请求。这是「减少公网仪表盘传输量」
    的后端兑现方式。

    字段名与 ``/ha/sync/status`` 对齐（``haSource`` / ``catalogRevision`` / ``counts``）：
    前端把这份摘要直接喂给同一个目录刷新函数（``display.ts`` 的 ``refreshCatalog``），
    名字漂移会让修订号恒为 undefined，目录变化只能靠计数兜底。
    """
    connection = active_connection(database)
    if connection is None:
        return {"configured": False, "status": "not_configured", "connected": False}
    state = database.get(HASyncState, connection.id)
    return {
        "configured": True,
        "connected": request.app.state.studio_ha.connected,
        "haSource": _runtime_ha_source(request),
        "catalogRevision": state.catalog_revision if state else 0,
        "counts": {
            "entities": state.entity_count if state else 0,
            "devices": state.device_count if state else 0,
            "areas": state.area_count if state else 0,
        },
    }

@router.post("/sync")
async def run_sync(request: Request, _user: LicensedUser) -> dict[str, Any]:
    if not await asyncio.to_thread(
        request.app.state.license_service.allows, feature_codes.FEATURE_HA_SYNC
    ):
        raise BusinessException(ErrorCode.FORBIDDEN, api_error("HA_SYNC_NOT_LICENSED"))
    connection = await asyncio.to_thread(load_active_connection_snapshot, request.app.state.database)
    if connection is None:
        raise BusinessException(ErrorCode.CONFLICT, api_error("HA_CONNECTION_REQUIRED"))
    try:
        counts = await request.app.state.studio_ha.sync_once(connection.id, reconciled=True)
    except (HAClientError, CredentialCipherError) as error:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=ha_http_detail(error, phase="ha-sync", operation="同步实体目录"),
        ) from error
    return {"ok": True, "counts": counts}

@router.get("/health")
def ha_health(request: Request, _database: DatabaseSession, _viewer: LicensedViewer) -> dict[str, Any]:
    connection = active_connection(_database)
    connected = request.app.state.studio_ha.connected
    return {
        "configured": connection is not None,
        "connected": connected,
        "lastError": None
        if connected
        else connection_error_message(
            request.app.state.studio_ha.runtime_error or (connection.last_error if connection else None)
        ),
    }

@router.post("/services/call")
async def call_service(
    command: HAServiceCallRequest,
    request: Request,
    _database: DatabaseSession,
    viewer: LicensedViewer,
) -> dict[str, Any]:
    # 校验与下发全部住在 ``modules/home_assistant/ha/integration/service_call.py``（唯一出口）：HTTP 语义由共享适配器转换，状态码与 detail 文案保持字节级不变。
    return await dispatch_service_call_http(
        request,
        command,
        viewer=viewer,
        on_success=lambda: _mark_agent_local_control(request, command.entity_id),
    )

def _mark_agent_local_control(request: Request, entity_id: str) -> None:
    """把 App / 网页下发的控制标记成「手动操作」（实现见 agent.runtime.attribution）。"""
    mark_local_control_for_request(request, entity_id)

@router.post("/media/browse")
async def browse_media(
    command: HABrowseMediaRequest,
    request: Request,
    viewer: LicensedViewer,
) -> dict[str, Any]:
    if not await asyncio.to_thread(
        request.app.state.license_service.allows, feature_codes.FEATURE_HA_CONTROL
    ):
        raise BusinessException(ErrorCode.FORBIDDEN, api_error("HA_CONTROL_NOT_LICENSED"))
    entity_domain = command.entity_id.partition(".")[0]
    if entity_domain != "media_player":
        raise BusinessException(ErrorCode.VALIDATION_FAILED, api_error("HA_MEDIA_BROWSE_DOMAIN_INVALID"))
    connection, entity_exists = await asyncio.to_thread(
        load_authorized_entity_context,
        request.app.state.database,
        viewer,
        command.entity_id,
    )
    if connection is None:
        raise BusinessException(ErrorCode.CONFLICT, api_error("HA_CONNECTION_REQUIRED"))
    if not entity_exists:
        raise BusinessException(ErrorCode.NOT_FOUND, api_error("HA_ENTITY_UNAVAILABLE"))
    try:
        client = await request.app.state.studio_ha.client_for(connection)
        browse = client.browse_player_media if command.player_library else client.browse_media
        result = await browse(
            command.entity_id,
            command.media_content_id,
            command.media_content_type or None,
        )
    except (HAClientError, CredentialCipherError) as error:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=ha_http_detail(error, phase="ha-media-browse", operation="浏览媒体库"),
        ) from error
    return {"ok": True, "result": result}
