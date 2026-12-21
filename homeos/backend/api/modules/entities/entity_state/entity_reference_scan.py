"""实体反向引用查询与解绑（对齐 ``state-store/entity-references*.ts``）。"""

from __future__ import annotations

import logging
from typing import TYPE_CHECKING, Any

from .app_config_field_bindings import APP_CONFIG_FIELD_BINDINGS
from ....platform.database.json_field import object_field

if TYPE_CHECKING:
    pass

logger = logging.getLogger("homeos.state_store.entity_references")


from .entity_reference_common import (
    EntityReference,
    EntityReferencesDeps,
    JsonValue,
    _reference_key,
    collect_entity_paths,
    path_looks_like_action,
)


# 布局 / 系统配置扫描（对齐 entity-references-scanners.helper.ts）
def _push(items: list[EntityReference], reference: EntityReference, seen: set[str]) -> None:
    """按 ``kind:id:role:detail`` 去重后追加（与倒排索引共用同一份去重口径）。"""
    key = _reference_key(reference)
    if key in seen:
        return
    seen.add(key)
    items.append(reference)


def _reference_paths(node: JsonValue, entity_id: str) -> list[str]:
    """节点里该实体的命中路径；空列表 = 未引用。

    扫描器几乎每个落点都要写「取路径 → 空则跳过」。把它收成一行，既少了样板，
    也避免每个 `_scan_*` 复制同一段骨架（重复块棘轮会把这些骨架算成复制粘贴）。

    注意**不要**在这里过滤类型：布局里的"单字段引用"可以是数组
    （``awaySimulationLightPool`` / ``statsSensors`` / ``mobileRoomStats``），
    按 dict 过滤会静默漏掉它们 —— 这正是 ``_entity_references_parity_smoke`` 守的坑。
    """
    return collect_entity_paths(node, entity_id)


def scan_layout_and_system(deps: EntityReferencesDeps, entity_id: str, items: list[EntityReference]) -> None:
    """扫描布局配置（projectConfig.layout）与系统配置（app_config）中的实体引用。"""
    seen = {_reference_key(reference) for reference in items}
    try:
        layout = deps["load_layout"]()
        if isinstance(layout, dict) and layout:
            _scan_layout_object(entity_id, layout, items, seen)
    except Exception as exc:
        logger.warning("扫描布局引用失败: %s", exc)

    try:
        _scan_system_config(deps, entity_id, items, seen)
    except Exception as exc:
        logger.warning("扫描系统配置引用失败: %s", exc)


def _scan_layout_favorites(
    entity_id: str, layout: dict[str, Any], items: list[EntityReference], seen: set[str]
) -> None:
    favorites = layout.get("favoriteEntities")
    if not isinstance(favorites, dict):
        return
    for favorite_domain, favorite_ids in favorites.items():
        if isinstance(favorite_ids, list) and any(str(referenced_id) == entity_id for referenced_id in favorite_ids):
            _push(
                items,
                {
                    "kind": "favorite",
                    "id": f"favorite:{favorite_domain}",
                    "name": f"收藏 · {favorite_domain}",
                    "role": "favorite",
                    "path": "/settings?tab=favorites",
                },
                seen,
            )


def _scan_layout_panel_widgets(
    entity_id: str, layout: dict[str, Any], items: list[EntityReference], seen: set[str]
) -> None:
    right_panel = layout.get("rightPanelWidgets")
    floating = layout.get("floatingWidgets")
    panel_widgets = [
        *(right_panel if isinstance(right_panel, list) else []),
        *(floating if isinstance(floating, list) else []),
    ]
    for index, widget in enumerate(panel_widgets):
        if not isinstance(widget, dict):
            continue
        paths = collect_entity_paths(widget, entity_id)
        if not paths:
            continue
        widget_type = str(widget.get("type") or "widget")
        widget_config_raw = widget.get("config")
        widget_config = widget_config_raw if isinstance(widget_config_raw, dict) else {}
        config_title = str(widget_config.get("title") or "")
        _push(
            items,
            {
                "kind": "widget",
                "id": str(widget.get("id") or f"widget:{index}"),
                "name": config_title or widget_type,
                "role": "display",
                "detail": paths[0],
                "path": "/settings?tab=widgets",
            },
            seen,
        )


