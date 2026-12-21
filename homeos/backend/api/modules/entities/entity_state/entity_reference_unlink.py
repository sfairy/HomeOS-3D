"""实体反向引用查询与解绑（对齐 ``state-store/entity-references*.ts``）。"""

from __future__ import annotations

import inspect
import json
import logging
import re
from collections.abc import Callable
from typing import TYPE_CHECKING, Any

from .alert_watch_index import unlink_alert_rule
from .app_config_field_bindings import APP_CONFIG_FIELD_BINDINGS

if TYPE_CHECKING:
    pass

logger = logging.getLogger("homeos.state_store.entity_references")


from .entity_reference_common import (
    EntityReferencesDeps,
    UnlinkResult,
    _as_json_list,
    prune_home_mode_config,
    prune_home_mode_triggers,
    remove_entity_from_json_value,
    safe_parse_json,
)
from .entity_reference_scan import (
    _LAYOUT_SIMPLE_BINDINGS_KEYS,
)


def _fail(message: str) -> UnlinkResult:
    return {"ok": False, "message": message}


def _ok(action: str, message: str | None = None, layout_touched: bool = False) -> UnlinkResult:
    result: UnlinkResult = {"ok": True, "action": action, "layoutTouched": layout_touched}
    if message is not None:
        result["message"] = message
    return result


def _unlink_home_mode(deps: EntityReferencesDeps, mode_id: str, entity_id: str) -> UnlinkResult:
    from ....platform.database.models import HomeMode

    with deps["session_factory"]() as session:
        stored_mode = session.get(HomeMode, mode_id)
        if stored_mode is None:
            return _fail("家庭模式不存在")
        config_parsed = _as_json_list(safe_parse_json(stored_mode.config))
        triggers_parsed = _as_json_list(safe_parse_json(stored_mode.triggers))
    config_next, config_changed = prune_home_mode_config(config_parsed, entity_id)
    triggers_next, triggers_changed = prune_home_mode_triggers(triggers_parsed, entity_id)
    if not config_changed and not triggers_changed:
        return _fail("家庭模式中未找到该实体")

    # 走服务层写库：那边会跑 normalize 校验并刷新触发器绑定。这里处于 executor 线程，所以注入的是**同步**版本（`update_sync`）；刷新绑定由调用方在事件循环里补。
    update_home_mode = deps.get("update_home_mode")
    if update_home_mode is not None:
        try:
            outcome = update_home_mode(mode_id, {"config": config_next, "triggers": triggers_next})
            if inspect.isawaitable(outcome):
                # 兜底：即便构造点没拦住（比如传了 functools.partial(update)），也不能让协程无声消失 —— 关掉它并明确报错。
                close = getattr(outcome, "close", None)
                if callable(close):
                    close()
                raise TypeError("update_home_mode 返回了 awaitable，解绑要求同步写库回调")
        except Exception as exc:
            logger.warning("家庭模式解绑写库失败 mode=%s entity=%s: %s", mode_id, entity_id, exc)
            return _fail("更新家庭模式失败")
        return _ok("filtered", "已从家庭模式动作/触发中移除")

    with deps["session_factory"]() as session:
        stored_mode = session.get(HomeMode, mode_id)
        if stored_mode is not None:
            stored_mode.config = json.dumps(config_next, ensure_ascii=False)
            stored_mode.triggers = json.dumps(triggers_next, ensure_ascii=False)
            session.commit()
    return _ok("filtered", "已从家庭模式动作/触发中移除")


