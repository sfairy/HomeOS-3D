"""紧急求助设备联动：读取紧急配置、驱动警报器 / 灯具、自动布防与完成事件。"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from .bus import LocalEventBus
from .layout import load_active_project_layout, schedule_security_event
from .panel_emergency_config import (
    normalize_security_emergency,
    resolve_builtin_profile,
    resolve_emergency_light_pool,
    should_run_builtin_emergency,
    should_run_custom_emergency_actions,
)
from .panel_linkage import SecurityLinkageHelper
from ...platform.runtime.clock import iso_now_ms

logger = logging.getLogger("homeos.security.panel")


class SecurityEmergencyRunnerHelper:
    def __init__(
        self, *, session_factory, bus: LocalEventBus, ha_connector, linkage: SecurityLinkageHelper, arm
    ) -> None:
        self._session_factory = session_factory
        self._bus = bus
        self._ha = ha_connector
        self._linkage = linkage
        self._arm = arm

    async def load_emergency_layout(self) -> tuple[dict[str, Any], list[str]]:
        # 紧急求助主路径不能把同步 DB 查询压在事件循环上；读取逻辑整体放 worker 线程。
        return await asyncio.to_thread(self._load_emergency_layout_blocking)

    def _load_emergency_layout_blocking(self) -> tuple[dict[str, Any], list[str]]:
        try:
            _project_id, layout = load_active_project_layout(self._session_factory)
            if not isinstance(layout, dict) or not layout:
                return normalize_security_emergency(None), []
            light_pool = layout.get("awaySimulationLightPool")
            return (
                normalize_security_emergency(layout.get("securityEmergency")),
                [item for item in light_pool if item] if isinstance(light_pool, list) else [],
            )
        except Exception as exc:
            logger.warning("读取紧急求助配置失败，回退默认：%s", exc)
            return normalize_security_emergency(None), []

    async def run_builtin_emergency(
        self, profile: str, cfg: dict[str, Any], away_light_pool: list[str]
    ) -> dict[str, int]:
        results = {"sirens": 0, "lights": 0, "failed": 0}
        brightness = cfg.get("lightBrightnessPct")

        try:
            sirens = await self._ha.fetch_entities_by_domain("siren")
            siren_result = await self._linkage.call_service_batch(
                [{"domain": "siren", "service": "turn_on", "entity_id": s["entity_id"], "data": {}} for s in sirens],
                "紧急求助 sirens",
                "emergency_action_failed",
            )
            results["sirens"] = siren_result["ok"]
            results["failed"] += siren_result["failed"]
        except Exception as exc:
            # 紧急求助里「拉不起警报器」必须留痕：它是这条链路的核心动作，静默吞等于假成功。
            logger.warning("紧急求助获取/驱动警报器失败: %s", exc)
            schedule_security_event(
                self._session_factory,
                "emergency_siren_failed",
                f"紧急求助驱动警报器失败: {exc}",
            )

        light_ids: list[str] = []
        if profile == "full_home":
            try:
                lights = await self._ha.fetch_entities_by_domain("light")
                light_ids = [light["entity_id"] for light in lights]
            except Exception as exc:
                logger.warning("紧急求助获取灯具列表失败: %s", exc)
                schedule_security_event(
                    self._session_factory,
                    "emergency_lights_failed",
                    f"紧急求助获取灯具列表失败: {exc}",
                )
        else:
            light_ids = resolve_emergency_light_pool(cfg, away_light_pool)
            if not light_ids:
                logger.warning(
                    "重点区域模式未配置灯池,已跳过灯光联动(仍可配置 emergency.lightPool 或 awaySimulationLightPool)"
                )

        if light_ids:
            light_result = await self._linkage.call_service_batch(
                [
                    {
                        "domain": "light",
                        "service": "turn_on",
                        "entity_id": entity_id,
                        "data": {"brightness_pct": brightness},
                    }
                    for entity_id in light_ids
                ],
                "紧急求助 lights",
                "emergency_action_failed",
            )
            results["lights"] = light_result["ok"]
            results["failed"] += light_result["failed"]
        return results

    async def run_emergency_actions(self) -> dict[str, int]:
        cfg, away_light_pool = await self.load_emergency_layout()
        results = {"executed": 0, "sirens": 0, "lights": 0, "failed": 0}

        if should_run_custom_emergency_actions(cfg):
            custom = await self._linkage.execute_ha_actions(
                cfg.get("actions") or [], "紧急求助", "emergency_action_failed"
            )
            results["executed"] = custom["executed"]
            results["failed"] += custom["failed"]

        if should_run_builtin_emergency(cfg):
            builtin = await self.run_builtin_emergency(resolve_builtin_profile(cfg), cfg, away_light_pool)
            results["sirens"] = builtin["sirens"]
            results["lights"] = builtin["lights"]
            results["failed"] += builtin["failed"]
        elif not should_run_custom_emergency_actions(cfg):
            if cfg.get("mode") == "notify_only":
                logger.warning("紧急求助:静默通知模式,跳过设备联动")
            elif cfg.get("mode") == "custom" and not cfg.get("appendBuiltin"):
                logger.warning("紧急求助:完全自定义且无叠加内置,无设备联动")

        if cfg.get("autoArmAway"):
            try:
                await self._arm(
                    "armed_away",
                    None,
                    {
                        "source": "emergency",
                        # 只跳过声光域：门锁/阀门等安全动作仍要执行，不能整体跳过。
                        "skipActionDomains": ["siren", "light"],
                        "force": True,
                    },
                )
                logger.warning("紧急求助:已自动离家布防(跳过声光联动,避免与求救声光冲突)")
            except Exception as exc:
                schedule_security_event(
                    self._session_factory,
                    "emergency_action_failed",
                    f"紧急求助自动布防失败: {exc}",
                )

        await self._bus.emit(
            "security.emergencyCompleted",
            {**results, "mode": cfg.get("mode"), "timestamp": iso_now_ms()},
        )
        logger.warning(
            "求救联动完成: 自定义 %s, 警报器 %s, 灯具 %s, 失败 %s",
            results["executed"],
            results["sirens"],
            results["lights"],
            results["failed"],
        )
        return results


__all__ = [
    "SecurityEmergencyRunnerHelper",
]