# 布局里"字段命中即产出一条固定引用"的落点：(layoutKey, kind, 引用 id, 名称, role, 跳转)页脚 / 全屋关闭与「紧急配置 / 离家模拟灯池 / 统计传感器 / 移动端房间统计」是同一件事，合并成一张表 + 一个循环，避免两处各写一遍相同的取路径/判空/组装引用骨架。
_LAYOUT_FIELD_REFERENCES = (
    ("securityEmergency", "security_mode", "securityEmergency", "紧急配置", "config", "/settings?tab=security-modes"),
    ("awaySimulationLightPool", "binding", "awaySimulationLightPool", "离家模拟灯池", "config", "/settings?tab=params"),
    ("statsSensors", "binding", "statsSensors", "统计传感器", "config", "/settings?tab=bindings"),
    ("mobileRoomStats", "binding", "mobileRoomStats", "移动端房间统计", "config", "/settings?tab=rooms"),
    ("dashboardFooter", "footer", "dashboard-footer", "仪表盘页脚", "display", "/settings?tab=general&section=footer"),
    ("wholeHomeOff", "whole_home_off", "whole-home-off", "全屋关闭", "config", "/settings?tab=general"),
)
# kind=binding 的移除要区分"单字段引用"与其余 haConfig 兜底，两者共用同一份键集合。
_LAYOUT_SIMPLE_BINDINGS_KEYS = frozenset(
    field_key
    for field_key, _kind, _ref_id, _name, _role, _path in _LAYOUT_FIELD_REFERENCES
    if field_key != "securityEmergency"
)


def _scan_layout_field_references(
    entity_id: str, layout: dict[str, Any], items: list[EntityReference], seen: set[str]
) -> None:
    """布局里"字段命中即产出一条固定引用"的落点（页脚 / 全屋关闭 / 单字段绑定）。"""
    for layout_key, kind, reference_id, display_name, role, settings_path in _LAYOUT_FIELD_REFERENCES:
        paths = _reference_paths(layout.get(layout_key), entity_id)
        if not paths:
            continue
        _push(
            items,
            {
                "kind": kind,
                "id": reference_id,
                "name": display_name,
                "role": role,
                "detail": paths[0],
                "path": settings_path,
            },
            seen,
        )


def _scan_layout_security_modes(
    entity_id: str, layout: dict[str, Any], items: list[EntityReference], seen: set[str]
) -> None:
    raw_modes = layout.get("securityModes")
    security_modes = raw_modes if isinstance(raw_modes, list) else []
    for index, mode in enumerate(security_modes):
        if not isinstance(mode, dict):
            continue
        paths = collect_entity_paths(mode, entity_id)
        if not paths:
            continue
        _push(
            items,
            {
                "kind": "security_mode",
                "id": str(mode.get("key") or f"security-mode:{index}"),
                "name": str(mode.get("name") or mode.get("key") or "安防模式"),
                "role": "action" if path_looks_like_action(paths[0]) else "config",
                "detail": paths[0],
                "path": "/settings?tab=security-modes",
            },
            seen,
        )


# 布局里的"单字段引用"：紧急配置 / 离家模拟灯池 / 统计传感器 / 移动端房间统计（页脚与全屋关闭同属这张表，见 _LAYOUT_FIELD_REFERENCES）


def _scan_layout_security_zones(
    entity_id: str,
    layout: dict[str, Any],
    ha_config: dict[str, Any],
    items: list[EntityReference],
    seen: set[str],
) -> None:
    """安防区域：layout.securityZones 与 haConfig.zones 双源。"""
    raw_layout_zones = layout.get("securityZones")
    raw_ha_zones = ha_config.get("zones")
    layout_zones = raw_layout_zones if isinstance(raw_layout_zones, list) else []
    ha_zones = raw_ha_zones if isinstance(raw_ha_zones, list) else []
    if layout_zones and ha_zones:
        zone_lists = [layout_zones, ha_zones]
    else:
        zone_lists = [layout_zones or ha_zones]
    for zone_list in zone_lists:
        for index, zone in enumerate(zone_list):
            if not isinstance(zone, dict):
                continue
            paths = collect_entity_paths(zone, entity_id)
            if not paths:
                continue
            _push(
                items,
                {
                    "kind": "security_zone",
                    "id": str(zone.get("id") or zone.get("name") or f"zone:{index}"),
                    "name": str(zone.get("name") or zone.get("id") or f"安防区域 {index + 1}"),
                    "role": "watch",
                    "detail": paths[0],
                    "path": "/settings?tab=bindings&section=security",
                },
                seen,
            )


def _scan_layout_object(entity_id: str, layout: dict[str, Any], items: list[EntityReference], seen: set[str]) -> None:
    """扫描 projectConfig.layout 的各个引用落点（收藏 / 组件 / 页脚 / 安防 / 绑定 / 区域）。"""
    _scan_layout_favorites(entity_id, layout, items, seen)
    _scan_layout_panel_widgets(entity_id, layout, items, seen)

    ha_config_raw = layout.get("haConfig")
    ha_config: dict[str, Any] = ha_config_raw if isinstance(ha_config_raw, dict) else {}
    _scan_ha_bindings(entity_id, ha_config, items, seen)

    _scan_layout_field_references(entity_id, layout, items, seen)
    _scan_layout_security_modes(entity_id, layout, items, seen)
    _scan_layout_security_zones(entity_id, layout, ha_config, items, seen)


