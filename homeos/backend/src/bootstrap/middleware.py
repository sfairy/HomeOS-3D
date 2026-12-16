from __future__ import annotations

import asyncio
import json
import logging
import time
from datetime import UTC, datetime
from typing import Any

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from starlette.datastructures import Headers, MutableHeaders, QueryParams
from starlette.requests import ClientDisconnect
from starlette.types import ASGIApp, Receive, Scope, Send

from .exception_handlers import business_exception_json, nest_error_payload
from ..config import Settings
from ..domains.license import features as feature_codes
from ..domains.license.guard import (
    ASSET_SUFFIXES,
    LICENSE_EXPIRED_GRACE_WS_PREFIXES,
    is_expired_grace_path,
    is_license_exempt_path,
)
from ..domains.logs.global_log import event_context
from ..platform.core.http.diagnostics import (
    DEFERRED_KEY,
    SLOW_REQUEST_MILLISECONDS,
    STATE_KEY,
    diagnostic_headers,
    operation_name,
    request_entity_context,
    round_ms,
)
from ..platform.core.http.errors import BusinessException, ErrorCode, api_error
from ..platform.core.http.text_compression import TextGZipMiddleware
from ..platform.core.http.upload_limits import PATH_BODY_LIMIT_OVERRIDES
from ..platform.core.runtime.observability import (
    get_trace_id,
    new_request_id,
    record_http_request,
    reset_trace_id,
    set_trace_id,
)
from ..platform.security.body_limit import BodyLimitMiddleware
from ..platform.security.cookies import is_https_deploy_mode, is_request_secure
from ..platform.security.cors import CorsMiddleware
from ..platform.security.csrf import CsrfMiddleware

logger = logging.getLogger("homeos.app")

#: 生产环境下 5xx 对外统一的文案。与 ``exception_handlers`` 里那份必须一致 ——
#: 它是给用户看的最后一道兜底，不能把异常类型 / 路径 / SQL 片段泄到浏览器。
_SENSITIVE_5XX_MESSAGE = "服务器内部错误"

#: 程序版本（响应头用）。只读一次：镜像里 `_version` 是烘入的常量，不会运行期变化。
_APP_VERSION_CACHE: list[str] = []


def _app_version() -> str:
    if not _APP_VERSION_CACHE:
        from ..version import load_app_version

        _APP_VERSION_CACHE.append(load_app_version())
    return _APP_VERSION_CACHE[0]


#: 自身日志接口不参与诊断（否则每次查日志都先写一条日志，形成自激）。
_DIAGNOSTIC_SKIP_PREFIXES = ("/api/v1/logs",)

#: 只有接口路径进诊断：静态产物与页面导航不是「操作」，逐条记录只会制造噪声。
_DIAGNOSTIC_PREFIXES = ("/api/", "/render-cache/")


