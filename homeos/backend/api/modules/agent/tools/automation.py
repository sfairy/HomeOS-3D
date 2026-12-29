"""自动化工具族：计划任务 / 家规 / 时序 / 诊断 / 巡检 / 联网搜索。

与其它工具族的两点差异：

- **会改变系统状态**（创建任务 / 家规）。因此都要求 ``actor``：没有执行身份时不写入，
  避免通过无身份通道（如未绑定用户的 Webhook）给系统留下「将来会自动执行」的动作；
- **不直接控设备**。自动关停 / 定时控设备都由调度器与看门狗在到期时调用
  ``control_device``，权限判定与高危拦截依旧是同一套。
"""

from __future__ import annotations

import asyncio
import inspect
import logging
import re
from typing import Any

from .host import HomeToolsHost, _error_message, _s

logger = logging.getLogger("homeos.agent.tools.automation")

#: 自动化族工具名（宿主 ``execute`` 据此一次性分发）
AUTOMATION_TOOL_NAMES = frozenset(
    {
        "query_device_timeline",
        "run_proactive_patrol",
        "query_system_logs",
        "manage_user_policy",
        "schedule_task",
        "list_scheduled_tasks",
        "cancel_scheduled_task",
        "web_search",
        "automation_discover",
        "automation_draft_create",
        "automation_draft_revise",
        "automation_draft_get",
        "automation_draft_list",
        "automation_draft_apply",
    }
)

MAX_INTERCOM_LENGTH = 80
MAX_REMINDER_LENGTH = 150
_CONTROL_CHARS = re.compile(r"[\x00-\x1f\x7f]")

#: 查询时序 / 诊断的默认与上限
DEFAULT_TIMELINE_ROWS = 20
MAX_TIMELINE_HOURS = 24 * 60
DEFAULT_LOG_ROWS = 20
MAX_LOG_ROWS = 50


def _is_intercom_action(args: dict[str, Any]) -> bool:
    """识别定时传话参数（本项目 ``actionTool/actionArgs`` 模型下的等价形式）。"""
    domain = _s(args.get("domain")).strip()
    service = _s(args.get("service")).strip()
    return (
        (domain == "__aura_intercom__" and service == "announce_to_speakers")
        or domain == "announce"
        or service == "announce_to_speakers"
    )


def _service_data(args: dict[str, Any]) -> dict[str, Any]:
    raw = args.get("service_data")
    return dict(raw) if isinstance(raw, dict) else {}


def _clean_control(raw: Any) -> str:
    return _CONTROL_CHARS.sub("", raw).strip() if isinstance(raw, str) else ""


def _scheduled_action(args: dict[str, Any]) -> tuple[str, dict[str, Any], dict[str, Any], dict[str, Any] | None]:
    """按参数决定计划任务要执行的动作：提醒消息 / 控制设备 / 激活场景 / 切换家庭模式。"""
    scene = _s(args.get("scene")).strip()
    mode = _s(args.get("mode")).strip()
    entity_id = _s(args.get("entity_id")).strip()
    service = _s(args.get("service")).strip()
    message = _s(args.get("message")).strip()
    domain = _s(args.get("domain")).strip()
    service_data = _service_data(args)
    # 定时任务不能携带 critical 优先级（避免模型借此在到点时绕过免打扰 / 触发告警音）。
    for priority_key in ("priority", "_priority"):
        if str(service_data.get(priority_key) or "").strip().lower() == "critical":
            service_data[priority_key] = "normal"
    is_reminder = (
        bool(message)
        or (domain == "__aura_reminder__" and service in ("send_reminder", "send_notification", ""))
        or bool(service_data.get("message") and domain == "__aura_reminder__")
    )
    if _is_intercom_action(args):
        # 传话由 _schedule_task 单独校验；这里不落设备动作
        return "announce_to_speakers", {"message": _clean_control(service_data.get("message"))}, {}, None
    if is_reminder:
        reminder_message = message or _s(service_data.get("message"))
        if not reminder_message:
            return "", {}, {}, {"error": "提醒内容不能为空"}
        return "send_notification", _reminder_action_args(args, reminder_message, service_data), {}, None
    if scene:
        action_args: dict[str, Any] = {"scene": scene}
        if entity_id:
            action_args["entity_id"] = entity_id
        return "activate_scene", action_args, {}, None
    if mode:
        return "activate_home_mode", {"name": mode}, {}, None
    if not entity_id or not service:
        return "", {}, {}, {"error": "需要 message，或 entity_id 与 service，或 scene / mode 之一"}
    return _device_action(args, entity_id, service, service_data)


