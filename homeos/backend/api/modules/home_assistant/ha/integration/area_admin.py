from __future__ import annotations

from typing import Any

from sqlalchemy import select

from .....platform.database.models import HAArea, HAAreaEntityOrder


def persist_area_upsert(database: Any, connection_id: str, area_id: str, name: str, icon: str | None) -> None:
    """本地目录 upsert（同步；由路由 ``asyncio.to_thread`` 调用）。"""
    row = database.scalars(
        select(HAArea).where(HAArea.connection_id == connection_id, HAArea.area_id == area_id)
    ).first()
    if row is None:
        row = HAArea(connection_id=connection_id, area_id=area_id, name=name)
        database.add(row)
    row.name = name
    row.icon = icon
    row.sync_status = "active"
    database.commit()


def persist_area_sort(database: Any, connection_id: str, area_ids: list[str]) -> int:
    """按数组顺序写本地 ``sortOrder``，返回实际更新的行数。

    HA 的区域 registry 没有顺序字段，排序只能落在本地表；用一次 ``IN`` 查询代替逐行
    ``SELECT``（原实现是每个 area_id 一条语句）。
    """
    if not area_ids:
        return 0
    rows = {
        row.area_id: row
        for row in database.scalars(
            select(HAArea).where(HAArea.connection_id == connection_id, HAArea.area_id.in_(area_ids))
        ).all()
    }
    updated = 0
    for index, area_id in enumerate(area_ids):
        row = rows.get(area_id)
        if row is None:
            continue
        row.sort_order = index
        updated += 1
    database.commit()
    return updated


def persist_area_update(database: Any, connection_id: str, area_id: str, name: str | None, icon: str | None) -> None:
    """改名 / 换图标后同步本地目录（``None`` 表示本次不改该字段）。"""
    row = database.scalars(
        select(HAArea).where(HAArea.connection_id == connection_id, HAArea.area_id == area_id)
    ).first()
    if row is None:
        return
    if name is not None:
        row.name = name
    if icon is not None:
        row.icon = icon or None
    database.commit()


def persist_area_delete(database: Any, connection_id: str, area_id: str) -> None:
    row = database.scalars(
        select(HAArea).where(HAArea.connection_id == connection_id, HAArea.area_id == area_id)
    ).first()
    if row is not None:
        database.delete(row)
        database.commit()


def persist_area_entity_order(database: Any, connection_id: str, area_id: str, entity_ids: list[str]) -> None:
    """整份覆盖该房间的顺序，并顺手清掉不在本次列表里的孤儿行。"""
    existing = {
        row.entity_id: row
        for row in database.scalars(
            select(HAAreaEntityOrder).where(
                HAAreaEntityOrder.connection_id == connection_id,
                HAAreaEntityOrder.area_id == area_id,
            )
        ).all()
    }
    kept: set[str] = set()
    for index, entity_id in enumerate(entity_ids):
        kept.add(entity_id)
        row = existing.get(entity_id)
        if row is None:
            database.add(
                HAAreaEntityOrder(connection_id=connection_id, area_id=area_id, entity_id=entity_id, sort_order=index)
            )
        else:
            row.sort_order = index
    for entity_id, row in existing.items():
        if entity_id not in kept:
            database.delete(row)
    database.commit()


__all__ = [
    "persist_area_delete",
    "persist_area_entity_order",
    "persist_area_sort",
    "persist_area_update",
    "persist_area_upsert",
]
