"""内嵌页反向代理服务（对齐 ``modules/system/embed-proxy.service.ts``）。

HTTPS 父页无法内嵌 HTTP 站点（混合内容），由本服务充当同源反向代理：把
``/api/v1/embed-proxy/<id>`` 与 ``/api/v1/embed-proxy/<id>/*path`` 转发到真实上游，
并改写响应体中的 URL 维持同源链路。

关键策略：
- 上游目标来自 ``UiConfigService`` 的 ``layout.customEmbeds`` / ``mediaConfig.mpUrl``；
- 响应头按 ``EMBED_PROXY_STRIP_RESPONSE_HEADERS`` 清理，Set-Cookie / Location / Referer 重写；
- 同机内嵌时 ``/assets/*`` 走本地 dist，避免经 LAN/HTTPS 回环；
- 失败返回 502 友好 HTML，不向上游暴露内部堆栈。
"""

from __future__ import annotations

import asyncio
import logging
import os
import re
from collections.abc import AsyncIterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx
from fastapi import Request
from fastapi.responses import FileResponse, HTMLResponse, Response, StreamingResponse

from .embed_proxy_util import (
    EMBED_PROXY_SKIP_REQUEST_HEADERS,
    EMBED_PROXY_STRIP_RESPONSE_HEADERS,
    STATIC_MIME,
    build_embed_forward_body,
    build_embed_proxy_prefix,
    build_embed_upstream_url,
    get_embed_upstream_origin,
    host_is_ip_literal,
    is_embed_rewriteable_content_type,
    is_embed_same_origin_as_request,
    is_frontend_dist_asset_path,
    is_html_content_type,
    resolves_to_local_machine,
    rewrite_embed_asset_content,
    rewrite_embed_html,
    rewrite_embed_location,
    rewrite_embed_referer,
    rewrite_embed_set_cookie,
    strip_homeos_cookies,
    url_origin,
    validate_embed_target_url,
)
from .ops.upstream import EMBED_TIMEOUT
from ...platform.http.errors import api_error, bad_request, not_found
from ...platform.http.frontend_resources import frontend_resource_url
from ...platform.http.tls_targets import is_insecure_tls_target
from ...platform.security.cookies import is_request_secure

logger = logging.getLogger("homeos.system.embed_proxy")

#: 可改写响应（HTML / CSS / JS）的最大缓冲字节数；超过后改为流式透传，防止异常上游撑爆内存。
EMBED_PROXY_MAX_REWRITE_BYTES = 5 * 1024 * 1024


def _rewrite_limit_bytes() -> int:
    raw = os.environ.get("EMBED_PROXY_MAX_REWRITE_BYTES")
    if raw:
        try:
            value = int(raw)
            if value > 0:
                return value
        except ValueError:
            logger.warning("EMBED_PROXY_MAX_REWRITE_BYTES 非法，回退默认值: %s", raw)
    return EMBED_PROXY_MAX_REWRITE_BYTES


def _content_length(value: str | None) -> int | None:
    if not value:
        return None
    try:
        parsed = int(value)
    except (TypeError, ValueError):
        return None
    return parsed if parsed >= 0 else None


@dataclass
class EmbedTarget:
    """内嵌目标（origin + base 路径 + 原始 URL）。"""

    origin: str
    pathname: str
    url: str


@dataclass
class LayoutEmbed:
    id: str
    url: str


@dataclass
class _RelayTarget:
    """上游响应的改写参数：内嵌 id / base 路径 / 反代前缀 / 子路径。"""

    embed_id: str
    embed_base: str
    base_path: str | None
    sub_path: str
    proxy_prefix: str


def _message(key: str, *args: Any) -> str:
    return api_error(key, *args)


def _target_from(url: str) -> EmbedTarget:
    parts = validate_embed_target_url(url)
    return EmbedTarget(origin=url_origin(url), pathname=parts.path or "/", url=url)


