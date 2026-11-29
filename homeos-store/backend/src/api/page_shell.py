"""商店页面外壳：把站点配色样式表填进 SPA 模板的 ``<!--{{APPEARANCE}}-->``。

本模块只剩「外壳」这一件事。
"""

from __future__ import annotations

from fastapi import Request

APPEARANCE_PLACEHOLDER = '<!--{{APPEARANCE}}-->'

APPEARANCE_PATH = '/store-appearance.css'

#: 只服务首页的样式表插入点。
#:
#: `store-home.css`（1744 行 / 压缩后约 28 KB）里 88% 的选择器都在 `hm-` 命名空间下，
#: 且只被 `features/storefront/home/` 使用；其余路由（商品、商品详情、账号、后台、初始化）
#: 一个都用不到。原先它写在 `index.html` 的 `data-defer-style` 清单里，每页都要付这 28 KB。
#:
#: 这里改为按**请求路径**决定是否输出：只有首页把那张 `<link>` 吐出来，其余路径整体省掉。
#: 保留原有的 `media="print" + data-defer-style` 形态 —— 首页的揭幕时序（等全部到位后
#: 一帧内切 all）完全不变，不会重新出现「先无样式再跳一下」。
ROUTE_STYLES_PLACEHOLDER = '<!--{{ROUTE_STYLES}}-->'

#: 首页需要的那张表：延迟加载形态 + 无 JS 时的同步兜底。
#:
#: `<noscript>` 必须跟着一起输出 —— 没有 JS 时没人把 `media` 切回 `all`，
#: 只留 `media="print"` 那张等于「首页完全无样式」。两条都由服务端按路径决定，
#: 非首页时一并省掉。
HOME_ROUTE_STYLES = (
    '<link rel="stylesheet" href="/store-static/store-home.css" media="print" data-defer-style>'
    '<noscript><link rel="stylesheet" href="/store-static/store-home.css"></noscript>'
)

#: 需要这张表的路径。首页是唯一消费者；`/index.html` 视为同一页。
HOME_ROUTE_PATHS = frozenset({'/', '/index.html'})

#: 外壳上写登录态用的属性。渲染这一页时服务端已经解过会话，直接把结论交给前端，
#: 前端挂载时就不必再打一发注定 401 的 ``/store/v1/auth/me`` 探针。
AUTH_STATE_ATTR = 'data-auth'

HTML_OPEN_TAG = '<html lang="zh-CN">'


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
    return text.replace(
        HTML_OPEN_TAG,
        f'<html lang="zh-CN" {AUTH_STATE_ATTR}="{state}">',
        1,
    )


def inject_scene(text: str, request: Request, *, session=None) -> str:
    """把 ``text`` 里的配色插入点换成实际的 ``<link>``。

    样式表是稳定 URL：不再带 ``?v=`` 版本戳，改由响应的 ``no-cache`` + ``ETag`` 回源校验。
    """
    del session, request
    if APPEARANCE_PLACEHOLDER not in text:
        raise RuntimeError(
            '模板缺少 ' + APPEARANCE_PLACEHOLDER + ' 占位符，页面不会跟随站点配色'
        )
    return text.replace(
        APPEARANCE_PLACEHOLDER,
        f'<link rel="stylesheet" href="{APPEARANCE_PATH}">',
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
    return text.replace(ROUTE_STYLES_PLACEHOLDER, styles)

