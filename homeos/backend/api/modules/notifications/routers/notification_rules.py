"""通知路由（``/api/v1/notifications/*``）。

逐条对齐 Nest ``NotificationController``：通知列表 / 统计、全屋与用户级偏好、
标记已读 / 清空、告警规则 CRUD 与条件模拟。

守卫语义与 Nest 保持一致：
- 类级仅 ``JwtAuthGuard`` 的端点（列表 / 设置读取 / 已读 / 清空）使用 ``get_current_user``；
- 显式 ``@UseGuards(RolesGuard) @Roles(...)`` 的端点使用 ``require_user``；
- ``read-all`` / ``clear`` / ``:id/read`` 上的 ``@Roles`` 因缺少 ``RolesGuard`` 实际不生效，
  故此处同样只要求 JWT。
"""

from __future__ import annotations

import asyncio
from typing import Annotated, Any

from fastapi import Depends, Query, Request
from pydantic import BeforeValidator, ConfigDict

from ...license import features as feature_codes
from ...security.alerts.channels import resolve_notification_fetch_limit
from ....dependencies import license_feature, owner_only_user
from ....platform.contracts.http.base import StrictModel as _StrictModel
from ....platform.database.models import User
from ....platform.http.errors import BusinessException, ErrorCode, api_error, forbidden
from ....platform.http.nest_router import NestRouter
from ....platform.runtime.app_config import load_raw_config
from ....platform.security.auth_context import get_current_user, require_user

router = NestRouter(
    prefix="/notifications",
    tags=["awareness"],
    dependencies=[license_feature(feature_codes.FEATURE_NOTIFICATIONS)],
)

#: 告警级别枚举（对齐 DTO 的 ``ALERT_LEVELS``）。
_ALERT_LEVELS = ("info", "warn", "danger")

#: 校验失败文案（与 Nest DTO 的 message 逐字一致）。
_LEVEL_MESSAGE = "level 须为 info / warn / danger"


def _service(request: Request):
    return request.app.state.notification


class StrictModel(_StrictModel):
    """通知 DTO：在共享 StrictModel 上额外开启 pydantic strict。"""

    model_config = ConfigDict(extra="forbid", strict=True)


def _validate_level(value: Any) -> Any:
    """告警级别白名单校验（``@IsIn(ALERT_LEVELS)`` 等价）。"""
    if value is not None and value not in _ALERT_LEVELS:
        raise ValueError(_LEVEL_MESSAGE)
    return value


#: 兼容 ``CreateAlertRuleDto.level`` / ``UpdateAlertRuleDto.level`` 的注解类型。
LevelField = Annotated[str, BeforeValidator(_validate_level)]


class UpdateNotificationSettingsDto(StrictModel):
    dndStart: int | float | None = None
    dndEnd: int | float | None = None
    globalNotifyEnabled: bool | None = None
    importantNotifyEnabled: bool | None = None
    offlineNotifyEnabled: bool | None = None
    lowBatteryNotifyEnabled: bool | None = None


class UpdateUserNotificationPreferencesDto(StrictModel):
    globalNotifyEnabled: bool | None = None
    importantNotifyEnabled: bool | None = None
    offlineNotifyEnabled: bool | None = None
    lowBatteryNotifyEnabled: bool | None = None


class TestAlertRuleDto(StrictModel):
    condition: str
    entityId: str | None = None
    state: str | None = None
    attributes: dict[str, Any] | None = None


class CreateAlertRuleDto(StrictModel):
    id: str | None = None
    name: str
    entityId: str | None = None
    #: 手写条件优先；缺省时由 targetState + operator 编译。
    condition: str | None = None
    level: LevelField
    channels: list[str]
    cooldownMinutes: int | float
    enabled: bool
    messageTemplate: str | None = None
    title: str | None = None
    #: 持续判定：条件需连续成立这么久才告警（秒，0 = 立即）。
    forSeconds: int | float | None = None
    #: 回落去抖：条件不成立需持续这么久才解除锁存（秒，0 = 立即解除）。
    clearDelaySeconds: int | float | None = None
    #: 升级：报出后多久仍未确认就再推一次（分钟，0 = 不升级）。
    escalationMinutes: int | float | None = None
    previousCondition: str | None = None
    #: 结构化条件：与 operator（缺省 eq）一起编译进 condition；condition 非空时优先。
    targetState: str | None = None
    operator: str | None = None
    #: 仅 level=critical 生效的提示音标识。
    sound: str | None = None
    #: 有值时通知按门铃类型下发（type=doorbell）并携带快照入口。
    cameraEntityId: str | None = None


