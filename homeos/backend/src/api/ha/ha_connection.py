"""HA 连接配置接口。"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from fastapi import APIRouter, HTTPException, Request, status
from sqlalchemy import select

from ...dependencies import (
    DatabaseSession,
    LicensedUser,
    ViewerPrincipal,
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
from ...domains.ha.integration.errors import connection_error_message
from ...domains.ha.integration.schema import HAConnectionInput, HATestRequest
from ...domains.ha.integration.service_call import load_ha_entity_context
from ...domains.license import features as feature_codes
from ...platform.core.db.database import Database
from ...platform.core.db.exec import run_db
from ...platform.core.db.models import (
    HAConnection,
    HAEntity,
)
from ...platform.core.http.errors import BusinessException, ErrorCode, api_error
from ...platform.security.viewer_scope import require_viewer_entity

logger = logging.getLogger(__name__)

router = APIRouter()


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
async def delete_connection(request: Request, _user: LicensedUser) -> None:
    database_manager = request.app.state.database
    connection = await run_db(load_active_connection_snapshot, database_manager)
    if connection is None:
        raise BusinessException(ErrorCode.NOT_FOUND, api_error("HA_CONNECTION_NOT_FOUND"))
    connector = request.app.state.studio_ha
    await connector.stop()
    try:
        def _delete_connection_row() -> None:
            # 在线程内新建会话：请求级 Session 不能跨线程复用。
            with database_manager.session_factory() as session:
                row = active_connection(session)
                if row is not None:
                    session.delete(row)
                session.commit()

        await run_db(_delete_connection_row)
        # 唯一重置入口：断开后清空；Hub / L1 的成对清理与广播都在 state_reset 里。
        from ...domains.ha.integration.state_reset import reset_ha_state_models

        await reset_ha_state_models(request.app.state, connector, reason="connection-deleted")
    finally:
        await connector.restart()
    await request.app.state.global_log.append_async(
        "warning", "Home Assistant", "连接", "Home Assistant 连接配置已删除"
    )

@router.post("/test")
async def test_connection(
    command: HATestRequest,
    request: Request,
    _user: LicensedUser,
) -> dict[str, Any]:
    connection = await run_db(load_active_connection_snapshot, request.app.state.database)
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
    _user: LicensedUser,
) -> dict[str, Any]:
    if not await asyncio.to_thread(
        request.app.state.license_service.allows, feature_codes.FEATURE_HA_CONFIGURE
    ):
        raise BusinessException(ErrorCode.FORBIDDEN, api_error("HA_CONFIGURE_NOT_LICENSED"))
    connector = request.app.state.studio_ha
    database_manager = request.app.state.database
    connection = await run_db(load_active_connection_snapshot, database_manager)
    verify_tls, external_verify_tls = connection_verify_flags(command, connection)
    endpoints = endpoint_candidates(command.base_url, verify_tls, command.external_base_url, external_verify_tls)
    new_addresses = (command.base_url, command.external_base_url)
    previous_addresses = (connection.base_url, connection.external_base_url) if connection is not None else None
    token = connection_access_token(command, connection, connector, new_addresses, previous_addresses)
    test_results = await probe_connection_endpoints(request, endpoints, token)
    targets = resolved_connection_targets(test_results, command)

    def _persist_connection() -> HAConnection:
        # 线程内自建并关闭会话，返回 expunge 后的快照，避免请求级 Session 跨线程使用。
        with database_manager.session_factory() as session:
            row = active_connection(session)
            if row is None:
                row = create_connection_row(command, connector, token, verify_tls, external_verify_tls, targets)
                session.add(row)
            else:
                update_connection_row(row, command, connector, verify_tls, external_verify_tls, targets)
            session.commit()
            session.refresh(row)
            session.expunge(row)
            return row

    connection = await run_db(_persist_connection)
    await connector.restart()
    await log_connection_address_change(request, command, previous_addresses, connection)
    await log_connection_endpoint_warnings(request, test_results, connection)
    return {**connection_payload(connection, request), "test": targets.tested, "endpoints": test_results}
