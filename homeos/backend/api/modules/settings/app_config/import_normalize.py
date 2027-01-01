"""应用配置导入规范化。

备份/导入前剥离未登记分区并修正越界值，避免脏数据阻断校验。
"""

from __future__ import annotations

import logging
import math
from typing import Any

from .constants import REBUILD_DEBOUNCE_MS_MAX, REBUILD_DEBOUNCE_MS_MIN
from .defaults import DEFAULT_APP_CONFIG

logger = logging.getLogger("homeos.app_config.import")

_REBUILD_DEBOUNCE_DEFAULT = DEFAULT_APP_CONFIG["frontend"]["rebuildDebounceMs"]
_SCREENSAVER_DEFAULTS = DEFAULT_APP_CONFIG["screensaver"]
_SCREENSAVER_STYLE_VALUES = {"classic", "simple", "silk", "flip", "arrival"}
_SCREENSAVER_PALETTE_VALUES = {"dusk", "aurora", "dawn", "moon"}
_SCREENSAVER_SCENE_VALUES = {"city", "cabin"}
_SCREENSAVER_MODE_VALUES = {"clock", "weather", "random"}
_SCREENSAVER_BOOL_KEYS = (
    "screensaverEnabled",
    "enableWeatherMode",
    "motion",
    "instantEnter",
    "instantLeave",
    "showBrand",
    "showSeconds",
    "showGregorianDate",
    "showLunar",
    "showWeatherIcon",
    "showWeatherDesc",
    "showWeatherStats",
    "showWeatherMeta",
)
_SCREENSAVER_IDLE_MIN_MS = 10_000
_SCREENSAVER_IDLE_MAX_MS = 3_600_000
_SCREENSAVER_BRIGHTNESS_MIN = 0.3
_SCREENSAVER_BRIGHTNESS_MAX = 1.0

#: 当前 schema 允许的顶层分区。
_KNOWN_APP_CONFIG_SECTIONS = set(DEFAULT_APP_CONFIG.keys())


def _strip_unknown_sections(config: dict[str, Any], changes: list[str]) -> None:
    for key in list(config.keys()):
        if key in _KNOWN_APP_CONFIG_SECTIONS:
            continue
        config.pop(key, None)
        changes.append(f"{key}: 已忽略未知配置分区")


def _normalize_rebuild_debounce_ms(frontend: dict[str, Any], changes: list[str]) -> None:
    if "rebuildDebounceMs" not in frontend:
        return
    raw = frontend["rebuildDebounceMs"]
    if raw is None or raw == "":
        frontend["rebuildDebounceMs"] = _REBUILD_DEBOUNCE_DEFAULT
        changes.append(f"frontend.rebuildDebounceMs: 无效值 {raw!r} → {_REBUILD_DEBOUNCE_DEFAULT}")
        return
    try:
        n = float(raw)
    except (TypeError, ValueError) as exc:
        logger.debug("rebuildDebounceMs 不是数字，回退默认值 %s: %r (%s)", _REBUILD_DEBOUNCE_DEFAULT, raw, exc)
        frontend["rebuildDebounceMs"] = _REBUILD_DEBOUNCE_DEFAULT
        changes.append(f"frontend.rebuildDebounceMs: 无效值 {raw!r} → {_REBUILD_DEBOUNCE_DEFAULT}")
        return
    if math.isnan(n):
        frontend["rebuildDebounceMs"] = _REBUILD_DEBOUNCE_DEFAULT
        changes.append(f"frontend.rebuildDebounceMs: 无效值 {raw!r} → {_REBUILD_DEBOUNCE_DEFAULT}")
        return
    if n < REBUILD_DEBOUNCE_MS_MIN or n > REBUILD_DEBOUNCE_MS_MAX:
        clamped = int(min(REBUILD_DEBOUNCE_MS_MAX, max(REBUILD_DEBOUNCE_MS_MIN, n)))
        frontend["rebuildDebounceMs"] = clamped
        changes.append(
            f"frontend.rebuildDebounceMs: {int(n)} → {clamped}"
            f"（clamp 至 {REBUILD_DEBOUNCE_MS_MIN}–{REBUILD_DEBOUNCE_MS_MAX}）"
        )


def _parse_finite_number(raw: Any) -> float | None:
    if isinstance(raw, bool) or raw is None or raw == "":
        return None
    try:
        value = float(raw)
    except (TypeError, ValueError):
        return None
    return value if math.isfinite(value) else None


def _migrate_screensaver_aliases(config: dict[str, Any], changes: list[str]) -> None:
    """把旧版 ui.screensaver* / screensaver.enabled / idleMinutes 迁到 AppConfig.screensaver。"""
    raw_screensaver = config.get("screensaver")
    screensaver: dict[str, Any]
    if isinstance(raw_screensaver, dict):
        screensaver = raw_screensaver
    else:
        screensaver = {}
        if raw_screensaver is not None:
            changes.append("screensaver: 旧值不是对象，已重建为默认配置")

    ui = config.get("ui")
    if isinstance(ui, dict):
        if "screensaverEnabled" in ui:
            legacy_enabled = ui.pop("screensaverEnabled")
            if "screensaverEnabled" not in screensaver:
                screensaver["screensaverEnabled"] = legacy_enabled
            changes.append("ui.screensaverEnabled: 已迁移至 screensaver.screensaverEnabled")
        if "screensaverIdleMs" in ui:
            legacy_idle = ui.pop("screensaverIdleMs")
            if "screensaverIdleMs" not in screensaver:
                screensaver["screensaverIdleMs"] = legacy_idle
            changes.append("ui.screensaverIdleMs: 已迁移至 screensaver.screensaverIdleMs")

    # 早期可视化屏保原型使用 enabled / idleMinutes / idleMs 字段名。
    if "enabled" in screensaver:
        legacy_enabled = screensaver.pop("enabled")
        if "screensaverEnabled" not in screensaver:
            screensaver["screensaverEnabled"] = legacy_enabled
        changes.append("screensaver.enabled: 已迁移至 screensaver.screensaverEnabled")
    if "idleMinutes" in screensaver:
        minutes = _parse_finite_number(screensaver.pop("idleMinutes"))
        if "screensaverIdleMs" not in screensaver and minutes is not None and minutes > 0:
            screensaver["screensaverIdleMs"] = round(minutes * 60_000)
        changes.append("screensaver.idleMinutes: 已迁移至 screensaver.screensaverIdleMs")
    if "idleMs" in screensaver:
        legacy_idle = screensaver.pop("idleMs")
        if "screensaverIdleMs" not in screensaver:
            screensaver["screensaverIdleMs"] = legacy_idle
        changes.append("screensaver.idleMs: 已迁移至 screensaver.screensaverIdleMs")

    if screensaver or raw_screensaver is not None:
        config["screensaver"] = screensaver


