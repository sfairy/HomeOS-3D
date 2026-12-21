"""Studio 草稿场景校验与旧版标识规范化。"""

from __future__ import annotations

from copy import deepcopy
from typing import Any

from fastapi import HTTPException

from ....platform.config.json_validation import require_finite_json

EMPTY_REVISION = 0


def normalize_legacy_ids(scene: dict) -> dict:
    """补齐早期草稿中缺失的楼层/物件 id，返回规范化后的副本。

    早期客户端把 ``id`` 为空字符串或纯数字的条目写进草稿；这里只做无副作用的
    补齐（保留既有 id），避免因为历史数据导致整篇草稿无法读取。
    """
    normalized = deepcopy(scene) if isinstance(scene, dict) else {}
    floors = normalized.get("floors")
    if not isinstance(floors, list):
        return normalized
    seen: set[str] = set()
    existing = {
        floor.get("id")
        for floor in floors
        if isinstance(floor, dict) and isinstance(floor.get("id"), str) and floor["id"].strip()
    }
    for floor_index, floor in enumerate(floors):
        if not isinstance(floor, dict):
            continue
        floor_id = floor.get("id")
        if not isinstance(floor_id, str) or not floor_id.strip() or floor_id in seen:
            base_id = f"floor-{floor_index + 1}"
            candidate = base_id
            suffix = 2
            while candidate in seen or candidate in existing:
                candidate = f"{base_id}-{suffix}"
                suffix += 1
            floor_id = candidate
            floor["id"] = floor_id
        seen.add(floor_id)
        payload = floor.get("scene")
        if not isinstance(payload, dict):
            continue
        for key in ("items", "lightGroups", "doors", "windows", "walls"):
            entries = payload.get(key)
            if not isinstance(entries, list):
                continue
            for entry_index, entry in enumerate(entries):
                if not isinstance(entry, dict):
                    continue
                entry_id = entry.get("id")
                if not isinstance(entry_id, str) or not entry_id.strip():
                    entry["id"] = f"{floor_id}-{key}-{entry_index + 1}"
    return normalized


def validate_studio_scene(scene: Any) -> dict:
    """校验一份户型草稿的最小结构；失败抛 422，成功返回一份规范化副本。"""
    if not isinstance(scene, dict):
        raise HTTPException(422, "户型图数据格式无效。")
    require_finite_json(scene, message="户型图数据包含非法数值。")
    normalized = normalize_legacy_ids(scene)
    floors = normalized.get("floors")
    if floors is not None and not isinstance(floors, list):
        raise HTTPException(422, "户型图楼层列表无效。")
    for floor in floors or []:
        if not isinstance(floor, dict):
            raise HTTPException(422, "户型图楼层条目无效。")
        payload = floor.get("scene")
        if payload is not None and not isinstance(payload, dict):
            raise HTTPException(422, "户型图楼层场景无效。")
    return normalized
