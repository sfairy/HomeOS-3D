"""Read-only 3D binding projections. Never cache the viewer, HA state or authority.

对应上游 0.9.6 ``modules/interaction3d/control_index.py``：把项目草稿里的 3D 交互控件
投影成冻结的只读结构，供请求链路按 ``(project_id, component_id)`` 快速取用，避免多个
端点各自解析整份文档并意外修改共享对象。
"""

from __future__ import annotations

import json
import threading
from collections import OrderedDict
from dataclasses import dataclass, field
from types import MappingProxyType
from typing import Any

from sqlalchemy import select

from .access import module_components


def _freeze(value: Any) -> Any:
    if isinstance(value, dict):
        return MappingProxyType({key: _freeze(item) for key, item in value.items()})
    if isinstance(value, list):
        return tuple(_freeze(item) for item in value)
    return value


@dataclass(frozen=True, slots=True)
class ControlComponent:
    """一个冻结的 3D 交互控件投影。"""

    id: str
    component: MappingProxyType
    #: 扫地机绑定索引：``(binding.id, binding.entityId) -> binding``，对齐上游投影。
    vacuums: MappingProxyType = field(default_factory=lambda: MappingProxyType({}))

    def as_dict(self) -> dict[str, Any]:
        def thaw(value: Any) -> Any:
            if isinstance(value, (MappingProxyType, dict)):
                return {key: thaw(item) for key, item in value.items()}
            if isinstance(value, tuple):
                return [thaw(item) for item in value]
            return value

        return thaw(self.component)


def _components(document_json: str | None) -> dict[str, ControlComponent]:
    if not isinstance(document_json, str) or not document_json:
        return {}
    try:
        document = json.loads(document_json)
    except (TypeError, ValueError):
        return {}
    if not isinstance(document, dict):
        return {}
    result: dict[str, ControlComponent] = {}
    for _, component in module_components(document):
        component_id = component.get("id")
        if isinstance(component_id, str) and component_id:
            frozen = _freeze(component)
            properties = frozen.get("properties", {})
            devices = properties.get("devices", {}) if isinstance(properties, MappingProxyType) else {}
            bindings = devices.get("vacuums", ()) if isinstance(devices, MappingProxyType) else ()
            vacuums: dict[tuple[Any, Any], Any] = {}
            for binding in bindings if isinstance(bindings, tuple) else ():
                if isinstance(binding, MappingProxyType):
                    vacuums.setdefault((binding.get("id"), binding.get("entityId")), binding)
            result[component_id] = ControlComponent(
                component_id,
                frozen,
                MappingProxyType(vacuums),
            )
    return result


#: 控件投影缓存：键为 ``(project_id, revision)``，草稿保存产生新 revision 后旧投影自然失效。
_PROJECTION_CACHE_MAX_ENTRIES = 32
_PROJECTION_CACHE: OrderedDict[tuple[str, int], dict[str, ControlComponent]] = OrderedDict()
_PROJECTION_CACHE_LOCK = threading.Lock()


def control_revision(database, project_id: str) -> int:
    """只读草稿修订号（不加载整份 document_json）；草稿不存在返回 0。"""
    from ....platform.database.models import ProjectDraft

    revision = database.scalar(
        select(ProjectDraft.revision).where(ProjectDraft.project_id == project_id)
    )
    return int(revision or 0)


def control_projection(database, project_id: str) -> tuple[int, dict[str, ControlComponent]]:
    """按 ``(project_id, revision)`` 返回缓存的冻结控件投影。"""
    revision = control_revision(database, project_id)
    if revision <= 0:
        return 0, {}
    key = (str(project_id), revision)
    with _PROJECTION_CACHE_LOCK:
        cached = _PROJECTION_CACHE.get(key)
        if cached is not None:
            _PROJECTION_CACHE.move_to_end(key)
            return revision, cached
    from ....platform.database.models import ProjectDraft

    draft = database.get(ProjectDraft, project_id)
    if draft is None:
        return 0, {}
    actual_revision = int(draft.revision or 0)
    if actual_revision != revision:
        # 读取修订号与加载草稿之间发生了保存：按实际 revision 重新查缓存/建投影。
        key = (str(project_id), actual_revision)
        with _PROJECTION_CACHE_LOCK:
            cached = _PROJECTION_CACHE.get(key)
            if cached is not None:
                _PROJECTION_CACHE.move_to_end(key)
                return actual_revision, cached
        revision = actual_revision
    parsed = _components(draft.document_json)
    with _PROJECTION_CACHE_LOCK:
        _PROJECTION_CACHE[key] = parsed
        _PROJECTION_CACHE.move_to_end(key)
        while len(_PROJECTION_CACHE) > _PROJECTION_CACHE_MAX_ENTRIES:
            _PROJECTION_CACHE.popitem(last=False)
    return revision, parsed


def control_component(database, project_id: str, component_id: str) -> tuple[int, ControlComponent | None]:
    """返回 ``(revision, component)``；草稿或控件不存在时返回 ``(revision|0, None)``。"""
    revision, components = control_projection(database, project_id)
    return revision, components.get(component_id)


__all__ = ["ControlComponent", "control_component", "control_projection", "control_revision"]
