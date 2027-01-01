"""领域事件 → Socket.IO 广播桥（对齐 ``modules/ws-push/domain-events.helper.ts``）。

进程内事件总线（``LocalEventBus``）上的领域事件在此转译为 WS 客户端事件。
覆盖范围（对齐 Nest ``WsPushDomainEventsHelper``）：

 - ``notification.created`` → ``notification``（按实体 ACL 过滤 + 用户房间去重）；
 - ``homeMode.activated`` / ``homeMode.deactivated`` → ``home_mode``；
 - ``automation.executed`` → ``automation_executed``；
 - ``security.modeChanged`` / ``zonesConfigured`` / ``alarm`` / ``emergency`` /
   ``emergencyCompleted`` → ``security_*``；
 - ``presence.changed`` / ``everyoneLeft`` / ``roomChanged`` → ``presence_*`` / ``room_presence``；
 - ``energy.anomaly`` → ``energy_anomaly``；
 - ``frigate.detection`` → ``frigate_detection``；
 - ``tts.speak`` → 选路播报后广播 ``tts_speak``；
 - ``earthquake.alert`` / ``earthquake.confirmation`` / ``earthquake.cancel`` → 地震全屏预警 / 公报弹层 / 取消；
 - ``app.config.updated`` → ``app_config_updated``（常亮终端热重载前端配置）。
"""

from __future__ import annotations

import logging
from typing import Any

logger = logging.getLogger("homeos.realtime.domain_events")


