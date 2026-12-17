"""SPA 外壳与静态资源门禁。

后端把「3D 查看器 / 编辑器」的全部代码与素材放在 ``/static/**`` 下，并用
一份**匿名白名单**（构建产物 ``dist/frontend/public-static.json``）划出「未登录也必须能
加载」的那一小撮资源（登录页场景样式、图标、manifest、SPA 外壳样式、错误上报脚本）。
其余 ``/static/**`` 只有已登录会话可读 —— 换句话说，授权与户型图绘制能力不会被匿名拉走。

homeos 侧沿用同一口径，本模块只负责：

- 读取匿名白名单并判定「是否受保护资源」；
- 缓存头 / ETag / CSP / 框架策略；
- 把「授权未放行」表达为 SPA 外壳上的 ``data-license-blocked="1"`` 与
  ``data-license-status="<状态码>"``：前者说明被拦，后者说明**为什么**被拦 —— 授权仍在、
  只是租约待重续时由前端就地渲染恢复页；本机未激活 / 凭据失效时交给路由守卫送去
  注册、登录或激活页（见 ``spa_static.py`` 与 ``App.vue``）。

路径集合：总览 ``/`` 是只读展示，创作能力在 ``/3d-studio`` 与
``/studio/editor``；中控设备配对（``/pair``、``/display`` 配对码）随配对码机制移除，
但 ``/display/{project_id}`` 与 ``/homeos/{name}`` 仍作为展示页地址保留。
"""

from __future__ import annotations

import json
import logging
import re
from collections.abc import Awaitable, Callable, Iterable, Mapping
from pathlib import Path
from typing import Any

from fastapi import FastAPI, Request, Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from homeos_shared.http_cache import etag_matches

from ..platform.core.http.frontend_resources import (
    read_resource_asset_versions,
    read_resource_revision,
)

logger = logging.getLogger(__name__)

#: 应用对外暴露的页面路径（裸地址，无需登录即可拿到 SPA 外壳）。
SPA_PAGE_PATHS = frozenset(
    {
        "/",
        "/login",
        "/register",
        # 找回本机密码：与登录页同属匿名入户页，缺了它会拿不到 CSP / no-store 头。
        "/reset-password",
        "/activate",
        "/license-recovery",
        "/guest",
        "/3d-studio",
        "/studio/editor",
    }
)

#: 前缀形式的页面路径（展示页）。
SPA_PAGE_PREFIXES = ("/display/", "/homeos/")

#: 计入「应用界面」的路径前缀：这些响应需要 CSP / 框架策略 / no-store 缓存头。
APP_SURFACE_PREFIXES = (
    "/api/v1/",
    "/static/",
    "/assets/builtin/",
    "/display/",
    "/homeos/",
    "/projects/",
)

#: 稳定 URL 的静态资源（模型 / 贴图 / 源码模块 / 字体）统一按「私有 no-cache」下发：
#: 不再使用 ``?v=`` 版本戳，改由响应上的 ETag / Last-Modified 回源校验（命中即 304）。

#: 交互模块（运行时按需下发）的路径前缀。
INTERACTION_MODULE_PREFIX = "/api/v1/modules/interaction3d/"

NO_STORE_HEADERS = {
    "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
    "Pragma": "no-cache",
    "Expires": "0",
}


def _manifest_entries(payload: Any) -> Iterable[str]:
    entries = payload.get("files", []) if isinstance(payload, dict) else []
    if not isinstance(entries, list):
        return ()
    paths: list[str] = []
    for entry in entries:
        candidate = entry.get("path") if isinstance(entry, dict) else entry
        if isinstance(candidate, str) and candidate:
            paths.append(candidate)
    return paths


def load_public_static_files(settings: Any) -> frozenset[str]:
    """读取匿名静态资源白名单；产物缺失时返回空集合（等价于「全部受保护」）。

    清单不存在只说明前端还没构建，此时宁可把 ``/static/**`` 全部当作受保护资源，
    也不要在未登录请求下放行整个 3D 代码目录。
    """
    path: Path = settings.public_static_manifest_path
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return frozenset()
    return frozenset(_manifest_entries(payload))


