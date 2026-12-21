from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.orm import Session

from .....platform.database.database import Database
from .....platform.database.models import HAConnection


def active_connection(database: Session) -> HAConnection | None:
    """当前生效（``is_active``）的 HA 连接；无连接时返回 ``None``。"""
    return database.scalar(select(HAConnection).where(HAConnection.is_active.is_(True)))


def load_active_connection_snapshot(database_manager: Database) -> HAConnection | None:
    """在新会话里读连接并 ``expunge``，便于跨会话持有（线程里调用安全）。"""
    with database_manager.session_factory() as database:
        connection = active_connection(database)
        if connection is not None:
            database.expunge(connection)
        return connection


__all__ = ["active_connection", "load_active_connection_snapshot"]
