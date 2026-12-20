from __future__ import annotations

import threading

import pytest

from homeos.backend.src.domains.agent.state.store import SqliteStateStore


def test_sqlite_store_rolls_back_when_mutator_raises(tmp_path) -> None:
    store = SqliteStateStore(tmp_path / "agent-state.sqlite3")
    try:
        store.set("budget", "daily", {"used": 1})

        def boom(_current):
            raise RuntimeError("mutator failed")

        with pytest.raises(RuntimeError):
            store.mutate("budget", "daily", boom)

        # 事务必须回滚，连接不能停留在未结束事务里；后续读写要继续工作。
        assert store.get("budget", "daily") == {"used": 1}
        store.set("budget", "daily", {"used": 2})
        assert store.get("budget", "daily") == {"used": 2}

        def bad_value(_current):
            return ({"used": object()}, True)

        with pytest.raises(TypeError):
            store.mutate("budget", "daily", bad_value)
        assert store.get("budget", "daily") == {"used": 2}
    finally:
        store.close()


def test_sqlite_store_concurrent_reads_are_safe(tmp_path) -> None:
    store = SqliteStateStore(tmp_path / "agent-state.sqlite3")
    try:
        store.set("memory", "room", {"value": "客厅"})
        results: list[object] = []
        errors: list[BaseException] = []

        def reader() -> None:
            try:
                for _ in range(30):
                    results.append(store.get("memory", "room"))
            except BaseException as exc:  # pragma: no cover - 失败时汇总断言
                errors.append(exc)

        threads = [threading.Thread(target=reader) for _ in range(4)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()

        assert errors == []
        assert len(results) == 120
        assert all(item == {"value": "客厅"} for item in results)
    finally:
        store.close()
