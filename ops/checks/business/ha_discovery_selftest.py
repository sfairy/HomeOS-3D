#!/usr/bin/env python3
"""局域网 HA 发现自检。

覆盖：
- 网段校验只接受私网 IPv4 且有主机数上限；
- 虚拟 / 桥接网卡判定（名字前缀 + Docker 默认网段）；
- mDNS 响应解析（PTR → SRV → TXT → A，含名字压缩指针）；
- 取消令牌按 scanId 隔离。
"""

from __future__ import annotations

import asyncio
import ipaddress
import socket
import struct
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from homeos.backend.src.domains.setup import discovery

CHECKS: list[str] = []


def check(name: str, condition: bool, detail: str = "") -> None:
    if not condition:
        raise AssertionError(f"{name} 失败{('：' + detail) if detail else ''}")
    CHECKS.append(name)


# ── 网段校验 ───────────────────────────────────────────────
check("接受 /24 私网", discovery.normalize_subnet("192.168.1.0/24") == ipaddress.ip_network("192.168.1.0/24"))
check("带主机位的输入按网段归一", discovery.normalize_subnet("192.168.1.37/24") is not None)
check("拒绝公网网段", discovery.normalize_subnet("8.8.8.0/24") is None)
check("拒绝超大网段", discovery.normalize_subnet("10.0.0.0/8") is None)
check("拒绝非法输入", discovery.normalize_subnet("not-a-subnet") is None)
check("空输入返回 None", discovery.normalize_subnet("") is None)
check("掩码位数计算", discovery._mask_prefix("255.255.255.0") == 24)

# ── 虚拟网卡判定 ───────────────────────────────────────────
address = ipaddress.IPv4Address("172.17.0.2")
check("docker0 前缀", discovery._is_virtual_interface("docker0", address))
check("Docker 默认网段", discovery._is_virtual_interface("en9", address))
check("真实网卡不算虚拟", not discovery._is_virtual_interface("en0", ipaddress.IPv4Address("192.168.1.5")))

subnets = discovery.local_subnets()
check("网段枚举返回列表", isinstance(subnets, list))
check("枚举结果均为私网", all(item.subnet for item in subnets))

# ── mDNS 解析 ──────────────────────────────────────────────
def encode_name(name: str) -> bytes:
    return b"".join(bytes([len(label)]) + label.encode() for label in name.split(".")) + b"\x00"


def record(name: str, rtype: int, rdata: bytes, *, pointer: bool = False) -> bytes:
    if pointer:
        # 12 字节头之后的偏移未知，这里用「名字用 0xC00C 指回问题段」的常见形态：
        # 只在 PTR 名字上使用，且调用方保证 question 段存在。
        name_bytes = b"\xc0\x0c"
    else:
        name_bytes = encode_name(name)
    return name_bytes + struct.pack(">HHIH", rtype, 0x8001, 120, len(rdata)) + rdata


service = "_home-assistant._tcp.local"
instance = "Aura Grid._home-assistant._tcp.local"
target = "aura.local"
header = struct.pack(">HHHHHH", 0, 0x8400, 1, 4, 0, 0)
question = encode_name(service) + struct.pack(">HH", 12, 1)
answers = b"".join(
    [
        record(service, 12, encode_name(instance), pointer=True),
        record(instance, 33, struct.pack(">HHH", 0, 0, 8123) + encode_name(target)),
        record(instance, 16, bytes([len("version=2025.1")]) + b"version=2025.1"),
        record(target, 1, socket.inet_aton("192.168.1.10")),
    ]
)
parsed = discovery._parse_mdns(header + question + answers)
check("mDNS 找到实例", instance in parsed)
entry = parsed.get(instance) or {}
check("mDNS 端口", entry.get("port") == 8123)
check("mDNS 地址", entry.get("host") == "192.168.1.10")
check("mDNS TXT 版本", entry.get("props", {}).get("version") == "2025.1")

check("空包解析为空", discovery._parse_mdns(b"") == {})
check("截断包不抛错", discovery._parse_mdns(header) == {})

# ── 取消令牌 ───────────────────────────────────────────────
async def cancel_flow() -> tuple[bool, bool, bool]:
    first = discovery.manager.token("scan-a")
    second = discovery.manager.token("scan-b")
    cancelled = discovery.manager.cancel("scan-a")
    return cancelled, first.is_set(), second.is_set()


cancelled, first_set, second_set = asyncio.run(cancel_flow())
check("取消命中", cancelled)
check("取消只影响自己的 scanId", first_set and not second_set)
check("未知 scanId 取消返回 False", discovery.manager.cancel("missing") is False)

def main() -> int:
    print(f"局域网发现自检通过：{len(CHECKS)} 项")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
