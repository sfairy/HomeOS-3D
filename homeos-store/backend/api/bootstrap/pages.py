"""SPA 外壳与商品图：所有页面路径最终都返回同一份 index.html。

服务端只负责「交出一份外壳」。
商品图仍是文件响应。
"""

from __future__ import annotations

import logging
import time
from pathlib import Path

from fastapi import APIRouter, HTTPException, Request, Response, status
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse
from sqlalchemy import func, select

from . import page_shell
from .deps import CurrentAccount, DbSession
from ..platform.database.models import Account, ProductImage
from ..platform.security.request_security import render_template

logger = logging.getLogger("api.pages")

router = APIRouter(tags=["pages"])

SHELL_TEMPLATE_NAME = "index.html"

#: 这些前缀由 API / 静态挂载处理，catch-all 绝不接管（漏下来一律 404）。
RESERVED_PREFIXES = (
    "/store/v1",
    "/store-admin/v1",
    "/v2",
    "/store-static",
    "/fonts",
    "/healthz",
    "/api",
)


def _is_reserved_path(path: str) -> bool:
    """路径段边界匹配：`/api` 预留不等于 `/apix`/`/apiary` 也预留。"""
    return any(path == prefix or path.startswith(prefix + "/") for prefix in RESERVED_PREFIXES)


#: 外壳模板原文的记忆化缓存：``路径 -> (mtime_ns, size, 文本)``。
#: 每请求 read_text + 两次注入渲染改为「文件身份命中即复用原文」，重建产物（mtime/size 变化）自然失效。
#: 与 platform/http/resource_version.py 的清单缓存同一模式（那边的本体收敛归 shared_py，此处只借鉴模式）。
#: 并发下最坏是重复读一次文件，dict 操作本身原子，无需加锁。
_shell_text_cache: dict[str, tuple[int, int, str]] = {}


def _read_shell_template(template_path: Path) -> str:
    """读取外壳模板原文，按 (mtime_ns, size) 记忆化。"""
    stat = template_path.stat()
    key = str(template_path)
    entry = _shell_text_cache.get(key)
    if entry is not None and entry[0] == stat.st_mtime_ns and entry[1] == stat.st_size:
        return entry[2]
    text = template_path.read_text(encoding="utf-8")
    _shell_text_cache[key] = (stat.st_mtime_ns, stat.st_size, text)
    return text


def _shell_text(request: Request, account: Account | None = None) -> str:
    shell_dir: Path = request.app.state.settings.shell_dir
    template_path = shell_dir / SHELL_TEMPLATE_NAME
    if not template_path.exists():
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail="SPA 模板缺失。",
        )
    text = render_template(_read_shell_template(template_path), request)
    text = page_shell.inject_auth_state(text, account)
    return page_shell.inject_route_styles(text, request)


def _render_shell(request: Request, account: Account | None = None) -> HTMLResponse:
    return HTMLResponse(
        _shell_text(request, account), headers={"Cache-Control": "no-store"}
    )


#: 管理员计数的短 TTL 缓存：``(monotonic 到期时刻, 计数)``。每次页面渲染都全表聚合一次不值得。
_admin_count_cache: tuple[float, int] | None = None
_ADMIN_COUNT_TTL_SECONDS = 10.0


def _admin_count(session: DbSession) -> int:
    """管理员数量（页面路由只区分 0 / 非 0）。

    只缓存**正数**结果：「管理员刚创建」的 0 → 1 跳变必须立即生效（否则初始化成功后
    仍会被 302 回 /setup）；1 → 0 需要删光 / 降级所有管理员，极罕见，短 TTL 兜底自愈。
    """
    global _admin_count_cache
    moment = time.monotonic()
    cached = _admin_count_cache
    if cached is not None and cached[0] > moment:
        return cached[1]
    count = int(
        session.scalar(select(func.count()).select_from(Account).where(Account.is_admin == True))
        or 0
    )
    if count > 0:
        _admin_count_cache = (moment + _ADMIN_COUNT_TTL_SECONDS, count)
    return count


@router.get("/", include_in_schema=False)
def home(request: Request, session: DbSession, account: CurrentAccount) -> Response:
    if _admin_count(session) == 0:
        return RedirectResponse(url="/setup", status_code=302)
    return _render_shell(request, account)


@router.get("/setup", include_in_schema=False)
def setup_page(request: Request, session: DbSession, account: CurrentAccount) -> Response:
    """首次初始化页：**已有管理员就不再下发这一页**。

    直接 302 到 `/admin`（后台登录屏），而不是渲染「已初始化」面板：管理员建好之后，
    这个入口就该彻底消失 —— 前端即便读到残留的 `/setup` 书签，也不该再看到创建表单或
    任何「可以再建一个管理员」的暗示。判定放在服务端渲染这一层，浏览器拿到的第一份 HTML
    就是后台页面，不会先闪一帧初始化界面。
    """
    if _admin_count(session) > 0:
        return RedirectResponse(url="/admin", status_code=302)
    return _render_shell(request, account)


@router.get("/admin", include_in_schema=False)
def admin_page(request: Request, session: DbSession, account: CurrentAccount) -> Response:
    if _admin_count(session) == 0:
        return RedirectResponse(url="/setup", status_code=302)
    return _render_shell(request, account)


@router.get("/store/v1/product-images/{product_id}", include_in_schema=False)
def product_image(product_id: str, request: Request, session: DbSession) -> FileResponse:
    image = session.scalars(
        select(ProductImage).where(ProductImage.product_id == product_id)
    ).first()
    if image is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="商品图不存在。")
    folder: Path = request.app.state.settings.product_images_dir
    root = folder.resolve()
    target = (root / image.path).resolve()
    if target == root or root not in target.parents or not target.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="商品图不存在。")
    return FileResponse(target, headers={"Cache-Control": "no-cache"})


@router.get("/{full_path:path}", include_in_schema=False)
def spa_fallback(
    full_path: str, request: Request, session: DbSession, account: CurrentAccount
) -> Response:
    """SPA catch-all：非预留前缀的 GET 一律交回外壳，由 vue-router 决定页面。

    预留前缀（API / 静态 / 授权）漏到这里说明是未知子路径，按 JSON 404 回答，
    不能返回 HTML —— 否则客户端会把一段标记当成接口响应解析。
    """
    path = "/" + full_path
    if _is_reserved_path(path):
        return JSONResponse({"detail": "未找到。"}, status_code=404)
    return _render_shell(request, account)
