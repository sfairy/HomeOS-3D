#!/usr/bin/env python3

from __future__ import annotations

import asyncio
import sys
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[3]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from homeos.backend.src.domains.proxy.command_proxy import CommandProxyService
from homeos.backend.src.platform.core.http.errors import BusinessException

CHECKS: list[str] = []


def check(name: str, condition: bool, detail: str = "") -> None:
    if not condition:
        raise AssertionError(f"{name} 失败{('：' + detail) if detail else ''}")
    CHECKS.append(name)


class FakeConnector:
    """可控的连接器：``connected`` 切换即可模拟断连 / 重连。"""

    def __init__(self) -> None:
        self.connected = False
        self.calls: list[tuple[str, str, str]] = []
        self.fail_next = 0

    async def get_status(self) -> dict[str, Any]:
        return {"connected": self.connected}

    async def call_service(
        self,
        domain: str,
        service: str,
        entity_id: str,
        service_data: dict[str, Any],
        return_response: bool,
        idempotency_key: str | None,
    ) -> dict[str, Any]:
        if self.fail_next > 0:
            self.fail_next -= 1
            raise RuntimeError("HA not connected")
        self.calls.append((domain, service, entity_id))
        return {"ok": True, "entity_id": entity_id}


def build(connected: bool = False) -> tuple[CommandProxyService, FakeConnector]:
    connector = FakeConnector()
    connector.connected = connected
    service = CommandProxyService(session_factory=lambda: None, connector=connector)
    return service, connector


def dto(domain: str, service_name: str, entity: str, **extra: Any) -> dict[str, Any]:
    return {"domain": domain, "service": service_name, "entity_id": entity, "service_data": dict(extra)}


def test_offline_enqueue() -> None:
    proxy, connector = build(connected=False)
    result = asyncio.run(proxy.call_service(dto("light", "turn_on", "light.a")))
    check("断连时入队而非失败", result["queued"] is True and result["pending"] is True, str(result))
    check("待下发计数为 1", proxy.offline_pending_count() == 1, str(proxy.offline_pending_count()))
    check("断连期间没有真的下发", connector.calls == [], str(connector.calls))


def test_last_intent_wins() -> None:
    proxy, _connector = build(connected=False)

    async def run() -> None:
        await proxy.call_service(dto("light", "turn_on", "light.a"))
        await proxy.call_service(dto("switch", "turn_on", "switch.b"))
        await proxy.call_service(dto("light", "turn_off", "light.a"))
        await proxy.call_service(dto("light", "turn_on", "light.a"))

    asyncio.run(run())
    check("同一实体只留一条意图", proxy.offline_pending_count() == 2, str(proxy.offline_pending_count()))
    queued = proxy._offline_queue["light.a"][1]
    check("留下的是最后一次意图", queued["service"] == "turn_on", str(queued["service"]))


def test_not_replayable() -> None:
    proxy, _connector = build(connected=False)

    async def run_dangerous() -> None:
        try:
            await proxy.call_service(dto("lock", "unlock", "lock.front_door"))
        except BusinessException:
            return
        raise AssertionError("高风险命令应当在断连时被拒绝")

    asyncio.run(run_dangerous())
    check("高风险命令不入队", proxy.offline_pending_count() == 0, str(proxy.offline_pending_count()))

    async def run_toggle() -> None:
        # 非幂等 service 不进队列（会走到「直接下发」，断连时抛业务异常）
        try:
            await proxy.call_service(dto("light", "toggle", "light.a"))
        except BusinessException:
            return
        raise AssertionError("toggle 在断连时应当失败而不是排队")

    asyncio.run(run_toggle())
    check("toggle 不入队", proxy.offline_pending_count() == 0, str(proxy.offline_pending_count()))


