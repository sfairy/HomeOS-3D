"""扫地机位置的**有界共享读取**（上游 `ha/vacuum_position.py`）。

## 为什么需要一层缓存

墙屏、平板、手机各开一个展示页，每个都按 10 秒轮询位置。若每次轮询都直连 HA：
一个有三台屏的家庭就是 18 次/分钟，且 HA 的诊断服务调用本身不便宜。

这里按实体给一个**最短间隔**（8 秒）：间隔内的并发请求共享同一份结果，过期的旧值
仍然返回（带 `stale: true`），而不是让调用方等一个新请求 —— 位置本来就是「最近一次
观测」，宁可显示 10 秒前的位置，也不要让地图卡住。

## 数据来源

优先读状态快照里的 `vacuum_position` / `robot_position`（多数集成清扫时会推）。
没有属性时返回 `available: false`：本仓库不内置厂商诊断服务调用（那需要按 HA 集成
逐个适配），由前端决定是否隐藏机器人标记。
"""

from __future__ import annotations

import asyncio
import math
import time
from dataclasses import dataclass, field
from typing import Any

#: 同一实体两次真正读取之间的最短间隔（秒）。
MIN_INTERVAL = 8.0
#: 位置缓存的实体上限（超过就淘汰最旧）。
MAX_ENTITIES = 256
#: 单次读取的超时（秒）—— 防止一个卡住的实体拖住整条轮询。
REQUEST_TIMEOUT = 10.0
#: 坐标绝对值上限：超过视为哨兵值（HA 集成常以 `-1/-1` 表示「未知」）。
MAX_COORDINATE = 1_000_000.0

#: 位置可能出现的属性名（不同集成命名不一致）。
POSITION_ATTRIBUTES = ("vacuum_position", "robot_position", "position")


@dataclass
class _Entry:
    x: float | None = None
    y: float | None = None
    heading: float | None = None
    updated_at: float = 0.0
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)


def _coordinate(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    if math.isnan(number) or abs(number) > MAX_COORDINATE:  # NaN / 哨兵
        return None
    return number


def _extract(attributes: dict[str, Any]) -> tuple[float | None, float | None, float | None]:
    for name in POSITION_ATTRIBUTES:
        raw = attributes.get(name)
        if not isinstance(raw, dict):
            continue
        x = _coordinate(raw.get("x"))
        y = _coordinate(raw.get("y"))
        if x is None or y is None:
            continue
        # `-1/-1` 是 HA 集成约定俗成的「坐标未知」哨兵：单个数可能是合法坐标，
        # 两个同时为 -1 才判定为未知（否则机器人会被画在原点左下角）。
        if x == -1.0 and y == -1.0:
            continue
        heading = _coordinate(raw.get("angle", raw.get("heading")))
        return x, y, heading
    return None, None, None


class VacuumPositionReads:
    """按实体共享的位置读取器（进程内单例，挂在 ``app.state``）。"""

    def __init__(self, min_interval: float = MIN_INTERVAL) -> None:
        self.min_interval = min_interval
        self._entries: dict[str, _Entry] = {}

    def _entry(self, entity_id: str) -> _Entry:
        entry = self._entries.get(entity_id)
        if entry is None:
            if len(self._entries) >= MAX_ENTITIES:
                oldest = min(self._entries, key=lambda key: self._entries[key].updated_at)
                self._entries.pop(oldest, None)
            entry = _Entry()
            self._entries[entity_id] = entry
        return entry

    async def read(self, state_hub: Any, entity_id: str, project_id: str = "") -> dict[str, Any]:
        entry = self._entry(entity_id)
        now = time.monotonic()
        stale = False
        if now - entry.updated_at >= self.min_interval or entry.updated_at == 0.0:
            async with entry.lock:
                # 双重检查：等锁期间别人可能已经刷过了。
                if time.monotonic() - entry.updated_at >= self.min_interval or entry.updated_at == 0.0:
                    try:
                        snapshot = await asyncio.wait_for(state_hub.snapshot([entity_id]), timeout=REQUEST_TIMEOUT)
                    except (TimeoutError, Exception):
                        snapshot = []
                    for state in snapshot or []:
                        if not isinstance(state, dict) or state.get("entityId") != entity_id:
                            continue
                        x, y, heading = _extract(state.get("attributes") or {})
                        entry.x, entry.y, entry.heading = x, y, heading
                        break
                    entry.updated_at = time.monotonic()
        else:
            stale = True
        available = entry.x is not None and entry.y is not None
        return {
            "available": available,
            "x": entry.x,
            "y": entry.y,
            "heading": entry.heading,
            "stale": stale,
            "observedAt": entry.updated_at or None,
            "projectId": project_id or None,
        }


__all__ = [
    "MAX_COORDINATE",
    "MAX_ENTITIES",
    "MIN_INTERVAL",
    "POSITION_ATTRIBUTES",
    "REQUEST_TIMEOUT",
    "VacuumPositionReads",
]
