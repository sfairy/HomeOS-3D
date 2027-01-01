"""全局事件日志：JSONL 落盘、敏感信息遮盖、查询与自动清理。"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import threading
import time
from collections import deque
from collections.abc import AsyncGenerator, Iterable
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from ...platform.runtime.log_redaction import safe_text

logger = logging.getLogger("homeos.logs.global_log")

from .log_events import (
    _accumulate_aggregates,
    _build_log_event,
    _collect_event,
    _encode_event,
    _event_signature,
    _mask_event,  # noqa: F401  # logs_selftest 经本模块导入
    _storage_diagnostic,
    _utc_now,
    event_context,
)
from .log_index import GlobalLogIndexMixin
from .log_query import GlobalLogQueryMixin


class GlobalLogStore(GlobalLogIndexMixin, GlobalLogQueryMixin):
    """存储在持久化数据目录中的 JSONL 事件日志。"""

    #: 延迟写入队列容量。满即丢弃并计数：热路径（中间件、长连接）宁可少一条诊断，也不能把事件循环卡在写盘上。
    DEFERRED_CAPACITY = 200

    def __init__(self, data_dir: Path, *, retention_days: int = 7, max_bytes: int = 5242880) -> None:
        self.directory = Path(data_dir) / "logs"
        self.path = self.directory / "global-events.jsonl"
        #: 侧车索引（逐行偏移 + 时间/级别/分类/事件 id/effective timestamp）；旧文件可懒回填。
        self.index_path = self.directory / "global-events.idx.jsonl"
        self._index: list[dict[str, Any]] | None = None
        self.retention_days = max(1, int(retention_days))
        self.max_bytes = max(65536, int(max_bytes))
        self._lock = threading.RLock()
        #: 后台落盘线程唤醒事件：append() 只入内存队列并置位，绝不在调用线程（通常是事件循环）里做 open/write/fsync。旧实现每条日志同步写盘，一个请求路径上的多条日志会直接叠加成事件循环的阻塞时间。
        self._wake = threading.Event()
        #: 落盘尝试计数 + 条件变量：flush() 用它等待「至少尝试过一次落盘」。
        self._flush_attempts = 0
        self._idle = threading.Condition()
        self._closed = False
        self._last_pruned_at = None
        self._recent_events = {}
        self._pending = deque(maxlen=2000)
        #: 延迟写入队列（只在 ``deferred_writes()`` 作用域内非空）。热路径把「写一条诊断」变成 ``put_nowait``，真正的落盘由单个 asyncio 任务顺序完成。
        self._deferred: asyncio.Queue[Any] | None = None
        #: 延迟队列满时的丢弃计数（与 ``_dropped_events`` 一起报进 ``storage_status``）。
        self._deferred_dropped = 0
        #: ``clear()`` 的代数：延迟队列里取号时的代际与当前不一致，说明这条事件是在「日志已被清空」之前入队的，必须丢弃 —— 否则清空后旧事件又冒出来。
        self._clear_generation = 0
        #: ``(mtime_ns, size) → 解析后的文件事件``：轮询读时避免每次重解析整个 JSONL。
        self._parsed_cache: tuple[tuple[int, int], list[dict[str, Any]]] | None = None
        #: 侧车索引分页统计缓存：``(过滤条件, 索引版本, 保留期分钟桶) -> (total, categories)``，避免翻页重复全量反向扫描。
        self._scan_stats_cache: dict[tuple[Any, ...], tuple[int, tuple[str, ...]]] = {}
        self._write_failures = 0
        self._dropped_events = 0
        self._last_error = None
        self._last_warning_at = None
        self._tail_checked = False
        try:
            self._prepare_directory()
        except OSError as error:
            self._io_failure(error)
        self._writer = threading.Thread(target=self._writer_loop, name="global-log-writer", daemon=True)
        self._writer.start()

    #: 写盘失败后的重试间隔（秒）：内存队列里的事件在下次 append 前不会丢。
    _WRITE_RETRY_SECONDS = 5.0

    def _writer_loop(self) -> None:
        """单写线程按序落盘；顺序由「单线程 + 同一把锁」保证。"""
        retry_wait: float | None = None
        while True:
            self._wake.wait(retry_wait)
            self._wake.clear()
            with self._lock:
                pending = bool(self._pending)
                if pending:
                    self._flush_pending()
                    self._flush_attempts += 1
                    pending = bool(self._pending)
                closed = self._closed
            with self._idle:
                self._idle.notify_all()
            if closed:
                return
            # 失败时定时重试；成功后阻塞到下一次 append 置位唤醒。
            retry_wait = self._WRITE_RETRY_SECONDS if pending else None

    def flush(self, timeout: float | None = 5.0) -> None:
        """阻塞等待待写队列落盘（供停机 / 测试；不在事件循环内调用）。"""
        with self._lock:
            target = self._flush_attempts + 1
        deadline = None if timeout is None else time.monotonic() + timeout
        with self._idle:
            self._wake.set()
            while True:
                with self._lock:
                    if not self._pending or self._flush_attempts >= target:
                        return
                if deadline is None:
                    self._idle.wait(0.05)
                    continue
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return
                self._idle.wait(remaining)

    def close(self, timeout: float | None = 5.0) -> None:
        """停机：最后一次落盘后结束写线程（幂等）。"""
        with self._idle:
            self._closed = True
            self._wake.set()
        writer = getattr(self, "_writer", None)
        if writer is not None and writer.is_alive() and threading.current_thread() is not writer:
            writer.join(timeout)

    def _prepare_directory(self) -> None:
        self.directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chmod(self.directory, 0o700)
        if self.path.exists():
            os.chmod(self.path, 0o600)

    def _io_failure(self, error: OSError) -> None:
        self._tail_checked = False
        self._write_failures += 1
        self._last_error = safe_text(error, limit=500)
        now = _utc_now()
        if self._last_warning_at is None or now - self._last_warning_at >= timedelta(seconds=30):
            _storage_diagnostic(f"全局日志存储不可用，暂存最近 2000 条事件：{self._last_error}")
            self._last_warning_at = now

    def storage_status(self) -> dict[str, Any]:
        with self._lock:
            return {
                "healthy": self._last_error is None,
                "retentionDays": self.retention_days,
                "maxBytes": self.max_bytes,
                "writeFailures": self._write_failures,
                "pendingEvents": len(self._pending),
                # 两处丢弃都要算上：内存队列满了丢的、延迟队列满了丢的，对用户是同一件事。
                "droppedEvents": self._dropped_events + self._deferred_dropped,
                "lastError": self._last_error,
            }

    @asynccontextmanager
    async def deferred_writes(self) -> AsyncGenerator[None]:
        """在整个 lifespan 内提供一个「尽力而为」的诊断写入口。

        热路径（中间件摘要、长连接状态、慢请求提示）不该在事件循环里等写盘锁：
        ``append_deferred`` 只做 ``put_nowait``，真正的 ``append`` 由这里的单个任务顺序
        执行。退出时先 ``queue.join()`` 把队列排空，再取消任务 —— 停机那几条日志不能丢。
        """
        queue: asyncio.Queue[Any] = asyncio.Queue(maxsize=self.DEFERRED_CAPACITY)
        self._deferred = queue
        writer = asyncio.create_task(self._write_deferred(queue), name="global-log-writer")
        try:
            yield None
        finally:
            self._deferred = None
            await queue.join()
            writer.cancel()
            await asyncio.gather(writer, return_exceptions=True)

    async def _write_deferred(self, queue: asyncio.Queue[Any]) -> None:
        """延迟队列的唯一消费者：逐条转换成一次普通写入。"""
        while True:
            args, context, generation = await queue.get()
            try:
                await self.append_async(*args, context=context, _generation=generation)
            except Exception as error:
                self._deferred_dropped += 1
                _storage_diagnostic(f"后台诊断事件写入失败：{safe_text(error, limit=500)}")
            finally:
                queue.task_done()

    def append_deferred(
        self,
        level: str,
        source: str,
        category: str,
        message: str,
        *,
        context: dict[str, Any] | None = None,
    ) -> None:
        """非阻塞写一条诊断：入队即返回，队列满时丢弃并计数。

        不能在 worker 线程里调用（``asyncio.Queue`` 不是线程安全的）；需要跨线程的路径
        继续用 ``append`` / ``append_async``。
        """
        queue = self._deferred
        if queue is None:
            return
        try:
            queue.put_nowait(
                (
                    (level, source, category, message),
                    {**event_context.get({}), **(context or {})},
                    self._clear_generation,
                )
            )
        except asyncio.QueueFull:
            self._deferred_dropped += 1

    def _merge_recent_event(self, signature: str, event: dict[str, Any], now: datetime) -> None:
        """5 秒内的同签名事件合并计数（保留首条 id / 时间戳），并顺带裁剪缓存。"""
        recent = self._recent_events.get(signature)
        if recent and (now - recent[0]) < timedelta(seconds=5):
            event["id"] = recent[1]["id"]
            event["timestamp"] = recent[1]["timestamp"]
            event["repeatCount"] = recent[1].get("repeatCount", 1) + 1
            event["lastTimestamp"] = now.isoformat()
            _accumulate_aggregates(event, recent[1])
            if event.get("clientTimestamp"):
                event["lastClientTimestamp"] = event["clientTimestamp"]
                event["clientTimestamp"] = recent[1].get("clientTimestamp", event["clientTimestamp"])
        self._recent_events[signature] = (now, event.copy())
        if len(self._recent_events) > 1000:
            cutoff = now - timedelta(seconds=5)
            self._recent_events = {key: value for key, value in self._recent_events.items() if value[0] >= cutoff}
            while len(self._recent_events) > 1000:
                self._recent_events.pop(next(iter(self._recent_events)))

    def _needs_separator_line(self) -> bool:
        """尾部若不是换行，落盘前得先补一个换行，避免两条 JSON 粘成一行。"""
        if self._tail_checked or not self.path.exists() or not self.path.stat().st_size:
            return False
        with self.path.open("rb") as source_file:
            source_file.seek(-1, os.SEEK_END)
            return source_file.read(1) != b"\n"

    def _flush_pending(self) -> None:
        """把待写队列原子落盘；失败时降级为内存暂存并记录 IO 故障。"""
        try:
            self._prepare_directory()
            index_ok = True
            try:
                self._ensure_index_locked()
            except OSError:
                index_ok = False
            separate_partial_line = self._needs_separator_line()
            try:
                base_offset = self.path.stat().st_size if self.path.exists() else 0
            except OSError:
                base_offset = 0
            offset = base_offset + (1 if separate_partial_line else 0)
            new_index_entries: list[dict[str, Any]] = []
            descriptor = os.open(self.path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
            with os.fdopen(descriptor, "ab") as output:
                if separate_partial_line:
                    output.write(b"\n")
                # 编码规则与 prune 共用 `_encode_event`：两处各写一份 JSON 参数，迟早出现「全量重写后的行比追加的短/长」这类不可解释的字节差。
                for pending in self._pending:
                    line = _encode_event(pending)
                    output.write(line)
                    entry = self._index_entry_for_event(pending, offset, len(line))
                    if entry is not None:
                        new_index_entries.append(entry)
                    offset += len(line)
                output.flush()
            self._pending.clear()
            self._tail_checked = True
            if index_ok and self._index is not None:
                try:
                    self._append_index_locked(new_index_entries)
                    self._index.extend(new_index_entries)
                except OSError:
                    self._invalidate_index_locked(remove_file=True)
            else:
                self._invalidate_index_locked(remove_file=True)
            was_unavailable = self._last_error is not None
            self._last_error = None
            self._prune_if_needed()
            if was_unavailable:
                _storage_diagnostic(f"全局日志存储已恢复，已补写缓存事件；累计未能保留 {self._dropped_events} 条")
        except OSError as error:
            self._io_failure(error)

    def append(
        self,
        level: str,
        source: str,
        category: str,
        message: str,
        *,
        context: dict[str, Any] | None = None,
        details: str | None = None,
        client_timestamp: str | None = None,
        correlate: bool = False,
        _generation: int | None = None,
    ) -> dict[str, Any]:
        event, metadata = _build_log_event(level, source, category, message, context, details, client_timestamp)

        with self._lock:
            # 清空之前入队的延迟事件在这里被挡掉：否则「清空日志」之后旧事件会再冒出来。
            if _generation is not None and _generation != self._clear_generation:
                return {}
            signature = _event_signature(event, metadata)
            now = _utc_now()
            self._merge_recent_event(signature, event, now)
            if correlate:
                # 同一条故障的多条记录用这条事件的 id 串起来；签名在它之前算好，否则每条都带唯一 correlationId，合并计数与关联查询同时失效。
                metadata["correlationId"] = event["id"]
                # 空上下文时 `_build_log_event` 不会挂 `context`，这里要补上，否则 correlationId 只写进一个没人引用的局部字典。
                event["context"] = metadata
            if len(self._pending) == self._pending.maxlen:
                self._dropped_events += 1
            self._pending.append(event)
            # 只置位唤醒写线程：查询路径（list_events）会合并 pending，立即可见。
            self._wake.set()
        return event

    async def append_async(self, *args: Any, **kwargs: Any) -> dict[str, Any]:
        """在事件循环里安全地写一条日志（把同步写入搬到线程池）。

        - 用 ``asyncio.to_thread`` 而不是 ``run_in_executor``：前者会把当前
          ``contextvars``（``event_context`` 里的请求 id / 会话）复制进线程，日志的关联
          字段才不会丢；
        - 不 ``create_task``：写入已经开始就让它写完（它持有锁）。取消一个正持锁的任务会
          留下「锁没人释放」，而下一次写入会永久等下去。
        - 形参透传：``append`` 的签名演进（``correlate`` / ``_generation``）不必在这里
          再抄一遍，抄漏一个关键字就会出现「延迟写入丢关联字段」。
        """
        return await asyncio.to_thread(self.append, *args, **kwargs)

    def _append_many_sync(self, entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """批量写入：每条事件独立隔离 ``event_context``，失败按条隔离不中断整批。"""
        written: list[dict[str, Any]] = []
        for item in entries:
            token = event_context.set({})
            try:
                event = self.append(
                    item["level"],
                    item.get("source") or "系统后台",
                    item.get("category") or "请求阶段诊断",
                    item["message"],
                    context=item.get("context"),
                    details=item.get("details"),
                    client_timestamp=item.get("client_timestamp"),
                    correlate=bool(item.get("correlate")),
                )
                if event:
                    written.append(event)
            except Exception:
                logger.warning("批量写入全局日志失败: %s", item.get("category"), exc_info=True)
            finally:
                event_context.reset(token)
        return written

    async def append_many_async(self, entries: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """批量异步写日志：一次线程池调度完成整批，保留逐条上下文隔离。"""
        if not entries:
            return []
        return await asyncio.to_thread(self._append_many_sync, list(entries))







    def clear(self) -> None:
        with self._lock:
            self._write_events([])
            # 代数 +1：延迟队列里取号更早的事件在 ``append`` 里被丢弃。
            self._clear_generation += 1
            self._recent_events.clear()
            self._pending.clear()
            self._parsed_cache = None

    def _read_events(self, *, strict: bool = False) -> list[dict[str, Any]]:
        """读取全部事件（按 id 去重、保持写入顺序）。

        文件解析结果按 ``(mtime_ns, size)`` 缓存：``/logs`` 页面会持续轮询，而每次
        都重解析整个 JSONL（实测 4.8 MB / 1.1 万行 ≈ 40 ms，且一直持着写线程要用的锁）
        属于纯浪费。文件只在 flush 时被追加，mtime/size 变化即失效。
        """
        events: dict[str, dict[str, Any]] = {}
        stamp = self._file_stamp(strict)
        cached = self._parsed_cache
        file_events = cached[1] if cached is not None and stamp is not None and cached[0] == stamp else None
        if file_events is None:
            file_events = self._parse_file(strict)
            if stamp is not None:
                # 只缓存成功读到的结果；IO 失败时不缓存，下次仍会重试。
                self._parsed_cache = (stamp, file_events)
        for event in file_events:
            _collect_event(events, event)
        for event in self._pending:
            _collect_event(events, event)
        return list(events.values())

    def _file_stamp(self, strict: bool) -> tuple[int, int] | None:
        """文件指纹 ``(mtime_ns, size)``；读不到时返回 ``None``（不参与缓存）。"""
        try:
            stat = self.path.stat()
        except OSError as error:
            # 文件还没创建（首启动）→ 正常，静默跳过缓存；其它 IO 故障留一行诊断，否则「日志页永远空白」会没有任何线索。两种情况都不缓存，下次仍会重试。
            if strict:
                raise
            if not isinstance(error, FileNotFoundError):
                _storage_diagnostic(f"读取全局日志文件状态失败（跳过解析缓存）：{error}")
            return None
        return (stat.st_mtime_ns, stat.st_size)

    def _parse_file(self, strict: bool) -> list[dict[str, Any]]:
        """逐行解析 JSONL；坏行跳过（半行写入 / 历史坏数据不该让整页 500）。"""
        parsed: list[dict[str, Any]] = []
        try:
            with self.path.open("rb") as source:
                for line in source:
                    try:
                        parsed.append(json.loads(line))
                    except (TypeError, json.JSONDecodeError, UnicodeDecodeError):  # fmt: skip
                        continue
        except FileNotFoundError:
            if strict:
                raise
        except OSError as error:
            if strict:
                raise
            self._io_failure(error)
        return parsed

    def _write_events(self, lines: Iterable[bytes]) -> None:
        """原子重写整份日志：``lines`` 是已经编码好的 JSONL 行（按写入顺序）。"""
        self.directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        temporary = self.path.with_suffix(".tmp")
        descriptor = os.open(temporary, os.O_WRONLY | os.O_TRUNC | os.O_CREAT, 0o600)
        with os.fdopen(descriptor, "wb") as output:
            output.writelines(lines)
            output.flush()
            os.fsync(output.fileno())
        os.replace(temporary, self.path)
        os.chmod(self.path, 0o600)
        self._invalidate_index_locked(remove_file=True)

    def _prune_if_needed(self) -> None:
        """按保留期与容量裁剪；超限时一次砍到 3/4，避免每写一条都触发全量重写。

        旧实现按 ``max_bytes`` 卡线：一旦超过就每条日志重写一次整份文件，
        容量贴着上限时正好是最卡的区间（修的就是这个）。
        """
        now = _utc_now()
        oversized = self.path.exists() and self.path.stat().st_size > self.max_bytes
        if not oversized and self._last_pruned_at and now - self._last_pruned_at < timedelta(minutes=5):
            return
        cutoff = now - timedelta(days=self.retention_days)
        retained: list[dict[str, Any]] = []
        lines: list[bytes] = []
        retained_bytes = 0
        # 留 25% 余量：下次超限要等新写入再攒够 1/4 容量，而不是立刻又触发一次重写。
        low_water = self.max_bytes * 3 // 4
        events = self._read_events(strict=True)
        for event in reversed(events):
            try:
                timestamp = datetime.fromisoformat(str(event.get("lastTimestamp") or event.get("timestamp")))
                if timestamp.tzinfo is None:
                    timestamp = timestamp.replace(tzinfo=UTC)
                if timestamp < cutoff:
                    continue
            except (TypeError, ValueError):  # fmt: skip
                continue
            if oversized:
                line = _encode_event(event)
                if lines and retained_bytes + len(line) > low_water:
                    break
                retained_bytes += len(line)
                lines.append(line)
            else:
                retained.append(event)
        if oversized:
            self._write_events(reversed(lines))
        elif len(retained) != len(events):
            # 只有真的删掉了过期事件才重写：单纯超时不该造成一次全量落盘。
            self._write_events(map(_encode_event, reversed(retained)))
        self._parsed_cache = None
        self._last_pruned_at = now
