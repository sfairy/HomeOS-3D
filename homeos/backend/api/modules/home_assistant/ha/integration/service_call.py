from __future__ import annotations

import asyncio
import traceback
from collections.abc import Callable
from typing import Any, Protocol

from sqlalchemy import select
from sqlalchemy.orm import Session
from sqlalchemy.sql.elements import ColumnElement

from .client import HAClientError
from .connection_diagnostics import ha_failure_fields, ha_http_detail
from .connection_query import active_connection
from .crypto import CredentialCipherError
from ....devices.commands.command_proxy import build_control_result, build_service_call_dto, dispatch_service_call
from ....devices.commands.command_proxy_auth import RegistryTargetResolver, assert_command_proxy_authorized
from ....license import features as feature_codes
from .....platform.database.database import Database
from .....platform.database.models import HAConnection, HAEntity
from .....platform.home_assistant.service_payload_rules import (
    ServicePayloadRejected,
    validate_service_payload,
)
from .....platform.http.errors import BusinessException


class ServiceCallPayload(Protocol):
    """服务调用入参的**结构**契约（不 import ``schemas``：域层不认识 HTTP 契约模块）。

    ``api`` 侧传进来的就是 ``schemas.HAServiceCallRequest`` —— 它天然满足这个协议；
    这里只声明本模块真正读的四个字段，于是「域层不用为了一个类型注解去 import 上层」。
    """

    domain: str
    service: str
    entity_id: str
    data: dict[str, Any]
    #: 同一手势的幂等键（可选）。只有带键的调用才会被 ``CommandProxyService`` 去重，这样「连按两次」仍会执行两次，而「同一请求被重发」只执行一次。
    idempotency_key: str | None


#: 域内表达 HTTP 结果用的状态码（与 FastAPI ``status`` 同值，但不 import 它）。
_FORBIDDEN = 403
_CONFLICT = 409
_NOT_FOUND = 404
_BAD_GATEWAY = 502


class ServiceCallRejected(Exception):
    """服务调用被拒：``status_code`` + ``detail`` 由 api 层原样转成 ``HTTPException``。"""

    def __init__(self, status_code: int, detail: str | dict[str, Any]) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def _parameter_field_context(data: Any) -> dict[str, Any]:
    """只记服务参数的**字段名**（不记值）：值可能含令牌、密码等敏感内容。"""
    if not isinstance(data, dict) or not data:
        return {}
    return {"parameterFields": ",".join(sorted(str(key) for key in data)[:24])[:256]}


def ha_entity_conditions(
    connection_id: str,
    entity_id: str,
    *,
    domain: str | None = None,
    enabled_only: bool = True,
) -> list[ColumnElement[bool]]:
    conditions: list[ColumnElement[bool]] = [
        HAEntity.connection_id == connection_id,
        HAEntity.entity_id == entity_id,
        HAEntity.sync_status == "active",
    ]
    if domain is not None:
        conditions.append(HAEntity.domain == domain)
    if enabled_only:
        conditions.append(HAEntity.disabled_by.is_(None))
    return conditions


def load_ha_entity_context(
    database_manager: Database,
    entity_id: str,
    access_check: Callable[[Session, str], None] | None = None,
    *,
    enabled_only: bool = True,
    domain: str | None = None,
) -> tuple[HAConnection | None, bool]:
    """连接 + 「实体是否可用」一次读完（同会话，避免两次开库）。

    ``access_check`` 是实体级 ACL 的注入点：api 层传入 ``require_viewer_entity``
    （占位实现，恒放行），域内因此不需要认识查看者类型。
    """
    with database_manager.session_factory() as database:
        if access_check is not None:
            access_check(database, entity_id)
        connection = active_connection(database)
        if connection is None:
            return None, False
        entity_exists = (
            database.scalar(
                select(HAEntity.id).where(
                    *ha_entity_conditions(connection.id, entity_id, domain=domain, enabled_only=enabled_only)
                )
            )
            is not None
        )
        database.expunge(connection)
        return connection, entity_exists


def _saved_cover_context(request: Any, payload: Any) -> tuple[dict | None, dict | None]:
    """读取已保存的 2D 控件 / 弹窗窗帘属性（仅用于轨道方向与梦幻帘校验）。"""
    import json as _json

    from ....dashboard.panel.entity_refs import saved_cover_properties
    from ....settings.ui_config.global_popups import hydrate_document_popups
    from .....platform.database.models import ProjectDraft

    ref = getattr(payload, "cover_binding", None)
    if ref is None:
        return None, None
    project_id = getattr(ref, "project_id", None)
    control_id = getattr(ref, "id", None)
    popup_id = getattr(ref, "popup_id", None)
    if not project_id or not control_id:
        return None, None
    with request.app.state.database.session_factory() as database:
        draft = database.get(ProjectDraft, project_id)
        if draft is None:
            return None, None
        try:
            document = _json.loads(draft.document_json)
        except (TypeError, ValueError):
            return None, None
        if not isinstance(document, dict):
            return None, None
        if popup_id:
            document = hydrate_document_popups(database, document, referenced_only=True)
        return document, saved_cover_properties(document, payload.entity_id, control_id, popup_id)


