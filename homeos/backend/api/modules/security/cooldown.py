"""通知 / 联动冷却服务（对齐 ``common/alert-support/notification-cooldown.service.ts``）。

进程内 L1 缓存 + 事件总线广播，**可选**持久化到 ``runtime_kv``：

- 没有持久化时，进程重启会把冷却全部清空 —— 崩溃循环会变成「每重启一次就重发一轮告警」；
- 传入 ``session_factory`` 后，启动期通过 ``await preload()`` 异步载入未过期条目；写入时
  由后台防抖任务落盘（避免每条通知一次 DB 写，也避免事件循环同步 SQLite）。
"""

from __future__ import annotations

import asyncio
import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor

from .bus import LocalEventBus
from ...platform.database.runtime_kv import load_runtime_kv, persist_runtime_kv

logger = logging.getLogger("homeos.security.cooldown")

COOLDOWN_SET_EVENT = "homeos.cooldownSet"

#: 冷却持久化的 ``runtime_kv`` 键。
COOLDOWN_KV_KEY = "security.cooldown.v1"

#: 落盘最短间隔（秒）：冷却写入很频繁，每条都落盘会把它变成 DB 热点。
_PERSIST_MIN_INTERVAL_SECONDS = 5.0

#: 冷却 dedupKey 的命名空间前缀集合（用于批量清理）。
_COOLDOWN_PREFIXES = (
    "notify:",
    "energy:",
    "water:",
    "security:",
    "clientPower:",
    "weather:",
)


