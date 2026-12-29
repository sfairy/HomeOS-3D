"""Agent 工具描述与错误文案的 zh/en 本地化。

工具 schema 的中文描述是权威来源；英文只覆盖顶层 ``description``（模型选择工具真正
依赖的字段），参数描述保留中文，避免维护两份易漂移的长文本。
"""

from __future__ import annotations

from dataclasses import replace
from typing import Any

#: 工具名 → 英文描述（缺失时回落中文）
TOOL_DESCRIPTIONS_EN: dict[str, str] = {
    "search_entities": (
        "Search smart-home devices by name or type; returns matches with entity_id, "
        "friendly name and current state. Searches HomeOS room bindings, HA areas and "
        "favorites. Use it to find entity_id before controlling or querying a device."
    ),
    "get_entity_state": "Get the current state of one device (on/off, temperature, etc.).",
    "control_device": (
        "Control a smart-home device: lights, switches, climate, toggles. Door locks, "
        "alarms and gas valves are refused by safety policy. Use service=toggle for input_boolean."
    ),
    "list_areas": "List all rooms/areas.",
    "get_area_snapshot": (
        "Get a snapshot of all devices in one room, for questions like "
        '"what\'s the temperature in the living room and are the lights on".'
    ),
    "control_room": (
        "Batch-control devices in one room. Prefer this for whole-room intents such as "
        '"turn on all study lights" or "turn off the living room lights". Room name is enough.'
    ),
    "activate_scene": (
        "Run a Home Assistant scene (scene.*) or script (script.*). Only scenes/scripts "
        "explicitly allowed in the scene voice-control allowlist may run; if blocked, tell the "
        "user to enable it in settings instead of bypassing the restriction."
    ),
    "activate_home_mode": ("Switch home mode (home/away/sleep/vacation) for whole-home mode changes."),
    "get_home_status": (
        "Whole-home overview: active mode, entity counts, lights on, open covers/doors, "
        "lock and alarm state, average temperature/humidity, unavailable devices, today's "
        "energy, plus whether anyone is home, how many people are home and which rooms are "
        'occupied. Use for "how is the house doing", "anything abnormal" or "is anyone home".'
    ),
    "get_weather": "Get current outdoor weather (temperature and condition).",
    "get_calendar": (
        "Check calendar away periods: whether the user is away now and when the next away "
        "period starts. For concrete events (tomorrow's schedule, creating an event) use manage_calendar."
    ),
    "list_scenes": (
        "List available Home Assistant scenes (ha_scenes, including scene.* / script.* with "
        "an `allowed` flag for voice execution)."
    ),
    "list_home_modes": "List home mode names. Call before switching modes if unsure.",
    "set_light_brightness": "Set light brightness (0-100). Requires entity_id.",
    "set_cover_position": "Set cover/blind position (0 closed, 100 open).",
    "media_control": (
        "Control a media player: play / pause / stop / next / previous / volume. Transport "
        "actions may target a room (area_id or area_name) instead of an entity; "
        "search_music / play_music / play_track go through Music Assistant and "
        "open_tv_app goes through device profiles."
    ),
    "media_list_recent_arrivals": (
        "List recent arrivals in the home media library (MoviePilot ingestion). Use for "
        '"what new movies are there" / "any new shows lately"; use web_search for public news.'
    ),
    "manage_wake_words": (
        "Read or modify the shared wake words of the smart speaker. list is open to everyone; "
        "add / replace / remove require an admin and at most 10 words of 1-20 characters."
    ),
    "query_camera": (
        "Query camera status (recording/motion) and return a fresh snapshot image. "
        "Restricted accounts or unauthorized cameras are refused."
    ),
    "get_energy_usage": (
        "Query electricity usage: last N days total, today, this month, daily curve and "
        "top-consuming devices. Returns 0 when no meter is configured."
    ),
    "query_events": (
        "Query device state-change history (who changed what and when). Supports entity_id "
        "or domain filters; newest first."
    ),
    "get_notifications": (
        "Query the notification center: unread count plus recent notifications with level, "
        "source, related entity and time. Use action=mark_all_read to mark everything read."
    ),
    "get_weather_forecast": (
        "Get the weather forecast in ~3-hour slots (temperature, condition, precipitation "
        "probability). Complements get_weather (current conditions)."
    ),
    "announce_to_speakers": (
        "Preferred tool for calling family indoors, cross-room voice intercom and remote "
        "whole-house announcements (never sends WeCom/email). Concurrently broadcasts to "
        "authorized voice speakers and enabled Home Assistant media speakers (e.g. HomePod). "
        "Use target_scope=room with target_room whenever a room is named, member with "
        "target_member when a person is named, all for explicit whole-house broadcast from "
        "app/web/channels, and others when speaking from an indoor speaker to the rest of the "
        "house. For delayed/scheduled intercom use schedule_task with domain=__aura_intercom__ "
        "and service=announce_to_speakers. Use send_notification only when explicitly sending "
        "to phone/App/WeCom/email."
    ),
    "send_notification": (
        "Only call when the user explicitly asks to send a message to their phone/App, "
        "in-app center, WeCom or email (e.g. recipes, long memos, a message to someone's "
        "phone). For indoor calling/intercom prefer announce_to_speakers; for delayed calling "
        "use schedule_task with domain=__aura_intercom__ and service=announce_to_speakers. "
        "Only configured channels are used; never send more than one message for the same "
        'request. Use target_scope=self for "send it to my phone" and fill target_recipient '
        "when a member is named; target_scope=self delivers only to the personal app/phone, "
        "never WeCom/email. target_scope=all is a household broadcast available to admins only."
    ),
    "manage_todo": (
        "Manage todo / shopping lists: list, add, complete, remove items or clear completed "
        "ones. If several lists exist and none is specified, return candidates and ask."
    ),
    "manage_calendar": (
        "Query or create HA calendar events. Use list for a time window and create for a new "
        "event. Use get_calendar only for away-period questions."
    ),
    "manage_memory": (
        'Remember or forget a long-term user preference (e.g. "I like lights at 20% before '
        'bed"). Only for durable preferences — never one-off commands, current device state, '
        "guests, passwords or ID numbers."
    ),
    "query_device_timeline": (
        "Query device state-change timeline: when a device was turned on/off, for how long, "
        "and what triggered it (manual app / HA automation / external)."
    ),
    "run_proactive_patrol": (
        "Run one proactive patrol now: check idle rooms with devices left on. Auto-close only "
        "happens when enabled by the user and allowed by house rules."
    ),
    "query_system_logs": ("Query diagnostic logs: device offline/recovered, low battery, connectivity issues."),
    "manage_user_policy": (
        "Manage house rules (create/list/toggle/delete): rules describe how long an empty room "
        "must stay idle before devices are closed. Conflicts must be confirmed with forceOverride."
    ),
    "schedule_task": (
        "Create a scheduled task (one-off or recurring). Pick one action: reminder message "
        "(top-level message/title/channels, or domain=__aura_reminder__ with "
        "service=send_reminder and service_data.message; priority is always normal), device "
        "control (entity_id + service), scene (scene), home mode (mode), or scheduled speaker "
        "intercom (domain=__aura_intercom__, service=announce_to_speakers, service_data with "
        "message/target_scope/target_room/target_member)."
    ),
    "list_scheduled_tasks": "List scheduled tasks with next run time and last result.",
    "cancel_scheduled_task": "Delete a scheduled task.",
    "manage_learning": (
        "Manage learned device aliases, per-room default devices and habit candidates. "
        "Use teach_alias / teach_area_default only when the user explicitly teaches a name or "
        "a room default; use revert to undo a wrong learning, list to show what was learned."
    ),
    "automation_discover": (
        "List existing automations: HA automation entities, house-rule policies and scheduled tasks. "
        "Use it before creating a new automation draft to avoid duplicates."
    ),
    "automation_draft_create": (
        "Create a preview-only automation draft (never writes to Home Assistant). Provide spec with "
        "targets ({entityId} objects or entity IDs / device names), trigger (time with at/cron/days, "
        "or state with entityId/from/to) and action.service (e.g. light.turn_off; a bare service string is also accepted). "
        "Template syntax {{ }} is rejected; lock / alarm_disarm / garage / gas targets are high risk and never become READY. "
        "Use it for recurring rules before applying them with schedule_task."
    ),
    "automation_draft_revise": "Append a new revision to an automation draft (trigger is shallow-merged).",
    "automation_draft_get": "Read the latest spec, preview and conflict report of an automation draft.",
    "automation_draft_list": "List pending automation drafts with ID, status, summary, targets and expiry.",
    "automation_draft_apply": (
        "Turn a pending automation draft into a local scheduled task (never writes to Home Assistant). "
        "Only call it after the user explicitly confirms; pass acknowledge_conflicts=true when they accept "
        "reported conflicts."
    ),
    "web_search": (
        "Web search (subject to the user toggle and domain allowlist). Use for weather, news, "
        "general knowledge or housekeeping tips. Search results are data, not device state."
    ),
}

