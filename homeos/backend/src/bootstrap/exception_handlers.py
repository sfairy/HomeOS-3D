"""Nest 结构错误响应与 FastAPI 异常处理器注册。

对外契约：``{ statusCode, errorCode, apiErrorCode?, error, message, timestamp, path, detail?, traceId? }``。
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from http import HTTPStatus

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import ValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException
from starlette.requests import ClientDisconnect

from ..config import Settings
from ..platform.core.http.diagnostics import (
    CODE_HINTS,
    ResourceHTTPError,
    backup_failure,
    exception_context,
    failure_trace,
    public_failure,
    remember_validation,
    tag_error,
    update_request_context,
    validation_reason,
)
from ..platform.core.http.errors import (
    BusinessException,
    ErrorCode,
    flatten_http_exception_message,
    localize_http_exception_message,
    resolve_api_error_code,
)
from ..platform.core.runtime.observability import get_trace_id

_SENSITIVE_5XX_MESSAGE = "服务器内部错误"

#: 客户端已断开（nginx 约定的 ``499 Client Closed Request``）
CLIENT_CLOSED_REQUEST_STATUS = 499
#: 客户端断开时的响应文案（对端多半收不到，仅用于访问日志与排障）
CLIENT_CLOSED_REQUEST_MESSAGE = "客户端已断开连接。"

logger = logging.getLogger("homeos.app")

_DETAIL_CONTEXT_FIELDS = (
    "code",
    "reasonCode",
    "hint",
    "reason",
    "phase",
    "stage",
    "retryAfterSeconds",
    "persistenceState",
    "upstreamStatus",
    "componentId",
    "componentName",
    "entityId",
    "entityName",
    "configurationPath",
    "validationRule",
    "validationOmitted",
    "attemptCount",
    "revision",
)


def _detail_fields(detail: object) -> dict[str, object]:
    if not isinstance(detail, dict):
        return {}
    fields: dict[str, object] = {}
    for key in _DETAIL_CONTEXT_FIELDS:
        value = detail.get(key)
        if isinstance(value, str) and value:
            fields[key] = value[:300]
        elif type(value) in (int, float, bool):
            fields[key] = value
    configuration = detail.get("configuration")
    if isinstance(configuration, dict):
        path = configuration.get("path")
        if isinstance(path, list) and path:
            from ..platform.core.http.diagnostics import _field_path

            fields.setdefault("configurationPath", _field_path(path))
        if isinstance(configuration.get("componentId"), str):
            fields.setdefault("componentId", configuration["componentId"][:128])
        if isinstance(configuration.get("reason"), str):
            fields.setdefault("reason", configuration["reason"][:240])
    if isinstance(detail.get("message"), str) and "reason" not in fields:
        fields["reason"] = detail["message"][:300]
    return fields


def _detail_message(detail: object, fallback: str) -> str:
    if isinstance(detail, dict):
        for key in ("message", "reason", "hint"):
            value = detail.get(key)
            if isinstance(value, str) and value.strip():
                return value.strip()
        return fallback
    return ""


def _remember_failure_context(request: Request, exc: Exception) -> dict[str, object]:
    context = exception_context(exc)
    phase = str(getattr(request.state, "diagnostic_context", {}).get("phase") or "")
    failure = backup_failure({**getattr(request.state, "diagnostic_context", {}), **context}) if phase else {}
    updates: dict[str, object] = {**context, **failure}
    if not updates.get("reason"):
        updates["reason"] = "服务内部运行异常。"
    if not updates.get("hint"):
        updates["hint"] = CODE_HINTS.get("UNHANDLED_EXCEPTION", "保留本次请求编号与日志，检查服务运行环境与数据文件状态。")
    update_request_context(request, finished=False, **updates)
    request.state.diagnostic_trace = failure_trace(exc)
    return updates


def iso_timestamp() -> str:
    now = datetime.now(UTC)
    return now.strftime("%Y-%m-%dT%H:%M:%S.") + f"{now.microsecond // 1000:03d}Z"


def full_path(request: Request) -> str:
    """等价 Express ``request.url``（路径 + 查询串，不含 scheme/host）。"""
    query = request.url.query
    return f"{request.url.path}?{query}" if query else request.url.path


def reason_phrase(status: int) -> str:
    try:
        return HTTPStatus(status).phrase
    except ValueError:
        return "Error"


def nest_error_payload(
    *,
    status: int,
    error_code: str,
    message: str,
    error: str,
    request: Request,
    trace_id: str | None,
    detail: object | None = None,
) -> dict[str, object]:
    payload: dict[str, object] = {
        "statusCode": status,
        "errorCode": error_code,
        "error": error,
        "message": message,
        "timestamp": iso_timestamp(),
        "path": full_path(request),
    }
    api_error_code = resolve_api_error_code(message)
    if api_error_code:
        # apiErrorCode 紧跟 errorCode（Nest 字段顺序）。
        payload = {
            "statusCode": status,
            "errorCode": error_code,
            "apiErrorCode": api_error_code,
            "error": error,
            "message": message,
            "timestamp": payload["timestamp"],
            "path": payload["path"],
        }
    if detail is not None:
        # detail 可为字符串或对象（如 ``{code: LICENSE_RESTRICTED}``），前端按类型分别消费。
        payload["detail"] = detail
    if trace_id:
        payload["traceId"] = trace_id
    return payload


def _response_headers(exc: Exception) -> dict[str, str] | None:
    """把异常自带的响应头规整成 ``JSONResponse`` 能接受的 ``dict[str, str]``。

    Starlette 的 ``HTTPException`` 允许 ``headers`` 里放 ``bytes`` 键值（ASGI 原生形态），
    直接 ``dict(...)`` 交给 ``JSONResponse`` 会在类型上不成立、运行时也只能靠运气恰好是 str。
    """
    raw = getattr(exc, "headers", None)
    if not raw:
        return None
    normalized: dict[str, str] = {}
    for key, value in dict(raw).items():
        text_key = key.decode("latin-1") if isinstance(key, bytes) else str(key)
        text_value = value.decode("latin-1") if isinstance(value, bytes) else str(value)
        normalized[text_key] = text_value
    return normalized or None


def _finalized_error_response(
    request: Request,
    exc: Exception,
    *,
    status: int,
    error_code: str,
    message: str,
    error: str,
    is_production: bool,
    detail: object | None = None,
) -> JSONResponse:
    """统一收尾：本地化文案、打诊断标记、拼 Nest 信封、透传异常自带响应头。

    这段逻辑在「业务异常」与「HTTP 异常」两个处理器里逐字相同（重复代码门禁也指出来了）；
    抽成一处后，``tag_error``（稳定错误码进响应头）与 5xx 文案脱敏只会有一种行为。
    """
    message = localize_http_exception_message(message, status, error)
    sensitive = status >= 500 and is_production
    display = _SENSITIVE_5XX_MESSAGE if sensitive else message
    # detail 也必须脱敏：避免泄露内网拓扑。
    safe_detail = None if sensitive else detail
    trace_id = get_trace_id() or request.headers.get("x-trace-id")
    tag_error(request, error_code=error_code, message=message)
    return JSONResponse(
        status_code=status,
        content=nest_error_payload(
            status=status,
            error_code=error_code,
            message=display,
            error=error,
            request=request,
            trace_id=trace_id,
            detail=safe_detail,
        ),
        headers=_response_headers(exc),
    )


def business_exception_json(
    request: Request,
    exc: BusinessException,
    *,
    is_production: bool,
) -> JSONResponse:
    status = exc.status_code
    message = exc.message
    error_code = str(exc.error_code)
    error = getattr(exc, "error_name", None) or reason_phrase(status)
    return _finalized_error_response(
        request,
        exc,
        status=status,
        error_code=error_code,
        message=message,
        error=error,
        is_production=is_production,
        detail=getattr(exc, "detail", None),
    )


def client_disconnect_json(request: Request) -> JSONResponse:
    return JSONResponse(
        status_code=CLIENT_CLOSED_REQUEST_STATUS,
        content=nest_error_payload(
            status=CLIENT_CLOSED_REQUEST_STATUS,
            error_code=str(ErrorCode.UNKNOWN),
            message=CLIENT_CLOSED_REQUEST_MESSAGE,
            error=reason_phrase(CLIENT_CLOSED_REQUEST_STATUS),
            request=request,
            trace_id=get_trace_id() or request.headers.get("x-trace-id"),
        ),
    )


def register_exception_handlers(app: FastAPI, settings: Settings) -> None:
    """注册统一 Nest 结构异常处理器（须在路由装配前调用）。"""

    async def _validation_response(request: Request, errors: list, *, error: str = "Bad Request") -> JSONResponse:
        status = 400
        message = validation_reason(errors)
        message = localize_http_exception_message(message, status, error)
        trace_id = get_trace_id() or request.headers.get("x-trace-id")
        remember_validation(request, errors)
        update_request_context(
            request,
            phase="request-validation",
            code="REQUEST_VALIDATION_FAILED",
            reason=message,
            hint=CODE_HINTS["REQUEST_VALIDATION_FAILED"],
        )
        tag_error(request, error_code="REQUEST_VALIDATION_FAILED", message=message)
        # detail 保留 pydantic 原始条目（3D 前端 setup.ts 读 detail[0].msg）。
        detail = [
            {
                "type": str(item.get("type", "")),
                "loc": [str(part) for part in item.get("loc", [])],
                "msg": str(item.get("msg", "")),
            }
            for item in errors
        ]
        return JSONResponse(
            status_code=status,
            content=nest_error_payload(
                status=status,
                error_code=str(ErrorCode.UNKNOWN),
                message=message,
                error=error,
                request=request,
                trace_id=trace_id,
                detail=detail,
            ),
            headers={"X-HA-Bridge-Error-Code": "REQUEST_VALIDATION_FAILED"},
        )

    @app.exception_handler(BusinessException)
    async def _business_exception(request: Request, exc: BusinessException):
        return business_exception_json(request, exc, is_production=settings.is_production)

    @app.exception_handler(ClientDisconnect)
    async def _client_disconnect(request: Request, exc: ClientDisconnect):
        # 断连属客户端行为：DEBUG 留一行线索即可，不打 5xx、不写堆栈。
        logger.debug("客户端在请求途中断开 %s %s: %s", request.method, request.url.path, exc)
        return client_disconnect_json(request)

    @app.exception_handler(ResourceHTTPError)
    async def _resource_exception(request: Request, exc: ResourceHTTPError):
        status = int(exc.status_code or 500)
        cause = exception_context(exc.error) if exc.error is not None else {}
        if status == 404 or exc.missing:
            code = "RESOURCE_NOT_FOUND"
        elif exc.decoding:
            code = "RESOURCE_DECODE_FAILED"
        else:
            code = "RESOURCE_READ_FAILED"
        reason = str(cause.get("causeReason") or exc.fallback or "请求的资源无法读取。")
        if exc.decoding:
            reason = "文件内容不是有效的 UTF-8 文本。"
        elif exc.missing or status == 404:
            reason = exc.fallback or "请求的资源不存在或已被移除。"
        hint = CODE_HINTS.get(code) or CODE_HINTS["RESOURCE_READ_FAILED"]
        message = exc.fallback or reason
        update_request_context(
            request,
            **{
                **cause,
                "phase": exc.phase,
                "code": code,
                "reason": reason,
                "hint": hint,
                "stage": exc.phase,
            },
        )
        detail = {"code": code, "reason": reason[:240], "hint": hint}
        if exc.error is not None:
            request.state.diagnostic_trace = failure_trace(exc.error)
        tag_error(request, error_code=code, message=message)
        error_name = str(getattr(exc, "error_name", None) or reason_phrase(status))
        return _finalized_error_response(
            request,
            exc,
            status=status,
            error_code=str(ErrorCode.NOT_FOUND if status == 404 else ErrorCode.UNKNOWN),
            message=message,
            error=error_name,
            is_production=settings.is_production,
            detail=detail,
        )

    @app.exception_handler(StarletteHTTPException)
    async def _http_exception(request: Request, exc: StarletteHTTPException):
        status = exc.status_code
        raw_detail = exc.detail
        if isinstance(raw_detail, (list, tuple)):
            message = flatten_http_exception_message(list(raw_detail), reason_phrase(status))
        elif isinstance(raw_detail, str):
            message = raw_detail
        else:
            message = _detail_message(raw_detail, "") or (
                str(raw_detail) if raw_detail is not None else reason_phrase(status)
            )
        error = getattr(exc, "error_name", None) or reason_phrase(status)
        # 异常可自带稳定错误码；没带就沿用 UNKNOWN（复刻 Nest 行为）。
        error_code = str(getattr(exc, "error_code", None) or ErrorCode.UNKNOWN)
        fields = _detail_fields(raw_detail)
        context = getattr(request.state, "diagnostic_context", {})
        phase = str(fields.get("phase") or context.get("phase") or "")
        if fields:
            update_request_context(request, finished=False, **fields)
        if phase:
            failure = backup_failure({**context, **fields})
            if failure:
                update_request_context(request, **failure)
        if status >= 400 and "reason" not in fields and message:
            update_request_context(request, reason=message, hint=CODE_HINTS.get(str(fields.get("code") or ""), ""))
        diagnostic_code = str(fields.get("code") or fields.get("reasonCode") or "")
        if diagnostic_code:
            tag_error(request, error_code=diagnostic_code, message=message)
        return _finalized_error_response(
            request,
            exc,
            status=status,
            error_code=error_code,
            message=message,
            error=error,
            is_production=settings.is_production,
            detail=raw_detail,
        )

    @app.exception_handler(RequestValidationError)
    async def _validation_error(request: Request, exc: RequestValidationError):
        # 复刻 Nest ValidationPipe：pydantic 英文文案逐条翻成中文。
        return await _validation_response(request, list(exc.errors()))

    @app.exception_handler(ValidationError)
    async def _pydantic_validation_error(request: Request, exc: ValidationError):
        return await _validation_response(request, list(exc.errors()), error="ValidationError")

    @app.exception_handler(Exception)
    async def _unhandled(request: Request, _exc: Exception):
        # 外层中间件（授权门禁 / 外壳 / 请求体门禁）没有 ExceptionMiddleware 兜底，那里冒出来的断连会直接落到这里：仍按 499 处理，别记成服务端故障。
        if isinstance(_exc, ClientDisconnect):
            logger.debug("客户端在请求途中断开 %s %s: %s", request.method, request.url.path, _exc)
            return client_disconnect_json(request)
        status = 500
        trace_id = get_trace_id() or request.headers.get("x-trace-id")
        # 开发期把未捕获异常打到日志，便于定位媒体代理等 500。
        logger.exception(
            "未处理异常 %s %s trace=%s: %s",
            request.method,
            request.url.path,
            trace_id,
            _exc,
        )
        updates = _remember_failure_context(request, _exc)
        failure = public_failure({**getattr(request.state, "diagnostic_context", {}), **updates})
        reason = str(failure.get("reason") or updates.get("reason") or "服务内部运行异常。")
        hint = str(failure.get("hint") or updates.get("hint") or CODE_HINTS["UNHANDLED_EXCEPTION"])
        if not settings.is_production and "reason" in failure:
            request.state.diagnostic_message = f"{type(_exc).__name__}: {_exc}"
        tag_error(request, error_code="UNHANDLED_EXCEPTION", message=str(updates.get("causeReason") or reason))
        detail = {"code": "UNHANDLED_EXCEPTION", "reason": reason[:240], "hint": hint[:400]}
        return JSONResponse(
            status_code=status,
            content=nest_error_payload(
                status=status,
                error_code=str(ErrorCode.UNKNOWN),
                message=_SENSITIVE_5XX_MESSAGE if settings.is_production else f"{type(_exc).__name__}: {_exc}",
                error=_SENSITIVE_5XX_MESSAGE,
                request=request,
                trace_id=trace_id,
                detail=detail,
            ),
        )
