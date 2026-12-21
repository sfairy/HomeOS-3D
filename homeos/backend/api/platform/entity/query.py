"""实体查询纯函数（游标分页 / 过滤 / 排序），供路由与状态存储共用。"""

from __future__ import annotations

import bisect
from typing import Any

from .area import entity_matches_area_filter
from .controllable import is_controllable_entity_id
from ..database.json_field import object_field
from ..runtime.time_parse import parse_iso_ms as _parse_iso_ms_raw


def parse_iso_ms_or_zero(value: str | None) -> float:
    parsed = _parse_iso_ms_raw(value)
    return 0.0 if parsed is None else parsed


# 实体查询工具（对齐 Nest ``state-store/internals.ts``）
def slice_entities_by_cursor(entities: list[dict[str, Any]], cursor: str | None, limit: int) -> dict[str, Any]:
    """按 entity_id 稳定排序后做游标分页（cursor 为上一页最后一条 entity_id）。"""
    ordered = sorted(entities, key=lambda e: str(e.get("entity_id") or ""))
    total = len(ordered)
    safe_limit = min(max(int(limit or 0), 1), 2000)

    start_idx = 0
    marker = str(cursor or "").strip()
    if marker:
        # 二分而不是 `next((i for i, e in enumerate(ordered) if id > marker), -1)`：游标翻页时每页都从列表头线性扫一遍，705 实体的第 4 页要比较 600+ 次。
        ids = [str(e.get("entity_id") or "") for e in ordered]
        start_idx = bisect.bisect_right(ids, marker)

    page = ordered[start_idx : start_idx + safe_limit]
    has_more = start_idx + len(page) < total
    next_cursor = str(page[-1].get("entity_id")) if has_more and page else None
    return {"entities": page, "total": total, "nextCursor": next_cursor}


def _entity_name(entity: dict[str, Any]) -> str:
    attrs = object_field(entity, "attributes")
    return str(attrs.get("friendly_name") or entity.get("entity_id") or "")


def _is_unavailable(entity: dict[str, Any]) -> bool:
    return entity.get("state") in ("unavailable", "unknown")


def _battery_level(entity: dict[str, Any]) -> float | None:
    attrs = object_field(entity, "attributes")
    value = attrs.get("battery_level")
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) else None


def normalize_entity_status_filter(raw: Any) -> str:
    """状态过滤参数规范化（支持 ``low-battery`` → ``low_battery`` 变体）。"""
    if raw in ("online", "offline", "low_battery"):
        return str(raw)
    if raw == "low-battery":
        return "low_battery"
    return ""


def normalize_entity_sort_filter(raw: Any) -> str:
    """排序参数规范化（支持 kebab-case 与 snake_case 变体）。"""
    if raw == "name-asc":
        return "name_asc"
    if raw == "name-desc":
        return "name_desc"
    if raw == "last-changed":
        return "last_changed"
    if raw in ("status", "last_changed", "name_asc", "name_desc"):
        return str(raw)
    return ""


def filter_entities_by_query(
    entities: list[dict[str, Any]],
    *,
    status: str = "",
    area: str = "",
    sort: str = "",
    controllable: bool = False,
) -> list[dict[str, Any]]:
    """按状态 / 区域 / 可控性过滤实体并排序（对齐 Nest ``filterEntitiesByQuery``）。"""

    result = entities
    if controllable:
        result = [e for e in result if is_controllable_entity_id(str(e.get("entity_id") or ""))]

    if status == "online":
        result = [e for e in result if not _is_unavailable(e)]
    elif status == "offline":
        result = [e for e in result if _is_unavailable(e)]
    elif status == "low_battery":
        result = [e for e in result if (level := _battery_level(e)) is not None and level <= 20]

    area_filter = str(area or "").strip()
    if area_filter:
        result = [e for e in result if entity_matches_area_filter(object_field(e, "attributes"), area_filter)]

    effective_sort = sort or "name_asc"
    if effective_sort == "name_asc":
        return sorted(result, key=_entity_name)
    if effective_sort == "name_desc":
        return sorted(result, key=_entity_name, reverse=True)
    if effective_sort == "status":
        return sorted(result, key=lambda e: (1 if _is_unavailable(e) else 0, _entity_name(e)))
    if effective_sort == "last_changed":
        return sorted(result, key=lambda e: parse_iso_ms_or_zero(str(e.get("last_changed") or "")), reverse=True)
    return result