class _HttpPassthroughMiddleware:
    """HTTP 中间件公共骨架：``__init__`` 与「非 HTTP 流量原样放行」只写一份。

    两个中间件（诊断 / 耗时）的这段逻辑原本逐字重复，被重复代码门禁判为新增重复；
    提到基类后既消掉重复，也保证「WS / lifespan 一律不拦」这条约束只有一处实现。
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def _pass_through(self, scope: Scope, receive: Receive, send: Send) -> None:
        await self.app(scope, receive, send)


class RequestDiagnosticsMiddleware(_HttpPassthroughMiddleware):
    """请求诊断：``X-Request-ID``、错误码响应头、慢请求与 4xx/5xx 的中文归因。

    对本项目是「原 ``record_request_diagnostics`` 的等价实现」，但按本项目分层把
    纯函数搬到了 :mod:`platform.core.http.diagnostics`，这里只负责掐表、取状态、
    落一条日志（``append`` 只入内存队列，不阻塞事件循环）与清理上下文。

    注册位置在**最外层**（见 :func:`register_outer_middleware`）：这样 CSRF / CORS /
    请求体门禁 / 授权门禁的拒绝也能被看见，而不只是走到路由之后的响应。
    """

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self._pass_through(scope, receive, send)
            return
        started = time.monotonic()
        headers = Headers(scope=scope)
        trace_id = headers.get("x-trace-id") or new_request_id()
        token = set_trace_id(trace_id)
        path = scope.get("path") or ""
        method = scope.get("method") or "GET"
        state = scope.setdefault("state", {})
        state["trace_id"] = trace_id
        context = {
            "requestId": trace_id,
            "requestTimestamp": datetime.now(UTC).isoformat(),
            "method": method,
            "path": path,
            "operation": operation_name(path, method),
            "peer": (scope.get("client") or ("", 0))[0],
            "userAgent": (headers.get("user-agent") or "")[:384],
            **request_entity_context(path, QueryParams(scope=scope)),
        }
        state[STATE_KEY] = context
        state["log_context"] = context
        state["diagnostic_started_at"] = started
        context_token = event_context.set(context)
        outcome: dict[str, int] = {}

        async def send_wrapper(message: Any) -> None:
            if message["type"] == "http.response.start":
                status = int(message.get("status", 0))
                outcome["status"] = status
                if status >= 400:
                    try:
                        await RequestDiagnosticsMiddleware._log_error_before_headers(
                            scope, path, started, status
                        )
                        outcome["summary_logged"] = True
                    except Exception:
                        logger.debug("请求诊断提前落日志失败，已跳过", exc_info=True)
                response_headers = MutableHeaders(scope=message)
                response_headers.setdefault("X-Request-ID", trace_id)
                # 程序版本放进响应头 —— 报障时前端能直接读出「用户跑的是哪一版」。
                response_headers.setdefault("X-HA-Bridge-Version", _app_version())
                for key, value in diagnostic_headers(Request(scope)).items():
                    response_headers.setdefault(key, value)
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        finally:
            # 诊断落日志失败绝不能改变响应结果：停机窗口里队列/线程池已收尾时，
            # 这里抛出去只会把一个正常返回变成 500。
            try:
                await self._finish(
                    scope,
                    started,
                    outcome.get("status", 0),
                    summary_logged=bool(outcome.get("summary_logged")),
                )
            except Exception:
                logger.debug("请求诊断落日志失败，已跳过", exc_info=True)
            finally:
                event_context.reset(context_token)
            reset_trace_id(token)

    @staticmethod
    def _should_log(path: str) -> bool:
        if not path.startswith(_DIAGNOSTIC_PREFIXES):
            return False
        return not path.startswith(_DIAGNOSTIC_SKIP_PREFIXES)

    @staticmethod
    async def _log_error_before_headers(scope: Scope, path: str, started: float, status: int) -> None:
        request = Request(scope)
        store = getattr(getattr(scope.get("app"), "state", None), "global_log", None)
        if store is None:
            return
        duration = (time.monotonic() - started) * 1000
        context = dict(getattr(request.state, STATE_KEY, None) or {})
        context["status"] = status
        context["durationMs"] = round_ms(duration)
        trace = getattr(request.state, "diagnostic_trace", None)
        middleware = RequestDiagnosticsMiddleware.__new__(RequestDiagnosticsMiddleware)
        event = await middleware._append_summary(
            store, path, status, duration, context, trace if isinstance(trace, str) else None
        )
        if isinstance(event, dict) and isinstance(event.get("id"), str):
            request.state.diagnostic_context["diagnosticEventId"] = event["id"]

    async def _finish(self, scope: Scope, started: float, status: int, *, summary_logged: bool = False) -> None:
        """按状态码 / 耗时落一条诊断，并把延后事件一并写出。

        这里跑在事件循环线程上：写日志一律走「线程池」或「延迟队列」，绝不同步拿
        全局日志的写锁 —— 日志文件贴着容量上限时，prune 会持锁重写整份文件，
        同步写一条就会把整个事件循环（以及所有实时连接）一起卡住。
        """
        request = Request(scope)
        store = getattr(getattr(scope.get("app"), "state", None), "global_log", None)
        if store is None:
            return
        duration = (time.monotonic() - started) * 1000
        context = dict(getattr(request.state, STATE_KEY, None) or {})
        context["status"] = status
        context["durationMs"] = round_ms(duration)
        trace = getattr(request.state, "diagnostic_trace", None)
        if not summary_logged:
            context["status"] = status
            context["durationMs"] = round_ms(duration)
            await self._append_summary(store, request.url.path, status, duration, context, trace)
        await self._flush_deferred(store, request, context)

    async def _append_summary(
        self, store: Any, path: str, status: int, duration: float, context: dict, trace: str | None = None
    ) -> Any:
        if not self._should_log(path):
            return None
        operation = str(context.get("operation") or "接口请求")
        if status >= 500:
            return await store.append_async(
                "error",
                "系统后台",
                "接口",
                f"接口运行异常：{operation} · HTTP {status}",
                context=context,
                details=trace if isinstance(trace, str) else None,
                correlate=True,
            )
        if status >= 400:
            return await store.append_async(
                "warning",
                "系统后台",
                "接口",
                f"接口返回错误：{operation} · HTTP {status}",
                context=context,
                details=trace if isinstance(trace, str) else None,
                correlate=True,
            )
        if duration >= SLOW_REQUEST_MILLISECONDS:
            context["code"] = "HTTP_REQUEST_SLOW"
            context["hint"] = "本次接口已返回；若反复耗时较长，检查服务负载与网络，操作结果以对应状态为准。"
            # 慢请求是唯一「可能每分钟都出现」的一类：入队即返回，不占线程池。
            store.append_deferred(
                "warning", "系统后台", "性能", f"接口响应缓慢：{operation} · {round(duration)} 毫秒", context=context
            )
        return None

    @staticmethod
    async def _flush_deferred(store: Any, request: Request, context: dict) -> None:
        queued = getattr(request.state, DEFERRED_KEY, None)
        dropped = int(getattr(request.state, "deferred_diagnostics_dropped", 0) or 0)
        # 逐条写时把请求上下文隔离掉：这些事件自带 `context` 快照，若继续继承
        # `event_context`，后续记录的 requestId 会被串到别的请求上。
        for item in queued or []:
            token = event_context.set({})
            try:
                await store.append_async(
                    item["level"],
                    item.get("source") or "系统后台",
                    item.get("category") or "请求阶段诊断",
                    item["message"],
                    context=item["context"],
                )
            finally:
                event_context.reset(token)
        if dropped:
            store.append_deferred(
                "warning",
                "系统后台",
                "日志采集",
                f"本请求有 {dropped} 条阶段诊断超过保留上限，信息可能不完整。",
                context={**context, "code": "REQUEST_DIAGNOSTICS_TRUNCATED", "droppedEvents": dropped},
            )


#: 不进入 HTTP 直方图的路径：静态产物与长连接媒体不是「接口」，逐请求记录只会制造噪声。
_HTTP_TIMING_SKIP_PREFIXES = (
    "/metrics",
    "/static/",
    "/fonts/",
    "/favicon",
    "/api/v1/modules/interaction3d/core/",
    "/api/camera_proxy_stream/",
    "/api/hls/",
)


class HttpTimingMiddleware(_HttpPassthroughMiddleware):
    """按路由模板记录 HTTP 耗时（Prometheus 直方图）。

    纯 ASGI：只在 http.response.start 时读 scope['route'].path，不缓存/缓冲 body，
    因此不会改变任何响应语义。路由模板来自 Starlette 的路由匹配结果，天然把
    /projects/{project_id} 这类路径参数收敛成一个标签；匹配失败的请求归 __unmatched__。
    """

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self._pass_through(scope, receive, send)
            return
        path = scope.get("path") or ""
        if any(path.startswith(prefix) for prefix in _HTTP_TIMING_SKIP_PREFIXES):
            await self._pass_through(scope, receive, send)
            return
        started = time.perf_counter()
        method = scope.get("method") or "GET"

        async def send_wrapper(message: Any) -> None:
            if message["type"] == "http.response.start":
                route = scope.get("route")
                route_path = getattr(route, "path", None) or "__unmatched__"
                record_http_request(
                    str(route_path),
                    str(method),
                    int(message.get("status", 500)),
                    time.perf_counter() - started,
                )
            await send(message)

        await self.app(scope, receive, send_wrapper)


class LicenseGuardMiddleware:
    """商业授权门禁（等价 Nest ``LicenseGuard``）：未激活时白名单外直接 401。"""

    def __init__(self, app: ASGIApp, settings: Settings) -> None:
        self.app = app
        self.settings = settings

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        scope_type = scope["type"]
        if scope_type != "http":
            if scope_type == "websocket":
                await self._guard_websocket(scope, receive, send)
                return
            await self.app(scope, receive, send)
            return
        request = Request(scope, receive)
        service = getattr(request.app.state, "license_service", None)
        path = request.url.path
        exempt = is_license_exempt_path(path, request.method, request.headers.get("accept", ""))
        if self.settings.license_required and service is None and not exempt:
            # 严格模式下授权服务缺失必须 fail-closed（装配错误不等于免授权）。
            response = JSONResponse(status_code=503, content={"detail": "授权服务暂不可用，请稍后重试。"})
            await response(scope, receive, send)
            return
        if service is not None and self.settings.license_required:
            if not exempt:
                # 用 ``api`` 能力码而不是裸 ``allows()``：按商店的能力目录，``api`` 就是
                # 「登录后读写业务数据的通用接口，其余能力码的前置条件」。
                # 先读纯内存缓存；未命中才把同步 SQLAlchemy 读放到线程池。
                allowed = service.cached_allows(feature_codes.FEATURE_API)
                if allowed is None:
                    allowed = await asyncio.to_thread(service.allows, feature_codes.FEATURE_API)
                if not allowed:
                    # 租约刚过期（宽限窗口内）只降级编辑类能力：设备控制与实时状态仍可用，
                    # 否则家里断网几天就整台设备停摆（见 LICENSE_EXPIRED_GRACE_PREFIXES）。
                    if await asyncio.to_thread(service.expired_grace_active) and is_expired_grace_path(
                        path, request.method
                    ):
                        await self.app(scope, receive, send)
                        return
                    _warn_if_asset_blocked(path)
                    response = business_exception_json(
                        request,
                        BusinessException(ErrorCode.UNAUTHORIZED, api_error("LICENSE_INACTIVE"), 401),
                        is_production=self.settings.is_production,
                    )
                    await response(scope, receive, send)
                    return
        await self.app(scope, receive, send)

    async def _guard_websocket(self, scope: Scope, receive: Receive, send: Send) -> None:
        """WS 握手授权检查：未授权时按 1008（policy violation）关闭连接。

        这里必须就地拒绝、不能先交给路由再判：握手一旦被接受，后续推送就绕过了所有
        HTTP 门禁。ASGI 允许在接受握手前直接发 websocket.close，浏览器会把它当成
        握手失败（uvicorn 回 403），因此不会下发任何业务数据。
        """
        app = scope.get("app")
        service = getattr(getattr(app, "state", None), "license_service", None)
        path = scope.get("path") or ""
        # 与 HTTP 分支同一条理由：严格模式下授权服务缺失必须 fail-closed。
        if self.settings.license_required and service is None and not is_license_exempt_path(path, "GET"):
            await send({"type": "websocket.close", "code": 1011})
            return
        if service is not None and self.settings.license_required and not is_license_exempt_path(path, "GET"):
            allowed = service.cached_allows(feature_codes.FEATURE_API)
            if allowed is None:
                allowed = await asyncio.to_thread(service.allows, feature_codes.FEATURE_API)
            if not allowed:
                # 宽限期内实时通道必须能连（否则面板只剩静态壳）。
                if await asyncio.to_thread(service.expired_grace_active) and path.startswith(
                    LICENSE_EXPIRED_GRACE_WS_PREFIXES
                ):
                    await self.app(scope, receive, send)
                    return
                await send({"type": "websocket.close", "code": 1008})
                return
        await self.app(scope, receive, send)


def _warn_if_asset_blocked(path: str) -> None:
    """门禁拦下的路径「像是前端产物」时告警一次。

    这是本模块最贵的一种误配，且它的症状**不在后端日志里**：未激活时页面白屏、控制台只有
    一串 401 与「MIME type ('application/json') is not a supported stylesheet」，而激活页
    自己也是用这些产物渲染的 —— 于是用户永远走不到激活那一步（死锁）。豁免名单在
    ``domains/license/guard.py``，漏一个挂载前缀就会重现，所以在拦下的那一刻把线索写进日志。
    """
    lowered = path.lower()
    if not lowered.endswith(tuple(ASSET_SUFFIXES)):
        return
    logger.warning(
        "授权门禁拦下了疑似前端产物：%s —— 未激活时页面会白屏、且激活页自身也渲染不出来。"
        "请核对 domains/license/guard.py 的 LICENSE_EXEMPT_STATIC_PREFIXES 是否覆盖该挂载点。",
        path,
    )


class SecurityHeadersMiddleware:
    """对齐 Nest Helmet 的基线安全头（CSP 等由 studio_shell 按页面再收紧）。"""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        # HSTS 只在"浏览器确实走 HTTPS"时下发：除显式 `COOKIE_SECURE=true` 外，
        # 还要认可信代理送来的 `X-Forwarded-Proto: https`（auto 模式的正常部署形态）。
        # 明文 HTTP 下发 HSTS 会让浏览器把该主机钉死，是比漏发更糟的故障。
        secure_transport = is_https_deploy_mode() or is_request_secure(Request(scope))

        async def send_wrapper(message: Any) -> None:
            if message["type"] == "http.response.start":
                headers = MutableHeaders(scope=message)
                headers.setdefault("X-Content-Type-Options", "nosniff")
                headers.setdefault("X-DNS-Prefetch-Control", "off")
                headers.setdefault("X-Download-Options", "noopen")
                headers.setdefault("X-Frame-Options", "SAMEORIGIN")
                headers.setdefault("X-Permitted-Cross-Domain-Policies", "none")
                headers.setdefault("X-XSS-Protection", "0")
                headers.setdefault("Referrer-Policy", "no-referrer")
                headers.setdefault("Cross-Origin-Resource-Policy", "cross-origin")
                if secure_transport:
                    headers.setdefault(
                        "Strict-Transport-Security",
                        "max-age=15552000; includeSubDomains",
                    )
            await send(message)

        await self.app(scope, receive, send_wrapper)


class BackupMaintenanceASGI:
    """业务备份恢复期间拦其他 API；纯 ASGI，避免 BaseHTTPMiddleware。"""

    def __init__(self, asgi_app: ASGIApp, fastapi_app: FastAPI) -> None:
        self.app = asgi_app
        self.fastapi_app = fastapi_app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = scope.get("path") or ""
        coordinator = getattr(self.fastapi_app.state, "business_backup", None)
        if coordinator is not None:
            state_name = ""
            if coordinator.maintenance and path.startswith("/api/v1/") and not path.startswith("/api/v1/backups"):
                state_name = "maintenance"
            elif coordinator.recovery_required and path.startswith("/api/v1/backups"):
                state_name = "recovery-required"
            if state_name:
                from ..domains.backup.business_backup import backup_busy_payload
                from ..platform.core.http.diagnostics import update_request_context

                payload = backup_busy_payload(state_name)
                update_request_context(
                    Request(scope),
                    code=payload["code"],
                    reason=payload["reason"],
                    hint=payload["hint"],
                    stage=payload["stage"],
                    persistenceState=payload["persistenceState"],
                    retryAfterSeconds=payload["retryAfterSeconds"],
                )
                response = JSONResponse(
                    status_code=503,
                    content=payload,
                    headers={"Retry-After": str(payload["retryAfterSeconds"])},
                )
                await response(scope, receive, send)
                return
        await self.app(scope, receive, send)


def register_early_middleware(app: FastAPI, settings: Settings) -> None:
    """授权门禁 / 安全头（在业务路由之前注册）。"""
    # 注册顺序：先内后外（add_middleware 每次插到最外）。
    # 请求诊断放在最外层（见 register_outer_middleware），这样 CSRF / CORS / 请求体门禁
    # 与这里的授权门禁的拒绝都能被归因。
    app.add_middleware(LicenseGuardMiddleware, settings=settings)
    app.add_middleware(SecurityHeadersMiddleware)


def register_backup_maintenance_middleware(app: FastAPI) -> None:
    """备份维护门禁（须在业务路由注册之后）。"""
    app.add_middleware(BackupMaintenanceASGI, fastapi_app=app)


# 长连接媒体绝不能走 GZip：缓冲会让 MJPEG/HLS 首帧到不了。
_GZIP_SKIP_PREFIXES = (
    "/api/camera_proxy_stream/",
    "/api/camera_proxy/",
    "/api/camera_hls/",
    "/api/media_player_proxy/",
    "/api/image_proxy/",
    "/api/hls/",
    "/api/camera_map_data_proxy/",
)


class UnhandledExceptionShield:
    """最外层统一出口：把「中间件自己抛的异常」也折成错误信封。

    FastAPI 的 ``@app.exception_handler(Exception)`` 只覆盖**路由内部**的异常 ——
    它挂在 ``ExceptionMiddleware`` 上，而这批 ``add_middleware`` 注册的中间件都在
    ``ExceptionMiddleware`` **外面**。授权门禁、安全头、CSRF、CORS、GZip、请求体门禁
    里任何一个抛异常，客户端拿到的就是 Uvicorn 的裸 500（无信封、无 CORS 头），
    前端 ``await response.json()`` 直接抛 ``SyntaxError``，用户看到的是「网络错误」。

    两条边界：响应已经开始发送时**不能**再写第二份响应（会撕裂报文），此时只记日志
    并把异常原样抛回；``ClientDisconnect`` 属于客户端已经走了，不记成服务端故障。
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        started = False

        async def send_wrapper(message: Any) -> None:
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, receive, send_wrapper)
        except ClientDisconnect:
            # 客户端主动断开：日志里留一条 debug 即可，不算服务端故障。
            logger.debug("中间件阶段客户端断开 %s %s", scope.get("method"), scope.get("path"))
            raise
        except Exception as error:
            trace_id = get_trace_id() or new_request_id()
            logger.exception(
                "中间件未处理异常 %s %s trace=%s: %s",
                scope.get("method"),
                scope.get("path"),
                trace_id,
                error,
            )
            if started:
                # 已经发过响应头：无法再补信封，交给上层（客户端会看到截断）。
                raise
            settings = getattr(getattr(scope.get("app"), "state", None), "settings", None)
            request = Request(scope)
            status = 500
            message_text = (
                _SENSITIVE_5XX_MESSAGE
                if getattr(settings, "is_production", True)
                else f"{type(error).__name__}: {error}"
            )
            payload = nest_error_payload(
                status=status,
                error_code=str(ErrorCode.UNKNOWN),
                message=message_text,
                error=_SENSITIVE_5XX_MESSAGE,
                request=request,
                trace_id=trace_id,
            )
            await send(
                {
                    "type": "http.response.start",
                    "status": status,
                    "headers": [
                        (b"content-type", b"application/json; charset=utf-8"),
                        (b"x-request-id", trace_id.encode("latin-1", "replace")),
                    ],
                }
            )
            # HEAD 不能带实体（协议要求），否则 uvicorn 日志与客户端都会错位。
            body = (
                b""
                if str(scope.get("method") or "").upper() == "HEAD"
                else json.dumps(payload, ensure_ascii=False).encode()
            )
            await send({"type": "http.response.body", "body": body})
            return


