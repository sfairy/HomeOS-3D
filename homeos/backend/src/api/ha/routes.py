"""Home Assistant 集成的主接口面：连接配置、目录查询、历史、同步与设备控制，按 api / ha.control / ha.sync / ha.configure 四档能力码放行。"""

from __future__ import annotations

import asyncio
import json
import logging
import threading
import time
import traceback
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import uuid4

from anyio import CancelScope, create_task_group
from fastapi import APIRouter, HTTPException, Query, Request, WebSocket, WebSocketDisconnect, status
from fastapi.responses import Response
from sqlalchemy import func, or_, select

from .service_call_http import dispatch_service_call_http
from ...api_payloads import (
    HAAreaCreateRequest,
    HAAreaEntitiesRequest,
    HAAreaEntitySortRequest,
    HAAreaSortRequest,
    HAAreaUpdateRequest,
    HABrowseMediaRequest,
)
from ...config import DEFAULT_RUNTIME_ACCESS_CACHE_SECONDS
from ...dependencies import (
    DatabaseSession,
    LicensedUser,
    LicensedViewer,
    ViewerPrincipal,
    require_viewer_project,
    viewer_entity_ids,
)
from ...domains.agent.runtime.attribution import mark_local_control_for_request
from ...domains.ha.integration.area_admin import (
    persist_area_delete,
    persist_area_entity_order,
    persist_area_sort,
    persist_area_update,
    persist_area_upsert,
)
from ...domains.ha.integration.client import HAClientError
from ...domains.ha.integration.connection_admin import (
    connection_access_token,
    connection_verify_flags,
    create_connection_row,
    log_connection_address_change,
    log_connection_endpoint_warnings,
    probe_connection_endpoints,
    resolved_connection_targets,
    update_connection_row,
)
from ...domains.ha.integration.connection_query import active_connection, load_active_connection_snapshot
from ...domains.ha.integration.connection_setup import (
    failed_endpoint_summary,
    probe_endpoints,
)
from ...domains.ha.integration.crypto import CredentialCipherError
from ...domains.ha.integration.endpoints import endpoint_candidates
from ...domains.ha.integration.errors import connection_error_message, ha_http_detail
from ...domains.ha.integration.numeric_sources import numeric_sources
from ...domains.ha.integration.percentage_sources import percentage_sources
from ...domains.ha.integration.runtime_frames import (
    drain_runtime_queue,
    drain_runtime_queue_now,
    merge_runtime_state_events,
    runtime_queue_put,
)
from ...domains.ha.integration.schema import HAConnectionInput, HAServiceCallRequest, HATestRequest
from ...domains.ha.integration.service_call import load_ha_entity_context
from ...domains.ha.integration.state_hub import runtime_source_identity
from ...domains.ha.integration.vacuum_position import RoborockPositionReads
from ...domains.interaction3d.access import require_access
from ...domains.interaction3d.control_index import control_component
from ...domains.license import features as feature_codes
from ...domains.logs.global_log import event_context
from ...platform.core.db.database import Database
from ...platform.core.db.exec import run_db
from ...platform.core.db.models import (
    HAArea,
    HAAreaEntityOrder,
    HAConnection,
    HADevice,
    HAEntity,
    HASyncState,
    LoginSession,
    User,
)
from ...platform.core.http.errors import BusinessException, ErrorCode, api_error
from ...platform.core.http.fast_json import dumps_text, json_response
from ...platform.core.http.websocket_transport import send_websocket_handshake
from ...platform.core.runtime.concurrency import gather_map
from ...platform.security.request_origin import browser_origin_allowed
from ...platform.security.session_store import session_token_hash
from ...platform.security.viewer_scope import require_viewer_entity, revalidate_viewer

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/ha", tags=["home-assistant"])
runtime_router = APIRouter(tags=["runtime"])
MAX_RUNTIME_ENTITIES = 1000
# 实时连接授权复检间隔（秒）：长连周期性回看，否则过期授权可无限用。
RUNTIME_LICENSE_CHECK_SECONDS = 30
#: 实时连接收尾（关闭/写尾日志）的最长等待秒数，避免慢客户端拖住清理。
RUNTIME_CLOSE_TIMEOUT_SECONDS = 2


def _runtime_access_cache_seconds(websocket: WebSocket) -> float:
    """实时连接出站帧复用授权复检结果的秒数；非法值回落到默认 30 秒。"""
    settings = getattr(websocket.app.state, "settings", None)
    value = getattr(settings, "runtime_access_cache_seconds", DEFAULT_RUNTIME_ACCESS_CACHE_SECONDS)
    try:
        seconds = float(value)
    except (TypeError, ValueError):  # fmt: skip
        return DEFAULT_RUNTIME_ACCESS_CACHE_SECONDS
    return seconds if seconds >= 0 else DEFAULT_RUNTIME_ACCESS_CACHE_SECONDS


