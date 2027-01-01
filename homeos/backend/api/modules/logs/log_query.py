"""全局日志查询与流式导出：分页扫描、索引快路径、反向读取（从 global_log 拆出）。"""

from __future__ import annotations

import json
import os
import re
from collections.abc import Callable, Generator
from contextlib import ExitStack, closing
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, BinaryIO

from .log_dictionary import CATEGORY_NAMES, EVENT_TYPES, LEVEL_LABELS, event_identity
from .log_events import _mask_event, _request_view, _utc_now, format_log_context
from ...platform.runtime.log_redaction import safe_text


class GlobalLogQueryMixin:
    """查询 / 导出方法；宿主需提供 ``path`` / ``retention_days`` / ``_pending`` / ``_lock`` 与索引方法。"""

    path: Path = Path()
    retention_days: int = 0
    _pending: Any = None
    _lock: Any = None
    _scan_stats_cache: dict[tuple[Any, ...], tuple[int, tuple[str, ...]]] | None = None

    def _ensure_index_locked(self) -> list[dict[str, Any]]:
        raise NotImplementedError

    def _io_failure(self, error: OSError) -> None:
        raise NotImplementedError

    def list_events(
        self,
        *,
        level: str | None = None,
        category: str | None = None,
        search: str | None = None,
        limit: int | None = 500,
        offset: int = 0,
        predicate: Callable[[dict[str, Any]], bool] | None = None,
        related: Callable[[dict[str, Any]], bool] | None = None,
        request_id: str | None = None,
        cursor: tuple[str, str] | None = None,
    ) -> list[dict[str, Any]]:
        """取一页事件（最新在前）；给调用方只需要列表、不需要总数的场景。"""
        items, _total, _categories = self._scan_events(
            level=level,
            category=category,
            search=search,
            limit=limit,
            offset=offset,
            count_all=False,
            related=related,
            predicate=predicate,
            request_id=request_id,
            cursor=cursor,
        )
        return items

    def event_page(
        self,
        *,
        level: str | None = None,
        category: str | None = None,
        search: str | None = None,
        limit: int | None = 500,
        offset: int = 0,
        related: Callable[[dict[str, Any]], bool] | None = None,
        predicate: Callable[[dict[str, Any]], bool] | None = None,
        request_id: str | None = None,
        cursor: tuple[str, str] | None = None,
    ) -> tuple[list[dict[str, Any]], int, list[str]]:
        """日志页需要的那一页：命中总数、分类清单与当前页一起给出。

        与 ``list_events_with_categories`` 不同：``total`` 是**过滤后**的命中数，
        不再靠先取全量再 ``len``；分类清单也只统计保留期内的事件。
        """
        return self._scan_events(
            level=level,
            category=category,
            search=search,
            limit=limit,
            offset=offset,
            count_all=True,
            related=related,
            predicate=predicate,
            request_id=request_id,
            cursor=cursor,
        )

    def _scan_events_from_index(
        self,
        *,
        level: str | None,
        category: str | None,
        limit: int | None,
        offset: int,
        count_all: bool,
        cursor: tuple[str, str] | None,
    ) -> tuple[list[dict[str, Any]], int, list[str]] | None:
        """无搜索/关联谓词的常规分页：只按侧车索引统计与定位，按偏移读取当前页。"""
        cursor_id, cursor_timestamp = cursor or ("", "")
        cursor_matched = not cursor_id
        with ExitStack() as files:
            source: BinaryIO | None = None
            with self._lock:
                if self._pending:
                    return None
                try:
                    entries = self._ensure_index_locked()
                except OSError:
                    return None
                # 不复制整份索引：捕获初始长度后按索引反向访问；写线程只会在列表尾部追加，
                # 既有下标对应的条目不会被改写（重建/清空会换新列表，旧引用仍可安全读完）。
                entry_count = len(entries)
                last_entry = entries[entry_count - 1] if entry_count else None
                try:
                    source = files.enter_context(self.path.open("rb"))
                except FileNotFoundError:
                    source = None
                except OSError as error:
                    self._io_failure(error)
                    return None
            cutoff_ts = (_utc_now() - timedelta(days=self.retention_days)).timestamp()
            canonical_category = CATEGORY_NAMES.get(category, category) if category else None
            # 翻页时 total/categories 与页码无关：按索引版本与保留期分钟桶缓存，命中后
            # 只需反向扫描到当前页的最后一条即可提前结束。
            stats_key: tuple[Any, ...] | None = None
            stats_cache = getattr(self, "_scan_stats_cache", None)
            if stats_cache is None:
                stats_cache = {}
                self._scan_stats_cache = stats_cache
            if count_all and not cursor_id and stats_cache is not None:
                version = (
                    id(entries),
                    entry_count,
                    last_entry.get("offset") if last_entry else -1,
                    last_entry.get("size") if last_entry else -1,
                )
                stats_key = (level or "", canonical_category or "", version, int(cutoff_ts // 60))
            selected: list[dict[str, Any]] = []
            total = 0
            categories: set[str] = set()
            seen: set[str] = set()
            cached_stats = stats_cache.get(stats_key) if (stats_key is not None and stats_cache is not None) else None
            if cached_stats is not None:
                total, cached_categories = cached_stats
                categories.update(cached_categories)
                matched = 0
                for index in range(entry_count - 1, -1, -1):
                    entry = entries[index]
                    identity = entry.get("id") or ""
                    if identity:
                        if identity in seen:
                            continue
                        seen.add(identity)
                    entry_ts = entry.get("ts")
                    if not isinstance(entry_ts, (int, float)) or entry_ts < cutoff_ts:
                        continue
                    if level and entry.get("level") != level:
                        continue
                    if canonical_category and entry.get("category") != canonical_category:
                        continue
                    matched += 1
                    if matched > offset and (limit is None or len(selected) < limit):
                        selected.append(entry)
                    if limit is not None and len(selected) >= limit:
                        break
            else:
                for index in range(entry_count - 1, -1, -1):
                    entry = entries[index]
                    if not cursor_matched:
                        if entry.get("id") == cursor_id and entry.get("timestamp") == cursor_timestamp:
                            cursor_matched = True
                        continue
                    identity = entry.get("id") or ""
                    if identity:
                        if identity in seen:
                            continue
                        seen.add(identity)
                    entry_ts = entry.get("ts")
                    if not isinstance(entry_ts, (int, float)) or entry_ts < cutoff_ts:
                        continue
                    if count_all:
                        categories.add(str(entry.get("category") or ""))
                    if level and entry.get("level") != level:
                        continue
                    if canonical_category and entry.get("category") != canonical_category:
                        continue
                    total += 1
                    if total > offset and (limit is None or len(selected) < limit):
                        selected.append(entry)
                    if not count_all and limit is not None and len(selected) >= limit:
                        break
                if stats_key is not None and stats_cache is not None:
                    stats_cache[stats_key] = (total, tuple(sorted(categories)))
                    if len(stats_cache) > 32:
                        stats_cache.pop(next(iter(stats_cache)), None)
            result: list[dict[str, Any]] = []
            if source is not None:
                for entry in selected:
                    try:
                        source.seek(entry["offset"])
                        raw = source.read(entry["size"])
                        event = json.loads(raw, parse_constant=lambda _value: None)
                    except (OSError, TypeError, json.JSONDecodeError, UnicodeDecodeError):  # fmt: skip
                        continue
                    if not isinstance(event, dict) or not isinstance(event.get("timestamp"), str):
                        continue
                    canonical_source, canonical_category_value, kind = event_identity(event)
                    if not isinstance(event.get("context"), dict):
                        event.pop("context", None)
                    event.update(
                        source=canonical_source,
                        category=canonical_category_value,
                        eventType=kind,
                    )
                    result.append(_mask_event(event))
            return result, total, sorted(categories)

    def _scan_events(
        self,
        *,
        level: str | None = None,
        category: str | None = None,
        search: str | None = None,
        limit: int | None = None,
        offset: int = 0,
        count_all: bool = False,
        related: Callable[[dict[str, Any]], bool] | None = None,
        predicate: Callable[[dict[str, Any]], bool] | None = None,
        request_id: str | None = None,
        cursor: tuple[str, str] | None = None,
    ) -> tuple[list[dict[str, Any]], int, list[str]]:
        search_key = safe_text(search, limit=128).casefold() if search else ""
        if limit is not None:
            limit = max(1, min(int(limit), 2000))
        lookup = search if search and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", search) else None
        if not search_key and not lookup and related is None and predicate is None and not request_id:
            fast = self._scan_events_from_index(
                level=level,
                category=category,
                limit=limit,
                offset=offset,
                count_all=count_all,
                cursor=cursor,
            )
            if fast is not None:
                return fast
        cursor_id, cursor_timestamp = cursor or ("", "")
        cursor_matched = not cursor_id
        result: list[dict[str, Any]] = []
        total = 0
        categories: set[str] = set()
        cutoff = _utc_now() - timedelta(days=self.retention_days)
        with closing(self._newest_events()) as events:
            for event in _request_view(events, request_id or lookup, searching=not request_id):
                if not cursor_matched:
                    effective = event.get("lastTimestamp") or event.get("timestamp")
                    if str(event.get("id") or "") == cursor_id and str(effective) == cursor_timestamp:
                        cursor_matched = True
                    continue
                try:
                    timestamp = datetime.fromisoformat(str(event.get("lastTimestamp") or event["timestamp"]))
                except (TypeError, ValueError, KeyError):  # fmt: skip
                    continue
                if timestamp.tzinfo is None:
                    timestamp = timestamp.replace(tzinfo=UTC)
                if timestamp < cutoff:
                    continue
                canonical_source, canonical_category, kind = event_identity(event)
                if not isinstance(event.get("context"), dict):
                    event.pop("context", None)
                event.update(source=canonical_source, category=canonical_category, eventType=kind)
                if count_all:
                    categories.add(canonical_category)
                if level and event.get("level") != level:
                    continue
                if category and canonical_category != CATEGORY_NAMES.get(category, category):
                    continue
                if related is not None and not related(event):
                    continue
                if predicate is not None and not predicate(event):
                    continue
                if search_key:
                    # 搜索与输出必须看同一份文本：先在遮盖后的副本上匹配，再原样返回它。
                    event = _mask_event(event)
                    haystack = (
                        " ".join(
                            str(event.get(key) or "")
                            for key in ("id", "source", "category", "message", "context", "details")
                        )
                        + " "
                        + format_log_context(event.get("context") or {})
                        + " "
                        + EVENT_TYPES.get(kind, "")
                        + " "
                        + LEVEL_LABELS.get(str(event.get("level") or ""), "")
                    )
                    haystack = haystack.casefold()
                    if search_key not in haystack:
                        continue
                total += 1
                if total > offset and (limit is None or len(result) < limit):
                    result.append(event if search_key else _mask_event(event))
                if count_all:
                    continue
                if limit is None:
                    continue
                if len(result) >= limit:
                    break
        return result, total, sorted(categories)

    def iter_events_chronological(
        self,
        *,
        level: str | None = None,
        category: str | None = None,
        search: str | None = None,
        related: Callable[[dict[str, Any]], bool] | None = None,
        predicate: Callable[[dict[str, Any]], bool] | None = None,
        request_id: str | None = None,
    ) -> Generator[dict[str, Any]]:
        """按时间正序（旧→新）逐条产出事件，供导出接口流式写出。

        不一次性拼接整包响应：文件按偏移顺序流式读，内存只保留当前事件与分页索引元数据。
        """
        search_key = safe_text(search, limit=128).casefold() if search else ""
        lookup = search if search and re.fullmatch(r"[A-Za-z0-9_-]{1,128}", search) else None
        if search_key or lookup or request_id:
            items = self.list_events(
                level=level,
                category=category,
                search=search,
                limit=None,
                related=related,
                predicate=predicate,
                request_id=request_id,
            )
            yield from reversed(items)
            return
        cutoff = _utc_now() - timedelta(days=self.retention_days)

        def export_event(event: dict[str, Any]) -> dict[str, Any] | None:
            try:
                timestamp = datetime.fromisoformat(str(event.get("lastTimestamp") or event["timestamp"]))
            except (TypeError, ValueError, KeyError):  # fmt: skip
                return None
            if timestamp.tzinfo is None:
                timestamp = timestamp.replace(tzinfo=UTC)
            if timestamp < cutoff:
                return None
            canonical_source, canonical_category, kind = event_identity(event)
            if not isinstance(event.get("context"), dict):
                event.pop("context", None)
            event.update(source=canonical_source, category=canonical_category, eventType=kind)
            if level and event.get("level") != level:
                return None
            if category and canonical_category != CATEGORY_NAMES.get(category, category):
                return None
            if related is not None and not related(event):
                return None
            if predicate is not None and not predicate(event):
                return None
            return _mask_event(event)

        with ExitStack() as files:
            source: BinaryIO | None = None
            with self._lock:
                pending = list(self._pending)
                try:
                    entries = self._ensure_index_locked()
                except OSError as error:
                    self._io_failure(error)
                    entries = []
                entry_count = len(entries)
                last_entry = entries[entry_count - 1] if entry_count else None
                try:
                    source = files.enter_context(self.path.open("rb"))
                except FileNotFoundError:
                    source = None
                except OSError as error:
                    self._io_failure(error)
                    source = None
            pending_ids = {str(event.get("id")) for event in pending if isinstance(event, dict) and event.get("id")}
            seen: set[str] = set()
            latest: dict[int, dict[str, Any]] = {}
            for index in range(entry_count - 1, -1, -1):
                entry = entries[index]
                identity = entry.get("id") or ""
                if identity:
                    if identity in seen or identity in pending_ids:
                        continue
                    seen.add(identity)
                latest[entry["offset"]] = entry
            if source is not None and latest and last_entry is not None:
                file_end = last_entry["offset"] + last_entry["size"]
                offset = 0
                for raw in source:
                    size = len(raw)
                    entry = latest.get(offset)
                    if entry is not None and entry["size"] == size:
                        try:
                            event = json.loads(raw, parse_constant=lambda _value: None)
                        except (TypeError, json.JSONDecodeError, UnicodeDecodeError):  # fmt: skip
                            event = None
                        if isinstance(event, dict) and isinstance(event.get("timestamp"), str):
                            filtered = export_event(event)
                            if filtered is not None:
                                yield filtered
                    offset += size
                    if offset >= file_end:
                        break
            # 未落盘事件按写入顺序输出；同 id 只保留最后一次出现（与 newest-first 语义一致）。
            last_index: dict[str, int] = {}
            for index, event in enumerate(pending):
                if isinstance(event, dict) and event.get("timestamp") is not None:
                    identity = str(event.get("id") or "")
                    if identity:
                        last_index[identity] = index
            for index, event in enumerate(pending):
                if not (isinstance(event, dict) and isinstance(event.get("timestamp"), str)):
                    continue
                identity = str(event.get("id") or "")
                if identity and last_index.get(identity) != index:
                    continue
                filtered = export_event(event.copy())
                if filtered is not None:
                    yield filtered

    def _newest_events(self) -> Generator[tuple[bool, dict[str, Any]]]:
        """从文件尾按 64 KB 块反向产出 ``(是否同 id 最新, 事件)``（最新在前）。

        重复 id 的旧行不丢弃而是以 ``newest=False`` 产出：日志页默认只显示最新一条，
        但按 requestId 过滤时要从这些旧行里重建本次请求的真实发生时间与耗时。
        """
        seen: set[str] = set()

        def unique(event: Any) -> bool:
            if not (isinstance(event, dict) and isinstance(event.get("timestamp"), str)):
                return False
            identity = str(event.get("id") or "")
            if not identity:
                return True
            if identity in seen:
                return False
            seen.add(identity)
            return True

        with ExitStack() as files:
            source: BinaryIO | None = None
            entries: list[dict[str, Any]] | None = None
            entry_count = 0
            position = 0
            with self._lock:
                pending = tuple(self._pending)
                try:
                    entries = self._ensure_index_locked()
                    entry_count = len(entries)
                except OSError as error:
                    self._io_failure(error)
                    entries = None
                try:
                    source = files.enter_context(self.path.open("rb"))
                    position = source.seek(0, os.SEEK_END)
                except FileNotFoundError:
                    # 首次启动还没有文件：只有内存里的事件。
                    pass
                except OSError as error:
                    self._io_failure(error)
            for event in reversed(pending):
                if isinstance(event, dict) and isinstance(event.get("timestamp"), str):
                    yield unique(event), event.copy()
            if source is None:
                return
            if entries is not None:
                try:
                    for index in range(entry_count - 1, -1, -1):
                        entry = entries[index]
                        source.seek(entry["offset"])
                        raw = source.read(entry["size"])
                        try:
                            event = json.loads(raw, parse_constant=lambda _value: None)
                        except (TypeError, json.JSONDecodeError, UnicodeDecodeError):  # fmt: skip
                            continue
                        if isinstance(event, dict) and isinstance(event.get("timestamp"), str):
                            yield unique(event), event.copy()
                except OSError as error:
                    with self._lock:
                        self._io_failure(error)
                return
            first_line = b""
            try:
                while position:
                    size = min(position, 65536)
                    position -= size
                    source.seek(position)
                    lines = (source.read(size) + first_line).split(b"\n")
                    first_line = lines.pop(0) if position else b""
                    for line in reversed(lines):
                        try:
                            event = json.loads(line, parse_constant=lambda _value: None)
                        except (TypeError, json.JSONDecodeError, UnicodeDecodeError):  # fmt: skip
                            continue
                        if isinstance(event, dict) and isinstance(event.get("timestamp"), str):
                            yield unique(event), event.copy()
            except OSError as error:
                with self._lock:
                    self._io_failure(error)
