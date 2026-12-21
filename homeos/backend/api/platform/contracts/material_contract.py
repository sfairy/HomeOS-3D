"""材质主题的纯数据契约（不依赖业务域，供 panel 与 studio3d 共用）。"""
from __future__ import annotations

from typing import Any


def texture_ids(theme: dict[str, Any] | None) -> set[str]:
    """主题里引用到的贴图 id 集合（引用计数用）。"""
    ids: set[str] = set()
    slots = (theme or {}).get("slots")
    if not isinstance(slots, dict):
        return ids
    for slot in slots.values():
        if isinstance(slot, dict):
            texture_id = slot.get("textureId")
            if isinstance(texture_id, str) and texture_id:
                ids.add(texture_id)
    return ids
