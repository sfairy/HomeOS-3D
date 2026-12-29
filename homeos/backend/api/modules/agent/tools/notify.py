"""主动推送工具族：把消息投递到指定渠道，带频控与长度截断。

从原 `schedule.py` 拆出；频控状态在模块级单例里，仅该工具族使用。
"""

from __future__ import annotations

import asyncio
import hashlib
import json
import re
import time
from datetime import UTC, datetime
from typing import Any

from .host import HomeToolsHost, _s, logger

#: 管家主动推送的默认来源标识（通知中心按来源分类 / 过滤）
NOTIFY_SOURCE = "agent-notify"

#: 允许模型选择的渠道（与 ``alerts.channels.LAN_NOTIFICATION_CHANNELS`` 对齐的子集）
ALLOWED_CHANNELS = frozenset({"in_app", "socket", "webpush", "wecom", "email"})

#: 「发到手机」允许的渠道：站内（留一条可查的记录）+ 实时 + 手机推送。邮件 / 企微是**群发**通道：用户说「发到我手机上」时把消息抄送全屋邮箱显然不对。
PERSONAL_CHANNELS = frozenset({"in_app", "socket", "webpush"})
DEFAULT_PERSONAL_CHANNELS = ("in_app", "webpush")

#: 正文上限：与参考实现一致（1500 字）。
MAX_MESSAGE_CHARS = 1500
#: 标题上限（通知中心列表单行展示）。
MAX_TITLE_CHARS = 120
#: 截断标记：与通知域 ``dispatch._TRUNCATED_SUFFIX`` 同一句话。
TRUNCATED_SUFFIX = "…(内容过长，已截断)"

#: 频控：每分钟条数 / 每天条数
RATE_LIMIT_PER_MINUTE = 10
RATE_LIMIT_PER_DAY = 200

#: 传话内容上限 / 频控窗口
MAX_INTERCOM_LENGTH = 80
INTERCOM_RATE_LIMIT_MAX = 6
INTERCOM_RATE_LIMIT_WINDOW_SECONDS = 60.0
_CONTROL_CHARS = re.compile(r"[\x00-\x1f\x7f]")


class _IntercomRateLimiter:
    """跨房传话频控：按键滑动窗口 6 次 / 60 秒（进程内）。"""

    def __init__(self) -> None:
        self._hits: dict[str, list[float]] = {}

    def allow(self, key: str, now: float | None = None) -> bool:
        moment = time.monotonic() if now is None else now
        hits = [ts for ts in self._hits.get(key, []) if moment - ts < INTERCOM_RATE_LIMIT_WINDOW_SECONDS]
        if len(hits) >= INTERCOM_RATE_LIMIT_MAX:
            self._hits[key] = hits
            return False
        hits.append(moment)
        self._hits[key] = hits
        return True


def is_beijing_quiet_hours(now: datetime | None = None) -> bool:
    """北京时间 23:30–07:00 为夜间免打扰时段。"""
    current = now or datetime.now(UTC)
    if current.tzinfo is None:
        current = current.replace(tzinfo=UTC)
    bj = current.astimezone(UTC).replace(tzinfo=UTC)
    # 转成北京时间（UTC+8）再取时分
    from datetime import timedelta

    bj = (current.astimezone(UTC) + timedelta(hours=8))
    value = bj.hour + bj.minute / 60.0
    return value >= 23.5 or value < 7.0


def intercom_text_digest(message: str) -> str:
    """``正文前16字#sha256(正文)前12位``，不落明文。"""
    digest = hashlib.sha256(message.encode("utf-8")).hexdigest()[:12]
    return f"{message[:16]}#{digest}"