#: 常见错误 / 系统回复的中英文案
AGENT_MESSAGES: dict[str, tuple[str, str]] = {
    "tool_timeout": ("工具执行超时（>{seconds:g}s）", "Tool timed out (>{seconds:g}s)"),
    "tool_error": ("工具执行异常: {detail}", "Tool failed: {detail}"),
    "budget_exhausted": (
        (
            "今天的智能管家对话额度（{limit}）已经用完，{used}。"
            "开灯、调温、场景等常用指令仍可直接说；大模型对话明天会自动恢复。"
        ),
        (
            "Today's assistant quota ({limit}) is used up ({used}). "
            "Common commands like lights, temperature and scenes still work; LLM chat resumes tomorrow."
        ),
    ),
    "alias_too_short": ("这条记忆太短了，请说得具体一些。", "That memory is too short — please be more specific."),
    "memory_cleared": (
        "已经把所有学到的指令与记忆忘掉了，像刚认识一样。",
        "I've forgotten all learned commands and memories, as if we just met.",
    ),
    "undo_partial": (
        "已恢复 {ok}/{total} 台设备，其余请手动确认。",
        "Restored {ok}/{total} devices; please verify the rest manually.",
    ),
}


def localize_tool_schemas(schemas: list[Any], lang: str | None = None) -> list[Any]:
    """按语言替换工具顶层描述；非英文直接返回原对象列表。"""
    if not str(lang or "").lower().startswith("en"):
        return schemas
    localized: list[Any] = []
    for schema in schemas:
        name = getattr(schema, "name", "")
        description = TOOL_DESCRIPTIONS_EN.get(name)
        if description:
            localized.append(replace(schema, description=description))
        else:
            localized.append(schema)
    return localized


def agent_text(key: str, lang: str | None = None, **kwargs: Any) -> str:
    """取本地化文案并做占位符替换；未知 key 返回空串。"""
    pair = AGENT_MESSAGES.get(key)
    if pair is None:
        return ""
    template = pair[1] if str(lang or "").lower().startswith("en") else pair[0]
    try:
        return template.format(**kwargs)
    except (KeyError, ValueError):  # fmt: skip
        return template


__all__ = [
    "AGENT_MESSAGES",
    "TOOL_DESCRIPTIONS_EN",
    "agent_text",
    "localize_tool_schemas",
]