def load_translation_context(database_manager: Database) -> tuple[HAConnection | None, set[str]]:
    with database_manager.session_factory() as database:
        connection = active_connection(database)
        if connection is None:
            return None, set()
        integrations = {
            platform
            for platform in database.scalars(
                select(HAEntity.platform)
                .where(
                    HAEntity.connection_id == connection.id,
                    HAEntity.sync_status == "active",
                    HAEntity.platform.is_not(None),
                    HAEntity.translation_key.is_not(None),
                )
                .distinct()
            )
            if platform is not None
        }
        database.expunge(connection)
        return connection, integrations


def load_authorized_entity_context(
    database_manager: Database,
    viewer: ViewerPrincipal,
    entity_id: str,
    enabled_only: bool = False,
) -> tuple[HAConnection | None, bool]:
    return load_ha_entity_context(
        database_manager,
        entity_id,
        access_check=lambda database, target: require_viewer_entity(database, viewer, target),
        enabled_only=enabled_only,
    )


def connection_payload(connection: HAConnection | None, request: Request) -> dict[str, Any]:
    connector = request.app.state.studio_ha
    live_error = None if connector.connected else connector.runtime_error
    if connection is None:
        return {
            "configured": False,
            "hasToken": False,
            "connected": False,
            "baseUrl": "",
            "externalBaseUrl": None,
            "activeEndpoint": None,
            "activeBaseUrl": None,
            "name": "Home Assistant",
            "verifyTls": True,
            "externalVerifyTls": True,
            "version": None,
            "lastConnectedAt": None,
            "lastError": connection_error_message(live_error),
        }
    return {
        "configured": True,
        "hasToken": bool(connection.encrypted_access_token),
        "connected": connector.connected,
        "baseUrl": connection.base_url,
        "externalBaseUrl": connection.external_base_url,
        "activeEndpoint": connector.endpoint_kind or connection.active_endpoint,
        "activeBaseUrl": connector.active_base_url or connection.base_url,
        "name": connection.name,
        "verifyTls": connection.verify_tls,
        "externalVerifyTls": connection.external_verify_tls,
        "version": connection.ha_version,
        "lastConnectedAt": connection.last_connected_at,
        "lastError": None if connector.connected else connection_error_message(live_error or connection.last_error),
    }


@router.get("/connection")
def get_connection(request: Request, database: DatabaseSession, _user: LicensedUser) -> dict[str, Any]:
    return connection_payload(active_connection(database), request)


@router.delete("/connection", status_code=status.HTTP_204_NO_CONTENT)
async def delete_connection(request: Request, database: DatabaseSession, _user: LicensedUser) -> None:
    connection = active_connection(database)
    if connection is None:
        raise BusinessException(ErrorCode.NOT_FOUND, api_error("HA_CONNECTION_NOT_FOUND"))
    connector = request.app.state.studio_ha
    await connector.stop()
    try:

        def _delete_connection_row() -> None:
            database.delete(connection)
            database.commit()

        await run_db(_delete_connection_row)
        # 唯一重置入口：断开后清空；Hub / L1 的成对清理与广播都在 state_reset 里。
        from ...domains.ha.integration.state_reset import reset_ha_state_models

        await reset_ha_state_models(request.app.state, connector, reason="connection-deleted")
    except Exception:
        database.rollback()
        raise
    finally:
        await connector.restart()
    await request.app.state.global_log.append_async(
        "warning", "Home Assistant", "连接", "Home Assistant 连接配置已删除"
    )


@router.post("/test")
async def test_connection(
    command: HATestRequest,
    request: Request,
    database: DatabaseSession,
    _user: LicensedUser,
) -> dict[str, Any]:
    connection = active_connection(database)
    try:
        token = command.access_token or (
            request.app.state.studio_ha.cipher.decrypt(connection.encrypted_access_token) if connection else None
        )
        if not token:
            raise HAClientError("首次连接必须输入 Home Assistant 访问令牌。")
        # 与保存连接走同一个开关推导；未显式提交沿用已保存值，避免两套 TLS 口径。
        verify_tls, external_verify_tls = connection_verify_flags(command, connection)
        endpoints = endpoint_candidates(command.base_url, verify_tls, command.external_base_url, external_verify_tls)
        results = await probe_endpoints(endpoints, token, request.app.state.settings.ha_request_timeout_seconds)
    except (HAClientError, CredentialCipherError) as error:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=connection_error_message(error),
        ) from error
    reachable = [item for item in results if item["ok"]]
    if not reachable:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=failed_endpoint_summary(results),
        )
    primary = reachable[0]
    return {
        "ok": True,
        "endpoints": results,
        "baseUrl": primary["baseUrl"],
        "version": primary.get("version"),
        "locationName": primary.get("locationName"),
    }