class AcknowledgeAlertDto(StrictModel):
    """确认一条告警（规则 + 实体定位）。"""

    ruleId: str
    entityId: str


class UpdateAlertRuleDto(StrictModel):
    name: str | None = None
    entityId: str | None = None
    condition: str | None = None
    level: LevelField | None = None
    channels: list[str] | None = None
    cooldownMinutes: int | float | None = None
    enabled: bool | None = None
    messageTemplate: str | None = None
    title: str | None = None
    previousCondition: str | None = None
    forSeconds: int | float | None = None
    clearDelaySeconds: int | float | None = None
    escalationMinutes: int | float | None = None
    targetState: str | None = None
    operator: str | None = None
    sound: str | None = None
    cameraEntityId: str | None = None


def parse_optional_int(value: str | None) -> int | None:
    """对齐 ``parseOptionalInt``（缺省 / 空串 / 非法值均回退 ``undefined``）。"""
    if not value:
        return None
    try:
        return int(value, 10)
    except (TypeError, ValueError):  # fmt: skip
        return None


@router.get("")
async def get_notifications(
    request: Request,
    limit: str | None = Query(default=None),
    source: str | None = Query(default=None),
    paged: str | None = Query(default=None),
    before: str | None = Query(default=None),
    after: str | None = Query(default=None),
    user: dict[str, Any] = Depends(get_current_user),
):
    """获取通知列表。

    - 不带 ``paged``：旧行为，按 ``limit`` 取最近若干条（受配置夹取）。
    - ``paged=1``：键集分页，固定 20 条一页，返回 ``{items, nextBefore, hasMore}``。
      ``before`` 取上一页的 ``nextBefore``；``after`` 只用于断线补拉。
    """
    trimmed = (source or "").strip() or None
    if str(paged or "").strip() in ("1", "true", "yes"):
        from ..cursor import InvalidCursor

        try:
            return await _service(request).get_notifications_page(
                before=before,
                after=after,
                page_size=20,
                source=trimmed,
                restrictions=user.get("restrictions"),
                user_id=user.get("userId"),
            )
        except InvalidCursor as error:
            raise BusinessException(ErrorCode.VALIDATION_FAILED, str(error)) from None

    def _load_config() -> dict[str, Any]:
        with request.app.state.database.session_factory() as session:
            return load_raw_config(session)

    raw = await asyncio.to_thread(_load_config)
    frontend = raw.get("frontend")
    notification = raw.get("notification")
    safe_limit = resolve_notification_fetch_limit(
        parse_optional_int(limit),
        frontend if isinstance(frontend, dict) else {},
        notification if isinstance(notification, dict) else {},
    )
    return await _service(request).get_notifications(
        safe_limit, trimmed, user.get("restrictions"), user_id=user.get("userId")
    )


@router.get("/stats")
async def get_stats(
    request: Request,
    hours: str | None = Query(default=None),
    source: str | None = Query(default=None),
    user: dict[str, Any] = Depends(require_user),
):
    """获取通知统计（总数 / 未读 / 已投递 / 来源 / 级别 / 时间序列）。"""
    trimmed = (source or "").strip() or None
    return await _service(request).get_stats(parse_optional_int(hours), trimmed)


@router.get("/settings")
async def get_settings(
    request: Request,
    user: dict[str, Any] = Depends(get_current_user),
):
    """获取当前用户的生效通知与 DND 设置（优先使用 JWT 预加载偏好）。"""
    return await _service(request).get_settings(user.get("userId"), user.get("notificationPrefs"))


@router.put("/settings")
async def update_settings(
    payload: UpdateNotificationSettingsDto,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
    _owner: User = Depends(owner_only_user),
):
    """更新免打扰时段与全屋通知开关（系统级；与告警规则同一道 owner 门禁）。"""
    return await _service(request).update_settings(payload.model_dump(exclude_unset=True), user.get("userId"))