def _manifest_fingerprint(path: Path) -> tuple[int, int] | None:
    """清单文件的 (mtime, size) 指纹；读不到（尚未构建）时返回 None。"""
    try:
        stat = path.stat()
    except OSError:
        return None
    return (stat.st_mtime_ns, stat.st_size)


def make_public_static_loader(settings: Any) -> Callable[[], frozenset[str]]:
    """构造「按指纹失效」的匿名白名单加载器。

    白名单是**构建产物**：前端每次重建都会覆写它（外壳新增的 ``/static`` 脚本会随之
    进入白名单）。若只在进程启动时读一次并闭包捕获，重建后新资源会被永久挡成 401 ——
    表现为外壳脚本加载失败、页面静默空白，且必须重启后端才能恢复。

    这里按 (mtime, size) 指纹失效：清单没变时零额外开销，变了就重读，
    既不必每请求读盘，也不会卡在旧清单上。
    """
    path: Path = settings.public_static_manifest_path
    state: dict[str, Any] = {"fingerprint": None, "files": frozenset()}

    def load() -> frozenset[str]:
        fingerprint = _manifest_fingerprint(path)
        if fingerprint != state["fingerprint"]:
            state["fingerprint"] = fingerprint
            state["files"] = load_public_static_files(settings)
        return state["files"]

    return load


def is_premium_asset(path: str, public_static_files: frozenset[str]) -> bool:
    """是否为「必须登录」的资源：内置素材目录 + 白名单之外的 ``/static/**``。"""
    if path.startswith("/assets/builtin/"):
        return True
    if path == "/static/" or path.startswith("/static/"):
        return path not in public_static_files
    return False


def is_page_path(path: str) -> bool:
    if path in SPA_PAGE_PATHS:
        return True
    return path.startswith(SPA_PAGE_PREFIXES)


def is_app_surface(path: str) -> bool:
    if path in SPA_PAGE_PATHS:
        return True
    return path.startswith(APP_SURFACE_PREFIXES)


def is_interaction_module(path: str) -> bool:
    """交互运行时按需下发的 JS/CSS（``stage.html`` 除外，它由页面外壳单独处理）。"""
    return (
        path.startswith(INTERACTION_MODULE_PREFIX)
        and path != f"{INTERACTION_MODULE_PREFIX}stage.html"
        and Path(path).suffix.lower() in {".js", ".css"}
    )


#: 由路由自己下发 ``private, no-cache`` + ETag 的 JSON 端点。
#: 必须精确匹配：其它 /api/v1/ 响应仍统一 no-store，避免误放宽缓存语义。
_REVALIDATABLE_PRIVATE_API = re.compile(
    r"^/api/v1/(?:projects/[^/]+/draft|assets/(?:version|builtin|user))$"
)


def _is_revalidatable_private_asset(path: str) -> bool:
    """自带缓存头的私有素材：不要被下面的 ``no-store`` 覆盖。

    这些路由自己会给出 ``private, no-cache`` / ``private, max-age=...``
    （例如渲染缓存瓦片的 URL 是内容寻址的，允许浏览器留一天）。
    """
    if _REVALIDATABLE_PRIVATE_API.match(path):
        return True
    return path.startswith(
        (
            "/api/v1/assets/effect-variant",
            "/api/v1/assets/user/",
            "/api/v1/assets/studio3d-export/",
            # 3D 场景快照 / 渲染缓存瓦片：路由自行设置 ``no-store`` 或内容寻址长缓存。
            "/api/v1/modules/interaction3d/scenes/",
        )
    )


#: 内容寻址产物的长缓存头。``private`` 是因为这些资源受登录门禁保护，
#: 不允许共享代理缓存；``immutable`` 告诉浏览器连校验都不必发。
IMMUTABLE_PRIVATE_CACHE = "private, max-age=31536000, immutable"

#: Vite 产物文件名尾部的内容哈希（默认 8 位 base64url），如 ``index-B0RLp9B5.js``。
#: 必须精确 8 位：``homeos-mark-white-orange.svg`` 这类手工命名也会带长尾巴。
_HASHED_BUILD_ASSET = re.compile(
    r"-[A-Za-z0-9_-]{8}\.(?:js|mjs|css|woff2?|ttf|otf|png|jpe?g|webp|avif|svg|gif)$"
)

