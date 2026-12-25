"""HA 连接目标的基础工具：基地址归一化 / WebSocket 端点推导 / 代理绕过判定。

从 ``client.py`` 拆出的叶子模块：这些函数只依赖 URL 与 ``HAClientError``，
不依赖 ``HAClient`` 本身，独立成文件后 ``client.py`` 只保留客户端职责。
"""

from __future__ import annotations

from ipaddress import ip_address
from urllib.parse import urlparse, urlunparse

from .exceptions import HAClientError
from .....platform.home_assistant import errors as ha_errors


def normalize_base_url(value: str) -> str:
    """归一化 HA 基地址并阻断不可用写法。

    去首尾空白与末尾斜杠；拒绝含空白字符、反斜杠或端口不在 1..65535 的写法；必须是
    http/https 且带主机名；不接受账号密码、查询串与锚点 —— 这些一旦混进基地址，
    后续拼接会静默指向别处。
    """
    candidate = value.strip().rstrip("/")
    try:
        parsed = urlparse(candidate)
        port = parsed.port
    except ValueError as error:
        raw = "地址或端口格式不正确；IPv6 地址请放在方括号内。"
        raise HAClientError(raw) from error
    if any(c.isspace() for c in candidate) or "\\" in candidate or (port is not None and not 1 <= port <= 65535):
        raise HAClientError(ha_errors.address_invalid_port())
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise HAClientError(ha_errors.address_not_url())
    if parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise HAClientError(ha_errors.address_has_credentials())
    path = parsed.path.rstrip("/")
    return urlunparse((parsed.scheme, parsed.netloc, path, "", "", ""))


def websocket_url(base_url: str) -> str:
    """由 REST 基地址推出 WebSocket 端点：同主机端口，协议换 ws/wss，路径加 ``/api/websocket``。"""
    parsed = urlparse(base_url)
    scheme = "wss" if parsed.scheme == "https" else "ws"
    path = f"{parsed.path.rstrip('/')}/api/websocket"
    return urlunparse((scheme, parsed.netloc, path, "", "", ""))


def is_ipv6_literal(base_url: str) -> bool:
    """返回该 URL 是否直接指向 IPv6 地址。

    IPv6 字面量无法通过本地部署常用的仅 IPv4 代理访问，
    因此这些目标必须绕过环境代理。
    """
    hostname = urlparse(base_url).hostname
    if not hostname:
        return False
    try:
        return ip_address(hostname).version == 6
    except ValueError:
        return False


def bypass_environment_proxy(base_url: str) -> bool:
    """本机/局域网 HA 应绕过环境代理直连。

    公网代理（常见 socks5）到不了内网，websockets 还会因 socks 探测抛 ImportError；
    IPv6 字面量同样走不通仅 IPv4 的代理。
    """
    hostname = urlparse(base_url).hostname
    if not hostname:
        return False
    if is_ipv6_literal(base_url):
        return True
    if hostname.lower() == "localhost" or hostname.lower().endswith((".local", ".lan")):
        return True
    try:
        address = ip_address(hostname)
    except ValueError:
        return False
    return address.is_private or address.is_loopback or address.is_link_local