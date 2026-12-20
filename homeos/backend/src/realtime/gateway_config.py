"""实时网关配置与 Socket.IO 传输辅助。"""
from __future__ import annotations

import logging

logger = logging.getLogger("homeos.realtime.gateway")

import os
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

import msgpack
from engineio import packet as eio_packet
from socketio import msgpack_packet, packet
from socketio.async_manager import AsyncManager
from sqlalchemy.orm import Session

from ..platform.core.db.json_field import object_field
from ..platform.core.runtime.app_config import load_raw_config
from ..platform.core.runtime.concurrency import gather_map
from ..platform.security.entity_access import (
    WS_PUSH_CRITICAL_DOMAINS,
)

# 这些实例字段由组合方 ``RealtimeGateway.__init__`` 初始化；mixin 只提供方法，不重复声明默认值（那会在类上留下共享可变对象）。
# pyright: reportUninitializedInstanceVariable=false


if TYPE_CHECKING:
    pass


def _ext_hook(code: int, data: bytes):
    if code == 0:
        return data
    return msgpack.ExtType(code, data)


_INSTALLED = False
_ENCODE_CACHE_PATCHED = False


def _install_engineio_b64_encode_cache_fix() -> None:
    """让 Packet.encode 的缓存按 b64 模式区分，避免 bytes/str 混入 Payload.encode。"""
    global _ENCODE_CACHE_PATCHED
    if _ENCODE_CACHE_PATCHED:
        return
    from engineio.packet import Packet

    original_encode = Packet.encode

    def encode(self, b64=False):
        cached = self.encode_cache
        if cached is not None:
            # polling（b64=True）需要 str；websocket 二进制（b64=False）需要 bytes。
            if (b64 and isinstance(cached, (bytes, bytearray))) or (
                (not b64) and getattr(self, "binary", False) and isinstance(cached, str)
            ):
                self.encode_cache = None
        return original_encode(self, b64=b64)

    Packet.encode = encode
    _ENCODE_CACHE_PATCHED = True


def install_msgpack_ext_hook() -> None:
    """幂等安装 ext_hook 与 engineio 编码缓存补丁（重复调用无副作用）。"""
    global _INSTALLED
    _install_engineio_b64_encode_cache_fix()
    if _INSTALLED:
        return
    # engineio 用类属性做扩展钩子；直接赋值会触发动态属性告警（见 B010 口径）。
    setattr(msgpack_packet.MsgPackPacket, "ext_hook", _ext_hook)  # noqa: B010
    _INSTALLED = True


@dataclass(frozen=True)
class WsPushConfig:
    critical_domains: tuple[str, ...] = tuple(WS_PUSH_CRITICAL_DOMAINS)
    ha_sync_wait_ms: int = 90_000
    replay_chunk_size: int = 400
    cold_entity_on_demand: bool = True


@dataclass(frozen=True)
class StateStoreConfig:
    stale_threshold_ms: int = 12_000
    initial_states_priority_enabled: bool = True
    max_recent_changes: int = 3000


DEFAULT_WS_PUSH: dict[str, Any] = {
    "criticalDomains": list(WS_PUSH_CRITICAL_DOMAINS),
    "haSyncWaitMs": 90_000,
    "replayChunkSize": 400,
    "coldEntityOnDemand": True,
}
DEFAULT_STATE_STORE: dict[str, Any] = {
    "staleThresholdMs": 12_000,
    "initialStatesPriorityEnabled": True,
    "maxRecentChanges": 3000,
}


def _int_field(mapping: dict[str, Any], key: str, default: int) -> int:
    try:
        return int(mapping.get(key, default))
    except (TypeError, ValueError):  # fmt: skip
        logger.warning("ws 配置 %s 非法，回退默认值 %r", key, default)
        return default


def _bool_field(mapping: dict[str, Any], key: str, default: bool) -> bool:
    value = mapping.get(key, default)
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "on"}
    return default


def load_ws_push_config(session: Session) -> WsPushConfig:
    raw = load_raw_config(session)
    section = object_field(raw, "wsPush")
    merged = {**DEFAULT_WS_PUSH, **section}
    domains = merged.get("criticalDomains")
    return WsPushConfig(
        critical_domains=tuple(str(x) for x in domains)
        if isinstance(domains, list)
        else tuple(WS_PUSH_CRITICAL_DOMAINS),
        ha_sync_wait_ms=_int_field(merged, "haSyncWaitMs", DEFAULT_WS_PUSH["haSyncWaitMs"]),
        replay_chunk_size=_int_field(merged, "replayChunkSize", DEFAULT_WS_PUSH["replayChunkSize"]),
        cold_entity_on_demand=_bool_field(merged, "coldEntityOnDemand", DEFAULT_WS_PUSH["coldEntityOnDemand"]),
    )


def load_state_store_config(session: Session) -> StateStoreConfig:
    raw = load_raw_config(session)
    section = object_field(raw, "stateStore")
    merged = {**DEFAULT_STATE_STORE, **section}
    return StateStoreConfig(
        stale_threshold_ms=_int_field(merged, "staleThresholdMs", DEFAULT_STATE_STORE["staleThresholdMs"]),
        initial_states_priority_enabled=_bool_field(
            merged,
            "initialStatesPriorityEnabled",
            DEFAULT_STATE_STORE["initialStatesPriorityEnabled"],
        ),
        max_recent_changes=_int_field(merged, "maxRecentChanges", DEFAULT_STATE_STORE["maxRecentChanges"]),
    )


WS_MANAGER_MODE_ENV = "HOMEOS_WS_MANAGER"


def resolve_ws_manager_mode() -> str:
    """返回 ``custom``（默认）或 ``builtin``；``builtin`` 用于快速回滚。"""
    raw = os.getenv(WS_MANAGER_MODE_ENV, "").strip().lower()
    return "builtin" if raw in {"builtin", "default"} else "custom"


class HomeOSAsyncManager(AsyncManager):
    """单 task 顺序投递的 Socket.IO 管理器。"""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        #: 累计「单收件人发送失败」次数。自定义投递会在这里吞掉每个收件人的异常（一条失败不该中断整轮广播），于是``emit`` 永远不抛 —— 调用方看到的就是「全部成功」，即使一个字节都没送出去。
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
        skipped_set = {sid for sid in (skip_sid if isinstance(skip_sid, list) else [skip_sid]) if sid}
        targets = [
            (sid, eio_sid)
            for sid, eio_sid in self.get_participants(namespace, room)
            if sid not in skipped_set
        ]
        if not targets:
            return

        async def send_participant(item: tuple[str, str], _index: int) -> None:
            _sid, eio_sid = item
            for eio_pkt in eio_packets:
                await self._send_one(eio_sid, eio_pkt)

        await gather_map(targets, send_participant, limit=32, return_exceptions=True)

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