#: 交互运行时共享 chunk 目录：``vite.runtime.config.ts`` 的 ``chunkFileNames`` 恒为
#: ``chunks/<源路径>-<hash>.js``，因此整个目录都是内容寻址的。
_RUNTIME_CHUNK_PREFIX = INTERACTION_MODULE_PREFIX + "chunks/"

#: ``/static/vendor/<库>/<数字版本>/...``：内容由版本号固定，可安全长缓存。
_VERSIONED_VENDOR_PATH = re.compile(r"^/static/vendor/[^/]+/\d+(?:\.\d+)*(?:/|$)")


#: 模型 GLB 目录：URL 上的 ``?v=`` 是**批次缓存键**（``MODEL_ASSET_CACHE_KEYS``），
#: 约定是「字节变了就换键」。带键的 URL 因此等价于内容寻址。
_VERSIONED_MODEL_PATH = re.compile(r"^/static/(?:3d-studio|homeos)/models/")


def _is_model_batch_pinned(request: Request) -> bool:
    """``/static/3d-studio/models/**?v=<批次键>``：前端改写模型后必定换键。

    键是人工维护的（见 ``MODEL_ASSET_CACHE_KEYS`` 的注释），不是文件内容哈希，
    所以这里只认「带非空 v」这一条；没带键的模型仍逐条回源校验。
    """
    return bool(
        request.query_params.get("v") and _VERSIONED_MODEL_PATH.match(request.url.path)
    )


#: 旧版清单只覆盖这些扩展名的内容哈希；当前清单已逐文件按内容哈希（见
#: ``ops/vite/resource-version.ts``），这里仅保留作为无 ``files`` 映射时的兼容兜底。
_REVISION_HASHED_STATIC = re.compile(r"^/static/.+\.(?:js|css|json|html)$")


def _is_revision_pinned(
    request: Request,
    revision: str | None,
    asset_versions: Mapping[str, str] | None = None,
) -> bool:
    """``/static/<资源>?v=<当前版本>``：版本覆盖该文件内容，URL 即内容寻址。

    优先比对 ``files[path]``（目标文件自己的内容哈希，任何扩展名都成立）；老清单没有
    ``files`` 时退回全局 revision + 文本扩展名口径。``v`` 缺失、与当前版本不符（旧壳、
    手写 URL）或文件内容已被改写时仍回源校验。
    """
    version = request.query_params.get("v")
    if not version:
        return False
    path = request.url.path
    file_version = (asset_versions or {}).get(path)
    if file_version:
        return version == file_version
    return bool(
        revision
        and version == revision
        and _REVISION_HASHED_STATIC.match(path)
    )


def _is_immutable_asset(path: str) -> bool:
    """是否内容寻址（URL 变了内容才会变），可以发一年期 immutable 缓存。

    只覆盖真正带哈希 / 版本号的产物：``/static/assets/*-<hash8>.*``、
    交互运行时 ``chunks/**``、版本化 vendor 目录。稳定 URL（``core/stage.js``、
    图标等）仍然回源校验 —— 它们下一秒就可能被重建覆盖，长缓存会拿到过期内容。
    模型 GLB 单独走 ``_is_model_batch_pinned``（看 URL 上有没有 ``?v=<批次键>``）。
    """
    if path.startswith(_RUNTIME_CHUNK_PREFIX):
        return True
    if _VERSIONED_VENDOR_PATH.match(path):
        return True
    return bool(path.startswith("/static/assets/") and _HASHED_BUILD_ASSET.search(path))


def _etag_matches(request: Request, response: Response) -> bool:
    """GET/HEAD 校验器是否命中此可缓存响应（实现见 ``homeos_shared.http_cache``）。

    交互模块资源经普通 API 路由返回 ``FileResponse``（不是 ``StaticFiles``），
    协商由本函数补上；放在授权中间件之后，过期的私有缓存条目就不会把未授权请求变成 304。
    """
    return etag_matches(request, response)

