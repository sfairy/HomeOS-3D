"""安防触发识别：哪些实体状态变化值得作为安防告警边沿。

纯判定逻辑（无 I/O 依赖）：
- 入侵触发边沿判定（``is_security_alarm_trigger``）；
- 家电运行状态过滤（``is_security_trigger_candidate``）；
- 危险探测器分类（``classify_hazard_sensor``）与重连基线保护常量。
"""

from __future__ import annotations

import re
from typing import Any

_APPLIANCE_RE = re.compile(
    r"热水器|water_heater|壁挂炉|boiler|燃气灶|灶具|stove|cooktop|range_hood|油烟机|烤箱|oven|"
    r"锅炉|furnace|洗碗|dishwasher|洗衣|washer|dryer|烘干"
)
_DETECTOR_INTENT_RE = re.compile(r"detector|detect|alarm|sensor|leak|泄漏|报警|探测|检测|感应|感测")

#: 「设备自身运行状态」而不是安防探测的实体特征。
_NON_SECURITY_ENTITY_RE = re.compile(
    r"水流|水压|水温|flowstatus|flow_status|water_flow|water_temp|water_pressure|"
    r"冰箱|冷柜|冰柜|refrigerator|refrigerator2|freezer|fridge|"
    r"洗衣机|washing_machine|washer|洗碗机|dishwasher|烤箱|oven|微波炉|microwave|"
    r"热水器|water_heater|壁挂炉|boiler"
)

#: 明确**不是**入侵/危险源探测的 ``binary_sensor.device_class``。其余未知值一律放行（老集成常见缺 device_class，用白名单会静默废掉正常门磁）。
_NON_SECURITY_DEVICE_CLASSES = frozenset(
    {
        "battery",
        "battery_charging",
        "plug",
        "power",
        "running",
        "connectivity",
        "update",
    }
)

#: 重连保护窗口（秒）。HA 断线重连 / 重启后会把当前状态重新补发一遍，其中``unavailable → on`` 只是「又读到了这个值」，并不是刚刚发生的触发；窗口内这类过渡按基线处理，避免重连瞬间凭空多出几条安防告警。
RECONNECT_BASELINE_WARMUP_SECONDS = 30.0

#: 不携带判定含义的过渡态：断连、实体重载、集成未就绪时都会出现。
TRANSIENT_STATES = frozenset({"unavailable", "unknown", "none", ""})


def is_transient_state(state: Any) -> bool:
    """状态是否是过渡态（unavailable / unknown / 空），不能作为触发边沿的起点。"""
    return str(state or "").strip().lower() in TRANSIENT_STATES


def is_security_trigger_candidate(entity_id: str, attributes: dict[str, Any] | None = None) -> bool:
    """该实体的状态变化是否值得作为安防触发边沿。

    区域里的 ``sensors`` 是用户（或房间自动归组）勾选的列表，历史版本会把
    「燃气热水器 水流状态」「冰箱门」这类实体收进来；光靠前端过滤不够 ——
    已保存的配置仍会告警，所以运行时必须再挡一层。
    """
    attrs = attributes if isinstance(attributes, dict) else {}
    device_class = str(attrs.get("device_class") or "").strip().lower()
    if device_class in _NON_SECURITY_DEVICE_CLASSES:
        return False
    name = str(attrs.get("friendly_name") or "").lower()
    return not _NON_SECURITY_ENTITY_RE.search(f"{entity_id.lower()} {name}")


def classify_hazard_sensor(entity_id: str, attributes: dict[str, Any] | None, state: str) -> str | None:
    """识别危险探测器类型：smoke / gas / leak / None。"""
    if not entity_id.startswith("binary_sensor."):
        return None
    if state != "on":
        return None

    attrs = attributes if isinstance(attributes, dict) else {}
    lowered = entity_id.lower()
    name = str(attrs.get("friendly_name") or "").lower()
    device_class = str(attrs.get("device_class") or "").lower()
    blob = f"{lowered} {name}"

    if _APPLIANCE_RE.search(blob):
        return None
    has_intent = bool(_DETECTOR_INTENT_RE.search(blob))

    if device_class == "smoke" or re.search(r"smoke|烟雾|烟感", blob):
        return "smoke"
    if device_class in ("gas", "carbon_monoxide"):
        return "gas"
    if re.search(r"\bco\b|methane|甲烷|天然气|煤气|可燃气|一氧化碳", blob) or (
        re.search(r"gas|燃气", blob) and has_intent
    ):
        return "gas"
    if device_class == "moisture" or (
        re.search(r"leak|moisture|flood|漏水|水浸|浸水", blob)
        and (device_class == "moisture" or has_intent or re.search(r"漏水|水浸|浸水", blob))
    ):
        return "leak"
    return None


def is_security_alarm_trigger(entity_id: str, new_state: str, lock_unlock_in_grace: bool = False) -> bool:
    return (
        (entity_id.startswith("binary_sensor.") and new_state in ("on", "open", "detected"))
        or (entity_id.startswith("sensor.") and new_state in ("on", "open"))
        or (entity_id.startswith("lock.") and new_state == "unlocked" and not lock_unlock_in_grace)
        or (entity_id.startswith("alarm_control_panel.") and new_state == "triggered")
    )


def parse_positive_float(value: Any) -> float | None:
    """解析为有限正数；``on``/``off``/空值/NaN/inf 一律返回 ``None``。"""
    import math

    try:
        parsed = float(value)
    except (TypeError, ValueError):  # fmt: skip
        return None
    if not math.isfinite(parsed) or parsed <= 0:
        return None
    return parsed


__all__ = [
    "RECONNECT_BASELINE_WARMUP_SECONDS",
    "TRANSIENT_STATES",
    "classify_hazard_sensor",
    "is_security_alarm_trigger",
    "is_security_trigger_candidate",
    "is_transient_state",
    "parse_positive_float",
]