class _NotifyRateLimiter:
    """按用户统计发送时间戳的滑动窗口频控（进程内）。

    只保留最近 24h 的时间戳：日上限需要它们，更早的没有了意义。数量级是「每用户每天
    200 条」，即使几十个用户也只占几千个浮点数，不需要额外淘汰结构。
    """

    WINDOW_DAY = 86_400

    def __init__(self) -> None:
        self._hits: dict[str, list[float]] = {}

    def check(self, owner: str, now: float | None = None) -> str | None:
        """返回拒绝文案；允许发送时返回 ``None``（不记账，由 :meth:`record` 记）。"""
        moment = time.monotonic() if now is None else now
        hits = self._prune(owner, moment)
        minute_hits = [ts for ts in hits if moment - ts < 60]
        if len(minute_hits) >= RATE_LIMIT_PER_MINUTE:
            return f"消息发送过于频繁（每分钟最多 {RATE_LIMIT_PER_MINUTE} 条），请稍后再试。"
        if len(hits) >= RATE_LIMIT_PER_DAY:
            return f"今天已经发了很多条消息（每天最多 {RATE_LIMIT_PER_DAY} 条），请明天再试。"
        return None

    def record(self, owner: str, now: float | None = None) -> None:
        moment = time.monotonic() if now is None else now
        self._hits.setdefault(owner, []).append(moment)

    def _prune(self, owner: str, moment: float) -> list[float]:
        hits = [ts for ts in self._hits.get(owner, []) if moment - ts < self.WINDOW_DAY]
        self._hits[owner] = hits
        return hits


