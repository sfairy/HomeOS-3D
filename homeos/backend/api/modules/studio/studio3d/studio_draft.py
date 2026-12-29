"""Studio 草稿场景校验与旧版标识规范化。"""

from __future__ import annotations

import math
from copy import deepcopy
from typing import Any

from fastapi import HTTPException

from ....platform.config.json_validation import require_finite_json
from ....platform.runtime.numbers import is_real_number

ARC_BULGE_LIMIT = 0.95
ARC_BULGE_EPS = 1e-6
HEIGHT_BASES = frozenset({"floor", "fixed"})
SURFACE_RATIO_MAX = 1.01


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


def _iter_floor_scenes(scene: dict) -> list[dict]:
    floors = scene.get("floors")
    if isinstance(floors, list):
        return [
            floor.get("scene")
            for floor in floors
            if isinstance(floor, dict) and isinstance(floor.get("scene"), dict)
        ]
    return [scene] if isinstance(scene, dict) else []


def _draft_records(scene: object, field: str):
    if not isinstance(scene, dict):
        return
    for payload in _iter_floor_scenes(scene):
        entries = payload.get(field)
        if not isinstance(entries, list):
            continue
        for entry in entries:
            if isinstance(entry, dict):
                yield entry


def has_wall_arcs(scene: object) -> bool:
    return any("arcBulge" in wall and abs(float(wall.get("arcBulge") or 0)) >= ARC_BULGE_EPS for wall in _draft_records(scene, "walls"))


def has_curtain_arcs(scene: object) -> bool:
    return any(
        item.get("type") == "curtain"
        and item.get("curtainTrack") == "arc"
        and abs(float(item.get("curtainArcBulge") or 0)) >= ARC_BULGE_EPS
        for item in _draft_records(scene, "items")
    )


def has_curtain_bends(scene: object) -> bool:
    """场景中是否有窗帘设置了分段弯曲量（用于拦截旧编辑器的整段覆盖保存）。"""
    return any(
        item.get("type") == "curtain" and item.get("curtainBends")
        for item in _draft_records(scene, "items")
    )


def has_height_bases(scene: object) -> bool:
    return any(
        item.get("heightBase") in HEIGHT_BASES or "surfaceRatio" in item
        for item in _draft_records(scene, "items")
    )


def _finite_number(value: Any) -> bool:
    return is_real_number(value) and math.isfinite(float(value))


def _validate_wall_arc(room: dict, wall: dict, path: str) -> None:
    if "arcBulge" not in wall:
        return
    bulge = wall["arcBulge"]
    if not _finite_number(bulge):
        raise HTTPException(422, f"{path} 弧墙参数必须为有限数字。")
    magnitude = abs(float(bulge))
    if magnitude > ARC_BULGE_LIMIT:
        raise HTTPException(422, f"{path}.arcBulge 超出范围。")
    if magnitude < ARC_BULGE_EPS:
        wall.pop("arcBulge", None)
        return
    start, end = wall.get("start"), wall.get("end")
    if not isinstance(start, dict) or not isinstance(end, dict):
        raise HTTPException(422, f"{path} 弧墙参数无效。")
    if not all(_finite_number(point.get(axis)) for point in (start, end) for axis in ("x", "y")):
        raise HTTPException(422, f"{path} 弧墙参数无效。")
    calibration = room.get("calibration") if isinstance(room.get("calibration"), dict) else {}
    settings = room.get("settings") if isinstance(room.get("settings"), dict) else {}
    ppm = calibration.get("pixelsPerMeter", 100)
    thickness = wall.get("thickness", settings.get("wallThickness", 0.12))
    if not _finite_number(ppm) or not (0 < float(ppm) <= 100000):
        raise HTTPException(422, f"{path} 弧墙参数无效。")
    if not _finite_number(thickness) or not (0.01 <= float(thickness) <= 3):
        raise HTTPException(422, f"{path} 弧墙内半径或尺寸无效。")
    chord = math.hypot(float(end["x"]) - float(start["x"]), float(end["y"]) - float(start["y"]))
    radius = chord * ((1 + float(bulge) * float(bulge)) / (4 * abs(float(bulge))))
    if chord <= 0.1 or not math.isfinite(radius) or radius <= (float(thickness) / 2 + 0.001) * float(ppm):
        raise HTTPException(422, f"{path} 弧墙内半径或尺寸无效。")


def _validate_opening_arc(opening: dict, path: str) -> None:
    if "arcBulge" not in opening:
        return
    bulge = opening["arcBulge"]
    if not _finite_number(bulge) or abs(float(bulge)) > ARC_BULGE_LIMIT:
        raise HTTPException(422, f"{path}.arcBulge 超出范围。")
    if abs(float(bulge)) < ARC_BULGE_EPS:
        opening.pop("arcBulge", None)


def _validate_curtain_arc(item: dict, path: str) -> None:
    if item.get("type") != "curtain":
        return
    track = item.get("curtainTrack")
    if track not in (None, "straight", "l", "u", "arc"):
        raise HTTPException(422, f"{path}.curtainTrack 无效。")
    if "curtainArcBulge" not in item:
        if track == "arc":
            item["curtainArcBulge"] = 0.2
        return
    bulge = item["curtainArcBulge"]
    if not _finite_number(bulge) or abs(float(bulge)) > ARC_BULGE_LIMIT:
        raise HTTPException(422, f"{path}.curtainArcBulge 必须为 -0.95 至 0.95 的数字。")
    if track != "arc" or abs(float(bulge)) < ARC_BULGE_EPS:
        item.pop("curtainArcBulge", None)


