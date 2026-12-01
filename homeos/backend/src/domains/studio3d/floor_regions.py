from __future__ import annotations

import re
from typing import Any

from ...platform.core.http.errors import BusinessException, ErrorCode, api_error

#: 铺面枚举。与前端 `FLOOR_FINISHES` 逐项一致。
FLOOR_FINISHES = frozenset({"theme", "wood", "tile"})

#: 色档上下限。与前端 `FLOOR_TONE_LIMIT` 一致（从 ±5 扩到 ±20）。
#: 前端在 +5 以上会按基色剩余亮度压缩明度，后端只管范围，不复制压缩曲线。
FLOOR_TONE_LIMIT = 20

#: 色档挂载的风格。与前端 `FLOOR_TONE_STYLES` 逐项一致。
#:
#: 0.9.1 起色档是**分区级 × 主题级**的：同一块地面在三种风格下可以各存一档，
#: 切换风格不会互相覆盖。旧文档里的楼层级 `floorFinishTones{wood,tile}` 仍然接受
#: （见 :func:`_validate_tones`），由前端在读取时按 `toneKind` 展开。
FLOOR_TONE_STYLES = ("default", "warm-wood", "natural-wood")

#: 旧口径的两个色档键。只用于兼容读取，新写入一律走分区 `tones`。
_LEGACY_TONE_KINDS = ("wood", "tile")

#: 单层分区数 / 单环点数 / 单层洞口环数上限（与前端同口径，防外部注入撑爆载荷）。
MAX_REGIONS = 128
MAX_RING_POINTS = 512
MAX_HOLES = 32

#: 分区 id：与前端 `REGION_ID` 同正则。
_REGION_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$")
_MAX_COORD = 1e6


def _invalid(reason: str) -> BusinessException:
    return BusinessException(ErrorCode.VALIDATION_FAILED, api_error("STUDIO3D_FLOOR_REGION_INVALID", reason), 422)