def test_replay() -> None:
    proxy, connector = build(connected=False)

    async def run() -> int:
        await proxy.call_service(dto("light", "turn_on", "light.a"))
        await proxy.call_service(dto("cover", "open_cover", "cover.b"))
        connector.connected = True
        return await proxy.replay_offline()

    replayed = asyncio.run(run())
    check("补发返回成功条数 2", replayed == 2, str(replayed))
    check(
        "重连后两条都补发",
        connector.calls == [("light", "turn_on", "light.a"), ("cover", "open_cover", "cover.b")],
        str(connector.calls),
    )
    check("队列已清空", proxy.offline_pending_count() == 0, str(proxy.offline_pending_count()))


def test_replay_stops_when_disconnected_again() -> None:
    proxy, connector = build(connected=False)

    async def run() -> None:
        await proxy.call_service(dto("light", "turn_on", "light.a"))
        await proxy.call_service(dto("light", "turn_on", "light.b"))
        connector.connected = True
        connector.fail_next = 1  # 第一条补发时 HA 又断了
        await proxy.replay_offline()

    asyncio.run(run())
    check("再次断连时停止补发并保留剩余条目", proxy.offline_pending_count() == 2, str(proxy.offline_pending_count()))


def test_online_path_unchanged() -> None:
    proxy, connector = build(connected=True)

    async def run() -> dict[str, Any]:
        return await proxy.call_service(dto("light", "turn_on", "light.a"))

    result = asyncio.run(run())
    check("在线时直接下发", connector.calls == [("light", "turn_on", "light.a")], str(connector.calls))
    check("在线时不标记为排队", bool(result.get("queued")) is False, str(result.get("queued")))
    check("在线时队列为空", proxy.offline_pending_count() == 0)


def test_replay_with_idempotency_key() -> None:
    """回归 P1：补发不能命中入队时自己写下的「已排队」幂等缓存。

    断连入队会把 queued 结果记成 done 条目；补发若沿用同一个 key，会命中缓存直接返回
    ``replayed``，命令从未下发却被计入补发成功 —— 用户以为灯关了，灯还亮着。
    """
    proxy, connector = build(connected=False)
    payload = dto("light", "turn_on", "light.a")
    payload["idempotency_key"] = "k-replay-1"

    async def run() -> int:
        queued = await proxy.call_service(dict(payload))
        check("带幂等键断连时仍然排队", queued.get("queued") is True, str(queued))
        connector.connected = True
        return await proxy.replay_offline()

    replayed = asyncio.run(run())
    check("带幂等键的队列确实补发成功", replayed == 1, str(replayed))
    check(
        "补发真的下发到了连接器",
        connector.calls == [("light", "turn_on", "light.a")],
        str(connector.calls),
    )
    check("补发后队列清空", proxy.offline_pending_count() == 0)


def test_queued_is_not_control_success() -> None:
    """排队/待首次下发都不能算「控制成功」，否则管家会谎报已执行。"""
    from homeos.backend.src.domains.proxy.command_proxy import is_control_success

    check("queued 不算控制成功", is_control_success({"success": True, "queued": True, "pending": True}) is False)
    check("pending 不算控制成功", is_control_success({"success": True, "pending": True}) is False)
    check("真实成功仍算成功", is_control_success({"success": True, "verified": True}) is True)
    check("未验证状态不算成功", is_control_success({"success": True, "verified": False}) is False)

    proxy, _connector = build(connected=False)

    async def run() -> dict[str, Any]:
        return await proxy.call_service(dto("light", "turn_on", "light.a"))

    queued_result = asyncio.run(run())
    check("入队结果整体不算控制成功", is_control_success(queued_result) is False, str(queued_result))


def main() -> int:
    test_offline_enqueue()
    test_last_intent_wins()
    test_not_replayable()
    test_replay()
    test_replay_stops_when_disconnected_again()
    test_online_path_unchanged()
    test_replay_with_idempotency_key()
    test_queued_is_not_control_success()
    print(f"命令出口自检通过：{len(CHECKS)} 项")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
