"""通知条数软上限清理 helper。"""
from __future__ import annotations

import asyncio
import contextlib
from collections.abc import Callable
from typing import Any

from sqlalchemy import delete, func, select

from .pipeline_format import logger
from ....platform.database.models import Notification

PRUNE_DEBOUNCE_MS = 500
PRUNE_BATCH_SIZE = 200


class NotificationPruneHelper:
    def __init__(
        self,
        session_factory: Callable[[], Any],
        get_cfg: Callable[[], dict[str, Any]],
    ) -> None:
        self._session_factory = session_factory
        self._get_cfg = get_cfg
        self._in_flight: asyncio.Task[None] | None = None
        self._needs_rerun = False
        self._debounce_handle: asyncio.TimerHandle | None = None
        #: 停机标记：dispose 之后既要挡住新的防抖调度，也要挡住 in-flight 任务在finally 里因 _needs_rerun 再次 schedule 出一条新的定时器。
        self._disposed = False

    # 调度
    def schedule_prune_old_notifications(self) -> None:
        """调度通知条数软上限清理（防抖 500ms）。"""
        if self._disposed or self._debounce_handle is not None:
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        self._debounce_handle = loop.call_later(PRUNE_DEBOUNCE_MS / 1000, self._run_when_idle)

    def _run_when_idle(self) -> None:
        self._debounce_handle = None
        if self._disposed:
            return
        if self._in_flight is not None and not self._in_flight.done():
            self._needs_rerun = True
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        self._in_flight = loop.create_task(self._run_coalesced())

    async def _run_coalesced(self) -> None:
        try:
            while True:
                self._needs_rerun = False
                await asyncio.to_thread(self._prune_old_notifications_sync)
                if not self._needs_rerun:
                    break
        except Exception as exc:
            logger.warning("清理过期通知失败: %s", exc)
        finally:
            self._in_flight = None
            if self._needs_rerun and not self._disposed:
                self._needs_rerun = False
                self.schedule_prune_old_notifications()

    async def dispose(self) -> None:
        """模块销毁时清理防抖定时器，并取消/等待在途清理任务。

        只 cancel 防抖而不碰 _in_flight 时，停机瞬间正在跑的 DELETE 事务会
        变成无人等待的孤儿任务；数据库随后 dispose，任务在关闭的引擎上抛错。
        """
        self._disposed = True
        if self._debounce_handle is not None:
            self._debounce_handle.cancel()
            self._debounce_handle = None
        task = self._in_flight
        self._in_flight = None
        if task is not None and not task.done():
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await task

    def _prune_old_notifications_sync(self) -> None:
        maximum = int(self._get_cfg().get("maxNotifications") or 500)
        batch = PRUNE_BATCH_SIZE
        total_deleted = 0
        with self._session_factory() as session:
            count = int(session.execute(select(func.count()).select_from(Notification)).scalar() or 0)
            excess = count - maximum
            if excess <= 0:
                return
            # 优先清理已读，不够再从最旧的未读补；每批一条 DELETE ... WHERE id IN (SELECT ...)。
            pending = excess
            while pending > 0:
                removed = self._delete_oldest(session, read_only=True, limit=min(pending, batch))
                if removed <= 0:
                    break
                total_deleted += removed
                pending -= removed
            remaining = max(0, excess - total_deleted)
            while remaining > 0:
                removed = self._delete_oldest(session, read_only=False, limit=min(remaining, batch))
                if removed <= 0:
                    break
                total_deleted += removed
                remaining -= removed
            if total_deleted > 0:
                session.commit()
        if total_deleted > 0:
            logger.info("通知数量超过保留上限，已自动清理 %s 条（优先清理已读）", total_deleted)

    @staticmethod
    def _delete_oldest(session: Any, *, read_only: bool, limit: int) -> int:
        """删除最旧的 ``limit`` 条（``read_only`` 决定只删已读/只删未读）。"""
        if limit <= 0:
            return 0
        oldest_ids = (
            select(Notification.id)
            .where(Notification.read.is_(read_only))
            .order_by(Notification.created_at.asc())
            .limit(limit)
        )
        result = session.execute(delete(Notification).where(Notification.id.in_(oldest_ids)))
        return max(0, int(result.rowcount or 0))
