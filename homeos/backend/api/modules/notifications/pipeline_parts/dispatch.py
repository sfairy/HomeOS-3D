"""通知派发 helper（通道投递、批处理与状态通知）。"""
from __future__ import annotations

import asyncio
import inspect
import json
import logging
import time
from collections.abc import Callable
from typing import Any

from shared_py.runtime.clock import naive_utc_now

from .pipeline_format import (
    _CHANNEL_LABELS,
    _EXTERNAL_CHANNELS,
    _EXTERNAL_MAX_ATTEMPTS,
    MAX_PUSH_CHARS,
    MAX_TEXT_CHARS,
    MAX_TITLE_CHARS,
    NOTIFY_CFG_CACHE_TTL_S,
    _fallback_id,
    _fmt,
    _is_muted_source,
    _iso_now,
    _single_target_user,
    _truncate,
)
from ..config_loader import NotificationDeduplicator
from ..recipients import normalize_household_recipients
from ...security.alerts.channels import resolve_lan_channels
from ...security.alerts.dnd import is_dnd_active_now
from ...security.alerts.sources import is_life_safety_notification
from ...settings.app_config.defaults import DEFAULT_VOICE_ALERT_RULES
from ....platform.database.models import Notification
from ....platform.runtime.background import spawn_background
from ....platform.runtime.voice_alert_keys import voice_alert_key

__all__ = [
    "MAX_PUSH_CHARS",
    "MAX_TEXT_CHARS",
    "MAX_TITLE_CHARS",
    "NOTIFY_CFG_CACHE_TTL_S",
    "_CHANNEL_LABELS",
    "_EXTERNAL_CHANNELS",
    "_EXTERNAL_MAX_ATTEMPTS",
    "_fallback_id",
    "_fmt",
    "_is_muted_source",
    "_iso_now",
    "_single_target_user",
    "_truncate",
]

logger = logging.getLogger("homeos.notification.pipeline")

