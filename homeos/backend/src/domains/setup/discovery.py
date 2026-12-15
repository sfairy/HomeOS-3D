"""局域网 Home Assistant 发现（mDNS + 网段扫描）。

对齐参考实现 ``ha-discovery.service.js``：首装时不必先知道 HA 的 IP，扫描本机所在网段
与 mDNS 广播就能找到 ``_home-assistant._tcp`` 实例。三处刻意的安全/稳健取舍：

1. **只扫私网**：请求里给的网段必须落在 RFC1918 / 链路本地，否则拒绝 —— 这台机器通常
   就在客户家里，不能让一个接口把内网变成任意地址扫描器。
2. **失败即跳过**：单台主机超时 / RST 不能中断整轮扫描（254 个并发探测里必有超时）。
3. **可取消**：SSE 断开或用户点「取消」后立刻停止；否则用户关掉页面，后台还在扫。

mDNS 用标准库实现（本项目不引 zeroconf）：只解析 PTR / SRV / TXT / A 四类记录，
足够拿到实例名、端口、TXT 里的 ``version`` / ``location_name``。
"""

from __future__ import annotations

import asyncio
import ipaddress
import logging
import os
import socket
import struct
import time

if os.name == "nt":  # pragma: no cover - Windows 没有 ioctl，_iface_rows 会直接跳过
    _fcntl_ioctl = None
else:
    import fcntl

    _fcntl_ioctl = fcntl.ioctl
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from typing import Any

logger = logging.getLogger("homeos.setup.discovery")

#: HA 默认端口
HA_DEFAULT_PORT = 8123
#: mDNS 组播地址与端口
MDNS_GROUP = "224.0.0.251"
MDNS_PORT = 5353
#: 一次扫描的总超时（秒）与单台 TCP 预检超时
SCAN_TOTAL_TIMEOUT = 25.0
TCP_PROBE_TIMEOUT = 0.35
HTTP_PROBE_TIMEOUT = 3.0
#: mDNS 等待窗口（秒）
MDNS_TIMEOUT = 2.0
#: 并发上限：太高会在小路由器上打满 NAT 表 / 触发限速
SCAN_CONCURRENCY = 64
#: 单个网段最多扫描的主机数（/16 这种大网段直接拒绝）
MAX_HOSTS_PER_SUBNET = 1024
#: 发现结果缓存（秒）：首装页反复刷新不该反复扫网段
RESULT_TTL_SECONDS = 60.0

#: 虚拟 / 桥接网卡前缀：这些网段扫了也找不到家里的 HA，但会在提示里点名。
_VIRTUAL_PREFIXES = (
    "docker",
    "br-",
    "veth",
    "virbr",
    "vmnet",
    "utun",
    "tun",
    "tap",
    "lo",
    "awdl",
    "llw",
    "bridge",
)

_SIOCGIFADDR = 0x8915
_SIOCGIFNETMASK = 0x891B

_DNS_TYPE_PTR = 12
_DNS_TYPE_TXT = 16
_DNS_TYPE_A = 1
_DNS_TYPE_SRV = 33
_MDNS_SERVICE = "_home-assistant._tcp.local"


@dataclass(frozen=True)
class LocalSubnet:
    """本机的一条 IPv4 网段。"""

    subnet: str
    interface: str
    address: str
    is_bridge_or_virtual: bool

    def to_dict(self) -> dict[str, Any]:
        return {
            "subnet": self.subnet,
            "interface": self.interface,
            "address": self.address,
            "isBridgeOrVirtual": self.is_bridge_or_virtual,
        }


def _mask_prefix(mask: str) -> int:
    try:
        return sum(int(part).bit_count() for part in mask.split("."))
    except ValueError:  # fmt: skip
        return 24


def _ioctl_ipv4(sock: socket.socket, name: str, request: int) -> str:
    packed = struct.pack("256s", name[:15].encode("utf-8"))
    raw = _fcntl_ioctl(sock.fileno(), request, packed)  # type: ignore[misc]
    return socket.inet_ntoa(raw[20:24])


def _iface_rows() -> list[tuple[str, str, int]]:
    """枚举网卡 IPv4 地址与掩码；非 POSIX / 权限不足时返回空（由调用方回退）。"""
    if _fcntl_ioctl is None:  # pragma: no cover - Windows 无 ioctl，直接回退主机名
        return []
    rows: list[tuple[str, str, int]] = []
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    except OSError:
        return rows
    try:
        for _index, name in socket.if_nameindex():
            try:
                address = _ioctl_ipv4(sock, name, _SIOCGIFADDR)
                mask = _ioctl_ipv4(sock, name, _SIOCGIFNETMASK)
            except OSError:
                continue
            rows.append((name, address, _mask_prefix(mask)))
    except (AttributeError, OSError) as exc:
        logger.debug("枚举网卡失败，回退主机名地址: %s", exc)
        return []
    finally:
        sock.close()
    return rows


