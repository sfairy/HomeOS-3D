"""家庭模式路由（``/api/v1/modes/*``）。

逐条对齐 Nest HomeModeController：CRUD、激活 / 停用、排序、复制、预设安装、
触发日志与执行历史查询、默认种子初始化。
"""

from __future__ import annotations

from typing import Any

from fastapi import Depends, Query, Request

from ..home_mode.restore import build_activation_preview
from ...license import features as feature_codes
from ....dependencies import license_feature
from ....platform.contracts.http.base import StrictModel
from ....platform.database.exec import run_db
from ....platform.database.pagination import parse_crud_pagination
from ....platform.http.nest_router import NestRouter
from ....platform.security.auth_context import require_user

router = NestRouter(
    prefix="/modes",
    tags=["orchestrate"],
    dependencies=[license_feature(feature_codes.FEATURE_HOME_MODE)],
)


def _service(request: Request):
    return request.app.state.home_mode


class InstallPresetDto(StrictModel):
    entityOverrides: dict[str, str] | None = None
    merge: bool | None = None


class ReorderModeItemDto(StrictModel):
    id: str
    sortOrder: float


class ReorderModesDto(StrictModel):
    items: list[ReorderModeItemDto]


class _HomeModeOptionalFields(StrictModel):
    """创建 / 更新共用字段。

    两份 DTO 各写一遍会让「新增字段只加了一边」成为高频事故（``settleMinutes`` 就差点
    只加到创建上）：共用基类让字段集合只有一个真源。

    ``config`` 特意**不在**这里：创建时它是必填的，更新时是可选的 —— 放在基类里由子类
    覆盖会丢掉默认值（Pydantic 会把覆盖字段当成无默认值），语义也对不上。
    """

    icon: str | None = None
    triggers: list[Any] | None = None
    sortOrder: float | None = None
    exclusiveGroup: str | None = None
    priority: float | None = None
    #: 条件组（AND）；缺省 = 无条件（旧行为）。
    conditions: list[Any] | None = None
    #: 执行模式：queued（默认，旧行为）/ single / restart。
    executionMode: str | None = None
    #: 自动回落分钟数（0 = 不回落）：过渡模式到期退回「日常」，不还原设备。
    settleMinutes: float | None = None


class CreateHomeModeDto(_HomeModeOptionalFields):
    name: str
    #: 创建时动作列表必填（空模式没有意义，且会让激活流程遇到空配置）。
    config: list[Any]


class UpdateHomeModeDto(_HomeModeOptionalFields):
    name: str | None = None
    config: list[Any] | None = None


def _parse_pagination(page: str | None, limit: str | None) -> dict[str, Any]:
    """家庭模式列表分页：复用平台受控解析（缺省不分页，条数恒在 ``[5, 200]``）。"""
    return parse_crud_pagination(page, limit)


def _drop_none(payload: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in payload.items() if value is not None}


@router.get("")
async def list_modes(
    request: Request,
    page: str | None = Query(default=None),
    limit: str | None = Query(default=None),
    user: dict[str, Any] = Depends(require_user),
):
    pagination = _parse_pagination(page, limit)
    service = _service(request)
    if not pagination["enabled"]:
        return await run_db(service.find_all)
    return await run_db(lambda: service.find_all_paginated(pagination["pageNum"], pagination["pageSize"]))


@router.get("/active")
async def get_active(request: Request, user: dict[str, Any] = Depends(require_user)):
    service = _service(request)
    return await run_db(service.get_active_response)


@router.get("/context")
async def get_context(request: Request, user: dict[str, Any] = Depends(require_user)):
    return await run_db(_service(request).get_mode_context)


@router.get("/{mode_id}/activation-preview")
async def get_activation_preview(mode_id: str, request: Request, user: dict[str, Any] = Depends(require_user)):
    """激活前预览：这次激活会与哪些仍生效的模式改动同一批设备。

    跨互斥组并存是允许的（同组才互斥），但两模式改到同一台设备时「后激活的为准」
    是隐式语义。前端在确认框里点名冲突让用户先决定，而不是激活后才发现灯被改了。
    """
    service = _service(request)
    mode = await run_db(service.find_one, mode_id)
    active = await run_db(service.get_active_modes)
    return build_activation_preview(mode, active, single_active_mode=service.get_single_active_mode())


