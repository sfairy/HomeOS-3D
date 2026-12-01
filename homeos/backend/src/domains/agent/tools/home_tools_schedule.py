from __future__ import annotations

import time
from datetime import UTC, datetime, timedelta
from typing import Any

from .home_tools_base import HomeToolsHost
from .home_tools_primitives import _error_message, _or, _s, logger

# ===== home_tools_calendar.py =====
#: 单次查询最长天数（超过按 31 天截断，避免把一年的事件塞进上下文）
MAX_RANGE_DAYS = 31
#: 单次返回事件上限
MAX_EVENTS = 50
#: 标题 / 地点 / 描述长度上限
MAX_SUMMARY_CHARS = 120
MAX_LOCATION_CHARS = 120
MAX_DESCRIPTION_CHARS = 500


def _calendar_entities(state_store: Any) -> list[dict[str, Any]]:
    """从状态快照里取全部 calendar.* 实体。"""
    try:
        entities = state_store.get_all() or []
    except Exception as exc:  # pragma: no cover - 状态库自身防御
        logger.warning("读取日历实体失败: %s", exc)
        return []
    return [
        entity
        for entity in entities
        if isinstance(entity, dict) and str(entity.get("entity_id") or "").startswith("calendar.")
    ]


def _friendly_name(entity: dict[str, Any]) -> str:
    attributes = entity.get("attributes")
    if isinstance(attributes, dict):
        return str(_or(attributes.get("friendly_name"), entity.get("entity_id")))
    return str(entity.get("entity_id") or "")


def _parse_moment(raw: Any) -> datetime | None:
    """解析 ISO / ``YYYY-MM-DD HH:MM``；不带时区按本机时区解释。"""
    text = _s(raw).strip()
    if not text:
        return None
    try:
        # Python 3.10 的 fromisoformat 不认尾缀 Z，显式换成 +00:00（3.11+ 两者都行）
        normalized = text[:-1] + "+00:00" if text.endswith("Z") else text
        moment = datetime.fromisoformat(normalized)
    except ValueError as exc:
        logger.debug("日历时间解析失败: %r", exc)
        return None
    if moment.tzinfo is None:
        moment = moment.astimezone()
    return moment


def _iso(moment: datetime) -> str:
    return moment.astimezone(UTC).strftime("%Y-%m-%dT%H:%M:%SZ")


class HomeToolsCalendarMixin(HomeToolsHost):
    """日历工具族。"""

    async def _manage_calendar(self, args: dict[str, Any], actor: Any = None) -> dict[str, Any]:
        """查询或创建日历事件。"""
        action = _s(args.get("action")).strip().lower() or "list"
        if action not in ("list", "create"):
            return {"error": "action 须为 list 或 create"}

        resolved = self._resolve_calendar_entity(args, actor)
        if resolved.get("error"):
            return resolved
        entity_id = str(resolved["entity_id"])

        if action == "list":
            return await self._list_calendar_events(entity_id, args, actor)
        return await self._create_calendar_event(entity_id, args, actor, resolved.get("name"))

    def _resolve_calendar_entity(self, args: dict[str, Any], actor: Any = None) -> dict[str, Any]:
        """解析目标日历：显式 entity_id 优先，否则要求唯一可读日历。"""
        explicit = _s(args.get("entity_id")).strip()
        if explicit:
            if not explicit.startswith("calendar."):
                return {"error": "entity_id 须为 calendar.*"}
            if not self._may_read(explicit, actor):
                return {"error": f"当前账号无权查看日历 {explicit}"}
            entity = self._state_store.get(explicit)
            if entity is None:
                return {"error": f"未找到日历 {explicit}"}
            return {"entity_id": explicit, "name": _friendly_name(entity)}
        candidates = [
            entity
            for entity in _calendar_entities(self._state_store)
            if self._may_read(str(entity.get("entity_id") or ""), actor)
        ]
        if not candidates:
            return {"error": "家里没有可用的日历（HA 未配置 calendar 实体）"}
        if len(candidates) > 1:
            return {
                "error": "有多个日历，请先确认要操作哪一个",
                "candidates": [
                    {"entity_id": entity.get("entity_id"), "name": _friendly_name(entity)} for entity in candidates[:10]
                ],
            }
        entity = candidates[0]
        return {"entity_id": str(entity.get("entity_id")), "name": _friendly_name(entity)}

    async def _list_calendar_events(self, entity_id: str, args: dict[str, Any], actor: Any = None) -> dict[str, Any]:
        """读取时间窗内的事件（默认现在起 7 天）。"""
        start = _parse_moment(args.get("start")) or datetime.now(UTC)
        end = _parse_moment(args.get("end")) or (start + timedelta(days=7))
        if end <= start:
            return {"error": "end 必须晚于 start"}
        if end - start > timedelta(days=MAX_RANGE_DAYS):
            end = start + timedelta(days=MAX_RANGE_DAYS)
        try:
            result = await self._command_proxy.call_service(
                {
                    "domain": "calendar",
                    "service": "list_events",
                    "entity_id": entity_id,
                    "service_data": {"start": _iso(start), "end": _iso(end)},
                    "return_response": True,
                }
            )
        except Exception as exc:
            logger.warning("查询日历失败: %s", _error_message(exc))
            return {"error": f"查询日历失败: {_error_message(exc, '未知错误')}"}
        if not isinstance(result, dict) or result.get("success") is not True:
            message = _s(result.get("error") or result.get("message")) if isinstance(result, dict) else ""
            return {"error": message or "查询日历失败"}
        events = _extract_calendar_events(result.get("data"))
        return {
            "entity_id": entity_id,
            "start": _iso(start),
            "end": _iso(end),
            "count": len(events),
            "events": events[:MAX_EVENTS],
        }

    async def _create_calendar_event(
        self,
        entity_id: str,
        args: dict[str, Any],
        actor: Any = None,
        name: Any = None,
    ) -> dict[str, Any]:
        """创建事件：按是否全天映射 ``start_date`` / ``start_date_time``。"""
        summary = _s(args.get("summary")).strip()[:MAX_SUMMARY_CHARS]
        if not summary:
            return {"error": "创建事件需要 summary（事件标题）"}
        start = _parse_moment(args.get("start"))
        if start is None:
            return {"error": "创建事件需要合法的 start（ISO 或 YYYY-MM-DD HH:MM）"}
        end = _parse_moment(args.get("end")) or (start + timedelta(hours=1))
        if end <= start:
            return {"error": "end 必须晚于 start"}

        all_day = args.get("all_day") is True
        service_data: dict[str, Any] = {"summary": summary}
        if all_day:
            service_data["start_date"] = start.date().isoformat()
            service_data["end_date"] = end.date().isoformat()
        else:
            service_data["start_date_time"] = start.isoformat()
            service_data["end_date_time"] = end.isoformat()
        location = _s(args.get("location")).strip()[:MAX_LOCATION_CHARS]
        if location:
            service_data["location"] = location
        description = _s(args.get("description")).strip()[:MAX_DESCRIPTION_CHARS]
        if description:
            service_data["description"] = description

        result = await self._control_device(
            {
                "domain": "calendar",
                "service": "create_event",
                "entity_id": entity_id,
                "service_data": service_data,
            },
            actor,
        )
        if isinstance(result, dict):
            result.setdefault("entity_id", entity_id)
            result.setdefault("name", name)
            result.setdefault("summary", summary)
            result.setdefault("start", start.isoformat())
            result.setdefault("end", end.isoformat())
        return result