def _reminder_action_args(
    args: dict[str, Any], message: str, service_data: dict[str, Any] | None = None
) -> dict[str, Any]:
    """提醒动作参数：标题与渠道子集可选，到点绕过免打扰；priority 强制 normal、正文 ≤150 字。"""
    data = service_data if isinstance(service_data, dict) else {}
    clean_message = _s(message).strip()[:MAX_REMINDER_LENGTH]
    action_args: dict[str, Any] = {"message": clean_message, "bypass_dnd": True, "priority": "normal"}
    title = _s(args.get("title") or data.get("title")).strip()
    if title:
        action_args["title"] = title[:120]
    raw_channels = args.get("channels")
    if not isinstance(raw_channels, list):
        raw_channels = data.get("channels")
    if isinstance(raw_channels, list):
        channels = [str(item).strip().lower() for item in raw_channels if str(item).strip()]
        if channels:
            action_args["channels"] = channels
    return action_args


def _device_action(
    args: dict[str, Any],
    entity_id: str,
    service: str,
    service_data: dict[str, Any] | None = None,
) -> tuple[str, dict[str, Any], dict[str, Any], dict[str, Any] | None]:
    """设备控制动作参数 + 前置状态（场景 / 家庭模式没有单实体目标态）。"""
    domain = _s(args.get("domain")).strip() or entity_id.split(".", 1)[0]
    action_args: dict[str, Any] = {"domain": domain, "service": service, "entity_id": entity_id}
    data = service_data if isinstance(service_data, dict) else args.get("service_data")
    if isinstance(data, dict):
        action_args["service_data"] = data
    expected = _s(args.get("expected_state")).strip()
    precondition = {"entityId": entity_id, "expectedState": expected} if expected else {}
    return "control_device", action_args, precondition, None


def _action_label(action_tool: str, action_args: dict[str, Any]) -> str:
    """未指定任务名时的默认名：让人在列表里一眼看出这条任务干什么。"""
    if action_tool == "activate_scene":
        return f"场景 {action_args.get('scene') or action_args.get('entity_id')}"
    if action_tool == "activate_home_mode":
        return f"家庭模式 {action_args.get('name')}"
    if action_tool == "send_notification":
        reminder = _s(action_args.get("message"))
        return f"提醒：{reminder[:20]}"
    if action_tool == "announce_to_speakers":
        message = _s(action_args.get("message"))
        return f"传话：{message[:20]}"
    return f"{action_args.get('entity_id')} {action_args.get('service')}"


def _clamped_int(raw: Any, default: int, minimum: int, maximum: int) -> int:
    """把 LLM 传入的任意值收敛到 ``[minimum, maximum]``；布尔与非法值回退默认。"""
    if isinstance(raw, bool):
        return default
    try:
        value = int(float(raw))
    except (TypeError, ValueError):  # fmt: skip
        logger.debug("工具参数不是数字，回退默认值 %s: %r", default, raw)
        return default
    return max(minimum, min(maximum, value))