#: 内嵌网页反代的 HTML 响应 CSP。
#:
#: 两条必须同时成立的约束：
#: 1. 页面**允许被本应用同源嵌入**（``frame-ancestors 'self'``）—— 否则内嵌功能直接不可用；
#: 2. 页面落在**独立 opaque origin**（``sandbox`` 且不含 ``allow-same-origin``）——
#:    即使前端 iframe 标签被旧缓存带着 ``allow-same-origin``，这里也会强制隔离，
#:    被嵌入的第三方页面无法访问 ``window.parent`` / ``document.cookie``。
#:
#: 内容侧不设限制（``default-src *`` 等）：这是**任意第三方站点**，套用 HomeOS 自己的
#: 收紧策略会把它整个打白。隔离靠 ``sandbox`` 这一条，而不是靠限制加载来源。
EMBED_PROXY_HTML_CSP_TEMPLATE = (
    "default-src * data: blob: 'unsafe-inline' 'unsafe-eval'; "
    "frame-ancestors {ancestors}; base-uri 'none'; "
    "sandbox allow-scripts allow-forms allow-popups allow-downloads allow-modals"
)

#: 内嵌网页反代 HTML 的 CSP（不带独立源时的形态）。
EMBED_PROXY_HTML_CSP = EMBED_PROXY_HTML_CSP_TEMPLATE.format(ancestors="'self'")


def _embed_frame_ancestors(request: Request | None) -> str:
    """内嵌 HTML 的 ``frame-ancestors``。

    默认 ``'self'``（同源 iframe 内嵌）。若配置了独立源 ``HOMEOS_EMBED_ORIGIN``
    （PR-28：反代把 ``embed.<域名>`` 指到本应用），则再加上主应用自身源 —— 否则
    主应用在另一个源上无法嵌入这个子域页面，功能直接用不了。

    刻意**不**加 ``*``：内嵌页面仍是「已被 HomeOS 接管」的内容，任何站点都能框它
    等于把点击劫持面重新打开。
    """
    settings = getattr(getattr(request, "app", None), "state", None)
    settings = getattr(settings, "settings", None)
    embed_origin = str(getattr(settings, "embed_origin", "") or "").strip().rstrip("/")
    if not embed_origin:
        return "'self'"
    app_base = str(getattr(settings, "app_base_url", "") or "").strip().rstrip("/")
    ancestors = ["'self'", embed_origin]
    if app_base:
        ancestors.append(app_base)
    return " ".join(dict.fromkeys(ancestors))

#: 内嵌网页反代的路径前缀（HTML 响应走上面的 CSP，其余响应不受影响）。
EMBED_PROXY_PATH_PREFIX = "/api/v1/embed-proxy/"


def _is_embed_proxy_html(path: str, response: Response) -> bool:
    """是否内嵌反代的 HTML 响应（只有它需要放宽 frame-ancestors + 强制 sandbox）。"""
    return path.startswith(EMBED_PROXY_PATH_PREFIX) and response.headers.get(
        "content-type", ""
    ).startswith("text/html")


def _csp_header(path: str, request: Request | None, response: Response) -> str:
    """按响应类型给出 CSP。

    - 用户上传的 SVG：完全沙箱化，禁止任何外部加载；
    - 内嵌网页反代的 HTML：允许同源嵌入但强制 opaque origin（见 ``EMBED_PROXY_HTML_CSP``）；
    - HA 页面（``/display/*``、``/homeos/*``）与 3D 交互舞台：允许被同源/任意框架嵌；
    - 其余：``frame-ancestors 'none'``。
    """
    if path.startswith("/api/v1/assets/user/") and response.headers.get(
        "content-type", ""
    ).startswith("image/svg+xml"):
        return "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
    if _is_embed_proxy_html(path, response):
        return EMBED_PROXY_HTML_CSP_TEMPLATE.format(ancestors=_embed_frame_ancestors(request))
    ha_frame = path.startswith(("/display/", "/homeos/")) or path == f"{INTERACTION_MODULE_PREFIX}stage.html"
    same_origin_frame = (
        path == "/3d-studio"
        and request is not None
        and request.query_params.get("auto-diagram-embed") == "1"
    )
    if same_origin_frame:
        ha_frame = False
    frame_ancestors = "*" if ha_frame else ("'self'" if same_origin_frame else "'none'")
    return (
        "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self'; "
        # connect-src 必须放行 blob:：GLTFLoader 在 Chromium / Safari 下走
        # ImageBitmapLoader，GLB 内嵌贴图会先转成 blob URL 再 fetch()，
        # 拦住的话模型能出来但贴图全丢（表现为纯白外壳）。
        "img-src 'self' data: blob:; media-src 'self' blob:; "
        "connect-src 'self' blob: ws: wss:; "
        "worker-src 'self' blob:; frame-src 'self'; "
        f"frame-ancestors {frame_ancestors}; base-uri 'none'; form-action 'self'"
    )


