#!/usr/bin/env python3
"""扫地机位置：共享读取的最短间隔、坐标哨兵过滤与降级语义。

回归背景：0.9.2 新增 ``GET /api/v1/ha/vacuum/position``，多块墙屏按 10 秒轮询同一实体。
若每次都直连 HA，一个三屏家庭就是 18 次/分钟。这里钉住三条：

1. **最短间隔**：同实体间隔内复用上一份结果（并标 `stale`），不再发起读取；
2. **哨兵过滤**：`-1/-1`、NaN、超出 ±1e6 的坐标一律视为「未知」；
3. **降级**：读不到位置时返回 `available: false`，不抛错（地图只是不画机器人）。
"""

from __future__ import annotations

import asyncio

from _selftest_support import check, ensure_repo_on_path, report

ensure_repo_on_path()

from homeos.backend.src.domains.ha.integration.vacuum_position import (
    MAX_COORDINATE,
    MIN_INTERVAL,
    VacuumPositionReads,
)


class _FakeHub:
    """记录被读了几次的最小 StateHub 替身。"""

    def __init__(self, states: list[dict]) -> None:
        self.states = states
        self.calls = 0

    async def snapshot(self, entity_ids: list[str]) -> list[dict]:
        self.calls += 1
        return [state for state in self.states if state.get('entityId') in entity_ids]


def _state(x: object, y: object, entity_id: str = 'vacuum.robot') -> dict:
    return {'entityId': entity_id, 'attributes': {'vacuum_position': {'x': x, 'y': y}}}


def test_shared_min_interval() -> None:
    hub = _FakeHub([_state(10, 20)])
    reads = VacuumPositionReads()

    async def scenario() -> tuple[dict, dict, dict]:
        first = await reads.read(hub, 'vacuum.robot')
        second = await reads.read(hub, 'vacuum.robot')
        # 把时间戳推回过去，模拟「间隔已过」。
        entry = reads._entries['vacuum.robot']
        entry.updated_at -= MIN_INTERVAL + 1
        third = await reads.read(hub, 'vacuum.robot')
        return first, second, third

    first, second, third = asyncio.run(scenario())
    check('首次读取返回坐标', first['available'] and first['x'] == 10 and first['y'] == 20, repr(first))
    check('首次不可标 stale', first['stale'] is False)
    check('间隔内复用不重复读', hub.calls == 2, f'calls={hub.calls}')
    check('间隔内标 stale', second['stale'] is True)
    check('间隔后重新读取', third['stale'] is False)


def test_sentinel_filtering() -> None:
    reads = VacuumPositionReads()

    async def read_one(x: object, y: object) -> dict:
        return await reads.read(_FakeHub([_state(x, y)]), 'vacuum.robot')

    for x, y, label in (
        (-1, -1, 'HA 未知哨兵 -1/-1'),
        (float('nan'), 5, 'NaN 坐标'),
        (MAX_COORDINATE + 1, 0, '超出坐标上限'),
    ):
        payload = asyncio.run(read_one(x, y))
        check(f'{label} 视为未知', payload['available'] is False, repr(payload))
        # 同一实体缓存会在间隔内复用；这里换个实体名避免互相干扰。
        reads = VacuumPositionReads()

    payload = asyncio.run(VacuumPositionReads().read(_FakeHub([]), 'vacuum.robot'))
    check('读不到快照时降级不可用', payload['available'] is False and payload['x'] is None, repr(payload))


def test_entity_cap() -> None:
    reads = VacuumPositionReads()
    hub = _FakeHub([])
    for index in range(300):
        asyncio.run(reads.read(hub, f'vacuum.robot_{index}'))
    check('实体缓存有上限', len(reads._entries) <= 256, f'entries={len(reads._entries)}')


def main() -> int:
    test_shared_min_interval()
    test_sentinel_filtering()
    test_entity_cap()
    report('扫地机位置共享读取')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
