"""场景组件身份与集合契约（纯函数，不依赖任何业务域）。

户型清理（``studio3d.cleanup``）、备份校验（``backup.business_backup``）与
``interaction3d`` 共用同一份集合/身份判定，避免各自复制后漂移。
"""
from __future__ import annotations

import re
from collections.abc import Iterator
from typing import Any
from urllib.parse import quote

#: ``devices`` 分区里归通用家电/家具档案管理的集合名（与 interaction3d.device.DEVICE_PROFILES 一致）。
GENERIC_DEVICE_COLLECTIONS: tuple[str, ...] = (
    "cars", "fridges", "solarPanels", "printers", "waterPurifiers",
    "electricKettles", "healthKettles", "riceCookers", "steamOvens", "cooktops", "airFryers",
    "petFeeders", "smartLitterBoxes", "petFountains", "aquariums", "printers3d",
    "routers", "networkCabinets", "humidifiers", "heaters", "dehumidifiers",
    "electricValves", "aromaDiffusers", "dishwashers", "washers", "floorWashers",
    "rangehoods", "dryers", "pressureCookers", "petDryers", "disinfectionCabinets",
    "teaBarMachines", "smartSockets86", "electricMeters", "gasMeters", "waterMeters",
    "pipelineWaterPurifiers", "juicers", "breadMakers", "powerBlenders", "microwaves",
    "switchConsoles", "playstations", "coffeeMachines", "toilets", "plants", "beds",
    "computers", "sofas",
)

#: 媒体设备在 ``devices`` 下的全部分类名。
MEDIA_DEVICE_COLLECTIONS: tuple[str, ...] = ("televisions", "projectors")

#: 门模型 id 前缀：库里存的是 ``door:<id>``。
DOOR_MODEL_PREFIX = "door:"
#: 庭院门是场景物品，但作为门模型绑定时用独立前缀，避免与墙体门冲突。
COURTYARD_GATE_TYPES = ("garden-gate", "garden-gate-solid", "garden-gate-arch")
COURTYARD_GATE_MODEL_PREFIX = "courtyard-gate:"

#: 装饰模型 id 形状（32 位小写 hex）。
MODEL_ID_PATTERN = re.compile("[0-9a-f]{32}")
#: 场景里「自定义装饰」的物品类型。
USER_DECORATION_TYPE = "user-decoration"
#: 场景 id：32 位小写十六进制。
SCENE_ID_PATTERN = re.compile("[0-9a-f]{32}")


def canonical_door_id(model_id: str) -> str:
    """规范化门模型 id：庭院门保持原样，墙体门统一为单个 ``door:`` 前缀。"""
    if model_id.startswith(COURTYARD_GATE_MODEL_PREFIX):
        return model_id
    raw_model_id = model_id
    while raw_model_id.startswith(DOOR_MODEL_PREFIX):
        raw_model_id = raw_model_id[len(DOOR_MODEL_PREFIX):]
    return f"{DOOR_MODEL_PREFIX}{raw_model_id}" if raw_model_id else model_id


def courtyard_gate_model_ids(floor_scene: dict[str, Any]):
    """楼层场景中所有可作为门模型绑定的庭院门 id（``courtyard-gate:<id>``）。"""
    for item in floor_scene.get("items", []):
        if not isinstance(item, dict) or item.get("type") not in COURTYARD_GATE_TYPES:
            continue
        item_id = item.get("id")
        if not isinstance(item_id, str) or not item_id:
            continue
        yield COURTYARD_GATE_MODEL_PREFIX + item_id


def window_model_id(window_id: Any, sash_id: Any) -> str:
    """拼出窗扇的模型身份；两段都按 URL 规则转义。"""
    safe = "-_.!~*'()"
    return f"window:{quote(str(window_id), safe=safe)}:{quote(str(sash_id), safe=safe)}"


def _iter_sashes(layout: Any) -> Iterator[str]:
    """深度优先产出设计树里可绑定的窗扇 id。"""
    if not isinstance(layout, dict):
        return
    children = layout.get("children")
    if isinstance(children, list):
        for child in children:
            yield from _iter_sashes(child)
        return
    kind = layout.get("kind")
    if kind == "sliding":
        yield str(layout.get("id"))
        return
    if kind in ("casement", "top-hung", "bottom-hung"):
        yield str(layout.get("id"))


