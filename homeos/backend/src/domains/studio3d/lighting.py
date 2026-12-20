"""分主题基础光照的持久化契约（户型绘制与 3D 控件共用）。

「基础光照」不再只有一份：默认风格、暖阳原木、自然木语各自独立保存。
数据落在户型草稿的 ``scene.baseLightingByTheme``（以及 3D 控件 properties 的同名字段），
本模块是它**唯一**的边界表与校验实现 —— 交互侧配置校验与草稿保存都从这里取，
避免两处各写一份区间、改一处忘另一处。

键表即白名单：出现表外的键、类型不是数值、或超出区间，一律判为无效。
"""

from __future__ import annotations

import json
from typing import Any

from ...platform.core.runtime.numbers import is_real_number

#: 支持的风格主题。与前端 `SCENE_STYLES` 的 id 逐一对应（`default` / `warm-wood` / `natural-wood`）。
LIGHTING_THEMES = frozenset({"default", "warm-wood", "natural-wood"})

#: ``baseLighting`` 的字段与区间（键表即白名单，顺序无关）。
BASE_LIGHTING_BOUNDS: dict[str, tuple[float, float]] = {
    "exposure": (0.5, 2),
    "hemisphereIntensity": (0, 3),
    "ambientIntensity": (0, 2),
    "mainIntensity": (0, 5),
    "mainAzimuth": (-180, 180),
    "mainElevation": (5, 89),
    "mainShadowIntensity": (0, 1),
    "fillIntensity": (0, 3),
    "fillAzimuth": (-180, 180),
    "fillElevation": (0, 89),
    "topIntensity": (0, 3),
    "topAzimuth": (-180, 180),
    "topElevation": (0, 89),
    "floorBrightness": (50, 150),
}


def valid_base_lighting(value: Any) -> bool:
    """一份 ``baseLighting`` 是否合法：非空字典、键在表内、值在区间内。"""
    if not isinstance(value, dict) or not value:
        return False
    if not value.keys() <= BASE_LIGHTING_BOUNDS.keys():
        return False
    for key, item in value.items():
        if not is_real_number(item):
            return False
        low, high = BASE_LIGHTING_BOUNDS[key]
        if item < low or item > high:
            return False
    return True


def valid_base_lighting_by_theme(value: Any) -> bool:
    """``{theme: baseLighting}`` 是否合法：主题在表内、每份光照各自合法。

    允许空字典（还没调过任何一个主题）；但一旦出现某个主题，它的取值必须合法 ——
    否则保存时的静默替换会让用户在另一台设备上看到完全不同的画面。
    """
    if not isinstance(value, dict):
        return False
    if not value.keys() <= LIGHTING_THEMES:
        return False
    return all(valid_base_lighting(item) for item in value.values())


# ── 柔光范围

#: 绘制页自身的柔光范围所用保留 scene id。
STUDIO_RANGE_SCENE_ID = "studio-draft"

#: 柔光范围写在场景上的字段名。
LIGHT_REGION_FIELD = "lightRegionOverrides"

#: 撤销（已移除灯具的旧范围）落在 studio_interaction_sync 文档中的字段名。
LIGHT_REGION_ARCHIVE = "lightRangeArchive"

#: 柔光范围与撤销记录的条目上限。
LIGHT_REGION_LIMIT = 1024

#: 参与柔光范围的灯具类型。
LIGHT_FIXTURE_TYPES = frozenset({"downlight", "striplight", "ceilinglight"})

#: 描述符必填字段与区间（键表即白名单）。
LIGHT_REGION_BOUNDS: dict[str, tuple[float, float]] = {
    "width": (0.5, 20),
    "depth": (0.5, 20),
    "rotation": (-180, 180),
    "softness": (0.05, 1),
}

#: 描述符可选数值字段与区间。
OPTIONAL_REGION_BOUNDS: dict[str, tuple[float, float]] = {
    "offsetX": (-100, 100),
    "offsetZ": (-100, 100),
    "heightAbove": (0, 20),
    "heightBelow": (0, 20),
    "heightMin": (0, 20),
    "heightMax": (0, 20),
}

#: 允许的光区形状。
LIGHT_REGION_SHAPES = frozenset({"circle", "square", "ellipse", "strip"})

_MIN_MAX_KEY_LENGTH = 2048


def light_region_key(floor_id: Any, item_id: Any) -> str:
    """柔光范围的稳定键：上游口径的紧凑 JSON 二元数组。"""
    return json.dumps([floor_id, item_id], ensure_ascii=False, separators=(",", ":"))


