from __future__ import annotations

import asyncio
import contextlib
import inspect
import json
import logging
import math
import random
import time
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime
from typing import Any, ClassVar

from sqlalchemy import delete, func, select

from homeos_shared.clock import naive_utc_now

from .config_loader import NotificationDeduplicator, merge_notification_settings, parse_json_array
from ..alerts.channels import resolve_alert_rule_channels, resolve_lan_channels
from ..alerts.condition import evaluate_condition, normalize_operator
from ..alerts.dnd import DEFAULT_DND_END, DEFAULT_DND_START, current_hour_in, is_dnd_active, is_dnd_active_now
from ..alerts.lifecycle import AlertLifecycle
from ..alerts.messages import format_security_alarm_message
from ..alerts.sources import is_life_safety_notification
from ..alerts.templates import format_alert_rule_message
from ..app_config.defaults import DEFAULT_VOICE_ALERT_RULES
from ..earthquake.state import format_eew_notify_message
from ..earthquake.types import eew_catalog_cooldown_key
from ..ha.config.ha_filters import AlertRuleWatchIndex, HaStateChangeRouter
from ...platform.core.db.models import AlertRule, Notification, User
from ...platform.core.db.runtime_kv import load_runtime_kv, persist_runtime_kv
from ...platform.core.http.errors import api_error, bad_request
from ...platform.core.runtime.background import spawn_background
from ...platform.core.runtime.numbers import coalesce
from ...platform.core.runtime.params import non_negative_seconds
from ...platform.core.runtime.voice_alert_keys import voice_alert_key

logger = logging.getLogger("homeos.notification.pipeline")

#: 通知派发侧「整份 app_config」读取的短缓存时长（秒）。
#: 一次事件风暴会让每条通知读 2–5 次配置（DB + 全量 json.loads），2s 窗口足以
#: 把 100 条突发压到 1–2 次读取，而配置变更的最迟生效延迟仍可接受。
NOTIFY_CFG_CACHE_TTL_S = 2.0

#: 外部通道（邮件 / 企微 / webpush）最大投递尝试次数（含首次）
_EXTERNAL_MAX_ATTEMPTS = 3
#: 需要**外部投递**的通道（站内 / socket 不算）：只有它们才能决定 delivered_at。
_EXTERNAL_CHANNELS = ("email", "webpush", "wecom")

#: 长度上限（对齐参考实现）：标题 120、渠道正文 1500、推送正文 600。
MAX_TITLE_CHARS = 120
MAX_TEXT_CHARS = 1500
MAX_PUSH_CHARS = 600
_TRUNCATED_SUFFIX = "…(内容过长，已截断)"

#: 通道 id → 中文名（日志里给人看）
_CHANNEL_LABELS: dict[str, str] = {
    "email": "邮件",
    "webpush": "WebPush",
    "wecom": "企业微信",
}

_ID_ALPHABET = "0123456789abcdefghijklmnopqrstuvwxyz"


def _fmt(value: Any) -> str:
    return value.strftime("%Y-%m-%dT%H:%M:%S.") + f"{value.microsecond // 1000:03d}Z"


def _iso_now() -> str:
    return _fmt(datetime.now(UTC))


def _is_muted_source(cfg: dict[str, Any], source: str) -> bool:
    """``notification.mutedSources`` 是否覆盖该来源（支持前缀匹配，如 ``earthquake``）。"""
    raw = cfg.get("mutedSources")
    if not isinstance(raw, list):
        return False
    text = str(source or "").strip()
    if not text:
        return False
    for item in raw:
        value = str(item or "").strip()
        if not value:
            continue
        # 精确或「同族前缀」命中：``earthquake`` 会静音 ``earthquake-eew`` /
        # ``earthquake-catalog``；但不匹配 ``earthquakeX``（必须带分隔符），
        # 避免将来新增一个名字相近的无关来源被意外静音。
        if text == value or text.startswith(f"{value}-"):
            return True
    return False


def _truncate(text: Any, limit: int) -> str:
    """按字符数截断并追加统一后缀；``None`` → 空串。"""
    value = "" if text is None else str(text)
    if len(value) <= limit:
        return value
    keep = max(0, limit - len(_TRUNCATED_SUFFIX))
    return value[:keep] + _TRUNCATED_SUFFIX


def _fallback_id() -> str:
    suffix = "".join(random.choice(_ID_ALPHABET) for _ in range(6))
    return f"{int(time.time() * 1000)}_{suffix}"


