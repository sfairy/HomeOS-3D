"""系统运行参数配置路由（``/api/v1/system/config*``）。

对齐 Nest ``SystemConfigController``：
- ``GET system/config/public``：登录前公开配置（跳过 JWT）；
- ``GET system/config-audit``：配置变更审计（分页或最近 50 条，admin）；
- ``GET system/config/export`` / ``POST system/config/import``：配置导出 / 导入（admin）；
- ``GET system/config``：读取完整配置（JWT，附带 ``_configAudit``）；
- ``PUT system/config``：局部更新（支持乐观锁）；
- ``POST system/config/reset``：重置分区 / 全量；
- ``GET`` / ``PUT system/config/retention``：数据保留策略与清理统计（admin）。
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Literal

from fastapi import Body, Depends, Query, Request

from .settings_lock import require_settings_unlocked
from ..app_config.room_meta import (
    build_public_room_meta_from_ha_areas,
    filter_env_sensor_map_to_known_areas,
    resolve_voice_rooms,
)
from ...license import features as feature_codes
from ....dependencies import DatabaseSession, require_license_feature
from ....platform.contracts.http.base import StrictModel
from ....platform.database.pagination import parse_page_limit
from ....platform.database.retention import RETENTION_TABLE_KEYS
from ....platform.http.errors import api_error, bad_request
from ....platform.http.nest_router import NestRouter
from ....platform.runtime.background_tasks import background_tasks
from ....platform.security.auth_context import require_owner, require_user

router = NestRouter(prefix="/system", tags=["system"])

logger = logging.getLogger("homeos.api.system-config")

#: ``UpdateSystemConfigDto`` 允许的分区键（其余键拒绝，等价 forbidNonWhitelisted）。
_UPDATE_SECTIONS = (
    "notification",
      # ``iaq`` 有默认值、校验器与真实消费者，必须在白名单里，否则设置页保存会 400。
    "iaq",
    "security",
    "water",
    "circadian",
    "energy",
    "pricing",
    "other",
    "frontend",
    "profiles",
    "ui",
    "screensaver",
    "external",
    "envSensorMap",
    "mediaPlaylists",
    "voice",
    "voiceCommands",
    "haConnector",
    "ops",
    "stateStore",
    "wsPush",
    "commandProxy",
    "webrtc",
    "homeMode",
    "clientPower",
    "retention",
)

#: 需为数组（而非对象）的键。
_ARRAY_SECTIONS = ("voiceCommands",)

#: 配置分区 → 增量模块功能码：写入这些分区时要求对应授权。
_SECTION_LICENSE_FEATURES: dict[str, str] = {
    "energy": feature_codes.FEATURE_ENERGY,
    "pricing": feature_codes.FEATURE_ENERGY,
    "clientPower": feature_codes.FEATURE_ENERGY,
    "voice": feature_codes.FEATURE_VOICE,
    "voiceCommands": feature_codes.FEATURE_VOICE,
    "homeMode": feature_codes.FEATURE_HOME_MODE,
    "security": feature_codes.FEATURE_SECURITY,
    "notification": feature_codes.FEATURE_NOTIFICATIONS,
    "mediaPlaylists": feature_codes.FEATURE_MEDIA,
}


def _require_section_license_features(request: Request, sections: object) -> None:
    """对即将写入的配置分区集合做功能码门禁（同一码只判一次）。"""
    if not isinstance(sections, (dict, set, list, tuple)):
        return
    keys = sections.keys() if isinstance(sections, dict) else sections
    required = {
        _SECTION_LICENSE_FEATURES[key]
        for key in keys
        if isinstance(key, str) and key in _SECTION_LICENSE_FEATURES
    }
    for feature in sorted(required):
        require_license_feature(request, feature)


def _app_config(request: Request):
    return request.app.state.app_config

def _backup(request: Request):
    return request.app.state.app_config_backup

def _retention(request: Request):
    return request.app.state.database_retention

class ImportAppConfigDto(StrictModel):
    schemaVersion: float | None = None
    config: dict[str, Any]
    mode: Literal["merge", "replace"] | None = None
    confirm: bool | None = None

# 公开配置（登录前）
@router.get("/config/public")
async def get_public_config(request: Request):
    enrichment = getattr(request.app.state, "entity_area", None)
    if enrichment is not None:
        # 预热只为后续实体列表少一次注册表往返，绝不能让登录 / 首屏等它：注册表慢时每次都会吃满等待上限（实测 2s），而响应体并不依赖这份索引。走受管任务：旧写法把任务放在局部变量里，事件循环只持弱引用，预热可能被 GC打断；受管登记簿同时负责异常留痕（预热失败只影响后续补全，那里另有降级）。
        background_tasks.spawn(enrichment.ensure_loaded(), label="system.config.area-index-warmup")

    app_config = _app_config(request)
    base = app_config.get_public()
    ha_areas = enrichment.get_cached_ha_areas() if enrichment is not None else []
    env_sensor_map = filter_env_sensor_map_to_known_areas(app_config.get("envSensorMap"), ha_areas)
    voice = base.get("voice")
    if isinstance(voice, dict):
        voice = {
            **voice,
            "rooms": [room["label"] for room in resolve_voice_rooms(env_sensor_map, ha_areas)],
        }
    return {
        **base,
        "haAreas": ha_areas,
        "voice": voice,
        "roomMeta": build_public_room_meta_from_ha_areas(ha_areas, env_sensor_map),
    }

# 配置变更审计
@router.get("/config-audit")
async def get_config_audit(
    request: Request,
    page: str | None = Query(default=None),
    limit: str | None = Query(default=None),
    user: dict[str, Any] = Depends(require_user),
):
    """获取系统配置变更审计（默认最近 50 条，可分页）。"""
    pagination = parse_page_limit(page, limit)
    app_config = _app_config(request)
    if pagination["pageNum"] > 0 and pagination["pageSize"] > 0:
        return app_config.get_audit_log_paginated(pagination["pageNum"], pagination["pageSize"])
    return app_config.get_audit_log(50)

# 导出 / 导入
@router.get("/config/export")
async def export_config(
    request: Request,
    database: DatabaseSession,
    maskSecrets: str | None = Query(default=None),
    user: dict[str, Any] = Depends(require_owner),
):
    """导出系统运行参数（默认脱敏；``maskSecrets=false`` 导出原文）。

    两道边界：

    - **仅管理员**：导出包里有 AI 密钥、SMTP / Webhook 凭据、安防配置。此前只要
      登录就能导出，孩子账号（``child`` 角色）也能拿到全家的云端密钥。
    - **明文导出还要过设置锁**：这是唯一会把密钥以原文交出去的口径，与「改配置」
      同级敏感。脱敏导出不设这道门 —— 它是排障用的，内容与 ``GET /config`` 等价。
    """
    unmasked = maskSecrets == "false"
    if unmasked:
        await asyncio.to_thread(lambda: require_settings_unlocked(request))
    return _backup(request).export(not unmasked)

@router.post("/config/import")
async def import_config(
    payload: ImportAppConfigDto,
    request: Request,
    database: DatabaseSession,
    user: dict[str, Any] = Depends(require_owner),
):
    """导入系统运行参数（merge 或 replace）。

    与导出对称：能整包写入就等价于「能改一切」，必须仅管理员。

    设置锁必须在这里也生效：导入能一次性改写**全部**分区（含安防、通知通道、AI 密钥），
    是比 ``PUT /config`` 更强的写入口。漏掉它等于「锁上每一扇小门，大门敞着」——
    实测只要 POST 一份 ``{"config": {...}}`` 就能绕开 PIN 改完所有系统参数。
    """
    await asyncio.to_thread(lambda: require_settings_unlocked(request))
    _require_section_license_features(request, payload.config)
    return await asyncio.to_thread(
        _backup(request).import_config, payload.model_dump(exclude_none=True)
    )

# 读取 / 更新 / 重置
def _config_response(app_config: Any) -> dict[str, Any]:
    """返回完整系统配置 + 配置审计（单一管理员模型，恒为全量视图）。"""
    return {**app_config.get_all(), "_configAudit": app_config.get_audit_log(50)}

@router.get("/config")
async def get_system_config(request: Request, user: dict[str, Any] = Depends(require_user)):
    """获取完整系统配置（附带近期配置审计）。"""
    return _config_response(_app_config(request))

def _validate_update_payload(body: dict[str, Any]) -> dict[str, Any]:
    """等价 ``UpdateSystemConfigDto`` 的结构校验（未知键 / 类型不符 → 400）。"""
    for key, value in body.items():
        if key == "expectedUpdatedAt":
            if not isinstance(value, str):
                bad_request("expectedUpdatedAt 须为 ISO 时间字符串")
            continue
        if key not in _UPDATE_SECTIONS:
            bad_request(f"property {key} should not exist")
        if key in _ARRAY_SECTIONS:
            if not isinstance(value, list):
                bad_request(f"{key} 须为数组")
        elif not isinstance(value, dict):
            bad_request(f"{key} 须为对象")
    return body

@router.put("/config")
async def update_system_config(
    request: Request,
    database: DatabaseSession,
    body: dict[str, Any] = Body(...),
    user: dict[str, Any] = Depends(require_owner),
):
    """局部更新系统配置（支持乐观锁 ``expectedUpdatedAt``，冲突 409）。

    **仅管理员**：这里能改安防、通知通道、AI 供应商等系统级参数。前端 ``isOwner``
    一直是「可读判定但无人消费」，后端此前也只看登录态 —— 两侧都没落实
    「只有管理员能改系统级配置」这条注释里写明的边界。
    """
    # 设置锁：启用后必须先 POST /settings-lock/verify 解锁，否则这里能绕过 UI 门禁。
    await asyncio.to_thread(lambda: require_settings_unlocked(request))
    payload = _validate_update_payload(body if isinstance(body, dict) else {})
    _require_section_license_features(request, payload)
    expected_updated_at = payload.pop("expectedUpdatedAt", None) or None
    app_config = _app_config(request)
    await asyncio.to_thread(app_config.update, payload, expected_updated_at)
    return _config_response(app_config)

@router.post("/config/reset")
async def reset_system_config(
    request: Request,
    database: DatabaseSession,
    body: dict[str, Any] = Body(default={}),
    user: dict[str, Any] = Depends(require_owner),
):
    """重置系统配置（传 ``section`` 仅重置该分区，缺省重置全部）。

    **仅管理员**：重置会把分区打回默认值（含安防、通知通道、AI 供应商），
    属于破坏性写操作，与 ``PUT /config`` 同级。
    """
    await asyncio.to_thread(lambda: require_settings_unlocked(request))
    payload = body if isinstance(body, dict) else {}
    section = payload.get("section")
    if section is not None and not isinstance(section, str):
        bad_request("section 须为字符串")
    if isinstance(section, str) and section:
        _require_section_license_features(request, {section})
    else:
        # 全量重置会触及受门禁分区，要求当前租约覆盖全部相关模块码。
        _require_section_license_features(request, set(_SECTION_LICENSE_FEATURES))
    app_config = _app_config(request)
    return await asyncio.to_thread(app_config.reset, section)

# 数据保留
def _retention_overview(request: Request) -> dict[str, Any]:
    retention = _retention(request)
    return {
        "policies": retention.get_retention_policies(),
        "lastCleanup": retention.get_last_cleanup_stats(),
        "estimatedRows": retention.estimate_table_rows(),
    }

@router.get("/config/retention")
async def get_retention_config(
    request: Request, user: dict[str, Any] = Depends(require_user)
):
    """获取数据保留策略与最近一次清理统计。"""
    return await asyncio.to_thread(_retention_overview, request)

@router.put("/config/retention")
async def update_retention_config(
    request: Request,
    database: DatabaseSession,
    body: dict[str, Any] = Body(default={}),
    user: dict[str, Any] = Depends(require_owner),
):
    """更新各表数据保留天数（白名单校验未知表键，写回配置并即时生效）。

    与 ``PUT /config`` 同属「系统参数写入」：保留天数是取证 / 排障相关设置，
    调成 1 天等于把历史抹掉。设置锁必须同样生效，否则它是绕过 PIN 改配置的另一扇门。
    """
    await asyncio.to_thread(lambda: require_settings_unlocked(request))
    payload = body if isinstance(body, dict) else {}
    days = payload.get("retention")
    if days is None:
        days = {}
    if not isinstance(days, dict):
        bad_request("retention 须为对象")
    unknown = [key for key in days if key not in RETENTION_TABLE_KEYS]
    if unknown:
        bad_request(f"{api_error('RETENTION_KEYS_INVALID')}: {', '.join(unknown)}")

    retention = _retention(request)
    await asyncio.to_thread(retention.update_retention_policies, days)
    return await asyncio.to_thread(_retention_overview, request)

__all__ = ["router"]
