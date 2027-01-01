"""商店页面外壳：把登录态、路由样式与版本化资源填进 SPA 模板。"""

from __future__ import annotations

import json
import re
from pathlib import Path, PurePosixPath

from fastapi import Request

ROUTE_STYLES_PLACEHOLDER = '<!--{{ROUTE_STYLES}}-->'

#: 首页需要的那张表：延迟加载形态 + 无 JS 时的同步兜底。`<noscript>` 必须跟着一起输出 —— 没有 JS 时没人把 `media` 切回 `all`，只留 `media="print"` 那张等于「首页完全无样式」。
HOME_ROUTE_STYLES = (
    '<link rel="stylesheet" href="/store-static/store-home.css" media="print" data-defer-style data-critical-style>'
    '<noscript><link rel="stylesheet" href="/store-static/store-home.css"></noscript>'
)

#: 后台专属样式：按路由注入，避免后台/入口页把前台商店 CSS 当关键阻塞条件。
ADMIN_ROUTE_STYLES = (
    '<link rel="stylesheet" href="/store-static/admin.css" media="print" data-defer-style data-critical-style data-admin-stylesheet="1">'
    '<noscript><link rel="stylesheet" href="/store-static/admin.css"></noscript>'
)
ADMIN_ROUTE_STYLE_PATH = '/store-static/admin.css'

#: 需要这张表的路径。首页是唯一消费者；`/index.html` 视为同一页。
HOME_ROUTE_PATHS = frozenset({'/', '/index.html'})

#: 外壳上写登录态用的属性。渲染这一页时服务端已经解过会话，直接把结论交给前端，前端挂载时就不必再打一发注定 401 的 ``/store/v1/auth/me`` 探针。
AUTH_STATE_ATTR = 'data-auth'

HTML_OPEN_TAG = '<html lang="zh-CN"'

#: 首屏样式揭幕超时（毫秒）：与前端内联脚本 / shared/styles-ready.ts 共用。
STYLES_TIMEOUT_MS = 8000

#: 前端模板中读取该超时的属性，由服务端在渲染页面时统一注入。
STYLES_TIMEOUT_ATTR = 'data-styles-timeout-ms'

#: 首页专属样式表路径（与前端 vite dev 注入的片段逐字一致）。
HOME_ROUTE_STYLE_PATH = '/store-static/store-home.css'

#: 构建期生成的路由预载清单（`<shell_dir>/static/route-preloads.json`）。
ROUTE_PRELOADS_FILENAME = 'route-preloads.json'
ROUTE_PRELOAD_URL_PREFIX = '/store-static/'
#: 认证页路由（懒加载 AuthView）路径集合。
AUTH_ROUTE_PATHS = frozenset(
    f'/user/authentication/{mode}' for mode in ('login', 'register', 'forget', 'verify')
)
#: 商店前台路由（懒加载页面）与后台路径。
PRODUCTS_ROUTE_PATHS = frozenset({'/products'})
ACCOUNT_ROUTE_PATHS = frozenset({'/user/dashboard/index'})
REFERRALS_ROUTE_PATHS = frozenset({'/user/referrals'})
ITEM_ROUTE_RE = re.compile(r'^/item/[^/]+$')
ADMIN_ROUTE_PREFIX = '/admin'


def _normalized_route_path(path: str) -> str:
    raw = str(path or '/').split('?', 1)[0].split('#', 1)[0]
    normalized = raw.rstrip('/')
    return normalized or '/'


def _is_admin_route(path: str) -> bool:
    normalized = _normalized_route_path(path)
    return normalized == ADMIN_ROUTE_PREFIX or normalized.startswith(f'{ADMIN_ROUTE_PREFIX}/')


def _route_preload_group(path: str) -> str | None:
    normalized = _normalized_route_path(path)
    if normalized in HOME_ROUTE_PATHS:
        return 'home'
    if normalized in AUTH_ROUTE_PATHS:
        return 'auth'
    if normalized in PRODUCTS_ROUTE_PATHS:
        return 'products'
    if ITEM_ROUTE_RE.match(normalized):
        return 'item'
    if normalized in ACCOUNT_ROUTE_PATHS:
        return 'account'
    if normalized in REFERRALS_ROUTE_PATHS:
        return 'referrals'
    return None