@router.put("/preferences")
async def update_preferences(
    payload: UpdateUserNotificationPreferencesDto,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    """更新当前用户通知开关（写入 ``User.preferences.notification``）。"""
    user_id = user.get("userId")
    if not user_id:
        forbidden(api_error("ACCESS_LOGIN_REQUIRED"))
    return await _service(request).update_user_preferences(user_id, payload.model_dump(exclude_unset=True))


@router.post("/read-all")
async def mark_all_as_read(
    request: Request,
    user: dict[str, Any] = Depends(get_current_user),
):
    """全部标记为已读（只影响本账号可见的通知）。"""
    return await _service(request).mark_all_as_read(user_id=user.get("userId"))


@router.post("/clear")
async def clear_all(
    request: Request,
    user: dict[str, Any] = Depends(get_current_user),
):
    """清空本账号可见的通知（不可恢复）。别人的个人提醒不受影响。"""
    await _service(request).clear_all(user_id=user.get("userId"))
    return {"success": True}


@router.get("/rules")
async def get_rules(
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    """获取全部告警规则。"""
    return await _service(request).get_rules()


@router.post("/rules/test")
async def test_rule(
    payload: TestAlertRuleDto,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
    _owner: User = Depends(owner_only_user),
):
    """模拟测试告警条件（不会真正发通知）。"""
    return _service(request).test_condition(
        payload.condition or "",
        payload.state or "",
        payload.attributes,
        payload.entityId,
    )


@router.post("/rules")
async def create_rule(
    payload: CreateAlertRuleDto,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
    _owner: User = Depends(owner_only_user),
):
    """创建告警规则。"""
    return await _service(request).add_rule(payload.model_dump())


@router.put("/rules/{rule_id}")
async def update_rule(
    rule_id: str,
    payload: UpdateAlertRuleDto,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
    _owner: User = Depends(owner_only_user),
):
    """更新告警规则（部分字段；未提供的字段保持不变）。"""
    return await _service(request).update_rule(rule_id, payload.model_dump(exclude_unset=True))


@router.delete("/rules/{rule_id}")
async def delete_rule(
    rule_id: str,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
    _owner: User = Depends(owner_only_user),
):
    """删除告警规则。"""
    return await _service(request).delete_rule(rule_id)


@router.get("/alerts/active")
async def get_active_alerts(
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    """当前「已报出但未恢复」的告警（含是否已确认 / 是否已升级）。

    通知中心据此区分「还在发生」与「历史记录」：没有这个视图时，用户只能看到一堆
    历史条目，无法判断哪条还在生效。
    """
    return {"alerts": _service(request).active_alerts()}


@router.post("/alerts/acknowledge")
async def acknowledge_alert(
    payload: AcknowledgeAlertDto,
    request: Request,
    user: dict[str, Any] = Depends(require_user),
):
    """确认一条告警：此后不再重复推送，恢复时也不补 ``resolved``。"""
    ok = _service(request).acknowledge_alert(payload.ruleId, payload.entityId)
    return {"success": ok}


@router.post("/{notification_id}/read")
async def mark_as_read(
    notification_id: str,
    request: Request,
    user: dict[str, Any] = Depends(get_current_user),
):
    """标记单条通知为已读（他人的个人提醒按不存在处理）。"""
    await _service(request).mark_as_read(notification_id, user_id=user.get("userId"))
    return {"success": True}


@router.delete("/{notification_id}")
async def delete_notification(
    notification_id: str,
    request: Request,
    user: dict[str, Any] = Depends(get_current_user),
):
    """删除单条通知。

    只标记已读的话前端点 × 之后条目不会消失（列表里仍然看得见），
    用户只能靠「清空全部」消掉一条 —— 这是 HS-FE-05 的后端一半。
    """
    deleted = await _service(request).delete(notification_id, user_id=user.get("userId"))
    if not deleted:
        # 幂等：重复删除 / 别的终端已经删过，按成功处理会让前端误以为「还在」。
        return {"success": True, "deleted": False}
    return {"success": True, "deleted": True}


__all__ = ["router"]