def _apply_security_headers(request: Request, response: Response) -> None:
    path = request.url.path
    if path.startswith("/api/v1/assets/user/") and response.headers.get(
        "content-type", ""
    ).startswith("image/svg+xml"):
        response.headers["Content-Security-Policy"] = _csp_header(path, request, response)
        response.headers["Cross-Origin-Resource-Policy"] = "same-origin"
    else:
        response.headers["Content-Security-Policy"] = _csp_header(path, request, response)
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["X-Content-Type-Options"] = "nosniff"
    ha_frame = path.startswith(("/display/", "/homeos/")) or path == (
        f"{INTERACTION_MODULE_PREFIX}stage.html"
    )
    same_origin_frame = path == "/3d-studio" and request.query_params.get("auto-diagram-embed") == "1"
    if ha_frame:
        # starlette MutableHeaders 只有 del，必须先判存在再删。
        if "x-frame-options" in response.headers:
            del response.headers["x-frame-options"]
    elif _is_embed_proxy_html(path, response):
        # XFO SAMEORIGIN 与 CSP frame-ancestors 'self' 一致。
        response.headers["X-Frame-Options"] = "SAMEORIGIN"
    else:
        response.headers["X-Frame-Options"] = "SAMEORIGIN" if same_origin_frame else "DENY"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"


def _apply_cache_headers(
    request: Request,
    response: Response,
    resource_revision: str | None = None,
    asset_versions: Mapping[str, str] | None = None,
) -> None:
    path = request.url.path
    interaction_module = is_interaction_module(path)
    # 静态资源按「URL 是否内容寻址」分成两档：
    #
    # - 内容寻址（``/static/assets/*-<hash8>.*``、运行时 ``chunks/**``、版本化
    #   vendor）：URL 变了内容才变，发一年期 ``immutable``。3D 交互图一次启动要拉
    #   100+ 个运行时 chunk，逐条 304 回源在局域网 / Wi-Fi 上会累积成秒级等待；
    #   外壳页面本身是 ``no-store``，所以不存在「旧外壳引用新 chunk」的窗口。
    # - 稳定 URL（``core/stage.js``、无 ``?v=`` 的模型 / 贴图、图标）：保持
    #   ``private, no-cache`` + ETag 校验，重建后不会从缓存里拿到过期内容。
    if response.status_code in {200, 304} and (
        path.startswith(("/static/", "/modules/")) or interaction_module
    ):
        # 交互模块路由已按「URL 上的 ?v 与文件当前指纹一致」判定为内容寻址时，保留它的 immutable。
        if interaction_module and response.headers.get("cache-control") == IMMUTABLE_PRIVATE_CACHE:
            return
        response.headers["Cache-Control"] = (
            IMMUTABLE_PRIVATE_CACHE
            if _is_immutable_asset(path)
            or _is_revision_pinned(request, resource_revision, asset_versions)
            or _is_model_batch_pinned(request)
            else "private, no-cache"
        )
        return
    # 路由已显式给出 ETag + private, no-cache 的页面（SPA 外壳）不要被统一 no-store 覆盖。
    if response.headers.get("etag") and response.headers.get(
        "cache-control", ""
    ).startswith("private, no-cache"):
        return
    if (
        is_page_path(path)
        or (
            path.startswith("/api/v1/")
            and not _is_revalidatable_private_asset(path)
            and not (interaction_module and response.status_code in {200, 304})
        )
        or path.startswith(("/display/", "/homeos/", "/projects/"))
    ):
        response.headers.update(NO_STORE_HEADERS)