def _unlink_favorite(deps: EntityReferencesDeps, item_id: str, entity_id: str) -> UnlinkResult:
    layout = dict(deps["load_layout"]())
    favorites = layout.get("favoriteEntities")
    favorites = dict(favorites) if isinstance(favorites, dict) else {}
    favorite_domain = item_id[len("favorite:") :] if item_id.startswith("favorite:") else ""
    changed = False
    if favorite_domain and isinstance(favorites.get(favorite_domain), list):
        current_ids = favorites[favorite_domain]
        kept_ids = [referenced_id for referenced_id in current_ids if str(referenced_id) != entity_id]
        if len(kept_ids) != len(current_ids):
            favorites[favorite_domain] = kept_ids
            changed = True
    else:
        for domain, favorite_ids in list(favorites.items()):
            if not isinstance(favorite_ids, list):
                continue
            kept_ids = [referenced_id for referenced_id in favorite_ids if str(referenced_id) != entity_id]
            if len(kept_ids) != len(favorite_ids):
                favorites[domain] = kept_ids
                changed = True
    if not changed:
        return _fail("收藏中未找到该实体")
    layout["favoriteEntities"] = favorites
    deps["save_layout"](layout)
    return _ok("filtered", "已从收藏移除", True)


_WIDGET_INDEX_PATTERN = re.compile(r"widget:(\d+)")


def _strip_targeted_widgets(
    source: list[Any],
    start_index: int,
    item_id: str,
    entity_id: str,
    index_match: re.Match[str] | None,
) -> tuple[list[Any], bool, int]:
    """删除命中 ``item_id`` 的组件（按下标或按 ``id``），返回 ``(保留列表, 是否变更, 下一个累计下标)``。

    ``start_index`` 是跨两个列表（rightPanelWidgets → floatingWidgets）累计的下标，
    由调用方显式传入 / 传出，避免依赖闭包里的 ``nonlocal``。
    """
    kept_widgets: list[Any] = []
    changed = False
    next_index = start_index
    for widget in source:
        current_index = next_index
        next_index += 1
        if not isinstance(widget, dict):
            kept_widgets.append(widget)
            continue
        widget_key = str(widget.get("id") or f"widget:{current_index}")
        targeted = widget_key == item_id or (index_match is not None and current_index == int(index_match.group(1)))
        if not targeted:
            kept_widgets.append(widget)
            continue
        if str(widget.get("id") or "") == entity_id:
            changed = True
            continue
        cleaned_node, node_changed = remove_entity_from_json_value(widget, entity_id)
        if not node_changed:
            kept_widgets.append(widget)
            continue
        changed = True
        kept_widgets.append(cleaned_node)
    return kept_widgets, changed, next_index


def _unlink_layout_widgets(layout: dict[str, Any], item_id: str, entity_id: str) -> bool:
    index_match = _WIDGET_INDEX_PATTERN.fullmatch(item_id)
    changed = False
    next_index = 0
    for layout_key in ("rightPanelWidgets", "floatingWidgets"):
        source = layout.get(layout_key)
        if not isinstance(source, list):
            continue
        kept_widgets, list_changed, next_index = _strip_targeted_widgets(
            list(source), next_index, item_id, entity_id, index_match
        )
        layout[layout_key] = kept_widgets
        changed = changed or list_changed
    return changed


def _unlink_layout_binding(layout: dict[str, Any], item_id: str, entity_id: str) -> bool:
    """HA 绑定：``ha:<字段>`` / ``doorbell:<下标>`` / 单字段引用，其余整块 haConfig 兜底。"""
    ha_config_raw = layout.get("haConfig")
    ha_config = dict(ha_config_raw) if isinstance(ha_config_raw, dict) else {}
    changed = False
    if item_id.startswith("ha:"):
        ha_field_key = item_id[3:]
        if ha_field_key in ha_config:
            cleaned_node, node_changed = remove_entity_from_json_value(ha_config[ha_field_key], entity_id)
            if node_changed:
                ha_config[ha_field_key] = cleaned_node
                changed = True
    elif item_id.startswith("doorbell:"):
        doorbell_index_raw = item_id[len("doorbell:") :]
        doorbells_raw = ha_config.get("doorbells")
        doorbells: list[Any] = list(doorbells_raw) if isinstance(doorbells_raw, list) else []
        if doorbell_index_raw.isdigit() and 0 <= int(doorbell_index_raw) < len(doorbells):
            doorbell_index = int(doorbell_index_raw)
            cleaned_node, node_changed = remove_entity_from_json_value(doorbells[doorbell_index], entity_id)
            if node_changed:
                doorbells[doorbell_index] = cleaned_node
                ha_config["doorbells"] = doorbells
                changed = True
    elif item_id in _LAYOUT_SIMPLE_BINDINGS_KEYS:
        cleaned_node, node_changed = remove_entity_from_json_value(layout.get(item_id), entity_id)
        if node_changed:
            layout[item_id] = cleaned_node
            changed = True
    else:
        cleaned_node, node_changed = remove_entity_from_json_value(ha_config, entity_id)
        if node_changed and isinstance(cleaned_node, dict):
            ha_config = cleaned_node
            changed = True
    layout["haConfig"] = ha_config
    return changed