def _primary_ipv4() -> str | None:
    """默认路由出口地址（UDP connect 不真正发包）。"""
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    except OSError:
        return None
    try:
        sock.connect(("8.8.8.8", 80))
        return str(sock.getsockname()[0])
    except OSError:
        return None
    finally:
        sock.close()


def _fallback_rows() -> list[tuple[str, str, int]]:
    hosts: set[str] = set()
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            hosts.add(str(info[4][0]))
    except OSError:
        pass
    primary = _primary_ipv4()
    if primary:
        hosts.add(primary)
    return [(f"if{index}", address, 24) for index, address in enumerate(sorted(hosts))]


def _is_virtual_interface(name: str, address: ipaddress.IPv4Address) -> bool:
    """虚拟 / 桥接网卡判定：名字前缀 + Docker 默认网段双保险。"""
    lowered = name.lower()
    if any(lowered.startswith(prefix) for prefix in _VIRTUAL_PREFIXES):
        return True
    # Docker 默认 bridge（172.17.0.0/16）与 macOS 容器网段（192.168.64.0/24）
    return address in ipaddress.ip_network("172.17.0.0/16") or address in ipaddress.ip_network(
        "192.168.64.0/24"
    )


def local_subnets() -> list[LocalSubnet]:
    """本机可扫描的私网网段（去掉回环 / 链路本地；虚拟网段保留但打标）。"""
    rows = _iface_rows() or _fallback_rows()
    seen: dict[str, LocalSubnet] = {}
    for name, address, prefix in rows:
        try:
            parsed = ipaddress.IPv4Address(address)
        except ValueError:  # fmt: skip
            continue
        if parsed.is_loopback or parsed.is_link_local or parsed.is_unspecified:
            continue
        try:
            network = ipaddress.ip_network(f"{address}/{prefix}", strict=False)
        except ValueError:  # fmt: skip
            continue
        if not network.is_private:
            continue
        subnet = str(network)
        if subnet in seen:
            continue
        seen[subnet] = LocalSubnet(
            subnet=subnet,
            interface=name,
            address=address,
            is_bridge_or_virtual=_is_virtual_interface(name, parsed),
        )
    return list(seen.values())


def normalize_subnet(raw: Any) -> ipaddress.IPv4Network | None:
    """校验请求里的网段：必须是私网 IPv4，且主机数有界。"""
    text = str(raw or "").strip()
    if not text:
        return None
    try:
        network = ipaddress.ip_network(text, strict=False)
    except ValueError:  # fmt: skip
        return None
    if not isinstance(network, ipaddress.IPv4Network) or not network.is_private:
        return None
    if network.num_addresses > MAX_HOSTS_PER_SUBNET:
        return None
    return network


# ===== mDNS =====
def _read_name(data: bytes, offset: int) -> tuple[str, int]:
    """读 DNS 名字（支持压缩指针）；返回 ``(name, next_offset)``。"""
    labels: list[str] = []
    jumped = False
    next_offset = offset
    for _ in range(32):  # 压缩指针最多跳 32 层，防止恶意包死循环
        if offset >= len(data):
            break
        length = data[offset]
        if length == 0:
            offset += 1
            if not jumped:
                next_offset = offset
            break
        if length & 0xC0 == 0xC0:
            if offset + 1 >= len(data):
                break
            pointer = ((length & 0x3F) << 8) | data[offset + 1]
            if not jumped:
                next_offset = offset + 2
            jumped = True
            offset = pointer
            continue
        label = data[offset + 1 : offset + 1 + length]
        labels.append(label.decode("utf-8", "replace"))
        offset += 1 + length
        if not jumped:
            next_offset = offset
    return ".".join(labels), next_offset


def _build_query(name: str) -> bytes:
    header = struct.pack(">HHHHHH", 0, 0, 1, 0, 0, 0)
    question = b""
    for label in name.split("."):
        if label:
            question += bytes([len(label)]) + label.encode("utf-8")
    question += b"\x00" + struct.pack(">HH", _DNS_TYPE_PTR, 1)
    return header + question


