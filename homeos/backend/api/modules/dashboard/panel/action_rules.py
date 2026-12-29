"""2D 控件独立动作规则（上游 ``panel/action_rules.py`` 等价实现）。

独立动作目标只支持有限的实体域与操作集合；参数形态由 :func:`valid_action_data`
严格校验，避免把任意 HA 服务参数写进仪表盘配置。
"""

from __future__ import annotations

import math
import re
from datetime import datetime
from typing import Any

ENTITY_ID = re.compile(r"^[a-z0-9_]+\.[a-z0-9_]+$")
VIRTUAL_ENTITY_ID = re.compile(r"^virtual\.[a-z0-9_]+\.[a-z0-9_]+$")

ACTION_TYPES = frozenset({"toggle", "navigate", "more-info"})
POPUP_SOURCES = frozenset({"custom", "entity", "current"})
TOGGLE_ENTITY_DOMAINS = frozenset(
    {
        "fan",
        "cover",
        "light",
        "button",
        "remote",
        "script",
        "switch",
        "climate",
        "automation",
        "media_player",
        "water_heater",
        "input_boolean",
    }
)


def valid_ha_entity_id(value: Any) -> bool:
    return isinstance(value, str) and bool(ENTITY_ID.fullmatch(value))


def valid_entity_id(value: Any) -> bool:
    if not isinstance(value, str):
        return False
    return valid_ha_entity_id(value) or bool(VIRTUAL_ENTITY_ID.fullmatch(value))


def action_popup_source(action: Any) -> str:
    data = getattr(action, "data", None)
    if isinstance(action, dict):
        data = action.get("data")
    if not isinstance(data, dict):
        data = {}
    source = str(data.get("popupSource", "current"))
    return source if source in POPUP_SOURCES else "current"


INDEPENDENT_OPERATIONS: dict[str, set[str]] = {
    "script": {"turn_on"},
    "scene": {"turn_on"},
    "automation": {"toggle", "trigger", "turn_on", "turn_off"},
    "button": {"press"},
    "input_button": {"press"},
    "switch": {"toggle", "turn_on", "turn_off"},
    "input_boolean": {"toggle", "turn_on", "turn_off"},
    "input_number": {"decrement", "increment", "set_value"},
    "input_select": {"select_next", "select_option", "select_previous"},
    "input_text": {"set_value"},
    "input_datetime": {"set_datetime"},
    "counter": {"reset", "decrement", "increment", "set_value"},
    "timer": {"pause", "start", "cancel", "finish"},
}

ACTION_FIELDS: dict[tuple[str, str], set[str]] = {
    ("automation", "trigger"): {"skip_condition"},
    ("automation", "turn_off"): {"stop_actions"},
    ("input_number", "set_value"): {"value"},
    ("input_select", "select_option"): {"option"},
    ("input_text", "set_value"): {"value"},
    ("input_datetime", "set_datetime"): {"date", "time", "datetime"},
    ("counter", "set_value"): {"value"},
    ("timer", "start"): {"duration"},
}

_DATE_PATTERNS = {
    "date": "%Y-%m-%d",
    "time": "%H:%M:%S",
    "datetime": "%Y-%m-%d %H:%M:%S",
}
_MAX_SAFE_INTEGER = 0x1FFFFFFFFFFFFF


def valid_action_data(domain: str, operation: str, data: Any) -> bool:
    if operation not in INDEPENDENT_OPERATIONS.get(domain, set()):
        return False
    if not isinstance(data, dict):
        return False
    fields = ACTION_FIELDS.get((domain, operation), set())
    if not fields:
        return not data
    if len(data) != 1 or not set(data) <= fields:
        return False
    key, value = next(iter(data.items()))
    if domain == "automation":
        return type(value) is bool
    if domain == "input_number":
        if type(value) is int:
            return abs(value) <= _MAX_SAFE_INTEGER
        if type(value) is float:
            return math.isfinite(value)
        return False
    if domain == "counter":
        return type(value) is int and abs(value) <= _MAX_SAFE_INTEGER
    if domain == "timer":
        return type(value) is int and 0 < value <= 2147483647
    if not isinstance(value, str):
        return False
    if domain == "input_text":
        return len(value) <= 255
    if domain == "input_select":
        return 0 < len(value) <= 255
    if domain == "input_datetime":
        pattern = _DATE_PATTERNS.get(key)
        if pattern is None:
            return False
        try:
            return datetime.strptime(value, pattern).strftime(pattern) == value
        except ValueError:
            return False
    return False