def _unlink_layout_single_field(layout: dict[str, Any], layout_key: str, entity_id: str) -> bool:
    """移除单字段引用里的实体（页脚 / 全屋关闭）。"""
    if not layout.get(layout_key):
        return False
    cleaned_node, node_changed = remove_entity_from_json_value(layout[layout_key], entity_id)
    if not node_changed:
        return False
    layout[layout_key] = cleaned_node
    return True


def _unlink_layout_security_mode(layout: dict[str, Any], item_id: str, entity_id: str) -> bool:
    if item_id == "securityEmergency":
        return _unlink_layout_single_field(layout, "securityEmergency", entity_id)

    raw_modes = layout.get("securityModes")
    modes = list(raw_modes) if isinstance(raw_modes, list) else []
    changed = False
    next_modes: list[Any] = []
    for mode in modes:
        if not isinstance(mode, dict) or str(mode.get("key") or "") != item_id:
            next_modes.append(mode)
            continue
        cleaned_node, node_changed = remove_entity_from_json_value(mode, entity_id)
        if node_changed:
            changed = True
            next_modes.append(cleaned_node)
        else:
            next_modes.append(mode)
    layout["securityModes"] = next_modes
    return changed


def _unlink_zone_list(zone_list: list[Any], item_id: str, entity_id: str) -> tuple[list[Any], bool]:
    kept_zones: list[Any] = []
    touched = False
    for zone_index, zone in enumerate(zone_list):
        if not isinstance(zone, dict):
            kept_zones.append(zone)
            continue
        zone_key = str(zone.get("id") or zone.get("name") or f"zone:{zone_index}")
        if zone_key != item_id:
            kept_zones.append(zone)
            continue
        cleaned_node, node_changed = remove_entity_from_json_value(zone, entity_id)
        if node_changed:
            touched = True
            kept_zones.append(cleaned_node)
        else:
            kept_zones.append(zone)
    return kept_zones, touched


def _unlink_layout_security_zone(layout: dict[str, Any], item_id: str, entity_id: str) -> bool:
    """安防区域双源：layout.securityZones 与 haConfig.zones 都要清。"""
    ha_config_raw = layout.get("haConfig")
    ha_config = dict(ha_config_raw) if isinstance(ha_config_raw, dict) else {}
    changed = False
    if isinstance(layout.get("securityZones"), list):
        cleaned_zones, touched = _unlink_zone_list(list(layout["securityZones"]), item_id, entity_id)
        layout["securityZones"] = cleaned_zones
        changed = changed or touched
    if isinstance(ha_config.get("zones"), list):
        cleaned_zones, touched = _unlink_zone_list(list(ha_config["zones"]), item_id, entity_id)
        ha_config["zones"] = cleaned_zones
        layout["haConfig"] = ha_config
        changed = changed or touched
    return changed


def _layout_field_unlinker(layout_key: str) -> Callable[[dict[str, Any], str, str], bool]:
    """把"解绑单个布局字段"适配成统一的 ``(layout, item_id, entity_id) -> changed`` 形态。"""
    return lambda layout, _item_id, entity_id: _unlink_layout_single_field(layout, layout_key, entity_id)


# kind → 布局解绑器。表驱动取代 6 段形状相同的 ``elif kind == ...``（那种写法也正好是重复块棘轮最容易涨的地方）。
_LAYOUT_UNLINK_HANDLERS: dict[str, Callable[[dict[str, Any], str, str], bool]] = {
    "widget": _unlink_layout_widgets,
    "binding": _unlink_layout_binding,
    "footer": _layout_field_unlinker("dashboardFooter"),
    "whole_home_off": _layout_field_unlinker("wholeHomeOff"),
    "security_mode": _unlink_layout_security_mode,
    "security_zone": _unlink_layout_security_zone,
}


