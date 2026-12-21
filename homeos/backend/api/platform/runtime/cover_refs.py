"""墙面/弹窗窗帘绑定中的梦幻帘方向读取（纯遍历，供 panel 与 contracts 共用）。"""
from __future__ import annotations

from typing import Any


def dream_cover_directions(value: Any, entity_id: str) -> set[bool]:
    """Ordinary components, popup modules and saved 3D curtain bindings."""
    directions: set[bool] = set()
    if isinstance(value, dict):
        properties = value.get("properties")
        properties = properties if isinstance(properties, dict) else {}
        if properties.get("coverKind", value.get("coverKind")) == "dream":
            bindings = value.get("bindings")
            entity = bindings.get("entity") if isinstance(bindings, dict) else None
            if value.get("entityId") == entity_id or (
                isinstance(entity, dict) and entity.get("entityId") == entity_id
            ):
                return {properties.get("coverMotorDirection") == "reversed"}
        for child in value.values():
            directions |= dream_cover_directions(child, entity_id)
        return directions
    if isinstance(value, list):
        for child in value:
            directions |= dream_cover_directions(child, entity_id)
    return directions
