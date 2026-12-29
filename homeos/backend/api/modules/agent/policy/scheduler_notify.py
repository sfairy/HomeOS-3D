"""计划任务通知文案 / 提醒正文清洗 / 条件态翻译（纯函数，对齐上游 ``cron-utils``）。"""

from __future__ import annotations

import re
from datetime import UTC, datetime, timedelta
from typing import Any

_STRIP_LEADING_RE = re.compile(
    r"^(?:(?:\d+|[一二两三四五六七八九十半]+)\s*(?:分钟|小时|秒|个?钟头|天)(?:以?后|之?后)?|"
    r"明天|后天|今天|今晚|今早|每天|每日|每周[一二三四五六日天]?|"
    r"(?:早上|上午|中午|下午|晚上|凌晨)?\s*\d{1,2}\s*(?:点|时|:)\s*(?:\d{1,2}\s*分?|半)?)\s*",
    re.UNICODE,
)
_STRIP_REMINDER_RE = re.compile(
    r"^(?:请|帮我|给我|记得)?(?:提醒我|提醒主人|通知我|发(?:一条|个)?(?:消息|通知|提醒))?[：:，,\s]*",
    re.UNICODE,
)


def sanitize_notification_title(raw_title: Any) -> str:
    original = str(raw_title or "").strip()
    if not original:
        return ""
    stripped = _STRIP_LEADING_RE.sub("", original)
    stripped = _STRIP_REMINDER_RE.sub("", stripped).strip()
    return stripped if len(stripped) >= 2 else original


def clean_reminder_body(raw_body: Any, raw_title: Any) -> str:
    body = str(raw_body or "").strip()
    if not body:
        return sanitize_notification_title(raw_title)
    clean_title = sanitize_notification_title(raw_title)
    candidates = [
        clean_title,
        str(raw_title or "").strip(),
        "定时提醒",
        "管家提醒",
        "提醒事项",
        "提醒",
    ]
    for prefix in candidates:
        if not prefix:
            continue
        if body.startswith((f"{prefix}：", f"{prefix}:")):
            rest = body[len(prefix) + 1 :].strip()
            if len(rest) >= 4:
                return rest
    return body


def format_condition_entity_name(entity_id: Any, friendly_name: Any = None) -> str:
    if friendly_name is not None and str(friendly_name).strip():
        cleaned = re.sub(r"[(（][^()（）]*[)）]", "", str(friendly_name))
        cleaned = re.sub(r"\s+", " ", cleaned).strip()
        if cleaned:
            return cleaned
    lower = str(entity_id or "").lower()
    if "shu_fang" in lower and any(key in lower for key in ("motion", "occupancy", "presence")):
        return "书房人体传感器"
    if any(key in lower for key in ("motion", "occupancy", "presence")):
        return "人体存在传感器"
    if any(key in lower for key in ("contact", "door", "window")):
        return "门窗传感器"
    return str(entity_id or "")


def format_condition_state_label(
    entity_id: Any, friendly_name: Any, raw_state: Any, lang: str = "zh-CN"
) -> str:
    state = str(raw_state if raw_state is not None else "unknown").strip()
    lower_state = state.lower()
    normalized = str(lang or "zh-CN").lower()
    is_en = normalized.startswith("en")
    is_tw = normalized in ("zh-tw", "zh-hk", "tw")
    if lower_state in ("unknown", "unavailable"):
        return "offline/unknown" if is_en else "離線/未知" if is_tw else "离线/未知"
    combined = f"{entity_id or ''} {friendly_name or ''}".lower()
    is_presence = bool(re.search(r"motion|occupancy|presence|人体|存在|有人|无人|移动|感应", combined))
    is_contact = bool(re.search(r"contact|door|window|门磁|门窗|窗户|房门", combined))
    if is_presence:
        if lower_state == "on" or state == "有人":
            return "occupied" if is_en else "有人"
        if lower_state == "off" or state == "无人":
            return "unoccupied" if is_en else "無人" if is_tw else "无人"
    if is_contact:
        if lower_state == "on" or state in ("打开", "开启"):
            return "open" if is_en else "打開" if is_tw else "打开"
        if lower_state == "off" or state in ("接触", "关闭"):
            return "closed" if is_en else "關閉" if is_tw else "关闭"
    if lower_state == "on":
        return "on" if is_en else "開啟" if is_tw else "开启"
    if lower_state == "off":
        return "off" if is_en else "關閉" if is_tw else "关闭"
    return state


def join_clean_titles(title_or_titles: Any, sep: str = "、") -> str:
    items = title_or_titles if isinstance(title_or_titles, (list, tuple)) else [title_or_titles]
    cleaned: list[str] = []
    for title in items:
        value = sanitize_notification_title(title)
        if value and value not in cleaned:
            cleaned.append(value)
    return sep.join(cleaned) or "计划任务"


