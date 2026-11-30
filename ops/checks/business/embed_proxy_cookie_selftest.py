#!/usr/bin/env python3
"""内嵌网页反代的 Cookie 剥离与 HTML CSP 自检。

两条边界：

1. **Cookie**：HomeOS 自身的会话 / CSRF / 上报令牌绝不能转发给被反代的内嵌站。
   早期实现是硬编码黑名单，漏了 ``homeos_cprt``（客户端电量上报令牌），
   而且 ``auth_token`` / ``csrf_token`` 改名部署后整个黑名单失效 —— 会话令牌会原样
   出现在上游请求头里。现在额外接受部署配置里的 cookie 名。

2. **CSP**：内嵌反代的 HTML 必须①允许本应用同源嵌入（否则功能不可用），
   ②落在独立 opaque origin（``sandbox`` 且不含 ``allow-same-origin``）——
   否则被嵌入的第三方页面可以摘掉 sandbox 并访问 ``window.parent``。
"""

from __future__ import annotations

from _selftest_support import check, ensure_repo_on_path, report

ensure_repo_on_path()

from starlette.responses import Response

from homeos.backend.src.bootstrap import studio_shell
from homeos.backend.src.platform.core.http.embed_proxy_util import strip_homeos_cookies


def test_private_cookies_stripped() -> None:
    header = "auth_token=a; csrf_token=b; homeos_cprt=c; embed_ctx__x=1; site=s1"
    stripped = strip_homeos_cookies(header)
    check('会话 cookie 被剥离', stripped is not None and 'auth_token' not in stripped)
    check('CSRF cookie 被剥离', stripped is not None and 'csrf_token' not in stripped)
    check('上报令牌被剥离', stripped is not None and 'homeos_cprt' not in stripped)
    check('内嵌上下文 cookie 被剥离', stripped is not None and 'embed_ctx__' not in stripped)
    check('内嵌站自己的 cookie 保留', stripped == 'site=s1')


def test_renamed_cookies_stripped() -> None:
    """部署把 cookie 改名后，靠 extra_private 仍能剥离。"""
    stripped = strip_homeos_cookies('renamed_sess=x; site=y', extra_private=('renamed_sess', ''))
    check('改名会话 cookie 被剥离', stripped == 'site=y')
    # 空字符串不该被当成"要剥离的 cookie 名"，也不该误伤
    check('空 extra_private 不误伤', strip_homeos_cookies('site=y', extra_private=('',)) == 'site=y')


def test_empty_header() -> None:
    check('空头返回 None', strip_homeos_cookies(None) is None and strip_homeos_cookies('') is None)
    check('全部被剥离时返回 None', strip_homeos_cookies('auth_token=a') is None)


def test_embed_html_csp() -> None:
    html = Response(status_code=200, headers={'content-type': 'text/html; charset=utf-8'})
    csp = studio_shell._csp_header('/api/v1/embed-proxy/abc/', None, html)
    check('HTML 允许同源嵌入', "frame-ancestors 'self'" in csp)
    check('HTML 强制 sandbox', 'sandbox' in csp)
    check('HTML 不带 allow-same-origin', 'allow-same-origin' not in csp)

    # 非 HTML 响应不该套这个宽松策略
    png = Response(status_code=200, headers={'content-type': 'image/png'})
    image_csp = studio_shell._csp_header('/api/v1/embed-proxy/abc/a.png', None, png)
    check('非 HTML 仍是 frame-ancestors none', "frame-ancestors 'none'" in image_csp)


def _request_with_settings(embed_origin: str = '', app_base_url: str = ''):
    from types import SimpleNamespace

    settings = SimpleNamespace(embed_origin=embed_origin, app_base_url=app_base_url)
    return SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(settings=settings)))


def test_embed_origin_ancestors() -> None:
    """PR-28：配置独立源后，主应用仍必须被允许嵌入这个子域页面。

    否则「把内嵌站搬到 embed.<域名>」这一步会直接把功能做死 —— 子域页面回
    ``frame-ancestors 'self'``，而它自己是 ``embed.<域名>``，主应用在另一个源上，
    浏览器一律拒绝渲染，且报错只在控制台，用户只看到白屏。
    """
    html = Response(status_code=200, headers={'content-type': 'text/html; charset=utf-8'})
    path = '/api/v1/embed-proxy/abc/'

    # 未配置独立源：只有 'self'，不得出现通配
    plain = studio_shell._csp_header(path, _request_with_settings(), html)
    check('未配置独立源只允许 self', "frame-ancestors 'self';" in plain)
    check('未配置独立源不含通配', 'frame-ancestors *' not in plain and "'self' *" not in plain)

    # 配置了独立源：self + 独立源 + 主应用源
    scoped = studio_shell._csp_header(
        path, _request_with_settings('https://embed.home.test/', 'https://home.test'), html
    )
    check('独立源被加入 frame-ancestors', 'https://embed.home.test' in scoped)
    check('主应用源被加入 frame-ancestors', 'https://home.test' in scoped)
    check('独立源不带尾斜杠', 'https://embed.home.test/' not in scoped)
    check('仍不含通配', 'frame-ancestors *' not in scoped)
    check('独立源下仍强制 sandbox', 'sandbox allow-scripts' in scoped and 'allow-same-origin' not in scoped)

    # 只配独立源、没配主应用源：也能工作（浏览器同源兜底由 self 承担）
    only_embed = studio_shell._csp_header(path, _request_with_settings('https://embed.home.test'), html)
    check('缺 app_base_url 时不产生空 token', 'fram e' not in only_embed and only_embed.count('frame-ancestors') == 1)
    check('缺 app_base_url 时保留 self', "frame-ancestors 'self' https://embed.home.test;" in only_embed)


