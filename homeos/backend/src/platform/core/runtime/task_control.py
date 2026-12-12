"""后台任务的启动/停止骨架。

项目里有多个「长驻轮询任务」类（留存清理、天气轮询、客户端在线探测…），它们的
``stop`` 都是同一段：置停止标志 → cancel → await 吞掉取消异常 → 清句柄。

抽出来的理由不只是去重：这段里最容易写错的是 ``except``，少写 ``asyncio.CancelledError``
会让「正常取消」被当成异常冒泡到事件循环，在关闭日志里留下一串假错误。

``base_exception`` 刻意捕获 ``Exception``：任务体里可能抛出业务异常而尚未被 await，
不 await 会让任务对象在 GC 时打出 "Task exception was never retrieved"。
"""

from __future__ import annotations

import asyncio
import contextlib
from typing import Any

__all__ = ["cancel_task"]


async def cancel_task(task: asyncio.Task[Any] | None) -> None:
    """取消并等待任务结束；``None`` 时什么也不做。

    与原先各处的 ``except (asyncio.CancelledError, Exception)`` **行为一致**：
    那个元组在 Python 3.8+ 里实际只等于 ``Exception``（``CancelledError`` 已改为继承
    ``BaseException``，写进元组是历史遗留、并不生效）。这里直接写 ``Exception`` 以避免
    误以为「取消了就会被吞掉」—— 真正的 ``CancelledError`` 仍然会向调用方传播，
    这是 asyncio 的预期语义（取消要能被上层看到）。

    不 await 也不行：任务体里可能已经抛出业务异常而尚未被取走，不 await 会在对象回收时
    打出 "Task exception was never retrieved"。
    """
    if task is None:
        return
    task.cancel()
    with contextlib.suppress(Exception):
        await task