#: HA 配置里「实体绑定」字段 → 展示名。同组内命中第一个字段即停止（避免同一绑定出现多条）。
_HA_BINDING_LABELS: tuple[tuple[tuple[str, ...], str], ...] = (
    (("securityCamera", "securityCameras"), "安防摄像头"),
    (("weatherEntityId",), "天气实体"),
    (("motionSensorEntityId",), "人体传感器"),
    (("hazardSmokeEntityIds",), "烟感绑定"),
    (("hazardGasEntityIds",), "燃气绑定"),
    (("hazardLeakEntityIds",), "水浸绑定"),
    (("hazardGasValveEntityId",), "燃气阀"),
    (("hazardWaterValveEntityId",), "水阀"),
    (("hazardExhaustFanEntityIds",), "排风"),
)


def _scan_ha_bindings(entity_id: str, ha_config: dict[str, Any], items: list[EntityReference], seen: set[str]) -> None:
    for field_keys, binding_label in _HA_BINDING_LABELS:
        for field_key in field_keys:
            bound_value = ha_config.get(field_key)
            paths = collect_entity_paths(bound_value, entity_id)
            if not paths and isinstance(bound_value, str) and bound_value == entity_id:
                paths.append(field_key)
            if not paths:
                continue
            _push(
                items,
                {
                    "kind": "binding",
                    "id": f"ha:{field_key}",
                    "name": binding_label,
                    "role": "binding",
                    "detail": field_key,
                    "path": "/settings?tab=bindings",
                },
                seen,
            )
            break

    doorbells_raw = ha_config.get("doorbells")
    doorbells: list[Any] = doorbells_raw if isinstance(doorbells_raw, list) else []
    for index, doorbell in enumerate(doorbells):
        paths = collect_entity_paths(doorbell, entity_id)
        if not paths:
            continue
        doorbell_obj = doorbell if isinstance(doorbell, dict) else {}
        _push(
            items,
            {
                "kind": "binding",
                "id": f"doorbell:{index}",
                "name": str(doorbell_obj.get("name") or f"门铃 {index + 1}"),
                "role": "binding",
                "detail": paths[0],
                "path": "/settings?tab=bindings",
            },
            seen,
        )


def _scan_env_sensor_map(
    app_config_raw: dict[str, Any], entity_id: str, items: list[EntityReference], seen: set[str]
) -> None:
    # 配置可能被历史数据/手工编辑写成非 dict：这里抛 AttributeError 会中断scan_layout_and_system 里整个 app_config 扫描分支，导致其余系统配置引用（人员/TTS/媒体/充电桩/能耗回路）全部从索引里消失，解绑时找不到引用。
    raw_map = app_config_raw.get("envSensorMap")
    if not isinstance(raw_map, dict):
        return
    for room_id, env_sensor_room in raw_map.items():
        paths = _reference_paths(env_sensor_room, entity_id)
        if not paths:
            continue
        room_label = env_sensor_room.get("label") if isinstance(env_sensor_room, dict) else None
        room_label = room_label or room_id
        _push(
            items,
            {
                "kind": "env_sensor",
                "id": f"env:{room_id}",
                "name": f"环境映射 · {room_label}",
                "role": "binding",
                "detail": paths[0],
                "path": "/settings?tab=bindings&section=environment",
            },
            seen,
        )


def _push_system_config(
    items: list[EntityReference],
    seen: set[str],
    reference_id: str,
    display_name: str,
    role: str,
    settings_path: str,
) -> None:
    """app_config 侧引用的统一组装（kind 固定 ``system_config``）。

    app_config 有 5 个落点都产出 ``system_config`` 引用，只有 id/名称/role/跳转递进不同；
    把这段 8 行字典收到这里，各落点只剩"什么条件下算命中"。
    """
    _push(
        items,
        {
            "kind": "system_config",
            "id": reference_id,
            "name": display_name,
            "role": role,
            "path": settings_path,
        },
        seen,
    )


def _scan_presence_persons(
    app_config_raw: dict[str, Any], entity_id: str, items: list[EntityReference], seen: set[str]
) -> None:
    security = _app_config_section(app_config_raw, "security")
    for person in security.get("presencePersons") or []:
        if not isinstance(person, dict) or entity_id not in (person.get("entityIds") or []):
            continue
        _push_system_config(
            items,
            seen,
            f"presence:{person.get('id')}",
            f"在家判定 · {person.get('name') or person.get('id')}",
            "watch",
            "/settings?tab=bindings&section=security",
        )