def _single_target_user(value: Any) -> str | None:
    """``targetUserIds`` 只有一个用户时返回它；多用户/空值时返回 ``None``（全屋可见）。

    多用户通知没有「一个人一条」的语义 —— 站内条目是共享的，落单用户会让另一个收件人
    看不到这条提醒。多用户仍按 WebPush 各自推送。
    """
    if isinstance(value, str):
        text = value.strip()
        return text or None
    if isinstance(value, (list, tuple)):
        items = [str(item).strip() for item in value if str(item or "").strip()]
        return items[0] if len(items) == 1 else None
    return None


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
        # 配置与时区都以「整份 app_config」为代价读取（DB + 全量 json.loads）。
        # 一次事件风暴（HA 重连 / 多个 PIR 同时触发）会让每条通知各读 2–5 次，
        # 100 条突发就是 500+ 次读取 + 同量级的线程切换。这里加一个 2s 的短缓存：
        # 突发只读 1–2 次，用户改完通知设置最迟 2s 生效（原有的 DB 路径本身也不是即时的）。
        self._cfg_cache: tuple[float, dict[str, Any]] | None = None
        self._timezone_cache: tuple[float, str | None] | None = None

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

        # 第 2、3 层抑制：24h 幂等（显式键 / 主动外呼）+ 10s 内容去重。
        # 放在免打扰之前：同一事件在静音时段被重复投递同样没有意义。
        raw_prompt = opts.get("actionPrompt")
        if self._is_duplicate(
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
                # 收件人：``targetUserIds`` 只有一个时落在实体行上（站内列表按它过滤）；
                # 多个/缺失时为 NULL（全屋可见）。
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
            # 免打扰：站内已经入库（用户打开通知中心能看到），但外部渠道（WebPush / 邮件 /
            # 企微）不在静音时段打扰。恢复后无需补发 —— 站内条目就是「没丢」的证据。
            #
            # **语音也属于「打扰」**：这里必须在 ``_announce`` 之前返回。旧顺序让静音时段
            # 的通知照样被念出来，正好与用户按下「免打扰」的意图相反。
            logger.debug("免打扰期间延后外部投递: source=%s level=%s", source, level)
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
        # 调用方可显式指定语音键（安防告警的 source 恒为 ``security``，
        # 但语音矩阵把烟雾/燃气/漏水拆成了三个开关）。
        key = str(opts.get("voiceKey") or "") or voice_alert_key(source, level)
        if key is None or not rules.get(key, False):
            return
        templates = voice.get("ttsAlertTemplates") if isinstance(voice, dict) else None
        spoken = message
        if isinstance(templates, dict):
            template = templates.get(key)
            if isinstance(template, str) and template.strip():
                from ..awareness.voice_alerts import apply_alert_template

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

    def _is_duplicate(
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
        return self._dedupe.should_suppress(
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
            # 只把**在通道列表里的外部通道**当作待投递目标：纯站内 / socket 通知没有任何
            # 外部通道可投，绝不能标记 delivered_at 或广播 delivered 事件。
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
                # 结果里没出现的通道（发送器抛异常或无返回）按失败处理，
                # 避免「通道凭空消失」被当成成功。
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
                # 部分成功也要记 delivered_at：只要有一条外部通道真的送达，
                # 「未送达」徽标与 deliveryRate 就已经错了，而 pending 补偿也不会再跑。
                if not delivered:
                    return
            if not delivered:
                # 所有外部通道都未启用/未就绪：既没送达也不算失败。这是配置状态而非故障，
                # 每条通知都 WARN 会让人误以为系统坏了；站内通知本身已经送达。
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


def _numeric_attribute(raw: Any) -> float | None:
    """把实体属性里的数值归一成 ``float``；非数值返回 ``None``。

    部分集成（模板传感器、第三方设备）把 ``battery_level`` 报成字符串 ``"15"``。
    直接在字符串上比 ``< 20`` 会抛 ``TypeError``，整条通知处理链被跳过 ——
    低电量告警永远不触发，而且每次状态变化都要再抛一次。
    """
    if isinstance(raw, bool) or raw is None:
        return None
    if isinstance(raw, (int, float)):
        return float(raw)
    if isinstance(raw, str):
        try:
            return float(raw.strip())
        except ValueError:
            logger.debug("属性值不是数值，按非数值处理: %r", raw)
            return None
    return None


#: ``unknown`` 是这些域的正常态（没有动作可执行 / 尚未触发过），
#: 把它们当「离线」会产生永久性误报。
_UNKNOWN_IS_NORMAL_DOMAINS = frozenset(
    {
        "button",
        "input_button",
        "script",
        "scene",
        "automation",
        "event",
        "todo",
        "counter",
        "select",
        "input_select",
        "tts",
        "stt",
    }
)


def _unknown_reports_offline(entity_id: str) -> bool:
    """``state → unknown`` 是否应当按「设备已离线」处理。"""
    domain = entity_id.partition(".")[0]
    return domain not in _UNKNOWN_IS_NORMAL_DOMAINS


class NotificationEventHandlersHelper:
    def __init__(
        self,
        *,
        state_router: HaStateChangeRouter,
        notify: Callable[..., Awaitable[Any]],
        is_in_cooldown: Callable[[str], bool],
        set_cooldown: Callable[[str, float], None],
        check_device_offline: Callable[[str, str], Awaitable[Any]],
        check_low_battery: Callable[[str, str, float], Awaitable[Any]],
        evaluate_rules: Callable[..., Awaitable[Any]],
        resolve_room_label: Callable[[str | None], str],
        get_security_cfg: Callable[[], dict[str, Any]],
        get_energy_cfg: Callable[[], dict[str, Any]],
        get_water_cfg: Callable[[], dict[str, Any]],
        get_iaq_cfg: Callable[[], dict[str, Any]],
        get_other_cfg: Callable[[], dict[str, Any]],
        ha_states_trustworthy: Callable[[], bool] | None = None,
    ) -> None:
        self._state_router = state_router
        self._notify = notify
        self._is_in_cooldown = is_in_cooldown
        self._set_cooldown = set_cooldown
        self._check_device_offline = check_device_offline
        self._check_low_battery = check_low_battery
        self._evaluate_rules = evaluate_rules
        self._resolve_room_label = resolve_room_label
        self._get_security_cfg = get_security_cfg
        self._get_energy_cfg = get_energy_cfg
        self._get_water_cfg = get_water_cfg
        self._get_iaq_cfg = get_iaq_cfg
        self._get_other_cfg = get_other_cfg
        #: HA 连接状态是否可信。未注入时按旧行为（始终可信）。
        self._ha_states_trustworthy = ha_states_trustworthy or (lambda: True)

    # 安防
    #: 安防告警可强制指定的渠道：与 ``alerts.channels.LAN_NOTIFICATION_CHANNELS`` 的
    #: 外部投递子集一致（``socket`` 由 ``in_app`` 派生，``tts`` 是本地播报不在此列）。
    #: 曾漏掉 ``wecom``：通知投递层与告警规则都支持企业微信，安防告警却永远走不到它，
    #: 只能站内 + 邮件 / WebPush —— 用户配了企微也收不到入侵与烟感告警。
    SECURITY_ALERT_CHANNELS = ("in_app", "email", "webpush", "wecom")

    def _resolve_security_alert_channels(self) -> list[str] | None:
        raw = self._get_security_cfg().get("alertChannels")
        if not isinstance(raw, list) or not raw:
            return None
        forced: list[str] = []
        for channel in raw:
            if channel in self.SECURITY_ALERT_CHANNELS and channel not in forced:
                forced.append(channel)
        if not forced:
            return None
        if "in_app" in forced:
            forced.append("socket")
        return forced

    #: 危险事件类型 → 语音播报开关的键。
    #:
    #: 这条映射不能省：安防告警的 ``source`` 恒为 ``security``（前端筛选/统计按它聚合），
    #: 而语音矩阵把「烟雾 / 燃气 / 漏水」拆成三个独立开关。不显式带 ``voiceKey``，
    #: 那三个开关永远命不中 —— 又回到「设置页有开关、运行时无效」的老问题。
    _HAZARD_VOICE_KEYS: ClassVar[dict[str, str]] = {
        "smoke": "safetySmoke",
        "gas_leak": "safetyGas",
        "water_leak": "safetyWater",
    }

    async def handle_security_alarm(self, event: dict[str, Any] | None) -> None:
        event = event or {}
        drill = bool(event.get("drillMode"))
        desc = format_security_alarm_message(event)
        cooldown_key = f"security_alarm:{event.get('entityId') or event.get('type') or 'global'}"
        if self._is_in_cooldown(cooldown_key):
            return
        forced = None if drill else self._resolve_security_alert_channels()
        if drill:
            # 演习只在应用内留一条可见记录：绝不能按真实火警外呼、也不绕过免打扰。
            channels = ["in_app", "socket"]
        elif forced is not None:
            channels = forced
        elif event.get("type") in ("smoke", "gas_leak", "water_leak"):
            channels = ["in_app", "socket"]
        else:
            channels = None
        level_raw = str(event.get("level") or "").lower()
        if level_raw in ("high", "danger"):
            alert_level = "danger"
        elif level_raw in ("medium", "warn", "warning"):
            alert_level = "warn"
        elif level_raw in ("low", "info"):
            alert_level = "info"
        else:
            alert_level = "danger"
        opts = self._alarm_notify_opts(event, channels, drill)
        sent = await self._notify(alert_level, desc, "security", event.get("entityId"), opts)
        if not sent:
            return
        self._set_cooldown(cooldown_key, 1 if alert_level == "danger" else 2)

    def _alarm_notify_opts(self, event: dict[str, Any], channels: list[str] | None, drill: bool) -> dict[str, Any]:
        """安防告警的投递选项（渠道 + 语音播报键）。

        抽出来只为不让 ``handle_security_alarm`` 的分支继续增长：这里每加一类危险
        就要多一层 if，而那段代码本来已经同时处理等级映射、渠道与冷却。
        """
        opts: dict[str, Any] = {"bypassDnd": not drill}
        if channels is not None:
            opts["channels"] = channels
        voice_key = self._HAZARD_VOICE_KEYS.get(str(event.get("type") or ""))
        if voice_key and not drill:
            # 演习不播报：与「不按真实火警外呼」同一条原则。
            opts["voiceKey"] = voice_key
        return opts

    async def handle_emergency(self, event: dict[str, Any] | None) -> None:
        event = event or {}
        cooldown_key = "security_emergency_notify"
        if self._is_in_cooldown(cooldown_key):
            return
        forced = self._resolve_security_alert_channels()
        opts: dict[str, Any] = {"bypassDnd": True}
        if forced is not None:
            opts["channels"] = forced
        sent = await self._notify(
            "danger",
            f"🆘 紧急求助已触发：{event.get('action') or 'SOS'}",
            "emergency",
            None,
            opts,
        )
        if not sent:
            return
        self._set_cooldown(cooldown_key, 1)

    # 能耗 / 用水
    async def handle_energy_anomaly(self, event: dict[str, Any] | None) -> None:
        event = event or {}
        cooldown_key = f"energy_anomaly:{event.get('entityId') or event.get('type') or 'global'}"
        if self._is_in_cooldown(cooldown_key):
            return
        name = event.get("friendlyName") or event.get("entityId") or "设备"
        detail = f"{name} 功耗异常"
        kind = event.get("type")
        if kind == "daily_high":
            # 后台监测器算出来的就是这几个数（today / average / ratio），不展示等于白算。
            detail = (
                f"今日用电 {_format_number(event.get('current'), 1)} kWh，"
                f"约为近期日均 {_format_number(event.get('average'), 1)} kWh 的 {event.get('ratio', '?')} 倍"
            )
        elif kind == "high_standby":
            average = _format_number(event.get("average"), 0)
            detail = f"{name} 待机功耗 {event.get('current', '?')}W 持续偏高（均值 {average}W）"
        elif kind == "spike":
            detail = f"{name} 功率突增至 {event.get('current', '?')}W（约为均值 {event.get('ratio', '?')} 倍）"
        elif kind == "sustained_high":
            detail = f"{name} 持续高负荷 {event.get('current', '?')}W 超过 2 小时"
        level = "danger" if kind == "sustained_high" else "warn"
        sent = await self._notify(level, f"⚡ {detail}", "energy-anomaly", event.get("entityId"))
        if not sent:
            return
        self._set_cooldown(cooldown_key, float(self._get_energy_cfg().get("anomalyCooldownMin") or 60))

    async def handle_balance_low(self, event: dict[str, Any] | None) -> None:
        """预付费余额不足：欠费会直接断电，属于「断供级」风险，按 danger 处理。"""
        event = event or {}
        cooldown_key = f"energy_balance:{event.get('entityId') or 'global'}"
        if self._is_in_cooldown(cooldown_key):
            return
        detail = event.get("detail") or "预付费余额不足，请及时充值"
        sent = await self._notify("danger", f"💳 {detail}", "energy-balance", event.get("entityId"))
        if not sent:
            return
        self._set_cooldown(cooldown_key, float(self._get_energy_cfg().get("budgetAlertCooldownMin") or 720))

    async def handle_budget_exceeded(self, event: dict[str, Any] | None) -> None:
        event = event or {}
        cooldown_key = "energy_budget"
        if self._is_in_cooldown(cooldown_key):
            return
        sent = await self._notify(
            "warn",
            f"能源预算告警：{event.get('message') or '本月用能预计超支'}",
            "energy-budget",
        )
        if not sent:
            return
        self._set_cooldown(cooldown_key, float(self._get_energy_cfg().get("budgetAlertCooldownMin") or 720))

    async def handle_water_anomaly(self, event: dict[str, Any] | None) -> None:
        event = event or {}
        cooldown_key = f"water:{event.get('entityId') or event.get('type') or 'global'}"
        if self._is_in_cooldown(cooldown_key):
            return
        name = event.get("friendlyName") or event.get("entityId") or "水表"
        if event.get("type") == "continuous_flow":
            detail = f"{name} 持续水流 {event.get('flowRate', '?')} L/min，疑似漏水"
        else:
            detail = f"{name} 今日用水 {_format_number(event.get('totalUsage'), 2)} m³，超出阈值"
        sent = await self._notify("danger", detail, "water-monitor", event.get("entityId"))
        if not sent:
            return
        self._set_cooldown(cooldown_key, float(self._get_water_cfg().get("anomalyCooldownMin") or 30))

    # 环境
    async def handle_mold_risk(self, event: dict[str, Any] | None) -> None:
        event = event or {}
        cooldown_key = f"mold:{event.get('roomId') or 'global'}"
        if self._is_in_cooldown(cooldown_key):
            return
        level = event.get("level")
        level = level if level is not None else 2
        alert_level = "danger" if level >= 3 else "warn"
        room_label = self._resolve_room_label(event.get("roomId"))
        sent = await self._notify(
            alert_level,
            f"🦠 [{room_label}] {event.get('message') or '霉菌风险偏高'}",
            "environment-health",
            event.get("roomId"),
        )
        if not sent:
            return
        self._set_cooldown(cooldown_key, float(self._get_iaq_cfg().get("moldAlertCooldownMin") or 10))

    async def handle_iaq_threshold(self, event: dict[str, Any] | None) -> None:
        event = event or {}
        cooldown_key = f"iaq:{event.get('roomId') or 'global'}"
        if self._is_in_cooldown(cooldown_key):
            return
        room_label = self._resolve_room_label(event.get("roomId"))
        score = f" IAQ {event.get('iaq')}" if event.get("iaq") is not None else ""
        sent = await self._notify(
            "warn",
            f"🌬️ [{room_label}]{score} {event.get('message') or '空气质量指数超阈值，建议通风或开启净化设备'}",
            "environment-health",
            event.get("roomId"),
        )
        if not sent:
            return
        self._set_cooldown(cooldown_key, float(self._get_iaq_cfg().get("moldAlertCooldownMin") or 10))

    # 自动化
    async def handle_homeos_automation_notify(self, event: dict[str, Any] | None) -> None:
        event = event or {}
        text = event.get("message") or event.get("title") or "自动化通知"
        await self._notify("info", text, "automation")

    async def handle_automation_dropped(self, event: dict[str, Any] | None) -> None:
        event = event or {}
        entity_id = event.get("entityId")
        rule_id = event.get("ruleId") or entity_id or "unknown"
        cooldown_key = f"automation-dropped:{rule_id}"
        if self._is_in_cooldown(cooldown_key):
            return
        name = event.get("name") or event.get("friendlyName") or entity_id or rule_id
        reason = event.get("reason")
        if reason == "concurrency-limit":
            detail = f"并发执行数已达上限({event.get('limit') or '未知'})，本次触发被丢弃"
        elif reason == "mutex-busy":
            detail = f"互斥组 [{event.get('group') or '未知'}] 正被其他自动化占用，本次触发被丢弃"
        elif reason == "expired":
            service = event.get("service") or "命令"
            detail = f"{name} 的离线命令（{service}）等待超时，已丢弃 —— 设备上没有执行"
        elif reason == "overflow":
            service = event.get("service") or "命令"
            detail = f"{name} 的离线命令（{service}）因队列已满被丢弃 —— 设备上没有执行"
        elif reason == "rejected":
            service = event.get("service") or "命令"
            detail = f"{name} 的离线命令（{service}）被中枢拒绝，已丢弃"
        else:
            detail = "本次触发被丢弃"
        sent = await self._notify("warn", f"⚠️ 命令未执行：[{name}] {detail}", "automation")
        if not sent:
            return
        self._set_cooldown(cooldown_key, 30)

    # 地震
    async def handle_earthquake_eew_alert(self, event: dict[str, Any] | None) -> None:
        event = event or {}
        cooldown_key = f"earthquake_eew:{event.get('eventId')}"
        if self._is_in_cooldown(cooldown_key):
            return
        sent = await self._notify(
            "danger",
            format_eew_notify_message(event),
            "earthquake-eew",
            event.get("eventId"),
            {"channels": ["in_app", "socket", "webpush"], "title": "地震预警"},
        )
        if not sent:
            return
        self._set_cooldown(cooldown_key, 10)

    async def handle_earthquake_eew_confirmation(self, event: dict[str, Any] | None) -> None:
        event = event or {}
        cooldown_key = eew_catalog_cooldown_key(str(event.get("eventId") or ""))
        if self._is_in_cooldown(cooldown_key):
            return
        sent = await self._notify(
            "warn",
            format_eew_notify_message(event),
            "earthquake-catalog",
            event.get("eventId"),
            {"channels": ["in_app", "socket", "webpush"], "title": "地震速报(官方已确认)"},
        )
        if not sent:
            return
        self._set_cooldown(cooldown_key, 10)

    # 顾问 / 墙面板
    async def handle_advisor_tip(self, event: dict[str, Any] | None) -> None:
        event = event or {}
        cooldown_key = f"tip:{event.get('title')}:{event.get('category') or ''}"
        if self._is_in_cooldown(cooldown_key):
            return
        sent = await self._notify(
            "info",
            f"{event.get('title')}: {event.get('message')}",
            f"advisor-{event.get('category') or 'tip'}",
        )
        if not sent:
            return
        # 0 = 不限制（配置校验允许 0–72）。旧写法 `float(... or 2)` 把 0 当成「未配置」
        # 又改回 2 小时，等于「关掉冷却」这个选项在界面上存在、实际不生效。
        raw_hours = self._get_other_cfg().get("tipCooldownHours")
        try:
            tip_hours = 2.0 if raw_hours is None else float(raw_hours)
        except (TypeError, ValueError):  # fmt: skip
            tip_hours = 2.0
        if tip_hours > 0:
            self._set_cooldown(cooldown_key, max(1, _js_round(tip_hours * 60)))

    async def handle_client_power_low(self, event: dict[str, Any] | None) -> None:
        event = event or {}
        client_id = str(event.get("clientId") or "unknown")
        cooldown_key = f"client_power_low:{client_id}"
        if self._is_in_cooldown(cooldown_key):
            return
        level = f"{_js_round(event['level'])}%" if event.get("level") is not None else "未知"
        sent = await self._notify(
            "warn",
            f"墙面板 {client_id} 电量低（{level}）",
            "client-power",
            client_id,
            {"channels": ["in_app", "socket"]},
        )
        if not sent:
            return
        self._set_cooldown(cooldown_key, 30)

    async def handle_client_power_charged(self, event: dict[str, Any] | None) -> None:
        event = event or {}
        client_id = str(event.get("clientId") or "unknown")
        cooldown_key = f"client_power_charged:{client_id}"
        if self._is_in_cooldown(cooldown_key):
            return
        level = f"{_js_round(event['level'])}%" if event.get("level") is not None else "未知"
        sent = await self._notify(
            "info",
            f"墙面板 {client_id} 电量已充满（{level}）",
            "client-power",
            client_id,
            {"channels": ["in_app", "socket"]},
        )
        if not sent:
            return
        self._set_cooldown(cooldown_key, 30)

    # HA 状态变更（冷路径）
    def handle_state_changed(self, event: dict[str, Any] | None) -> None:
        if not self._state_router.should_process("notification_health", event):
            return
        event = event or {}
        new_state = event.get("new_state")
        if not isinstance(new_state, dict):
            return
        entity_id = str(event.get("entity_id") or "")
        attributes = new_state.get("attributes") or {}
        name = attributes.get("friendly_name") or entity_id
        state = new_state.get("state")
        battery_level = _numeric_attribute(attributes.get("battery_level"))
        if state == "unavailable" or (state == "unknown" and _unknown_reports_offline(entity_id)):
            _fire_and_forget(self._check_device_offline(entity_id, name))
        if battery_level is not None and battery_level < 20:
            _fire_and_forget(self._check_low_battery(entity_id, name, battery_level))

    def handle_alert_rule_state_changed(self, event: dict[str, Any] | None) -> None:
        if not self._state_router.should_process("alert_rules", event):
            return
        event = event or {}
        new_state = event.get("new_state")
        if not isinstance(new_state, dict):
            return
        entity_id = str(event.get("entity_id") or "")
        state = new_state.get("state")
        attributes = new_state.get("attributes")
        _fire_and_forget(self._evaluate_rules(entity_id, state, attributes or {}))


def _format_number(value: Any, digits: int) -> Any:
    """复刻 JS ``value?.toFixed?.(digits) ?? value``：仅数字类型才格式化。"""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return value
    return f"{float(value):.{digits}f}"


def _js_round(value: Any) -> int:
    """复刻 JS ``Math.round``（半数向上）。"""
    import math

    number = float(value)
    return math.floor(number + 0.5)


def _fire_and_forget(awaitable: Awaitable[Any]) -> None:
    """对齐 Nest ``setImmediate(() => void promise)``：不阻塞状态变更路由。"""

    async def _run() -> None:
        try:
            await awaitable
        except Exception as exc:
            logger.warning("通知异步任务失败: %s", exc)

    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return
    # 用 spawn_background 持有强引用：裸 create_task 的返回值无人保存，任务可能在
    # 执行途中被 GC（RUF006），导致离线/低电量/规则评估被静默丢弃。
    spawn_background(_run())


PRUNE_DEBOUNCE_MS = 500
PRUNE_BATCH_SIZE = 200


class NotificationPruneHelper:
    def __init__(
        self,
        session_factory: Callable[[], Any],
        get_cfg: Callable[[], dict[str, Any]],
    ) -> None:
        self._session_factory = session_factory
        self._get_cfg = get_cfg
        self._in_flight: asyncio.Task[None] | None = None
        self._needs_rerun = False
        self._debounce_handle: asyncio.TimerHandle | None = None
        #: 停机标记：dispose 之后既要挡住新的防抖调度，也要挡住 in-flight 任务在
        #: finally 里因 _needs_rerun 再次 schedule 出一条新的定时器。
        self._disposed = False

    # 调度
    def schedule_prune_old_notifications(self) -> None:
        """调度通知条数软上限清理（防抖 500ms）。"""
        if self._disposed or self._debounce_handle is not None:
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        self._debounce_handle = loop.call_later(PRUNE_DEBOUNCE_MS / 1000, self._run_when_idle)

    def _run_when_idle(self) -> None:
        self._debounce_handle = None
        if self._disposed:
            return
        if self._in_flight is not None and not self._in_flight.done():
            self._needs_rerun = True
            return
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return
        self._in_flight = loop.create_task(self._run_coalesced())

    async def _run_coalesced(self) -> None:
        try:
            while True:
                self._needs_rerun = False
                await asyncio.to_thread(self._prune_old_notifications_sync)
                if not self._needs_rerun:
                    break
        except Exception as exc:
            logger.warning("清理过期通知失败: %s", exc)
        finally:
            self._in_flight = None
            if self._needs_rerun and not self._disposed:
                self._needs_rerun = False
                self.schedule_prune_old_notifications()

    async def dispose(self) -> None:
        """模块销毁时清理防抖定时器，并取消/等待在途清理任务。

        只 cancel 防抖而不碰 _in_flight 时，停机瞬间正在跑的 DELETE 事务会
        变成无人等待的孤儿任务；数据库随后 dispose，任务在关闭的引擎上抛错。
        """
        self._disposed = True
        if self._debounce_handle is not None:
            self._debounce_handle.cancel()
            self._debounce_handle = None
        task = self._in_flight
        self._in_flight = None
        if task is not None and not task.done():
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await task

    def _prune_old_notifications_sync(self) -> None:
        maximum = int(self._get_cfg().get("maxNotifications") or 500)
        batch = PRUNE_BATCH_SIZE
        total_deleted = 0
        with self._session_factory() as session:
            count = int(session.execute(select(func.count()).select_from(Notification)).scalar() or 0)
            excess = count - maximum
            if excess <= 0:
                return
            # 优先清理已读，不够再从最旧的未读补；每批一条 DELETE ... WHERE id IN (SELECT ...)。
            pending = excess
            while pending > 0:
                removed = self._delete_oldest(session, read_only=True, limit=min(pending, batch))
                if removed <= 0:
                    break
                total_deleted += removed
                pending -= removed
            remaining = max(0, excess - total_deleted)
            while remaining > 0:
                removed = self._delete_oldest(session, read_only=False, limit=min(remaining, batch))
                if removed <= 0:
                    break
                total_deleted += removed
                remaining -= removed
            if total_deleted > 0:
                session.commit()
        if total_deleted > 0:
            logger.info("通知数量超过保留上限，已自动清理 %s 条（优先清理已读）", total_deleted)

    @staticmethod
    def _delete_oldest(session: Any, *, read_only: bool, limit: int) -> int:
        """删除最旧的 ``limit`` 条（``read_only`` 决定只删已读/只删未读）。"""
        if limit <= 0:
            return 0
        oldest_ids = (
            select(Notification.id)
            .where(Notification.read.is_(read_only))
            .order_by(Notification.created_at.asc())
            .limit(limit)
        )
        result = session.execute(delete(Notification).where(Notification.id.in_(oldest_ids)))
        return max(0, int(result.rowcount or 0))


#: 定时器回调创建的复评 / 解锁任务：必须被强引用，否则事件循环只持弱引用，
#: 任务可能在跑之前就被 GC 掉（「持续 5 分钟」的规则会静默丢失）。
_BACKGROUND_TASKS: set[asyncio.Task[Any]] = set()

RULE_REVISIONS_ID = "alert-rule-revisions"
MAX_REVISIONS_PER_RULE = 20
MAX_RULES = 500


#: 告警规则冷却时间默认值（分钟）：配置缺失或非法时使用。
DEFAULT_COOLDOWN_MINUTES = 60
#: 被冷却 / 免打扰拦下的告警，多久后重试一次补投。
#:
#: 与升级巡检同周期（60s）：DND 结束后最多晚一分钟送达，代价只是每个被抑制的边沿
#: 每分钟多一次判定。
DEFERRED_RETRY_SECONDS = 60.0


def _finite_number(raw_value: Any) -> float | None:
    """有限数值 → ``float``；``bool`` / ``None`` / 非数字 / 非有限数 → ``None``。

    返回解析结果而非「是否是数值」的布尔：调用点因此不必再 ``float(value)`` 解析一遍，
    也不会出现「判据通过、解析对象却是另一次读取」的错位（类型检查同样收不窄）。
    """
    if isinstance(raw_value, bool) or raw_value is None:
        return None
    try:
        number = float(raw_value)
    except (TypeError, ValueError):  # fmt: skip
        return None
    return number if math.isfinite(number) else None


def _cooldown_minutes(raw_value: Any) -> float:
    """冷却分钟数：非法值回落 :data:`DEFAULT_COOLDOWN_MINUTES`，负数夹到 0。"""
    parsed = _finite_number(raw_value)
    return max(0.0, parsed) if parsed is not None else float(DEFAULT_COOLDOWN_MINUTES)


def _monotonic() -> float:
    """单调时钟（秒）。单测替换这一个函数即可推进时间，不影响 asyncio 的事件循环时钟。"""
    return time.monotonic()


#: 结构化规则可用的运算符（归一后）。
_STRUCTURED_OPERATORS = frozenset({">", ">=", "<", "<=", "==", "!=", "contains"})


def compile_condition(condition: str | None, target_state: str | None, operator: str | None) -> str:
    """把「实体 + 运算符 + 目标值」编译成条件串。

    ``condition`` 手写模式优先：非空即原样使用，保证存量规则与高级用户不受影响。
    结构化模式下：
    - ``contains`` 保持 ``contains <值>``；
    - 其余运算符归一成符号；未知运算符回落 ``==``（比起静默失配，宁可退化成相等）。
    """
    explicit = str(condition or "").strip()
    if explicit:
        return explicit
    target = str(target_state or "").strip()
    if not target:
        return ""
    op = normalize_operator(operator or "eq")
    if op == "contains":
        return f"contains {target}"
    if op not in _STRUCTURED_OPERATORS:
        op = "=="
    return f"{op} {target}"


def _optional_text(value: Any) -> str | None:
    """可空文本列：空串归一成 ``NULL``（与后端其他可空列口径一致）。"""
    text = str(value or "").strip()
    return text or None


def _optional_operator(value: Any) -> str | None:
    """可空运算符列：归一成符号后落库；空值不写。"""
    text = _optional_text(value)
    return normalize_operator(text) if text else None


class NotificationRulesHelper:
    def __init__(
        self,
        *,
        session_factory: Callable[[], Any],
        alert_rule_watch_index: AlertRuleWatchIndex,
        is_dnd_active: Callable[[], bool],
        is_alert_bypass_dnd: Callable[[], bool],
        is_in_cooldown: Callable[[str], bool],
        set_cooldown: Callable[[str, float], None],
        notify: Callable[..., Awaitable[Any]],
    ) -> None:
        self._session_factory = session_factory
        self._watch_index = alert_rule_watch_index
        self._is_dnd_active = is_dnd_active
        self._is_alert_bypass_dnd = is_alert_bypass_dnd
        self._is_in_cooldown = is_in_cooldown
        self._set_cooldown = set_cooldown
        self._notify = notify

        self.rules_cache: list[dict[str, Any]] = []
        self.rules_cache_stale = False
        self._condition_history: dict[str, list[dict[str, str]]] = {}
        self._match_state: dict[str, bool] = {}
        self._deferred: dict[str, dict[str, Any]] = {}
        #: 「条件开始成立」的时刻（monotonic 秒）：用于 ``forSeconds`` 持续判定。
        self._pending_since: dict[str, float] = {}
        #: 「条件开始不成立」的时刻：用于 ``clearDelaySeconds`` 回落去抖。
        self._clear_since: dict[str, float] = {}
        #: ``forSeconds`` 到点复核的定时器：只有状态变化才评估规则，没有它
        #: 「门开 5 分钟」这类规则永远等不到那一次评估。
        self._confirm_timers: dict[str, asyncio.TimerHandle] = {}
        #: ``clearDelaySeconds`` 到点解锁的定时器：只有**再一次**不成立事件才会走到
        #: 真实解锁，没有它「开 → 关 → 再开」会让规则永久静默。
        self._clear_timers: dict[str, asyncio.TimerHandle] = {}
        #: 已报出但未恢复的告警（未确认抑制 / 恢复 / 升级）。
        self.lifecycle = AlertLifecycle()

    def _confirm_duration(self, rule: dict[str, Any], edge_key: str) -> bool:
        """条件需连续成立 ``forSeconds`` 秒；未满足时记下起点并返回 ``False``。"""
        required = non_negative_seconds(rule.get("forSeconds"))
        if required <= 0:
            self._pending_since.pop(edge_key, None)
            self._cancel_timer(self._confirm_timers, edge_key)
            return True
        now = _monotonic()
        started = self._pending_since.setdefault(edge_key, now)
        if now - started < required:
            return False
        # 满足时长：清掉起点，后续走冷却 / 免打扰 / 推送。
        self._pending_since.pop(edge_key, None)
        self._cancel_timer(self._confirm_timers, edge_key)
        return True

    @staticmethod
    def _cancel_timer(timers: dict[str, asyncio.TimerHandle], edge_key: str) -> None:
        handle = timers.pop(edge_key, None)
        if handle is not None:
            handle.cancel()

    def _schedule_confirm_recheck(
        self,
        rule: dict[str, Any],
        edge_key: str,
        entity_id: str,
        state: Any,
        attributes: dict[str, Any],
    ) -> None:
        """``forSeconds`` 到点主动复评一次。

        规则评估只发生在「实体状态变化」时：门磁从 ``off`` 变 ``on`` 之后就一直 ``on``，
        再也不会有后一次事件，若不在到点时自己回来评一次，「持续 5 分钟才报」的规则
        永远不会触发（原实现只对持续上报的数值传感器碰巧有效）。
        """
        if edge_key in self._confirm_timers:
            return
        required = non_negative_seconds(rule.get("forSeconds"))
        if required <= 0:
            return
        started = self._pending_since.get(edge_key)
        if started is None:
            return
        remaining = max(0.0, required - (_monotonic() - started))
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return

        def _fire() -> None:
            self._confirm_timers.pop(edge_key, None)
            # 到点前条件可能已不再成立（``_release_edge`` 会清掉起点并取消定时器）。
            # 若定时器已经出队、释放逻辑才跑到，这里拿的是**武装那一刻**的 state ——
            # 直接复评会重新武装一轮 forSeconds，门已关仍会在几分钟后补发告警。
            if edge_key not in self._pending_since:
                return
            task = loop.create_task(self.evaluate_rules(entity_id, state, attributes))
            _BACKGROUND_TASKS.add(task)
            task.add_done_callback(_BACKGROUND_TASKS.discard)

        self._confirm_timers[edge_key] = loop.call_later(remaining, _fire)

    def _schedule_clear_release(self, rule: dict[str, Any], edge_key: str) -> None:
        """``clearDelaySeconds`` 到点解锁（不依赖下一次不成立事件）。"""
        if edge_key in self._clear_timers:
            return
        delay = non_negative_seconds(rule.get("clearDelaySeconds"))
        if delay <= 0:
            return
        started = self._clear_since.get(edge_key)
        if started is None:
            return
        remaining = max(0.0, delay - (_monotonic() - started))
        try:
            loop = asyncio.get_running_loop()
        except RuntimeError:
            return

        def _fire() -> None:
            self._clear_timers.pop(edge_key, None)
            task = loop.create_task(self._release_after_delay(edge_key))
            _BACKGROUND_TASKS.add(task)
            task.add_done_callback(_BACKGROUND_TASKS.discard)

        self._clear_timers[edge_key] = loop.call_later(remaining, _fire)

    async def _release_after_delay(self, edge_key: str) -> None:
        """去抖窗口到时：确认条件仍未恢复才解锁并补恢复通知。"""
        if self._match_state.get(edge_key) is not True:
            return
        self._clear_since.pop(edge_key, None)
        self._match_state[edge_key] = False
        await self._emit_resolved(edge_key)

    def _release_edge(self, rule: dict[str, Any], edge_key: str) -> None:
        """条件不成立时解除锁存（带 ``clearDelaySeconds`` 去抖）。

        抖动抑制的关键：边界附近来回跳变时，只要「不成立」没有持续足够久就不解锁存，
        因此不会反复告警。延迟为 0 时与原行为一致（立即解除）。

        只做状态判定，不发通知；需要补 ``resolved`` 时用 :meth:`_release_edge_async`。
        """
        self._pending_since.pop(edge_key, None)
        self._cancel_timer(self._confirm_timers, edge_key)
        if self._match_state.get(edge_key) is not True:
            return
        delay = non_negative_seconds(rule.get("clearDelaySeconds"))
        if delay <= 0:
            self._clear_since.pop(edge_key, None)
            self._cancel_timer(self._clear_timers, edge_key)
            self._match_state[edge_key] = False
            return
        now = _monotonic()
        started = self._clear_since.setdefault(edge_key, now)
        if now - started >= delay:
            self._clear_since.pop(edge_key, None)
            self._match_state[edge_key] = False
            self._cancel_timer(self._clear_timers, edge_key)
            return
        # 到点必须自己解锁：正常传感器只发一次 off，不会有「第二次不成立事件」
        # 来把锁存放掉；不放的话下一次 on 会被当成「还在告警中」永久跳过。
        self._schedule_clear_release(rule, edge_key)

    async def _release_edge_async(self, rule: dict[str, Any], edge_key: str) -> None:
        """解除锁存，并在真正解除时补一条 ``resolved``（仅对已报出的告警）。"""
        was_latched = self._match_state.get(edge_key) is True
        self._release_edge(rule, edge_key)
        if not was_latched or self._match_state.get(edge_key) is True:
            return
        await self._emit_resolved(edge_key)

    async def _emit_resolved(self, edge_key: str) -> None:
        """对已报出的告警补一条「已恢复」通知（已确认的不再打扰）。"""
        alert = self.lifecycle.resolve(edge_key)
        if alert is None:
            return
        # 用户已经确认过的告警不再补恢复通知：确认动作本身就代表「我知道这件事」。
        # 未确认的才需要一条明确的「已经恢复」，否则列表里会一直留着一条已报警。
        if alert.acknowledged:
            return
        try:
            await self._notify(
                "info",
                f"已恢复：{alert.message}",
                "alert-rule",
                alert.entity_id,
                {"channels": ["in_app"], "title": alert.title, "resolved": True},
            )
        except Exception as exc:
            logger.debug("告警恢复通知失败: %s", exc)

    # 初始化
    async def load_condition_history(self) -> None:
        def _read() -> Any:
            with self._session_factory() as session:
                return load_runtime_kv(session, RULE_REVISIONS_ID)

        try:
            data = await asyncio.to_thread(_read)
        except Exception as exc:
            logger.debug("加载告警规则修订历史失败: %s", exc)
            return
        if isinstance(data, dict):
            for rule_id, revisions in data.items():
                if isinstance(revisions, list):
                    self._condition_history[str(rule_id)] = [
                        item for item in revisions[:MAX_REVISIONS_PER_RULE] if isinstance(item, dict)
                    ]

    def _persist_condition_history(self) -> None:
        payload = dict(self._condition_history.items())
        try:
            persist_runtime_kv(self._session_factory, RULE_REVISIONS_ID, payload)
        except Exception as exc:
            logger.debug("告警规则修订历史持久化失败: %s", exc)

    # 规则缓存
    async def refresh_rules_cache(self) -> None:
        """刷新告警规则缓存（仅保留启用的规则），并更新 HA 实体订阅索引。"""
        try:
            all_rules = await asyncio.to_thread(self._fetch_rules_from_db)
            self._apply_rules_cache(all_rules)
            logger.info("告警规则已加载: %s 条启用", len(self.rules_cache))
        except Exception as exc:
            self.rules_cache_stale = True
            logger.warning(
                "刷新告警规则缓存失败,保留旧缓存 %s 条(标记 stale): %s",
                len(self.rules_cache),
                exc,
            )

    def refresh_rules_cache_sync(self) -> None:
        """同步刷新（供线程池里的删除/解绑路径调用）。

        没有同步入口时，实体解绑删除规则只能去刷新**另一个**索引实例，而真正参与
        求值的 ``rules_cache`` 保持原样 —— 用户看到的就是「规则已经删了却还在告警」。
        """
        try:
            all_rules = self._fetch_rules_from_db()
            self._apply_rules_cache(all_rules)
        except Exception as exc:
            self.rules_cache_stale = True
            logger.warning("同步刷新告警规则缓存失败,保留旧缓存 %s 条: %s", len(self.rules_cache), exc)

    def _apply_rules_cache(self, all_rules: list[dict[str, Any]]) -> None:
        """把 DB 读出的规则写进缓存与 watch 索引（异步/同步两条路径共用）。"""
        self.rules_cache = [rule for rule in all_rules if rule.get("enabled")]
        self._watch_index.update_from_rules(self.rules_cache)
        self.rules_cache_stale = False
        # 已消失的规则留下的边沿锁存必须一并清掉，否则同一个 rule id 被重建后会因为
        # 「上次已经是 True」而静默不触发。``forSeconds`` / ``clearDelaySeconds`` 的
        # 起始时刻同理：留着旧时间戳会让新配置的确认窗口被直接跳过（setdefault 命中旧值）。
        alive = {str(rule.get("id") or rule.get("name")) for rule in self.rules_cache}
        for edge_key in [key for key in self._match_state if key.split(":", 1)[0] not in alive]:
            del self._match_state[edge_key]
        for timers in (self._pending_since, self._clear_since):
            for edge_key in [key for key in timers if key.split(":", 1)[0] not in alive]:
                del timers[edge_key]

    def _fetch_rules_from_db(self) -> list[dict[str, Any]]:
        with self._session_factory() as session:
            rows = (
                session.execute(select(AlertRule).order_by(AlertRule.created_at.desc()).limit(MAX_RULES))
                .scalars()
                .all()
            )
            return [_rule_row(row) for row in rows]

    def _push_condition_history(self, rule_id: str, condition: str) -> None:
        revisions = self._condition_history.get(rule_id) or []
        revisions.insert(0, {"condition": condition, "at": _iso_now()})
        self._condition_history[rule_id] = revisions[:MAX_REVISIONS_PER_RULE]
        self._persist_condition_history()

    def get_rule_condition_history(self, rule_id: str) -> list[dict[str, str]]:
        return list(self._condition_history.get(rule_id) or [])

    # 条件求值（边沿触发）
    async def evaluate_rules(
        self,
        entity_id: str,
        state: str,
        attributes: dict[str, Any] | None = None,
    ) -> None:
        if not self.rules_cache:
            return
        attributes = attributes or {}
        bypass_dnd_config: bool | None = None
        dnd_active_config: bool | None = None
        for rule in list(self.rules_cache):
            rule_entity_id = rule.get("entityId")
            if rule_entity_id and rule_entity_id != entity_id:
                continue
            try:
                matched = evaluate_condition(rule.get("condition") or "", state, attributes)
            except Exception:
                logger.debug("evaluate_rules 忽略异常", exc_info=True)
                matched = False
            rule_key = rule.get("id") or rule.get("name")
            edge_key = f"{rule_key}:{entity_id}"
            if not matched:
                await self._release_edge_async(rule, edge_key)
                continue
            # 条件重新成立：取消待解锁的定时器（抖动窗口内来回跳变不应解除锁存，
            # 但计时起点必须重新算）。
            self._clear_since.pop(edge_key, None)
            self._cancel_timer(self._clear_timers, edge_key)
            # 电平持续匹配时不重复通知，仅在边沿（未匹配→匹配）触发
            if self._match_state.get(edge_key) is True:
                continue
            # 持续判定：条件需连续成立 ``forSeconds`` 才告警。抖动会被这里吃掉 ——
            # 每次不成立都会清掉起点，所以「闪一下又回落」永远不满足。
            if not self._confirm_duration(rule, edge_key):
                # 只有状态变化才评估规则：到点必须自己回来复评一次，
                # 否则「门开 5 分钟」这类规则永远等不到后一次事件。
                self._schedule_confirm_recheck(rule, edge_key, entity_id, state, attributes)
                continue
            # 第二层抑制（冷却之外）：这条告警已经报过、用户还没确认时不再重复推送。
            # 「没处理的事」由升级负责再提醒，而不是靠冷却到期后反复刷屏。
            if self.lifecycle.is_open_unacked(edge_key):
                continue

            # 先锁存边沿，再判冷却 / 免打扰：被拦下时把这次边沿记进 ``_deferred``，
            # 窗口结束后补投一次。顺序反过来（先 continue 再锁存）会让
            # 「条件一直成立、但被 DND 拦过」的告警再也没有边沿。
            self._match_state[edge_key] = True
            cooldown_key = f"rule:{rule_key}:{entity_id}"
            if self._is_in_cooldown(cooldown_key):
                self._defer_alert(edge_key, rule, rule_key, entity_id, state, attributes)
                continue
            if rule.get("level") == "danger":
                bypass_dnd = True
            else:
                if bypass_dnd_config is None:
                    bypass_dnd_config = await asyncio.to_thread(self._is_alert_bypass_dnd)
                bypass_dnd = bypass_dnd_config
            if dnd_active_config is None:
                dnd_active_config = await asyncio.to_thread(self._is_dnd_active)
            if dnd_active_config and not bypass_dnd:
                self._defer_alert(edge_key, rule, rule_key, entity_id, state, attributes)
                continue

            delivered = await self._deliver_rule_alert(
                rule,
                rule_key=str(rule_key),
                entity_id=entity_id,
                state=state,
                attributes=attributes,
                bypass_dnd=bypass_dnd,
            )
            if delivered:
                self._set_cooldown(cooldown_key, _cooldown_minutes(rule.get("cooldownMinutes")))
            else:
                # 通知未投递：回滚边沿匹配状态，保证条件持续匹配期间可重试。
                self._match_state[edge_key] = False

    def _defer_alert(
        self,
        edge_key: str,
        rule: dict[str, Any],
        rule_key: Any,
        entity_id: str,
        state: str,
        attributes: dict[str, Any],
    ) -> None:
        """记一条「被冷却 / DND 拦下、待补投」的告警。"""
        now = time.monotonic()
        existing = self._deferred.get(edge_key)
        # 已经有待补投的就不刷新 due_at：否则连续事件会把它一直往后推。
        if existing is not None:
            existing["rule"] = rule
            return
        self._deferred[edge_key] = {
            "rule": rule,
            "rule_key": rule_key,
            "entity_id": entity_id,
            "state": state,
            "attributes": attributes,
            "due_at": now + DEFERRED_RETRY_SECONDS,
        }
        logger.info("告警被抑制，%s 秒后补投：%s", int(DEFERRED_RETRY_SECONDS), edge_key)

    async def flush_deferred(self) -> int:
        """补投到期的延迟告警；返回投递条数。

        由通知服务的周期任务调用（每分钟一次）。窗口仍生效就把 ``due_at`` 往后推，
        不做无界重试：每次只推一个周期，DND 结束后最多晚一分钟到。
        """
        now = time.monotonic()
        delivered_count = 0
        for edge_key, entry in list(self._deferred.items()):
            if entry["due_at"] > now:
                continue
            rule = entry["rule"]
            rule_key = entry["rule_key"]
            entity_id = entry["entity_id"]
            bypass_dnd = rule.get("level") == "danger"
            cooldown_key = f"rule:{rule_key}:{entity_id}"
            if self._is_in_cooldown(cooldown_key) or (not bypass_dnd and self._is_dnd_active()):
                entry["due_at"] = now + DEFERRED_RETRY_SECONDS
                continue
            delivered = await self._deliver_rule_alert(
                rule,
                rule_key=str(rule_key),
                entity_id=entity_id,
                state=entry["state"],
                attributes=entry["attributes"],
                bypass_dnd=bypass_dnd,
            )
            if delivered:
                self._set_cooldown(cooldown_key, _cooldown_minutes(rule.get("cooldownMinutes")))
                self._deferred.pop(edge_key, None)
                delivered_count += 1
            else:
                # 投递通道此刻不通：下一轮再试，别把用户的告警丢掉。
                entry["due_at"] = now + DEFERRED_RETRY_SECONDS
        return delivered_count

    async def _deliver_rule_alert(
        self,
        rule: dict[str, Any],
        *,
        rule_key: str,
        entity_id: str,
        state: str,
        attributes: dict[str, Any],
        bypass_dnd: bool,
    ) -> bool:
        """投递一条规则告警并登记生命周期；返回是否成功投递。

        成功才登记「已报未确认」—— 投递失败时登记会让后续匹配被抑制，
        而用户其实什么都没收到。
        """
        friendly_name = attributes.get("friendly_name") or entity_id
        unit = attributes.get("unit_of_measurement") or ""
        message = format_alert_rule_message(
            rule.get("messageTemplate"),
            {
                "entity_id": entity_id,
                "entity": entity_id,
                "state": state,
                "value": state,
                "unit": unit,
                "name": friendly_name,
                "friendly_name": friendly_name,
                "rule": rule.get("name"),
            },
        )
        channels = list(resolve_alert_rule_channels(rule.get("channels")))
        try:
            delivered = await self._notify(
                rule.get("level") or "info",
                message,
                "alert-rule",
                entity_id,
                {
                    # 空渠道语义为「仅站内 + 实时」，避免落库为 [] 时被当作全渠道外发。
                    "channels": channels,
                    "title": rule.get("title"),
                    "bypassDnd": True if (bypass_dnd and rule.get("level") != "danger") else None,
                    # 提示音只对 critical 生效：普通告警用系统默认音，避免每条规则各配一个音。
                    "sound": rule.get("sound") if rule.get("level") == "critical" else None,
                    # 有摄像头时按门铃类型下发：前端据 type 打开实时画面。
                    "cameraEntityId": rule.get("cameraEntityId"),
                },
            )
        except Exception as exc:
            logger.warning("告警规则通知失败: %s", exc)
            return False
        if not delivered:
            return False
        self.lifecycle.open_alert(
            rule_key=rule_key,
            entity_id=entity_id,
            level=str(rule.get("level") or "info"),
            message=message,
            channels=channels,
            title=rule.get("title"),
        )
        return True

    # CRUD
    async def get_rules(self) -> list[dict[str, Any]]:
        try:
            return await asyncio.to_thread(self._fetch_rules_from_db)
        except Exception as exc:
            logger.warning("读取告警规则失败: %s", exc)
            return []

    async def add_rule(self, rule: dict[str, Any]) -> dict[str, Any]:
        name = str(rule.get("name") or "").strip()
        condition = compile_condition(rule.get("condition"), rule.get("targetState"), rule.get("operator"))
        if not name:
            bad_request(api_error("ALERT_RULE_NAME_REQUIRED"))
        if not condition:
            bad_request(api_error("ALERT_RULE_CONDITION_REQUIRED"))
        entity_id = str(rule.get("entityId") or "").strip() or None
        cooldown_minutes = int(_cooldown_minutes(rule.get("cooldownMinutes")))
        channels = rule.get("channels") if isinstance(rule.get("channels"), list) else []

        def _insert() -> dict[str, Any]:
            with self._session_factory() as session:
                duplicate_filter = [AlertRule.condition == condition]
                if entity_id is None:
                    duplicate_filter.append(AlertRule.entity_id.is_(None))
                else:
                    duplicate_filter.append(AlertRule.entity_id == entity_id)
                duplicate = session.execute(select(AlertRule.id).where(*duplicate_filter)).first()
                if duplicate:
                    bad_request(api_error("ALERT_RULE_DUPLICATE"))
                record = AlertRule(
                    name=name,
                    entity_id=entity_id,
                    condition=condition,
                    level=str(rule.get("level") or "warn"),
                    channels=json.dumps(channels, ensure_ascii=False),
                    cooldown_minutes=cooldown_minutes,
                    enabled=rule.get("enabled") is not False,
                    message_template=str(rule.get("messageTemplate") or "").strip() or None,
                    title=str(rule.get("title") or "").strip() or None,
                    for_seconds=int(non_negative_seconds(rule.get("forSeconds"))),
                    clear_delay_seconds=int(non_negative_seconds(rule.get("clearDelaySeconds"))),
                    escalation_minutes=_escalation_minutes(rule.get("escalationMinutes")),
                    target_state=_optional_text(rule.get("targetState")),
                    operator=_optional_operator(rule.get("operator")),
                    sound=_optional_text(rule.get("sound")),
                    camera_entity_id=_optional_text(rule.get("cameraEntityId")),
                )
                session.add(record)
                session.commit()
                session.refresh(record)
                return _rule_row(record)

        created = await asyncio.to_thread(_insert)
        await self.refresh_rules_cache()
        return created

    async def update_rule(self, rule_id: str, partial: dict[str, Any]) -> dict[str, Any] | None:
        def _update() -> tuple[dict[str, Any] | None, str | None]:
            with self._session_factory() as session:
                existing = session.get(AlertRule, rule_id)
                if existing is None:
                    return None, None
                old_condition = str(existing.condition or "")
                if "name" in partial and not str(partial.get("name") or "").strip():
                    bad_request(api_error("ALERT_RULE_NAME_REQUIRED"))
                # 结构化字段变化时重编译条件；显式提交 condition 时以它为准。
                effective = partial
                if any(key in partial for key in ("condition", "targetState", "operator")):
                    merged = {
                        "condition": partial.get("condition", existing.condition),
                        "targetState": partial.get("targetState", existing.target_state),
                        "operator": partial.get("operator", existing.operator),
                    }
                    effective = {**partial, "condition": compile_condition(**merged)}
                if "condition" in effective and not str(effective.get("condition") or "").strip():
                    bad_request(api_error("ALERT_RULE_CONDITION_REQUIRED"))

                _apply_rule_fields(existing, effective, old_condition)

                previous_condition: str | None = None
                if "condition" in effective and effective["condition"] != old_condition:
                    previous_condition = old_condition
                session.commit()
                session.refresh(existing)
                result = _rule_row(existing)
                if previous_condition is not None:
                    result["previousCondition"] = previous_condition
                return result, previous_condition

        result, previous_condition = await asyncio.to_thread(_update)
        if result is None:
            return None
        if previous_condition is not None:
            self._push_condition_history(rule_id, previous_condition)
            self._reset_rule_edge(rule_id)
        await self.refresh_rules_cache()
        return result

    def _reset_rule_edge(self, rule_id: str) -> None:
        """清掉该规则的所有边沿锁存。

        条件被编辑后，实体可能**一直**处于新条件成立的状态。锁存不复位的话，
        「未匹配 → 匹配」这条边永远不会再来一次，规则会静默失效到实体下一次
        从成立变回不成立为止。共享契约里的 ``previousCondition`` 就是为这件事留的。
        """
        prefix = f"{rule_id}:"
        for key in [key for key in self._match_state if key.startswith(prefix)]:
            del self._match_state[key]
        # ``forSeconds`` / ``clearDelaySeconds`` 的起始时刻也要清：条件被编辑后旧的
        # 计时起点经 ``setdefault`` 复用，会让「持续 10 分钟」直接成立，配置形同虚设。
        for timers in (self._pending_since, self._clear_since):
            for key in [key for key in timers if key.startswith(prefix)]:
                del timers[key]

    def prime_latches(self, states: dict[str, tuple[str, dict[str, Any] | None]]) -> None:
        """启动时静默锁存：只记录当前匹配态，**不发通知**。

        没有这一步，「启动时条件已经成立」与「条件从成立变为不成立再成立」看起来一样：
        前者永远不会触发（锁存为空 → 第一次变化才建立边沿）。但启动就补发一轮通知
        又会在每次重启时刷屏，所以这里只建立基线，真正推送仍走边沿。
        """
        for rule in list(self.rules_cache):
            rule_key = rule.get("id") or rule.get("name")
            condition = rule.get("condition") or ""
            rule_entity_id = rule.get("entityId")
            targets = [rule_entity_id] if rule_entity_id else list(states)
            for entity_id in targets:
                if not entity_id:
                    continue
                row = states.get(str(entity_id))
                if row is None:
                    continue
                state_value, attributes = row
                try:
                    matched = evaluate_condition(condition, state_value, attributes or {})
                except Exception:  # 非法条件：按不匹配锁存，避免重启后反复尝试
                    logger.debug("prime_latches 忽略条件异常: rule=%s", rule_key, exc_info=True)
                    matched = False
                self._match_state[f"{rule_key}:{entity_id}"] = matched

    def test_condition(
        self,
        condition: str,
        state: str,
        attributes: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        return {
            "matched": evaluate_condition(condition, state, attributes),
            "state": state,
            "condition": condition,
        }

    async def delete_rule(self, rule_id: str) -> dict[str, Any]:
        def _delete() -> bool:
            with self._session_factory() as session:
                existing = session.get(AlertRule, rule_id)
                if existing is None:
                    return False
                session.delete(existing)
                session.commit()
                return True

        try:
            deleted = await asyncio.to_thread(_delete)
        except Exception as exc:
            logger.warning("删除告警规则失败: %s", exc)
            return {"success": False}
        if deleted:
            await self.refresh_rules_cache()
        return {"success": True}

    # 告警生命周期
    def acknowledge(self, rule_id: str, entity_id: str) -> bool:
        """确认一条在册告警（此后不再重复推送，恢复时也不补 resolved）。"""
        return self.lifecycle.acknowledge(rule_id, entity_id)

    def active_alerts(self) -> list[dict[str, Any]]:
        return self.lifecycle.snapshot()

    async def run_escalations(self) -> int:
        """把到期待升级的告警再推一次（级别提到 danger，渠道用全部已配置渠道）。

        返回本轮升级条数。升级只发生一次：``AlertLifecycle`` 打标后不再重复。
        """
        minutes_of = {
            str(rule.get("id") or rule.get("name")): non_negative_seconds(rule.get("escalationMinutes"))
            for rule in self.rules_cache
        }
        due = self.lifecycle.due_escalations(minutes_of)
        escalated = 0
        for alert in due:
            try:
                delivered = await self._notify(
                    "danger",
                    f"仍未处理：{alert.message}",
                    "alert-rule",
                    alert.entity_id,
                    {
                        # 升级必须能穿透免打扰：它就是「用户还没看到」的补救手段。
                        "channels": alert.channels or ["in_app"],
                        "title": alert.title,
                        "bypassDnd": True,
                    },
                )
            except Exception as exc:
                logger.warning("告警升级推送失败: %s", exc)
                continue
            if delivered:
                # 只有真正送达才打标：否则这条告警既没补发出去、界面还显示「已升级」。
                self.lifecycle.mark_escalated(alert)
                escalated += 1
        return escalated


def _apply_rule_entity_id(row: Any, value: Any) -> None:
    """``entityId`` 局部更新：空串必须归一成 ``None``。

    ``add_rule`` 会把 `""` 归一成 ``None``，但部分更新若原样写入空串，``_rule_row``
    因 falsy 而省略该键，``evaluate_rules`` 就把「缺 entityId」当成「匹配所有实体」——
    一条盯单个传感器的规则会开始对全屋任意实体触发，也会绕过新增时的重复校验。
    """
    row.entity_id = (str(value).strip() or None) if value is not None else None


#: 部分更新时每个对外字段 → ORM 列赋值函数。
#:
#: 用表驱动而不是十几个 ``if``：字段集合是纯数据，逐个分支堆在函数里会同时抬高圈复杂度
#: 与分支数，加一个字段就要再动一次判定逻辑。
_RULE_FIELD_APPLIERS: dict[str, Any] = {
    "name": lambda row, value: setattr(row, "name", str(value).strip()),
    "entityId": _apply_rule_entity_id,
    "condition": lambda row, value: setattr(row, "condition", value),
    "level": lambda row, value: setattr(row, "level", value),
    "channels": lambda row, value: setattr(row, "channels", json.dumps(value, ensure_ascii=False)),
    "cooldownMinutes": lambda row, value: setattr(row, "cooldown_minutes", int(_cooldown_minutes(value))),
    "enabled": lambda row, value: setattr(row, "enabled", bool(value)),
    "messageTemplate": lambda row, value: setattr(row, "message_template", str(value).strip() or None),
    "title": lambda row, value: setattr(row, "title", str(value).strip() or None),
    "forSeconds": lambda row, value: setattr(row, "for_seconds", int(non_negative_seconds(value))),
    "clearDelaySeconds": lambda row, value: setattr(row, "clear_delay_seconds", int(non_negative_seconds(value))),
    "escalationMinutes": lambda row, value: setattr(row, "escalation_minutes", _escalation_minutes(value)),
    "targetState": lambda row, value: setattr(row, "target_state", _optional_text(value)),
    "operator": lambda row, value: setattr(row, "operator", _optional_operator(value)),
    "sound": lambda row, value: setattr(row, "sound", _optional_text(value)),
    "cameraEntityId": lambda row, value: setattr(row, "camera_entity_id", _optional_text(value)),
}


def _escalation_minutes(value: Any) -> int:
    return int(non_negative_seconds(value))


def _apply_rule_fields(existing: AlertRule, partial: dict[str, Any], old_condition: str) -> None:
    """把一次部分更新写进 ORM 行（字段名与对外 DTO 一致）。"""
    del old_condition  # 旧条件只用于「是否记修订历史」，由调用方判断
    for field, apply_field in _RULE_FIELD_APPLIERS.items():
        if field in partial:
            apply_field(existing, partial[field])


def _rule_row(record: AlertRule) -> dict[str, Any]:
    """把 AlertRule 行映射为对外规则视图（空值省略，对齐 JS ``undefined``）。"""
    payload: dict[str, Any] = {
        "id": record.id,
        "name": record.name,
    }
    if record.entity_id:
        payload["entityId"] = record.entity_id
    payload["condition"] = record.condition
    payload["level"] = record.level
    payload["channels"] = parse_json_array(record.channels)
    payload["cooldownMinutes"] = record.cooldown_minutes
    payload["enabled"] = bool(record.enabled)
    if record.message_template:
        payload["messageTemplate"] = record.message_template
    if record.title:
        payload["title"] = record.title
    # 两个新字段始终返回（含 0），前端控件据 0 判断「未启用」，不需要额外缺省逻辑。
    payload["forSeconds"] = int(record.for_seconds or 0)
    payload["clearDelaySeconds"] = int(record.clear_delay_seconds or 0)
    payload["escalationMinutes"] = int(record.escalation_minutes or 0)
    # 结构化字段：空值省略（与 JS ``undefined`` 口径一致），前端据此判断「手写条件模式」。
    if record.target_state:
        payload["targetState"] = record.target_state
    if record.operator:
        payload["operator"] = record.operator
    if record.sound:
        payload["sound"] = record.sound
    if record.camera_entity_id:
        payload["cameraEntityId"] = record.camera_entity_id
    return payload


_TOGGLE_KEYS = (
    "globalNotifyEnabled",
    "importantNotifyEnabled",
    "offlineNotifyEnabled",
    "lowBatteryNotifyEnabled",
)


class NotificationSettingsHelper:
    def __init__(
        self,
        *,
        session_factory: Callable[[], Any],
        get_cfg: Callable[[], dict[str, Any]],
        is_dnd_active: Callable[[], bool],
        get_timezone: Callable[[], str | None] | None = None,
    ) -> None:
        self._session_factory = session_factory
        self._get_cfg = get_cfg
        self._is_dnd_active = is_dnd_active
        self._get_timezone = get_timezone or (lambda: None)

    def _get_global_settings(self) -> dict[str, Any]:
        cfg = self._get_cfg()
        return {
            "dndStart": cfg.get("dndStart"),
            "dndEnd": cfg.get("dndEnd"),
            "dndActive": self._is_dnd_active(),
            "globalNotifyEnabled": cfg.get("globalNotifyEnabled") is not False,
            "importantNotifyEnabled": cfg.get("importantNotifyEnabled") is not False,
            "offlineNotifyEnabled": cfg.get("offlineNotifyEnabled") is not False,
            "lowBatteryNotifyEnabled": cfg.get("lowBatteryNotifyEnabled") is not False,
        }

    def _get_user_notification_prefs(self, user_id: str) -> dict[str, Any]:
        try:
            with self._session_factory() as session:
                user = session.get(User, user_id)
                if user is None:
                    return {}
                prefs = _parse_object(user.preferences)
                value = prefs.get("notification")
                return value if isinstance(value, dict) else {}
        except Exception:
            logger.debug("_get_user_notification_prefs 忽略异常", exc_info=True)
            return {}

    def _merge_settings(self, global_settings: dict[str, Any], user_prefs: dict[str, Any]) -> dict[str, Any]:
        dnd_start = user_prefs.get("dndStart")
        if dnd_start is None:
            dnd_start = global_settings.get("dndStart")
        if dnd_start is None:
            dnd_start = DEFAULT_DND_START
        dnd_end = user_prefs.get("dndEnd")
        if dnd_end is None:
            dnd_end = global_settings.get("dndEnd")
        if dnd_end is None:
            dnd_end = DEFAULT_DND_END

        return {
            "dndStart": dnd_start,
            "dndEnd": dnd_end,
            "dndActive": is_dnd_active(current_hour_in(self._get_timezone()), int(dnd_start), int(dnd_end)),
            "globalNotifyEnabled": coalesce(
                user_prefs.get("globalNotifyEnabled"), global_settings.get("globalNotifyEnabled")
            ),
            "importantNotifyEnabled": coalesce(
                user_prefs.get("importantNotifyEnabled"),
                global_settings.get("importantNotifyEnabled"),
            ),
            "offlineNotifyEnabled": coalesce(
                user_prefs.get("offlineNotifyEnabled"), global_settings.get("offlineNotifyEnabled")
            ),
            "lowBatteryNotifyEnabled": coalesce(
                user_prefs.get("lowBatteryNotifyEnabled"),
                global_settings.get("lowBatteryNotifyEnabled"),
            ),
        }

    async def get_settings(
        self,
        user_id: str | None = None,
        preloaded_prefs: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        global_settings = self._get_global_settings()
        if not user_id:
            return global_settings
        user_prefs = (
            preloaded_prefs
            if preloaded_prefs is not None
            else await asyncio.to_thread(self._get_user_notification_prefs, user_id)
        )
        return self._merge_settings(global_settings, user_prefs or {})

    async def update_settings(
        self,
        settings: dict[str, Any],
        user_id: str | None = None,
    ) -> dict[str, Any]:
        partial: dict[str, Any] = {}
        if settings.get("dndStart") is not None:
            partial["dndStart"] = settings["dndStart"]
        if settings.get("dndEnd") is not None:
            partial["dndEnd"] = settings["dndEnd"]
        for key in _TOGGLE_KEYS:
            if settings.get(key) is not None:
                partial[key] = settings[key]
        if partial:
            await asyncio.to_thread(merge_notification_settings, self._session_factory, partial)
        return await self.get_settings(user_id)

    async def update_user_preferences(self, user_id: str, settings: dict[str, Any]) -> dict[str, Any]:
        def _write() -> str | None:
            with self._session_factory() as session:
                user = session.get(User, user_id)
                if user is None:
                    return None
                existing = _parse_object(user.preferences)
                prev = existing.get("notification")
                prev = prev if isinstance(prev, dict) else {}
                next_prefs: dict[str, Any] = {**prev}
                for key in _TOGGLE_KEYS:
                    if settings.get(key) is not None:
                        next_prefs[key] = settings[key]
                if settings.get("dndStart") is not None:
                    next_prefs["dndStart"] = settings["dndStart"]
                if settings.get("dndEnd") is not None:
                    next_prefs["dndEnd"] = settings["dndEnd"]
                user.preferences = json.dumps({**existing, "notification": next_prefs}, ensure_ascii=False)
                session.commit()
                return user_id

        await asyncio.to_thread(_write)
        return await self.get_settings(user_id)


def _parse_object(raw: Any) -> dict[str, Any]:
    if isinstance(raw, dict):
        return raw
    if not raw:
        return {}
    try:
        value = json.loads(raw)
    except (TypeError, ValueError):  # fmt: skip
        return {}
    return value if isinstance(value, dict) else {}