def _route_preload_links(request: Request, group: str | None) -> str:
    """按清单分组生成 modulepreload 标签；清单缺失、旧产物或非法路径时静默降级为空。"""
    if not group:
        return ''
    settings = getattr(_app_state(request), 'settings', None)
    shell_dir = getattr(settings, 'shell_dir', None)
    if shell_dir is None:
        return ''
    static_dir = Path(shell_dir) / 'static'
    try:
        manifest = json.loads(
            (static_dir / ROUTE_PRELOADS_FILENAME).read_text(encoding='utf-8')
        )
    except (OSError, ValueError, TypeError):
        return ''
    urls = manifest.get(group) if isinstance(manifest, dict) else None
    if not isinstance(urls, list):
        return ''
    links: list[str] = []
    seen: set[str] = set()
    for url in urls:
        if not isinstance(url, str) or not url.startswith(ROUTE_PRELOAD_URL_PREFIX):
            continue
        if url in seen:
            continue
        relative = url[len(ROUTE_PRELOAD_URL_PREFIX) :]
        posix = PurePosixPath(relative)
        if (
            not relative
            or relative.startswith('/')
            or any(part in ('..', '') for part in posix.parts)
            or '?' in relative
            or '#' in relative
        ):
            continue
        try:
            candidate = (static_dir / Path(*posix.parts)).resolve()
            if not candidate.is_relative_to(static_dir.resolve()) or not candidate.is_file():
                continue
        except OSError:
            continue
        seen.add(url)
        links.append(f'<link rel="modulepreload" crossorigin href="{url}">')
    return ''.join(links)


def _app_state(request):
    """取 ``request.app.state``；测试里的最小替身没有 app 时返回 ``None``。"""
    return getattr(getattr(request, 'app', None), 'state', None)


def store_asset_url(request, url: str) -> str:
    """给已知稳定资源补上构建期 ``?v=<内容哈希>``；清单缺失时原样返回。"""
    settings = getattr(_app_state(request), 'settings', None)
    frontend_dir = getattr(settings, 'shell_dir', None)
    if frontend_dir is None:
        return url
    from ..platform.http.resource_version import versioned_store_asset_url

    return versioned_store_asset_url(frontend_dir, url)


def inject_auth_state(text: str, account) -> str:
    """把服务端已知的登录态写成 ``<html ... data-auth="guest|user|admin">``。

    ``account`` 是 ``core.deps.current_account`` 的结果（游客为 ``None``）。模板里
    找不到 ``<html>`` 开标签时原样返回，前端读不到 ``data-auth`` 会按游客处理。
    """
    if HTML_OPEN_TAG not in text:
        return text
    if account is None:
        state = 'guest'
    else:
        state = 'admin' if getattr(account, 'is_admin', False) else 'user'
    attrs = f'{AUTH_STATE_ATTR}="{state}"'
    if f'{STYLES_TIMEOUT_ATTR}=' not in text:
        attrs += f' {STYLES_TIMEOUT_ATTR}="{STYLES_TIMEOUT_MS}"'
    return text.replace(
        HTML_OPEN_TAG,
        f'{HTML_OPEN_TAG} {attrs}',
        1,
    )


def inject_route_styles(text: str, request: Request) -> str:
    """按请求路径决定是否输出「只服务首页」的样式表。

    非首页时占位符被替换成空串而不是删掉整行，保证同一份模板替换前后行数一致 ——
    前端 `data-styles-ready` 的揭幕逻辑只统计 `data-defer-style` 节点，不受影响。

    占位符缺失时**原样返回**而不是报错：模板来自构建产物，若 dist 还是旧版本
    （没有这个占位符），旧模板里本来就有那张无条件 `<link>`，降级结果与改动前完全一致。
    为此抛 500 只会让「代码先上、产物后到」的滚动更新把首页打挂。
    """
    if ROUTE_STYLES_PLACEHOLDER not in text:
        return text
    path = request.url.path or '/'
    styles = ''
    style_path = ''
    if _normalized_route_path(path) in HOME_ROUTE_PATHS:
        styles = HOME_ROUTE_STYLES
        style_path = HOME_ROUTE_STYLE_PATH
    elif _is_admin_route(path):
        styles = ADMIN_ROUTE_STYLES
        style_path = ADMIN_ROUTE_STYLE_PATH
    if styles and style_path:
        versioned = store_asset_url(request, style_path)
        if versioned != style_path:
            styles = styles.replace(
                f'href="{style_path}"',
                f'href="{versioned}"',
            )
    preloads = _route_preload_links(request, _route_preload_group(path))
    return text.replace(ROUTE_STYLES_PLACEHOLDER, styles + preloads)