class DomainEventBridge:
    """把事件总线上的领域事件转译并广播给在线 WS 客户端。"""

    def __init__(self, event_bus: Any, gateway: Any, tts_speak: Any = None) -> None:
        self._event_bus = event_bus
        self._gateway = gateway
        self._tts_speak = tts_speak

    def bind(self) -> None:
        if self._event_bus is None:
            return
        handlers = {
            "notification.created": self._handle_notification,
            "homeMode.activated": self._handle_home_mode_activated,
            "homeMode.deactivated": self._handle_home_mode_deactivated,
            "homeMode.restoreIncomplete": self._handle_home_mode_restore_incomplete,
            "automation.executed": self._handle_automation_executed,
            "security.modeChanged": self._handle_security_mode_changed,
            "security.zonesConfigured": self._handle_security_zones_changed,
            "security.alarm": self._handle_security_alarm,
            "security.entryPending": self._handle_security_entry_pending,
            "security.entryResolved": self._handle_security_entry_resolved,
            "security.emergency": self._handle_security_emergency,
            "security.emergencyCompleted": self._handle_security_emergency_completed,
            "presence.changed": self._handle_presence_changed,
            "presence.everyoneLeft": self._handle_everyone_left,
            "presence.roomChanged": self._handle_room_presence,
            "energy.anomaly": self._handle_energy_anomaly,
            "frigate.detection": self._handle_frigate_detection,
            "tts.speak": self._handle_tts_speak,
            "earthquake.alert": self._handle_earthquake_alert,
            "earthquake.confirmation": self._handle_earthquake_confirmation,
            "earthquake.cancel": self._handle_earthquake_cancel,
            "app.config.updated": self._handle_app_config_updated,
        }
        for event_name, handler in handlers.items():
            self._event_bus.on(event_name, handler)

    # 通用分发
    async def _safe(self, label: str, method: Any, event: Any) -> None:
        if not isinstance(event, dict):
            return
        try:
            await method(event)
        except Exception as exc:
            logger.warning("%s WS 推送失败: %s", label, exc)

    # 通知
    async def _handle_notification(self, event: Any) -> None:
        if not isinstance(event, dict):
            return
        try:
            await self._gateway.broadcast_notification(event)
        except Exception as exc:
            logger.warning("通知 WS 推送失败: %s", exc)

    # 家庭模式 / 自动化
    async def _handle_home_mode_activated(self, event: Any) -> None:
        await self._safe("家庭模式激活", self._gateway.broadcast_home_mode_activated, event)

    async def _handle_home_mode_deactivated(self, event: Any) -> None:
        await self._safe("家庭模式停用", self._gateway.broadcast_home_mode_deactivated, event)

    async def _handle_home_mode_restore_incomplete(self, event: Any) -> None:
        await self._safe("家庭模式恢复不完整", self._gateway.broadcast_home_mode_restore_incomplete, event)

    async def _handle_automation_executed(self, event: Any) -> None:
        await self._safe("自动化执行", self._gateway.broadcast_automation_executed, event)

    # 安防
    async def _handle_security_mode_changed(self, event: Any) -> None:
        await self._safe("安防模式", self._gateway.broadcast_security_mode_changed, event)

    async def _handle_security_zones_changed(self, event: Any) -> None:
        await self._safe("安防区域", self._gateway.broadcast_security_zones_changed, event)

    async def _handle_security_alarm(self, event: Any) -> None:
        await self._safe("安防告警", self._gateway.broadcast_security_alarm, event)

    async def _handle_security_entry_pending(self, event: Any) -> None:
        await self._safe("安防进入延时", self._gateway.broadcast_security_entry_pending, event)

    async def _handle_security_entry_resolved(self, event: Any) -> None:
        await self._safe("安防进入延时结束", self._gateway.broadcast_security_entry_resolved, event)

    async def _handle_security_emergency(self, event: Any) -> None:
        await self._safe("紧急求助", self._gateway.broadcast_security_emergency, event)

    async def _handle_security_emergency_completed(self, event: Any) -> None:
        await self._safe("紧急求助结束", self._gateway.broadcast_security_emergency_completed, event)

    # 在场 / 能耗 / 检测 / 儿童模式
    async def _handle_presence_changed(self, event: Any) -> None:
        await self._safe("在场状态", self._gateway.broadcast_presence_changed, event)

    async def _handle_everyone_left(self, event: Any) -> None:
        await self._safe("全员离家", self._gateway.broadcast_presence_all_left, event)

    async def _handle_room_presence(self, event: Any) -> None:
        await self._safe("房间在场", self._gateway.broadcast_room_presence, event)

    async def _handle_energy_anomaly(self, event: Any) -> None:
        await self._safe("能耗异常", self._gateway.broadcast_energy_anomaly, event)

    async def _handle_frigate_detection(self, event: Any) -> None:
        await self._safe("Frigate 检测", self._gateway.broadcast_frigate_detection, event)

    # TTS / 地震
    async def _handle_tts_speak(self, event: Any) -> None:
        if not isinstance(event, dict) or self._tts_speak is None:
            return
        try:
            await self._gateway.broadcast_tts_speak(event, self._tts_speak)
        except Exception as exc:
            logger.warning("TTS 播报 WS 推送失败: %s", exc)

    async def _handle_earthquake_alert(self, event: Any) -> None:
        await self._safe("地震预警", self._gateway.broadcast_earthquake_alert, event)

    async def _handle_earthquake_confirmation(self, event: Any) -> None:
        await self._safe("地震速报", self._gateway.broadcast_earthquake_confirmation, event)

    async def _handle_earthquake_cancel(self, event: Any) -> None:
        await self._safe("地震取消", self._gateway.broadcast_earthquake_cancel, event)

    # 应用配置热更新
    async def _handle_app_config_updated(self, event: Any) -> None:
        sections: list[str] = []
        if isinstance(event, list):
            sections = [str(item) for item in event if isinstance(item, str)]
        elif isinstance(event, dict):
            raw = event.get("sections")
            if isinstance(raw, list):
                sections = [str(item) for item in raw if isinstance(item, str)]
        try:
            await self._gateway.broadcast_app_config_updated(sections)
        except Exception as exc:
            logger.warning("应用配置热更新 WS 推送失败: %s", exc)


__all__ = ["DomainEventBridge"]
