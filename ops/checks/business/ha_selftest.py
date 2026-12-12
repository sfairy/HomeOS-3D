#!/usr/bin/env python3
"""ha_discovery、ha_live_merge 的业务自检（合并模块）。

由 2 个原 *_selftest.py 合并而来：ha_discovery, ha_live_merge。

合并方式是「整文件包成函数」：每个原自检成为 _<name>()，main() 依次调用，
断言内容一字未改。失败语义保持不变（第一个失败仍立即抛出），只是失败粒度
从「单个原文件」变为「本模块」。
"""

from __future__ import annotations

from _selftest_harness import report


def _ha_discovery() -> None:
    """局域网 HA 发现自检。

    覆盖：
    - 网段校验只接受私网 IPv4 且有主机数上限；
    - 虚拟 / 桥接网卡判定（名字前缀 + Docker 默认网段）；
    - mDNS 响应解析（PTR → SRV → TXT → A，含名字压缩指针）；
    - 取消令牌按 scanId 隔离。
    """


    import asyncio
    import ipaddress
    import socket
    import struct

    from _selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.src.domains.setup import discovery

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
        report("局域网发现")
        return 0
    main()


def _ha_live_merge() -> None:


    from _selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.src.domains.ha.integration.live_events import LiveStateEventQueue

    ENTITY = "sensor.elec_today"


    def build() -> LiveStateEventQueue:
        return LiveStateEventQueue(lambda *args, **kwargs: None)


    def state_change(state: str) -> dict:
        return {
            "entity_id": None,
            "old_state": None,
            "new_state": {"entity_id": ENTITY, "state": state},
            "time_fired": "2026-11-28T10:00:00Z",
            "removed_entity_id": None,
        }


    def removal() -> dict:
        return {
            "entity_id": None,
            "old_state": {"entity_id": ENTITY, "state": "on"},
            "new_state": None,
            "time_fired": "2026-11-28T10:00:01Z",
            "removed_entity_id": ENTITY,
        }


    def test_change_then_removal_keeps_marker() -> None:
        queue = build()
        queue.enqueue(state_change("on"), entity_id=ENTITY)
        queue.enqueue(removal(), entity_id=ENTITY)
        merged = queue._pending[ENTITY]
        check("合并后仍标记删除", merged["removed_entity_id"] == ENTITY, str(merged))
        check("合并后 new_state 为空", merged["new_state"] is None, str(merged))


    def test_removal_then_readd_clears_marker() -> None:
        queue = build()
        queue.enqueue(removal(), entity_id=ENTITY)
        queue.enqueue(state_change("on"), entity_id=ENTITY)
        merged = queue._pending[ENTITY]
        check("重新出现后清除删除标记", merged["removed_entity_id"] is None, str(merged))
        check("重新出现后带有新状态", merged["new_state"] is not None, str(merged))


    def main() -> int:
        test_change_then_removal_keeps_marker()
        test_removal_then_readd_clears_marker()
        report("HA 实时合并队列")
        return 0
    main()


def main() -> int:
    _ha_discovery()
    _ha_live_merge()
    report("Home Assistant")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