@router.put("/connection")
async def save_connection(
    command: HAConnectionInput,
    request: Request,
    database: DatabaseSession,
    _user: LicensedUser,
) -> dict[str, Any]:
    if not request.app.state.license_service.allows(feature_codes.FEATURE_HA_CONFIGURE):
        raise BusinessException(ErrorCode.FORBIDDEN, api_error("HA_CONFIGURE_NOT_LICENSED"))
    connector = request.app.state.studio_ha
    connection = active_connection(database)
    verify_tls, external_verify_tls = connection_verify_flags(command, connection)
    endpoints = endpoint_candidates(command.base_url, verify_tls, command.external_base_url, external_verify_tls)
    new_addresses = (command.base_url, command.external_base_url)
    previous_addresses = (connection.base_url, connection.external_base_url) if connection is not None else None
    token = connection_access_token(command, connection, connector, new_addresses, previous_addresses)
    test_results = await probe_connection_endpoints(request, endpoints, token)
    targets = resolved_connection_targets(test_results, command)

    def _persist_connection() -> HAConnection:
        row = connection
        if row is None:
            row = create_connection_row(command, connector, token, verify_tls, external_verify_tls, targets)
            database.add(row)
        else:
            update_connection_row(row, command, connector, verify_tls, external_verify_tls, targets)
        database.commit()
        database.refresh(row)
        return row

    connection = await run_db(_persist_connection)
    await connector.restart()
    await log_connection_address_change(request, command, previous_addresses, connection)
    await log_connection_endpoint_warnings(request, test_results, connection)
    return {**connection_payload(connection, request), "test": targets.tested, "endpoints": test_results}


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


#: /history 短期结果缓存：图表会被反复打开，15s 吸收"打开→关掉→再打开"不至于停滞。
HISTORY_CACHE_TTL_SECONDS = 15.0
HISTORY_CACHE_MAX_ENTRIES = 64
_history_cache: dict[tuple[str, int, str], tuple[float, list[dict[str, Any]]]] = {}
_history_cache_lock = threading.Lock()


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


@router.get("/percentage-sources")
async def list_percentage_sources(
    request: Request,
    database: DatabaseSession,
    _user: LicensedUser,
) -> dict[str, Any]:
    connection = await asyncio.to_thread(active_connection, database)
    if connection is None:
        return {"items": []}
    allowed_ids = await run_db(
        lambda: set(
            database.scalars(
                select(HAEntity.entity_id).where(
                    HAEntity.connection_id == connection.id,
                    HAEntity.sync_status != "missing",
                    HAEntity.disabled_by.is_(None),
                )
            ).all()
        )
    )
    states = await _source_states(request, connection, phase="ha-percentage")
    return {"items": percentage_sources(states, allowed_ids)}


@router.get("/numeric-sources")
async def list_numeric_sources(
    request: Request,
    database: DatabaseSession,
    _user: LicensedUser,
) -> dict[str, Any]:
    connection = await asyncio.to_thread(active_connection, database)
    if connection is None:
        return {"items": []}
    allowed_ids = await run_db(
        lambda: set(
            database.scalars(
                select(HAEntity.entity_id).where(
                    HAEntity.connection_id == connection.id,
                    HAEntity.sync_status.notin_(["missing", "disabled"]),
                    HAEntity.disabled_by.is_(None),
                    HAEntity.domain.in_(["sensor", "number", "input_number"]),
                )
            ).all()
        )
    )
    states = await _source_states(request, connection, phase="ha-numeric")
    return {"items": numeric_sources(states, allowed_ids)}


@router.get("/weather/forecast")
async def weather_forecast(
    request: Request,
    database: DatabaseSession,
    viewer: LicensedViewer,
    entity_id: str = Query(alias="entityId", min_length=3, max_length=255),
    forecast_type: str = Query("auto", alias="type", max_length=16),
) -> Response:
    """只读天气预报（no-store 是硬要求：任何缓存都会让过期天气与实时无法区分）。"""
    connection = await asyncio.to_thread(active_connection, database)
    if connection is None:
        raise BusinessException(ErrorCode.CONFLICT, api_error("HA_CONNECTION_REQUIRED"))
    require_viewer_entity(database, viewer, entity_id)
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


#: 扫地机实体（位置接口与交互配置共用同一形状）。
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
    if not request.app.state.license_service.allows(feature_codes.FEATURE_API):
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
        step = len(points) / 480
        points = [points[min(len(points) - 1, int(index * step))] for index in range(480)]
    _history_cache_put(cache_key, points)
    return {"entityId": entity_id, "hours": hours, "points": points}


def history_state_value(raw_state: Any) -> float | str | None:
    try:
        return float(raw_state)
    except (TypeError, ValueError):  # fmt: skip
        value = str(raw_state or "").strip()
        return value or None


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


