from __future__ import annotations

import os
from typing import Any

from engineio import packet as eio_packet
from socketio import packet
from socketio.async_manager import AsyncManager

WS_MANAGER_MODE_ENV = "HOMEOS_WS_MANAGER"


def resolve_ws_manager_mode() -> str:
    """返回 ``custom``（默认）或 ``builtin``；``builtin`` 用于快速回滚。"""
    raw = os.getenv(WS_MANAGER_MODE_ENV, "").strip().lower()
    return "builtin" if raw in {"builtin", "default"} else "custom"


class HomeOSAsyncManager(AsyncManager):
    """单 task 顺序投递的 Socket.IO 管理器。"""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        #: 累计「单收件人发送失败」次数。
        #:
        #: 自定义投递会在这里吞掉每个收件人的异常（一条失败不该中断整轮广播），于是
        #: ``emit`` 永远不抛 —— 调用方看到的就是「全部成功」，即使一个字节都没送出去。
        #: 用它做前/后差值，才能判断这一轮到底有没有失败。
        self.failed_send_count = 0

    async def emit(
        self,
        event: str,
        data: Any = None,
        namespace: str | None = None,
        room: str | list[str] | None = None,
        skip_sid: str | list[str] | None = None,
        callback: Any = None,
        to: str | list[str] | None = None,
        **kwargs: Any,
    ) -> None:
        if callback:
            await self._emit_with_callback(event, data, namespace, room, skip_sid, callback, to, **kwargs)
            return

        room = to or room
        if namespace not in self.rooms:
            return
        eio_packets = self._encode_event(event, data, namespace)
        await self._send_to_participants(namespace, room, skip_sid, eio_packets)

    async def _emit_with_callback(
        self,
        event: str,
        data: Any,
        namespace: str | None,
        room: str | list[str] | None,
        skip_sid: str | list[str] | None,
        callback: Any,
        to: str | list[str] | None,
        **kwargs: Any,
    ) -> None:
        # callback 需要为每个收件人生成唯一 ack id，不能共享同一份编码载荷。
        await super().emit(
            event,
            data,
            namespace,
            room=room,
            skip_sid=skip_sid,
            callback=callback,
            to=to,
            **kwargs,
        )

    def _encode_event(self, event: str, data: Any, namespace: str | None) -> list[eio_packet.Packet]:
        """按 socket.io 语义把 data 归一化后只编码一次。"""
        server = self.server
        if server is None:  # AsyncManager.server 在未 bind 时为 None（类型上是 Optional）
            return []
        if isinstance(data, tuple):
            payloads = list(data)
        elif data is not None:
            payloads = [data]
        else:
            payloads = []
        encoded_packet = server.packet_class(packet.EVENT, namespace=namespace, data=[event, *payloads]).encode()
        if not isinstance(encoded_packet, list):
            encoded_packet = [encoded_packet]
        return [eio_packet.Packet(eio_packet.MESSAGE, payload) for payload in encoded_packet]

    async def _send_to_participants(
        self,
        namespace: str | None,
        room: str | list[str] | None,
        skip_sid: str | list[str] | None,
        eio_packets: list[eio_packet.Packet],
    ) -> None:
        skipped = skip_sid if isinstance(skip_sid, list) else [skip_sid]
        for sid, eio_sid in self.get_participants(namespace, room):
            if sid in skipped:
                continue
            for eio_pkt in eio_packets:
                await self._send_one(eio_sid, eio_pkt)

    async def _send_one(self, eio_sid: str, eio_pkt: eio_packet.Packet) -> None:
        server = self.server
        if server is None:  # 未 bind：没有可写的传输层，按「这一轮没有收件人」处理
            return
        try:
            await server._send_eio_packet(eio_sid, eio_pkt)
        except Exception as exc:  # 单个收件人失败不能中断整轮广播
            self.failed_send_count += 1
            logger = getattr(server, "logger", None)
            if logger is not None:
                logger.warning("Socket.IO 发送失败 eio_sid=%s: %s", eio_sid, exc)