def trim_screensaver_patch(patch: dict[str, Any]) -> None:
    """校验前整理 API 补丁：枚举字符串去首尾空白，空串保留交由校验拒绝。"""
    for key in ("style", "palette", "scene", "defaultMode"):
        value = patch.get(key)
        if isinstance(value, str):
            patch[key] = value.strip()


def normalize_screensaver_section(patch: dict[str, Any] | None, changes: list[str]) -> None:
    """持久化配置归一化：trim 枚举、修正越界数字、布尔值回退默认。"""
    if not isinstance(patch, dict):
        return
    enum_rules: tuple[tuple[str, set[str]], ...] = (
        ("style", _SCREENSAVER_STYLE_VALUES),
        ("palette", _SCREENSAVER_PALETTE_VALUES),
        ("scene", _SCREENSAVER_SCENE_VALUES),
        ("defaultMode", _SCREENSAVER_MODE_VALUES),
    )
    for key, allowed in enum_rules:
        if key not in patch:
            continue
        raw = patch[key]
        default = _SCREENSAVER_DEFAULTS[key]
        text = raw.strip() if isinstance(raw, str) else ""
        if text in allowed:
            if text != raw:
                patch[key] = text
                changes.append(f"screensaver.{key}: 已去除首尾空白")
        else:
            patch[key] = default
            changes.append(f"screensaver.{key}: 无效值 {raw!r} → {default}")

    if "screensaverIdleMs" in patch:
        raw_idle = patch["screensaverIdleMs"]
        idle = _parse_finite_number(raw_idle)
        if idle is None:
            default_idle = _SCREENSAVER_DEFAULTS["screensaverIdleMs"]
            patch["screensaverIdleMs"] = default_idle
            changes.append(f"screensaver.screensaverIdleMs: 无效值 {raw_idle!r} → {default_idle}")
        else:
            clamped = int(min(_SCREENSAVER_IDLE_MAX_MS, max(_SCREENSAVER_IDLE_MIN_MS, round(idle))))
            if clamped != raw_idle:
                patch["screensaverIdleMs"] = clamped
                changes.append(f"screensaver.screensaverIdleMs: {raw_idle!r} → {clamped}")

    if "brightness" in patch:
        raw_brightness = patch["brightness"]
        brightness = _parse_finite_number(raw_brightness)
        if brightness is None:
            default_brightness = _SCREENSAVER_DEFAULTS["brightness"]
            patch["brightness"] = default_brightness
            changes.append(f"screensaver.brightness: 无效值 {raw_brightness!r} → {default_brightness}")
        else:
            clamped = min(_SCREENSAVER_BRIGHTNESS_MAX, max(_SCREENSAVER_BRIGHTNESS_MIN, brightness))
            if clamped != raw_brightness:
                patch["brightness"] = clamped
                changes.append(f"screensaver.brightness: {raw_brightness!r} → {clamped}")

    for key in _SCREENSAVER_BOOL_KEYS:
        if key not in patch:
            continue
        raw_bool = patch[key]
        if isinstance(raw_bool, bool):
            continue
        if isinstance(raw_bool, (int, float)) and raw_bool in (0, 1):
            patch[key] = bool(raw_bool)
            changes.append(f"screensaver.{key}: {raw_bool!r} → {patch[key]}")
        elif isinstance(raw_bool, str) and raw_bool.strip().lower() in {"true", "false"}:
            patch[key] = raw_bool.strip().lower() == "true"
            changes.append(f"screensaver.{key}: {raw_bool!r} → {patch[key]}")
        else:
            default_bool = _SCREENSAVER_DEFAULTS[key]
            patch[key] = default_bool
            changes.append(f"screensaver.{key}: 无效值 {raw_bool!r} → {default_bool}")


def normalize_app_config_for_import(config: dict[str, Any]) -> dict[str, Any]:
    """备份/导入/加载前规范化运行参数；返回 ``{"config", "changes"}``（原地修改 config）。"""
    changes: list[str] = []
    _strip_unknown_sections(config, changes)
    _migrate_screensaver_aliases(config, changes)
    frontend = config.get("frontend")
    if isinstance(frontend, dict):
        _normalize_rebuild_debounce_ms(frontend, changes)
    screensaver = config.get("screensaver")
    if isinstance(screensaver, dict):
        normalize_screensaver_section(screensaver, changes)
    return {"config": config, "changes": changes}


__all__ = [
    "normalize_app_config_for_import",
    "normalize_screensaver_section",
    "trim_screensaver_patch",
]
