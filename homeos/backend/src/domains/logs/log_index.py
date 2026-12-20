"""全局日志侧车索引：逐行偏移索引的读取、重建与增量追加（从 global_log 拆出）。"""

from __future__ import annotations

import json
import logging
import os
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .log_dictionary import event_identity

logger = logging.getLogger("homeos.logs.global_log")


class GlobalLogIndexMixin:
    """侧车索引持久化；宿主需提供 ``path`` / ``index_path`` / ``_index`` 与 ``_io_failure``。"""

    path: Path = Path()
    index_path: Path = Path()
    _index: list[dict[str, Any]] | None = None

    def _io_failure(self, error: OSError) -> None:
        raise NotImplementedError

    def _index_entry_for_event(
        self, event: Any, offset: int, size: int
    ) -> dict[str, Any] | None:
        if not isinstance(event, dict) or not isinstance(event.get("timestamp"), str):
            return None
        effective = event.get("lastTimestamp") or event.get("timestamp")
        if not isinstance(effective, str):
            return None
        try:
            moment = datetime.fromisoformat(effective)
        except (TypeError, ValueError):  # fmt: skip
            return None
        if moment.tzinfo is None:
            moment = moment.replace(tzinfo=UTC)
        _source, category, _kind = event_identity(event)
        return {
            "offset": offset,
            "size": size,
            "id": str(event.get("id") or ""),
            "timestamp": effective,
            "ts": moment.timestamp(),
            "level": str(event.get("level") or ""),
            "category": category,
        }

    @staticmethod
    def _valid_index_entry(value: Any) -> bool:
        return (
            isinstance(value, dict)
            and isinstance(value.get("offset"), int)
            and isinstance(value.get("size"), int)
            and value["offset"] >= 0
            and value["size"] >= 0
            and isinstance(value.get("id"), str)
            and isinstance(value.get("timestamp"), str)
            and isinstance(value.get("level"), str)
            and isinstance(value.get("category"), str)
            and isinstance(value.get("ts"), (int, float))
        )

    def _read_index_file_locked(self) -> list[dict[str, Any]] | None:
        try:
            with self.index_path.open("rb") as source:
                entries: list[dict[str, Any]] = []
                for line in source:
                    if not line.strip():
                        continue
                    value = json.loads(line)
                    if not self._valid_index_entry(value):
                        return None
                    if entries and value["offset"] < entries[-1]["offset"] + entries[-1]["size"]:
                        return None
                    entries.append(value)
                return entries
        except (OSError, json.JSONDecodeError, UnicodeDecodeError, TypeError, ValueError):
            return None

    def _write_index_entries_locked(self, entries: list[dict[str, Any]]) -> None:
        temporary = self.index_path.with_suffix(".idx.tmp")
        descriptor = os.open(temporary, os.O_WRONLY | os.O_TRUNC | os.O_CREAT, 0o600)
        with os.fdopen(descriptor, "wb") as output:
            for entry in entries:
                output.write(
                    (json.dumps(entry, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
                )
            output.flush()
        os.replace(temporary, self.index_path)
        os.chmod(self.index_path, 0o600)

    def _rebuild_index_locked(self) -> list[dict[str, Any]]:
        entries: list[dict[str, Any]] = []
        try:
            with self.path.open("rb") as source:
                offset = 0
                for line in source:
                    size = len(line)
                    try:
                        event = json.loads(line, parse_constant=lambda _value: None)
                    except (TypeError, json.JSONDecodeError, UnicodeDecodeError):  # fmt: skip
                        event = None
                    entry = self._index_entry_for_event(event, offset, size)
                    if entry is not None:
                        entries.append(entry)
                    offset += size
        except FileNotFoundError:
            pass
        except OSError as error:
            self._io_failure(error)
        try:
            self._write_index_entries_locked(entries)
        except OSError:
            logger.debug("写入全局日志索引失败，仅保留内存索引", exc_info=True)
        return entries

    def _ensure_index_locked(self) -> list[dict[str, Any]]:
        if self._index is not None:
            return self._index
        try:
            file_size = self.path.stat().st_size if self.path.exists() else 0
        except OSError:
            file_size = -1
        entries = self._read_index_file_locked() if self.index_path.exists() else None
        valid = (
            entries is not None
            and file_size >= 0
            and (
                (not entries and file_size == 0)
                or (bool(entries) and entries[-1]["offset"] + entries[-1]["size"] == file_size)
            )
        )
        if not valid:
            entries = self._rebuild_index_locked()
        assert entries is not None
        self._index = entries
        return entries

    def _append_index_locked(self, entries: list[dict[str, Any]]) -> None:
        if not entries:
            return
        with self.index_path.open("ab") as output:
            for entry in entries:
                output.write(
                    (json.dumps(entry, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
                )
            output.flush()

    def _invalidate_index_locked(self, *, remove_file: bool) -> None:
        self._index = None
        if not remove_file:
            return
        try:
            self.index_path.unlink(missing_ok=True)
        except OSError:
            pass