@router.get("/trigger-logs")
async def get_trigger_logs(
    request: Request,
    page: str | None = Query(default=None),
    limit: str | None = Query(default=None),
    source: str | None = Query(default=None),
    result: str | None = Query(default=None),
    user: dict[str, Any] = Depends(require_user),
):
    pagination = _parse_pagination(page, limit)
    filters = {
        "source": str(source) if source else None,
        "success": True if result == "ok" else (False if result == "fail" else None),
    }
    service = _service(request)
    if pagination["enabled"]:
        return await run_db(
            lambda: service.get_trigger_logs_paginated(pagination["pageNum"], pagination["pageSize"], filters)
        )
    return await run_db(lambda: service.get_trigger_logs(30))


@router.get("/execution-history")
async def get_execution_history(
    request: Request,
    runId: str | None = Query(default=None),
    user: dict[str, Any] = Depends(require_user),
):
    """执行历史；带 ``runId`` 时返回单次激活的完整 trace。

    排障时先看列表找到可疑那一次，再按 runId 取逐动作耗时与结论 ——
    只有列表时无从判断「到底哪一步慢/失败」。
    """
    if runId:
        result = await run_db(lambda: _service(request).get_execution_by_run_id(runId))
        return {"execution": result}
    return await run_db(lambda: _service(request).get_execution_history(40))


@router.get("/templates")
async def get_templates(request: Request, user: dict[str, Any] = Depends(require_user)):
    return await run_db(_service(request).get_action_templates)


@router.get("/presets")
async def get_presets(request: Request, user: dict[str, Any] = Depends(require_user)):
    return await run_db(_service(request).get_presets)


@router.post("/presets/{preset_id}/install")
async def install_preset(
    preset_id: str,
    payload: InstallPresetDto,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    return await _service(request).install_preset(
        preset_id, payload.entityOverrides or {}, payload.merge if payload.merge is not None else False
    )


@router.post("/reorder")
async def reorder_modes(
    payload: ReorderModesDto,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    items = [item.model_dump() for item in payload.items]
    return await _service(request).reorder(items)


@router.post("/deactivate")
async def deactivate(
    request: Request,
    modeId: str | None = Query(default=None),
    force: bool = Query(default=False),
    user: dict[str, Any] = Depends(require_user),
):
    # 多互斥组可同时激活：不带 modeId 时停用「当前主模式」，带则只停用该组的那一个。force=true 仅在 HA 离线/设备恢复失败时使用：退出模式但保留快照，供手动恢复。
    return await _service(request).deactivate(modeId or None, force=force)


@router.post("/seed")
async def seed(request: Request, user: dict[str, Any] = Depends(require_user)):
    return await _service(request).seed_defaults()


@router.get("/{mode_id}")
async def find_one(mode_id: str, request: Request, user: dict[str, Any] = Depends(require_user)):
    return await _service(request).find_one_async(mode_id)


@router.post("")
async def create_mode(
    payload: CreateHomeModeDto,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    return await _service(request).create(payload.model_dump())


@router.put("/{mode_id}")
async def update_mode(
    mode_id: str,
    payload: UpdateHomeModeDto,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    return await _service(request).update(mode_id, _drop_none(payload.model_dump()))


@router.delete("/{mode_id}")
async def remove_mode(mode_id: str, request: Request, user: dict[str, Any] = Depends(require_user)):
    return await _service(request).remove(mode_id)


@router.post("/{mode_id}/duplicate")
async def duplicate_mode(mode_id: str, request: Request, user: dict[str, Any] = Depends(require_user)):
    return await _service(request).duplicate(mode_id)


@router.post("/{mode_id}/activate")
async def activate_mode(mode_id: str, request: Request, user: dict[str, Any] = Depends(require_user)):
    return await _service(request).activate(mode_id, {"source": "manual", "reason": "手动切换", "actor": user})