def _app_config_section(app_config_raw: dict[str, Any], section_key: str) -> dict[str, Any]:
    """取 app_config 的一个对象段落（缺失或类型不对时给空 dict）。

    实现落在 :func:`platform.core.json_field.object_field`：同一语义在全仓出现过二十余次
    （``x.get(K) if isinstance(x.get(K), dict) else {}``），收敛到一处后，字段名写错或类型判断
    漏写只会有一种后果。
    """
    return object_field(app_config_raw, section_key)


# 能源分路是数组字段（同 section，但命中判定不是"字段值等于实体"）。
_ENERGY_CIRCUIT_FIELD = ("energy", "circuitEntityIds")


def _scan_app_config_bindings(
    app_config_raw: dict[str, Any], entity_id: str, items: list[EntityReference], seen: set[str]
) -> None:
    """昼夜节律 / 用水 / 能源 / 语音这几个"单字段绑定"是否指向该实体。"""
    for section_key, field_key, binding_id, display_name, settings_path in APP_CONFIG_FIELD_BINDINGS:
        if _app_config_section(app_config_raw, section_key).get(field_key) != entity_id:
            continue
        _push_system_config(items, seen, binding_id, display_name, "binding", settings_path)

    circuit_section, circuit_field = _ENERGY_CIRCUIT_FIELD
    if entity_id in (_app_config_section(app_config_raw, circuit_section).get(circuit_field) or []):
        _push_system_config(items, seen, "energy-circuit", "能源 · 分路", "binding", "/settings?tab=bindings")


def _scan_voice_and_client_power(
    app_config_raw: dict[str, Any], entity_id: str, items: list[EntityReference], seen: set[str]
) -> None:
    voice = _app_config_section(app_config_raw, "voice")
    for tts_alert_rule in voice.get("entityTtsAlerts") or []:
        if not isinstance(tts_alert_rule, dict) or tts_alert_rule.get("entityId") != entity_id:
            continue
        _push_system_config(
            items,
            seen,
            f"tts-alert:{tts_alert_rule.get('entityId')}",
            "语音 · 实体播报",
            "watch",
            "/settings?tab=voice",
        )

    client_power = _app_config_section(app_config_raw, "clientPower")
    for client_profile in client_power.get("clients") or []:
        if not isinstance(client_profile, dict) or client_profile.get("chargerSwitchEntityId") != entity_id:
            continue
        _push_system_config(
            items,
            seen,
            f"client-power:{client_profile.get('id')}",
            f"客户端电源 · {client_profile.get('label') or client_profile.get('id')}",
            "binding",
            "/settings?tab=smart-charge",
        )


def _scan_media_and_log_block(
    app_config_raw: dict[str, Any], entity_id: str, items: list[EntityReference], seen: set[str]
) -> None:
    """影音播放列表键名即实体 ID；事件日志屏蔽是 entity_ids 数组。"""
    media_playlists = app_config_raw.get("mediaPlaylists")
    if isinstance(media_playlists, dict) and entity_id in media_playlists:
        _push(
            items,
            {
                "kind": "media",
                "id": f"playlist:{entity_id}",
                "name": "影音播放列表",
                "role": "config",
                "path": "/settings?tab=widgets",
            },
            seen,
        )

    ops_config = _app_config_section(app_config_raw, "ops")
    blocked_entity_ids = ops_config.get("eventLogRecordBlockEntityIds")
    if isinstance(blocked_entity_ids, list) and entity_id in blocked_entity_ids:
        _push_system_config(items, seen, "event-log-block", "事件日志屏蔽", "config", "/settings?tab=connection")


def _scan_system_config(
    deps: EntityReferencesDeps, entity_id: str, items: list[EntityReference], seen: set[str]
) -> None:
    """扫描 app_config 中的实体引用（环境映射 / 在家判定 / 绑定 / 播报 / 影音 / 日志屏蔽）。"""
    app_config_raw = deps["app_config"].get_all_raw() or {}
    _scan_env_sensor_map(app_config_raw, entity_id, items, seen)
    _scan_presence_persons(app_config_raw, entity_id, items, seen)
    _scan_app_config_bindings(app_config_raw, entity_id, items, seen)
    _scan_voice_and_client_power(app_config_raw, entity_id, items, seen)
    _scan_media_and_log_block(app_config_raw, entity_id, items, seen)


# 解绑执行器（对齐 entity-references-unlink.ts）