def _is_number(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _valid_tone(value: Any) -> bool:
    """色档必须是**整数**（`bool` 不算）且在 ±``FLOOR_TONE_LIMIT`` 内。

    整数而不是浮点：档位是给用户点的离散刻度，接受 2.5 会让「同一档」在
    不同写入方之间产生无意义的漂移（前端夹取时又会取整，等于悄悄改用户数据）。
    """
    if isinstance(value, bool) or not isinstance(value, int):
        return False
    return -FLOOR_TONE_LIMIT <= value <= FLOOR_TONE_LIMIT


def _validate_region_tones(tones: object, floor_label: str, index: int) -> None:
    """分区级色档：``{style: int}``，键必须落在 :data:`FLOOR_TONE_STYLES`。"""
    if tones is None:
        return
    if not isinstance(tones, dict):
        raise _invalid(f"{floor_label}第 {index + 1} 块地面分区的深浅格式无效。")
    for style, value in tones.items():
        if style not in FLOOR_TONE_STYLES:
            raise _invalid(f"{floor_label}第 {index + 1} 块地面分区存在未知的主题色档：{style}。")
        if not _valid_tone(value):
            raise _invalid(f"{floor_label}的铺面深浅超出 ±{FLOOR_TONE_LIMIT}，且必须是整数。")


def _valid_ring(ring: object) -> bool:
    """环必须是 ≥3 个有限点，且不得有连续重复点。"""
    if not isinstance(ring, list) or not (3 <= len(ring) <= MAX_RING_POINTS):
        return False
    previous: tuple[float, float] | None = None
    for point in ring:
        if not isinstance(point, dict):
            return False
        x, y = point.get("x"), point.get("y")
        if not _is_number(x) or not _is_number(y):
            return False
        if abs(x) > _MAX_COORD or abs(y) > _MAX_COORD:
            return False
        current = (float(x), float(y))
        if previous is not None and abs(previous[0] - current[0]) < 1e-6 and abs(previous[1] - current[1]) < 1e-6:
            return False
        previous = current
    return True


def _validate_region(region: object, index: int) -> None:
    if not isinstance(region, dict):
        raise _invalid(f"第 {index + 1} 块地面分区格式无效。")
    ident = region.get("id")
    if not isinstance(ident, str) or not _REGION_ID.fullmatch(ident):
        raise _invalid(f"第 {index + 1} 块地面分区的 id 无效。")
    finish = region.get("finish")
    if finish not in FLOOR_FINISHES:
        raise _invalid(f"第 {index + 1} 块地面分区的铺面类型无效。")
    if not _valid_ring(region.get("outline")):
        raise _invalid(f"第 {index + 1} 块地面分区的轮廓无效（至少需要 3 个不同位置的点）。")
    holes = region.get("holes", [])
    if holes is None:
        holes = []
    if not isinstance(holes, list) or len(holes) > MAX_HOLES:
        raise _invalid(f"第 {index + 1} 块地面分区的洞口数量无效。")
    for ring in holes:
        if not _valid_ring(ring):
            raise _invalid(f"第 {index + 1} 块地面分区有无效的洞口轮廓。")
    _validate_region_tones(region.get("tones"), "", index)


def _validate_tones(tones: object, floor_label: str) -> None:
    """楼层级色档（旧口径，只读兼容）。

    键不限定为 ``wood`` / ``tile``：外部写入方可能已经按主题存了三键。
    这里只校验「值必须是 ±LIMIT 内的整数」，键的语义由前端换算。

    与分区级 :func:`_valid_tone` 的唯一差别：这里**容忍整数值的浮点**
    （旧写入方序列化过 `2.0`）。新写入的分区色档不接受浮点。
    """
    if tones is None:
        return
    if not isinstance(tones, dict):
        raise _invalid(f"{floor_label}的铺面深浅格式无效。")
    for _key, value in tones.items():
        if value is None:
            continue
        if isinstance(value, float) and value.is_integer():
            value = int(value)
        if not _valid_tone(value):
            raise _invalid(f"{floor_label}的铺面深浅超出 ±{FLOOR_TONE_LIMIT}，且必须是整数。")


def iter_floor_scenes(scene: object) -> list[tuple[dict, dict]]:
    """产出 ``(floor_record, floor_scene)``；单层老文档没有 ``floors`` 时把根当唯一楼层。"""
    if not isinstance(scene, dict):
        return []
    floors = scene.get("floors")
    if not isinstance(floors, list):
        return []
    pairs: list[tuple[dict, dict]] = []
    for floor in floors:
        if not isinstance(floor, dict):
            continue
        nested = floor.get("scene")
        pairs.append((floor, nested if isinstance(nested, dict) else {}))
    return pairs


def validate_floor_regions(scene: object) -> None:
    """校验整份文档里的分区与色档。不合法直接 422（带稳定 ``apiErrorCode``）。"""
    for index, (floor, _nested) in enumerate(iter_floor_scenes(scene)):
        regions = floor.get("floorRegions")
        label = str(floor.get("name") or f"第 {index + 1} 层")
        if regions is not None:
            if not isinstance(regions, list):
                raise _invalid(f"{label}的地面分区格式无效。")
            if len(regions) > MAX_REGIONS:
                raise _invalid(f"{label}的地面分区超过 {MAX_REGIONS} 块。")
            seen: set[str] = set()
            for region_index, region in enumerate(regions):
                _validate_region(region, region_index)
                ident = region["id"]
                if ident in seen:
                    raise _invalid(f"{label}存在重复的地面分区 id。")
                seen.add(ident)
        _validate_tones(floor.get("floorFinishTones"), label)
        # 地暖盘管显示开关：跟着楼层走，必须是布尔（字符串会让前端 `=== true` 失效）。
        if "underfloorHeating" in floor and not isinstance(floor.get("underfloorHeating"), bool):
            raise _invalid(f"{label}的地暖盘管开关需要是布尔值。")


def _copy_with(floor: dict, key: str, value: Any) -> dict:
    merged = dict(floor)
    merged[key] = value
    return merged


def _retain_region_tones(previous_regions: object, regions: list[Any]) -> tuple[list[Any], bool]:
    """把「新写入省略了、但上一版同 id 分区有」的 ``tones`` 补回去。

    与楼层级字段同一语义：**缺失才补，显式存在（含 ``{}``）尊重写入方**。
    分区按 ``id`` 对齐；新分区不补。
    """
    if not isinstance(previous_regions, list):
        return regions, False
    previous = {
        str(region.get("id")): region
        for region in previous_regions
        if isinstance(region, dict) and isinstance(region.get("id"), str)
    }
    if not previous:
        return regions, False
    changed = False
    retained: list[Any] = []
    for region in regions:
        if not isinstance(region, dict) or "tones" in region:
            retained.append(region)
            continue
        source = previous.get(str(region.get("id")))
        tones = source.get("tones") if source is not None else None
        if not isinstance(tones, dict) or not tones:
            retained.append(region)
            continue
        retained.append({**region, "tones": tones})
        changed = True
    return retained, changed


def retain_omitted_floor_finishes(previous_scene: object, scene: dict) -> dict:
    """把「新写入省略了、但上一版有」的分区 / 色档补回去。

    语义：
    - 字段**缺失**（key 不在对象里）→ 用上一版同 id 楼层的值；
    - 字段**显式存在**（哪怕是 ``[]`` / ``{}``）→ 尊重新值，不补。
    - 楼层按 ``id`` 对齐；新楼层（上一版没有）不补。

    返回新的 ``scene``（不改入参），方便调用方对比「是否发生保留」。
    """
    if not isinstance(previous_scene, dict) or not isinstance(scene, dict):
        return scene
    previous_floors = {str(floor.get("id") or ""): floor for floor, _nested in iter_floor_scenes(previous_scene)}
    floors = scene.get("floors")
    if not isinstance(floors, list) or not previous_floors:
        return scene
    changed = False
    retained: list[Any] = []
    for floor in floors:
        if not isinstance(floor, dict):
            retained.append(floor)
            continue
        source = previous_floors.get(str(floor.get("id") or ""))
        if source is None:
            retained.append(floor)
            continue
        merged = floor
        if "floorRegions" in merged:
            # 分区本身显式存在：只补「同一分区缺 tones」的情况（见 `_retain_region_tones`）。
            regions = merged.get("floorRegions")
            if isinstance(regions, list):
                retained_regions, regions_changed = _retain_region_tones(source.get("floorRegions"), regions)
                if regions_changed:
                    merged = _copy_with(merged, "floorRegions", retained_regions)
                    changed = True
        elif "floorRegions" in source:
            merged = _copy_with(merged, "floorRegions", source.get("floorRegions"))
            changed = True
        if "floorFinishTones" not in merged and "floorFinishTones" in source:
            merged = _copy_with(merged, "floorFinishTones", source.get("floorFinishTones"))
            changed = True
        retained.append(merged)
    if not changed:
        return scene
    result = dict(scene)
    result["floors"] = retained
    return result


__all__ = [
    "FLOOR_FINISHES",
    "FLOOR_TONE_LIMIT",
    "FLOOR_TONE_STYLES",
    "iter_floor_scenes",
    "retain_omitted_floor_finishes",
    "validate_floor_regions",
]
