from __future__ import annotations

import asyncio
import logging
import time
from typing import Any

from ..state.store import MemoryStateStore, SharedStateStore
from ....platform.runtime.numbers import number_or_none

logger = logging.getLogger("homeos.agent.cooldown")

#: 命名空间前缀：通知冷却与设备关停冷却各占一份，互不覆盖
DEFAULT_NAMESPACE = "agent.cooldown"


class SendCooldown:
    """「同一 key 在 cooldown 秒内最多成功投递一次」的共享闸门。"""

    def __init__(
        self,
        store: SharedStateStore | None = None,
        namespace: str = DEFAULT_NAMESPACE,
    ) -> None:
        #: 未注入共享状态库时退化为进程内实现：单进程部署语义与改动前完全一致
        self._store: SharedStateStore = store or MemoryStateStore()
        self._namespace = namespace

    @property
    def shared(self) -> bool:
        """当前是否跨进程共享（日志 / 诊断用）。"""
        return bool(getattr(self._store, "shared", False))

    def bind_store(self, store: SharedStateStore | None) -> None:
        """装配后期注入共享状态库（看门狗 / 主动管家先于共享状态构造）。"""
        if store is not None:
            self._store = store

    # 冷却窗口
    def last_sent(self, key: str) -> float | None:
        """上次成功发送的 Unix 时间；没有记录返回 ``None``。"""
        return number_or_none(self._store.get(self._namespace, key))

    def is_cooling(self, key: str, cooldown_seconds: float, now: float | None = None) -> bool:
        """只读判断是否仍在冷却窗口内（用于跳过昂贵的数据读取）。"""
        last = self.last_sent(key)
        if last is None:
            return False
        moment = time.time() if now is None else now
        return moment - last < max(0.0, float(cooldown_seconds))

    def try_acquire(self, key: str, cooldown_seconds: float, now: float | None = None) -> bool:
        """占用一次发送机会：冷却内返回 ``False``，否则登记当前时间并返回 ``True``。

        判定与登记在同一次 ``mutate`` 里完成，多 worker 同时命中时只有一个能拿到。
        """
        moment = time.time() if now is None else now
        window = max(0.0, float(cooldown_seconds))

        def _apply(old: Any) -> tuple[float, bool]:
            last = number_or_none(old)
            if last is not None and moment - last < window:
                return last, False
            return moment, True

        try:
            result = self._store.mutate(self._namespace, key, _apply, ttl_seconds=window or None)
        except Exception as exc:  # 状态库异常不能演变成「以后再也不提醒」
            logger.warning("冷却状态读写失败,本次按放行处理: key=%s (%s)", key, exc)
            return True
        if result is None:
            # sqlite 实现仅在事务失败时返回 None：宁可多发一次，也不要静默不再提醒
            logger.warning("冷却状态写入失败,本次按放行处理: key=%s", key)
            return True
        return bool(result)

    def release(self, key: str) -> None:
        """归还窗口（发送失败 / 被免打扰拦下时调用），避免白白吃掉一个冷却周期。"""
        try:
            self._store.delete(self._namespace, key)
        except Exception as exc:  # 归还失败只会多等一个窗口，不影响主流程
            logger.debug("冷却状态释放失败: key=%s (%s)", key, exc)

    # 异步包装：共享状态库可能是跨进程 SQLite，事件循环内统一走线程池。
    async def is_cooling_async(self, key: str, cooldown_seconds: float, now: float | None = None) -> bool:
        return await asyncio.to_thread(self.is_cooling, key, cooldown_seconds, now)

    async def try_acquire_async(self, key: str, cooldown_seconds: float, now: float | None = None) -> bool:
        return await asyncio.to_thread(self.try_acquire, key, cooldown_seconds, now)

    async def release_async(self, key: str) -> None:
        await asyncio.to_thread(self.release, key)


__all__ = ["DEFAULT_NAMESPACE", "SendCooldown"]
