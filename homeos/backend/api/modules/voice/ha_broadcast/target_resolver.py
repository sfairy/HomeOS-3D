"""HA 音箱广播目标解析（纯函数，对齐 ``resolveTargets``）。

输入是已读取的配置、区域上下文与实体查询回调，输出只含下游播放需要的字段，
避免把内部配置（如 ``enabled``）泄漏到工具 / 调度器的 meta 里。
"""

from __future__ import annotations

from collections.abc import Callable
from typing import Any


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _project(speaker: dict[str, Any]) -> dict[str, Any]:
    return {
        "entityId": speaker["entityId"],
        "label": speaker["label"],
        "areaId": speaker["areaId"],
        "dayVolume": speaker["dayVolume"],
        "nightVolume": speaker["nightVolume"],
        "quietHoursMuted": speaker["quietHoursMuted"],
        "restoreAfterPlay": speaker["restoreAfterPlay"],
    }


def resolve_targets(
    *,
    config: dict[str, Any],
    target_scope: str = "",
    target_room: str | None = None,
    origin_area_id: str | None = None,
    origin_room_name: str | None = None,
    areas: list[dict[str, Any]] | None = None,
    areas_by_id: dict[str, str] | None = None,
    entity_area_map: dict[str, str] | None = None,
    get_entity: Callable[[str], dict[str, Any] | None] | None = None,
) -> list[dict[str, Any]]:
    """按 scope 解析已启用的 HA 音箱目标。

    - ``member``：HA 音箱共用，不做成员归属，直接返回空；
    - ``all``：全部启用项；
    - ``others``：排除来源区域（对无 ``areaId`` 项按房间名 / 友好名包含来源房间名排除）；
    - 其他（含 ``room``）：按区域 id/name 精确 → 模糊，再回退 ``roomLabel`` / 友好名精确 → 包含。
    """
    if target_scope == "member":
        return []
    speakers = [item for item in config.get("speakers") or [] if item.get("enabled")]
    if not speakers:
        return []

    area_names: dict[str, str] = dict(areas_by_id or {})
    for area in areas or []:
        if not isinstance(area, dict):
            continue
        area_id = _text(area.get("area_id") or area.get("id"))
        name = _text(area.get("name"))
        if area_id and name:
            area_names[area_id] = name

    area_map = entity_area_map or {}

    def _state(entity_id: str) -> dict[str, Any] | None:
        if not callable(get_entity):
            return None
        try:
            return get_entity(entity_id)  # type: ignore[misc]
        except Exception:
            return None

    enriched: list[dict[str, Any]] = []
    for speaker in speakers:
        entity_id = str(speaker.get("entityId") or "")
        entity = _state(entity_id) or {}
        raw_attrs = entity.get("attributes")
        attrs: dict[str, Any] = raw_attrs if isinstance(raw_attrs, dict) else {}
        attr_area_id = _text(attrs.get("area_id")) or None
        area_id = speaker.get("areaId") or area_map.get(entity_id) or attr_area_id or None
        attr_area_name = _text(attrs.get("area_name")) or None
        area_name = (
            area_names.get(area_id)
            or (attr_area_name if attr_area_id == area_id else None)
            if area_id
            else None
        )
        friendly_name = str(attrs.get("friendly_name") or "")
        label = area_name or speaker.get("roomLabel") or friendly_name or entity_id
        enriched.append(
            {
                **speaker,
                "areaId": area_id,
                "areaName": area_name,
                "friendlyName": friendly_name,
                "label": label,
            }
        )

    if target_scope == "all":
        return [_project(item) for item in enriched]

    if target_scope == "others":
        origin_name = (
            (area_names.get(origin_area_id) if origin_area_id else None) or origin_room_name or ""
        ).strip().lower()
        out: list[dict[str, Any]] = []
        for item in enriched:
            if origin_area_id and item.get("areaId") and item["areaId"] == origin_area_id:
                continue
            if not item.get("areaId") and len(origin_name) >= 2:
                room_label = _text(item.get("roomLabel")).lower()
                friendly = _text(item.get("friendlyName")).lower()
                if origin_name in room_label or origin_name in friendly:
                    continue
            out.append(_project(item))
        return out

    needle = _text(target_room).lower()
    if not needle:
        return []
    exact_area_ids = {
        area_id
        for area_id, name in area_names.items()
        if area_id.lower() == needle or _text(name).lower() == needle
    }
    fuzzy_area_ids = (
        exact_area_ids or {
            area_id
            for area_id, name in area_names.items()
            if needle in area_id.lower() or needle in _text(name).lower()
        }
    )
    matches = [item for item in enriched if item.get("areaId") and item["areaId"] in fuzzy_area_ids]
    if not matches:
        exact_label = [
            item
            for item in enriched
            if _text(item.get("roomLabel")).lower() == needle
            or _text(item.get("friendlyName")).lower() == needle
        ]
        matches = (
            exact_label or [
                item
                for item in enriched
                if needle in _text(item.get("roomLabel")).lower()
                or needle in _text(item.get("friendlyName")).lower()
            ]
        )
    return [_project(item) for item in matches]


__all__ = ["resolve_targets"]