def _parse_mdns(data: bytes) -> dict[str, dict[str, Any]]:
    """解析响应，返回 ``{instance: {host, port, props}}``。"""
    if len(data) < 12:
        return {}
    _id, _flags, qd, an, _ns, _ar = struct.unpack(">HHHHHH", data[:12])
    offset = 12
    for _ in range(qd):
        _name, offset = _read_name(data, offset)
        offset += 4
    records: list[tuple[str, int, Any]] = []
    for _ in range(an):
        name, offset = _read_name(data, offset)
        if offset + 10 > len(data):
            break
        rtype, _rclass, _ttl, rdlength = struct.unpack(">HHIH", data[offset : offset + 10])
        offset += 10
        rdata = data[offset : offset + rdlength]
        offset += rdlength
        if rtype == _DNS_TYPE_PTR:
            target, _ = _read_name(data, offset - rdlength)
            records.append((name.lower(), rtype, target))
        elif rtype == _DNS_TYPE_SRV and len(rdata) >= 6:
            _priority, _weight, port = struct.unpack(">HHH", rdata[:6])
            target, _ = _read_name(data, offset - rdlength + 6)
            records.append((name.lower(), rtype, (str(port), target)))
        elif rtype == _DNS_TYPE_TXT:
            props: dict[str, str] = {}
            for chunk in rdata.split(b"\x00"):
                if not chunk:
                    continue
                text = chunk[1:].decode("utf-8", "replace") if chunk[0] <= len(chunk) - 1 else ""
                key, _, value = text.partition("=")
                if key:
                    props[key] = value
            records.append((name.lower(), rtype, props))
        elif rtype == _DNS_TYPE_A and len(rdata) == 4:
            records.append((name.lower(), rtype, socket.inet_ntoa(rdata)))
    hosts_by_name = {name: value for name, rtype, value in records if rtype == _DNS_TYPE_A}
    txt_by_name = {name: value for name, rtype, value in records if rtype == _DNS_TYPE_TXT}
    out: dict[str, dict[str, Any]] = {}
    for name, rtype, value in records:
        if rtype != _DNS_TYPE_PTR or name != _MDNS_SERVICE or not isinstance(value, str):
            continue
        instance = value
        srv = next((item for rec_name, rec_type, item in records if rec_type == _DNS_TYPE_SRV and rec_name == instance.lower()), None)
        if not isinstance(srv, tuple):
            continue
        port, target = srv
        address = hosts_by_name.get(target.lower())
        if not address:
            continue
        out[instance] = {
            "host": address,
            "port": int(port),
            "props": txt_by_name.get(instance.lower(), {}),
        }
    return out


async def _mdns_lookup(timeout: float = MDNS_TIMEOUT) -> list[dict[str, Any]]:
    """发一次 PTR 查询，收集窗口期内的响应。"""
    loop = asyncio.get_running_loop()
    try:
        sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 255)
        sock.bind(("", 0))
        sock.setblocking(False)
    except OSError as exc:
        logger.debug("mDNS 套接字不可用: %s", exc)
        return []
    found: dict[str, dict[str, Any]] = {}
    try:
        await loop.sock_sendto(sock, _build_query(_MDNS_SERVICE), (MDNS_GROUP, MDNS_PORT))
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            try:
                remaining = max(0.05, deadline - time.monotonic())
                data, _addr = await asyncio.wait_for(loop.sock_recvfrom(sock, 9000), timeout=remaining)
            except (TimeoutError, OSError):
                break
            found.update(_parse_mdns(data))
    finally:
        sock.close()
    return [
        {
            "host": item["host"],
            "port": item["port"],
            "version": item["props"].get("version"),
            "locationName": item["props"].get("location_name"),
            "source": "mdns",
        }
        for item in found.values()
    ]


# ===== 网段扫描 =====
async def _probe_host(address: str, port: int = HA_DEFAULT_PORT) -> dict[str, Any] | None:
    """TCP 预检 + ``/api/`` 指纹；命中返回候选，否则 ``None``。"""
    writer: asyncio.StreamWriter | None = None
    try:
        try:
            reader, writer = await asyncio.wait_for(
                asyncio.open_connection(address, port), timeout=TCP_PROBE_TIMEOUT
            )
        except (TimeoutError, OSError):
            return None
        request = (
            f"GET /api/ HTTP/1.1\r\nHost: {address}:{port}\r\n"
            "Accept: application/json\r\nConnection: close\r\n\r\n"
        )
        writer.write(request.encode("ascii"))
        await asyncio.wait_for(writer.drain(), timeout=HTTP_PROBE_TIMEOUT)
        raw = await asyncio.wait_for(reader.read(4096), timeout=HTTP_PROBE_TIMEOUT)
    except (TimeoutError, OSError):
        return None
    finally:
        if writer is not None:
            writer.close()
            try:
                await writer.wait_closed()
            except OSError:  # 对端已 RST：关闭失败不影响探测结论
                pass
    if b"API running" not in raw and b"200" not in raw.split(b"\r\n", 1)[0]:
        return None
    return {"host": address, "port": port, "version": None, "locationName": None, "source": "scan"}


