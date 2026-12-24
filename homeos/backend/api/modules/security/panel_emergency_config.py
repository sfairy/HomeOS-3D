"""紧急求助配置契约：模式归一化与各模式的执行判定。

纯函数（无 I/O）：读取 ``securityEmergency`` 配置后判定「要不要跑内置动作 /
自定义动作 / 用哪套内置画像 / 用哪个灯池」，供 ``panel_emergency`` 消费。
"""

from __future__ import annotations

from typing import Any

from .config import DEFAULT_SECURITY_EMERGENCY

_EMERGENCY_MODES = ("full_home", "key_areas", "custom", "notify_only")
_EMERGENCY_APPEND_MODES = ("full_home", "key_areas")


def normalize_security_emergency(raw: dict[str, Any] | None) -> dict[str, Any]:
    data = raw if isinstance(raw, dict) else {}
    cfg = {**DEFAULT_SECURITY_EMERGENCY, **data}
    mode = str(cfg.get("mode") or "").strip()
    cfg["mode"] = mode if mode in _EMERGENCY_MODES else DEFAULT_SECURITY_EMERGENCY["mode"]
    append_mode = str(cfg.get("appendMode") or "").strip()
    cfg["appendMode"] = append_mode if append_mode in _EMERGENCY_APPEND_MODES else cfg["mode"]
    cfg["lightPool"] = (
        [item for item in data.get("lightPool", []) if item] if isinstance(data.get("lightPool"), list) else []
    )
    cfg["actions"] = data.get("actions") if isinstance(data.get("actions"), list) else []
    try:
        brightness = int(float(data.get("lightBrightnessPct") or 100))
    except (TypeError, ValueError):  # fmt: skip
        brightness = 100
    cfg["lightBrightnessPct"] = min(100, max(1, brightness))
    return cfg


def resolve_emergency_light_pool(cfg: dict[str, Any], away_light_pool: list[str]) -> list[str]:
    if cfg.get("lightPool"):
        return list(cfg["lightPool"])
    if away_light_pool:
        return list(away_light_pool)
    return []


def should_run_custom_emergency_actions(cfg: dict[str, Any]) -> bool:
    return cfg.get("mode") != "notify_only" and bool(cfg.get("actions"))


def should_run_builtin_emergency(cfg: dict[str, Any]) -> bool:
    if cfg.get("mode") == "notify_only":
        return False
    if cfg.get("mode") in ("full_home", "key_areas"):
        return True
    if cfg.get("mode") == "custom":
        return bool(cfg.get("appendBuiltin"))
    return False


def resolve_builtin_profile(cfg: dict[str, Any]) -> str:
    if cfg.get("mode") == "key_areas":
        return "key_areas"
    if cfg.get("mode") == "full_home":
        return "full_home"
    if cfg.get("mode") == "custom" and cfg.get("appendBuiltin"):
        return "key_areas" if cfg.get("appendMode") == "key_areas" else "full_home"
    return "full_home"


__all__ = [
    "normalize_security_emergency",
    "resolve_builtin_profile",
    "resolve_emergency_light_pool",
    "should_run_builtin_emergency",
    "should_run_custom_emergency_actions",
]