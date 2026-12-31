#!/usr/bin/env python3
"""ha_discovery、ha_live_merge 的业务自检（合并模块）。

由 2 个原 *_selftest.py 合并而来：ha_discovery, ha_live_merge。

合并方式是「整文件包成函数」：每个原自检成为 _<name>()，main() 依次调用，
断言内容一字未改。失败语义保持不变（第一个失败仍立即抛出），只是失败粒度
从「单个原文件」变为「本模块」。
"""

from __future__ import annotations

from ops.checks.selftests._selftest_harness import report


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

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.setup import discovery

    # ── 网段校验
    check("接受 /24 私网", discovery.normalize_subnet("192.168.1.0/24") == ipaddress.ip_network("192.168.1.0/24"))
    check("带主机位的输入按网段归一", discovery.normalize_subnet("192.168.1.37/24") is not None)
    check("拒绝公网网段", discovery.normalize_subnet("8.8.8.0/24") is None)
    check("拒绝超大网段", discovery.normalize_subnet("10.0.0.0/8") is None)
    check("拒绝非法输入", discovery.normalize_subnet("not-a-subnet") is None)
    check("空输入返回 None", discovery.normalize_subnet("") is None)
    check("掩码位数计算", discovery._mask_prefix("255.255.255.0") == 24)

    # ── 虚拟网卡判定
    address = ipaddress.IPv4Address("172.17.0.2")
    check("docker0 前缀", discovery._is_virtual_interface("docker0", address))
    check("Docker 默认网段", discovery._is_virtual_interface("en9", address))
    check("真实网卡不算虚拟", not discovery._is_virtual_interface("en0", ipaddress.IPv4Address("192.168.1.5")))

    subnets = discovery.local_subnets()
    check("网段枚举返回列表", isinstance(subnets, list))
    check("枚举结果均为私网", all(item.subnet for item in subnets))

    # ── mDNS 解析
    def encode_name(name: str) -> bytes:
        return b"".join(bytes([len(label)]) + label.encode() for label in name.split(".")) + b"\x00"


    def record(name: str, rtype: int, rdata: bytes, *, pointer: bool = False) -> bytes:
        if pointer:
            # 12 字节头之后的偏移未知，这里用「名字用 0xC00C 指回问题段」的常见形态：只在 PTR 名字上使用，且调用方保证 question 段存在。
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

    # ── 取消令牌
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


    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.home_assistant.ha.integration.live_events import LiveStateEventQueue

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


