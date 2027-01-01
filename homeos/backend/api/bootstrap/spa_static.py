"""静态资源挂载与 SPA fallback（顺序与 Nest ServeStaticModule + main.ts 一致）。"""

from __future__ import annotations

import asyncio
import hashlib
import mimetypes
import re
from html import escape as html_escape
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from ..config import Settings
from ..modules.license import features as feature_codes
from ..modules.studio.routers.assets import read_builtin_asset
from ..platform.filesystem.fonts import FONT_TYPES
from ..platform.http.frontend_resources import (
    frontend_resource_url,
    stamp_frontend_integrity,
)
from ..platform.http.frontend_static import (
    APPLE_TOUCH_ICON_PATHS,
    BACKGROUNDS_MOUNT_PREFIX,
    FAVICON_PATH,
    FONTS_MOUNT_PREFIX,
    FRONTEND_ASSET_SUFFIXES,
    LOGO_MOUNT_PREFIX,
    MANIFEST_PATH,
    MODULES_MOUNT_PREFIX,
    SERVICE_WORKER_PATH,
    SOUNDS_MOUNT_PREFIX,
    STATIC_MOUNT_PREFIX,
    is_auth_page_path,
    is_frontend_static_path,
    strip_auth_scene_assets,
)
from ..platform.http.precompressed_static import PrecompressedStaticFiles, fresh_sidecar
from ..platform.security.auth_context import cached_signed_in, remember_signed_in
from ..platform.security.session_store import resolve_login_session

#: 需要按「能力」判定授权状态的页面路径 → 能力名。
_PAGE_LICENSE_FEATURE: tuple[tuple[tuple[str, ...], str], ...] = (
    (("/3d-studio", "/studio/editor"), feature_codes.FEATURE_EDITOR),
    (("/", "/display/", "/homeos/"), feature_codes.FEATURE_DISPLAY),
)

#: 路由 → 首屏样式表（与 ``homeos/frontend/src/studio/page-assets.ts`` 的 ``PAGE_ASSETS`` 保持一致）。
_ROUTE_PRELOAD_STYLESHEETS: tuple[tuple[tuple[str, ...], tuple[str, ...]], ...] = (
    (("/3d-studio",), ("/static/3d-studio/studio.css",)),
    (
        ("/studio/editor",),
        (
            "/static/global-log.css",
            "/static/app.css",
            "/static/renderer/renderer.css",
            "/static/modules/interaction3d/bridge.css",
            "/static/flow-line-editor.css",
        ),
    ),
    (
        ("/", "/display/", "/homeos/"),
        (
            "/static/renderer/renderer.css",
            "/static/display.css",
            "/static/display-boot.css",
            "/static/modules/interaction3d/bridge.css",
            "/static/apple-install-guide.css",
        ),
    ),
)

#: Nest ``spaFallbackMiddleware`` 对所有方法生效（未匹配的任意方法都回退 index.html）
_SPA_FALLBACK_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]

#: 这些后缀绝不是 SPA 路由；回 HTML 会被浏览器当成「MIME 不是 JS」拒绝执行模块。取值来自平台层的单一真源（授权门禁的告警判据用的是同一份）。
_SPA_FALLBACK_ASSET_SUFFIXES = FRONTEND_ASSET_SUFFIXES


def signed_in(request: Request) -> bool:
    """是否存在有效登录会话（DB 会话）。

    仅为静态资源门禁服务，故不复刻完整守卫链：只要能确认「这条请求带着一个可解析的
    登录凭证」即可，权限矩阵仍由各路由的 ``require_user`` 把关。
    """
    settings = request.app.state.settings
    database = getattr(request.app.state, "database", None)
    if database is None:
        return False
    token = request.cookies.get(settings.cookie_name, "")
    if not token:
        return False
    if cached_signed_in(token):
        return True
    try:
        with database.session_factory() as session:
            # 会话口径用 session_max_age_seconds（滑动续期时长），不是令牌有效期。
            valid = resolve_login_session(session, token, max_age_seconds=settings.session_max_age_seconds) is not None
    except Exception:
        return False
    if valid:
        remember_signed_in(token)
    return valid