class EmbedProxyService:
    """内嵌页反向代理服务。"""

    def __init__(
        self,
        ui_config: Any,
        settings: Any = None,
        *,
        frontend_dist_path: Path | None = None,
    ) -> None:
        self._ui_config = ui_config
        self._settings = settings
        if frontend_dist_path is not None:
            self._frontend_dist_path = Path(frontend_dist_path)
        elif settings is not None:
            self._frontend_dist_path = Path(settings.frontend_dir)
        else:
            self._frontend_dist_path = Path("dist")

    # 目标解析
    def _offline_stylesheet_url(self) -> str:
        """离线提示页的样式表 URL（补构建期 revision，升级后不再复用旧 CSS）。"""
        return frontend_resource_url(self._frontend_dist_path, "/static/embed-offline.css")

    def load_layout(self) -> dict[str, Any]:
        """读取当前工程布局（解析失败返回空布局）。"""
        try:
            project_id = self._ui_config.resolve_active_project_id()
            config = self._ui_config.get_config(project_id)
        except Exception as exc:
            logger.debug("读取布局失败: %s", exc)
            return {}
        if not config or not config.get("layout"):
            return {}
        layout, parse_error = self._ui_config.parse_layout_field(config.get("layout"))
        return {} if parse_error else layout

    async def _guard_loopback_target(self, embed_base: str) -> None:
        """解析后复检：内嵌目标的主机名不得指向本机。

        配置校验（``validate_embed_target_url``）只能看到**字面量** —— ``127.0.0.1``
        与 ``localhost`` 被挡，但 ``nas.local`` 放行。而 ``.local`` 的答案是 mDNS 给的，
        网内任意设备都能伪造：一条记录就能让反代去请求 ``127.0.0.1:8801``（本应用自己）
        或只监听回环的管理接口，等于绕开整条 SSRF 防护。

        放在请求路径而不是只在保存时校验，是因为「配置时合法、之后被改写」才是
        DNS 重绑定的实际形态。解析走线程池并带 60 秒缓存，正常页面加载只多一次解析。

        解析**失败 / 超时 / 无结论**时放行（业务契约，见 ``safety_selftest`` 的
        ``test_unresolvable_host_is_not_blocked``）：``.local`` 靠 mDNS、离线网段与
        瞬时 DNS 故障都会让复检拿不到结论，fail-closed 会把「内嵌网页」整个功能锁死。
        代价可接受 —— 拿不到答案时真正的连接请求同样解析不到地址；而放行前已挡掉
        字面量本机地址，配置写权限也在 owner 手里。这里补一条 WARN 留痕，
        原来静默 return 让「反复解析失败」完全不可观测。
        """
        try:
            parts = urlsplit(embed_base)
        except ValueError:
            return
        host = (parts.hostname or "").strip().lower()
        if not host or host_is_ip_literal(host):
            return
        default_port = 443 if (parts.scheme or "").lower() == "https" else 80
        port = parts.port or default_port
        try:
            verdict = await asyncio.wait_for(
                asyncio.to_thread(resolves_to_local_machine, host, port),
                timeout=2.0,
            )
        except (TimeoutError, OSError) as exc:
            logger.warning("内嵌反代目标 DNS 复检未完成，按放行处理：%s (%s)", host, exc)
            return
        if verdict is True:
            logger.warning("内嵌反代目标解析到本机，已拒绝：%s", host)
            bad_request(api_error("EMBED_URL_LOCALHOST"))
        if verdict is None:
            logger.warning("内嵌反代目标无法判定是否本机，按放行处理：%s", host)

    @staticmethod
    def _resolve_embed_target(embed_id: str, layout: dict[str, Any]) -> EmbedTarget:
        """从已加载的布局解析内嵌目标 URL（纯函数，不触发同步读库）。"""
        # 先绑定再判类型：重复 `layout.get(...)` 时收窄不会传递到第二次读取，推导结果里始终带None（下面的列表推导因此被判成「可能遍历 None」）。
        embeds_source = layout.get("customEmbeds")
        raw_embeds = embeds_source if isinstance(embeds_source, list) else []
        custom_embeds = [
            LayoutEmbed(id=str(item.get("id") or ""), url=str(item.get("url") or ""))
            for item in raw_embeds
            if isinstance(item, dict)
        ]

        if embed_id == "movie-pilot":
            from_list = next((item.url for item in custom_embeds if item.id == "movie-pilot"), "")
            # 与媒体库同一条读取链：只填了「媒体与入库」的 mpUrl 也要能打开内嵌页
            media = layout.get("mediaConfig")
            from_media = media.get("mpUrl") if isinstance(media, dict) else None
            url = from_list or str(from_media or "")
            if not url.strip():
                not_found(_message("EMBED_MOVIEPILOT_URL_MISSING"))
            return _target_from(url)

        embed = next((item for item in custom_embeds if item.id == embed_id), None)
        if embed is None or not embed.url.strip():
            not_found(_message("EMBED_NOT_FOUND", embed_id))
        return _target_from(embed.url)

    def resolve_embed_configured_url(self, embed_id: str, layout: dict[str, Any] | None = None) -> EmbedTarget:
        """解析内嵌目标配置 URL（含路径），供反代取 origin 与 base 路径使用。"""
        resolved_layout = self.load_layout() if layout is None else layout
        return self._resolve_embed_target(embed_id, resolved_layout)

    def resolve_embed_base_url(self, embed_id: str) -> str:
        return self.resolve_embed_configured_url(embed_id).origin

    # 本地 dist 资源
    def resolve_local_asset_path(self, sub_path: str) -> Path | None:
        """解析本地 dist 下的静态资源路径（防绝对路径覆盖与 ``..`` 穿越）。"""
        if not is_frontend_dist_asset_path(sub_path):
            return None
        clean_path = sub_path.split("?", maxsplit=1)[0].split("#", maxsplit=1)[0]
        relative = clean_path.lstrip("/")
        if not relative or ".." in relative:
            return None
        root = self._frontend_dist_path.resolve()
        local_path = (root / relative).resolve()
        if local_path == root or root not in local_path.parents:
            return None
        if not local_path.is_file():
            return None
        return local_path

    def _try_serve_local_frontend_asset_sync(
        self,
        embed_id: str,
        embed_base: str,
        base_path: str | None,
        sub_path: str,
        host_header: str | None,
        req_secure: bool,
    ) -> Response | None:
        if not is_embed_same_origin_as_request(embed_base, host_header, req_secure):
            return None
        local_path = self.resolve_local_asset_path(sub_path)
        if local_path is None:
            return None

        mime = STATIC_MIME.get(local_path.suffix.lower(), "application/octet-stream")
        headers: dict[str, str] = {}
        # 产物是内容哈希文件名，但仍回源校验（与 studio_shell 的口径一致）：让「外壳引用了已删除 chunk」得到明确 404，而不是从 HTTP 缓存取到陈旧副本。
        if "/static/assets/" in str(local_path):
            headers["Cache-Control"] = "private, no-cache"
        if is_embed_rewriteable_content_type(mime):
            text = local_path.read_text(encoding="utf-8", errors="replace")
            return Response(
                content=rewrite_embed_asset_content(text, embed_base, embed_id, base_path),
                media_type=mime,
                headers=headers,
            )
        return FileResponse(local_path, media_type=mime, headers=headers)

    async def _try_serve_local_frontend_asset(
        self,
        embed_id: str,
        embed_base: str,
        base_path: str | None,
        sub_path: str,
        request: Request,
    ) -> Response | None:
        """同机内嵌时从本地 dist 直接伺服 ``/static/assets/*``（避免经 LAN/HTTPS 回环）。"""
        req_secure = is_request_secure(request)
        return await asyncio.to_thread(
            self._try_serve_local_frontend_asset_sync,
            embed_id,
            embed_base,
            base_path,
            sub_path,
            request.headers.get("host"),
            req_secure,
        )

    def _respond_asset_not_found(self, sub_path: str) -> Response:
        """上游对静态资源返回 HTML（SPA 回退）时，返回正确 MIME 的 404。"""
        clean_path = sub_path.split("?", maxsplit=1)[0].split("#", maxsplit=1)[0]
        mime = STATIC_MIME.get(Path(clean_path).suffix.lower(), "text/plain")
        return Response(content=b"", status_code=404, media_type=mime)

    def _respond_upstream_unreachable(self, upstream_url: str, err: Exception) -> Response:
        """上游不可达时返回可读 HTML（iframe 内嵌），避免冒成 500 UNKNOWN。"""
        raw = str(err)
        timed_out = bool(re.search(r"abort|timeout|timed?\s*out", raw, re.IGNORECASE))
        message = _message("EMBED_UPSTREAM_TIMEOUT" if timed_out else "EMBED_UPSTREAM_UNREACHABLE", upstream_url)
        safe_msg = message.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")
        logger.warning("内嵌代理上游不可达 %s: %s", upstream_url, raw)
        html = (
            '<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>内嵌页不可达</title>'
            # 样式必须外链：本路径受外壳页 CSP 的 `style-src 'self'` 约束，行内 <style>会被浏览器拦下（见 frontend/public/static/embed-offline.css 的说明）。
            f'<link rel="stylesheet" href="{self._offline_stylesheet_url()}">'
            f"</head><body><main><h1>内嵌页无法连接</h1><p>{safe_msg}</p></main></body></html>"
        )
        return HTMLResponse(content=html, status_code=502)

    def _private_cookie_names(self) -> tuple[str, ...]:
        """部署时可能被改名的会话 / CSRF cookie 名（见 ``config.py`` 的 ``COOKIE_NAME``）。"""
        settings = getattr(self, "_settings", None)
        if settings is None:
            return ()
        return (
            str(getattr(settings, "cookie_name", "") or ""),
            str(getattr(settings, "csrf_cookie_name", "") or ""),
        )

    def filter_request_headers(self, headers: dict[str, Any], embed_base: str, proxy_prefix: str) -> dict[str, str]:
        """过滤转发给上游的请求头（Origin/Referer 还原、Cookie 剥离子集）。"""
        out: dict[str, str] = {}
        for key, value in headers.items():
            lower = key.lower()
            if lower in EMBED_PROXY_SKIP_REQUEST_HEADERS:
                continue
            if lower == "cookie":
                raw = (
                    value if isinstance(value, str) else "; ".join(value) if isinstance(value, (list, tuple)) else None
                )
                stripped = strip_homeos_cookies(raw, extra_private=self._private_cookie_names())
                if stripped:
                    out[key] = stripped
                continue
            # Origin/Referer 还原为内嵌站真实地址，否则上游同源/CSRF 校验会拒绝登录提交
            if lower == "origin":
                out[key] = get_embed_upstream_origin(embed_base)
                continue
            if lower == "referer":
                raw = value if isinstance(value, str) else (value[0] if value else None)
                out[key] = rewrite_embed_referer(raw, embed_base, proxy_prefix)
                continue
            if isinstance(value, str):
                out[key] = value
            elif isinstance(value, (list, tuple)) and value:
                out[key] = str(value[0])
        return out

    # 代理主流程
    async def proxy(self, embed_id: str, request: Request) -> Response:
        layout = await asyncio.to_thread(self.load_layout)
        target = self._resolve_embed_target(embed_id, layout)
        embed_base = target.origin
        await self._guard_loopback_target(embed_base)
        # 配置 URL 的 base 路径（如 /p）；基路径型 SPA 的 basename 据此重定位到反代前缀下
        base_path = target.pathname if target.pathname and target.pathname != "/" else None
        proxy_prefix = build_embed_proxy_prefix(embed_id)

        path_only = request.url.path
        mount = f"/api/v1/embed-proxy/{embed_id}"
        sub_path = path_only[len(mount) :] if len(path_only) > len(mount) else "/"
        if not sub_path:
            sub_path = "/"
        query = f"?{request.url.query}" if request.url.query else ""
        upstream_url = build_embed_upstream_url(embed_base, sub_path, query)

        local_response = await self._try_serve_local_frontend_asset(
            embed_id, embed_base, base_path, sub_path, request
        )
        if local_response is not None:
            return local_response

        logger.debug("内嵌代理 %s %s", request.method, upstream_url)

        raw_body = await request.body()
        forward_body = build_embed_forward_body(
            request.method,
            request.headers.get("content-type"),
            _maybe_json(raw_body),
            raw_body if request.method.upper() not in ("GET", "HEAD") else None,
        )

        # 内嵌反代目标已限定为局域网地址（validate_embed_target_url），其 HTTPS 站点常用自签证书。
        verify = not is_insecure_tls_target(upstream_url)
        headers = self.filter_request_headers(dict(request.headers), embed_base, proxy_prefix)

        try:
            upstream = await _open_upstream(
                upstream_url,
                method=request.method,
                headers=headers,
                content=forward_body,
                verify=verify,
            )
        except Exception as err:
            # 失败路径没有 response 可关；client 属共享池更不能关（其他请求还在复用）。
            return self._respond_upstream_unreachable(upstream_url, err)

        relay = _RelayTarget(
            embed_id=embed_id,
            embed_base=embed_base,
            base_path=base_path,
            sub_path=sub_path,
            proxy_prefix=proxy_prefix,
        )
        return await self._relay_upstream_response(upstream, request, relay)

    async def _relay_upstream_response(
        self,
        upstream: httpx.Response,
        request: Request,
        relay: _RelayTarget,
    ) -> Response:
        """按上游响应内容类型改写或透传；``upstream`` 由 ``_open_upstream`` 保证非空。"""
        embed_id = relay.embed_id
        embed_base = relay.embed_base
        base_path = relay.base_path
        sub_path = relay.sub_path
        proxy_prefix = relay.proxy_prefix

        req_secure = is_request_secure(request)
        status = upstream.status_code
        set_cookies = [_decode(value) for value in upstream.headers.get_list("set-cookie")]

        def forward_set_cookies(response: Response) -> None:
            for cookie in set_cookies:
                response.headers.append("set-cookie", rewrite_embed_set_cookie(cookie, proxy_prefix, req_secure))

        location = upstream.headers.get("location")
        if location and 300 <= status < 400:
            response = Response(status_code=status)
            forward_set_cookies(response)
            response.headers["Location"] = rewrite_embed_location(location, embed_base, proxy_prefix)
            await _close_upstream(upstream)
            return response

        response_headers = _filter_response_headers(upstream)
        content_type = upstream.headers.get("content-type")
        rewrite_limit = _rewrite_limit_bytes()

        def apply_headers(response: Response) -> None:
            for key, value in response_headers.items():
                response.headers[key] = value
            forward_set_cookies(response)

        def stream_response(
            prefix: list[bytes] | None = None,
            iterator: AsyncIterator[bytes] | None = None,
        ) -> StreamingResponse:
            """把上游响应按块透传，内存占用不随响应体增长。"""

            async def body_iterator() -> AsyncIterator[bytes]:
                try:
                    for chunk in prefix or []:
                        yield chunk
                    stream = iterator if iterator is not None else upstream.aiter_bytes()
                    async for chunk in stream:
                        yield chunk
                finally:
                    await _close_upstream(upstream)

            streamed = StreamingResponse(body_iterator(), status_code=status, media_type=content_type)
            apply_headers(streamed)
            return streamed

        if is_html_content_type(content_type):
            if is_frontend_dist_asset_path(sub_path):
                await _close_upstream(upstream)
                local_response = await self._try_serve_local_frontend_asset(
                    embed_id, embed_base, base_path, sub_path, request
                )
                if local_response is not None:
                    return local_response
                return self._respond_asset_not_found(sub_path)
            declared = _content_length(upstream.headers.get("content-length"))
            if declared is not None and declared > rewrite_limit:
                logger.warning(
                    "内嵌代理 HTML 响应超过改写上限 %s 字节（Content-Length=%s），改为流式透传: %s",
                    rewrite_limit,
                    declared,
                    sub_path,
                )
                return stream_response()
            html_bytes, buffered, iterator = await self._read_upstream_limited(upstream, rewrite_limit)
            if html_bytes is None:
                logger.warning("内嵌代理 HTML 响应超过改写上限 %s 字节，改为流式透传: %s", rewrite_limit, sub_path)
                return stream_response(buffered, iterator)
            await _close_upstream(upstream)
            html = html_bytes.decode("utf-8", errors="replace")
            rewritten = rewrite_embed_html(html, embed_base, proxy_prefix, embed_id, sub_path, base_path)
            response = Response(content=rewritten, status_code=status)
            apply_headers(response)
            # 设置内嵌上下文 Cookie（Path=/），使子资源请求在 Referer 缺失时仍可被识别
            embed_secure_part = "; Secure" if req_secure else ""
            embed_cookie = f"embed_ctx__{_encode(embed_id)}=1; Path=/; SameSite=Lax{embed_secure_part}"
            response.headers.append("set-cookie", embed_cookie)
            return response

        if status == 404 and is_frontend_dist_asset_path(sub_path):
            await _close_upstream(upstream)
            local_response = await self._try_serve_local_frontend_asset(
                embed_id, embed_base, base_path, sub_path, request
            )
            if local_response is not None:
                return local_response
            return self._respond_asset_not_found(sub_path)

        if is_embed_rewriteable_content_type(content_type):
            declared = _content_length(upstream.headers.get("content-length"))
            if declared is not None and declared > rewrite_limit:
                logger.warning(
                    "内嵌代理脚本/样式响应超过改写上限 %s 字节（Content-Length=%s），改为流式透传: %s",
                    rewrite_limit,
                    declared,
                    sub_path,
                )
                return stream_response()
            text_bytes, buffered, iterator = await self._read_upstream_limited(upstream, rewrite_limit)
            if text_bytes is None:
                logger.warning(
                    "内嵌代理脚本/样式响应超过改写上限 %s 字节，改为流式透传: %s", rewrite_limit, sub_path
                )
                return stream_response(buffered, iterator)
            await _close_upstream(upstream)
            text = text_bytes.decode("utf-8", errors="replace")
            response = Response(
                content=rewrite_embed_asset_content(text, embed_base, embed_id, base_path),
                status_code=status,
                media_type=content_type,
            )
            apply_headers(response)
            return response

        # 二进制 / 其他：流式透传（大文件、媒体下载不落内存）
        return stream_response()

    @staticmethod
    async def _read_upstream_limited(
        upstream: httpx.Response, limit: int
    ) -> tuple[bytes | None, list[bytes], AsyncIterator[bytes] | None]:
        """最多缓冲 ``limit`` 字节；超限时返回已读块与剩余迭代器，供调用方继续流式透传。"""
        iterator = upstream.aiter_bytes()
        buffered: list[bytes] = []
        total = 0
        async for chunk in iterator:
            buffered.append(chunk)
            total += len(chunk)
            if total > limit:
                return None, buffered, iterator
        return b"".join(buffered), [], None