def _validate_curtain_bends(item: dict, path: str) -> bool:
    """校验并规范化 L/U 型窗帘的分段弯曲量；返回是否发生了改动。"""
    bends = item["curtainBends"]
    track = item.get("curtainTrack")
    if (
        item.get("type") != "curtain"
        or item.get("curtainForm") == "roller"
        or track not in ("l", "u")
        or not isinstance(bends, dict)
    ):
        raise HTTPException(422, f"{path}.curtainBends 仅适用于 L 型、U 型窗帘。")

    def dimension(key: str, default: float, maximum: float) -> float:
        value = item.get(key, default)
        if type(value) not in (int, float) or not (0.2 <= value <= maximum):
            raise HTTPException(422, f"{path}.{key} 超出分段轨道尺寸范围。")
        return value

    lengths: dict[str, float] = {"main": dimension("width", 1.8, 8)}
    corner = item.get("curtainCorner", "right")
    if track == "l" and corner not in ("left", "right"):
        raise HTTPException(422, f"{path}.curtainCorner 转角位置无效。")
    for side in ("left", "right"):
        if track != "u" and side == corner:
            continue
        lengths[side] = dimension(f"curtain{side.title()}Length", 1.2, 7.8)
    inward = min(0.2, 0.04 + 0.75 * (min(lengths.values()) - 0.2))
    saved: dict[str, float] = {}
    for key, value in bends.items():
        if key not in lengths or type(value) not in (int, float):
            raise HTTPException(422, f"{path}.curtainBends 包含无效的边或弯曲量。")
        limit = inward
        if key != "main" and track == "u":
            limit = min(limit, (lengths["main"] - 0.18) / lengths[key])
        if not (-limit <= value <= 0.4):
            raise HTTPException(422, f"{path}.curtainBends.{key} 超出可用弯曲范围。")
        if abs(value) < 1e-6:
            continue
        saved[key] = value
    if saved:
        item["curtainBends"] = saved
    else:
        del item["curtainBends"]
    return not saved or len(saved) != len(bends)


def _validate_height_base(item: dict, path: str) -> None:
    if "heightBase" not in item and "surfaceRatio" not in item:
        return
    base = item.get("heightBase")
    if base is not None and base not in HEIGHT_BASES:
        raise HTTPException(422, f"{path} 物件高度基准或偏移无效。")
    elevation = item.get("elevation", 0)
    if not _finite_number(elevation) or not (-6 <= float(elevation) <= 6):
        raise HTTPException(422, f"{path} 物件高度基准或偏移无效。")
    if "surfaceRatio" not in item:
        return
    ratio = item["surfaceRatio"]
    support = item.get("trialSupport")
    if base != "floor" or not _finite_number(ratio) or not (0 <= float(ratio) <= SURFACE_RATIO_MAX):
        raise HTTPException(422, f"{path} 台面支撑关系无效。")
    if not isinstance(support, str) or not support or support == item.get("id"):
        raise HTTPException(422, f"{path} 台面支撑关系无效。")


def validate_studio_scene(scene: Any) -> dict:
    """校验一份户型草稿的最小结构；失败抛 422，成功返回一份规范化副本。"""
    if not isinstance(scene, dict):
        raise HTTPException(422, "户型图数据格式无效。")
    require_finite_json(scene, message="户型图数据包含非法数值。")
    normalized = normalize_legacy_ids(scene)
    floors = normalized.get("floors")
    if floors is not None and not isinstance(floors, list):
        raise HTTPException(422, "户型图楼层列表无效。")
    payloads: list[tuple[str, dict]] = []
    if isinstance(floors, list):
        for floor_index, floor in enumerate(floors):
            if not isinstance(floor, dict):
                raise HTTPException(422, "户型图楼层条目无效。")
            payload = floor.get("scene")
            if payload is not None and not isinstance(payload, dict):
                raise HTTPException(422, "户型图楼层场景无效。")
            if isinstance(payload, dict):
                payloads.append((f"scene.floors[{floor_index}].scene", payload))
    else:
        payloads.append(("scene", normalized))
    for path, payload in payloads:
        for wall_index, wall in enumerate(payload.get("walls") or []):
            if isinstance(wall, dict):
                _validate_wall_arc(payload, wall, f"{path}.walls[{wall_index}]")
        for opening_key in ("doors", "windows"):
            for opening_index, opening in enumerate(payload.get(opening_key) or []):
                if isinstance(opening, dict):
                    _validate_opening_arc(opening, f"{path}.{opening_key}[{opening_index}]")
        for item_index, item in enumerate(payload.get("items") or []):
            if not isinstance(item, dict):
                continue
            item_path = f"{path}.items[{item_index}]"
            _validate_curtain_arc(item, item_path)
            if "curtainBends" in item:
                _validate_curtain_bends(item, item_path)
            _validate_height_base(item, item_path)
    return normalized