class NotificationDispatchHelper:
    def __init__(
        self,
        *,
        session_factory: Callable[[], Any],
        event_bus: Any,
        get_cfg: Callable[[], dict[str, Any]],
        schedule_prune: Callable[[], None],
        channels_service: Any = None,
        get_timezone: Callable[[], str | None] | None = None,
        dedupe: NotificationDeduplicator | None = None,
    ) -> None:
        self._session_factory = session_factory
        self._event_bus = event_bus
        self._get_cfg = get_cfg
        self._schedule_prune = schedule_prune
        self._channels_service = channels_service
        self._get_timezone = get_timezone or (lambda: None)
        # 未注入时退化为「仅进程内 10s 内容去重」：不落库，不影响功能。
        self._dedupe = dedupe if dedupe is not None else NotificationDeduplicator()
        # 配置与时区都以「整份 app_config」为代价读取（DB + 全量 json.loads）。这里加一个 2s 的短缓存：突发只读 1–2 次，用户改完通知设置最迟 2s 生效（原有的 DB 路径本身也不是即时的）。
        self._cfg_cache: tuple[float, dict[str, Any]] | None = None
        self._timezone_cache: tuple[float, str | None] | None = None
        self._dnd_deferred: list[dict[str, Any]] = []

    async def _cfg_snapshot(self) -> dict[str, Any]:
        now = time.monotonic()
        if self._cfg_cache is not None and now - self._cfg_cache[0] < NOTIFY_CFG_CACHE_TTL_S:
            return self._cfg_cache[1]
        cfg = await asyncio.to_thread(self._get_cfg)
        self._cfg_cache = (now, cfg)
        return cfg

    async def _timezone_snapshot(self) -> str | None:
        now = time.monotonic()
        if self._timezone_cache is not None and now - self._timezone_cache[0] < NOTIFY_CFG_CACHE_TTL_S:
            return self._timezone_cache[1]
        timezone_name = await asyncio.to_thread(self._get_timezone)
        self._timezone_cache = (now, timezone_name)
        return timezone_name

    async def notify(
        self,
        level: str,
        message: str,
        source: str = "system",
        entity_id: str | None = None,
        opts: dict[str, Any] | None = None,
    ) -> dict[str, Any] | None:
        opts = opts or {}
        if "targetUserIds" in opts:
            resolved_ids = await normalize_household_recipients(
                self._session_factory, opts.get("targetUserIds")
            )
            opts = {**opts, "targetUserIds": resolved_ids}
        cfg = await self._cfg_snapshot()
        if cfg.get("globalNotifyEnabled") is False:
            return None
        life_safety = is_life_safety_notification(level, source)
        if cfg.get("importantNotifyEnabled") is False and level != "info" and not life_safety:
            return None
        # 按来源静音：只能静音「非危险、非生命安全」的通知。
        if not life_safety and level != "danger" and _is_muted_source(cfg, source):
            logger.debug("通知来源已静音，丢弃: source=%s level=%s", source, level)
            return None

        # 第 2、3 层抑制：24h 幂等（显式键 / 主动外呼）+ 10s 内容去重。放在免打扰之前：同一事件在静音时段被重复投递同样没有意义。
        raw_prompt = opts.get("actionPrompt")
        if await self._is_duplicate(
            source=source,
            entity_id=entity_id,
            message=message,
            raw_prompt=raw_prompt,
            level=level,
            opts=opts,
            life_safety=life_safety,
        ):
            logger.debug("通知被去重抑制: source=%s entity=%s", source, entity_id)
            return None

        # 长度上限：标题 120、正文 1500（推送侧另有更紧的上限，由渠道实现自行裁剪）。
        message = _truncate(message, MAX_TEXT_CHARS)
        title = _truncate(opts.get("title"), MAX_TITLE_CHARS) or None
        opts = {**opts, "title": title}
        deferred = bool(
            level != "danger"
            and not opts.get("bypassDnd")
            and not life_safety
            and is_dnd_active_now(cfg, timezone_name=await self._timezone_snapshot())
        )

        channels = resolve_lan_channels(opts.get("channels"))
        persisted_channels = [channel for channel in channels if channel != "tts"]
        # 只接受系统提醒写入的短指令；截断到 120 字，避免通知条目变成一大段可执行文本
        action_prompt = str(raw_prompt).strip()[:120] if raw_prompt else None

        notification = await self._build_notification(
            {
                "level": level,
                "message": message,
                "entityId": entity_id,
                "source": source,
                "channels": channels,
                "persistedChannels": persisted_channels,
                "actionPrompt": action_prompt,
                # 收件人：``targetUserIds`` 只有一个时落在实体行上（站内列表按它过滤）；多个/缺失时为 NULL（全屋可见）。
                "targetUserId": _single_target_user(opts.get("targetUserIds")),
                "deferred": deferred,
                "opts": opts,
            }
        )
        if notification is None:
            return None

        await self._event_bus.emit("notification.created", notification)

        # 只有真正入库成功的通知才跑条数清理；无 id 的 ephemeral / 外部-only 跳过。
        if "in_app" in channels and notification.get("id") is not None:
            self._schedule_prune()

        if deferred:
            # 免打扰：站内已经入库，外部渠道与语音延后到窗口结束再补投。
            logger.debug("免打扰期间延后外部投递: source=%s level=%s", source, level)
            self._dnd_deferred.append(
                {
                    "channels": channels,
                    "message": message,
                    "title": opts.get("title"),
                    "notification_id": notification.get("id"),
                    "target_user_ids": opts.get("targetUserIds"),
                    "level": level,
                    "source": source,
                    "opts": opts,
                }
            )
            if len(self._dnd_deferred) > 200:
                self._dnd_deferred = self._dnd_deferred[-200:]
            return notification

        self._send_external_notifications(
            channels,
            message,
            opts.get("title"),
            notification.get("id"),
            opts.get("targetUserIds"),
        )
        await self._announce(cfg, level, message, source, opts)

        return notification

    async def flush_dnd_deferred(self) -> int:
        """免打扰结束后补投此前延后的外部通道与语音。"""
        if not self._dnd_deferred:
            return 0
        cfg = await self._cfg_snapshot()
        if is_dnd_active_now(cfg, timezone_name=await self._timezone_snapshot()):
            return 0
        pending = self._dnd_deferred
        self._dnd_deferred = []
        flushed = 0
        for item in pending:
            self._send_external_notifications(
                item.get("channels") or [],
                item.get("message") or "",
                item.get("title"),
                item.get("notification_id"),
                item.get("target_user_ids"),
            )
            raw_opts = item.get("opts")
            deferred_opts: dict[str, Any] = raw_opts if isinstance(raw_opts, dict) else {}
            await self._announce(
                cfg,
                str(item.get("level") or "info"),
                str(item.get("message") or ""),
                str(item.get("source") or "system"),
                deferred_opts,
            )
            flushed += 1
        return flushed

    async def _announce(
        self,
        cfg: dict[str, Any],
        level: str,
        message: str,
        source: str,
        opts: dict[str, Any],
    ) -> None:
        voice = cfg.get("voice") if isinstance(cfg.get("voice"), dict) else {}
        # 默认矩阵与「用户覆盖」的合并语义只有一份（在默认值表里定义），这里只取开关。
        rules = dict(DEFAULT_VOICE_ALERT_RULES)
        overrides = voice.get("ttsAlerts") if isinstance(voice, dict) else None
        if isinstance(overrides, dict):
            for key, value in overrides.items():
                if key in rules and isinstance(value, bool):
                    rules[key] = value
        if not rules.get("enabled", False):
            return
        # 调用方可显式指定语音键（安防告警的 source 恒为 ``security``，但语音矩阵把烟雾/燃气/漏水拆成了三个开关）。
        key = str(opts.get("voiceKey") or "") or voice_alert_key(source, level)
        if key is None or not rules.get(key, False):
            return
        templates = voice.get("ttsAlertTemplates") if isinstance(voice, dict) else None
        spoken = message
        if isinstance(templates, dict):
            template = templates.get(key)
            if isinstance(template, str) and template.strip():
                from ...voice.awareness.voice_alerts import apply_alert_template

                rendered = apply_alert_template(template, {"message": message, "source": source})
                if rendered:
                    spoken = rendered
        await self._event_bus.emit("tts.speak", {"message": spoken, "source": source})

    async def _build_notification(self, meta: dict[str, Any]) -> dict[str, Any] | None:
        """组装通知 payload（入库 / ephemeral / 门铃 / 提示音 / 免打扰标记）。"""
        channels = meta["channels"]
        if "in_app" not in channels:
            notification = {
                "id": _fallback_id(),
                "level": meta["level"],
                "message": meta["message"],
                "entityId": meta["entityId"],
                "source": meta["source"],
                "read": False,
                "createdAt": _iso_now(),
                "channels": channels,
            }
            return self._decorate_notification(notification, meta)
        try:
            notification = await asyncio.to_thread(
                self._insert_notification,
                meta["level"],
                meta["message"],
                meta["entityId"],
                meta["source"],
                meta["persistedChannels"],
                channels,
                meta["actionPrompt"],
                meta.get("targetUserId"),
            )
        except Exception as exc:
            # 入库失败不得伪造可已读 ID：假 ID 会让前端点「已读」却永远对不上库行。
            logger.error("通知入库失败: %s", exc)
            external_only = [channel for channel in channels if channel in _EXTERNAL_CHANNELS]
            if not external_only:
                return None
            notification = {
                "level": meta["level"],
                "message": meta["message"],
                "entityId": meta["entityId"],
                "source": meta["source"],
                "read": False,
                "createdAt": _iso_now(),
                "channels": external_only,
            }
        return self._decorate_notification(notification, meta)

    @staticmethod
    def _decorate_notification(notification: dict[str, Any], meta: dict[str, Any]) -> dict[str, Any]:
        """补 actionPrompt / 门铃类型 / 提示音 / 免打扰标记 / 设备监控类别。"""
        if meta["actionPrompt"]:
            notification["actionPrompt"] = meta["actionPrompt"]
        camera_entity_id = str(meta["opts"].get("cameraEntityId") or "").strip()
        if camera_entity_id:
            notification["type"] = "doorbell"
            notification["cameraEntityId"] = camera_entity_id
        sound = str(meta["opts"].get("sound") or "").strip()
        if sound:
            notification["sound"] = sound
        monitor_kind = str(meta["opts"].get("monitorKind") or "").strip()
        if monitor_kind:
            notification["monitorKind"] = monitor_kind
        if meta["deferred"]:
            notification["deferred"] = True
        return notification

    async def _is_duplicate(
        self,
        *,
        source: str,
        entity_id: str | None,
        message: str,
        raw_prompt: Any,
        level: str,
        opts: dict[str, Any],
        life_safety: bool,
    ) -> bool:
        """去重判定（独立成方法：``notify`` 的分支数已接近复杂度上限）。"""
        if opts.get("skipDedupe"):
            return False
        return await self._dedupe.should_suppress_async(
            source=source,
            entity_id=entity_id,
            message=message,
            action_prompt=str(raw_prompt).strip() if raw_prompt else None,
            idempotency_key=opts.get("idempotencyKey"),
            level=level,
            resolved=bool(opts.get("resolved")),
            life_safety=life_safety,
        )

    def _insert_notification(
        self,
        level: str,
        message: str,
        entity_id: str | None,
        source: str,
        persisted_channels: list[str],
        channels: list[str],
        action_prompt: str | None = None,
        target_user_id: str | None = None,
    ) -> dict[str, Any]:
        with self._session_factory() as session:
            record = Notification(
                level=level,
                message=message,
                entity_id=entity_id,
                source=source,
                read=False,
                action_prompt=action_prompt,
                target_user_id=target_user_id,
                delivery_channels=json.dumps(persisted_channels, ensure_ascii=False),
            )
            session.add(record)
            session.commit()
            session.refresh(record)
            payload: dict[str, Any] = {
                "id": record.id,
                "level": record.level,
                "message": record.message,
            }
            if record.entity_id:
                payload["entityId"] = record.entity_id
            payload["source"] = record.source
            payload["read"] = bool(record.read)
            if record.action_prompt:
                payload["actionPrompt"] = record.action_prompt
            payload["createdAt"] = _fmt(record.created_at)
            if record.delivered_at is not None:
                payload["deliveredAt"] = _fmt(record.delivered_at)
            payload["deliveryChannels"] = persisted_channels
            payload["channels"] = channels
            return payload

    def _mark_delivered(self, notification_id: str | None) -> None:
        """记录外部通道投递成功时间（``deliveredAt`` 为空即代表未投递成功）。"""
        if not notification_id:
            return
        try:
            with self._session_factory() as session:
                record = session.get(Notification, notification_id)
                if record is not None:
                    # 与 gateway_broadcasts._mark_notification_delivered 保持同一口径：naive UTC。
                    record.delivered_at = naive_utc_now()
                    session.commit()
        except Exception as exc:
            logger.debug("标记通知投递时间失败: %s", exc)

    def _send_external_notifications(
        self,
        channels: list[str],
        message: str,
        title: str | None,
        notification_id: str | None = None,
        user_ids: list[str] | None = None,
    ) -> None:
        if self._channels_service is None:
            return
        sender = getattr(self._channels_service, "send_external_alert", None)
        if sender is None:
            return

        async def _deliver_with_retry() -> None:
            # 只把**在通道列表里的外部通道**当作待投递目标：纯站内 / socket 通知没有任何外部通道可投，绝不能标记 delivered_at 或广播 delivered 事件。
            pending = [channel for channel in _EXTERNAL_CHANNELS if channel in channels]
            if not pending:
                return
            delivered: set[str] = set()
            failed: list[str] = []
            for attempt in range(1, _EXTERNAL_MAX_ATTEMPTS + 1):
                try:
                    # 只有 WebPush 认 ``user_ids``（设备归属）；邮件 / 企微按通道广播。
                    result = sender(pending, message, title, user_ids)
                    if inspect.isawaitable(result):
                        result = await result
                except Exception as exc:
                    logger.debug("外部通道投递异常: %s", exc)
                    result = None
                outcomes = result if isinstance(result, dict) else {}
                delivered |= {channel for channel in pending if outcomes.get(channel) == "ok"}
                # 结果里没出现的通道（发送器抛异常或无返回）按失败处理，避免「通道凭空消失」被当成成功。
                failed = [channel for channel in pending if outcomes.get(channel) not in {"ok", "skipped"}]
                if not failed:
                    break
                # 只重试失败的通道：成功的通道再投一次会造成重复邮件 / 重复企微消息。
                pending = list(failed)
                if attempt < _EXTERNAL_MAX_ATTEMPTS:
                    await asyncio.sleep(min(2 ** (attempt - 1), 8))

            if failed:
                try:
                    await self._event_bus.emit(
                        "notification.deliveryFailed",
                        {"id": notification_id, "channels": failed},
                    )
                except Exception as exc:
                    logger.debug("广播投递失败事件失败: %s", exc)
                logger.warning(
                    "外部通知发送失败（已重试 %s 次）：%s；站内通知不受影响",
                    _EXTERNAL_MAX_ATTEMPTS,
                    "、".join(_CHANNEL_LABELS.get(channel, channel) for channel in failed),
                )
                # 部分成功也要记 delivered_at：只要有一条外部通道真的送达，「未送达」徽标与 deliveryRate 就已经错了，而 pending 补偿也不会再跑。
                if not delivered:
                    return
            if not delivered:
                # 所有外部通道都未启用/未就绪：既没送达也不算失败。这是配置状态而非故障，每条通知都 WARN 会让人误以为系统坏了；站内通知本身已经送达。
                logger.info(
                    "通知已写入站内，但目标外部通道均未启用：%s",
                    "、".join(_CHANNEL_LABELS.get(channel, channel) for channel in pending),
                )
                return
            await asyncio.to_thread(self._mark_delivered, notification_id)
            try:
                await self._event_bus.emit(
                    "notification.delivered",
                    {"id": notification_id, "channels": sorted(delivered)},
                )
            except Exception as exc:
                logger.debug("广播投递成功事件失败: %s", exc)

        spawn_background(_deliver_with_retry())