class NotificationCooldownService:
    def __init__(self, bus: LocalEventBus | None = None, session_factory=None) -> None:
        self._cache: dict[str, float] = {}
        self._lock = threading.RLock()
        self._bus = bus
        self._session_factory = session_factory
        self._loaded = session_factory is None
        self._loading = False
        self._load_scheduled = False
        self._last_persist_at = 0.0
        self._loop: asyncio.AbstractEventLoop | None = None
        self._persist_handle: asyncio.TimerHandle | None = None
        self._executor: ThreadPoolExecutor | None = None
        if bus is not None:
            bus.on(COOLDOWN_SET_EVENT, self.handle_cooldown_set)

    # ------------------------------------------------------------------ 载入
    def _load_raw(self) -> dict | None:
        if self._session_factory is None:
            return None
        try:
            with self._session_factory() as session:
                raw = load_runtime_kv(session, COOLDOWN_KV_KEY)
        except Exception:  # 读失败就按空缓存继续，冷却只是抑制手段，不能阻断通知
            logger.debug("载入冷却记录失败，按空缓存继续", exc_info=True)
            return None
        return raw if isinstance(raw, dict) else None

    def _merge_loaded(self, raw: dict | None) -> int:
        if not raw:
            return 0
        now = time.time() * 1000
        restored = 0
        with self._lock:
            for key, until in raw.items():
                if not isinstance(key, str) or not isinstance(until, (int, float)):
                    continue
                if until > now:
                    current = self._cache.get(key)
                    if current is None or float(until) > current:
                        self._cache[key] = float(until)
                    restored += 1
        return restored

    async def preload(self) -> None:
        """启动期显式异步载入尚未过期的冷却条目（幂等，不阻塞事件循环）。"""
        self._loop = asyncio.get_running_loop()
        if self._loaded or self._session_factory is None or self._loading:
            return
        self._loading = True
        try:
            raw = await asyncio.to_thread(self._load_raw)
            restored = self._merge_loaded(raw)
            if restored:
                logger.info("已恢复冷却记录 %s 条", restored)
        finally:
            self._loading = False
            self._loaded = True

    async def _run_deferred_preload(self) -> None:
        try:
            await self.preload()
        finally:
            self._load_scheduled = False

    def _ensure_loaded(self) -> None:
        """首次使用时**不执行同步 IO**：已加载则直接返回，未加载则调度后台载入。"""
        with self._lock:
            if self._loaded or self._loading or self._load_scheduled or self._session_factory is None:
                return
            self._load_scheduled = True
        loop = self._loop
        if loop is None:
            try:
                loop = asyncio.get_running_loop()
            except RuntimeError:
                loop = None
        if loop is None or loop.is_closed() or not loop.is_running():
            with self._lock:
                self._load_scheduled = False
            return
        self._loop = loop

        def _schedule() -> None:
            try:
                loop.create_task(self._run_deferred_preload())
            except Exception:
                with self._lock:
                    self._load_scheduled = False
                logger.debug("调度冷却记录载入失败", exc_info=True)

        try:
            running = asyncio.get_running_loop()
        except RuntimeError:
            running = None
        if running is loop:
            _schedule()
        else:
            try:
                loop.call_soon_threadsafe(_schedule)
            except RuntimeError:
                with self._lock:
                    self._load_scheduled = False

    # ------------------------------------------------------------------ 落盘
    def _snapshot(self) -> dict[str, float]:
        cutoff = time.time() * 1000
        with self._lock:
            return {key: until for key, until in self._cache.items() if until > cutoff}

    def _persist_snapshot(self, snapshot: dict[str, float]) -> None:
        if self._session_factory is None:
            return
        try:
            persist_runtime_kv(self._session_factory, COOLDOWN_KV_KEY, snapshot)
        except Exception:  # 落盘属增强：失败只影响重启后的抑制效果
            logger.debug("冷却记录落盘失败", exc_info=True)

    def _submit_persist(self) -> None:
        snapshot = self._snapshot()
        if self._executor is None:
            self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="cooldown-persist")
        try:
            self._executor.submit(self._persist_snapshot, snapshot)
        except RuntimeError:
            logger.debug("冷却落盘线程池已关闭，跳过本次落盘", exc_info=True)

    async def _persist_async(self) -> None:
        await asyncio.to_thread(self._persist_snapshot, self._snapshot())

    def _fire_persist(self) -> None:
        self._persist_handle = None
        loop = self._loop
        if loop is None or loop.is_closed():
            self._submit_persist()
            return
        try:
            loop.create_task(self._persist_async())
        except RuntimeError:
            self._submit_persist()

    def _arm_persist(self, loop: asyncio.AbstractEventLoop, delay: float) -> None:
        if self._persist_handle is not None:
            self._persist_handle.cancel()
        self._persist_handle = loop.call_later(delay, self._fire_persist)

    def _persist(self, force: bool = False) -> None:
        if self._session_factory is None:
            return
        now = time.time()
        with self._lock:
            if not force and now - self._last_persist_at < _PERSIST_MIN_INTERVAL_SECONDS:
                return
            delay = 0.0 if force else max(0.0, _PERSIST_MIN_INTERVAL_SECONDS - (now - self._last_persist_at))
            self._last_persist_at = now
        loop = self._loop
        if loop is None:
            try:
                loop = asyncio.get_running_loop()
            except RuntimeError:
                loop = None
        if loop is not None and not loop.is_closed() and loop.is_running():
            self._loop = loop
            try:
                running = asyncio.get_running_loop()
            except RuntimeError:
                running = None
            if running is loop:
                self._arm_persist(loop, delay)
            else:
                try:
                    loop.call_soon_threadsafe(self._arm_persist, loop, delay)
                except RuntimeError:
                    self._submit_persist()
            return
        # 没有可用事件循环（同步测试 / 非 async 上下文）：交给单线程执行器，不阻塞调用方。
        self._submit_persist()

    async def flush(self, force: bool = True) -> None:
        """停机 / 手动刷新：取消挂起定时器并把当前快照落盘一次。"""
        loop = self._loop
        if loop is not None and not loop.is_closed():
            try:
                running = asyncio.get_running_loop()
            except RuntimeError:
                running = None
            if running is loop:
                if self._persist_handle is not None:
                    self._persist_handle.cancel()
                    self._persist_handle = None
            else:
                try:
                    loop.call_soon_threadsafe(self._cancel_persist_handle)
                except RuntimeError:
                    pass
        if self._session_factory is None:
            return
        if not force and self._last_persist_at and time.time() - self._last_persist_at < _PERSIST_MIN_INTERVAL_SECONDS:
            return
        self._last_persist_at = time.time()
        await asyncio.to_thread(self._persist_snapshot, self._snapshot())

    def _cancel_persist_handle(self) -> None:
        if self._persist_handle is not None:
            self._persist_handle.cancel()
            self._persist_handle = None

    async def shutdown(self) -> None:
        """关闭钩子：取消挂起任务、强制落盘一次并释放持久化执行器。"""
        self._cancel_persist_handle()
        await self.flush(force=True)
        executor = self._executor
        self._executor = None
        if executor is not None:
            await asyncio.to_thread(executor.shutdown, wait=True)

    @staticmethod
    def _full_key(namespace: str, key: str) -> str:
        return f"{namespace}:{key}"

    def is_in_cooldown(self, namespace: str, key: str) -> bool:
        self._ensure_loaded()
        full = self._full_key(namespace, key)
        with self._lock:
            until = self._cache.get(full)
            if not until:
                return False
            if time.time() * 1000 >= until:
                self._cache.pop(full, None)
                return False
        return True

    def set_cooldown(self, namespace: str, key: str, minutes: float) -> None:
        self._ensure_loaded()
        full = self._full_key(namespace, key)
        try:
            valid = float(minutes)
        except (TypeError, ValueError):  # fmt: skip
            valid = 0.0
        if not (valid > 0):
            with self._lock:
                self._cache.pop(full, None)
            if self._bus is not None:
                self._bus.emit_soon(COOLDOWN_SET_EVENT, {"key": full, "until": 0})
            self._persist(force=True)
            return
        until = time.time() * 1000 + valid * 60_000
        with self._lock:
            self._cache[full] = until
        if self._bus is not None:
            self._bus.emit_soon(COOLDOWN_SET_EVENT, {"key": full, "until": until})
        self._persist()

    def handle_cooldown_set(self, payload: dict | None) -> None:
        if not isinstance(payload, dict):
            return
        key = payload.get("key")
        until = payload.get("until")
        if not isinstance(key, str) or not isinstance(until, (int, float)):
            return
        with self._lock:
            if until <= 0:
                self._cache.pop(key, None)
                return
            current = self._cache.get(key)
            if current is None or until > current:
                self._cache[key] = float(until)

    def prune_expired(self) -> int:
        self._ensure_loaded()
        now = time.time() * 1000
        removed = 0
        with self._lock:
            for key, until in list(self._cache.items()):
                if any(key.startswith(prefix) for prefix in _COOLDOWN_PREFIXES) and until <= now:
                    self._cache.pop(key, None)
                    removed += 1
        if removed:
            logger.debug("清理过期冷却记录 %s 条", removed)
        return removed
