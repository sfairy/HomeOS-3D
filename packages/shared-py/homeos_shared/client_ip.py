from __future__ import annotations

import ipaddress
from dataclasses import dataclass
from functools import lru_cache

__all__ = [
    "ClientAddress",
    "forwarded_chain",
    "is_trusted",
    "normalize_ip",
    "parse_trusted_proxies",
    "resolve_client_address",
]


@dataclass(frozen=True)
class ClientAddress:
    """一次请求的来源地址判定结果。"""

    #: 判定出的客户端地址（规范化形式）；无法判定时为空串。
    ip: str
    #: 该地址是否可用于**按客户端**分桶。``False`` 表示调用方应使用全局桶。
    per_client: bool
    #: 是否经由可信代理解析得到（决定 ``X-Forwarded-Proto`` 这类头是否可采信）。
    via_proxy: bool


@lru_cache(maxsize=32)
def parse_trusted_proxies(values: tuple[str, ...]) -> tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...]:
    """把可信代理配置（IP 或 CIDR，逗号分隔后逐项的元组）解析成网段元组。

    非法项**抛错**而不是跳过：一个写错的网段会让「可信代理」静默变成空集，
    于是真实客户端 IP 全部退化成对端地址 —— 这是安全侧失效，必须显式失败。

    ``lru_cache`` 的键是元组，调用方（两个后端）从配置里取出的就是元组，逐请求调用无开销。
    """
    networks = []
    for raw in values:
        candidate = (raw or "").strip()
        if not candidate:
            continue
        try:
            networks.append(ipaddress.ip_network(candidate, strict=False))
        except ValueError as error:
            raise ValueError(
                f"可信代理配置里的 {candidate!r} 不是合法的 IP 或 CIDR 网段。"
            ) from error
    return tuple(networks)


def normalize_ip(value: str) -> str:
    """把 IP 字面量规范化（去掉 IPv6 方括号 / ``::ffff:`` 前缀、统一压缩形式）。

    不是 IP 时返回空串 —— 调用方据此把「垃圾值」当成「没拿到地址」，
    而不是当成一个可用的分桶键（否则攻击者可以每请求换一个假 IP 撑爆限流器 key 表）。
    """
    candidate = (value or "").strip().strip("[]")
    if not candidate:
        return ""
    if candidate.lower().startswith("::ffff:") and "." in candidate:
        candidate = candidate[7:]
    try:
        return str(ipaddress.ip_address(candidate))
    except ValueError:
        return ""


def is_trusted(host: str, networks: tuple[ipaddress.IPv4Network | ipaddress.IPv6Network, ...]) -> bool:
    """该地址是否落在可信代理网段内。"""
    if not host or not networks:
        return False
    address = normalize_ip(host)
    if not address:
        return False
    parsed = ipaddress.ip_address(address)
    return any(parsed in network for network in networks)


def forwarded_chain(forwarded_for: str, real_ip: str = "") -> list[str]:
    """从转发头里取出地址链（左起第一个是原始客户端，**最不可信**）。

    非法的段被丢弃而不是占位：混入垃圾段时链会变短，判据退回更保守的一侧。
    """
    chain: list[str] = []
    for piece in (forwarded_for or "").split(","):
        address = normalize_ip(piece)
        if address:
            chain.append(address)
    if not chain:
        single = normalize_ip(real_ip)
        if single:
            chain.append(single)
    return chain


def resolve_client_address(
    *,
    peer: str,
    trusted_proxies: tuple[str, ...] = (),
    forwarded_for: str = "",
    real_ip: str = "",
) -> ClientAddress:
    """解析本次请求的真实来源地址（口径见模块 docstring）。"""
    networks = parse_trusted_proxies(tuple(trusted_proxies or ()))
    normalized_peer = normalize_ip(peer)
    if not is_trusted(normalized_peer, networks):
        # 对端不可信（或未配可信代理）→ 转发头一律不采信，但仍标记 per_client：
        # 对端地址是 TCP 连接的真实来源，客户端无法伪造。
        return ClientAddress(ip=normalized_peer, per_client=bool(normalized_peer), via_proxy=False)

    chain = forwarded_chain(forwarded_for, real_ip)
    for candidate in reversed(chain):
        if not is_trusted(candidate, networks):
            return ClientAddress(ip=candidate, per_client=True, via_proxy=True)
    if chain:
        # 整条链都在可信网段内：退回链首（最接近原始客户端的一条）。
        return ClientAddress(ip=chain[0], per_client=True, via_proxy=True)
    # 对端可信但没有任何转发头：无法定位客户端，交给调用方用全局桶。
    return ClientAddress(ip=normalized_peer, per_client=False, via_proxy=True)
