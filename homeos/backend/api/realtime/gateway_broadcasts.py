"""实时网关广播 mixin：领域事件 fan-out 与批量状态广播。"""
from __future__ import annotations

import logging

logger = logging.getLogger("homeos.realtime.gateway")

import asyncio
import json
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

import socketio

from shared_py.runtime.clock import naive_utc_now

from .ws_payloads import (
    DomainBroadcastEvent,
    NotificationBroadcastEvent,
    entity_visible,
    ha_status_payload,
    iso_now,
    resync_suggested_payload,
    ws_event,
)
from ..platform.runtime.concurrency import gather_map

# 这些实例字段由组合方 ``RealtimeGateway.__init__`` 初始化；mixin 只提供方法，不重复声明默认值（那会在类上留下共享可变对象）。
# pyright: reportUninitializedInstanceVariable=false


if TYPE_CHECKING:
    import socketio


class BroadcastMixin:
    """领域事件 → 前端 store 的 fan-out。由 ``RealtimeGateway`` 组合使用。"""

    # 由 RealtimeGateway.__init__ 注入：
    sio: socketio.AsyncServer
    connected: set[str]
    app: Any

    if TYPE_CHECKING:
        # 会话镜像由 SubscriptionIndexMixin 提供；这里只声明契约。
        def _session_for(self, sid: str) -> dict[str, Any]: ...

    # HA 状态
    async def broadcast_ha_status(self, status: str, **extra: Any) -> None:
        await self.sio.emit("ha_status", ha_status_payload(status, extra))

    async def broadcast_entities_stale(self, reason: str = "ha_disconnected") -> None:
        await self.sio.emit(
            "entities_stale",
            ws_event("entities_stale", reason=reason, timestamp=iso_now()),
        )

    async def broadcast_ha_queue_dropped(self, message: dict[str, Any]) -> None:
        # 上游 message 里的 timestamp 优先于这里的兜底（保持旧语义）。
        await self.sio.emit(
            "ha_queue_dropped",
            ws_event("ha_queue_dropped", {"timestamp": iso_now(), **message}),
        )

    async def broadcast_resync_suggested(self, reason: str = "resync") -> None:
        """建议客户端整表软重拉（对账差异过大 / 回放不可用 / 背压）。

        与逐条补推的区别：服务端放弃「把每条差异都补发一次」，只告诉客户端
        「你的状态不可信，重新拉一遍」。前端按 ``reason`` 决定走增量还是全量。
        """
        await self.sio.emit("resync_suggested", resync_suggested_payload(reason))

    async def broadcast_entity_catalog_changed(self, event: dict[str, Any] | None = None) -> None:
        payload = ws_event(
            "entity_catalog_changed",
            {
                "operation": str((event or {}).get("operation") or "updated"),
                "counts": (event or {}).get("counts") or {},
                "timestamp": iso_now(),
            },
        )
        await self.sio.emit("entity_catalog_changed", payload)

    # 站内通知
    async def broadcast_notification(self, event: NotificationBroadcastEvent | dict[str, Any]) -> None:
        """站内通知广播（对齐 ws-push ``handleNotification``）。

        - ``channels`` 不含 ``socket`` 时跳过；
        - 无 ``entityId`` 的通知全员广播；
        - 绑定实体的通知按 ACL 过滤，并按 user room 去重推送；
        - 实际送达后异步回写 ``deliveredAt`` / ``deliveryChannels``。
        """
        raw_channels = event.get("channels")
        channels = raw_channels if isinstance(raw_channels, list) and raw_channels else ["in_app", "socket"]
        if "socket" not in channels:
            return
        message = ws_event("notification", event)
        entity_id = event.get("entityId")
        delivered = 0
        failed = 0
        # 自定义管理器会吞掉每个收件人的异常，``emit`` 永远不抛。用管理器的失败计数做前后差值，才能知道这一轮是否真的有失败 —— 否则「一个字节都没送出去」也会被记成送达，pending 重投再也不会发生。
        manager = getattr(self.sio, "manager", None)
        failed_before = int(getattr(manager, "failed_send_count", 0) or 0)
        if not entity_id:
            # 全员广播：必须以 ``emit`` 的真实结果为准，不能把「在线会话数」直接当作送达数。
            try:
                await self.sio.emit("notification", message)
            except Exception as exc:
                failed = max(1, len(self.connected))
                logger.warning("站内通知全员推送失败（保持待投递）：%s", exc)
            else:
                delivered = len(self.connected)
        else:
            from .state_delta import resolve_user_room_key

            rooms: set[str] = set()
            for sid in list(self.connected):
                session = self._session_for(sid)
                user = session.get("user") or {}
                if not entity_visible(user, str(entity_id)):
                    continue
                rooms.add(resolve_user_room_key(user, sid))
            if rooms:
                # 一个 room 发送失败不能让整条通知丢失：return_exceptions 让其余 room 照常收到。
                results = await gather_map(
                    sorted(rooms),
                    lambda room, _index: self.sio.emit("notification", message, to=room),
                    limit=16,
                    return_exceptions=True,
                )
                for result in results:
                    if isinstance(result, Exception):
                        failed += 1
                        logger.warning("站内通知推送失败: %s", result)
                    else:
                        delivered += 1
        notification_id = event.get("id")
        # 把管理器吞掉的逐收件人失败算进本轮结果。
        failed += max(0, int(getattr(manager, "failed_send_count", 0) or 0) - failed_before)
        # 只有「全部目标都推送成功」才回写 deliveredAt；任何失败都保持 pending，交由重投任务再次尝试（前端按 notification id 去重，重复投递无副作用）。
        if delivered > 0 and failed == 0 and notification_id:
            await self._mark_notification_delivered(str(notification_id), ["socket"])

    async def _mark_notification_delivered(self, notification_id: str, channels: list[str]) -> None:
        """通知送达回写（失败留痕；对齐 ``markNotificationDelivered`` 的"不阻断投递"语义）。"""
        from ..platform.database.json_field import parse_json_array
        from ..platform.database.models import Notification

        def _write() -> None:
            database = self.app.state.database
            with database.session_factory() as session:
                row = session.get(Notification, notification_id)
                if row is None:
                    return
                existing = [item for item in parse_json_array(row.delivery_channels) if isinstance(item, str)]
                merged = list(dict.fromkeys([*existing, *channels]))
                row.delivered_at = naive_utc_now()
                row.delivery_channels = json.dumps(merged, ensure_ascii=False)
                session.commit()

        try:
            await asyncio.to_thread(_write)
        except Exception:  # 回写失败只影响"已送达"标记，留痕后由下轮重投
            logger.warning(
                "通知送达回写失败（下轮将重投）：id=%s channels=%s", notification_id, channels, exc_info=True
            )

    # 地震预警
    async def broadcast_earthquake_alert(self, event: DomainBroadcastEvent | dict[str, Any]) -> None:
        """地震早期预警：高优先级全屏推送，携带震感与震中信息。"""
        await self.sio.emit("earthquake_alert", ws_event("earthquake_alert", event, timestamp=iso_now()))

    async def broadcast_earthquake_confirmation(self, event: DomainBroadcastEvent | dict[str, Any]) -> None:
        """台网核定速报 / 迟到确认：轻量公报弹层（非全屏倒计时）。"""
        payload = ws_event("earthquake_confirmation", event)
        payload.setdefault("alertKind", "confirmation")
        payload["timestamp"] = iso_now()
        await self.sio.emit("earthquake_confirmation", payload)

    async def broadcast_earthquake_cancel(self, event: DomainBroadcastEvent | dict[str, Any]) -> None:
        """取消报或用户关闭：前端据此关掉对应预警浮层。"""
        await self.sio.emit("earthquake_cancel", ws_event("earthquake_cancel", event, timestamp=iso_now()))

    # 领域事件 fan-out
    async def _emit_domain(self, event: str, message: DomainBroadcastEvent | dict[str, Any]) -> None:
        await self.sio.emit(event, message)

    async def broadcast_app_config_updated(self, sections: list[str] | None = None) -> None:
        """应用配置热更新：通知常亮终端重新拉取配置，无需手动刷新页面。"""
        sections_payload = [str(s) for s in (sections or []) if isinstance(s, str)]
        await self._emit_domain(
            "app_config_updated",
            ws_event("app_config_updated", sections=sections_payload, timestamp=iso_now()),
        )

    async def broadcast_home_mode_activated(self, event: DomainBroadcastEvent | dict[str, Any]) -> None:
        """家庭模式激活：广播模式 ID / 名称与执行统计（含未确认设备数）。"""
        await self._emit_domain(
            "home_mode",
            ws_event(
                "home_mode_activated",
                modeId=event.get("modeId"),
                modeName=event.get("modeName"),
                successCount=event.get("successCount"),
                totalCount=event.get("totalCount"),
                unverifiedCount=event.get("unverifiedCount") or 0,
                failedCount=event.get("failedCount"),
                timestamp=iso_now(),
            ),
        )

    async def broadcast_home_mode_deactivated(self, event: DomainBroadcastEvent | dict[str, Any]) -> None:
        """家庭模式停用：携带 modeId + exclusiveGroup + 仍激活的模式 id 列表。

        多互斥组可以同时激活，前端不能因为收到一条停用事件就清空所有激活标记。
        """
        remaining = event.get("remainingActiveModeIds")
        await self._emit_domain(
            "home_mode",
            ws_event(
                "home_mode_deactivated",
                modeId=event.get("modeId"),
                exclusiveGroup=event.get("exclusiveGroup"),
                remainingActiveModeIds=list(remaining) if isinstance(remaining, list) else [],
                timestamp=iso_now(),
            ),
        )

    async def broadcast_home_mode_restore_incomplete(self, event: DomainBroadcastEvent | dict[str, Any]) -> None:
        """模式停用但部分域无法恢复：前端据此提示「已恢复 N 个，M 类域跳过」。"""
        await self._emit_domain(
            "home_mode",
            ws_event(
                "home_mode_restore_incomplete",
                modeId=event.get("modeId"),
                exclusiveGroup=event.get("exclusiveGroup"),
                skippedDomains=event.get("skippedDomains") or [],
                restored=event.get("restored"),
                timestamp=iso_now(),
            ),
        )

    async def broadcast_automation_executed(self, event: DomainBroadcastEvent | dict[str, Any]) -> None:
        """自动化执行结果：供前端展示成功/失败状态。"""
        await self._emit_domain(
            "automation_executed",
            ws_event(
                "automation_executed",
                automationId=event.get("id"),
                name=event.get("name"),
                success=event.get("success"),
                timestamp=event.get("timestamp"),
            ),
        )

    async def broadcast_security_mode_changed(self, event: DomainBroadcastEvent | dict[str, Any]) -> None:
        """安防布防/撤防模式变更。"""
        await self._emit_domain("security_mode", ws_event("security_mode_changed", event))

    async def broadcast_security_zones_changed(self, event: DomainBroadcastEvent | dict[str, Any]) -> None:
        """安防区域配置变更：前端据此刷新区域列表。"""
        await self._emit_domain("security_zones", ws_event("security_zones_changed", event))

    async def broadcast_security_alarm(self, event: DomainBroadcastEvent | dict[str, Any]) -> None:
        """安防告警：携带告警实体、区域、模式与动作失败列表。"""
        await self._emit_domain("security_alarm", ws_event("security_alarm", event))

    async def broadcast_security_entry_pending(self, event: DomainBroadcastEvent | dict[str, Any]) -> None:
        """进入延时开始 / 窗口内合并：前端据此显示倒计时与「立即撤防」。"""
        await self._emit_domain("security_entry_pending", ws_event("security_entry_pending", event))

    async def broadcast_security_entry_resolved(self, event: DomainBroadcastEvent | dict[str, Any]) -> None:
        """进入延时结束（撤防取消 / 到点派发）：没有它前端倒计时会永久停留。"""
        await self._emit_domain("security_entry_resolved", ws_event("security_entry_resolved", event))

    async def broadcast_security_emergency(self, event: DomainBroadcastEvent | dict[str, Any]) -> None:
        """紧急事件（如 SOS）：默认 action 为 SOS。"""
        await self._emit_domain(
            "security_emergency",
            ws_event(
                "security_emergency",
                action=event.get("action") or "SOS",
                timestamp=event.get("timestamp") or iso_now(),
            ),
        )

    async def broadcast_security_emergency_completed(self, event: DomainBroadcastEvent | dict[str, Any]) -> None:
        """紧急事件解除：通知前端关闭告警 UI。"""
        await self._emit_domain("security_emergency_completed", ws_event("security_emergency_completed", event))

    async def broadcast_presence_changed(self, event: DomainBroadcastEvent | dict[str, Any]) -> None:
        """在场状态变化：成员是否在家。"""
        await self._emit_domain("presence_changed", ws_event("presence_changed", event))

    async def broadcast_presence_all_left(self, event: DomainBroadcastEvent | dict[str, Any]) -> None:
        """全员离家：触发离家模式相关自动化。"""
        await self._emit_domain("presence_all_left", ws_event("presence_all_left", event))

    async def broadcast_energy_anomaly(self, event: DomainBroadcastEvent | dict[str, Any]) -> None:
        """能耗异常检测：携带异常设备与原因。"""
        await self._emit_domain("energy_anomaly", ws_event("energy_anomaly", event))

    async def broadcast_frigate_detection(self, event: DomainBroadcastEvent | dict[str, Any]) -> None:
        """Frigate 检测事件：携带摄像头/事件 ID。"""
        await self._emit_domain("frigate_detection", ws_event("frigate_detection", event))

    async def broadcast_room_presence(self, event: DomainBroadcastEvent | dict[str, Any]) -> None:
        """房间级在场检测：携带房间名/是否有人/触发传感器。"""
        await self._emit_domain("room_presence", ws_event("room_presence", event))

    async def broadcast_tts_speak(self, event: DomainBroadcastEvent | dict[str, Any], tts_speak: Any) -> None:
        """后端发起的播报：先判定「该不该说、让谁说」，再投放并广播结果。

        三条决策（顺序不能换，任何一步都不能省）：
        1. **总开关**：``voice.ttsEnabled`` 关了就不出声。后端这条链路绕开了前端，
           不判就会出现「关掉语音播报，音箱照样念建议」。
        2. **冷却**：``other.speakCooldownMin`` 内同一句话只播一次，避免建议连珠炮。
        3. **输出方式**：``local``（或 ``auto`` 且有终端在线）广播 ``delivery=client``，
           由前端 ``speechSynthesis`` 播放；否则交给 ``TtsSpeakService`` 走 HA 音箱。

        ``delivery=skipped`` 是**预期静默**，``success`` 置 ``None``：前端据此只记日志，
        绝不弹出「自动播报失败」。
        """
        message = str(event.get("message") or "")
        ts = event.get("ts")
        try:
            timestamp = datetime.fromtimestamp(float(ts) / 1000, tz=UTC) if ts else datetime.now(UTC)
        except (TypeError, ValueError):  # fmt: skip
            logger.warning("TTS 播报时间戳非法，回退到服务端当前时间 ts=%r", ts)
            timestamp = datetime.now(UTC)

        delivery, reason, success, detail = await self._dispatch_tts(message, tts_speak)

        await self._emit_domain(
            "tts_speak",
            ws_event(
                "tts_speak",
                message=message,
                delivery=delivery,
                reason=reason,
                success=success,
                detail=detail,
                timestamp=timestamp.strftime("%Y-%m-%dT%H:%M:%S.") + f"{timestamp.microsecond // 1000:03d}Z",
            ),
        )

    async def _dispatch_tts(self, message: str, tts_speak: Any) -> tuple[str, str, bool | None, str | None]:
        """返回 ``(delivery, reason, success, detail)``。"""
        if not message.strip():
            return "skipped", "empty-message", None, None
        if hasattr(tts_speak, "enabled") and not tts_speak.enabled():
            logger.debug("TTS 播报跳过：语音播报总开关已关闭")
            return "skipped", "tts-disabled", None, None
        if hasattr(tts_speak, "should_announce"):
            allowed, reason = tts_speak.should_announce(message)
            if not allowed:
                logger.debug("TTS 播报跳过：冷却期内（%s）", reason)
                return "skipped", reason or "cooldown", None, None

        mode = tts_speak.output_mode() if hasattr(tts_speak, "output_mode") else "ha"
        if mode == "local" or (mode == "auto" and self.connected):
            # 前端各自本机发声：无法逐个确认是否真的播了，success 保持 None（未知）
            return "client", "", None, None

        result = await tts_speak.speak(message)
        success = bool(result.get("success"))
        if not success and hasattr(tts_speak, "release_announce"):
            tts_speak.release_announce(message)
        return "ha", "", success, result.get("message")