class ProtectAssetsMiddleware:
    """静态资源门禁 + 页面安全头 / 缓存头（纯 ASGI，避免 BaseHTTPMiddleware 竞态）。"""

    def __init__(
        self,
        app: ASGIApp,
        *,
        load_public_static_files: Callable[[], frozenset[str]],
        is_authorized: Callable[[Request], Awaitable[bool]],
        load_resource_revision: Callable[[], str | None] = lambda: None,
        load_resource_asset_versions: Callable[[], Mapping[str, str]] = dict,
    ) -> None:
        self.app = app
        self._load_public_static_files = load_public_static_files
        self._is_authorized = is_authorized
        self._load_resource_revision = load_resource_revision
        self._load_resource_asset_versions = load_resource_asset_versions

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        request = Request(scope, receive)
        path = request.url.path
        if is_premium_asset(path, self._load_public_static_files()):
            if not await self._is_authorized(request):
                response = Response(
                    "请先登录后再访问该资源。",
                    status_code=401,
                    media_type="text/plain",
                    headers=dict(NO_STORE_HEADERS),
                )
                await response(scope, receive, send)
                return

        suppress_body = False

        async def send_wrapper(message: Message) -> None:
            nonlocal suppress_body
            if message["type"] == "http.response.start":
                response = Response(status_code=int(message["status"]))
                response.raw_headers = list(message.get("headers", []))
                if is_app_surface(path):
                    _apply_security_headers(request, response)
                revision = None
                asset_versions = None
                if "v" in request.query_params and path.startswith("/static/"):
                    revision = self._load_resource_revision()
                    asset_versions = self._load_resource_asset_versions()
                _apply_cache_headers(request, response, revision, asset_versions)
                if _etag_matches(request, response) and response.headers.get(
                    "cache-control", ""
                ).startswith("private, no-cache"):
                    headers = {
                        key: value
                        for key, value in response.headers.items()
                        if key.lower() not in {"content-length", "content-type"}
                    }
                    not_modified = Response(status_code=304, headers=headers)
                    await send(
                        {
                            "type": "http.response.start",
                            "status": 304,
                            "headers": not_modified.raw_headers,
                        }
                    )
                    await send(
                        {"type": "http.response.body", "body": b"", "more_body": False}
                    )
                    suppress_body = True
                    return
                await send(
                    {
                        "type": "http.response.start",
                        "status": response.status_code,
                        "headers": response.raw_headers,
                    }
                )
                return
            if suppress_body:
                return
            await send(message)

        await self.app(scope, receive, send_wrapper)


def install(
    app: FastAPI,
    settings: Any,
    *,
    is_authorized: Callable[[Request], Awaitable[bool]],
) -> frozenset[str]:
    """装配静态资源门禁中间件，返回匿名白名单（供其他中间件复用）。

    ``is_authorized`` 由装配层注入（homeos 的会话解析在 ``security`` 包里，见
    ``app.py`` 的 ``_signed_in``），避免本模块反向依赖认证实现。
    """
    # 白名单随构建产物变动（见 make_public_static_loader 的说明），不能只读一次。
    load_public_static_files_now = make_public_static_loader(settings)
    frontend_dir = getattr(settings, "frontend_dir", None)

    def load_resource_revision() -> str | None:
        if frontend_dir is None:
            return None
        try:
            return read_resource_revision(Path(frontend_dir))
        except (OSError, ValueError, KeyError):
            logger.debug("读取前端资源版本失败，静态资源按协商缓存处理", exc_info=True)
            return None

    def load_resource_asset_versions() -> Mapping[str, str]:
        if frontend_dir is None:
            return {}
        try:
            return read_resource_asset_versions(Path(frontend_dir))
        except (OSError, ValueError, KeyError):
            logger.debug("读取前端逐文件版本失败，静态资源按协商缓存处理", exc_info=True)
            return {}

    app.add_middleware(
        ProtectAssetsMiddleware,
        load_public_static_files=load_public_static_files_now,
        is_authorized=is_authorized,
        load_resource_revision=load_resource_revision,
        load_resource_asset_versions=load_resource_asset_versions,
    )
    return load_public_static_files_now()


__all__ = [
    "APP_SURFACE_PREFIXES",
    "NO_STORE_HEADERS",
    "SPA_PAGE_PATHS",
    "SPA_PAGE_PREFIXES",
    "ProtectAssetsMiddleware",
    "install",
    "is_app_surface",
    "is_interaction_module",
    "is_page_path",
    "is_premium_asset",
    "load_public_static_files",
    "make_public_static_loader",
]