@router.post("/areas")
async def create_area(
    payload: HAAreaCreateRequest,
    request: Request,
    database: DatabaseSession,
    _user: LicensedUser,
) -> dict[str, Any]:
    """在 HA 建房间，并同步写入本地目录（不必等下一次全量同步）。"""
    connector = request.app.state.studio_ha
    created = await connector.create_area(payload.name.strip(), payload.icon.strip(), payload.aliases)
    area_id = str(created.get("area_id") or created.get("id") or "")
    connection = active_connection(database)
    if connection is not None and area_id:
        await asyncio.to_thread(
            persist_area_upsert,
            database,
            connection.id,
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
    database: DatabaseSession,
    _user: LicensedUser,
) -> dict[str, Any]:
    """房间内实体排序：按数组顺序写本地覆盖（HA 实体注册表没有顺序字段）。"""
    connection = active_connection(database)
    if connection is None:
        return {"success": False, "message": "Home Assistant 未配置"}
    await asyncio.to_thread(persist_area_entity_order, database, connection.id, area_id, payload.entity_ids)
    return {"success": True, "count": len(payload.entity_ids)}


@router.put("/areas/{area_id}")
async def update_area(
    area_id: str,
    payload: HAAreaUpdateRequest,
    request: Request,
    database: DatabaseSession,
    _user: LicensedUser,
) -> dict[str, Any]:
    """改名 / 换图标：写 HA，再更新本地目录。"""
    connector = request.app.state.studio_ha
    updated = await connector.update_area(
        area_id,
        name=payload.name.strip() if payload.name is not None else None,
        icon=payload.icon.strip() if payload.icon is not None else None,
    )
    connection = active_connection(database)
    if connection is not None:
        await asyncio.to_thread(
            persist_area_update,
            database,
            connection.id,
            area_id,
            payload.name.strip() if payload.name is not None else None,
            payload.icon.strip() if payload.icon is not None else None,
        )
    return {"success": True, "data": updated}


@router.delete("/areas/{area_id}")
async def delete_area(area_id: str, request: Request, database: DatabaseSession, _user: LicensedUser) -> dict[str, Any]:
    """删除房间：先删 HA，再清本地目录。"""
    connector = request.app.state.studio_ha
    await connector.delete_area(area_id)
    connection = active_connection(database)
    if connection is not None:
        await asyncio.to_thread(persist_area_delete, database, connection.id, area_id)
    return {"success": True}


@router.put("/areas/{area_id}/entities")
async def set_area_entities(
    area_id: str,
    payload: HAAreaEntitiesRequest,
    request: Request,
    database: DatabaseSession,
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
    await asyncio.to_thread(database.commit)
    return {"success": not failed, "updated": updated, "failed": failed}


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
async def run_sync(request: Request, _database: DatabaseSession, _user: LicensedUser) -> dict[str, Any]:
    if not request.app.state.license_service.allows(feature_codes.FEATURE_HA_SYNC):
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
    # 校验与下发全部住在 ``domains/ha/integration/service_call.py``（唯一出口）：HTTP 语义由共享适配器转换，状态码与 detail 文案保持字节级不变。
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
    _database: DatabaseSession,
    viewer: LicensedViewer,
) -> dict[str, Any]:
    if not request.app.state.license_service.allows(feature_codes.FEATURE_HA_CONTROL):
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


def websocket_viewer(websocket: WebSocket) -> ViewerPrincipal | None:
    settings = websocket.app.state.settings
    token = websocket.cookies.get(settings.cookie_name, "")
    with websocket.app.state.database.session_factory() as database:
        if not token:
            return None
        record = database.scalar(select(LoginSession).where(LoginSession.id_hash == session_token_hash(token)))
        now = datetime.now(UTC)
        if record is None or record.expires_at.replace(tzinfo=UTC) <= now:
            return None
        user = database.get(User, record.user_id)
        if user is None or not user.is_active:
            return None
        database.expunge(user)
        return ViewerPrincipal(user=user)


def websocket_origin_allowed(websocket: WebSocket) -> bool:
    """要求浏览器 WebSocket 必须源自本应用。

    判据统一到 :func:`platform.security.request_origin.browser_origin_allowed`：
    除了 ``APP_BASE_URL`` 与本次请求的 Host，还会认「额外公开访问来源」，并且容忍
    反代把 Host 的端口摘掉（这是「自定义域名/端口反代时实时状态连不上」的根因）。
    """
    return browser_origin_allowed(websocket, websocket=True)


@runtime_router.websocket("/ws/runtime")
async def runtime_websocket(websocket: WebSocket) -> None:
    context = {
        "requestId": uuid4().hex,
        "path": "/api/v1/ws/runtime",
        "method": "WEBSOCKET",
    }
    token = event_context.set(context)
    try:
        await _runtime_websocket(websocket, context)
    except Exception as error:
        await _runtime_log(
            websocket,
            "error",
            f"实时连接异常：{error}",
            context,
            details=traceback.format_exc(),
        )
        raise
    finally:
        event_context.reset(token)


