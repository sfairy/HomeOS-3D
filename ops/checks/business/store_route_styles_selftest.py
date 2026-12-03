#!/usr/bin/env python3
"""商店页面外壳自检：首页专属样式按路径注入，其余路径一行都不输出。

为什么需要它：`store-home.css`（约 28 KB）只被首页使用，为了省掉其余路由的这笔传输，
它从 `index.html` 的 `data-defer-style` 清单挪到了服务端按路径注入
（`<!--{{ROUTE_STYLES}}-->`）。这条改动有三个**都不会让构建失败**的失效方式：

1. 非首页也吐这张表 —— 传输量回到改造前，没有任何报错；
2. 首页漏吐 `<noscript>` 兜底 —— 关掉 JS 时首页只有 `media="print"` 那张表，
   等于整页无样式（屏幕上是裸 HTML），只有在禁用 JS 的浏览器里才能看见；
3. 模板里没有占位符时抛 500 —— 「代码先上、产物后到」的滚动更新会把首页直接打挂。

以上三条都只在特定条件下才暴露，因此在源码层断言：首页拿到完整的两个节点、其余路径
为空串、占位符缺失时原样返回且行数不变。

用法：
    node ops/lib/py.mjs ops/checks/business/store_route_styles_selftest.py
"""

from __future__ import annotations

import sys
from dataclasses import dataclass

from _selftest_support import ROOT, check, report

# 商店后端的包根是 `homeos-store/backend`（内部一律 `from ..api.xxx`），与主应用的
# `homeos.backend.src` 是两套独立包 —— 与 `store_setup_guard_selftest` 同一套加路径方式。
_STORE_BACKEND = ROOT / 'homeos-store' / 'backend'
if str(_STORE_BACKEND) not in sys.path:
    sys.path.insert(0, str(_STORE_BACKEND))

from src.api.page_shell import (
    HOME_ROUTE_PATHS,
    HOME_ROUTE_STYLES,
    ROUTE_STYLES_PLACEHOLDER,
    inject_route_styles,
)

#: 与构建产物同形的模板片段：占位符所在位置就是注入点。
TEMPLATE = (
    '<link rel="stylesheet" href="/store-static/store.css" media="print" data-defer-style>\n'
    + ROUTE_STYLES_PLACEHOLDER
    + '\n<link rel="stylesheet" href="/src/styles/touch-a11y.css">\n'
)


@dataclass
class FakeUrl:
    path: str


@dataclass
class FakeRequest:
    """`inject_route_styles` 只读 `request.url.path`，给一个同形的最小替身。"""

    url: FakeUrl


def request_for(path: str) -> FakeRequest:
    return FakeRequest(url=FakeUrl(path=path))


def line_of(text: str, needle: str) -> int:
    """``needle`` 首次出现的行号（1 起），找不到返回 0。"""
    for index, line in enumerate(text.splitlines(), start=1):
        if needle in line:
            return index
    return 0


def test_home_route_gets_styles() -> None:
    home = inject_route_styles(TEMPLATE, request_for('/'))
    check("首页注入延迟加载的 store-home.css", 'href="/store-static/store-home.css"' in home)
    check(
        "首页保留 media=print + data-defer-style 形态",
        'href="/store-static/store-home.css" media="print" data-defer-style' in home,
    )
    check(
        "首页同时输出 noscript 兜底",
        '<noscript><link rel="stylesheet" href="/store-static/store-home.css"></noscript>' in home,
    )
    check("首页占位符已被替换", ROUTE_STYLES_PLACEHOLDER not in home)
    store_line = line_of(home, '/store-static/store.css')
    home_line = line_of(home, '/store-static/store-home.css')
    check("store-home.css 排在 store.css 之后", 0 < store_line < home_line, f"{store_line} → {home_line}")
    # 注入点必须仍在 touch-a11y 之前：焦点环 / 44px 目标基线要压过业务样式。
    check("注入内容仍在无障碍基线之前", home_line < line_of(home, 'touch-a11y.css'))

    check("/index.html 与首页同待遇", 'store-home.css' in inject_route_styles(TEMPLATE, request_for('/index.html')))
    check("首页路径集合就是这两条", frozenset({'/', '/index.html'}) == HOME_ROUTE_PATHS, str(HOME_ROUTE_PATHS))