async def _validate_cover_service_call(request: Any, payload: Any) -> None:
    from .....platform.contracts.cover import (
        COVER_SERVICES,
        resolve_cover_context,
        validate_cover_command,
    )

    service = getattr(payload, "service", "")
    if getattr(payload, "domain", "") != "cover" or service not in COVER_SERVICES:
        return
    document, properties = await asyncio.to_thread(_saved_cover_context, request, payload)
    directions, standard_rail = resolve_cover_context(
        document,
        properties,
        payload.entity_id,
        service,
        dream_blades=bool(getattr(payload, "dream_blades", False)),
    )
    motor_reversed = None if len(directions) > 1 else (True in directions)
    state_hub = getattr(getattr(request.app.state.studio_ha, "state_hub", None), "snapshot", None)
    reports = None
    if state_hub is not None:
        try:
            reports = await state_hub({payload.entity_id})
        except Exception:
            reports = None
    state = reports[0] if reports else None
    try:
        validate_cover_command(
            service,
            payload.data,
            state,
            dream=True,
            motor_reversed=motor_reversed,
            standard_rail=standard_rail,
        )
    except ServicePayloadRejected as error:
        raise ServiceCallRejected(error.status_code, error.detail) from error


def _validate_service_call(payload: ServiceCallPayload) -> None:
    """白名单 + 参数字段 + 灯光参数 + 域匹配。

    实现在 ``platform/home_assistant/service_payload_rules.py``，与命令代理出口（``/services/call``
    / 语音 / 管家工具）共用同一份判据。这里只负责把领域异常翻回本模块原有的
    ``ServiceCallRejected``（状态码与文案逐字不变，前端与冒烟脚本依赖它们）。
    """
    try:
        validate_service_payload(
            payload.domain,
            payload.service,
            payload.data,
            payload.entity_id,
            policy="http",
        )
    except ServicePayloadRejected as rejected:
        raise ServiceCallRejected(rejected.status_code, rejected.detail) from rejected


async def execute_service_call(
    request: Any,
    payload: ServiceCallPayload,
    *,
    access_check: Callable[[Session, str], None] | None = None,
) -> dict[str, Any]:
    if not await asyncio.to_thread(request.app.state.license_service.allows, feature_codes.FEATURE_HA_CONTROL):
        raise ServiceCallRejected(_FORBIDDEN, "当前授权不允许控制 Home Assistant。")
    _validate_service_call(payload)
    connection, entity_exists = await asyncio.to_thread(
        load_ha_entity_context,
        request.app.state.database,
        payload.entity_id,
        access_check,
    )
    if connection is None:
        raise ServiceCallRejected(_CONFLICT, "请先配置 Home Assistant 连接。")
    if not entity_exists:
        raise ServiceCallRejected(_NOT_FOUND, "实体不存在、已禁用或已失联。")
    # 与 ``/services/call`` 共用实体级白名单（当前恒为空 → 恒放行）。
    await assert_command_proxy_authorized(
        {
            "domain": payload.domain,
            "service": payload.service,
            "entity_id": payload.entity_id,
            "service_data": payload.data,
        },
        None,
        RegistryTargetResolver(request),
    )
    await _validate_cover_service_call(request, payload)
    try:
        # 唯一执行出口：CommandProxyService（幂等去重 → 高风险拦截 → HA 下发）。
        envelope = await dispatch_service_call(
            request.app.state.command_proxy,
            build_service_call_dto(
                domain=payload.domain,
                service=payload.service,
                entity_id=payload.entity_id,
                service_data=payload.data,
                idempotency_key=payload.idempotency_key,
            ),
        )
        result = envelope.get("data") if isinstance(envelope, dict) else envelope
        verification_fields = {
            key: envelope[key]
            for key in ("verified", "verification", "skipped", "pending", "replayed", "queued")
            if isinstance(envelope, dict) and key in envelope
        }
    except (BusinessException, HAClientError, CredentialCipherError) as error:
        request.state.diagnostic_error_logged = True
        operation = f"{payload.domain}.{payload.service}"
        failure = ha_failure_fields(
            error,
            phase="device-control",
            operation=operation,
            device_uncertain=True,
        )
        request.app.state.global_log.append(
            "error",
            "仪表盘编辑器",
            "设备操作",
            f"设备服务调用失败：{payload.entity_id} · {operation}",
            context={
                "entityId": payload.entity_id,
                "service": operation,
                "status": _BAD_GATEWAY,
                "eventType": "设备控制",
                **failure,
                "hint": f"{failure.get('hint') or '检查设备实体状态与 HA 服务日志'}；参数只记字段名，不记提交值。",
                **_parameter_field_context(payload.data),
            },
            details=traceback.format_exc(),
        )
        raise ServiceCallRejected(_BAD_GATEWAY, ha_http_detail(
            error,
            phase="device-control",
            operation=operation,
            device_uncertain=True,
        )) from error
    verified = verification_fields.get("verified")
    # 「已确认没到达目标态」必须记 warning：把它写成 success 会让审计结论正好相反。
    level = "warning" if verified is False else "success"
    request.app.state.global_log.append(
        level,
        "仪表盘编辑器",
        "设备操作",
        f"设备服务调用已返回：{payload.entity_id} · {payload.domain}.{payload.service}（实际动作以设备回报为准）",
        context={
            "entityId": payload.entity_id,
            "service": f"{payload.domain}.{payload.service}",
            "eventType": "操作记录",
            "phase": "device-control",
            "code": "HA_SERVICE_RETURNED",
            **({"verified": False} if verified is False else {}),
            **_parameter_field_context(payload.data),
        },
    )
    # 响应形状与 ``/services/call`` 保持一致：``ok`` 由统一判据算出（不是恒 True），并保留 ``result``（HA 原始响应）与三态字段。``ok=True`` 恒定的旧行为会把「幂等键命中仍在 inflight」当成成功，前端因此不再重试。
    normalized = build_control_result(envelope if isinstance(envelope, dict) else {})
    forwarded = {
        key: normalized[key]
        for key in ("verified", "verification", "skipped", "pending", "replayed", "queued")
        if key in normalized
    }
    return {"ok": bool(normalized.get("ok")), "result": result, **forwarded}


__all__ = ["ServiceCallPayload", "ServiceCallRejected", "execute_service_call", "load_ha_entity_context"]
