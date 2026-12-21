from __future__ import annotations

import re

#: HA 风格实体 id：``domain.object_id``（小写字母 / 数字 / 下划线）。
ENTITY_ID = re.compile("^[a-z0-9_]+\\.[a-z0-9_]+$")
#: 渲染器虚拟实体 id（``virtual.<domain>.<name>``），不入 HA 实体表。
VIRTUAL_ENTITY_ID = re.compile("^virtual\\.[a-z0-9_]+\\.[a-z0-9_]+$")


def valid_ha_entity_id(value: object) -> bool:
    """是否为合法的 HA 实体 id（不接受虚拟 id）。"""
    return bool(ENTITY_ID.fullmatch(str(value or "")))


def valid_entity_id(value: object) -> bool:
    """同时接受 Home Assistant 的 id 与渲染器作用域内的虚拟 id。"""
    return valid_ha_entity_id(value) or bool(VIRTUAL_ENTITY_ID.fullmatch(str(value or "")))


__all__ = [
    "ENTITY_ID",
    "VIRTUAL_ENTITY_ID",
    "valid_entity_id",
    "valid_ha_entity_id",
]
