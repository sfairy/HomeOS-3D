"""反代上游的自签证书主机判定（WebSocket 与 HTTP 反代共用）。"""
from __future__ import annotations

import os
from urllib.parse import urlsplit

#: 显式信任「自签证书上游」的主机列表（逗号分隔，``host[:port]``）。默认**校验证书**：局域网 MITM（ARP/DNS 投毒、被控交换机或恶意容器）可以冒充go2rtc / 内嵌服务，而反代会转发非 HomeOS 的 Cookie 与请求体。
INSECURE_TLS_HOSTS_ENV = "HOMEOS_INSECURE_TLS_HOSTS"


def insecure_tls_hosts() -> set[str]:
    raw = os.getenv(INSECURE_TLS_HOSTS_ENV, "")
    return {item.strip().lower() for item in raw.split(",") if item.strip()}


def upstream_host(url: str) -> str:
    """``wss://host:port/path`` → ``host:port``（无端口时用 scheme 默认端口）。"""
    parsed = urlsplit(url)
    host = (parsed.hostname or "").lower().strip("[]")
    if not host:
        return ""
    port = parsed.port
    if port is None:
        port = 443 if parsed.scheme in {"https", "wss"} else 80
    return f"{host}:{port}"


def insecure_tls_allowed(url: str) -> bool:
    """目标是否被显式列为「自签证书」：支持 ``host:port`` 与裸 ``host``（裸 host 覆盖任意端口）。"""
    host = upstream_host(url)
    if not host:
        return False
    allowed = insecure_tls_hosts()
    bare = host.rsplit(":", 1)[0]
    return host in allowed or bare in allowed


def is_insecure_tls_target(url: str) -> bool:
    """该上游是否被显式列为「自签证书」目标（``HOMEOS_INSECURE_TLS_HOSTS``）。"""
    return insecure_tls_allowed(url)


__all__ = [
    "INSECURE_TLS_HOSTS_ENV",
    "insecure_tls_allowed",
    "insecure_tls_hosts",
    "is_insecure_tls_target",
    "upstream_host",
]