def _maybe_json(raw_body: bytes) -> Any:
    """把原始请求体解析为 JSON（用于按 content-type 重建 body）。"""
    if not raw_body:
        return None
    import json

    try:
        return json.loads(raw_body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):  # fmt: skip
        return None


def _decode(value: Any) -> str:
    if isinstance(value, (bytes, bytearray)):
        return value.decode("latin-1")
    return str(value)


def _encode(value: str) -> str:
    from urllib.parse import quote

    return quote(str(value), safe="")


def _filter_response_headers(upstream: httpx.Response) -> dict[str, str]:
    """按剥离清单过滤上游响应头（Set-Cookie / Location 单独处理）。"""
    out: dict[str, str] = {}
    for key, value in upstream.headers.items():
        lower = key.lower()
        if lower in EMBED_PROXY_STRIP_RESPONSE_HEADERS:
            continue
        if lower in ("set-cookie", "location"):
            continue
        out[key] = value
    return out


#: 回源共享池并发上限：与 media_stream 代理池同档（短请求 + 少量流式透传）。
_UPSTREAM_CLIENT_LIMITS = httpx.Limits(
    max_connections=16,
    max_keepalive_connections=8,
    keepalive_expiry=30.0,
)
#: 按 ``verify``（布尔）键控的惰性池：verify 是唯一的 client 级差异，只有两种取值。
_upstream_clients: dict[bool, httpx.AsyncClient] = {}