class HomeToolsNotifyMixin(HomeToolsHost):
    """消息推送工具族：主动发通知。"""

    #: 进程内发射频控：主类 ``__init__`` 建实例，mixin 只声明类型
    _notify_limiter: Any = None
    #: 音箱授权服务（装配层 ``bind_voice_devices`` 注入）：只用于「发到手机」收件人解析
    _voice_devices: Any = None
    #: 跨房传话频控（懒建）
    _intercom_limiter: Any = None

    async def _send_notification(self, args: dict[str, Any], actor: Any = None) -> dict[str, Any]:
        """把一条消息推到通知中心与已配置的外部通道。

        参数：``title``（可选）、``message``（必填）、``channels``（可选子集）、
        ``level``（info/warn）、``bypass_dnd``（仅计划任务到点提醒使用）。
        """
        if actor is None:
            return {
                "success": False,
                "blocked": True,
                "message": "未绑定执行身份，无法发送消息。请在通道配置中绑定 HomeOS 用户。",
            }
        notification = self._notification
        if notification is None:
            return {"error": "通知服务未启用"}

        level, message, title, channels, invalid = _notify_payload(args)
        if invalid:
            return {"success": False, "message": invalid}

        owner = str(getattr(actor, "user_id", "") or getattr(actor, "username", "") or "anon")
        denied = self._notify_allowed(owner)
        if denied:
            logger.warning("管家发消息被频控拦截: owner=%s", owner)
            return {"success": False, "blocked": True, "message": denied}

        recipients, invalid_target = await self._resolve_notify_targets(args, actor)
        if invalid_target is not None:
            return invalid_target

        # 「发到手机」必须先确认真的有一台设备可收：否则回「已提交」而实际什么都没送达，用户会在手机上空等（参考实现在这里也是明确失败）。
        if recipients:
            device_error = self._push_device_error(notification, recipients)
            if device_error is not None:
                return device_error
            # 个人推送不走外部群发通道（邮件 / 企微）：用户说的是「发到我手机上」。模型显式给的渠道仍被尊重，只把群发类剔掉。
            channels = [item for item in (channels or DEFAULT_PERSONAL_CHANNELS) if item in PERSONAL_CHANNELS]

        opts = _notify_opts(title, channels, args.get("bypass_dnd"))
        if recipients:
            opts["targetUserIds"] = recipients
        try:
            result = await notification.notify(level, message, NOTIFY_SOURCE, None, opts)
        except Exception as exc:  # pragma: no cover - 通知服务自身防御
            logger.warning("管家发消息失败: %s", exc)
            return {"success": False, "error": f"消息发送失败：{exc}"}

        self._notify_limiter.record(owner)
        return _notify_response(result, title)

    async def _write_intercom_audit(
        self,
        *,
        origin_voice_device_id: str | None,
        origin_member_id: str | None,
        origin_channel: str,
        target_scope: str,
        target_summary: str | None,
        outcome: str,
        message: str,
        resolved_device_ids: list[str] | None = None,
    ) -> None:
        """写入跨房传话审计；任何失败只 warn，不影响工具结果。"""
        session_factory = self._session_factory
        if session_factory is None:
            return

        def _write() -> None:
            from ....platform.database.models import SpeakerIntercomAudit

            with session_factory() as session:
                session.add(
                    SpeakerIntercomAudit(
                        origin_voice_device_id=origin_voice_device_id,
                        origin_member_id=origin_member_id,
                        origin_channel=origin_channel,
                        target_scope=target_scope,
                        target_summary=target_summary,
                        resolved_device_ids=(
                            json.dumps(resolved_device_ids, ensure_ascii=False)
                            if resolved_device_ids
                            else None
                        ),
                        outcome=outcome,
                        text_digest=intercom_text_digest(message),
                    )
                )
                session.commit()

        try:
            await asyncio.to_thread(_write)
        except Exception as exc:
            logger.warning("Failed to write SpeakerIntercomAudit: %s", exc)

    async def _check_app_intercom_permission(self, actor: Any) -> tuple[bool, str, str | None]:
        """App/网页来源的广播权限：返回 ``(allowed, message, senderName)``。"""
        user_id = str(getattr(actor, "user_id", "") or "").strip()
        if user_id and self._session_factory is not None:
            def _load() -> Any:
                from ....platform.database.models import User

                with self._session_factory() as session:
                    return session.get(User, user_id)

            user = await asyncio.to_thread(_load)
            if user is None:
                return False, "当前账号已停用，无法发起广播。", None
            sender_name = str(getattr(user, "display_name", None) or getattr(user, "username", None) or "").strip() or None
            if not bool(getattr(user, "is_active", True)):
                return False, "当前账号已停用，无法发起广播。", sender_name
            if str(getattr(user, "role", "") or "ADMIN").upper() == "ADMIN":
                return True, "", sender_name
            if getattr(user, "allow_app_intercom", True) is False:
                return (
                    False,
                    "当前账号未获得 App/网页音箱广播权限，请联系管理员在家庭成员设置中开启。",
                    sender_name,
                )
            return True, "", sender_name
        role = str(getattr(actor, "role", "") or "").upper()
        if not user_id and role and role != "ADMIN":
            return False, "无法确认当前成员身份，无法向家中音箱发起广播。", None
        return True, "", None

    async def _load_area_list(self) -> list[dict[str, str]]:
        area_service = self._area_service
        if area_service is None:
            return []
        try:
            rows = await area_service.find_all()
        except Exception:
            return []
        out: list[dict[str, str]] = []
        for row in rows or []:
            if isinstance(row, dict):
                area_id = str(row.get("id") or row.get("area_id") or "").strip()
                name = str(row.get("name") or "").strip()
            else:
                area_id = str(getattr(row, "id", None) or getattr(row, "area_id", None) or "").strip()
                name = str(getattr(row, "name", None) or "").strip()
            if area_id and name:
                out.append({"area_id": area_id, "name": name})
        return out

    def _intercom_allowed(self, key: str) -> bool:
        limiter = self._intercom_limiter
        if limiter is None:
            limiter = _IntercomRateLimiter()
            self._intercom_limiter = limiter
        return limiter.allow(key)

    async def _send_intercom_fallback(self, *, title: str, body: str, user_ids: list[str], idempotency_key: str | None = None) -> None:
        """语音音箱未送达时的个人手机降级（仅非共享设备）。"""
        notification = self._notification
        if notification is None or not user_ids:
            return
        opts: dict[str, Any] = {"targetUserIds": user_ids, "title": title}
        if idempotency_key:
            opts["idempotencyKey"] = idempotency_key
        try:
            await notification.notify("info", body, "agent-intercom", None, opts)
        except Exception as exc:
            logger.warning("传话手机降级推送失败: %s", exc)

    async def _announce_to_speakers(self, args: dict[str, Any], actor: Any = None) -> dict[str, Any]:
        """室内/远程音箱传话：并发播报到语音音箱与 HA 媒体音箱，失败按非共享设备降级手机推送。"""
        from ..intercom_i18n import get_speaker_announce_i18n

        raw_source = args.get("message")
        raw_message = _CONTROL_CHARS.sub("", raw_source).strip() if isinstance(raw_source, str) else ""
        if not raw_message:
            return {"success": False, "message": "传话内容不能为空。"}
        if len(raw_message) > MAX_INTERCOM_LENGTH:
            return {
                "success": False,
                "message": f"传话内容过长（{len(raw_message)} 字），请精简到 {MAX_INTERCOM_LENGTH} 字以内。",
            }
        raw_scope = args.get("target_scope")
        target_scope = raw_scope if raw_scope in ("room", "member", "all") else "others"
        raw_target_room = args.get("target_room")
        target_room = raw_target_room.strip() if isinstance(raw_target_room, str) else ""
        raw_target_member = args.get("target_member")
        target_member = raw_target_member.strip() if isinstance(raw_target_member, str) else ""
        confirm_quiet = args.get("confirm_quiet_hours") is True
        origin_channel = str(getattr(actor, "channel", "") or "").strip() or "web"
        origin_voice_device_id = (
            str(getattr(actor, "voice_device_id", "") or "").strip() or None
            if origin_channel == "voice"
            else None
        )
        voice_devices = self._voice_devices
        voice_gateway = self._voice_gateway
        ha_announce = self._ha_media_announce
        if (voice_devices is None or voice_gateway is None) and ha_announce is None:
            return {"success": False, "message": "音箱传话服务当前未就绪。"}
        target_summary = target_room or target_member or target_scope
        origin_member_id = str(getattr(actor, "user_id", "") or "").strip() or None

        app_sender_name: str | None = None
        if origin_channel == "voice":
            grant_id = str(getattr(actor, "voice_grant_id", "") or "").strip()
            if not grant_id or voice_devices is None:
                return {
                    "success": False,
                    "blocked": True,
                    "message": "无法确认当前音箱身份，无法发起传话。",
                }
            try:
                await asyncio.to_thread(voice_devices.require_intercom_permission, grant_id)
            except Exception as exc:
                await self._write_intercom_audit(
                    origin_voice_device_id=origin_voice_device_id,
                    origin_member_id=origin_member_id,
                    origin_channel=origin_channel,
                    target_scope=target_scope,
                    target_summary=target_summary,
                    outcome="denied",
                    message=raw_message,
                )
                return {
                    "success": False,
                    "blocked": True,
                    "message": str(getattr(exc, "message", None) or exc or "这台音箱未获得跨房传话的权限。"),
                }
        else:
            allowed, denied_message, app_sender_name = await self._check_app_intercom_permission(actor)
            if not allowed:
                await self._write_intercom_audit(
                    origin_voice_device_id=origin_voice_device_id,
                    origin_member_id=origin_member_id,
                    origin_channel=origin_channel,
                    target_scope=target_scope,
                    target_summary=target_summary,
                    outcome="denied",
                    message=raw_message,
                )
                return {"success": False, "blocked": True, "message": denied_message}

        rate_key = origin_voice_device_id or origin_member_id or origin_channel
        if not self._intercom_allowed(rate_key):
            return {
                "success": False,
                "rateLimited": True,
                "message": "传话有点太频繁啦，请稍后再试。",
            }

        areas = await self._load_area_list()
        origin_label: str | None = None
        origin_area_id: str | None = None
        origin_room_name: str | None = None
        grant_id = str(getattr(actor, "voice_grant_id", "") or "").strip()
        if grant_id and voice_devices is not None:
            try:
                origin_grant = await asyncio.to_thread(voice_devices.find_active_grant_by_id, grant_id)
            except Exception:
                origin_grant = None
            if origin_grant:
                origin_area_id = origin_grant.get("areaId")
                matched_area = (
                    next((a["name"] for a in areas if a["area_id"] == origin_area_id), None)
                    if origin_area_id
                    else None
                )
                origin_room_name = matched_area or origin_grant.get("roomLabel") or None
                origin_label = origin_room_name
        elif origin_channel != "voice" and app_sender_name:
            origin_label = app_sender_name

        voice_scope = "others" if target_scope == "all" else target_scope
        resolution: dict[str, Any]
        if voice_devices is not None:
            try:
                resolution = await asyncio.to_thread(
                    voice_devices.resolve_announce_targets,
                    {
                        "originVoiceDeviceId": origin_voice_device_id,
                        "targetScope": voice_scope,
                        "targetRoom": target_room or None,
                        "targetMember": target_member or None,
                        "areas": areas,
                    },
                )
            except Exception as exc:
                resolution = {"status": "not_found", "reason": str(getattr(exc, "message", None) or exc)}
        else:
            resolution = {"status": "not_found", "reason": "未找到可用的语音音箱。"}
        ha_targets: list[dict[str, Any]] = []
        if ha_announce is not None:
            try:
                ha_targets = await ha_announce.resolve_targets(
                    {
                        "targetScope": target_scope,
                        "targetRoom": target_room or None,
                        "originAreaId": origin_area_id,
                        "originRoomName": origin_room_name,
                        "areas": areas,
                    }
                )
            except Exception as exc:
                logger.warning("解析 HA 广播目标失败: %s", exc)
                ha_targets = []
        if resolution.get("status") == "ambiguous":
            return {
                "success": False,
                "needsConfirmation": True,
                "candidates": resolution.get("candidates") or [],
                "message": resolution.get("reason") or "匹配到多位成员，请确认要通知哪一位？",
            }
        if resolution.get("status") != "ok" and not ha_targets:
            reason = str(resolution.get("reason") or "未找到可接收传话的音箱。")
            await self._write_intercom_audit(
                origin_voice_device_id=origin_voice_device_id,
                origin_member_id=origin_member_id,
                origin_channel=origin_channel,
                target_scope=target_scope,
                target_summary=target_summary,
                outcome="not_found",
                message=raw_message,
            )
            return {"success": False, "message": reason}

        targets = list(resolution.get("targets") or []) if resolution.get("status") == "ok" else []
        if target_scope != "member" and is_beijing_quiet_hours() and not confirm_quiet:
            muted_ids = [
                str(t.get("voiceDeviceId") or "") for t in targets if t.get("quietHoursMuted")
            ] + [str(t.get("entityId") or "") for t in ha_targets if t.get("quietHoursMuted")]
            targets = [t for t in targets if not t.get("quietHoursMuted")]
            ha_targets = [t for t in ha_targets if not t.get("quietHoursMuted")]
            if not targets and not ha_targets:
                await self._write_intercom_audit(
                    origin_voice_device_id=origin_voice_device_id,
                    origin_member_id=origin_member_id,
                    origin_channel=origin_channel,
                    target_scope=target_scope,
                    target_summary=target_room or target_scope,
                    resolved_device_ids=[item for item in muted_ids if item],
                    outcome="dnd_filtered",
                    message=raw_message,
                )
                return {
                    "success": False,
                    "needsConfirmation": True,
                    "message": "现在是夜间免打扰时段，目标音箱都开启了夜间勿扰。请确认是否仍要播报？",
                }

        i18n = get_speaker_announce_i18n("zh-CN")
        prefix = i18n.intercom_prefix(origin_label)
        area_names = {a["area_id"]: a["name"] for a in areas}

        def label_of(target: dict[str, Any]) -> str:
            area_name = area_names.get(str(target.get("areaId") or "")) if target.get("areaId") else None
            if area_name:
                return area_name
            if target.get("roomLabel"):
                return str(target["roomLabel"])
            if target.get("isSharedDevice"):
                return "公共音箱"
            return f"{target.get('memberDisplayName') or '成员'}的音箱"

        target_ids = [str(t.get("voiceDeviceId") or "") for t in targets]
        all_resolved_ids = target_ids + [str(t.get("entityId") or "") for t in ha_targets]
        delivered_ids: set[str] = set()
        busy_ids: set[str] = set()
        offline_ids: set[str] = set()
        failed_ids: set[str] = set()
        ha_delivered_labels: list[str] = []
        ha_unreachable_labels: list[str] = []

        async def run_voice_channel() -> None:
            if not targets:
                return
            active_gateway = None
            if voice_gateway is not None:
                try:
                    active_gateway = voice_gateway.active()
                except Exception:
                    active_gateway = None
            if active_gateway is None:
                for item_id in target_ids:
                    offline_ids.add(item_id)
                return
            try:
                assert voice_gateway is not None
                outcome = await voice_gateway.announce_and_wait(
                    {
                        "gatewayId": active_gateway.id if hasattr(active_gateway, "id") else active_gateway.get("id"),
                        "purpose": "intercom",
                        "targetDeviceIds": target_ids,
                        "text": raw_message,
                        "prefix": prefix,
                        "earcon": "intercom",
                        "priority": "normal",
                        "expectReply": False,
                        "lang": i18n.wire_lang,
                        "ttlMs": 30_000,
                    }
                )
            except Exception as exc:
                logger.warning("语音音箱传话失败: %s", exc)
                outcome = {"delivered": [], "busy": [], "offline": [], "failed": target_ids}
            if not isinstance(outcome, dict):
                outcome = {}
            delivered_ids.update(str(x) for x in outcome.get("delivered") or [])
            busy_ids.update(str(x) for x in outcome.get("busy") or [])
            offline_ids.update(str(x) for x in outcome.get("offline") or [])
            failed_ids.update(str(x) for x in outcome.get("failed") or [])
            if outcome.get("timedOut"):
                for item_id in target_ids:
                    if (
                        item_id not in delivered_ids
                        and item_id not in busy_ids
                        and item_id not in offline_ids
                    ):
                        failed_ids.add(item_id)

        async def run_ha_channel() -> None:
            if not ha_targets or ha_announce is None:
                return
            result = await ha_announce.broadcast(
                {"targets": ha_targets, "text": raw_message, "prefix": prefix}
            )
            delivered_set = {str(x) for x in (result.get("delivered") or [])}
            offline_set = {str(x) for x in (result.get("offline") or [])}
            for target in ha_targets:
                entity_id = str(target.get("entityId") or "")
                label = str(target.get("label") or entity_id)
                if entity_id in delivered_set:
                    ha_delivered_labels.append(label)
                elif entity_id in offline_set:
                    offline_ids.add(entity_id)
                    ha_unreachable_labels.append(label)
                else:
                    failed_ids.add(entity_id)
                    ha_unreachable_labels.append(label)

        await asyncio.gather(run_voice_channel(), run_ha_channel())

        delivered_labels = list(ha_delivered_labels)
        fallback_member_names: list[str] = []
        unreachable_shared_labels = list(ha_unreachable_labels)
        busy_labels: list[str] = []
        for target in targets:
            device_id = str(target.get("voiceDeviceId") or "")
            label = label_of(target)
            if device_id in delivered_ids:
                delivered_labels.append(label)
                continue
            if device_id in busy_ids:
                busy_labels.append(label)
            if device_id in offline_ids or device_id in failed_ids or device_id in busy_ids:
                if not target.get("isSharedDevice"):
                    await self._send_intercom_fallback(
                        title=prefix,
                        body=raw_message,
                        user_ids=[str(target.get("memberId") or "")],
                        idempotency_key=f"intercom_{device_id}_{int(time.time() * 1000)}",
                    )
                    fallback_member_names.append(str(target.get("memberDisplayName") or ""))
                else:
                    unreachable_shared_labels.append(label)

        if delivered_labels:
            overall_outcome = (
                "partial" if (fallback_member_names or unreachable_shared_labels) else "delivered"
            )
        elif offline_ids:
            overall_outcome = "offline"
        elif busy_ids:
            overall_outcome = "busy"
        else:
            overall_outcome = "failed"
        await self._write_intercom_audit(
            origin_voice_device_id=origin_voice_device_id,
            origin_member_id=origin_member_id,
            origin_channel=origin_channel,
            target_scope=target_scope,
            target_summary=target_summary,
            resolved_device_ids=all_resolved_ids,
            outcome=overall_outcome,
            message=raw_message,
        )
        parts: list[str] = []
        if delivered_labels:
            parts.append(f"已向{'、'.join(delivered_labels)}播报")
        unique_fallback = list(dict.fromkeys(name for name in fallback_member_names if name))
        if unique_fallback:
            parts.append(f"{'、'.join(unique_fallback)}的音箱未送达，已推送到本人手机")
        if unreachable_shared_labels:
            parts.append(f"{'、'.join(unreachable_shared_labels)}当前离线未送达")
        if not parts and busy_labels:
            parts.append(f"{'、'.join(busy_labels)}正忙，未能播报")
        return {
            "success": bool(delivered_labels or unique_fallback),
            "delivered": delivered_labels,
            "fallbackMembers": unique_fallback,
            "unreachableShared": unreachable_shared_labels,
            "message": "；".join(parts) or "暂时没有送达任何音箱。",
        }

    async def _resolve_notify_targets(
        self, args: dict[str, Any], actor: Any
    ) -> tuple[list[str] | None, dict[str, Any] | None]:
        """解析「发到手机」的收件人。

        返回 ``(userIds, error)``：``error`` 非空时直接作为工具结果返回（明确告知原因，
        而不是静默降级成广播）。

        语义（与参考一致）：

        - ``target_scope=all``：全屋广播，管理员才能用；不返回 userIds（走全局设备）。
        - ``target_scope=self`` + 点名：按显示名 / 用户名精确匹配，再退到包含匹配；
          0 命中或多命中都要报错，让用户自己说清楚。
        - ``target_scope=self`` + 未点名：语音来源取该音箱的默认接收人；否则是发言人本人。
        """
        scope = str(args.get("target_scope") or "self").strip().lower()
        if scope == "all":
            if str(getattr(actor, "role", "") or "ADMIN").upper() != "ADMIN":
                return None, {"success": False, "blocked": True, "message": "权限不足：仅管理员可向全屋广播。"}
            return None, None
        voice_devices = getattr(self, "_voice_devices", None)
        if voice_devices is None:
            return None, None
        recipient = _s(args.get("target_recipient")).strip()
        if recipient:
            matched, error = voice_devices.find_member_by_name(recipient)
            if error is not None or matched is None:
                return None, {"success": False, "message": error or "未找到指定成员。"}
            return [str(matched["id"])], None
        grant_id = str(getattr(actor, "voice_grant_id", "") or "")
        if grant_id:
            resolved = voice_devices.resolve_notify_recipients(grant_id, getattr(actor, "user_id", None))
            if not resolved.get("userIds"):
                return None, {
                    "success": False,
                    "message": "当前音箱尚未配置默认推送接收人，请管理员在「设置 → 语音」为该音箱勾选，或在语音中直接说明发送给哪位成员。",
                }
            return list(resolved["userIds"]), None
        return None, None

    def _notify_allowed(self, owner: str) -> str | None:
        """频控闸门：懒建限流器（精简装配可能跳过 __init__）。"""
        limiter = self._notify_limiter
        if limiter is None:
            limiter = _NotifyRateLimiter()
            self._notify_limiter = limiter
        return limiter.check(owner)

    @staticmethod
    def _push_device_error(notification: Any, user_ids: list[str]) -> dict[str, Any] | None:
        """目标账号没有任何推送设备时给出明确失败；无法判断时放行（``-1``）。"""
        counter = getattr(notification, "push_device_count", None)
        if not callable(counter):
            return None
        try:
            raw_count = counter(user_ids)
        except Exception as exc:  # pragma: no cover - 通道自身防御
            logger.debug("读取推送设备数失败，跳过检查: %s", exc)
            return None
        # ``counter`` 取自 getattr，静态类型只看到 ``object`` 返回；按契约只认整数，其它类型一律当成「无法判断」放行，不把消息拦掉。
        if not isinstance(raw_count, int):
            return None
        count = raw_count
        if count < 0 or count > 0:
            return None
        return {
            "success": False,
            "message": "目标账号还没有绑定推送设备：请在手机浏览器打开 HomeOS 并在「通知」里允许推送后再试。",
        }


