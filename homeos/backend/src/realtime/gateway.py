"""Socket.IO 推送网关（msgpack 线协议），逐条对齐 Nest ``WsPushGateway`` 的核心契约。

本类只保留**编排**：连接生命周期、订阅索引、广播载荷分别在
``gateway_lifecycle.py`` / ``gateway_subscriptions.py`` / ``gateway_broadcasts.py``
三个协作者里（通过 mixin 组合，对外方法名与调用方均不变）；载荷构造函数在
``ws_payloads.py``，其中 ``ws_event`` 保证**服务端事件类型优先**，客户端/领域
payload 里的同名 ``type`` 无法覆盖真实事件名。

已实现：
- msgpack 解析器 + notepack ExtType 兼容；
- 握手 JWT 鉴权（Cookie ``auth_token``）、用户房间、订阅分组；
- 首推序列：ha_status(early) → initial_states(单条/分片 begin/chunk/end) → state_replay → ha_status(final)；
- 客户端事件 ``update_subscription`` / ``ha_sync_fe_latency``；
- 广播 API：ha_status / state_changed_batch / entities_stale / ha_queue_dropped /
  notification / home_mode / automation_executed / security_* / presence_* /
  energy_anomaly / frigate_detection / room_presence / tts_speak / earthquake_*；
- HA connector 事件接入 + 领域事件 fan-out（见 ``domains/ha/integration/service.py``、``realtime/domain_events.py``）。
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any
from urllib.parse import urlsplit

import msgpack
import socketio
from engineio import packet as eio_packet
from socketio import msgpack_packet, packet
from socketio.async_manager import AsyncManager
from sqlalchemy.orm import Session

from .push_support import (
    is_entity_visible_to_client,
    parse_state_replay_params,
    resolve_user_room_key,
    resolve_ws_max_buffer_bytes,
    resolve_ws_push_backpressure_frames,
    should_replay_state,
    to_ws_state_change_payload,
)
from .state_store import REPLAY_TRUNCATION_CURSOR_STALE, StateStore
from .ws_payloads import (
    REPLAY_ONLY_MAX_CHANGES,
    DomainBroadcastEvent,
    HaStatusSnapshot,
    NotificationBroadcastEvent,
    as_set,
    entity_visible,
    ha_status_payload,
    iso_now,
    ms_to_iso,
    resync_suggested_payload,
    visibility_cache_for,
    ws_event,
)
from ..domains.license import features as feature_codes
from ..platform.core.db.json_field import object_field
from ..platform.core.entity.domain import get_entity_domain
from ..platform.core.runtime.app_config import load_raw_config
from ..platform.core.runtime.observability import record_ha_sync_fe_latency_samples, record_ha_sync_latency
from ..platform.security.entity_access import (
    WS_PUSH_CRITICAL_DOMAINS,
    filter_entities_by_access,
    resolve_entity_restrictions,
    sort_entities_by_sync_priority,
)
from ..platform.security.ws_auth import extract_auth_token_from_cookie, resolve_ws_user

# ===== gateway_broadcasts.py =====
# 这些实例字段由组合方 ``RealtimeGateway.__init__`` 初始化；mixin 只提供方法，
# 不重复声明默认值（那会在类上留下共享可变对象）。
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

    # ------------------------------------------------------------------ HA 状态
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

    # ------------------------------------------------------------------ 站内通知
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
        # 自定义管理器会吞掉每个收件人的异常，``emit`` 永远不抛。用管理器的失败计数
        # 做前后差值，才能知道这一轮是否真的有失败 —— 否则「一个字节都没送出去」也会
        # 被记成送达，pending 重投再也不会发生。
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
            from .push_support import resolve_user_room_key

            rooms: set[str] = set()
            for sid in list(self.connected):
                session = self._session_for(sid)
                user = session.get("user") or {}
                if not entity_visible(user, str(entity_id)):
                    continue
                rooms.add(resolve_user_room_key(user, sid))
            if rooms:
                # 一个 room 发送失败不能让整条通知丢失：return_exceptions 让其余 room 照常收到。
                results = await asyncio.gather(
                    *[self.sio.emit("notification", message, to=room) for room in rooms],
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
        # 只有「全部目标都推送成功」才回写 deliveredAt；任何失败都保持 pending，
        # 交由重投任务再次尝试（前端按 notification id 去重，重复投递无副作用）。
        if delivered > 0 and failed == 0 and notification_id:
            await self._mark_notification_delivered(str(notification_id), ["socket"])

    async def _mark_notification_delivered(self, notification_id: str, channels: list[str]) -> None:
        """通知送达回写（失败留痕；对齐 ``markNotificationDelivered`` 的"不阻断投递"语义）。"""
        from ..platform.core.db.json_field import parse_json_array
        from ..platform.core.db.models import Notification

        def _write() -> None:
            database = self.app.state.database
            with database.session_factory() as session:
                row = session.get(Notification, notification_id)
                if row is None:
                    return
                existing = [item for item in parse_json_array(row.delivery_channels) if isinstance(item, str)]
                merged = list(dict.fromkeys([*existing, *channels]))
                row.delivered_at = datetime.now(UTC).replace(tzinfo=None)
                row.delivery_channels = json.dumps(merged, ensure_ascii=False)
                session.commit()

        try:
            await asyncio.to_thread(_write)
        except Exception:  # 回写失败只影响"已送达"标记，留痕后由下轮重投
            logger.warning(
                "通知送达回写失败（下轮将重投）：id=%s channels=%s", notification_id, channels, exc_info=True
            )

    # ------------------------------------------------------------------ 地震预警
    async def broadcast_earthquake_alert(self, event: DomainBroadcastEvent | dict[str, Any]) -> None:
        """地震早期预警：高优先级全屏推送，携带震感与震中信息。"""
        await self.sio.emit("earthquake_alert", ws_event("earthquake_alert", event, timestamp=iso_now()))

    async def broadcast_earthquake_confirmation(self, event: DomainBroadcastEvent | dict[str, Any]) -> None:
        """台网核定速报 / 迟到确认：轻量公报弹层（非全屏倒计时）。"""
        payload = ws_event("earthquake_confirmation", event)
        payload.setdefault("alertKind", "confirmation")
        payload["timestamp"] = iso_now()
        await self.sio.emit("earthquake_confirmation", payload)

    # ------------------------------------------------------------------ 领域事件 fan-out
    async def _emit_domain(self, event: str, message: DomainBroadcastEvent | dict[str, Any]) -> None:
        await self.sio.emit(event, message)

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


# ===== gateway_lifecycle.py =====
# 这些实例字段由组合方 ``RealtimeGateway.__init__`` 初始化；mixin 只提供方法，
# 不重复声明默认值（那会在类上留下共享可变对象）。
# pyright: reportUninitializedInstanceVariable=false


if TYPE_CHECKING:
    import socketio

    from .state_store import StateStore


class ConnectionLifecycleMixin:
    """握手 / 首推 / 断线 / 踢人。由 ``RealtimeGateway`` 组合使用。"""

    sio: socketio.AsyncServer
    app: Any
    state_store: StateStore
    connected: set[str]
    _baseline_ready: set[str]
    _resync_pending: set[str]
    _sessions: dict[str, dict[str, Any]]
    _license_listener_registered: bool
    _loop: asyncio.AbstractEventLoop | None
    #: 正在握手（_on_connect 未返回）的 sid；断连清理早于登记时用来留 tombstone。
    _connecting: set[str]
    _closed_sids: set[str]
    #: 每连接背压丢弃计数（由 RealtimeGateway 的 ``__init__`` 初始化）。
    _backpressure_drops: dict[str, int]

    if TYPE_CHECKING:
        # 由 RealtimeGateway 提供：
        @property
        def settings(self) -> Any: ...

        def _ha_configured(self) -> bool: ...

        def _ha_status_snapshot(self) -> Any: ...

        def _ws_config(self) -> Any: ...

        async def _ws_config_async(self) -> Any: ...

        def _apply_state_config(self) -> None: ...

        async def _apply_state_config_async(self) -> None: ...

        def _index_subscription(self, sid: str, domains_raw: Any, pinned_raw: Any) -> None: ...

        def _unindex_subscription(self, sid: str) -> None: ...

        def _session_for(self, sid: str) -> dict[str, Any]: ...

    # ------------------------------------------------------------------ 首推
    async def _emit_connect_state_replay(self, sid: str, user: Any, auth_fields: dict[str, Any]) -> str:
        # 只有明确声明「本地已有基线」的客户端才走增量：首次打开页面（无缓存）时
        # 前端也会带一个 60s 前的 since，若据此跳过快照，新客户端会拿到空实体表。
        if not auth_fields.get("hasBaseline"):
            return "none"
        since_raw = auth_fields.get("since")
        last_event_raw = auth_fields.get("lastEventId")
        since_ms, last_event_id = parse_state_replay_params(since_raw, last_event_raw)
        if not should_replay_state(since_ms, last_event_id):
            return "none"
        # 客户端基线之后发生过全量同步：``set_all`` 会把差异写进 ``_recent``，但
        # 「查出 0 处差异」或「差异已被环形缓冲挤出」两种情况下回放都会是空的，
        # 而客户端会把空回放当成「已经补齐」→ 实体表永久停在基线时刻。
        # 只有当回放记录确实覆盖到那次全量同步的时刻，增量才可信。
        full_sync_ms = self.state_store.get_last_full_sync_ms()
        if full_sync_ms and since_ms and full_sync_ms > since_ms:
            covered = any(
                float(record["at"]) >= full_sync_ms
                for record in self.state_store.get_recent_changes_since(since_ms, last_event_id)
            )
            if not covered:
                logger.info(
                    "state_replay 覆盖不到上次全量同步(sync=%s since=%s),建议客户端重同步 sid=%s",
                    ms_to_iso(full_sync_ms),
                    ms_to_iso(since_ms),
                    sid,
                )
                await self.sio.emit("resync_suggested", resync_suggested_payload("full_sync_after_since"), to=sid)
                return "resync"
        truncation_reason = self.state_store.replay_truncation_reason(since_ms, last_event_id)
        if truncation_reason is not None:
            # 两种「游标不可信」的处置相同（整包重拉），但原因必须分开记：
            # 后端每次重启后，所有页面的游标都必然「超前」新进程的 seq，缓冲一条都没淘汰；
            # 若统一打成「起点已淘汰」，排障时会把重启噪声误读成缓冲容量不足。
            if truncation_reason == REPLAY_TRUNCATION_CURSOR_STALE:
                logger.info(
                    "state_replay 游标来自旧进程(本进程seq=%d<lastEventId=%d),建议客户端重同步 sid=%s",
                    self.state_store.get_latest_change_id(),
                    last_event_id,
                    sid,
                )
            else:
                logger.info(
                    "state_replay 起点已淘汰(since=%s lastEventId=%d 已滚出缓冲),建议客户端重同步 sid=%s",
                    ms_to_iso(since_ms) if since_ms else "-",
                    last_event_id,
                    sid,
                )
            await self.sio.emit("resync_suggested", resync_suggested_payload("replay_truncated"), to=sid)
            return "resync"
        replay = [
            record
            for record in self.state_store.get_recent_changes_since(since_ms, last_event_id)
            if entity_visible(user, record["entity_id"])
        ]
        if len(replay) > REPLAY_ONLY_MAX_CHANGES:
            # 增量比全量还大时全量更划算（压缩率与分片大小都更可控）。
            logger.info("state_replay 变更过多(%d),退回全量快照 sid=%s", len(replay), sid)
            await self.sio.emit("resync_suggested", resync_suggested_payload("replay_too_large"), to=sid)
            return "resync"
        # 即使回放为空也要下发：客户端靠这条消息判定「基线已补齐」（服务端返回
        # replayed 后不会再发 initial_states），漏发会让前端一直停在未同步状态。
        await self.sio.emit(
            "state_replay",
            {
                "type": "state_replay",
                "changes": [
                    to_ws_state_change_payload(
                        {
                            "entity_id": record["entity_id"],
                            "old_state": None,
                            "new_state": record["new_state"],
                            "changed_at": ms_to_iso(record["at"]),
                            # 回放里 ``new_state is None`` 就是「该实体已被删除」：
                            # 不带标记的话客户端会把它当成一条空 delta 合并掉，
                            # 幽灵实体只能等下一次全量才消失。
                            **({"removed": True} if record["new_state"] is None else {}),
                        }
                    )
                    for record in replay
                ],
                "count": len(replay),
                "lastEventId": self.state_store.get_latest_change_id(),
                "timestamp": iso_now(),
            },
            to=sid,
        )
        return "replayed"

    async def _finish_connect_sync(
        self,
        sid: str,
        user: Any,
        auth_fields: dict[str, Any],
        entities: list[Any],
        replay_chunk_size: int,
        critical_domains: list[str] | None = None,
    ) -> None:
        """全量初态（或增量回放）+ 最终 ha_status。"""
        # 先尝试增量回放：客户端带了可用的 since/lastEventId 且缓冲未截断时，
        # 回放本身就是「当前状态」，再推 705 条全量快照纯属重复下行。
        replay_result = await self._emit_connect_state_replay(sid, user, auth_fields)
        if replay_result != "replayed":
            # 重新取一次快照。``entities`` 是握手早期生成的，之后到这里有几个 await
            # （订阅索引、回放判定）；此期间并发广播会把更新的增量推给本连接，而前端
            # 用 ``initStates(force: true)`` 处理初态 —— 旧快照会把刚推来的新值覆盖回旧值。
            entities = self._fresh_connect_snapshot(user, entities, critical_domains or [])
            try:
                await self._emit_initial_states(sid, entities, replay_chunk_size)
            except Exception:
                # 前端已经收到 sync_error 提示，但服务端此前一个字都没记 ——
                # 初态下发失败（多半是序列化或 socket 异常）只能靠客户端现象反推。
                logger.warning("初态下发失败：sid=%s entities=%d", sid, len(entities), exc_info=True)
                await self.sio.emit(
                    "sync_error",
                    {
                        "type": "sync_error",
                        "code": "initial_states_failed",
                        "count": len(entities),
                    },
                    to=sid,
                )

        final = self._ha_status_snapshot()
        await self.sio.emit(
            "ha_status",
            ha_status_payload("connected" if final["connected"] else "disconnected", final),
            to=sid,
        )

    def _fresh_connect_snapshot(self, user: Any, fallback: list[Any], critical_domains: list[str]) -> list[Any]:
        """重取一份「当前」初态快照；任何异常都退回握手期生成的那份。"""
        getter = getattr(self.state_store, "get_all", None)
        if not callable(getter):
            return fallback
        try:
            rows = getter()
        except Exception:
            logger.debug("重取初态快照失败，沿用握手期快照", exc_info=True)
            return fallback
        if not isinstance(rows, list) or not rows:
            return fallback
        return sort_entities_by_sync_priority(filter_entities_by_access(rows, user), list(critical_domains))

    async def _emit_initial_states(self, sid: str, entities: list[dict[str, Any]], chunk_size: int) -> None:
        chunk_size = max(1, int(chunk_size))
        total = len(entities)
        # 按实体规模自适应 Socket.IO 帧缓冲（对齐 Nest applyEntityCountBufferTuning）
        self.apply_entity_count_buffer_tuning(total)
        timestamp = iso_now()
        if total <= chunk_size:
            await self.sio.emit(
                "initial_states",
                {"type": "initial_states", "entities": entities, "count": total, "timestamp": timestamp},
                to=sid,
            )
            return
        await self.sio.emit(
            "initial_states_begin",
            {"type": "initial_states_begin", "count": total, "chunkSize": chunk_size, "timestamp": timestamp},
            to=sid,
        )
        for offset in range(0, total, chunk_size):
            chunk = entities[offset : offset + chunk_size]
            await self.sio.emit(
                "initial_states_chunk",
                {
                    "type": "initial_states_chunk",
                    "offset": offset,
                    "count": len(chunk),
                    "total": total,
                    "entities": chunk,
                },
                to=sid,
            )
            await asyncio.sleep(0)
        await self.sio.emit(
            "initial_states_end",
            {"type": "initial_states_end", "count": total, "timestamp": iso_now()},
            to=sid,
        )

    async def _wait_for_ha_entity_sync(self, timeout_ms: int) -> None:
        """等首轮全量同步落地（有上限），避免客户端拿到空实体表。

        提前返回的三种情况，缺一个都会让「新建连接」白等满超时：
        1. 已经同步过（``is_ha_synced``）；
        2. 未配置 HA（永远不会同步）；
        3. **HA 当前没连上**（``is_ha_connected`` 为假）：等满 90s 也等不到快照，
           期间客户端只看到空列表，还会误判成「后端挂了」。
        """
        if self.state_store.is_ha_synced():
            return
        # 未配置 HA 时不做长等待（否则每个连接都会阻塞至超时）；直接推当前缓存。
        if not self._ha_configured():
            return
        if not self.state_store.is_ha_connected():
            # 连接断了 / 正在重连：缓存是此刻能给的全部，先推出去，同步完成后再靠
            # 重同步广播与增量补齐。
            logger.debug("HA 未连接，跳过首轮同步等待，先下发缓存快照")
            return
        deadline = asyncio.get_event_loop().time() + timeout_ms / 1000
        while asyncio.get_event_loop().time() < deadline:
            if self.state_store.is_ha_synced():
                return
            # 等待期间 HA 掉线：继续等只会拖住握手。
            if not self.state_store.is_ha_connected():
                return
            await asyncio.sleep(0.25)

    def apply_entity_count_buffer_tuning(self, entity_count: int | None = None) -> None:
        """按实体规模自适应 Socket.IO 帧缓冲（对齐 Nest ``applyEntityCountBufferTuning``）。"""
        count = self.state_store.get_count() if entity_count is None else int(entity_count)
        target = resolve_ws_max_buffer_bytes(count)
        engineio = getattr(self.sio, "eio", None)
        if engineio is not None and getattr(engineio, "max_http_buffer_size", None) != target:
            engineio.max_http_buffer_size = target
            logger.info("Socket.IO 帧缓冲已按实体数 %s 调整为 %sMB", count, round(target / 1024 / 1024))

    # ------------------------------------------------------------------ 握手
    async def _on_connect(self, sid: str, environ: dict[str, Any], auth: Any) -> None:
        """握手入口：标记「正在握手」，并把握手期间断连的 sid 统一收尾清理。

        connect / disconnect 处理函数各自跑在独立 task 里（engineio 对每个消息都走
        start_background_task），所以客户端「连上就断」时 _on_disconnect 完全可能先于
        这里的登记动作跑完。若之后 connect 继续把 sid 写进 connected / _baseline_ready /
        订阅索引 / 会话镜像，清理不会再有第二次机会 —— 该 sid 会成为永久死 sid，参与之后
        的每一次广播。_closed_sids 就是这个交错窗口的墓碑。
        """
        self._connecting.add(sid)
        try:
            await self._establish_connection(sid, environ, auth)
        finally:
            self._connecting.discard(sid)
            if sid in self._closed_sids:
                self._closed_sids.discard(sid)
                # 登记动作可能已经跑过（断连清理早于登记）：按断连路径再清一次。
                # _on_disconnect 是幂等的，正常情况这里是 no-op。
                await self._on_disconnect(sid)

    async def _establish_connection(self, sid: str, environ: dict[str, Any], auth: Any) -> None:
        from socketio.exceptions import ConnectionRefusedError as SocketConnectionRefusedError

        cookie_header = environ.get("HTTP_COOKIE")
        # DB 会话 Cookie（homeos-3d LoginSession）为唯一登录凭证。
        session_token = extract_auth_token_from_cookie(cookie_header, self.settings.cookie_name)
        token = session_token
        if not token:
            raise SocketConnectionRefusedError("auth required")

        database = self.app.state.database

        def _resolve_user() -> Any:
            # 同步 SQLite 会话在握手路径里会阻塞事件循环（connect 处理函数本身是协程），
            # 因此整个「开库 + 查会话 + 读用户」放进工作线程；返回值是纯 dict，不跨线程持有 ORM 对象。
            with database.session_factory() as session:
                return resolve_ws_user(token, session)

        try:
            user = await asyncio.to_thread(_resolve_user)
        except Exception:
            raise SocketConnectionRefusedError("unauthorized") from None

        # 授权门禁：HTTP 侧由 LicenseGuardMiddleware 拦，但 socket.io 的流量走
        # socketio.ASGIApp，根本不经过 FastAPI 中间件栈 —— 这里必须自己再判一次，
        # 否则授权失效后已登录账号仍能通过 WS 持续收到家中状态与站内通知。
        service = getattr(self.app.state, "license_service", None)
        self._watch_license(service)
        if service is not None and self.settings.license_required:
            try:
                allowed = await asyncio.to_thread(service.allows, feature_codes.FEATURE_API)
            except Exception:
                logger.warning("WebSocket 握手读取授权状态失败，按未授权拒绝。", exc_info=True)
                allowed = False
            if not allowed:
                raise SocketConnectionRefusedError("license inactive")

        auth_fields = auth if isinstance(auth, dict) else {}
        session_fields = {
            "user": user,
            "subscribedDomains": auth_fields.get("subscribeDomains"),
            "pinnedEntityIds": auth_fields.get("pinnedEntityIds"),
        }
        await self.sio.save_session(sid, session_fields)
        self._sessions[sid] = session_fields
        await self.sio.enter_room(sid, resolve_user_room_key(user, sid))
        self.connected.add(sid)
        self.app.state.socket_clients = len(self.connected)

        # 1) 尽早推送 HA 状态，避免前端在等全量时误判掉线
        early = self._ha_status_snapshot()
        await self.sio.emit(
            "ha_status",
            ha_status_payload("connected" if early["connected"] else "disconnected", early),
            to=sid,
        )

        ws_cfg = await self._ws_config_async()
        await self._apply_state_config_async()
        await self._wait_for_ha_entity_sync(ws_cfg.ha_sync_wait_ms)

        # 初态下发的是**全量**（仅按 ACL 过滤），增量则按「域订阅 + pinned +
        # coldEntityOnDemand」收窄。这是刻意的口径差异，不是遗漏：
        # - 全量是前端的实体表基线（列表 / 搜索 / 详情 / 设备页都要用），按订阅域裁剪会
        #   让未订阅域的实体彻底消失，连 REST 按需补全的机会都没有；
        # - 增量只推「关心的」实体是冷实体策略的本体，可见的冷实体由前端
        #   `useEnsureVisibleEntities` / cold-refresh 按需 REST 补全；
        # - `coldEntityOnDemand=false` 时增量侧不过滤（见 subscription.py），与全量对齐，
        #   因此不会出现「初态有、之后永不更新」的实体。
        entities = sort_entities_by_sync_priority(
            filter_entities_by_access(self.state_store.get_all(), user),
            list(ws_cfg.critical_domains),
        )
        # 等待期内客户端可能已经断开：connect / disconnect 处理函数各自跑在独立 task 里
        # （engineio 对每个消息都走 start_background_task），所以 _on_disconnect 完全可能
        # 已经跑完并清理过一遍；此刻若继续登记，sid 会被永久留在 _baseline_ready 与订阅
        # 索引里，而 _session_for 对缺失会话是 fail-open（视作无订阅限制），于是每个死 sid
        # 都会参与之后的每一次广播，候选集与内存只增不减。
        # 这里覆盖「等待期断开」；握手更早阶段（鉴权线程 / 授权查询等 await）的断开由
        # _on_connect 的 finally 通过 _closed_sids 墓碑兜底清理。
        if sid not in self.connected:
            return
        # 快照已生成：此刻起该 sid 才有「基线」。
        # 等待期（_wait_for_ha_entity_sync）内的增量不晚于本快照，已包含在 entities 中，
        # 无需再以 delta 下发，可避免前端「全量同步完成前丢弃 delta」的告警与无效带宽。
        self._baseline_ready.add(sid)
        self._index_subscription(
            sid,
            auth_fields.get("subscribeDomains"),
            auth_fields.get("pinnedEntityIds"),
        )

        await self._finish_connect_sync(
            sid,
            user,
            auth_fields,
            entities,
            ws_cfg.replay_chunk_size,
            list(ws_cfg.critical_domains),
        )

    # ------------------------------------------------------------------ 授权终态
    def _watch_license(self, service: Any) -> None:
        """惰性把授权终态监听器挂到授权服务上（只挂一次）。

        WS 连接在握手时一次性完成鉴权，之后不会再查库/查授权，所以授权被吊销后这些
        连接必须被主动踢掉；靠状态监听器而不是轮询，是为了让吊销在秒级生效。
        """
        if service is None or self._license_listener_registered:
            return
        try:
            self._loop = asyncio.get_running_loop()
            service.add_status_listener(self._on_license_status)
        except Exception:
            logger.warning("注册授权状态监听器失败，WS 连接不会主动断开。", exc_info=True)
            return
        self._license_listener_registered = True

    def _on_license_status(self, status: str) -> None:
        """授权进入终态（吊销/停用/实例冲突…）时断开通往客户端的全部 WS 连接。"""
        from ..domains.license.service import TERMINAL_STATES as LICENSE_TERMINAL_STATES

        if status not in LICENSE_TERMINAL_STATES:
            return
        loop = self._loop
        if loop is None or loop.is_closed():
            return
        try:
            future = asyncio.run_coroutine_threadsafe(self.disconnect_all(reason=f"license_{status.lower()}"), loop)
        except RuntimeError:
            # 事件循环已关闭（进程正在退出）：没有需要保护的连接了。
            logger.debug("授权终态断开连接时事件循环已关闭，跳过（进程退出中）", exc_info=True)
            return
        future.add_done_callback(self._log_disconnect_all_result)

    @staticmethod
    def _log_disconnect_all_result(future: Any) -> None:
        try:
            closed = future.result()
        except Exception:
            logger.warning("授权进入终态后断开 WS 连接失败。", exc_info=True)
            return
        if closed:
            logger.info("授权进入终态，已断开 %s 条 WS 连接。", closed)

    # ------------------------------------------------------------------ 断开
    async def _disconnect_sids(self, sids: list[str], *, reason: str) -> int:
        closed = 0
        for sid in sids:
            try:
                await self.sio.disconnect(sid)
                closed += 1
            except Exception:
                logger.warning("断开 WS 连接失败 sid=%s reason=%s", sid, reason)
        return closed

    async def _on_disconnect(self, sid: str, reason: Any = None) -> None:
        if sid in self._connecting:
            # 握手还没返回：登记动作可能尚未执行，这次清理会漏掉之后才写入的
            # connected / _baseline_ready / 订阅索引 / 会话镜像。留 tombstone 让
            # _on_connect 的 finally 在握手结束时再按断连路径清一次。
            self._closed_sids.add(sid)
        self.connected.discard(sid)
        self._baseline_ready.discard(sid)
        self._resync_pending.discard(sid)
        # 每连接背压计数只对活跃连接有意义，断连即释放，避免字典无限增长。
        self._backpressure_drops.pop(sid, None)
        self._unindex_subscription(sid)
        self._sessions.pop(sid, None)
        self.app.state.socket_clients = len(self.connected)

    async def disconnect_user(self, user_id: str, *, reason: str = "session_revoked") -> int:
        """断开某账号的全部在线连接，返回断开条数。

        只删 DB 会话是不够的：WS 连接在握手时一次性完成鉴权，之后不会再查库，因此用户
        登出（或会话被吊销、账号被停用）之后，那条连接仍会持续收到家中的状态变更与站内
        通知 —— 登出在服务端并不是一道真正的边界。调用 ``sio.disconnect`` 会触发
        ``_on_disconnect``，所以这里的清理与正常断线走同一条路径。
        """
        key = str(user_id or "")
        if not key:
            return 0
        targets = [
            sid
            for sid in list(self.connected)
            if str((self._session_for(sid).get("user") or {}).get("userId") or "") == key
        ]
        return await self._disconnect_sids(targets, reason=reason)

    async def disconnect_all(self, *, reason: str = "license_revoked") -> int:
        """断开全部在线连接，返回断开条数（授权进入终态时调用）。

        授权被吊销/停用后，已建立的 WS 连接仍会持续推送状态变更与通知；这里统一走
        _on_disconnect 的清理路径，与正常断线、会话吊销保持同一套收尾逻辑。
        """
        return await self._disconnect_sids(list(self.connected), reason=reason)


# ===== gateway_subscriptions.py =====
# 这些实例字段由组合方 ``RealtimeGateway.__init__`` 初始化；mixin 只提供方法，
# 不重复声明默认值（那会在类上留下共享可变对象）。
# pyright: reportUninitializedInstanceVariable=false


if TYPE_CHECKING:
    import socketio


class SubscriptionIndexMixin:
    """会话镜像 + 订阅倒排索引。由 ``RealtimeGateway`` 组合使用。"""

    sio: socketio.AsyncServer
    #: 已收到全量基线的 sid（未就绪前不参与增量广播）。
    _baseline_ready: set[str]
    #: 已完成订阅索引的 sid（用于区分「无订阅」与「索引尚未建立」）。
    _indexed_sids: set[str]
    #: 域 → sids（不含「不限域」的订阅者）。
    _sub_domain_sids: dict[str, set[str]]
    #: 订阅时不限域（收到全部实体变更）的 sids。
    _sub_wildcard_sids: set[str]
    #: 钉选实体 → sids。
    _sub_pinned_sids: dict[str, set[str]]
    #: sid → 订阅的域集合（``None`` = 不限域）。
    _sid_sub_domains: dict[str, set[str] | None]
    #: sid → 钉选实体集合。
    _sid_pinned: dict[str, set[str]]
    #: sid → 会话镜像（connect / update_subscription 写入，disconnect 清除）。
    _sessions: dict[str, dict[str, Any]]

    def _session_for(self, sid: str) -> dict[str, Any]:
        """取 sid 的会话（内存镜像优先）。镜像未命中时返回空 dict（fail-open：
        视为无订阅限制，与 ``get_session`` 返回 None 时的既有行为一致）。"""
        return self._sessions.get(sid) or {}

    async def _load_session(self, sid: str) -> dict[str, Any]:
        """会话读取（镜像未命中时回落到引擎存储，供连接恢复等边角场景）。"""
        cached = self._sessions.get(sid)
        if cached is not None:
            return cached
        session = dict(await self.sio.get_session(sid) or {})
        if session:
            self._sessions[sid] = session
        return session

    def _unindex_subscription(self, sid: str) -> None:
        self._indexed_sids.discard(sid)
        domains = self._sid_sub_domains.pop(sid, None)
        self._sub_wildcard_sids.discard(sid)
        if domains:
            for domain in domains:
                bucket = self._sub_domain_sids.get(domain)
                if not bucket:
                    continue
                bucket.discard(sid)
                if not bucket:
                    self._sub_domain_sids.pop(domain, None)
        for entity_id in self._sid_pinned.pop(sid, ()):
            bucket = self._sub_pinned_sids.get(entity_id)
            if not bucket:
                continue
            bucket.discard(sid)
            if not bucket:
                self._sub_pinned_sids.pop(entity_id, None)

    def _index_subscription(self, sid: str, domains_raw: Any, pinned_raw: Any) -> None:
        self._unindex_subscription(sid)
        domains = as_set(domains_raw)
        pinned = as_set(pinned_raw, require_dot=True) or set()
        self._sid_sub_domains[sid] = domains
        self._sid_pinned[sid] = pinned
        self._indexed_sids.add(sid)
        if domains is None:
            self._sub_wildcard_sids.add(sid)
        else:
            for domain in domains:
                self._sub_domain_sids.setdefault(domain, set()).add(sid)
        for entity_id in pinned:
            self._sub_pinned_sids.setdefault(entity_id, set()).add(sid)

    def _candidate_sids_for_changes(self, changes: list[dict[str, Any]], critical_domains: set[str]) -> set[str]:
        """按域/钉选收窄广播候选；含 critical 域时退回全量 baseline（语义不变）。"""
        from ..platform.core.entity.domain import get_entity_domain

        if not self._baseline_ready:
            return set()
        change_domains = {get_entity_domain(str(change.get("entity_id") or "")) for change in changes}
        change_domains.discard("")
        if change_domains & critical_domains:
            return set(self._baseline_ready)
        candidates = set(self._sub_wildcard_sids)
        for domain in change_domains:
            bucket = self._sub_domain_sids.get(domain)
            if bucket:
                candidates |= bucket
        for change in changes:
            entity_id = str(change.get("entity_id") or "")
            if not entity_id:
                continue
            bucket = self._sub_pinned_sids.get(entity_id)
            if bucket:
                candidates |= bucket
        if not candidates:
            # 只回退「基线就绪但还没建索引」的连接；已索引的连接确实没有匹配订阅，
            # 再全量广播只会放大每条变更的序列化与发送成本。
            return set(self._baseline_ready) - self._indexed_sids
        return candidates & self._baseline_ready

    async def _on_update_subscription(self, sid: str, message: Any = None) -> dict[str, Any]:
        message = message if isinstance(message, dict) else {}
        session = dict(await self._load_session(sid))
        session["subscribedDomains"] = message.get("subscribeDomains")
        session["pinnedEntityIds"] = message.get("pinnedEntityIds")
        await self.sio.save_session(sid, session)
        self._sessions[sid] = session
        self._index_subscription(sid, session.get("subscribedDomains"), session.get("pinnedEntityIds"))
        return {"ok": True}


# ===== msgpack_compat.py =====
def _ext_hook(code: int, data: bytes):
    if code == 0:
        return data
    return msgpack.ExtType(code, data)


_INSTALLED = False
_ENCODE_CACHE_PATCHED = False


def _install_engineio_b64_encode_cache_fix() -> None:
    """让 Packet.encode 的缓存按 b64 模式区分，避免 bytes/str 混入 Payload.encode。"""
    global _ENCODE_CACHE_PATCHED
    if _ENCODE_CACHE_PATCHED:
        return
    from engineio.packet import Packet

    original_encode = Packet.encode

    def encode(self, b64=False):
        cached = self.encode_cache
        if cached is not None:
            # polling（b64=True）需要 str；websocket 二进制（b64=False）需要 bytes。
            if (b64 and isinstance(cached, (bytes, bytearray))) or (
                (not b64) and getattr(self, "binary", False) and isinstance(cached, str)
            ):
                self.encode_cache = None
        return original_encode(self, b64=b64)

    Packet.encode = encode
    _ENCODE_CACHE_PATCHED = True


def install_msgpack_ext_hook() -> None:
    """幂等安装 ext_hook 与 engineio 编码缓存补丁（重复调用无副作用）。"""
    global _INSTALLED
    _install_engineio_b64_encode_cache_fix()
    if _INSTALLED:
        return
    # engineio 用类属性做扩展钩子；直接赋值会触发动态属性告警（见 B010 口径）。
    setattr(msgpack_packet.MsgPackPacket, "ext_hook", _ext_hook)  # noqa: B010
    _INSTALLED = True


# ===== ws_config.py =====
@dataclass(frozen=True)
class WsPushConfig:
    critical_domains: tuple[str, ...] = tuple(WS_PUSH_CRITICAL_DOMAINS)
    ha_sync_wait_ms: int = 90_000
    replay_chunk_size: int = 400
    cold_entity_on_demand: bool = True


@dataclass(frozen=True)
class StateStoreConfig:
    stale_threshold_ms: int = 12_000
    initial_states_priority_enabled: bool = True
    max_recent_changes: int = 3000


DEFAULT_WS_PUSH: dict[str, Any] = {
    "criticalDomains": list(WS_PUSH_CRITICAL_DOMAINS),
    "haSyncWaitMs": 90_000,
    "replayChunkSize": 400,
    "coldEntityOnDemand": True,
}
DEFAULT_STATE_STORE: dict[str, Any] = {
    "staleThresholdMs": 12_000,
    "initialStatesPriorityEnabled": True,
    "maxRecentChanges": 3000,
}


def _int_field(mapping: dict[str, Any], key: str, default: int) -> int:
    try:
        return int(mapping.get(key, default))
    except (TypeError, ValueError):  # fmt: skip
        logger.warning("ws 配置 %s 非法，回退默认值 %r", key, default)
        return default


def _bool_field(mapping: dict[str, Any], key: str, default: bool) -> bool:
    value = mapping.get(key, default)
    if isinstance(value, bool):
        return value
    if isinstance(value, str):
        return value.strip().lower() in {"1", "true", "yes", "on"}
    return default


def load_ws_push_config(session: Session) -> WsPushConfig:
    raw = load_raw_config(session)
    section = object_field(raw, "wsPush")
    merged = {**DEFAULT_WS_PUSH, **section}
    domains = merged.get("criticalDomains")
    return WsPushConfig(
        critical_domains=tuple(str(x) for x in domains)
        if isinstance(domains, list)
        else tuple(WS_PUSH_CRITICAL_DOMAINS),
        ha_sync_wait_ms=_int_field(merged, "haSyncWaitMs", DEFAULT_WS_PUSH["haSyncWaitMs"]),
        replay_chunk_size=_int_field(merged, "replayChunkSize", DEFAULT_WS_PUSH["replayChunkSize"]),
        cold_entity_on_demand=_bool_field(merged, "coldEntityOnDemand", DEFAULT_WS_PUSH["coldEntityOnDemand"]),
    )


def load_state_store_config(session: Session) -> StateStoreConfig:
    raw = load_raw_config(session)
    section = object_field(raw, "stateStore")
    merged = {**DEFAULT_STATE_STORE, **section}
    return StateStoreConfig(
        stale_threshold_ms=_int_field(merged, "staleThresholdMs", DEFAULT_STATE_STORE["staleThresholdMs"]),
        initial_states_priority_enabled=_bool_field(
            merged,
            "initialStatesPriorityEnabled",
            DEFAULT_STATE_STORE["initialStatesPriorityEnabled"],
        ),
        max_recent_changes=_int_field(merged, "maxRecentChanges", DEFAULT_STATE_STORE["maxRecentChanges"]),
    )


# ===== ws_manager.py =====
WS_MANAGER_MODE_ENV = "HOMEOS_WS_MANAGER"


def resolve_ws_manager_mode() -> str:
    """返回 ``custom``（默认）或 ``builtin``；``builtin`` 用于快速回滚。"""
    raw = os.getenv(WS_MANAGER_MODE_ENV, "").strip().lower()
    return "builtin" if raw in {"builtin", "default"} else "custom"


class HomeOSAsyncManager(AsyncManager):
    """单 task 顺序投递的 Socket.IO 管理器。"""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        #: 累计「单收件人发送失败」次数。
        #:
        #: 自定义投递会在这里吞掉每个收件人的异常（一条失败不该中断整轮广播），于是
        #: ``emit`` 永远不抛 —— 调用方看到的就是「全部成功」，即使一个字节都没送出去。
        #: 用它做前/后差值，才能判断这一轮到底有没有失败。
        self.failed_send_count = 0

    async def emit(
        self,
        event: str,
        data: Any = None,
        namespace: str | None = None,
        room: str | list[str] | None = None,
        skip_sid: str | list[str] | None = None,
        callback: Any = None,
        to: str | list[str] | None = None,
        **kwargs: Any,
    ) -> None:
        if callback:
            await self._emit_with_callback(event, data, namespace, room, skip_sid, callback, to, **kwargs)
            return

        room = to or room
        if namespace not in self.rooms:
            return
        eio_packets = self._encode_event(event, data, namespace)
        await self._send_to_participants(namespace, room, skip_sid, eio_packets)

    async def _emit_with_callback(
        self,
        event: str,
        data: Any,
        namespace: str | None,
        room: str | list[str] | None,
        skip_sid: str | list[str] | None,
        callback: Any,
        to: str | list[str] | None,
        **kwargs: Any,
    ) -> None:
        # callback 需要为每个收件人生成唯一 ack id，不能共享同一份编码载荷。
        await super().emit(
            event,
            data,
            namespace,
            room=room,
            skip_sid=skip_sid,
            callback=callback,
            to=to,
            **kwargs,
        )

    def _encode_event(self, event: str, data: Any, namespace: str | None) -> list[eio_packet.Packet]:
        """按 socket.io 语义把 data 归一化后只编码一次。"""
        server = self.server
        if server is None:  # AsyncManager.server 在未 bind 时为 None（类型上是 Optional）
            return []
        if isinstance(data, tuple):
            payloads = list(data)
        elif data is not None:
            payloads = [data]
        else:
            payloads = []
        encoded_packet = server.packet_class(packet.EVENT, namespace=namespace, data=[event, *payloads]).encode()
        if not isinstance(encoded_packet, list):
            encoded_packet = [encoded_packet]
        return [eio_packet.Packet(eio_packet.MESSAGE, payload) for payload in encoded_packet]

    async def _send_to_participants(
        self,
        namespace: str | None,
        room: str | list[str] | None,
        skip_sid: str | list[str] | None,
        eio_packets: list[eio_packet.Packet],
    ) -> None:
        skipped = skip_sid if isinstance(skip_sid, list) else [skip_sid]
        for sid, eio_sid in self.get_participants(namespace, room):
            if sid in skipped:
                continue
            for eio_pkt in eio_packets:
                await self._send_one(eio_sid, eio_pkt)

    async def _send_one(self, eio_sid: str, eio_pkt: eio_packet.Packet) -> None:
        server = self.server
        if server is None:  # 未 bind：没有可写的传输层，按「这一轮没有收件人」处理
            return
        try:
            await server._send_eio_packet(eio_sid, eio_pkt)
        except Exception as exc:  # 单个收件人失败不能中断整轮广播
            self.failed_send_count += 1
            logger = getattr(server, "logger", None)
            if logger is not None:
                logger.warning("Socket.IO 发送失败 eio_sid=%s: %s", eio_sid, exc)


_SERVER_TOKEN = "server"

logger = logging.getLogger("homeos.realtime.gateway")


def _restriction_key(user: dict[str, Any]) -> Any:
    """用户实体限制的不可变指纹（``None`` = 无限制）。

    与 ``visibility_cache_for`` 的分桶键同一口径：同一份限制列表只解析一次。
    """
    restrictions = resolve_entity_restrictions(user)
    if restrictions is None:
        return None
    return () if not restrictions else tuple(restrictions)


#: 单客户端 websocket 写缓冲背压阈值默认值（对齐 Nest ``WS_PUSH_BACKPRESSURE_WRITE_BUFFER``）。
#: 实际生效值在实例化时由 ``HOMEOS_WS_PUSH_BACKPRESSURE_FRAMES`` 覆盖（见 ws_buffer.py）。
WS_PUSH_BACKPRESSURE_WRITE_BUFFER = 512


class RealtimeGateway(BroadcastMixin, ConnectionLifecycleMixin, SubscriptionIndexMixin):
    def __init__(self, app: Any) -> None:
        self.app = app
        install_msgpack_ext_hook()
        manager_kwargs: dict[str, Any] = {}
        if resolve_ws_manager_mode() != "builtin":
            manager_kwargs["client_manager"] = HomeOSAsyncManager()
        self.sio = socketio.AsyncServer(
            **manager_kwargs,
            async_mode="asgi",
            serializer="msgpack",
            cors_allowed_origins=self._is_origin_allowed,
            cors_credentials=True,
            logger=False,
            engineio_logger=False,
            max_http_buffer_size=resolve_ws_max_buffer_bytes(),
            # 心跳必须显式给值：engineio 默认 25s/20s，一块断电/断网的墙屏会先「在线」
            # 最多约 45 秒，期间照收广播帧、照占一个订阅队列。20/10 把僵尸连接收敛到
            # ~30s，对正常网络抖动仍然宽松（一次丢包不会误判断线）。
            ping_interval=20,
            ping_timeout=10,
        )
        self.connected: set[str] = set()
        #: 已收到全量基线的 sid。未就绪前不参与 ``state_changed_batch`` 广播：
        # 全量快照生成前的增量已包含在快照里，再以 delta 下发只会被前端丢弃并告警。
        self._baseline_ready: set[str] = set()
        #: 已完成订阅索引的 sid：空候选只回退「未索引」的基线连接，不再无差别全量。
        self._indexed_sids: set[str] = set()
        #: 订阅索引：域 / 钉选 → sid，广播时先收窄候选再做精确过滤。
        self._sub_domain_sids: dict[str, set[str]] = {}
        self._sub_wildcard_sids: set[str] = set()
        self._sub_pinned_sids: dict[str, set[str]] = {}
        self._sid_sub_domains: dict[str, set[str] | None] = {}
        self._sid_pinned: dict[str, set[str]] = {}
        #: 订阅范围缓存：``(区域 ids, 设备 ids, 索引 generation) → 实体集合``。
        #: 只缓存**真实解析出的集合**：抓不到范围（索引未就绪 / 解析失败 / 返回形状不对）
        #: 一律不入缓存，下一轮广播重新尝试。把 ``None`` 缓进来会把这个「暂时收不到范围」
        #: 永久化，而且和「本来不需要收窄」在线路上没法区分。
        self._scope_cache: dict[tuple[tuple[str, ...], tuple[str, ...], int], set[str]] = {}
        #: 会话镜像（sid → session dict）。广播是热路径：每次都对每个候选 sid 走一次
        # ``sio.get_session``（引擎侧存储往返），
        # 客户端多、变更频繁时会成为 WS 推送的主成本。会话只在此处（connect）与
        # ``update_subscription`` 写入，disconnect 清除，镜像与引擎会话保持同步。
        self._sessions: dict[str, dict[str, Any]] = {}
        #: 已就背压发过 ``resync_suggested`` 的 sid。背压期间每个变更都发一条只会往
        #: engineio 的无界写队列里继续灌水，形成正反馈；同一轮背压内只提示一次，
        #: 待该连接恢复正常（不再背压）后清除，下次真正背压时再提示。
        self._resync_pending: set[str] = set()
        #: 单连接写队列背压帧上限（env 可调）。超过该值的连接不再收状态批量推送。
        self._backpressure_frames = resolve_ws_push_backpressure_frames()
        #: 每连接因背压被丢弃的批次计数（随断连清理，避免字典随历史 sid 无限增长）。
        self._backpressure_drops: dict[str, int] = {}
        #: 全局背压丢弃计数，供状态接口/日志快速观测。
        self._backpressure_drop_total = 0
        #: 正在握手（``_on_connect`` 尚未返回）的 sid。``connect``/``disconnect`` 各自跑在
        #: 独立 task 里，客户端「连上就断」时断连清理可能先于登记跑完；这些集合用来识别
        #: 这种交错，避免死 sid 被重新登记后永久参与广播。
        self._connecting: set[str] = set()
        #: 握手期间收到断连的 sid（tombstone，只存活到该次 ``_on_connect`` 收尾）。
        self._closed_sids: set[str] = set()
        #: 广播分桶的一次性房间序号（同可见集的连接共用一个临时房间，只序列化一次）。
        self._batch_room_seq = 0
        #: 授权终态监听器只注册一次。注册时机只能是首次 connect：__init__ 跑在 lifespan
        #: 之前，那时 app.state.license_service 还不存在。
        self._license_listener_registered = False
        #: 监听器可能在任意线程被调用，跨线程调度协程需要事件循环句柄。
        self._loop: asyncio.AbstractEventLoop | None = None
        self.state_store: StateStore = StateStore()
        self._state_cfg_at = 0.0
        self._ws_cfg_cache: Any | None = None
        self._ws_cfg_at = 0.0
        self._register_handlers()

    # CORS
    @staticmethod
    def _is_origin_allowed(origin: str | None, environ: dict | None = None) -> bool:
        if not origin:
            return True
        from ..platform.security.cookies import is_origin_allowed, resolve_allowed_origins

        try:
            if is_origin_allowed(origin, resolve_allowed_origins()):
                return True
        except Exception as error:
            # 这个 callable 由 engineio 在**每次响应**的 CORS 头阶段调用，且位于它的
            # try/except 之外（见 platform/core/http/socketio_transport.py 的同源说明）：
            # 这里抛任何异常都会把一次来源判定失败升级成整条 socket.io 通道的 500。
            # 判定不出来就按「不受理」，同源兜底在下面继续，权限面只收紧不放宽。
            logger.warning("Socket.IO 来源白名单判定失败，按未授权处理：%r", error)
        # 同源兜底：握手一定带 Origin，而请求的 Host 就是浏览器此刻真正在访问的地址。
        # 这条不能只靠白名单：`APP_BASE_URL` 在客户机那份 compose 里默认留空（客户用
        # 自己的域名 / 穿透域名访问时根本不知道该填什么），只认白名单会把公网域名的实时
        # 通道判成「Not an accepted origin」，表现为面板连上又掉、状态不刷新。
        # 只比 netloc（主机 + 端口）：scheme 在隧道 / 内置 HTTPS 两条链路上不可靠，
        # 跨站页面无法把自己的 Origin 写成目标主机，所以这不削弱 CSRF 面。
        host = str((environ or {}).get("HTTP_HOST") or "").strip()
        if not host:
            return False
        try:
            return (urlsplit(origin).netloc or "").casefold() == host.casefold()
        except ValueError:
            return False

    # 依赖读取（lifespan 之后才可用）
    @property
    def settings(self) -> Any:
        return self.app.state.settings

    def _ha_configured(self) -> bool:
        if getattr(self.app.state, "ha_configured", None) is not None:
            return bool(self.app.state.ha_configured)
        return bool(os.getenv("HA_URL", "").strip() or os.getenv("HA_BASE_URL", "").strip())

    def _ha_status_snapshot(self) -> HaStatusSnapshot:
        return {
            "connected": bool(getattr(self.app.state, "ha_connected", False)),
            "ha_version": getattr(self.app.state, "ha_version", None),
            "attempt": getattr(self.app.state, "ha_reconnect_attempt", None),
        }

    def _ws_config(self):
        """同步读 WS 推送配置（仅供非事件循环线程 / 测试）。热路径请用 ``_ws_config_async``。"""
        now = time.monotonic()
        cached = getattr(self, "_ws_cfg_cache", None)
        cached_at = getattr(self, "_ws_cfg_at", 0.0)
        if cached is not None and now - cached_at < 5.0:
            return cached
        database = self.app.state.database
        with database.session_factory() as session:
            cfg = load_ws_push_config(session)
        self._ws_cfg_cache = cfg
        self._ws_cfg_at = now
        return cfg

    async def _ws_config_async(self):
        now = time.monotonic()
        cached = getattr(self, "_ws_cfg_cache", None)
        cached_at = getattr(self, "_ws_cfg_at", 0.0)
        if cached is not None and now - cached_at < 5.0:
            return cached
        database = self.app.state.database

        def _load():
            with database.session_factory() as session:
                return load_ws_push_config(session)

        cfg = await asyncio.to_thread(_load)
        self._ws_cfg_cache = cfg
        self._ws_cfg_at = now
        return cfg

    def _state_config(self):
        database = self.app.state.database
        with database.session_factory() as session:
            return load_state_store_config(session)

    async def _state_config_async(self):
        database = self.app.state.database

        def _load():
            with database.session_factory() as session:
                return load_state_store_config(session)

        return await asyncio.to_thread(_load)

    def _apply_state_config(self) -> None:
        """同步热更新（仅非 async 热路径）。async 调用方请用 ``_apply_state_config_async``。"""
        now = time.monotonic()
        if now - self._state_cfg_at < 5.0:
            return
        self._state_cfg_at = now
        try:
            cfg = self._state_config()
        except Exception:
            logger.warning("读取 stateStore 配置失败，本次沿用上次配置", exc_info=True)
            return
        self.state_store.apply_config(
            max_recent_changes=cfg.max_recent_changes,
            stale_threshold_ms=cfg.stale_threshold_ms,
        )

    async def _apply_state_config_async(self) -> None:
        """把 ``stateStore`` 分区配置热更新到 L1 存储（5s TTL 缓存，避免每批都读库）。"""
        now = time.monotonic()
        if now - self._state_cfg_at < 5.0:
            return
        self._state_cfg_at = now
        try:
            cfg = await self._state_config_async()
        except Exception:
            logger.warning("读取 stateStore 配置失败，本次沿用上次配置", exc_info=True)
            return
        self.state_store.apply_config(
            max_recent_changes=cfg.max_recent_changes,
            stale_threshold_ms=cfg.stale_threshold_ms,
        )

    # 事件注册
    def _register_handlers(self) -> None:
        self.sio.on("connect", self._on_connect)
        self.sio.on("disconnect", self._on_disconnect)
        self.sio.on("update_subscription", self._on_update_subscription)
        self.sio.on("ha_sync_fe_latency", self._on_ha_sync_fe_latency)

    async def _on_ha_sync_fe_latency(self, sid: str, message: Any = None) -> dict[str, Any]:
        samples = message.get("samples") if isinstance(message, dict) else None
        accepted = record_ha_sync_fe_latency_samples(samples)
        return {"ok": True, "accepted": accepted}

    # 广播 API（供 HA connector / state pipeline / 领域事件调用）
    def client_count(self) -> int:
        """当前在线 Socket.IO 客户端数（对齐 Nest ``WsPushGateway.getClientCount``）。"""
        return len(self.connected)

    def _scope_entities_for(self, session: dict[str, Any]) -> set[str] | None:
        """解析该连接的「区域 / 设备」订阅范围（带缓存，按会话内容 + 索引版本失效）。

        缓存而不是每次广播重算：区域索引是注册表级别的大表，按实体逐个线性扫描会落在
        广播热路径上。缓存键用会话里声明的原值 + 索引 generation，客户端改变订阅或
        注册表重建时自然失效。
        """
        areas = session.get("areaIds")
        devices = session.get("deviceIds")
        if not areas and not devices:
            return None
        # ``entity_area`` 是启动期才挂到 ``app.state`` 的（lifespan 顺序 + 精简装配 / 测试
        # 替身都可能没有它），静态类型在这里拿不到真实类型，故按 ``Any`` 处理并**逐个校验
        # 实际用到的成员**：``callable`` 判方法、``isinstance`` 判返回集合。
        entity_area: Any = getattr(self.app.state, "entity_area", None)
        resolver = getattr(entity_area, "resolve_scope_entities", None)
        if not callable(resolver):
            # 注册表索引还没就绪：本轮不收窄（宁可多推，也不要漏推导致墙屏空白）。
            return None
        # 索引未加载时 resolver 会返回空集合 —— 但空集合的语义是「范围内确实没有实体」，
        # 与「索引还没建」必须区分。把前者缓存下来会让这个会话永久收不到任何推送，
        # 而且是按范围键共享的：一个早到连接会毒化所有同房间的客户端。
        readiness = getattr(entity_area, "is_ready", None)
        if readiness is not None and not bool(readiness):
            return None
        generation = getattr(entity_area, "generation", 0)
        cache_key = (tuple(areas or ()), tuple(devices or ()), int(generation or 0))
        if cache_key in self._scope_cache:
            return self._scope_cache[cache_key]
        try:
            raw_scope = resolver(areas, devices)
        except Exception:  # 解析失败按「不收窄」处理，但留痕
            logger.warning("解析区域/设备订阅范围失败，本轮按不收窄处理", exc_info=True)
            return None
        # 只接受集合（注册表索引的实现返回 ``set[str]``）。拿到别的形状就按「不收窄」
        # 处理：宁可不缓存，也不要把脏值写进共享缓存让后续连接跟着错。
        if not isinstance(raw_scope, (set, frozenset)):
            logger.warning(
                "区域/设备订阅范围返回了非集合值（%s），本轮按不收窄处理",
                type(raw_scope).__name__,
            )
            return None
        scope: set[str] = {str(item) for item in raw_scope}
        # 缓存上限：连接数 × 区域组合不会太多，但也不能无界。
        if len(self._scope_cache) >= 256:
            self._scope_cache.clear()
        self._scope_cache[cache_key] = scope
        return scope

    def _log_state_changes(self, event_log: Any, changes: list[dict[str, Any]]) -> None:
        """事件日志流水线：与 WS 广播共用同一批冷批变更（内存缓冲，不阻塞本协程）。

        删除事件不进事件日志：日志表按「状态样本」建模，``new_state=None`` 存不进也
        没有分析价值（实体没了，历史样本仍应留在日志里供回溯）。
        """
        loggable = [change for change in changes if not change.get("removed")]
        if not loggable:
            return
        try:
            event_log.handle_state_change_batch({"changes": loggable})
        except Exception:  # 事件日志批量落库失败不能带塌 WS 广播
            logger.warning(
                "事件日志批量落库失败（本批 %d 条状态变更未入事件日志，WS 广播继续）",
                len(loggable),
                exc_info=True,
            )

    async def broadcast_state_changed_batch(self, changes: list[dict[str, Any]]) -> None:
        if not changes:
            return
        event_log = getattr(self.app.state, "event_log", None)
        # 没有已完成基线的连接：一个帧都不会发，但历史照写（事件列表是产品功能，
        # 与「当前有没有人看」无关）。提前返回省掉整批 delta 计算与时间戳注入。
        if not self._baseline_ready:
            self._log_state_changes_if_present(event_log, changes)
            return
        started = time.monotonic()
        ws_cfg = await self._ws_config_async()
        await self._apply_state_config_async()
        critical = set(ws_cfg.critical_domains)
        # 先算候选再构 payload：没有任何连接关心这批变更时，delta 计算与 `_pipelineTs`
        # 注入都是白做。候选为空是常态（例如只订阅了别的域的墙板 + 没有钉选）。
        candidates = self._candidate_sids_for_changes(changes, critical)
        if not candidates:
            self._log_state_changes_if_present(event_log, changes)
            return
        payloads = [to_ws_state_change_payload(change) for change in changes]
        # 出站时刻（epoch ms）：前端据此对齐「后端广播 → UI apply」这一段。
        # 之前 payloads 只读 event.pipeline_ts，而没有任何地方写入它，于是前端
        # fe_e2e_apply 永远没有样本 —— 实时性无法回归，等于没有基线。
        emitted_at_ms = time.time() * 1000
        for payload in payloads:
            payload.setdefault("_pipelineTs", emitted_at_ms)
        timestamp = iso_now()
        # 可见性判定按用户缓存：同一账号可能有多个连接（多端/多标签），
        # `is_entity_allowed` 会对每个 (连接 × 变更) 重算一次限制列表；
        # 这里按「限制列表指纹」复用同一批次内的判定结果。
        visibility_cache: dict[Any, dict[str, bool]] = {}
        # 先按域/钉选收窄候选，再对候选做精确可见性过滤（见 _baseline_ready 说明）。
        # 记录「可见的 payload 下标」而不是 payload 本身：多客户端往往看到完全相同的
        # 集合，按集合下标分桶后可以共享同一份列表、只序列化一次。
        deliveries = self._collect_deliveries(candidates, changes, critical, ws_cfg, visibility_cache)
        if deliveries:
            buckets: dict[tuple[tuple[int, ...], bool], list[str]] = {}
            for sid, indices, has_pinned in deliveries:
                buckets.setdefault((indices, has_pinned), []).append(sid)
            # 逐连接串行 await 会让一轮广播的耗时 = Σ 每个连接的写队列/背压耗时，
            # 慢连接会拖住其后所有连接（队头阻塞）。这里并发投递：每个连接仍只收到
            # 一条本批消息、批内顺序不变；整个 gather 结束后才返回，故跨批次顺序不变。
            results = await asyncio.gather(
                *(
                    self._emit_state_changes(
                        bucket_sids,
                        [payloads[index] for index in indices],
                        timestamp,
                        has_pinned,
                    )
                    for (indices, has_pinned), bucket_sids in buckets.items()
                ),
                return_exceptions=True,
            )
            for ((_indices, _pinned), bucket_sids), result in zip(buckets.items(), results, strict=False):
                if isinstance(result, Exception):
                    # 单个连接发送失败（连接刚断、序列化异常等）不能让整轮广播中断，
                    # 否则后面所有订阅者都会漏掉这一批变更。
                    logger.warning("推送状态变更失败 sids=%s", bucket_sids, exc_info=result)
        record_ha_sync_latency("ws_emit", (time.monotonic() - started) * 1000)
        # 事件日志放在广播**之后**。
        #
        # 它是纯内存入队，但每行要做分级判定（`resolve_event_log_tier`）与两次属性
        # 序列化，CPU 成本随批大小线性增长 —— 排在「构 payload → 广播」前面时，用户按
        # 开关到墙屏亮起之间就白白多了这段。历史晚一个批窗写进去没有任何损失，顺序仍按
        # 批次（同一个单消费者队列）。
        self._log_state_changes_if_present(event_log, changes)

    def _log_state_changes_if_present(self, event_log: Any, changes: list[dict[str, Any]]) -> None:
        """事件日志是旁路：没装配（测试 / 精简部署）时什么都不做。"""
        if event_log is not None:
            self._log_state_changes(event_log, changes)

    def _collect_deliveries(
        self,
        candidates: set[str],
        changes: list[dict[str, Any]],
        critical: set[str],
        ws_cfg: Any,
        visibility_cache: dict[Any, dict[str, bool]],
    ) -> list[tuple[str, tuple[int, ...], bool]]:
        """逐连接算出「本批谁可见」，返回 ``(sid, 可见下标元组, 是否含钉选)``。

        下标而不是 payload：多客户端往往看到完全相同的集合，按集合分桶后可以共享
        同一份列表、只序列化一次。
        """
        deliveries: list[tuple[str, tuple[int, ...], bool]] = []
        for sid in candidates:
            visible_indices, has_pinned = self._visible_indices_for(sid, changes, critical, ws_cfg, visibility_cache)
            if visible_indices:
                deliveries.append((sid, tuple(visible_indices), has_pinned))
        return deliveries

    def _visible_indices_for(
        self,
        sid: str,
        changes: list[dict[str, Any]],
        critical: set[str],
        ws_cfg: Any,
        visibility_cache: dict[Any, dict[str, bool]],
    ) -> tuple[list[int], bool]:
        """某个连接在本批可见的 payload 下标，以及是否含钉选。"""
        session = self._session_for(sid)
        user = session.get("user") or {}
        subscribed = as_set(session.get("subscribedDomains"))
        pinned = as_set(session.get("pinnedEntityIds"), require_dot=True)
        scope_entities = self._scope_entities_for(session)
        # 快路径：无实体限制、无区域范围、不限域 —— 整批都可见。这是墙屏的默认形态
        # （`subscribeDomains` 为空即「全收」），占安装里的大多数；跳过逐条判定能把这
        # 类连接的扇出成本从「变更条数 × 3 次函数调用」压到一次列表构造。
        if scope_entities is None and subscribed is None and _restriction_key(user) is None:
            if not pinned:
                return list(range(len(changes))), False
            changed_ids = [str(change.get("entity_id") or "") for change in changes]
            has_pinned = any(entity_id in pinned for entity_id in changed_ids)
            return list(range(len(changes))), has_pinned
        visible_indices: list[int] = []
        has_pinned = False
        # 第二道快路径：订阅了具体域（仪表盘默认发 ~30 个域）但本批**全部落在**订阅集合
        # 或关键域里 —— 逐条判定只会重复同样的结论。用一次集合运算替代 E 次函数调用，
        # 这是墙屏最常见的形态，此前却因为 ``subscribed is not None`` 一直走慢路径。
        if scope_entities is None and _restriction_key(user) is None and pinned is None and subscribed:
            critical = set(critical) if not isinstance(critical, set) else critical
            covered = subscribed | critical
            batch_domains = {get_entity_domain(str(change.get("entity_id") or "")) for change in changes}
            if batch_domains <= covered:
                return list(range(len(changes))), False
        user_cache = visibility_cache_for(visibility_cache, user)
        for index, change in enumerate(changes):
            entity_id = change["entity_id"]
            allowed = user_cache.get(entity_id)
            if allowed is None:
                allowed = entity_visible(user, entity_id)
                user_cache[entity_id] = allowed
            if not allowed:
                continue
            if not is_entity_visible_to_client(
                entity_id,
                subscribed,
                pinned,
                critical,
                ws_cfg.cold_entity_on_demand,
                scope_entities,
            ):
                continue
            visible_indices.append(index)
            if pinned is not None and entity_id in pinned:
                has_pinned = True
        return visible_indices, has_pinned

    async def _emit_pinned_under_backpressure(
        self,
        sid: str,
        visible: list[dict[str, Any]],
        timestamp: str,
    ) -> None:
        """背压时只强制推送该连接的钉选子集，避免整批灌爆慢墙板写队列。"""
        session = self._session_for(sid)
        pinned = as_set(session.get("pinnedEntityIds"), require_dot=True) or set()
        pinned_changes = [change for change in visible if change.get("entity_id") in pinned]
        if not pinned_changes:
            return
        await self.sio.emit(
            "state_changed_batch",
            {
                "type": "state_changed_batch",
                "changes": pinned_changes,
                "count": len(pinned_changes),
                "timestamp": timestamp,
            },
            to=sid,
        )

    async def _suggest_resync_under_backpressure(self, sid: str, *, has_pinned: bool) -> None:
        dropped = self._note_backpressure_drop(sid)
        if sid in self._resync_pending:
            return
        self._resync_pending.add(sid)
        logger.debug(
            "WS 背压丢弃状态批次 sid=%s dropped=%s limit=%s pinned=%s",
            sid,
            dropped,
            self._backpressure_frames,
            has_pinned,
        )
        await self.sio.emit("resync_suggested", resync_suggested_payload(), to=sid)

    async def _emit_batch_to_ready(self, ready: list[str], batch: dict[str, Any]) -> None:
        if not ready:
            return
        if len(ready) == 1:
            await self.sio.emit("state_changed_batch", batch, to=ready[0])
            return
        room = self._next_batch_room()
        joined: list[str] = []
        # 直调 manager 的同步原语：`sio.enter_room/leave_room` 是协程，且内部每次都会
        # 走一遍 logger.info（server logger 关掉了，但调用开销仍在）。60 批/s × 10 客户端
        # × 2 ≈ 1200 次房间变更/s，纯记账就能吃掉几毫秒。这里只做房间集合的增删。
        manager = self.sio.manager
        try:
            for sid in ready:
                try:
                    manager.basic_enter_room(sid, "/", room)
                except (KeyError, ValueError):  # fmt: skip
                    # 期间断开的连接：跳过即可，不能让整桶推送失败。
                    continue
                joined.append(sid)
            if joined:
                await self.sio.emit("state_changed_batch", batch, to=room)
        finally:
            for sid in joined:
                try:
                    manager.basic_leave_room(sid, "/", room)
                except (KeyError, ValueError):  # fmt: skip
                    continue

    async def _emit_state_changes(
        self,
        sids: list[str],
        visible: list[dict[str, Any]],
        timestamp: str,
        has_pinned: bool,
    ) -> None:
        """向一批可见集相同的连接推送同一批变更；背压连接单独降级。

        同桶连接共享同一份 payload：通过临时房间 ``emit(to=room)`` 让 socket.io 只
        序列化一次（逐连接 emit 会重复 ``json.dumps`` 同一份大 batch）。
        """
        batch = {
            "type": "state_changed_batch",
            "changes": visible,
            "count": len(visible),
            "timestamp": timestamp,
        }
        ready: list[str] = []
        for sid in sids:
            if not self._is_socket_backpressured(sid):
                self._resync_pending.discard(sid)
                ready.append(sid)
                continue
            # 背压时即使有钉选，也不得整批（含非钉选）绕过：只强制推送该连接的钉选子集，
            # 其余走 resync_suggested，避免慢墙板写队列被传感器洪水灌爆。
            if has_pinned:
                await self._emit_pinned_under_backpressure(sid, visible, timestamp)
            await self._suggest_resync_under_backpressure(sid, has_pinned=has_pinned)
        await self._emit_batch_to_ready(ready, batch)

    def _note_backpressure_drop(self, sid: str) -> int:
        """记录某连接因背压被丢弃的一个状态批次，返回该连接累计丢弃数。"""
        dropped = self._backpressure_drops.get(sid, 0) + 1
        self._backpressure_drops[sid] = dropped
        self._backpressure_drop_total += 1
        return dropped

    def backpressure_stats(self) -> dict[str, Any]:
        """背压可观测快照：帧上限、累计丢弃、按连接丢弃数（只读）。"""
        return {
            "framesLimit": self._backpressure_frames,
            "droppedTotal": self._backpressure_drop_total,
            "connections": dict(self._backpressure_drops),
        }

    def _next_batch_room(self) -> str:
        """生成一次性的广播桶房间名（带自增序号，避免并发广播撞名）。"""
        self._batch_room_seq += 1
        return f"__state_batch:{self._batch_room_seq}"

    def _is_socket_backpressured(self, sid: str) -> bool:
        """客户端写缓冲背压检测（对齐 Nest ``isSocketBackpressured``，fail-open）。

        仅对已升级为 websocket 的传输生效；拿不到内部写缓冲返回 False（绝不误报）。

        ``sid`` 是 **socket.io** 的 sid，而 ``eio.sockets`` 以 **engine.io** 的 sid 为键
        （两者在连接时各自生成、互不相同）。直接 ``eio.sockets.get(sid)`` 永远返回
        ``None``，于是背压检测长期失效、慢客户端把无界写队列堆到 OOM —— 所以先做一次
        sid 映射，映射不到才放弃。
        """
        eio_socket = None
        try:
            eio = getattr(self.sio, "eio", None)
            sockets = getattr(eio, "sockets", None)
            if isinstance(sockets, dict):
                eio_sid = None
                manager = getattr(self.sio, "manager", None)
                resolver = getattr(manager, "eio_sid_from_sid", None)
                if callable(resolver):
                    try:
                        eio_sid = resolver(sid, "/")
                    except Exception:
                        logger.debug("engine.io sid 映射失败", exc_info=True)
                # 兜底：部分实现（或测试替身）直接用同一个 sid 建表。
                for candidate in (eio_sid, sid):
                    if candidate and candidate in sockets:
                        eio_socket = sockets[candidate]
                        break
        except Exception:
            logger.debug("_is_socket_backpressured 忽略异常", exc_info=True)
            return False
        if eio_socket is None:
            return False
        # 注意：**不能**在 ``upgraded`` 为假时直接放行。前端是 polling 优先
        # （弱网 / 移动端首连），那一阶段写队列同样会被撑大；此前这里 return False
        # 等于给「连接建立期」开了个无保护的窗口。
        queue = getattr(eio_socket, "queue", None)
        size = getattr(queue, "qsize", None)
        if callable(size):
            try:
                pending = size()
            except Exception:
                logger.debug("_is_socket_backpressured 忽略异常", exc_info=True)
                return False
            # ``getattr`` 拿到的是 ``object``，先收窄再与阈值比较，避免误把非数值当 0/大数。
            return isinstance(pending, int) and pending > self._backpressure_frames
        transport = getattr(eio_socket, "transport", None)
        buffer = getattr(transport, "write_buffer", None)
        if isinstance(buffer, list):
            return len(buffer) > self._backpressure_frames
        # polling 传输的 write_buffer 是 bytes：积压量按帧数算不出来，退化成按字节。
        if isinstance(buffer, (bytes, bytearray)):
            return len(buffer) > self._backpressure_frames * 1024
        return False


def create_realtime_gateway(app: Any) -> RealtimeGateway:
    return RealtimeGateway(app)


_ = _SERVER_TOKEN