def _runtime_log_source(context: dict) -> str:
    """长连接日志的「来源」：展示设备 / 仪表盘编辑器 / 系统后台。

    单列一个函数是因为它同时被两处使用：``_runtime_log``（关闭原因等带 details 的
    记录）与 ``run_until_closed`` 里「实时连接已建立」那条非阻塞记录。
    """
    if context.get("displayId"):
        return "展示设备"
    if context.get("actor"):
        return "仪表盘编辑器"
    return "系统后台"


async def _runtime_log(
    websocket: WebSocket,
    level: str,
    message: str,
    context: dict,
    *,
    details: str | None = None,
) -> None:
    log = getattr(websocket.app.state, "global_log", None)
    if log is not None:
        await log.append_async(
            level, _runtime_log_source(context), "实时连接", message, context=context, details=details
        )


async def _runtime_send_json(websocket: WebSocket, command: dict) -> None:
    try:
        # 文本帧 + orjson：``send_json`` 走 stdlib ``json.dumps``，而这一条路径上首帧是几百个实体的全量快照、批量帧可达 200 条 —— 实测（bench_json）orjson 约为stdlib 的 8 倍。帧类型仍是 text，客户端解析方式不变。
        await websocket.send({"type": "websocket.send", "text": dumps_text(command)})
    except RuntimeError as error:
        if str(error) in {
            'Cannot call "send" once a close message has been sent.',
            "Unexpected ASGI message 'websocket.send', after sending 'websocket.close'.",
            "Unexpected ASGI message 'websocket.send', after sending 'websocket.close' or response already completed.",
        }:
            raise WebSocketDisconnect(code=1006) from error
        raise


async def _runtime_close_with_log(
    websocket: WebSocket, context: dict, code: int, reason: str, *, send_reason: bool = True
) -> None:
    # 关闭原因码 → 人话。日志里只出现原因码对排查毫无帮助，而这段文案会进入全局日志导出。
    close_explanations = {
        "origin not allowed": "页面来源未获允许",
        "authentication required": "需要登录或重新配对",
        "authentication expired": "登录会话已失效，请重新登录",
        "license restricted": "授权不可用或已到期",
        "subscribe message required": "未收到有效的实体订阅消息",
        "too many entities": "订阅实体数量超过上限",
    }
    await _runtime_log(
        websocket,
        "warning",
        f"实时连接已关闭：{close_explanations.get(reason, reason)}",
        {**context, "code": str(code), "phase": "rejected"},
    )
    # close 也可能撞上「对端先走」：握手窗口内的异常不该冒泡成后台错误。
    await send_websocket_handshake(
        websocket.close(code=code, reason=reason if send_reason else None), "websocket.close"
    )


async def _runtime_authorize(websocket: WebSocket, context: dict) -> ViewerPrincipal | None:
    """来源 / 登录 / 授权三重校验；未通过时按原样关闭连接并返回 None。"""
    if not websocket_origin_allowed(websocket):
        await _runtime_close_with_log(websocket, context, 4403, "origin not allowed")
        return None
    viewer = await asyncio.to_thread(websocket_viewer, websocket)
    if viewer is None:
        await _runtime_close_with_log(websocket, context, 4401, "authentication required", send_reason=False)
        return None
    if viewer.user is not None:
        context["actor"] = getattr(viewer.user, "username", None)
    if not await asyncio.to_thread(websocket.app.state.license_service.allows, feature_codes.FEATURE_RUNTIME_WEBSOCKET):
        await _runtime_close_with_log(websocket, context, 4403, "license restricted", send_reason=False)
        return None
    return viewer


class _RuntimeSubscriptionState:
    """运行时长连的订阅状态：事件队列、订阅实体与是否已建立订阅。"""

    def __init__(self, queue: Any) -> None:
        self.queue = queue
        self.entity_ids: set[str] = set()
        self.watching = False
        #: 客户端是否声明能处理 ``state_changed_batch``（新前端在 subscribe 帧里带上）。旧的 SPA 缓存不认识批量帧，所以批量下发必须显式协商，否则会静默不更新。
        self.supports_state_batch = False


def _runtime_snapshot_frame(hub: Any, states: list[dict]) -> dict:
    """0.9.6 快照帧：携带来源身份与连接态，前端据此判定实时状态能否采信。"""
    frame: dict = {"type": "snapshot", "states": states}
    source = getattr(hub, "runtime_source_identity", "")
    if source:
        frame["haSource"] = source
    if not getattr(hub, "runtime_online", False):
        frame["haConnected"] = False
    return frame