def _unlink_layout_json_field(deps: EntityReferencesDeps, kind: str, item_id: str, entity_id: str) -> UnlinkResult:
    layout = dict(deps["load_layout"]())
    handler = _LAYOUT_UNLINK_HANDLERS.get(kind)
    # 调用方按 kind 分发，理论到不了这里。
    changed = handler(layout, item_id, entity_id) if handler is not None else False
    if not changed:
        return _fail("未找到可移除的布局引用")
    deps["save_layout"](layout)
    action = "deleted_widget" if kind == "widget" else "cleared"
    return _ok(action, "已从布局配置移除", True)


class _UnsupportedReferenceError(Exception):
    """解绑时遇到当前不支持的引用类型 / 找不到目标（消息直接回给前端）。"""


# system_config 的"单字段绑定"移除：命中即把该字段清空。与**扫描**共用 `APP_CONFIG_FIELD_BINDINGS`（同一份 section/字段名，两边不会漂移）。
_SYSTEM_CONFIG_CLEAR_FIELDS: dict[str, tuple[str, str]] = {
    binding_id: (section_key, field_key)
    for section_key, field_key, binding_id, _name, _path in APP_CONFIG_FIELD_BINDINGS
}
# system_config 的"数组绑定"移除：命中即从数组里剔除该实体。
_SYSTEM_CONFIG_CLEAR_LISTS: dict[str, tuple[str, str]] = {
    "energy-circuit": ("energy", "circuitEntityIds"),
    "event-log-block": ("ops", "eventLogRecordBlockEntityIds"),
}


def _patch_env_sensor(app_config_raw: dict[str, Any], item_id: str, entity_id: str) -> dict[str, Any]:
    room_id = item_id[len("env:") :]
    env_sensor_room = dict((app_config_raw.get("envSensorMap") or {}).get(room_id) or {})
    cleaned_node, node_changed = remove_entity_from_json_value(env_sensor_room, entity_id)
    if not node_changed:
        raise _UnsupportedReferenceError("环境映射中未找到该实体")
    return {"envSensorMap": {**(app_config_raw.get("envSensorMap") or {}), room_id: cleaned_node}}


def _patch_media_playlist(app_config_raw: dict[str, Any], entity_id: str) -> dict[str, Any]:
    playlists = dict(app_config_raw.get("mediaPlaylists") or {})
    if entity_id not in playlists:
        raise _UnsupportedReferenceError("未找到影音播放列表")
    playlists.pop(entity_id, None)
    return {"mediaPlaylists": playlists}


def _patch_clear_field(
    app_config_raw: dict[str, Any], targets: dict[str, tuple[str, str]], item_id: str
) -> dict[str, Any]:
    section_key, field_key = targets[item_id]
    section = dict(app_config_raw.get(section_key) or {})
    section[field_key] = ""
    return {section_key: section}


def _patch_clear_list_field(
    app_config_raw: dict[str, Any],
    targets: dict[str, tuple[str, str]],
    item_id: str,
    entity_id: str,
) -> dict[str, Any]:
    section_key, list_key = targets[item_id]
    section = dict(app_config_raw.get(section_key) or {})
    section[list_key] = [referenced_id for referenced_id in (section.get(list_key) or []) if referenced_id != entity_id]
    return {section_key: section}


def _patch_presence_person(app_config_raw: dict[str, Any], item_id: str, entity_id: str) -> dict[str, Any]:
    person_id = item_id[len("presence:") :]
    security = dict(app_config_raw.get("security") or {})
    persons = [
        (
            {
                **person,
                "entityIds": [
                    referenced_id for referenced_id in (person.get("entityIds") or []) if referenced_id != entity_id
                ],
            }
            if person.get("id") == person_id
            else person
        )
        for person in (security.get("presencePersons") or [])
    ]
    return {"security": {**security, "presencePersons": persons}}