def page_license_feature(path: str) -> str | None:
    """页面路径对应的授权能力；无需判定时返回 ``None``。

    ``"/"`` 是**精确**页面（总览），不能当成前缀：否则 ``prefix.endswith("/")`` 会让
    它匹配到 ``/login`` / ``/register`` / ``/activate`` / ``/reset-password`` 等入户页，
    授权过期时这些页面也会被 ``data-license-blocked`` 就地替换成授权恢复页 ——
    而激活本身要求登录、找回密码更是唯一的账号修复入口，等于把钥匙锁在门里。
    """
    for prefixes, feature in _PAGE_LICENSE_FEATURE:
        for prefix in prefixes:
            if path == prefix:
                return feature
            if prefix != "/" and prefix.endswith("/") and path.startswith(prefix):
                return feature
    return None


def page_preload_stylesheets(path: str) -> tuple[str, ...]:
    """页面首屏样式表的预加载 URL；未映射 / 认证类路由返回空元组。

    匹配口径与 :func:`page_license_feature` 一致：``/`` 精确、目录型前缀才按前缀匹配，
    避免 ``/login`` 这类入户页误命中 ``/`` 的展示页样式。
    """
    for prefixes, urls in _ROUTE_PRELOAD_STYLESHEETS:
        for prefix in prefixes:
            if path == prefix:
                return urls
            if prefix != "/" and prefix.endswith("/") and path.startswith(prefix):
                return urls
    return ()


def _inject_preload_stylesheets(html: str, urls: tuple[str, ...], frontend_dir: Path | None = None) -> str:
    """把首屏样式表以 ``rel=preload`` 注入外壳 ``<head>``（不激活、不改变挂载顺序）。

    这些样式表是 ``/static/**`` 下的**稳定 URL**（``studio.css`` / ``renderer.css`` …），
    URL 不随内容变化。给了 ``frontend_dir`` 时给每条补上构建期 ``?v=``，升级后 URL 变化，
    浏览器不必先回源协商就能拿到新内容；没走构建（清单不存在）时原样输出。
    """
    if not urls:
        return html
    hrefs = ((frontend_resource_url(frontend_dir, url) if frontend_dir is not None else url) for url in urls)
    tags = "".join(f'<link rel="preload" as="style" data-spa-preload href="{html_escape(href)}">' for href in hrefs)
    if "</head>" in html:
        return html.replace("</head>", f"{tags}</head>", 1)
    return f"{tags}{html}"


#: 外壳上写登录态提示用的属性。前端读它决定「首屏要不要打一发 /auth/me」（见 `packages/shared/src/utils/session-probe.ts`）。
AUTH_HINT_ATTR = "data-auth"

#: 游戏规则与构建产物一致：Vite 打出来的外壳是 ``<html lang="zh-Hans" class="hos-shell">``。只用 ``<html`` 前缀匹配，兼容属性顺序变化；找不到时原样返回，前端按 ``unknown`` 处理。
_HTML_OPEN_TAG = "<html"


def inject_auth_hint(html: str, *, has_session_cookie: bool) -> str:
    """把「这一页有没有会话 Cookie」写进 ``<html data-auth="guest|user">``。

    服务端渲染外壳时能看到请求头里的 Cookie，但**看不到它是否仍然有效**（那要查 DB 会话），
    所以这里只区分两档：

    - ``guest``：请求里根本没有会话 Cookie —— ``/auth/me`` 必然 401，前端直接跳过这次探测。
      匿名访客冷开入户页是最常见的一次首屏，跳过后控制台不再出现一条误导性的
      ``Failed to load resource: 401``。
    - ``user``：带了 Cookie，可能已登录也可能过期 —— 前端照常探测一次拿真实结论。

    只做**存在性**判断是刻意的：这里每渲染一页都跑一次，若在此查 DB 会话，等于给每个静态
    页面请求加一次数据库往返；而 `signed_in()` 那条完整校验只为静态资源门禁服务。
    """
    if _HTML_OPEN_TAG not in html:
        return html
    state = "user" if has_session_cookie else "guest"
    return html.replace(_HTML_OPEN_TAG, f'{_HTML_OPEN_TAG} {AUTH_HINT_ATTR}="{state}"', 1)