async def _send_runtime_state_frames(
    states: list[dict], subscription: _RuntimeSubscriptionState, send_licensed
) -> bool:
    """把一批 hub 状态按协商结果下发：能批量就一帧，否则逐条。

    返回 ``False`` 表示连接已不可写（调用方应结束推送）。
    """
    if not states:
        return True
    if len(states) >= 2 and subscription.supports_state_batch:
        return await send_licensed({"type": "state_changed_batch", "events": states})
    for state in states:
        if not await send_licensed(state):
            return False
    return True


async def _runtime_subscribe_and_stream(
    websocket: WebSocket,
    context: dict,
    subscription: _RuntimeSubscriptionState,
    close_with_log,
    send_licensed,
) -> None:
    """等订阅帧 → 建立订阅 → 持续推送，直到两路协作任务任一路结束。"""
    subscribe = await asyncio.wait_for(websocket.receive_json(), timeout=30)
    if (
        not isinstance(subscribe, dict)
        or subscribe.get("type") != "subscribe"
        or not isinstance(subscribe.get("entityIds"), list)
    ):
        await close_with_log(4400, "subscribe message required")
        return
    entity_ids = {str(value) for value in subscribe["entityIds"] if isinstance(value, str)}
    subscription.entity_ids = entity_ids
    subscription.supports_state_batch = subscribe.get("supportsStateBatch") is True
    if len(entity_ids) > MAX_RUNTIME_ENTITIES:
        await close_with_log(4400, "too many entities")
        return
    websocket.app.state.studio_ha.state_hub.set_subscription_entities(subscription.queue, entity_ids)
    await websocket.app.state.studio_ha.add_runtime_entity_watch(entity_ids, ensure_states=False)
    subscription.watching = True

    async def apply_subscription_update(payload: dict) -> None:
        raw_ids = payload.get("entityIds")
        if not isinstance(raw_ids, list):
            return
        next_ids = {str(value) for value in raw_ids if isinstance(value, str)}
        if len(next_ids) > MAX_RUNTIME_ENTITIES:
            await close_with_log(4400, "too many entities")
            return
        added = next_ids - subscription.entity_ids
        removed = subscription.entity_ids - next_ids
        if not added and not removed:
            return
        if payload.get("supportsStateBatch") is not None:
            subscription.supports_state_batch = payload.get("supportsStateBatch") is True
        studio_ha = websocket.app.state.studio_ha
        subscription.entity_ids = next_ids
        # set_subscription_entities 会顺带清空握手期残留帧：随后的快照才是权威数据。
        studio_ha.state_hub.set_subscription_entities(subscription.queue, next_ids)
        # 先登记新增、再移除旧项：remove_runtime_entity_watch 会触发 state_hub.retain，
        # 顺序反了会把同批新增实体在 hub 里已有的缓存状态一起清掉。
        if added:
            await studio_ha.add_runtime_entity_watch(added, ensure_states=False)
        if removed:
            await studio_ha.remove_runtime_entity_watch(removed)
        runtime_queue_put(
            subscription.queue,
            _runtime_snapshot_frame(studio_ha.state_hub, await studio_ha.state_hub.snapshot(next_ids)),
        )
        # 增量订阅的新增实体往往不在 state_hub 缓存里（编辑器刚勾选的附加功能实体等）：
        # 上游 0.9.8 换订阅会新建连接并在握手后 `ensure_entity_states` 补全；
        # 这里走 `update_subscription` 原地换订阅，必须同样异步补全并回推补全快照，
        # 否则新实体在 HA 下次状态变化前会一直缺失（卡片停在「正在读取… / 设备不可用」）。
        if added:

            async def hydrate_added(connector: Any, added_ids: set[str]) -> None:
                try:
                    hydrated_ids = await connector.ensure_entity_states(added_ids)
                    if not hydrated_ids:
                        return
                    hydrated = await connector.state_hub.snapshot(hydrated_ids)
                    if hydrated:
                        runtime_queue_put(
                            subscription.queue,
                            _runtime_snapshot_frame(connector.state_hub, hydrated),
                        )
                except asyncio.CancelledError:
                    raise
                except Exception:
                    await _runtime_log(
                        websocket,
                        "warning",
                        "实时订阅增量状态补全失败，继续转发事件",
                        {**context, "phase": "subscribe_update_hydrate"},
                        details=traceback.format_exc(),
                    )

            tasks.start_soon(hydrate_added, studio_ha, set(added))
        await _runtime_log(
            websocket,
            "info",
            "实时订阅已更新",
            {**context, "phase": "subscribe_update", "added": len(added), "removed": len(removed)},
        )

    async def send_updates() -> None:
        """推送初始快照，然后持续转发状态事件并保活。"""
        # 先清握手期残留帧再取快照：快照本身已经包含它们。
        drain_runtime_queue_now(subscription.queue)
        initial_snapshot = await websocket.app.state.studio_ha.state_hub.snapshot(entity_ids)
        if not await send_licensed(
            _runtime_snapshot_frame(websocket.app.state.studio_ha.state_hub, initial_snapshot)
        ):
            return
        # 首个状态帧必须无条件下发（不依赖订阅队列里是否残留过事件）：墙屏需要立刻知道中枢此刻是否在线，否则「HA 掉线」与「设备关着」在界面上完全一样。
        connector = websocket.app.state.studio_ha
        if not await send_licensed(
            {
                "type": "ha_status",
                "status": "connected" if connector.connected else "disconnected",
            }
        ):
            return
        # 状态补全是「尽力而为」：初始快照已经发出，补全失败不该拆掉整条实时推送。ensure_entity_states 内部已逐实体容错并带退避重试，这里再兜一层，防的是未预期的异常（如取连接 / 合并阶段出错）把 send_updates 整体带崩。
        try:
            hydrated_ids = await websocket.app.state.studio_ha.ensure_entity_states(entity_ids)
        except Exception:
            await _runtime_log(
                websocket,
                "warning",
                "实时连接初始状态补全失败，继续转发事件",
                {**context, "phase": "hydrate"},
                details=traceback.format_exc(),
            )
            hydrated_ids = set()
        # 补全只会「新增 / 更新」少量实体：只对实际写入的实体取快照并推差异帧，不再整包重发一份快照，也避免第二次全量 snapshot + diff + 序列化。
        if hydrated_ids:
            hydrated_snapshot = await websocket.app.state.studio_ha.state_hub.snapshot(hydrated_ids)
            if hydrated_snapshot and not await _send_runtime_state_frames(
                hydrated_snapshot, subscription, send_licensed
            ):
                return
        while True:
            try:
                event = await asyncio.wait_for(subscription.queue.get(), timeout=25)
            except TimeoutError:
                if not await send_licensed({"type": "ping"}):
                    return
                continue
            # 出站合并：一次场景切换/全屋开关会在同一瞬间产生几十上百条状态事件，逐条一帧会让墙屏解析 + 逐组件重绘的成本被放大同样的倍数。这里只等一个 12ms 的网络抖动级窗口（比一帧 16ms 还短），然后按实体取最后一条，把「N 条同一实体的中间态」压成一条。
            batch = [event] + await drain_runtime_queue(subscription.queue)
            merged = merge_runtime_state_events(batch)
            state_events = [item for item in merged if item.get("type") == "state_changed"]
            for item in merged:
                if item.get("type") == "state_changed":
                    continue
                if not await send_licensed(item):
                    return
            if not await _send_runtime_state_frames(state_events, subscription, send_licensed):
                return
        return

    async def receive_client_messages() -> None:
        """感知客户端断开，并处理订阅增量更新帧。"""
        while True:
            message = await websocket.receive()
            if message["type"] == "websocket.disconnect":
                raise WebSocketDisconnect(code=message.get("code", 1000))
            raw_text = message.get("text")
            if not raw_text:
                continue
            try:
                payload = json.loads(raw_text)
            except (TypeError, ValueError):  # fmt: skip
                logger.debug("实时连接收到非 JSON 客户端消息，已跳过")
                continue
            if isinstance(payload, dict) and payload.get("type") == "update_subscription":
                await apply_subscription_update(payload)

    # 收包任务同时承担两件事：感知断开、处理订阅增量更新帧。
    async def receive_disconnect() -> None:
        await receive_client_messages()

    async def run_until_closed(operation) -> None:
        """跑一路任务，结束后取消另一路，并把真正的异常留给外层分流。"""
        nonlocal failure
        try:
            await operation()
        except Exception as error:
            if failure is None or not isinstance(error, WebSocketDisconnect):
                failure = error
        finally:
            tasks.cancel_scope.cancel()

    failure = None
    # shield=True：这一段的收尾（推送尾包 / 摘除订阅）不能被外层的取消打断，否则连接断开时会把内存里的订阅登记留成孤儿。
    with CancelScope(shield=True):
        async with create_task_group() as tasks:
            tasks.start_soon(run_until_closed, send_updates)
            tasks.start_soon(run_until_closed, receive_disconnect)
    if failure is not None:
        raise failure