def _patch_tts_alert(app_config_raw: dict[str, Any], entity_id: str) -> dict[str, Any]:
    voice = dict(app_config_raw.get("voice") or {})
    return {
        "voice": {
            **voice,
            "entityTtsAlerts": [
                tts_rule for tts_rule in (voice.get("entityTtsAlerts") or []) if tts_rule.get("entityId") != entity_id
            ],
        }
    }


def _patch_client_power(app_config_raw: dict[str, Any], item_id: str, entity_id: str) -> dict[str, Any]:
    client_id = item_id[len("client-power:") :]
    client_power = dict(app_config_raw.get("clientPower") or {})
    return {
        "clientPower": {
            **client_power,
            "clients": [
                {**profile, "chargerSwitchEntityId": ""} if profile.get("id") == client_id else profile
                for profile in (client_power.get("clients") or [])
            ],
        }
    }


# item_id 前缀 → 去除器（比"一长串 elif"更好扫读，也让每个分支能单独测）。
_SYSTEM_CONFIG_PREFIX_HANDLERS: tuple[tuple[str, Callable[[dict[str, Any], str, str], dict[str, Any]]], ...] = (
    ("presence:", _patch_presence_person),
    ("tts-alert:", lambda config_raw, _item_id, entity_id: _patch_tts_alert(config_raw, entity_id)),
    ("client-power:", _patch_client_power),
)


def _build_system_config_patch(
    app_config_raw: dict[str, Any], kind: str, item_id: str, entity_id: str
) -> dict[str, Any]:
    """算出移除某条系统配置引用所需的 app_config 补丁；不支持的类型抛异常。"""
    if kind == "env_sensor":
        return _patch_env_sensor(app_config_raw, item_id, entity_id)
    if kind == "media":
        return _patch_media_playlist(app_config_raw, entity_id)
    if kind != "system_config":
        raise _UnsupportedReferenceError("暂不支持移除此引用类型")

    for prefix, handler in _SYSTEM_CONFIG_PREFIX_HANDLERS:
        if item_id.startswith(prefix):
            return handler(app_config_raw, item_id, entity_id)
    if item_id in _SYSTEM_CONFIG_CLEAR_FIELDS:
        return _patch_clear_field(app_config_raw, _SYSTEM_CONFIG_CLEAR_FIELDS, item_id)
    if item_id in _SYSTEM_CONFIG_CLEAR_LISTS:
        return _patch_clear_list_field(app_config_raw, _SYSTEM_CONFIG_CLEAR_LISTS, item_id, entity_id)
    raise _UnsupportedReferenceError("暂不支持移除此系统配置项")


def _unlink_system_config(deps: EntityReferencesDeps, kind: str, item_id: str, entity_id: str) -> UnlinkResult:
    app_config_raw = deps["app_config"].get_all_raw() or {}
    try:
        patch = _build_system_config_patch(app_config_raw, kind, item_id, entity_id)
    except _UnsupportedReferenceError as exc:
        return _fail(str(exc))
    deps["app_config"].update(patch)
    return _ok("cleared", "已从系统配置移除")


def unlink_entity_reference(deps: EntityReferencesDeps, entity_id: str, req: dict[str, Any]) -> UnlinkResult:
    """执行单条引用移除，按 kind 分发。"""
    item_id = str(req.get("id") or "").strip()
    kind = req.get("kind")
    if "." not in entity_id or not item_id or not kind:
        return _fail("参数无效")

    if kind == "home_mode":
        return _unlink_home_mode(deps, item_id, entity_id)
    if kind == "alert_rule":
        ok, message = unlink_alert_rule(deps, item_id)
        return _ok("deleted_rule", message) if ok else _fail(message)
    if kind == "favorite":
        return _unlink_favorite(deps, item_id, entity_id)
    if kind in ("widget", "binding", "footer", "whole_home_off", "security_mode", "security_zone"):
        return _unlink_layout_json_field(deps, kind, item_id, entity_id)
    if kind in ("env_sensor", "system_config", "media"):
        return _unlink_system_config(deps, kind, item_id, entity_id)
    return _fail("暂不支持移除此引用类型")