def register_page_asset_routes(app: FastAPI, settings: Settings) -> None:
    """页面级图标与内置素材（公开 / 受保护资源路由）。"""

    @app.get(FAVICON_PATH, include_in_schema=False)
    def favicon() -> FileResponse:
        return FileResponse(
            settings.frontend_dir / "static" / "images" / "icons" / "homeos-favicon-h5.ico",
            media_type="image/x-icon",
        )

    @app.get(APPLE_TOUCH_ICON_PATHS[0], include_in_schema=False)
    @app.get(APPLE_TOUCH_ICON_PATHS[1], include_in_schema=False)
    def apple_touch_icon() -> FileResponse:
        return FileResponse(
            settings.frontend_dir / "static" / "images" / "icons" / "homeos-apple-touch-icon-180.png",
            media_type="image/png",
        )

    @app.get("/assets/builtin/{asset_path:path}", include_in_schema=False)
    def built_in_asset(asset_path: str, request: Request) -> Response:
        # 内置素材受登录门禁保护：未登录一律 401，授权 / 素材能力另由 read_builtin_asset 判定。
        if not signed_in(request):
            raise HTTPException(status_code=401, detail="请先登录后再访问该资源。")
        return read_builtin_asset(asset_path, request)


#: 静态挂载点内「带版本号的 vendor 目录」：vendor/<库名>/<数字版本>/...。这类目录的内容由版本号固定（three/0.187.0、hls.js/1.7.5、meshoptimizer/1.3.0、mdi/7.4.47 等），可安全长缓存；未版本化路径（meteocons/fill、根级 LICENSE）不加，避免升级产物后命中旧内容。
_IMMUTABLE_VENDOR_PATH = re.compile(r"^vendor/[^/]+/\d+(?:\.\d+)*(?:/|$)")

#: 随包默认素材（图标 / 背景图）的客户端缓存时间：只在发版时变，且文件名稳定，1 小时足够覆盖一次会话内的重复打开，又不会让「隐藏 / 替换」长时间不生效。
_BUILTIN_ASSET_MAX_AGE = 3600


class _VersionedStaticFiles(PrecompressedStaticFiles):
    """静态产物挂载：预压缩 sidecar 直出 + 版本化 vendor 路径长缓存。"""

    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        if _IMMUTABLE_VENDOR_PATH.match(path.replace("\\", "/")):
            response.headers["Cache-Control"] = "public, max-age=31536000, immutable"
        return response


def _mount_frontend_build_dirs(app: FastAPI, frontend_dir: Path) -> None:
    """挂载 vite 构建产物目录（``/static`` 与 ``/modules``）。

    ``/static`` 同时承载 public 静态资源与哈希 chunk（``static/assets/<name>-<hash>``，
    与商店同构）；根级 ``assets/`` 不再是产物目录，因此这里**不再** mkdir/mount ``/assets``
    —— 那会在每次启动时凭空重建一个空目录，让人误以为产物仍分两处。

    目录必须在启动时 mkdir：watch-build / 原子发布窗口里 ``modules/`` 可能短暂不存在，
    若这里 ``is_dir()`` 失败就永远不 mount，之后即使 dist 已恢复，进程不重启也会一直把
    ``/modules/*.js`` 回成 HTML（Strict MIME 报错）。
    """
    static_dir = frontend_dir / "static"
    if static_dir.is_dir():
        app.mount(STATIC_MOUNT_PREFIX, _VersionedStaticFiles(directory=str(static_dir)), name="static")
    modules_dir = frontend_dir / "modules"
    modules_dir.mkdir(parents=True, exist_ok=True)
    app.mount(
        MODULES_MOUNT_PREFIX,
        PrecompressedStaticFiles(directory=str(modules_dir)),
        name=MODULES_MOUNT_PREFIX.strip("/"),
    )