def window_targets(scene: Any) -> set[str]:
    """单个楼层场景里所有可绑定窗扇的模型身份（``window:{窗}:{扇}``）。"""
    if not isinstance(scene, dict):
        return set()
    wall_ids = {wall.get("id") for wall in scene.get("walls") or [] if isinstance(wall, dict)}
    targets: set[str] = set()
    for window in scene.get("windows") or []:
        if not isinstance(window, dict):
            continue
        design = window.get("windowDesign")
        if not isinstance(design, dict):
            continue
        if design.get("version") != 1 or design.get("mode") != "custom":
            continue
        if window.get("wallId") not in wall_ids:
            continue
        window_id = window.get("id")
        if not isinstance(window_id, str) or not window_id:
            continue
        for sash_id in _iter_sashes(design.get("layout")):
            targets.add(window_model_id(window_id, sash_id))
    return targets


def strip_decoration_asset_prefix(value: object) -> str:
    """剥掉上游的 ``model:`` 前缀（本仓存裸 hex，上游带前缀）。"""
    text = str(value or "").strip().lower()
    return text.removeprefix("model:")


def scene_model_ids(document: Any) -> set[str]:
    """收集一份场景文档里引用的装饰模型 id（逐楼层，兼容单层老文档）。"""
    root = document.get("scene") if isinstance(document, dict) else None
    if not isinstance(root, dict):
        return set()
    floors = root.get("floors")
    scenes: list[dict] = []
    if isinstance(floors, list):
        for floor in floors:
            if not isinstance(floor, dict):
                continue
            floor_scene = floor.get("scene")
            if isinstance(floor_scene, dict):
                scenes.append(floor_scene)
    if not scenes:
        scenes = [root]
    found: set[str] = set()
    for scene in scenes:
        for item in scene.get("items") or []:
            if not isinstance(item, dict) or item.get("type") != USER_DECORATION_TYPE:
                continue
            asset_id = strip_decoration_asset_prefix(item.get("assetId") or item.get("modelAssetId"))
            if MODEL_ID_PATTERN.fullmatch(asset_id):
                found.add(asset_id)
    return found


def is_scene_id(scene_id: Any) -> bool:
    return isinstance(scene_id, str) and SCENE_ID_PATTERN.fullmatch(scene_id) is not None


def scene_snapshot_file(settings: Any, scene_id: str) -> Any:
    if not is_scene_id(scene_id):
        return None
    path = settings.data_dir / "modules" / "interaction3d" / "scenes" / f"{scene_id}.json"
    return path if path.is_file() else None


def module_components(value: Any, path: tuple[str, ...] = ()):
    """同时遍历嵌套的分组/模板；列表位置不应阻碍正常编辑。"""
    if isinstance(value, dict):
        if value.get("type") == "interaction3d":
            yield (path, value)
        for key, item in value.items():
            yield from module_components(item, (*path, key))
        return
    if isinstance(value, list):
        for index, item in enumerate(value):
            identity = item.get("id", item.get("path", index)) if isinstance(item, dict) else index
            yield from module_components(item, (*path, str(identity)))


def configuration_location(component: dict) -> dict:
    """配置校验失败时追加到 ``detail.configuration`` 的控件定位信息。"""
    properties = component.get("properties", {})
    label = None
    if isinstance(properties, dict):
        label = properties.get("label") or properties.get("instanceName")
    return {
        "componentId": component.get("id"),
        "componentLabel": label[:128] if isinstance(label, str) and label.strip() else "3D 交互",
    }


__all__ = [
    "COURTYARD_GATE_MODEL_PREFIX",
    "COURTYARD_GATE_TYPES",
    "DOOR_MODEL_PREFIX",
    "GENERIC_DEVICE_COLLECTIONS",
    "MEDIA_DEVICE_COLLECTIONS",
    "MODEL_ID_PATTERN",
    "SCENE_ID_PATTERN",
    "USER_DECORATION_TYPE",
    "canonical_door_id",
    "configuration_location",
    "courtyard_gate_model_ids",
    "is_scene_id",
    "module_components",
    "scene_model_ids",
    "scene_snapshot_file",
    "strip_decoration_asset_prefix",
    "window_model_id",
    "window_targets",
]
