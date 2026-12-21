"""兼容出口：窗帘能力校验纯契约已迁移到 ``domains.contracts.cover``。

本模块保留 ``require_curtain_model``（依赖 3D 场景文档与 HTTP 语义）以及
``validate_cover_command`` 的 HTTPException 适配器，供 3D 交互路由与附加设备校验使用。
"""
from __future__ import annotations

from fastapi import HTTPException

from ....platform.contracts.cover import (
    COVER_SERVICES,
    DREAM_BLADE_SERVICES,
    resolve_cover_context,
)
from ....platform.contracts.cover import validate_cover_command as _validate_cover_command
from ....platform.home_assistant.service_payload_rules import ServicePayloadRejected


def require_curtain_model(
    bindings: list, entity_id: str, scene: dict, *, model_type: str = 'curtain'
) -> None:
    """只有唯一的普通窗帘模型才能为其绑定的窗帘授权。"""
    for binding in bindings:
        if binding.get('entityId') != entity_id or not binding.get('floorId') or not binding.get('modelId'):
            continue
        floors = [floor for floor in scene.get('floors', []) if floor.get('id') == binding['floorId']]
        if len(floors) != 1:
            continue
        models = [item for item in floors[0].get('scene', {}).get('items', []) if item.get('id') == binding['modelId']]
        if len(models) == 1 and models[0].get('type') == model_type:
            return
    if model_type == 'airer':
        raise HTTPException(409, detail='晾衣架模型已移除，请重新选择模型。')
    raise HTTPException(409, detail='窗帘模型已失联，请在环境配置中重新选择普通窗帘模型。')


def validate_cover_command(*args, **kwargs) -> None:
    try:
        _validate_cover_command(*args, **kwargs)
    except ServicePayloadRejected as error:
        raise HTTPException(error.status_code, detail=error.detail) from error


__all__ = [
    "COVER_SERVICES",
    "DREAM_BLADE_SERVICES",
    "require_curtain_model",
    "resolve_cover_context",
    "validate_cover_command",
]
