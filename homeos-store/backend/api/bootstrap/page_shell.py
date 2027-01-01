"""商店页面外壳：把登录态、路由样式与版本化资源填进 SPA 模板。"""

from __future__ import annotations

from fastapi import Request

ROUTE_STYLES_PLACEHOLDER = '<!--{{ROUTE_STYLES}}-->'

#: 首页需要的那张表：延迟加载形态 + 无 JS 时的同步兜底。`<noscript>` 必须跟着一起输出 —— 没有 JS 时没人把 `media` 切回 `all`，只留 `media="print"` 那张等于「首页完全无样式」。
HOME_ROUTE_STYLES = (
    '<link rel="stylesheet" href="/store-static/store-home.css" media="print" data-defer-style data-critical-style>'
    '<noscript><link rel="stylesheet" href="/store-static/store-home.css"></noscript>'
)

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
    styles = HOME_ROUTE_STYLES if path in HOME_ROUTE_PATHS else ''
    if styles:
        versioned = store_asset_url(request, HOME_ROUTE_STYLE_PATH)
        if versioned != HOME_ROUTE_STYLE_PATH:
            styles = styles.replace(
                f'href="{HOME_ROUTE_STYLE_PATH}"',
                f'href="{versioned}"',
            )
    return text.replace(ROUTE_STYLES_PLACEHOLDER, styles)

