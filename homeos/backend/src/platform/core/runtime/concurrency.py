"""有上限的并发映射：把一批互相独立的 await 从串行换成并发。

为什么要有上限：设备多的时候「每台一次 HA 调用」如果串行，延迟会随设备数线性增长
（100 台就是几十秒）；但无上限的 gather 又会打满 HA 的 control_pool 与 httpx 连接池，
反而让所有人都变慢、还会触发对端限流。所以并发度必须是显式参数。

约定：

- 结果保序：results[i] 永远是 items[i] 的结果，与完成先后无关；
- worker 收到 (item, index)，需要下标时不必自己 enumerate；
- limit 夹到 [1, len(items)]，空列表直接返回 []，不创建任何任务；
- 默认首个异常直接上抛（gather 语义，其余任务被取消）；return_exceptions=True 时
  异常按位放回结果，调用方自己决定怎么聚合 —— 这正是「部分设备失败仍要给全量结果」
  的场景需要的。
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from typing import Any


def clamp_concurrency(limit: int, total: int) -> int:
    """把并发上限夹到「至少 1、至多总数」。"""
    if total <= 0:
        return 0
    return max(1, min(int(limit), total))


async def gather_map(
    items: list[Any],
    worker: Callable[[Any, int], Awaitable[Any]],
    *,
    limit: int,
    return_exceptions: bool = False,
) -> list[Any]:
    """并发执行 worker(item, index)，最多 limit 个同时在飞；结果保序。"""
    concurrency = clamp_concurrency(limit, len(items))
    if concurrency == 0:
        return []

    # 信号量在进入 worker 时扣减：上限约束的是「同时在飞的调用」，不是同时创建的任务数。
    semaphore = asyncio.Semaphore(concurrency)

    async def run(index: int) -> Any:
        async with semaphore:
            return await worker(items[index], index)

    return await asyncio.gather(
        *(run(index) for index in range(len(items))),
        return_exceptions=return_exceptions,
    )