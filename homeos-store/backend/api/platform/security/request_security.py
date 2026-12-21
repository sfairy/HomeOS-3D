"""请求来源解析与同源校验（真实客户端 IP / HTTPS 判定 / CSRF 同源闸门）。"""
from __future__ import annotations

import ipaddress
import secrets
from urllib.parse import urlsplit

from fastapi import Request

from shared_python.contracts.client_ip import (
    ClientAddress,
    parse_trusted_proxies,
    resolve_client_address,
)
from shared_python.contracts.client_ip import (
    normalize_ip as _normalize_ip,
)
from shared_python.http.request_scheme import resolve_request_scheme

FORWARDED_HEADERS = ("x-forwarded-for", "x-forwarded-proto", "x-real-ip", "forwarded")

__all__ = [
    "FORWARDED_HEADERS",
    "ClientAddress",
    "actual_request_scheme",
    "browser_trustworthy_origin",
    "cookie_secure_mode",
    "error_page_html",
    "expected_request_scheme",
    "forwarded_headers_present",
    "hsts_eligible_host",
    "new_csp_nonce",
    "parse_trusted_proxies",
    "request_is_https",
    "request_origin",
    "resolve_client_ip",
    "same_origin_request",
    "secure_cookies_required",
]

#: 会被浏览器当作「潜在可信来源」的主机名。回环 IP 按地址判，见 :func:`browser_trustworthy_origin`。
TRUSTWORTHY_HOST_NAMES = frozenset({"localhost"})


def _peer_host(request: Request) -> str:
    """TCP 对端地址（规范化、小写）；拿不到时返回空串。"""
    client = getattr(request, "client", None)
    raw = str(getattr(client, "host", "") or "").strip()
    return _normalize_ip(raw) or raw.lower()


def _settings(request: Request):
    """取出应用配置；测试里可能用 SimpleNamespace 造请求，因此用 getattr 兜底。"""
    return getattr(getattr(getattr(request, "app", None), "state", None), "settings", None)


def resolve_client_ip(request: Request) -> ClientAddress:
    """解析本次请求的真实来源地址。

    判定逻辑的真源在 ``shared_python.contracts.client_ip.resolve_client_address``，与主应用共用同一份实现。
    本函数只做 ``Request`` → 纯函数入参的映射。
    """
    settings = _settings(request)
    return resolve_client_address(
        peer=_peer_host(request),
        trusted_proxies=tuple(getattr(settings, "trusted_proxies", ()) or ()),
        forwarded_for=request.headers.get("x-forwarded-for", ""),
        real_ip=request.headers.get("x-real-ip", ""),
    )


def secure_cookies_required(request: Request) -> bool:
    """本次请求是否必须给 Cookie 加 ``Secure`` —— 判据是**这一次请求**走的哪一层。

    双入口部署（公网穿透 + 内网直连）里，浏览器会用两条路同时访问同一个商店。
    不能按部署形态一刀切，必须按请求判定，否则会出现「明文入口丢弃 Secure Cookie」
    或「公网入口不带 Secure」的安全问题。

    ``STORE_COOKIE_SECURE`` 仍可覆盖：``auto`` 按请求判，``true`` 恒带，``false`` 恒不带。
    """
    mode = cookie_secure_mode(request)
    if mode == "true":
        return True
    if mode == "false":
        return False
    return request_is_https(request)


def cookie_secure_mode(request: Request) -> str:
    """``STORE_COOKIE_SECURE`` 的三态值（``auto`` / ``true`` / ``false``，未知值按 auto）。"""
    settings = _settings(request)
    mode = str(getattr(settings, "cookie_secure_mode", "") or "").strip().lower()
    if mode in {"true", "false"}:
        return mode
    return "auto"


def request_is_https(request: Request) -> bool:
    """本次请求是不是**真的**走 HTTPS（``STORE_COOKIE_SECURE=auto`` 时 Cookie 的判据）。"""
    return actual_request_scheme(request) == "https"


def _origin_from_referer(referer: str) -> str:
    """从 Referer 里取出 scheme://host；非法或为空时返回空串。"""
    parsed = urlsplit(referer)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        return ""
    return f"{parsed.scheme}://{parsed.netloc}"