async def _runtime_run_until_closed(
    websocket: WebSocket,
    context: dict,
    subscription: _RuntimeSubscriptionState,
    monitor_access,
    subscribe_and_stream,
) -> None:
    """三路任务编排：订阅推送、授权周期复检、连接断开感知；并处理断开与超时。"""
    failure = None
    try:
        async with create_task_group() as tasks:
            # 三路：订阅并推送、授权周期复检、连接断开感知。任一路结束都会取消其余两路。
            async def run_until_closed(operation) -> None:
                nonlocal failure
                try:
                    await operation()
                except Exception as error:
                    if failure is None or not isinstance(error, WebSocketDisconnect):
                        failure = error
                finally:
                    tasks.cancel_scope.cancel()

            tasks.start_soon(run_until_closed, monitor_access)
            tasks.start_soon(run_until_closed, subscribe_and_stream)
        if failure is not None:
            raise failure
    except WebSocketDisconnect as error:
        if error.code not in {1000, 1001, 1005}:
            await _runtime_log(
                websocket,
                "warning",
                "实时连接异常断开",
                {**context, "code": str(error.code), "phase": "disconnected"},
            )
    except TimeoutError:
        await _runtime_log(
            websocket,
            "warning",
            "实时连接等待订阅超时",
            {**context, "code": "SUBSCRIBE_TIMEOUT", "phase": "subscribe"},
        )
    finally:
        try:
            if subscription.watching:
                await websocket.app.state.studio_ha.remove_runtime_entity_watch(subscription.entity_ids)
        finally:
            websocket.app.state.studio_ha.state_hub.unsubscribe(subscription.queue)


