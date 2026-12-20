"""3D 交互配置的**结构化诊断**（`config_diagnostics.py`）。

为什么需要它：``validate_config`` 只在保存时抛一句 422，用户（和排障的人）拿到的信息是
「配置无效」—— 一份 3D 面板可能有几十个分区，这句话定位不到任何地方。把
「同一条规则」同时用于**保存**与**只读检查**，前者拒绝、后者回报：

    {"valid": false, "findings": [{"scope": "lights", "reason": "…"}, …]}

实现方式（刻意不改各分区校验器）：

- 分区校验器仍是「失败即抛 422」，没有返回值；
- 这里按**分区**逐个跑，每个分区用独立的 :class:`ValidationContext`，
  捕获它的 422 并把 ``scope`` 记进去；
- 因此新增一个分区只需要在 :data:`CONFIG_SECTIONS` 里加一行，
  不需要改任何 ``validate_*`` 的签名。

保存路径（:func:`configured_validate_config`）会把失败的 ``scope`` 放进响应头
``x-homeos-config-scope``，便于前端与日志定位具体分区。
"""

from __future__ import annotations

import logging
from collections.abc import Callable
from typing import Any

from fastapi import HTTPException
from pydantic import BaseModel, Field

from .config_ctx import (
    CONFIG_INVALID,
    CONFIG_INVALID_MESSAGE,
    ValidationContext,
)
from .config_sections import (
    validate_appearance_sections,
    validate_core_sections,
    validate_devices_section,
    validate_environment_section,
    validate_lights_section,
    validate_navigation_defaults,
    validate_security_section,
)
from ...platform.core.http.errors import BusinessException, ErrorCode, api_error

logger = logging.getLogger("homeos.interaction3d.config")


class ConfigDiagnosticsRequest(BaseModel):
    """只读诊断的请求体：把一份 3D 控件 properties 交给同一套规则检查。"""

    properties: dict[str, Any] = Field(default_factory=dict)


# 路由本身在 `studio_additions.py`（鉴权在路由层，校验纯函数留在这里）。为什么不在本模块挂路由：本模块依赖 `config`（保存路径要复用 `configured_validate_config`），而 `access` 又依赖 `config`；路由需要 `require_access`，于是`access ↔ config ↔ config_diagnostics` 成环。

#: 分区清单：(报告里的 scope 名, 校验函数)。顺序即报错优先级。
CONFIG_SECTIONS: tuple[tuple[str, Callable[[ValidationContext, dict], None]], ...] = (
    ("core", validate_core_sections),
    ("navigation", validate_navigation_defaults),
    ("security", validate_security_section),
    ("appearance", validate_appearance_sections),
    ("lights", validate_lights_section),
    ("environment", validate_environment_section),
    ("devices", validate_devices_section),
)

#: 单个配置允许返回的最大 finding 数（防止一份畸形配置刷出几千条）。
MAX_FINDINGS = 32

#: ``ValidationContext.fail()`` 未指名到具体字段时的兜底文案。
GENERIC_REASON = "3D 交互配置无效，请检查户型、灯光、环境及图标设置。"

#: 分区名的中文标签（历史字段，报告里给人看）。
SCOPE_LABELS = {
    "core": "基础",
    "navigation": "导航",
    "security": "安防",
    "appearance": "外观",
    "lights": "灯光",
    "environment": "环境设备",
    "devices": "家电",
    "config": "整体",
}


def _scope_label(scope: str) -> str:
    return SCOPE_LABELS.get(scope, scope)


class ConfigurationCheck(ValidationContext):
    """字段级配置诊断对象（对齐上游 0.9.9 ``ConfigurationCheck``）。

    ``findings is None`` 时第一次失败即抛 422，``detail.configuration`` 携带
    ``{path, label, reason}``；传入 ``findings`` 列表时记录全部字段级问题并继续检查。
    """


def check_configuration(properties: Any) -> list[dict[str, Any]]:
    """跑一遍全部分区，返回**全部**字段级失败项（不抛错）。"""
    if not isinstance(properties, dict):
        return [{"path": [], "label": "", "reason": "3D 控件设置需要是对象。"}]
    findings: list[dict[str, Any]] = []
    for scope, validator in CONFIG_SECTIONS:
        if len(findings) >= MAX_FINDINGS:
            break
        check = ConfigurationCheck(findings)
        before = len(findings)
        try:
            with check.scope():
                validator(check, properties)
        except HTTPException as error:
            # 校验器若在 scoped 之外直接抛 422，也归一成字段级诊断。
            if len(findings) == before:
                detail = error.detail
                reason = detail if isinstance(detail, str) else (
                    detail.get("reason") or detail.get("message") if isinstance(detail, dict) else None
                )
                reason = reason.strip() if isinstance(reason, str) and reason.strip() else (
                    f"{_scope_label(scope)}分区的配置不合法。"
                )
                findings.append({"path": [], "label": "", "reason": reason})
            logger.debug("配置分区 %s 校验未通过：%s", scope, findings[-1].get("reason") if findings else "")
    return findings[:MAX_FINDINGS]


def diagnostic_payload(properties: Any) -> dict[str, object]:
    """诊断接口的响应体：``valid`` + ``findings``（与保存路径同口径的 path/label/reason）。"""
    findings = check_configuration(properties)
    return {
        "valid": not findings,
        "findings": findings,
    }


def configured_validate_config(properties: dict, *, findings: list[dict[str, Any]] | None = None) -> None:
    """保存路径的入口：失败时抛出带 ``apiErrorCode``、分区头与 ``configuration`` 详情的业务异常。

    与 ``config.validate_config`` 的区别：这个统一成
    ``apiErrorCode=INTERACTION3D_CONFIG_INVALID``（前端按码分派，不靠文案），
    并把分区名放进 ``x-homeos-config-scope`` 响应头、字段位置放进 ``detail.configuration``。
    """
    if not isinstance(properties, dict):
        finding = {"path": [], "label": "", "reason": "3D 控件设置需要是对象。"}
        if findings is not None:
            findings.append(finding)
            return
        raise BusinessException(
            ErrorCode.VALIDATION_FAILED,
            api_error("INTERACTION3D_CONFIG_INVALID"),
            422,
            detail={
                "code": CONFIG_INVALID,
                "message": CONFIG_INVALID_MESSAGE,
                "configuration": finding,
            },
        )
    for scope, validator in CONFIG_SECTIONS:
        check = ConfigurationCheck(findings)
        try:
            with check.scope():
                validator(check, properties)
        except HTTPException as error:
            if findings is not None:
                # 诊断模式（由 repair_binding_document 传入 problems）只收集，不中断。
                continue
            detail = error.detail
            configuration = detail.get("configuration") if isinstance(detail, dict) else None
            if not isinstance(configuration, dict):
                reason = detail.strip() if isinstance(detail, str) and detail.strip() else (
                    detail.get("reason") if isinstance(detail, dict) and isinstance(detail.get("reason"), str) else GENERIC_REASON
                )
                configuration = {"path": [], "label": "", "reason": reason}
            raise BusinessException(
                ErrorCode.VALIDATION_FAILED,
                api_error("INTERACTION3D_CONFIG_INVALID"),
                422,
                headers={"x-homeos-config-scope": scope},
                detail={
                    "code": CONFIG_INVALID,
                    "message": CONFIG_INVALID_MESSAGE,
                    "configuration": configuration,
                },
            ) from error


__all__ = [
    "CONFIG_SECTIONS",
    "MAX_FINDINGS",
    "ConfigurationCheck",
    "check_configuration",
    "configured_validate_config",
    "diagnostic_payload",
]