def _extract_calendar_events(data: Any) -> list[dict[str, Any]]:
    """把 HA 日历返回精简成模型可读的事件列表。"""
    raw: Any = data
    if isinstance(data, dict):
        raw = data.get("events")
        if not isinstance(raw, list):
            for value in data.values():
                if isinstance(value, list):
                    raw = value
                    break
    if not isinstance(raw, list):
        return []
    events: list[dict[str, Any]] = []
    for entry in raw:
        if not isinstance(entry, dict):
            continue
        start = entry.get("start")
        events.append(
            {
                "summary": _s(entry.get("summary")),
                "start": start,
                "end": entry.get("end"),
                "location": entry.get("location"),
                "description": entry.get("description"),
                # 全天事件在 HA 里用 {"date": ...} 表示，定时事件用 {"dateTime": ...}
                "all_day": bool(entry.get("all_day")) or (isinstance(start, dict) and bool(start.get("date"))),
            }
        )
    return events


# ===== home_tools_notify.py =====
#: 管家主动推送的默认来源标识（通知中心按来源分类 / 过滤）
NOTIFY_SOURCE = "agent-notify"

#: 允许模型选择的渠道（与 ``alerts.channels.LAN_NOTIFICATION_CHANNELS`` 对齐的子集）
ALLOWED_CHANNELS = frozenset({"in_app", "socket", "webpush", "wecom", "email"})

#: 「发到手机」允许的渠道：站内（留一条可查的记录）+ 实时 + 手机推送。
#: 邮件 / 企微是**群发**通道：用户说「发到我手机上」时把消息抄送全屋邮箱显然不对。
PERSONAL_CHANNELS = frozenset({"in_app", "socket", "webpush"})
DEFAULT_PERSONAL_CHANNELS = ("in_app", "webpush")

#: 正文上限：与参考实现一致（1500 字）。超长**截断**而不是拒绝 ——
#: 拒绝会逼模型把同一句话改短再发一遍（多一次推理，且常常改丢关键信息）。
#: 通知中心的渠道正文上限也是 1500（``notification.dispatch.MAX_TEXT_CHARS``），两处同源。
MAX_MESSAGE_CHARS = 1500
#: 标题上限（通知中心列表单行展示）。
MAX_TITLE_CHARS = 120
#: 截断标记：与通知域 ``dispatch._TRUNCATED_SUFFIX`` 同一句话。
TRUNCATED_SUFFIX = "…(内容过长，已截断)"

#: 频控：每分钟条数 / 每天条数
RATE_LIMIT_PER_MINUTE = 10
RATE_LIMIT_PER_DAY = 200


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

        # 「发到手机」必须先确认真的有一台设备可收：否则回「已提交」而实际什么都没送达，
        # 用户会在手机上空等（参考实现在这里也是明确失败）。
        if recipients:
            device_error = self._push_device_error(notification, recipients)
            if device_error is not None:
                return device_error
            # 个人推送不走外部群发通道（邮件 / 企微）：用户说的是「发到我手机上」。
            # 模型显式给的渠道仍被尊重，只把群发类剔掉。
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
        # ``counter`` 取自 getattr，静态类型只看到 ``object`` 返回；按契约只认整数，
        # 其它类型一律当成「无法判断」放行，不把消息拦掉。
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
    # 超长截断而**不**报错：模型收到「太长」只会把同一段话压缩后再发一次，
    # 既多一轮推理又常把关键信息压没。参考实现同样截断并回 `truncated` 标记。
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