def _notify_channels(raw: Any) -> tuple[list[str] | None, str | None]:
    """校验模型传入的渠道子集；空数组语义是「通知中心默认通道」。"""
    if not isinstance(raw, list):
        return None, None
    picked = [str(item).strip().lower() for item in raw if str(item).strip()]
    invalid = [item for item in picked if item not in ALLOWED_CHANNELS]
    if invalid:
        return None, f"不支持的渠道：{'、'.join(invalid)}。可选：{'、'.join(sorted(ALLOWED_CHANNELS))}。"
    return picked or None, None


def _notify_payload(args: dict[str, Any]) -> tuple[str, str, str, list[str] | None, str | None]:
    """收敛正文 / 标题 / 级别 / 渠道；返回 (level, message, title, channels, error)。"""
    message = _s(args.get("message")).strip()
    if not message:
        return "", "", "", None, "消息内容不能为空"
    # 超长截断而**不**报错：模型收到「太长」只会把同一段话压缩后再发一次，既多一轮推理又常把关键信息压没。参考实现同样截断并回 `truncated` 标记。
    if len(message) > MAX_MESSAGE_CHARS:
        message = message[: MAX_MESSAGE_CHARS - len(TRUNCATED_SUFFIX)] + TRUNCATED_SUFFIX
    title = _s(args.get("title")).strip()[:MAX_TITLE_CHARS]
    level = "warn" if _s(args.get("level")).strip().lower() == "warn" else "info"
    channels, invalid = _notify_channels(args.get("channels"))
    if invalid:
        return "", "", "", None, invalid
    return level, message, title, channels, None


def _notify_opts(title: str, channels: list[str] | None, bypass_dnd: Any) -> dict[str, Any]:
    """按需拼装 notify 选项；免打扰绕过只认严格的布尔 True。"""
    opts: dict[str, Any] = {}
    if title:
        opts["title"] = title
    if channels:
        opts["channels"] = channels
    if bypass_dnd is True:
        opts["bypassDnd"] = True
    return opts


def _notify_response(result: Any, title: str) -> dict[str, Any]:
    """把通知域返回值收敛成工具结果；``None`` 表示被总开关 / 免打扰拦下。"""
    if result is None:
        return {
            "success": False,
            "blocked": True,
            "message": "通知被免打扰或通知总开关拦下了，配置允许后可以再发。",
        }
    delivered = result.get("deliveryChannels") if isinstance(result, dict) else None
    return {
        "success": True,
        "message": "消息已发送。",
        "title": title or None,
        "channels": delivered if isinstance(delivered, list) else [],
    }
