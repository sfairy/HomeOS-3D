"""Read-only 3D binding projections. Never cache the viewer, HA state or authority.

对应上游 0.9.6 ``modules/interaction3d/control_index.py``：把项目草稿里的 3D 交互控件
投影成冻结的只读结构，供请求链路按 ``(project_id, component_id)`` 快速取用，避免多个
端点各自解析整份文档并意外修改共享对象。
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from types import MappingProxyType
from typing import Any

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


def control_component(database, project_id: str, component_id: str) -> tuple[int, ControlComponent | None]:
    """返回 ``(revision, component)``；草稿或控件不存在时返回 ``(revision|0, None)``。"""
    from ...domains.studio3d.projects.schema import ProjectDraft

    draft = database.get(ProjectDraft, project_id)
    if draft is None:
        return 0, None
    return int(draft.revision or 0), _components(draft.document_json).get(component_id)


__all__ = ["ControlComponent", "control_component"]