def _task_failed_body(reason: Any) -> str:
    return re.sub(r"^执行异常:\s*", "", str(reason or "").strip())


NOTIFICATION_I18N: dict[str, dict[str, Any]] = {
    "zh-CN": {
        "reminderTitle": lambda: "⏰ 定时提醒",
        "delayedPrefix": lambda mins: f"（延迟 {mins} 分钟送达）",
        "taskSuccessTitle": lambda: "✅ 任务已完成",
        "taskSuccessBody": lambda titles: f"已为您执行「{join_clean_titles(titles)}」。",
        "taskFailedTitle": lambda: "⚠️ 任务执行异常",
        "taskFailedBody": lambda titles, reason: (
            f"「{join_clean_titles(titles)}」未能执行成功：{_task_failed_body(reason)}"
        ),
        "taskSkippedTitle": lambda: "ℹ️ 任务未执行",
        "conditionUnmetBody": lambda sensor_name, actual_label, expected_label, titles: (
            f"检测到「{sensor_name}」当前为“{actual_label}”（需满足“{expected_label}”），"
            f"未执行「{join_clean_titles(titles)}」。"
        ),
        "taskMissedBody": lambda titles, mins: (
            f"「{join_clean_titles(titles)}」已超过预定时间 {mins} 分钟，出于安全考虑未补执行。"
        ),
    },
    "zh-TW": {
        "reminderTitle": lambda: "⏰ 定時提醒",
        "delayedPrefix": lambda mins: f"（延遲 {mins} 分鐘送達）",
        "taskSuccessTitle": lambda: "✅ 任務已完成",
        "taskSuccessBody": lambda titles: f"已為您執行「{join_clean_titles(titles)}」。",
        "taskFailedTitle": lambda: "⚠️ 任務執行異常",
        "taskFailedBody": lambda titles, reason: (
            f"「{join_clean_titles(titles)}」未能執行成功：{_task_failed_body(reason)}"
        ),
        "taskSkippedTitle": lambda: "ℹ️ 任務未執行",
        "conditionUnmetBody": lambda sensor_name, actual_label, expected_label, titles: (
            f"檢測到「{sensor_name}」當前為「{actual_label}」（需滿足「{expected_label}」），"
            f"未執行「{join_clean_titles(titles)}」。"
        ),
        "taskMissedBody": lambda titles, mins: (
            f"「{join_clean_titles(titles)}」已超過預定時間 {mins} 分鐘，出於安全考慮未補執行。"
        ),
    },
    "en": {
        "reminderTitle": lambda: "⏰ Reminder",
        "delayedPrefix": lambda mins: f"(Delayed {mins}m) ",
        "taskSuccessTitle": lambda: "✅ Task Completed",
        "taskSuccessBody": lambda titles: f"Completed \"{join_clean_titles(titles, ', ')}\".",
        "taskFailedTitle": lambda: "⚠️ Task Failed",
        "taskFailedBody": lambda titles, reason: (
            f"\"{join_clean_titles(titles, ', ')}\" failed: {_task_failed_body(reason)}"
        ),
        "taskSkippedTitle": lambda: "ℹ️ Task Skipped",
        "conditionUnmetBody": lambda sensor_name, actual_label, expected_label, titles: (
            f"\"{sensor_name}\" is currently \"{actual_label}\" (expected \"{expected_label}\"), "
            f"skipped \"{join_clean_titles(titles, ', ')}\"."
        ),
        "taskMissedBody": lambda titles, mins: (
            f"\"{join_clean_titles(titles, ', ')}\" was overdue by {mins}m and skipped for safety."
        ),
    },
}


def get_notification_i18n(lang: Any = None) -> dict[str, Any]:
    normalized = str(lang or "zh-CN").lower()
    if normalized.startswith("en"):
        return NOTIFICATION_I18N["en"]
    if normalized in ("zh-tw", "zh-hk", "tw"):
        return NOTIFICATION_I18N["zh-TW"]
    return NOTIFICATION_I18N["zh-CN"]


def is_beijing_quiet_hours(now: datetime | None = None) -> bool:
    """北京时间 23:30–07:00 为夜间免打扰时段。"""
    current = now or datetime.now(UTC)
    if current.tzinfo is None:
        current = current.replace(tzinfo=UTC)
    bj = current.astimezone(UTC) + timedelta(hours=8)
    value = bj.hour + bj.minute / 60.0
    return value >= 23.5 or value < 7.0


__all__ = [
    "NOTIFICATION_I18N",
    "clean_reminder_body",
    "format_condition_entity_name",
    "format_condition_state_label",
    "get_notification_i18n",
    "is_beijing_quiet_hours",
    "join_clean_titles",
    "sanitize_notification_title",
]