def test_other_routes_get_nothing() -> None:
    for path in ('/catalog', '/catalog/item-1', '/account/orders', '/admin/diagnostics', '/setup', '/user/authentication'):
        rendered = inject_route_styles(TEMPLATE, request_for(path))
        check(f"{path} 不输出 store-home.css", 'store-home.css' not in rendered)
        check(f"{path} 不含空 noscript 残渣", '<noscript></noscript>' not in rendered)
        check(f"{path} 占位符已被消费", ROUTE_STYLES_PLACEHOLDER not in rendered)
        # 替换成空串而不是删掉整行：模板行数不变，后续按行定位的断言不会错位。
        check(f"{path} 替换前后行数一致", len(rendered.splitlines()) == len(TEMPLATE.splitlines()))


def test_missing_placeholder_degrades() -> None:
    # 旧产物（dist 里还是改造前的模板）：没有占位符时不能抛，否则「代码先上、产物后到」会打挂首页。
    legacy = '<link rel="stylesheet" href="/store-static/store-home.css" media="print" data-defer-style>\n'
    check("缺占位符时原样返回", inject_route_styles(legacy, request_for('/')) == legacy)
    check("缺占位符时非首页也原样返回", inject_route_styles(legacy, request_for('/admin')) == legacy)


def test_home_styles_shape() -> None:
    # 两条节点都指向同一张表：少一条就有「无 JS 时首页无样式」或「延迟加载失效」的退化。
    check("HOME_ROUTE_STYLES 引用 store-home.css", '/store-static/store-home.css' in HOME_ROUTE_STYLES)
    check("HOME_ROUTE_STYLES 含 noscript 兜底", HOME_ROUTE_STYLES.count('<noscript>') == 1)
    check("HOME_ROUTE_STYLES 只声明一次 link", HOME_ROUTE_STYLES.count('<link') == 2, HOME_ROUTE_STYLES)


def test_dev_server_injects_same_markup() -> None:
    """dev（Vite 直出）必须与后端注入同一份标记。

    回归背景：dev 走 Vite，不经过 `page_shell` 渲染，`<!--{{ROUTE_STYLES}}-->` 保留成
    空注释 —— 非首页都正常，**唯独首页**丢掉 hero/布局样式（屏幕上「内容都在、排版没了」）。
    修法是在 `vite.config.ts` 加一个 serve-only 插件补做这次替换；这里断言两处标记
    与占位符**逐字一致**，避免改了一边漏了另一边。

    另外必须钉住 `apply: "serve"`：构建产物里的占位符要留到运行时由后端按路由替换，
    若构建期就注入，dist 的外壳会永久带上这张表，所有路由白付 28 KB。
    """
    vite_config = (ROOT / 'homeos-store' / 'frontend' / 'vite.config.ts').read_text(encoding='utf-8')
    check("vite dev 注入占位符一致", ROUTE_STYLES_PLACEHOLDER in vite_config)
    # 逐字比对两个片段（Python 常量就是它们拼起来的）。
    for fragment in (
        '<link rel="stylesheet" href="/store-static/store-home.css" media="print" data-defer-style>',
        '<noscript><link rel="stylesheet" href="/store-static/store-home.css"></noscript>',
    ):
        check(f"vite dev 注入片段一致：{fragment[:42]}…", fragment in vite_config)
    check("vite dev 插件是 serve-only", 'apply: "serve"' in vite_config)
    check("vite dev 插件已登记", 'devRouteStylesPlugin()' in vite_config)
    # 用真实请求路径判断（SPA 回退下 ctx.path 恒为 /index.html）。
    check("vite dev 按 originalUrl 判断路由", 'originalUrl' in vite_config)


def main() -> int:
    test_home_route_gets_styles()
    test_other_routes_get_nothing()
    test_missing_placeholder_degrades()
    test_home_styles_shape()
    test_dev_server_injects_same_markup()
    report("商店页面外壳（路由样式注入）")
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