class HomeToolsAutomationMixin(HomeToolsHost):
    """计划任务 / 家规 / 时序诊断 / 巡检 / 联网搜索。"""

    async def _automation_dispatch(self, name: str, args: dict[str, Any], actor: Any) -> dict[str, Any]:
        """自动化族统一分发（宿主 ``execute`` 只保留一个分支）。"""
        handlers = {
            "query_device_timeline": lambda: self._query_device_timeline(args, actor),
            "run_proactive_patrol": lambda: self._run_proactive_patrol(args, actor),
            "query_system_logs": lambda: self._query_system_logs(args, actor),
            "manage_user_policy": lambda: self._manage_user_policy(args, actor),
            "schedule_task": lambda: self._schedule_task(args, actor),
            "list_scheduled_tasks": self._list_scheduled_tasks,
            "cancel_scheduled_task": lambda: self._cancel_scheduled_task(args, actor),
            "web_search": lambda: self._web_search(args),
            "automation_discover": lambda: self._automation_discover(args),
            "automation_draft_create": lambda: self._automation_draft_create(args, actor),
            "automation_draft_revise": lambda: self._automation_draft_revise(args, actor),
            "automation_draft_get": lambda: self._automation_draft_get(args, actor),
            "automation_draft_list": lambda: self._automation_draft_list(args, actor),
            "automation_draft_apply": lambda: self._automation_draft_apply(args, actor),
        }
        handler = handlers.get(name)
        if handler is None:
            return {"error": f"未知工具: {name}"}
        return await handler()

    # 通用
    async def _resolve_area(self, raw: str) -> tuple[str, str]:
        """房间名 / ID → ``(area_id, area_name)``；找不到返回空串。"""
        text = _s(raw).strip()
        if not text or self._area_service is None:
            return "", ""
        try:
            summary = await self._area_service.find_one(text)
        except Exception as exc:
            logger.debug("解析房间失败: %s (%s)", text, exc)
            return "", ""
        if summary is None:
            return "", ""
        return str(summary.id or ""), str(summary.name or "")

    @staticmethod
    def _requires_actor(actor: Any) -> dict[str, Any] | None:
        if actor is None:
            return {
                "ok": False,
                "message": "未绑定执行身份，无法创建计划任务或家规。请在通道配置中绑定 HomeOS 用户。",
            }
        return None

    # 时序
    async def _query_device_timeline(self, args: dict[str, Any], actor: Any = None) -> dict[str, Any]:
        timeline = self._timeline
        if timeline is None:
            return {"error": "设备时序未启用"}
        denied = self._read_denied(actor)
        if denied is not None:
            return denied
        entity_id = _s(args.get("entity_id")).strip()
        area_id = _s(args.get("area_id")).strip()
        if area_id and "." not in area_id:
            resolved, _name = await self._resolve_area(area_id)
            area_id = resolved or area_id
        hours = _clamped_int(args.get("hours"), 24, 1, MAX_TIMELINE_HOURS)
        limit = _clamped_int(args.get("limit"), DEFAULT_TIMELINE_ROWS, 1, 100)
        rows = await timeline.query(entity_id=entity_id, area_id=area_id, hours=hours, limit=limit)
        visible = [item for item in rows if self._may_read(str(item.get("entityId") or ""), actor)]
        return {"hours": hours, "count": len(visible), "events": visible}

    # 巡检
    async def _run_proactive_patrol(self, args: dict[str, Any], actor: Any = None) -> dict[str, Any]:
        del args
        watchdog = self._watchdog
        if watchdog is None:
            return {"error": "看门狗未启用"}
        try:
            result = await watchdog.run_once(actor=actor)
        except Exception as exc:
            logger.warning("手动巡检失败: %s", _error_message(exc))
            return {"error": f"巡检暂不可用: {_error_message(exc)}"}
        return result if isinstance(result, dict) else {"ok": True, "result": result}

    # 诊断日志
    async def _query_system_logs(self, args: dict[str, Any], actor: Any = None) -> dict[str, Any]:
        diagnostics = self._diagnostics
        if diagnostics is None:
            return {"error": "诊断日志未启用"}
        denied = self._read_denied(actor)
        if denied is not None:
            return denied
        limit = _clamped_int(args.get("limit"), DEFAULT_LOG_ROWS, 1, MAX_LOG_ROWS)
        items = diagnostics.query(
            level=_s(args.get("level")).strip(),
            kind=_s(args.get("kind")).strip(),
            search=_s(args.get("search")).strip(),
            limit=limit,
            may_read=lambda entity_id: self._may_read(entity_id, actor),
        )
        return {"count": len(items), "logs": items}

    # 家规
    async def _manage_user_policy(self, args: dict[str, Any], actor: Any = None) -> dict[str, Any]:
        policy = self._policy
        if policy is None:
            return {"error": "家规服务未启用"}
        action = _s(args.get("action")).strip().lower() or "list"
        if action == "list":
            return {"rules": await policy.list_rules()}

        guard = self._requires_actor(actor)
        if guard is not None:
            return guard

        if action == "create":
            return await self._create_policy(policy, args, actor)
        rule_id = _s(args.get("rule_id")).strip()
        if not rule_id:
            return {"ok": False, "message": "缺少 rule_id"}
        if action == "delete":
            return await policy.delete_rule(rule_id, actor=actor)
        if action == "toggle":
            return await policy.toggle_rule(rule_id, actor=actor)
        if action == "update":
            return await self._update_policy(policy, rule_id, args, actor)
        return {"ok": False, "message": f"不支持的 action: {action}"}

    async def _create_policy(self, policy: Any, args: dict[str, Any], actor: Any) -> dict[str, Any]:
        area_id, area_name = await self._resolve_area(_s(args.get("area")))
        payload = {
            "name": _s(args.get("name")).strip(),
            "areaId": area_id,
            "areaName": area_name,
            "targetDomains": args.get("domains"),
            "idleMinutes": args.get("idle_minutes"),
            "autoClose": args.get("auto_close") is True,
        }
        if not payload["name"]:
            payload["name"] = f"{area_name or '全屋'}无人空转规则"
        return await policy.create_rule(payload, actor, force_override=args.get("force_override") is True)

    async def _update_policy(
        self, policy: Any, rule_id: str, args: dict[str, Any], actor: Any = None
    ) -> dict[str, Any]:
        """只把显式给出的字段交给更新，未给出的保持原值。"""
        payload: dict[str, Any] = {}
        if _s(args.get("name")).strip():
            payload["name"] = _s(args.get("name")).strip()
        if _s(args.get("area")).strip():
            area_id, area_name = await self._resolve_area(_s(args.get("area")))
            payload["areaId"] = area_id
            payload["areaName"] = area_name
        if args.get("domains") is not None:
            payload["targetDomains"] = args.get("domains")
        if args.get("idle_minutes") is not None:
            payload["idleMinutes"] = args.get("idle_minutes")
        if args.get("auto_close") is not None:
            payload["autoClose"] = args.get("auto_close") is True
        return await policy.update_rule(
            rule_id, payload, force_override=args.get("force_override") is True, actor=actor
        )

    # 计划任务
    def _scheduled_climate_error(self, action_args: dict[str, Any]) -> str | None:
        """计划任务的空调能力校验（复用直控链路那份实现）。

        ``_climate_command_error`` 定义在实体族 mixin 上，这里只在 ``devices`` 动作上调用；
        非 climate / water_heater 域它会直接返回 ``None``，所以无需先判域。
        """
        checker = getattr(self, "_climate_command_error", None)
        if not callable(checker):
            return None
        entity_id = _s(action_args.get("entity_id")).strip()
        service = _s(action_args.get("service")).strip()
        if not entity_id or not service:
            return None
        data = action_args.get("service_data")
        try:
            error = checker(
                entity_id,
                entity_id.split(".", 1)[0],
                service,
                data if isinstance(data, dict) else None,
            )
        except Exception as exc:  # pragma: no cover - 校验器自身异常不该拦住建任务
            logger.debug("计划任务空调能力校验失败: %s", exc)
            return None
        # ``checker`` 取自 getattr，静态类型只能看到 object；按校验器契约只认 str。
        return error if isinstance(error, str) else None

    async def _schedule_task(self, args: dict[str, Any], actor: Any = None) -> dict[str, Any]:
        scheduler = self._scheduler
        if scheduler is None:
            return {"error": "计划任务未启用"}
        guard = self._requires_actor(actor)
        if guard is not None:
            return guard
        is_intercom = _is_intercom_action(args)
        meta = await self._scheduled_meta(args, actor, is_intercom)
        if isinstance(meta, dict) and meta.get("__error__"):
            return meta["__error__"]
        action_tool, action_args, precondition, error = _scheduled_action(args)
        if error is not None:
            return error
        # 与直控链路同一份能力校验：温度越界 / 模式不支持的空调任务建了也执行不了，与其到点才发现（还会被记成一次失败执行），不如在创建时就拒掉。
        if action_tool == "control_device":
            climate_error = self._scheduled_climate_error(action_args)
            if climate_error is not None:
                return {"error": f"能力校验未通过：{climate_error}", "success": False, "blocked": True}
        payload = {
            "name": _s(args.get("name")).strip(),
            "scheduleType": _s(args.get("schedule_type")).strip().upper() or "ONCE",
            "delayMinutes": args.get("delay_minutes"),
            "runAt": args.get("run_at"),
            "time": args.get("time"),
            "cron": args.get("cron"),
            "actionTool": action_tool,
            "actionArgs": action_args,
            "precondition": precondition,
            "meta": meta,
        }
        if not payload["name"]:
            payload["name"] = _action_label(action_tool, action_args)
        return await scheduler.create_task(payload, actor)

    async def _scheduled_meta(self, args: dict[str, Any], actor: Any, is_intercom: bool) -> dict[str, Any]:
        """服务端写入的定时任务元信息（不从模型传入的 meta 采信）。"""
        origin_channel = str(getattr(actor, "channel", "") or "").strip() or "web"
        is_voice = origin_channel == "voice" and bool(getattr(actor, "voice_grant_id", None))
        voice_device_id = str(getattr(actor, "voice_device_id", "") or "").strip() or None
        voice_grant_id = str(getattr(actor, "voice_grant_id", "") or "").strip() or None
        service_data = _service_data(args)
        notify_scope_raw = _s(args.get("target_scope") or service_data.get("notify_scope") or "").strip().upper()
        notify_scope = "ALL" if notify_scope_raw == "ALL" else "SELF"
        role = str(getattr(actor, "role", "") or "ADMIN").upper()
        if notify_scope == "ALL" and role != "ADMIN":
            return {
                "__error__": {
                    "success": False,
                    "blocked": True,
                    "message": "权限不足：全屋广播仅限管理员账号操作。",
                }
            }
        if notify_scope == "SELF" and not str(getattr(actor, "user_id", "") or "").strip() and getattr(actor, "role", None):
            return {
                "__error__": {
                    "success": False,
                    "blocked": True,
                    "message": "此通道没有绑定可接收个人通知的账号。",
                }
            }
        base: dict[str, Any] = {
            "originChannel": origin_channel,
            "notifyScope": notify_scope,
            "excludeChannel": None,
            "excludeChatId": None,
        }
        if is_voice:
            base["originVoiceDeviceId"] = voice_device_id
            base["originVoiceGrantId"] = voice_grant_id
        notify_on_complete = args.get("notify_on_complete")
        if notify_on_complete is None:
            notify_on_complete = service_data.get("notify_on_complete")
        if notify_on_complete is True:
            base["notifyOnComplete"] = True

        if is_intercom:
            if self._voice_devices is None and self._ha_media_announce is None:
                return {"__error__": {"success": False, "message": "音箱传话服务当前未就绪。"}}
            if origin_channel == "voice":
                if not voice_grant_id or self._voice_devices is None:
                    return {
                        "__error__": {
                            "success": False,
                            "blocked": True,
                            "message": "无法确认当前音箱身份，无法设置定时跨房传话。",
                        }
                    }
                try:
                    await asyncio.to_thread(self._voice_devices.require_intercom_permission, voice_grant_id)
                except Exception as exc:
                    return {
                        "__error__": {
                            "success": False,
                            "blocked": True,
                            "message": str(getattr(exc, "message", None) or exc or "这台音箱未获得跨房传话的权限。"),
                        }
                    }
            else:
                allowed, denied_message, _sender = await self._check_app_intercom_permission(actor)
                if not allowed:
                    return {"__error__": {"success": False, "blocked": True, "message": denied_message}}
            raw_msg = service_data.get("message")
            if not isinstance(raw_msg, str) or not raw_msg.strip():
                raw_msg = args.get("title")
            message = _clean_control(raw_msg)
            if not message:
                return {"__error__": {"success": False, "message": "定时传话内容不能为空。"}}
            if len(message) > MAX_INTERCOM_LENGTH:
                return {
                    "__error__": {
                        "success": False,
                        "message": f"传话内容过长（{len(message)} 字），请精简到 {MAX_INTERCOM_LENGTH} 字以内。",
                    }
                }
            raw_scope = str(
                service_data.get("target_scope")
                or service_data.get("intercom_scope")
                or service_data.get("intercomScope")
                or "others"
            ).strip().lower()
            intercom_scope = raw_scope if raw_scope in ("room", "member", "all") else "others"
            raw_room = (
                service_data.get("target_room")
                if service_data.get("target_room") is not None
                else service_data.get("intercom_room")
                if service_data.get("intercom_room") is not None
                else service_data.get("intercomRoom")
            )
            raw_member = (
                service_data.get("target_member")
                if service_data.get("target_member") is not None
                else service_data.get("intercom_member")
                if service_data.get("intercom_member") is not None
                else service_data.get("intercomMember")
            )
            intercom_room = raw_room.strip() if isinstance(raw_room, str) and raw_room.strip() else None
            intercom_member = raw_member.strip() if isinstance(raw_member, str) and raw_member.strip() else None
            areas = await self._load_area_list()
            origin_area_id: str | None = None
            if voice_grant_id and self._voice_devices is not None:
                try:
                    origin_grant = await asyncio.to_thread(self._voice_devices.find_active_grant_by_id, voice_grant_id)
                except Exception:
                    origin_grant = None
                if origin_grant:
                    origin_area_id = origin_grant.get("areaId")
            voice_scope = "others" if intercom_scope == "all" else intercom_scope
            resolution: dict[str, Any]
            if self._voice_devices is not None:
                try:
                    resolution = await asyncio.to_thread(
                        self._voice_devices.resolve_announce_targets,
                        {
                            "originVoiceDeviceId": voice_device_id if is_voice else None,
                            "targetScope": voice_scope,
                            "targetRoom": intercom_room,
                            "targetMember": intercom_member,
                            "areas": areas,
                        },
                    )
                except Exception as exc:
                    resolution = {"status": "not_found", "reason": str(getattr(exc, "message", None) or exc)}
            else:
                resolution = {"status": "not_found", "reason": "未找到可用的语音音箱。"}
            ha_targets: list[dict[str, Any]] = []
            if self._ha_media_announce is not None:
                try:
                    ha_targets = await self._ha_media_announce.resolve_targets(
                        {
                            "targetScope": intercom_scope,
                            "targetRoom": intercom_room,
                            "originAreaId": origin_area_id,
                            "areas": areas,
                        }
                    )
                except Exception as exc:
                    logger.warning("解析 HA 定时传话目标失败: %s", exc)
                    ha_targets = []
            if resolution.get("status") == "ambiguous":
                return {
                    "__error__": {
                        "success": False,
                        "needsConfirmation": True,
                        "candidates": resolution.get("candidates") or [],
                        "message": resolution.get("reason") or "匹配到多位成员，请确认要通知哪一位？",
                    }
                }
            if resolution.get("status") != "ok" and not ha_targets:
                return {
                    "__error__": {
                        "success": False,
                        "message": str(resolution.get("reason") or "未找到可接收传话的音箱。"),
                    }
                }
            return {
                **base,
                "originVoiceDeviceId": voice_device_id if is_voice else base.get("originVoiceDeviceId"),
                "originVoiceGrantId": voice_grant_id if is_voice else base.get("originVoiceGrantId"),
                "intercomScope": intercom_scope,
                "intercomRoom": intercom_room,
                "intercomMember": intercom_member,
                "message": message,
                "priority": "normal",
            }

        # 非传话：识别提醒任务（顶层 message 或 __aura_reminder__）
        domain = _s(args.get("domain")).strip()
        service = _s(args.get("service")).strip()
        is_reminder = bool(_s(args.get("message")).strip()) or (
            domain == "__aura_reminder__" and service in ("send_reminder", "send_notification", "")
        )
        if is_reminder:
            base["priority"] = "normal"
            if origin_channel == "voice" and voice_device_id:
                base["originVoiceDeviceId"] = voice_device_id
                base["speakOnTrigger"] = True
                if voice_grant_id:
                    base["originVoiceGrantId"] = voice_grant_id
            return base
        return base

    async def _list_scheduled_tasks(self) -> dict[str, Any]:
        scheduler = self._scheduler
        if scheduler is None:
            return {"error": "计划任务未启用"}
        return {"tasks": await scheduler.list_tasks()}

    async def _cancel_scheduled_task(self, args: dict[str, Any], actor: Any = None) -> dict[str, Any]:
        # 与创建 / 修改保持一致：删除是一次不可逆的权限操作，未绑定身份的通道不能借LLM 把别人的计划任务删掉。
        guard = self._requires_actor(actor)
        if guard is not None:
            return guard
        scheduler = self._scheduler
        if scheduler is None:
            return {"error": "计划任务未启用"}
        task_id = _s(args.get("task_id")).strip()
        name = _s(args.get("name")).strip()
        if not task_id and name:
            tasks = await scheduler.list_tasks()
            lowered = name.lower()
            match = next(
                (item for item in tasks if lowered in str(item.get("name") or "").lower()),
                None,
            )
            if match is None:
                return {"ok": False, "message": f"没有找到名称包含「{name}」的计划任务"}
            task_id = str(match.get("id") or "")
        if not task_id:
            return {"ok": False, "message": "需要 task_id 或 name"}
        return await scheduler.delete_task(task_id, actor=actor)

    # 联网搜索
    async def _web_search(self, args: dict[str, Any]) -> dict[str, Any]:
        search = self._web_search_service
        if search is None:
            return {"error": "联网搜索未启用"}
        enabled = True
        getter = getattr(self._agent_config, "get_web_search_enabled", None)
        if callable(getter):
            try:
                # 该开关的读取口在不同装配下可能是同步方法，也可能返回可等待对象；无条件 ``await`` 会在同步实现上抛 TypeError 并被下面的 except 吞掉。
                enabled_value = getter()
                enabled = bool(await enabled_value if inspect.isawaitable(enabled_value) else enabled_value)
            except Exception as exc:
                logger.debug("读取联网搜索开关失败，按开启处理: %s", exc)
                enabled = True
        search.set_enabled(enabled)
        count = _clamped_int(args.get("count"), 5, 1, 8)
        # 0 表示只要标题 + 摘要；>0 时对前几条结果额外抓正文（失败不影响整体结果）
        detail = _clamped_int(args.get("detail"), 2, 0, 3)
        result = await search.search(_s(args.get("query")), count, detail)
        if not result.get("ok"):
            return {
                "ok": False,
                "message": result.get("message") or "没有搜索到结果",
                "results": [],
            }
        return {
            "ok": True,
            "provider": result.get("provider"),
            "query": result.get("query"),
            "results": result.get("results") or [],
        }

    # 自动化草案（Phase 1：只预览，不写入 HA）
    async def _automation_discover(self, args: dict[str, Any]) -> dict[str, Any]:
        service = self._automation_drafts
        if service is None:
            return {"error": "自动化草案未启用"}
        sources = args.get("sources")
        wanted = [str(item) for item in sources] if isinstance(sources, list) else None
        return await asyncio.to_thread(service.discover, wanted)

    async def _automation_draft_create(self, args: dict[str, Any], actor: Any) -> dict[str, Any]:
        service = self._automation_drafts
        if service is None:
            return {"error": "自动化草案未启用"}
        spec = args.get("spec") if isinstance(args.get("spec"), dict) else args
        session_key = _s(args.get("sessionKey") or args.get("session_key")).strip() or "default"
        principal = self._draft_principal(actor)
        kind = _s(args.get("utterance_kind") or args.get("utteranceKind")).strip().upper()
        if kind != "AMBIGUOUS":
            kind = "RULE"
        raw_prompt = _s(
            args.get("rawPrompt")
            or args.get("raw_prompt")
            or args.get("intent_text")
            or args.get("intentText")
            or args.get("intentSummary")
        )
        return await asyncio.to_thread(
            service.create_draft,
            spec,
            raw_prompt=raw_prompt,
            session_key=session_key,
            channel=_s(args.get("channel")) or "web",
            principal_id=principal,
            identity_strength="STRONG" if principal else "NONE",
            utterance_kind=kind,
        )

    @staticmethod
    def _draft_principal(actor: Any) -> str | None:
        """执行身份 → 草案归属键（与 ``create_draft`` 写入的口径必须完全一致）。

        ``create_draft`` 存的是 ``actor.user_id or actor.username``；这里若换用别的
        取法，读路径就会把「自己的草案」判成别人的，反而全部拒绝。
        """
        if actor is None:
            return None
        return str(getattr(actor, "user_id", "") or getattr(actor, "username", "") or "") or None

    async def _automation_draft_revise(self, args: dict[str, Any], actor: Any) -> dict[str, Any]:
        service = self._automation_drafts
        if service is None:
            return {"error": "自动化草案未启用"}
        draft_id = _s(args.get("draftId") or args.get("draft_id")).strip()
        if not draft_id:
            return {"error": "缺少 draftId"}
        patch = args.get("patch") if isinstance(args.get("patch"), dict) else {}
        return await asyncio.to_thread(service.revise_draft, draft_id, patch, principal_id=self._draft_principal(actor))

    async def _automation_draft_get(self, args: dict[str, Any], actor: Any = None) -> dict[str, Any]:
        service = self._automation_drafts
        if service is None:
            return {"error": "自动化草案未启用"}
        draft_id = _s(args.get("draftId") or args.get("draft_id")).strip()
        if not draft_id:
            return {"error": "缺少 draftId"}
        payload = await asyncio.to_thread(service.get_draft, draft_id, self._draft_principal(actor))
        return payload or {"error": "草案不存在或已过期"}

    async def _automation_draft_list(self, args: dict[str, Any], actor: Any = None) -> dict[str, Any]:
        """列出待确认草案（用户问「有哪些自动化草案」时用）。"""
        service = self._automation_drafts
        if service is None:
            return {"error": "自动化草案未启用"}
        limit = _clamped_int(args.get("limit"), 10, 1, 50)
        session_key = _s(args.get("sessionKey") or args.get("session_key")).strip() or None
        items = await asyncio.to_thread(service.list_drafts, session_key, limit, self._draft_principal(actor))
        return {
            "count": len(items),
            "items": [
                {
                    "draftId": item.get("draftId"),
                    "status": item.get("status"),
                    "revSeq": item.get("revSeq"),
                    "expiresAt": item.get("expiresAt"),
                    "summary": (item.get("preview") or {}).get("intentSummary"),
                    "targets": [
                        target.get("name") or target.get("entityId")
                        for target in (item.get("preview") or {}).get("targetEntities") or []
                    ],
                }
                for item in items
            ],
        }

    async def _automation_draft_apply(self, args: dict[str, Any], actor: Any) -> dict[str, Any]:
        """把待确认草案落成计划任务（用户显式确认后；到期仍走同一套权限）。"""
        guard = self._requires_actor(actor)
        if guard is not None:
            return guard
        service = self._automation_drafts
        if service is None:
            return {"error": "自动化草案未启用"}
        scheduler = self._scheduler
        if scheduler is None:
            return {"error": "计划任务未启用，无法落地草案"}
        draft_id = _s(args.get("draftId") or args.get("draft_id")).strip()
        if not draft_id:
            return {"error": "缺少 draftId"}
        prepared = await asyncio.to_thread(service.prepare_apply, draft_id, self._draft_principal(actor))
        if not prepared.get("ok"):
            return {"ok": False, "message": prepared.get("message") or "草案不能落地"}
        certain = (prepared.get("conflicts") or {}).get("certain") or []
        acknowledged = args.get("acknowledge_conflicts") is True or args.get("acknowledgeConflicts") is True
        if certain and not acknowledged:
            return {
                "ok": False,
                "needs_confirmation": True,
                "message": f"这份草案与 {len(certain)} 条已有规则存在确定性冲突；确认继续请再说一次「就按这个执行」。",
                "conflicts": certain,
            }
        # 与 HTTP 路由同一套抢占：校验 → 建任务 → 标已应用是 check-then-act，管家重试 / MCP 客户端重发都会各建一条周期任务，同一设备每天被切两次。
        claimed = await asyncio.to_thread(service.claim_for_apply, draft_id)
        if not claimed.get("ok"):
            return {"ok": False, "message": str(claimed.get("message") or "草案正在落地或已落地，请刷新后再试。")}
        result = await scheduler.create_task(prepared["task"], actor)
        if not result.get("ok"):
            # 抢占失败必须退回 READY，否则用户重试永远被「正在落地」挡住。
            await asyncio.to_thread(service.release_claim, draft_id)
            return {"ok": False, "message": str(result.get("message") or "创建计划任务失败")}
        task = result.get("task") or {}
        applied = await asyncio.to_thread(service.mark_applied, draft_id, str(task.get("id") or ""))
        if not applied:
            await asyncio.to_thread(service.release_claim, draft_id)
            return {
                "ok": False,
                "message": "计划任务已创建但草案状态未更新，请刷新后检查计划任务，必要时停用重复项后再试。",
            }
        return {
            "ok": True,
            "draftId": draft_id,
            "taskId": task.get("id"),
            "name": task.get("name"),
            "nextRunAt": task.get("nextRunAt"),
            "draftMarked": True,
            "message": "已按草案创建计划任务；可在「设置 → 自动化与安防」里查看或停用。",
        }


__all__ = ["AUTOMATION_TOOL_NAMES", "HomeToolsAutomationMixin"]