def scene_light_fixture_keys(scene: dict) -> set[str]:
    """场景中所有可调柔光范围的灯具键。"""
    fixtures: set[str] = set()
    for floor in scene.get("floors", []):
        if not floor.get("id"):
            continue
        for item in floor.get("scene", {}).get("items", []):
            if not item.get("id"):
                continue
            if isinstance(item.get("type"), str) and item["type"] in LIGHT_FIXTURE_TYPES:
                fixtures.add(light_region_key(floor["id"], item["id"]))
    return fixtures


def reconcile_light_regions(
    overrides: dict,
    archive: dict,
    fixtures: set[str],
) -> tuple[dict, dict]:
    """把已不在场景里的范围移入撤销归档，并把重新出现的灯具的旧范围恢复回来。

    ``Keep removed ranges available for undo without charging live fixtures.``
    """
    active: dict = {}
    parked: dict = dict(archive)
    for key, value in overrides.items():
        if key in fixtures:
            active[key] = value
            parked.pop(key, None)
        else:
            parked.pop(key, None)
            parked[key] = value
    for key in reversed(list(parked)):
        if len(active) >= LIGHT_REGION_LIMIT:
            break
        if key not in fixtures:
            continue
        active[key] = parked.pop(key)
    return active, dict(list(parked.items())[-LIGHT_REGION_LIMIT:])


def valid_light_region_overrides(value: Any, *, allow_default: bool = False) -> bool:
    """``{fixtureKey: descriptor | None}`` 是否合法。

    ``descriptor`` 为 ``None`` 表示「恢复模型默认」，仅在 ``allow_default=True`` 时允许。
    """
    if not isinstance(value, dict) or len(value) > LIGHT_REGION_LIMIT:
        return False
    required = set(LIGHT_REGION_BOUNDS) | {"shape"}
    optional = set(OPTIONAL_REGION_BOUNDS) | {"moveCenterEnabled"}

    def in_bounds(item: Any, bounds: tuple[float, float]) -> bool:
        return type(item) in (int, float) and bounds[0] <= item <= bounds[1]

    for key, region in value.items():
        if not isinstance(key, str) or len(key) > _MIN_MAX_KEY_LENGTH:
            return False
        try:
            pair = json.loads(key)
            if (
                not isinstance(pair, list)
                or len(pair) != 2
                or any(not isinstance(part, str) or not 0 < len(part) <= 128 for part in pair)
                or light_region_key(*pair) != key
            ):
                return False
        except (ValueError, RecursionError):
            return False
        if region is None and allow_default:
            continue
        if (
            not isinstance(region, dict)
            or not required <= region.keys()
            or not region.keys() <= required | optional
        ):
            return False
        if region["shape"] not in LIGHT_REGION_SHAPES:
            return False
        if any(not in_bounds(region[name], bounds) for name, bounds in LIGHT_REGION_BOUNDS.items()):
            return False
        if any(not in_bounds(region[name], bounds) for name, bounds in OPTIONAL_REGION_BOUNDS.items() if name in region):
            return False
        if "moveCenterEnabled" in region and not isinstance(region["moveCenterEnabled"], bool):
            return False
        if region.get("heightMin", 0) > region.get("heightMax", 20):
            return False
    return True


# 兼容既有调用：单条描述符校验与归档校验复用统一口径。
def valid_light_region_descriptor(value: Any) -> bool:
    """一份柔光范围描述符是否合法（空对象视为非法）。"""
    return valid_light_region_overrides({light_region_key("floor", "item"): value})


def valid_light_range_archive(value: Any) -> bool:
    """撤销归档 ``{fixtureKey: descriptor | None}`` 是否合法。"""
    return valid_light_region_overrides(value, allow_default=True)


__all__ = [
    "BASE_LIGHTING_BOUNDS",
    "LIGHTING_THEMES",
    "LIGHT_FIXTURE_TYPES",
    "LIGHT_REGION_ARCHIVE",
    "LIGHT_REGION_BOUNDS",
    "LIGHT_REGION_FIELD",
    "LIGHT_REGION_LIMIT",
    "LIGHT_REGION_SHAPES",
    "OPTIONAL_REGION_BOUNDS",
    "STUDIO_RANGE_SCENE_ID",
    "light_region_key",
    "reconcile_light_regions",
    "scene_light_fixture_keys",
    "valid_base_lighting",
    "valid_base_lighting_by_theme",
    "valid_light_range_archive",
    "valid_light_region_descriptor",
    "valid_light_region_overrides",
]