def test_embed_origin_requires_shared_cookie_domain() -> None:
    """PR-28 的致命配对：独立源离开 ``COOKIE_DOMAIN`` 就是白屏。

    反代路由 ``/api/v1/embed-proxy/*`` 挂的是 ``require_user``。iframe 换到子域后，
    host-only 的会话 Cookie 不会被发送到子域 -> 每个子资源 401 -> 页面白屏，而且
    日志里只有一片 401，看不出根因。所以配置自洽性必须在启动时喊出来。
    """
    from homeos.backend.src.platform.core.http.embed_proxy_util import embed_origin_problem

    check('未启用独立源时不报警', embed_origin_problem('', '') is None)
    check('未启用独立源且无 cookie 域也不报警', embed_origin_problem('', '.home.test') is None)

    no_domain = embed_origin_problem('https://embed.home.test', '')
    check('启用独立源但缺 cookie 域会报警', no_domain is not None)
    check('报警文案点明会 401 / 白屏', '401' in (no_domain or '') and '白屏' in (no_domain or ''))
    check('报警文案给出可照抄的域', '.home.test' in (no_domain or ''))

    check('域覆盖独立源时通过', embed_origin_problem('https://embed.home.test', '.home.test') is None)
    check('域与主机同名时通过', embed_origin_problem('https://home.test', '.home.test') is None)
    check('域不带前导点也通过', embed_origin_problem('https://embed.home.test', 'home.test') is None)

    out_of_scope = embed_origin_problem('https://embed.other.test', '.home.test')
    check('域不覆盖独立源时报警', out_of_scope is not None)
    check('越界报警点明主机与域', 'embed.other.test' in (out_of_scope or '') and '.home.test' in (out_of_scope or ''))

    check('非法地址被拒', embed_origin_problem('not-a-url', '.home.test') is not None)
    check('ftp 协议被拒', embed_origin_problem('ftp://embed.home.test', '.home.test') is not None)
    check('尾斜杠不影响判定', embed_origin_problem('https://embed.home.test/', '.home.test') is None)


def test_cookie_domain_is_optional() -> None:
    """默认部署（不设 COOKIE_DOMAIN）必须保持 host-only，行为一字不改。"""
    from types import SimpleNamespace

    from homeos.backend.src.config import load_settings

    defaults = load_settings()
    check('默认无 cookie 域', defaults.cookie_domain == '')
    check('默认无独立源', defaults.embed_origin == '')
    # 空串必须映射成 None：``domain=''`` 在 Starlette 里会写出一个 ``Domain=`` 属性，
    # 部分浏览器会因此拒收整个 Cookie。
    check('空串归一为 None', (getattr(SimpleNamespace(cookie_domain=''), 'cookie_domain', '') or None) is None)


def test_public_config_exposes_embed_origin() -> None:
    """``/public/config`` 必须把独立源下发给前端，否则 iframe 永远走同源反代。

    同时钉住「未配置时字段存在且为空串」：前端用 ``''`` 判断「不启用」，
    字段缺失会让 ``undefined`` 混进字符串拼接 —— ``${undefined}/api/...``
    这类畸形地址在开发环境被 CSP 拦掉，看起来又像「内嵌功能坏了」。
    """
    import asyncio
    from types import SimpleNamespace

    from homeos.backend.src.api import public_config as public_config_module

    async def call(embed_origin: str) -> dict:
        settings = SimpleNamespace(embed_origin=embed_origin)
        request = SimpleNamespace(
            app=SimpleNamespace(
                state=SimpleNamespace(settings=settings, store_base_url_resolver=None),
            )
        )
        return await public_config_module.public_config(request)

    disabled = asyncio.run(call(''))
    check('未配置时字段存在', 'embedOrigin' in disabled)
    check('未配置时为空串', disabled['embedOrigin'] == '')

    enabled = asyncio.run(call('https://embed.home.test'))
    check('配置后原样下发', enabled['embedOrigin'] == 'https://embed.home.test')
    check('商店地址字段未被挤掉', 'storeUrl' in enabled)


def main() -> int:
    test_private_cookies_stripped()
    test_renamed_cookies_stripped()
    test_empty_header()
    test_embed_html_csp()
    test_embed_origin_ancestors()
    test_embed_origin_requires_shared_cookie_domain()
    test_cookie_domain_is_optional()
    test_public_config_exposes_embed_origin()
    report('内嵌网页反代 Cookie 与 CSP')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