def request_origin(request: Request) -> str:
    """本商店**对调用方而言**的访问来源 ``scheme://host``；判不出来时返回空串。

    取值顺序：1) 显式配置的 ``STORE_BASE_URL``；2) 回显请求里的 scheme + ``Host``。
    注意它回显的是**调用方给的 Host**，不要直接用于安全判据。
    """
    settings = _settings(request)
    explicit = str(getattr(settings, "base_url", "") or "").strip().rstrip("/")
    if explicit:
        return explicit
    host = request.headers.get("host", "").strip()
    if not host:
        return ""
    return f"{expected_request_scheme(request)}://{host}"


def actual_request_scheme(request: Request) -> str:
    """**客户端实际用的** scheme：可信代理报的 ``X-Forwarded-Proto`` 优先，否则看请求自身。

    判据真源在 ``shared_python.http.request_scheme``，本函数只做 ``Request`` → 纯函数入参的映射。
    """
    return resolve_request_scheme(request, via_proxy=resolve_client_ip(request).via_proxy)


def browser_trustworthy_origin(request: Request) -> bool:
    """浏览器是否会把本次响应当作「潜在可信来源」。

    用来决定哪些安全头（目前只有 COOP）值得发：明文访问局域网地址时浏览器会忽略该头。
    """
    if actual_request_scheme(request) == "https":
        return True
    host = (request.url.hostname or "").strip().lower()
    if not host:
        return False
    if host in TRUSTWORTHY_HOST_NAMES:
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def expected_request_scheme(request: Request) -> str:
    """本商店**应当**以哪个 scheme 被访问。

    只有显式配了 ``STORE_BASE_URL`` 时才按它钉死。没配时退回实际请求的 scheme。
    """
    settings = _settings(request)
    declared = str(getattr(settings, "base_url", "") or "").strip().lower()
    for scheme in ("https", "http"):
        if declared.startswith(f"{scheme}://"):
            return scheme
    return actual_request_scheme(request)


def _origin_allowed(request: Request, origin: str) -> bool:
    """给定一个 ``scheme://host`` 形态的来源，判断它是否属于本商店。"""
    parsed = urlsplit(origin)
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.netloc
        or parsed.username is not None
        or parsed.password is not None
        or parsed.path not in {"", "/"}
        or parsed.query
        or parsed.fragment
    ):
        return False
    allowed = set()
    host = request.headers.get("host", "").strip().lower()
    if host:
        # 声明口径 + 客户端实际用的 scheme 都收：同一 host 下不放宽跨站。
        allowed.add(f"{expected_request_scheme(request)}://{host}")
        allowed.add(f"{actual_request_scheme(request)}://{host}")
    settings = _settings(request)
    base_origin = _origin_from_referer(str(getattr(settings, "public_base_url", "") or "").strip())
    if base_origin:
        allowed.add(base_origin.lower())
    return f"{parsed.scheme}://{parsed.netloc}".lower() in allowed


def same_origin_request(request: Request) -> bool:
    """改状态的请求是否来自本商店（CSRF 第二道闸）。

    Cookie 会话写操作必须带 Origin 或 Referer；无 Cookie 的服务端回调走豁免路径。
    """
    origin = request.headers.get("origin", "").strip()
    if origin:
        return _origin_allowed(request, origin)
    referer = request.headers.get("referer", "").strip()
    if referer:
        referer_origin = _origin_from_referer(referer)
        return bool(referer_origin) and _origin_allowed(request, referer_origin)
    return not bool(request.cookies)


def _accept_quality(accept: str, target: str) -> float:
    """``Accept`` 头里某一种媒体类型的 q 值；没有提到它则返回 ``-1``。"""
    best = -1.0
    for item in accept.split(","):
        media, _, params = item.partition(";")
        if media.strip().lower() != target:
            continue
        quality = 1.0
        for param in params.split(";"):
            key, _, value = param.partition("=")
            if key.strip().lower() != "q":
                continue
            try:
                quality = float(value.strip())
            except ValueError:
                quality = 1.0
        best = max(best, quality)
    return best


def prefers_html(request: Request) -> bool:
    """调用方是否**明确**更想要 HTML（用于 500 该回页面还是回 JSON）。"""
    accept = request.headers.get("accept", "").strip()
    if not accept:
        return False
    html_quality = _accept_quality(accept, "text/html")
    if html_quality < 0:
        return False
    return html_quality > _accept_quality(accept, "application/json")