def register_outer_middleware(app: FastAPI, settings: Settings) -> None:
    """CSRF / CORS / GZip / 请求体门禁（后注册者在外层）。"""
    app.add_middleware(
        CsrfMiddleware,
        cookie_name=settings.csrf_cookie_name,
        header_name=settings.csrf_header_name,
    )
    app.add_middleware(CorsMiddleware)
    # 文本 gzip：只压已校验的静态文本前缀，补 Vary 并降弱 ETag（见 text_compression）。
    # 媒体长连接前缀走 excluded_prefixes，不缓冲首帧。
    app.add_middleware(TextGZipMiddleware, excluded_prefixes=_GZIP_SKIP_PREFIXES)
    # 对齐 Nest body-parser limit：公共端点 1MB、其余 50MB。
    # 但「其余 50MB」不能一刀切：有些端点的处理器自己就声明了更大的上限（3D 草稿 64MB、
    # 导出包 512MB），门禁不放行的话那些上限永远走不到，用户拿到的是与「文件太大」无关的
    # 413。覆盖表的数值取自平台层单一来源，与处理器用的是同一个数字。
    app.add_middleware(
        BodyLimitMiddleware,
        public_max_bytes=settings.public_body_limit_bytes,
        authenticated_max_bytes=settings.authenticated_body_limit_bytes,
        build_payload=nest_error_payload,
        path_overrides=PATH_BODY_LIMIT_OVERRIDES,
    )
    # 最外层：耗时包含 CORS / GZip / 请求体门禁，才是客户端真正等到的延迟。
    app.add_middleware(HttpTimingMiddleware)
    # 诊断再外一层：既能给上面所有中间件补齐 ``X-Request-ID``，又能看见它们自己的拒绝响应。
    app.add_middleware(RequestDiagnosticsMiddleware)
    # 兜底出口必须在最外层：``@app.exception_handler(Exception)`` 只覆盖路由内部，
    # 中间件自己抛的异常否则会漏成裸 500（见 ``UnhandledExceptionShield``）。
    app.add_middleware(UnhandledExceptionShield)