def _precompressed_file_response(
    request: Request,
    path: Path,
    media_type: str,
    headers: dict[str, str] | None = None,
) -> FileResponse:
    """根路径产物（manifest / sw.js）：命中构建期最新 sidecar 时直出压缩体并标 Content-Encoding。"""
    sidecar = None if request.headers.get("range") else fresh_sidecar(path, request.headers.get("accept-encoding", ""))
    if sidecar is None:
        return FileResponse(path, media_type=media_type, headers=headers)
    encoding, sidecar_path = sidecar
    response = FileResponse(sidecar_path, media_type=media_type, stat_result=sidecar_path.stat(), headers=headers)
    response.headers["Content-Encoding"] = encoding
    response.headers["Vary"] = "Accept-Encoding"
    return response


def _register_pwa_asset_routes(app: FastAPI, frontend_dir: Path) -> None:
    """显式登记 manifest / service worker（GET+HEAD），避免 catch-all HEAD 回成 HTML。"""

    @app.api_route(MANIFEST_PATH, methods=["GET", "HEAD"], include_in_schema=False)
    async def spa_manifest(request: Request):
        manifest = frontend_dir / "manifest.json"
        if await asyncio.to_thread(manifest.is_file):
            return await asyncio.to_thread(
                _precompressed_file_response,
                request,
                manifest,
                "application/manifest+json",
            )
        raise HTTPException(status_code=404)

    @app.api_route(SERVICE_WORKER_PATH, methods=["GET", "HEAD"], include_in_schema=False)
    async def spa_service_worker(request: Request):
        worker = frontend_dir / "sw.js"
        if await asyncio.to_thread(worker.is_file):
            # Service worker 必须允许根作用域并禁止缓存，否则更新无法生效；禁止浏览器缓存不等于不能压缩传输。
            return await asyncio.to_thread(
                _precompressed_file_response,
                request,
                worker,
                "application/javascript",
                {"Cache-Control": "no-store", "Service-Worker-Allowed": "/"},
            )
        raise HTTPException(status_code=404)


def _mount_replaceable_asset_dirs(app: FastAPI, settings: Settings) -> None:
    """可替换静态资源（背景图 / 音效 / Logo / 内置字体）；缺失目录不挂载。

    背景图是**分层**的：随包默认素材（``assets/backgrounds``）只读，用户上传落到
    ``<data_dir>/ui-assets`` 并优先命中。这样上传覆盖默认图、删除默认素材都不再改动
    随包目录（否则升级 / 重建镜像后改动会被回滚）。
    """
    from ..platform.http.asset_paths import (
        UPLOAD_CONTENT_TYPES,
        get_backgrounds_dir,
        get_fonts_dir,
        get_logo_dir,
        get_sounds_dir,
        layered_asset_path,
        load_hidden_assets,
    )

    ui_assets_root = settings.ui_assets_dir
    user_root = ui_assets_root / "backgrounds"
    builtin_root = get_backgrounds_dir()

    def _layered_background(asset_path: str) -> FileResponse:
        hidden = load_hidden_assets(ui_assets_root)
        resolved = layered_asset_path(builtin_root, user_root, hidden, "backgrounds", asset_path)
        if resolved is None:
            raise HTTPException(status_code=404, detail="资源不存在。")
        response = FileResponse(resolved, media_type=UPLOAD_CONTENT_TYPES.get(resolved.suffix.lower()))
        # 随包默认素材（只在发版时变）走 1h 缓存；用户上传层仍 no-cache。
        response.headers["Cache-Control"] = (
            f"private, max-age={_BUILTIN_ASSET_MAX_AGE}"
            if resolved.is_relative_to(builtin_root)
            else "private, no-cache"
        )
        return response

    app.api_route(
        f"{BACKGROUNDS_MOUNT_PREFIX}/{{asset_path:path}}",
        methods=["GET", "HEAD"],
        include_in_schema=False,
        name="layered-backgrounds",
    )(_layered_background)

    # 无尾斜杠的挂载点本身不是资源：显式 404，避免回落到 SPA 外壳把目录当页面返回（``StaticFiles`` 时期这里是 308 重定向到 ``/backgrounds/``）。
    def _bare_asset_dir() -> None:
        raise HTTPException(status_code=404, detail="资源不存在。")

    app.api_route(
        BACKGROUNDS_MOUNT_PREFIX,
        methods=["GET", "HEAD"],
        include_in_schema=False,
        name="layered-bare-backgrounds",
    )(_bare_asset_dir)

    for suffix, media_type in FONT_TYPES.items():
        mimetypes.add_type(media_type, suffix)
    for mount_path, asset_dir in (
        (SOUNDS_MOUNT_PREFIX, get_sounds_dir()),
        (LOGO_MOUNT_PREFIX, get_logo_dir()),
        (FONTS_MOUNT_PREFIX, get_fonts_dir()),
    ):
        if asset_dir.is_dir():
            app.mount(
                mount_path,
                StaticFiles(directory=str(asset_dir)),
                name=mount_path.strip("/"),
            )