def _ha_runtime_hydration() -> None:
    """实时连接状态补全只返回实际写入的实体，避免调用方二次全量 snapshot/diff。"""
    import asyncio
    from typing import Any, cast

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.home_assistant.ha.integration.client import StateBatch
    from homeos.backend.api.modules.home_assistant.ha.integration.service_sync import HASyncMixin
    from homeos.backend.api.modules.home_assistant.ha.integration.state_hub import StateHub

    class FakeClient:
        def __init__(self, handler) -> None:
            self.handler = handler
            self.calls: list[set[str]] = []

        async def fetch_states(self, requested: set[str]) -> list[dict]:
            self.calls.append(set(requested))
            return await self.handler(requested)

        async def fetch_state_batch(self, requested: set[str]) -> StateBatch:
            self.calls.append(set(requested))
            states = await self.handler(requested)
            returned = {str(state.get("entity_id") or "") for state in states}
            return StateBatch(states=states, missing=set(requested) - returned, failed=set())

    class FakeConnector:
        def __init__(self, hub: StateHub, client: FakeClient) -> None:
            self.state_hub = hub
            self.client = client

        async def _run_database(self, operation):
            return operation()

        def active_connection(self):
            return object()

        async def client_for(self, connection):
            return self.client

        async def ensure_entity_states_outcome(self, entity_ids: set[str]):
            return await HASyncMixin.ensure_entity_states_outcome(cast(Any, self), entity_ids)

    async def ensure(connector: FakeConnector, entity_ids: set[str]) -> set[str]:
        return await HASyncMixin.ensure_entity_states(cast(Any, connector), entity_ids)

    async def run() -> None:
        # 1) 缺失实体补全：返回写入集合，第二次调用已完整不再请求
        hub = StateHub()

        async def climate_fetch(requested: set[str]) -> list[dict]:
            return [
                {
                    "entity_id": "climate.living",
                    "state": "heat",
                    "attributes": {"hvac_modes": ["heat", "off"], "temperature": 23},
                    "last_updated": "2026-12-19T00:00:00Z",
                }
            ]

        client = FakeClient(climate_fetch)
        connector = FakeConnector(hub, client)
        changed = await ensure(connector, {"climate.living"})
        check("补全返回实际写入实体", changed == {"climate.living"}, str(changed))
        check("补全只请求缺失实体", len(client.calls) == 1 and client.calls[0] == {"climate.living"})
        check("补全后状态已落入 hub", (await hub.snapshot({"climate.living"}))[0]["state"] == "heat")
        again = await ensure(connector, {"climate.living"})
        check("状态完整后补全返回空集", again == set(), str(again))
        check("状态完整后不再访问 HA", len(client.calls) == 1, str(client.calls))

        # 2) sensor unknown 视为缺失：补全后返回该实体
        sensor_hub = StateHub()
        await sensor_hub.merge([{"entity_id": "sensor.temp", "state": "unknown"}])

        async def sensor_fetch(requested: set[str]) -> list[dict]:
            return [
                {
                    "entity_id": "sensor.temp",
                    "state": "21.5",
                    "attributes": {"unit_of_measurement": "°C"},
                    "last_updated": "2026-12-19T00:00:05Z",
                }
            ]

        sensor_client = FakeClient(sensor_fetch)
        sensor_changed = await ensure(FakeConnector(sensor_hub, sensor_client), {"sensor.temp"})
        check("sensor 占位状态补全返回实体", sensor_changed == {"sensor.temp"}, str(sensor_changed))

        # 3) 取数期间实时事件已更新：旧快照被跳过，不进入本次写入集合
        race_hub = StateHub()

        async def race_fetch(requested: set[str]) -> list[dict]:
            await race_hub.update(
                {
                    "entity_id": "light.kitchen",
                    "state": "on",
                    "last_updated": "2026-12-19T00:01:00Z",
                }
            )
            return [
                {
                    "entity_id": "light.kitchen",
                    "state": "off",
                    "last_updated": "2026-12-19T00:00:00Z",
                }
            ]

        race_client = FakeClient(race_fetch)
        race_changed = await ensure(FakeConnector(race_hub, race_client), {"light.kitchen"})
        check("窗口内被事件改写的实体不算补全写入", race_changed == set(), str(race_changed))
        race_state = (await race_hub.snapshot({"light.kitchen"}))[0]["state"]
        check("旧补全快照未覆盖实时事件", race_state == "on", race_state)

    asyncio.run(run())
    report("实时连接状态补全")


def _ha_area_registry_single_flight() -> None:
    """区域注册表 single-flight：并发调用合并成一次抓取，TTL 缓存命中后不再访问 HA。"""

    import asyncio

    from ops.checks.selftests._selftest_harness import check, ensure_repo_on_path, report

    ensure_repo_on_path()

    from homeos.backend.api.modules.home_assistant.ha.integration.homeos_facade import HomeOSFacadeMixin

    class FakeFacade(HomeOSFacadeMixin):
        def __init__(self) -> None:
            # 宿主约定：锁在初始化期一次创建，不在协程里惰性补建。
            self._area_registry_lock = asyncio.Lock()
            self._area_registry_cache = None
            self._area_registry_last_ok = None
            self._area_registry_error = None
            self.calls = 0

        async def _facade_client(self) -> FakeFacade:
            return self

        async def fetch_registries(self) -> tuple[list[dict], list[dict], list[dict]]:
            self.calls += 1
            await asyncio.sleep(0)
            return [], [], [{"area_id": "living", "name": "客厅"}]

    async def run() -> None:
        facade = FakeFacade()
        results = await asyncio.gather(*(facade.fetch_area_registry() for _ in range(5)))
        check("并发 5 次只触发一次 fetch_registries", facade.calls == 1, str(facade.calls))
        check("并发调用共享同一份区域结果", all(item == [{"area_id": "living", "name": "客厅"}] for item in results))
        cached = await facade.fetch_area_registry()
        check("缓存命中不再触发 fetch_registries", facade.calls == 1 and cached == results[0], str(facade.calls))

    asyncio.run(run())
    report("区域注册表并发去重")


def main() -> int:
    _ha_discovery()
    _ha_live_merge()
    _ha_runtime_hydration()
    _ha_area_registry_single_flight()
    report("Home Assistant")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