def _upstream_http_client(verify: bool) -> httpx.AsyncClient:
    """取（或惰性创建）按 ``verify`` 键控的共享回源 client。

    为什么要池化：一次内嵌 SPA 加载会经 catch-all 路由触发几十到几百次回源请求，
    每请求新建 client 都要重复付出 TCP+TLS 握手成本。

    为什么按 ``verify`` 键控：回源的 client 级 ``verify`` 随目标变化
    （``is_insecure_tls_target`` 判定局域网自签证书），不能直接接 ``verify=True``
    的默认共享池，只能按键分成两池。

    单事件循环模型：创建点在协程里，没有跨线程竞争。
    client 级不设 timeout / follow_redirects：连接会被后续请求复用，
    两者必须逐请求传入，否则某一请求的策略会泄漏给共用连接的其他请求。
    """
    client = _upstream_clients.get(verify)
    if client is None or client.is_closed:
        client = httpx.AsyncClient(verify=verify, limits=_UPSTREAM_CLIENT_LIMITS)
        _upstream_clients[verify] = client
    return client


async def close_shared_upstream_clients() -> None:
    """停机时关闭共享回源 client（挂接 bootstrap 停机链；连接池不关会留下未关闭传输层警告）。"""
    clients = list(_upstream_clients.values())
    _upstream_clients.clear()
    for client in clients:
        try:
            await client.aclose()
        except Exception:
            # 停机阶段没有补救动作：继续关下一个。
            pass