#: 公开别名：``test-and-sync`` 在只有地址、没有令牌时复用同一条探测逻辑。
probe_host = _probe_host


async def _scan_subnet(
    network: ipaddress.IPv4Network,
    cancel: asyncio.Event,
    on_candidate: Callable[[dict[str, Any]], None] | None = None,
) -> list[dict[str, Any]]:
    """并发扫描一个网段，命中即回调（SSE 渐进展示）。"""
    semaphore = asyncio.Semaphore(SCAN_CONCURRENCY)
    results: list[dict[str, Any]] = []

    async def worker(address: str) -> None:
        if cancel.is_set():
            return
        async with semaphore:
            if cancel.is_set():
                return
            candidate = await _probe_host(address)
        if candidate is None or cancel.is_set():
            return
        results.append(candidate)
        if on_candidate is not None:
            on_candidate(candidate)

    tasks = [asyncio.create_task(worker(str(host))) for host in network.hosts()]
    try:
        await asyncio.wait(tasks, timeout=SCAN_TOTAL_TIMEOUT)
    finally:
        for task in tasks:
            if not task.done():
                task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
    return results


@dataclass
class _Cached:
    at: float
    items: list[dict[str, Any]]


class DiscoveryManager:
    """发现会话（取消令牌）与结果缓存。

    每个进程一份即可：扫描是本机行为，多 worker 各扫各的不会互相影响；
    取消按 ``scanId``（前端生成）隔离，避免一个标签页取消掉另一个。
    """

    def __init__(self) -> None:
        self._cancelled: dict[str, asyncio.Event] = {}
        self._cache: dict[str, _Cached] = {}

    def token(self, scan_id: str) -> asyncio.Event:
        event = self._cancelled.get(scan_id)
        if event is None:
            event = asyncio.Event()
            self._cancelled[scan_id] = event
        return event

    def cancel(self, scan_id: str) -> bool:
        event = self._cancelled.get(scan_id)
        if event is None:
            return False
        event.set()
        return True

    def finish(self, scan_id: str) -> None:
        self._cancelled.pop(scan_id, None)

    def cached(self, key: str) -> list[dict[str, Any]] | None:
        entry = self._cache.get(key)
        if entry is None or time.monotonic() - entry.at > RESULT_TTL_SECONDS:
            return None
        return list(entry.items)

    def remember(self, key: str, items: Iterable[dict[str, Any]]) -> None:
        self._cache[key] = _Cached(at=time.monotonic(), items=list(items))


#: 进程级单例（路由层直接复用）
manager = DiscoveryManager()


def _dedupe(items: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    seen: dict[str, dict[str, Any]] = {}
    for item in items:
        host = str(item.get("host") or "")
        port = int(item.get("port") or HA_DEFAULT_PORT)
        if not host:
            continue
        key = f"{host}:{port}"
        current = seen.get(key)
        # 同一台机器同时被 mDNS 与扫描发现时，保留信息更全的那份（mDNS 有版本与位置名）
        if current is None or (not current.get("version") and item.get("version")):
            seen[key] = item
    return list(seen.values())


async def discover(
    *,
    subnet: ipaddress.IPv4Network | None = None,
    scan_id: str,
    on_candidate: Callable[[dict[str, Any]], None] | None = None,
    force: bool = False,
) -> list[dict[str, Any]]:
    """发现 HA 实例：先 mDNS 广播，再按网段扫描。

    ``subnet`` 为空时扫本机全部私网网段（排除虚拟 / 桥接）；给了就只扫那一个。
    """
    cancel = manager.token(scan_id)
    cache_key = str(subnet) if subnet is not None else "auto"
    if not force:
        cached = manager.cached(cache_key)
        if cached is not None:
            return cached
    collected: list[dict[str, Any]] = []
    try:
        if subnet is None:
            for candidate in await _mdns_lookup():
                if cancel.is_set():
                    break
                collected.append(candidate)
                if on_candidate is not None:
                    on_candidate(candidate)
            targets = [item for item in local_subnets() if not item.is_bridge_or_virtual]
        else:
            targets = [LocalSubnet(str(subnet), "", "", False)]
        for target in targets:
            if cancel.is_set():
                break
            network = normalize_subnet(target.subnet)
            if network is None:
                continue
            for candidate in await _scan_subnet(network, cancel, on_candidate):
                collected.append(candidate)
        items = _dedupe(collected)
        if not cancel.is_set():
            manager.remember(cache_key, items)
        return items
    finally:
        manager.finish(scan_id)


__all__ = [
    "HA_DEFAULT_PORT",
    "DiscoveryManager",
    "LocalSubnet",
    "discover",
    "local_subnets",
    "manager",
    "normalize_subnet",
    "probe_host",
]