def error_page_html() -> str:
    """500 页面。**不含**任何异常细节与外部资源。"""
    return """<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>服务暂时不可用</title>
<style>
/* 独立错误页调色板（**刻意不引 --hos-* / --hb-***）：
   内联样式，字体走系统栈，不依赖任何外部资源。
   浅底 = 暗色主题中的异常信号，不与正常页面混淆。
   对比度均达标（正文 8.05:1、标题 14.6:1、按钮 14.6:1）。 */
:root {
  --err-page-bg: #f4f5f7;
  --err-card-bg: #fff;
  --err-card-line: #e3e6ec;
  --err-ink: #1f2430;
  --err-ink-soft: #4b5361;
  --err-on-ink: #fff;
}
body { margin: 0; padding: 64px 20px; background: var(--err-page-bg); color: var(--err-ink);
       font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', sans-serif; }
main { max-width: 480px; margin: 0 auto; padding: 28px 32px; background: var(--err-card-bg);
       border: 1px solid var(--err-card-line); border-radius: 12px; }
h1 { margin: 0 0 12px; font-size: 19px; }
p { margin: 0 0 20px; font-size: 14px; line-height: 1.7; color: var(--err-ink-soft); }
a { display: inline-block; padding: 9px 18px; background: var(--err-ink); color: var(--err-on-ink);
    border-radius: 8px; font-size: 14px; text-decoration: none; }
</style>
</head>
<body>
<main>
  <h1>服务暂时不可用</h1>
  <p>服务器处理这个请求时出错了。请稍后重试；如果一直这样，请把发生时间和操作步骤发给客服。</p>
  <a href="/">返回首页</a>
</main>
</body>
</html>
"""


def forwarded_headers_present(request: Request) -> bool:
    """请求里是否带了转发头（用于提示「你前面有代理，但没配可信代理」）。"""
    return any(request.headers.get(name) for name in FORWARDED_HEADERS)


CSP_NONCE_PLACEHOLDER = "{{NONCE}}"


def new_csp_nonce() -> str:
    """生成一次性 CSP nonce。"""
    return secrets.token_urlsafe(16)


def csp_header(nonce: str) -> str:
    """构造商店的 Content-Security-Policy。"""
    script_src = f"'self' 'nonce-{nonce}'" if nonce else "'self'"
    return "; ".join(
        (
            "default-src 'self'",
            f"script-src {script_src}",
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' data:",
            "font-src 'self'",
            "connect-src 'self'",
            "object-src 'none'",
            "base-uri 'self'",
            "form-action 'self'",
            "frame-ancestors 'none'",
        )
    )


#: 局域网 / 本机专用后缀：这些名字下同一台机器对外只提供明文 8802（商店没有 HTTPS 端口），给它们发 HSTS 会把 http://name:8802 也一并升级到 https，而那个端口没有 TLS。
LAN_HOST_SUFFIXES = (".local", ".localhost", ".localdomain", ".lan", ".home", ".internal")


def hsts_eligible_host(request: Request) -> bool:
    """是否值得给这个主机发 ``Strict-Transport-Security``。

    只给**公网 FQDN** 发。内网 IP 字面量与 ``*.local`` 这类名字要排除。
    """
    host = (request.url.hostname or "").strip().lower()
    if not host or "." not in host:
        return False
    try:
        ipaddress.ip_address(host)
        return False
    except ValueError:
        pass
    return not host.endswith(LAN_HOST_SUFFIXES)


def security_headers(request: Request) -> dict[str, str]:
    """商店所有响应统一加的安全头。

    除 COOP 外都与来源可信与否无关，所以只有 COOP 需要按 :func:`browser_trustworthy_origin` 判断。
    """
    nonce = str(getattr(request.state, "csp_nonce", "") or "")
    headers = {
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "strict-origin-when-cross-origin",
        "Content-Security-Policy": csp_header(nonce),
        "X-Frame-Options": "DENY",
        "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
    }
    if browser_trustworthy_origin(request):
        headers["Cross-Origin-Opener-Policy"] = "same-origin"
    if secure_cookies_required(request) and hsts_eligible_host(request):
        headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"
    return headers


def render_template(text: str, request: Request) -> str:
    """把模板里的 CSP nonce 占位符替换成本次请求的 nonce。"""
    nonce = str(getattr(request.state, "csp_nonce", "") or "")
    if not nonce or CSP_NONCE_PLACEHOLDER not in text:
        return text
    return text.replace(CSP_NONCE_PLACEHOLDER, nonce)
