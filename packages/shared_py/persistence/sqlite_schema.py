from __future__ import annotations

import sqlite3


def table_columns(connection: sqlite3.Connection) -> dict[str, set[str]]:
    """``{表名: {列名}}``。"""
    tables = [
        str(row[0])
        for row in connection.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
        )
    ]
    return {name: {str(row[1]) for row in connection.execute(f'PRAGMA table_info("{name}")')} for name in tables}


def table_indexes(connection: sqlite3.Connection) -> dict[str, set[str]]:
    """``{表名: {索引名}}``，忽略 SQLite 为 UNIQUE 自动生成的 ``sqlite_autoindex_*``。"""
    rows = connection.execute(
        "SELECT tbl_name, name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_autoindex_%'"
    ).fetchall()
    result: dict[str, set[str]] = {}
    for table, name in rows:
        result.setdefault(str(table), set()).add(str(name))
    return result


__all__ = ["table_columns", "table_indexes"]