async def _open_upstream(
    url: str,
    *,
    method: str,
    headers: dict[str, str],
    content: Any,
    verify: bool,
) -> httpx.Response:
    """建立流式上游连接（超时仅作用于连接 + 响应头阶段）。

    client 来自按 ``verify`` 键控的共享小池；超时与重定向策略逐请求传入 ——
    异常类型与改造前一致（httpx 在 ``send`` 阶段原样抛出）。
    """
    client = _upstream_http_client(verify)
    request = client.build_request(
        method.upper(),
        url,
        headers=headers,
        content=content,
        timeout=httpx.Timeout(EMBED_TIMEOUT, read=None),
    )
    return await client.send(request, stream=True, follow_redirects=False)


async def _close_upstream(response: httpx.Response | None) -> None:
    """只关闭上游响应（短路与本地伺服时避免连接泄漏）。

    client 属共享池、由停机链统一关闭，这里**不能**关 —— 关掉会把其他
    在途/后续请求的连接池一并摧毁。
    """
    if response is not None:
        try:
            await response.aclose()
        except Exception:  # 短路/本地伺服路径的收尾：关闭响应失败不得掩盖原始异常
            logger.debug("_close_upstream 忽略异常", exc_info=True)


__all__ = ["EmbedProxyService", "EmbedTarget"]