def _spa_shell_response(html: str, request: Request) -> Response:
    """按最终 HTML 计算 ETag；If-None-Match 命中时回 304，省掉重复导航的外壳 body。

    外壳是 ``text/html``，会被 ``TextGZipMiddleware`` 压成 gzip 并把 ETag 降为 ``W/…``；
    条件请求回来的是弱校验，因此比较时必须先剥掉 ``W/``，否则每次导航都会重新下载外壳。
    """
    etag = '"' + hashlib.sha256(html.encode("utf-8")).hexdigest()[:16] + '"'
    headers = {"Cache-Control": "private, no-cache", "Vary": "Cookie", "ETag": etag}
    incoming = request.headers.get("if-none-match") or ""
    if any(
        (part.strip().removeprefix("W/")) == etag
        for part in incoming.split(",")
        if part.strip()
    ):
        return Response(status_code=304, headers=headers)
    return HTMLResponse(html, headers=headers)


def _register_spa_fallback(app: FastAPI, settings: Settings, version: str) -> None:
    """统一 SPA 外壳与 catch-all 回退。"""

    def _spa_index() -> Path:
        return settings.frontend_dir / "index.html"

      # SPA 外壳模板缓存：按 (mtime, size) 指纹失效。
    index_cache: dict[str, Any] = {"fingerprint": None, "html": ""}
    #: 补过 `integrity=` 的版本。与模板同源同指纹：模板不变就不必重复算 SRI。
    integrity_cache: dict[str, Any] = {"fingerprint": None, "html": ""}

    def _read_index_template() -> str | None:
        index = _spa_index()
        try:
            stat = index.stat()
        except OSError:
            return None
        fingerprint = (stat.st_mtime_ns, stat.st_size)
        if index_cache["fingerprint"] == fingerprint:
            return index_cache["html"] or None
        try:
            html = index.read_text(encoding="utf-8")
        except OSError:
            return None
        index_cache["fingerprint"] = fingerprint
        index_cache["html"] = html
        return html

    def _read_index_with_integrity() -> str | None:
        """外壳模板 + SRI。清单缺失时原样返回（开发态与行为一致）。"""
        html = _read_index_template()
        if html is None:
            return None
        fingerprint = index_cache["fingerprint"]
        if integrity_cache["fingerprint"] != fingerprint:
            integrity_cache["fingerprint"] = fingerprint
            integrity_cache["html"] = stamp_frontend_integrity(html, settings.frontend_dir)
        return integrity_cache["html"] or html

    # 启动预加载：提前读模板并计算/缓存 SRI；运行期请求在内存缓存命中，指纹变化时再异步重算。
    try:
        _read_index_with_integrity()
    except Exception:
        pass

    def _has_login_cookie(request: Request) -> bool:
        """是否携带登录 Cookie（只看存在性；资源门禁仍由 ``signed_in`` 做完整校验）。"""
        cookie_name = getattr(settings, "cookie_name", "") or ""
        return bool(cookie_name and request.cookies.get(cookie_name))

    async def _page_license_status(request: Request) -> str | None:
        """当前页面被授权门禁拦下时返回**被拦的原因**（状态码）；放行返回 ``None``。

        必须回原因、不能只回布尔值：``UNACTIVATED``（本机压根没激活）与
        ``RECOVERY_RETRY``（有授权、只是续租没成功）在浏览器里被渲染成同一张「授权恢复」页，
        而那张页的文案写着「本机授权仍在」—— 全新生产部署的用户于是看到一句假话，
        并在一个没有重试按钮的页面上找不到「去激活」的入口（``canRetry`` 依赖
        ``license_id``，未激活时恒为 false）。

        把状态码交给前端之后，「该去激活」与「该等重连」就能分开渲染（见 ``App.vue``）。
        """
        if not settings.license_required:
            return None
        feature = page_license_feature(request.url.path)
        service = getattr(request.app.state, "license_service", None)
        if feature is None or service is None:
            return None
        try:
            allowed = await asyncio.to_thread(service.allows, feature)
        except Exception:
            # 判定本身失败时保持原口径：不拦、也不假装知道原因。
            return None
        if allowed:
            return None
        try:
            payload = await asyncio.to_thread(service.availability)
        except Exception:
            payload = None
        status = str((payload or {}).get("status") or "").strip()
        # 已经确认被拦、但拿不到具体状态时按「未知」处理：前端会走恢复页（中性、可重试），而不是把用户直接推进激活表单。
        return status or "UNKNOWN"

    async def _spa_shell(request: Request) -> Response:
        """统一 SPA 外壳出口。

        授权未放行时给 ``<html>`` 打 ``data-license-blocked="1"`` 与
        ``data-license-status="<状态码>"``：前端据此决定是在**原地址**就地渲染授权恢复页
        （等待重连），还是把「未激活」交给路由守卫送去注册 / 登录 / 激活。
        """
        html = await asyncio.to_thread(_read_index_with_integrity)
        if html is None:
            raise HTTPException(status_code=404)
        # 登录态提示必须在任何别的 `<html>` 改写**之前**注入：下面授权拦截那条分支也做`<html>` 前缀替换，两者叠在同一处，属性顺序不影响解析。
        html = inject_auth_hint(html, has_session_cookie=_has_login_cookie(request))
        blocked = await _page_license_status(request)
        if blocked is not None:
            html = html.replace(
                "<html",
                f'<html data-license-blocked="1" data-license-status="{html_escape(blocked)}"',
                1,
            )
        else:
            # 认证场景样式与 preload 只在入户页需要；其他页面（无论匿名或已登录）在服务端首屏就剥离，
            # 避免先下载再卸载；运行时导航到登录页由 page-assets.ts 按路由重新挂载。
            if not is_auth_page_path(request.url.path):
                html = strip_auth_scene_assets(html)
            if _has_login_cookie(request):
                path = request.url.path
                html = await asyncio.to_thread(
                    _inject_preload_stylesheets,
                    html,
                    page_preload_stylesheets(path),
                    request.app.state.settings.frontend_dir,
                )
        return _spa_shell_response(html, request)

    @app.get("/", include_in_schema=False)
    async def spa_root(request: Request):
        if await asyncio.to_thread(_spa_index().is_file):
            return await _spa_shell(request)
        return JSONResponse({"status": "ok", "service": "homeos", "version": version})

    @app.api_route("/{spa_path:path}", methods=_SPA_FALLBACK_METHODS, include_in_schema=False)
    async def spa_fallback(spa_path: str, request: Request):
        # API 前缀未命中：404 由统一异常处理器产出 Nest 结构响应。
        if request.url.path.startswith("/api/"):
            raise HTTPException(status_code=404)
        # 静态产物路径未挂载时绝不能回 index.html（否则 Strict MIME 报错）。
        path = request.url.path
        if is_frontend_static_path(path) or Path(path).suffix.lower() in (_SPA_FALLBACK_ASSET_SUFFIXES):
            raise HTTPException(status_code=404)
        return await _spa_shell(request)


def mount_spa_static(app: FastAPI, settings: Settings, version: str) -> None:
    """静态资源 + SPA fallback（须在业务路由之后注册）。"""
    frontend_dir = settings.frontend_dir
    _mount_frontend_build_dirs(app, frontend_dir)
    _register_pwa_asset_routes(app, frontend_dir)
    _mount_replaceable_asset_dirs(app, settings)
    _register_spa_fallback(app, settings, version)