async def _runtime_websocket(websocket: WebSocket, context: dict) -> None:
    viewer = await _runtime_authorize(websocket, context)
    if viewer is None:
        return
    # 握手应答与页面离开可能撞车：客户端在 accept 之前就断开时，这几条异常属于「对端先走」而不是故障，交给 helper 收敛，别在后台留一坨 traceback。
    if not await send_websocket_handshake(websocket.accept(), "websocket.accept"):
        return
    # 「已建立」是每条长连都会写的一条：入队即返回，不与写盘锁抢同一个事件循环。
    runtime_log = getattr(websocket.app.state, "global_log", None)
    if runtime_log is not None:
        runtime_log.append_deferred(
            "info",
            _runtime_log_source(context),
            "实时连接",
            "实时连接已建立",
            context={**context, "phase": "accepted"},
        )
    subscription = _RuntimeSubscriptionState(websocket.app.state.studio_ha.state_hub.subscribe())
    # 授权与登录态在长连期间仍会变化：access_closed 记住「已经因为授权/登录问题关过连接」，之后所有发送一律短路，避免在关闭途中继续往外推数据。
    access_closed = False
    # 授权复检缓存：_runtime_authorize 刚刚做过「授权 + 登录会话」的权威校验，先 seed 缓存。稳态下每条出站帧不再 to_thread 查库；周期复检任务仍按 RUNTIME_LICENSE_CHECK_SECONDS做权威复检，因此吊销 / 会话失效的收敛延迟上限 = 缓存窗口 + 该间隔。
    access_cache_seconds = _runtime_access_cache_seconds(websocket)
    access_checked_at = time.monotonic()

    async def recheck_access() -> bool:
        """权威复检：能力码仍有效，且登录会话还是同一个人；失败即关闭连接。"""
        nonlocal access_closed, access_checked_at
        if access_closed:
            return False
        allowed = await asyncio.to_thread(
            websocket.app.state.license_service.allows, feature_codes.FEATURE_RUNTIME_WEBSOCKET
        )
        if not allowed:
            if not access_closed:
                access_closed = True
                await close_with_log(4403, "license restricted", send_reason=False)
            return False
        if access_closed:
            return False
        current = await asyncio.to_thread(websocket_viewer, websocket)
        if current is None or current.user is None or current.user.id != viewer.user.id:
            if not access_closed:
                access_closed = True
                await close_with_log(4401, "authentication expired", send_reason=False)
            return False
        access_checked_at = time.monotonic()
        return True

    async def access_allowed() -> bool:
        """出站帧的授权判定：缓存窗口内直接放行，过期后回落到权威复检。"""
        if access_closed:
            return False
        if (
            access_cache_seconds > 0
            and access_checked_at > 0
            and time.monotonic() - access_checked_at < access_cache_seconds
        ):
            return True
        return await recheck_access()

    async def send_licensed(command: dict) -> bool:
        """所有出站消息的唯一出口：先确认还有效，再发送。"""
        if not await access_allowed():
            return False
        await _runtime_send_json(websocket, command)
        return True

    async def monitor_access() -> None:
        """单独一路任务周期性复检授权，断开已经失效的长连（不复用缓存）。"""
        if not await recheck_access():
            return
        while True:
            await asyncio.sleep(RUNTIME_LICENSE_CHECK_SECONDS)
            if not await recheck_access():
                return

    async def close_with_log(code: int, reason: str, *, send_reason: bool = True) -> None:
        await _runtime_close_with_log(websocket, context, code, reason, send_reason=send_reason)

    async def subscribe_and_stream() -> None:
        """等订阅帧 → 建立订阅 → 持续推送。"""
        await _runtime_subscribe_and_stream(websocket, context, subscription, close_with_log, send_licensed)

    await _runtime_run_until_closed(websocket, context, subscription, monitor_access, subscribe_and_stream)
    return
