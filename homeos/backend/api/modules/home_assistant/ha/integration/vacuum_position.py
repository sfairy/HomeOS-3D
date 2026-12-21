"""Bounded, shared reads of the Roborock diagnostic position service.

对齐上游 ``app.ha.vacuum_position``：同一 ``(HA base_url, entity_id)`` 在最短间隔内
共享同一个后台读取任务，任务结果按调用方传入的会话（来源身份、纪元、实体活动态）
隔离；会话变化或结果不再新鲜时返回 ``None``（路由层转成 204）。
"""

from __future__ import annotations

import asyncio
import math
from dataclasses import dataclass
from time import monotonic
from typing import Any

from .client import HAClientError

#: 同一实体两次真正读取之间的最短间隔（秒）。
MIN_INTERVAL = 8
#: 位置读取的任务表上限（超过后不再接纳新实体）。
MAX_ENTITIES = 256
#: 单次读取的超时（秒）—— 防止一个卡住的实体拖住整条轮询。
REQUEST_TIMEOUT = 10
#: 坐标绝对值上限：超过视为哨兵/非法值。
MAX_COORDINATE = 1_000_000.0


@dataclass
class PositionRead:
    started: float
    session: tuple[Any, ...]
    task: asyncio.Task[dict[str, float] | None]


class RoborockPositionReads:
    """按 ``(client.base_url, entity_id)`` 共享的位置读取器（挂在 ``app.state``）。"""

    def __init__(self) -> None:
        self._reads: dict[tuple[str, str], PositionRead] = {}

    async def get(
        self,
        client: Any,
        session: tuple[Any, ...],
        entity_id: str,
    ) -> dict[str, float] | None:
        key = (str(client.base_url).rstrip("/"), entity_id)
        now = monotonic()
        for old_key, read in list(self._reads.items()):
            if read.task.done() and now - read.started >= MIN_INTERVAL:
                del self._reads[old_key]
        read = self._reads.get(key)
        if read is None:
            if len(self._reads) >= MAX_ENTITIES:
                return None
            task = asyncio.create_task(_read_position(client, entity_id))
            task.add_done_callback(_observe_failure)
            read = PositionRead(started=now, session=session, task=task)
            self._reads[key] = read
        if read.session != session:
            return None
        return await asyncio.shield(read.task)


def _observe_failure(task: asyncio.Task[Any]) -> None:
    if not task.cancelled():
        task.exception()


async def _read_position(client: Any, entity_id: str) -> dict[str, float] | None:
    async with asyncio.timeout(REQUEST_TIMEOUT):
        payload = await client.call_service(
            "roborock",
            "get_vacuum_current_position",
            entity_id,
            {},
        )
    response = payload.get("service_response") if isinstance(payload, dict) else None
    if isinstance(response, dict) and entity_id in response:
        response = response[entity_id]
    if not isinstance(response, dict):
        raise HAClientError("石头集成未返回扫地机位置。")
    position: dict[str, float] = {}
    for axis in ("x", "y"):
        raw_value = response.get(axis)
        if isinstance(raw_value, bool) or not isinstance(raw_value, (float, int)):
            raise HAClientError("石头集成返回的扫地机坐标无效。")
        value: float = float(raw_value)
        if not (-MAX_COORDINATE <= value <= MAX_COORDINATE) or not math.isfinite(value):
            raise HAClientError("石头集成返回的扫地机坐标无效。")
        position[axis] = value
    return position


__all__ = [
    "MAX_COORDINATE",
    "MAX_ENTITIES",
    "MIN_INTERVAL",
    "REQUEST_TIMEOUT",
    "PositionRead",
    "RoborockPositionReads",
]
