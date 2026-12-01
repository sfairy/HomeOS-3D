from __future__ import annotations

import math
import re
from typing import Any, TypeVar

from fastapi import HTTPException, status

from ...platform.core.http.errors import BusinessException, ErrorCode, api_error

# ===== doors.py =====
#: 默认开度的合法区间（百分比）。
DOOR_OPENING_RANGE = (0, 100)


def validate_door_openings(document: Any) -> None:
    """遍历草稿里的所有场景，校验门的 ``defaultOpening``。

    场景既可能挂在 ``document['floors'][*]['scene']`` 下（多楼层户型），也可能就是
    ``document`` 本身（单层 / 老版本草稿），与 :func:`validate_window_designs` 同口径。
    """
    if not isinstance(document, dict):
        return
    floors = document.get("floors")
    if isinstance(floors, list):
        scenes = [floor.get("scene") for floor in floors if isinstance(floor, dict)]
    else:
        scenes = [document]
    for scene in scenes:
        if not isinstance(scene, dict) or not isinstance(scene.get("doors"), list):
            continue
        for door in scene["doors"]:
            if not isinstance(door, dict) or "defaultOpening" not in door:
                continue
            opening = door["defaultOpening"]
            # ``type(...) in (int, float)`` 而不是 ``isinstance``：bool 必须被拒绝。
            if type(opening) not in (int, float) or not DOOR_OPENING_RANGE[0] <= opening <= DOOR_OPENING_RANGE[1]:
                raise HTTPException(422, "门的默认开度需在 0–100% 之间。")


# ===== floor_regions.py =====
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


# ===== windows.py =====
#: 支持的窗扇类型。``fixed`` 是固定扇（不可开启），其余四种带开启方式。
WINDOW_KINDS = frozenset({"fixed", "sliding", "casement", "top-hung", "bottom-hung"})

#: 单个分格的最小短边（米）。再小五金件装不下。
MIN_CELL = 0.26

#: 分格树节点上限：n 个叶子的二叉树有 2n-1 个节点，47 = 24 个窗扇。
MAX_NODES = 47

#: 分格树深度上限（防递归爆栈）。
MAX_DEPTH = 24

#: 整窗尺寸允许区间（米）：0.3 m 以下的洞口画不出窗框，20 m 以上必然是误输入。
MIN_SIZE = 0.3
MAX_SIZE = 20.0

#: 设计版本。版本号不匹配时直接拒绝，避免新编辑器写出旧渲染器读不懂的结构。
DESIGN_VERSION = 1

#: 窗扇身份 / 备注的字数上限（按字符计，不是字节）。
MAX_IDENTITY = 80
MAX_REMARKS = 96
MAX_REMARK_TEXT = 60

_DEFAULT_MESSAGE = "自定义窗户结构无效。"


def _number(value: Any) -> bool:
    """是否为有限数字（``bool`` 不算数字）。"""
    if type(value) not in (int, float):
        return False
    try:
        return math.isfinite(value)
    except OverflowError:
        return False


def _require(condition: Any, message: str = _DEFAULT_MESSAGE) -> None:
    if not condition:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=message)


_ValueT = TypeVar("_ValueT")


def _require_present(value: _ValueT | None, message: str = _DEFAULT_MESSAGE) -> _ValueT:
    """``_require(value is not None, ...)`` 的返回值版。

    类型检查器不会把 ``_require(...)`` 这种「条件 + 抛异常」的调用当成 ``assert``，
    也拿不到参数里的窄化，于是后面每次 ``wall.get(...)`` 都被判成可选链访问。
    把校验过的值返回出去，窄化就落在赋值语句上（``wall = _require_present(...)``）。
    """
    if value is None:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=message)
    return value


def _is_hung(kind: Any) -> bool:
    return kind in ("top-hung", "bottom-hung")


def validate_window_design(design: Any, width: Any, height: Any) -> None:
    """校验一棵窗型设计树；``width`` / ``height`` 是该窗户的外框尺寸（米）。"""
    _require(isinstance(design, dict))
    _require(design.get("version") == DESIGN_VERSION, "窗型版本不兼容，请使用支持此版本的编辑器。")
    _require(design.get("mode") in ("ordinary", "custom"))
    _require(type(design.get("interiorSide")) is int)
    _require(design["interiorSide"] in (-1, 1))
    direction = design.get("wallDirection", 1)
    _require(type(direction) is int and direction in (-1, 1), "窗型朝向无效。")
    _require(all(_number(size) and MIN_SIZE <= size <= MAX_SIZE for size in (width, height)))

    identifiers: set[str] = set()
    count = 0

    def unique(value: Any) -> None:
        _require(isinstance(value, str) and 0 < len(value) <= MAX_IDENTITY, "窗扇身份无效或重复。")
        _require(value not in identifiers, "窗扇身份无效或重复。")
        identifiers.add(value)

    def visit(node: Any, cell_width: float, cell_height: float, depth: int) -> None:
        nonlocal count
        count += 1
        _require(isinstance(node, dict))
        _require(depth <= MAX_DEPTH, "窗型最多支持 24 个分格。")
        _require(count <= MAX_NODES, "窗型最多支持 24 个分格。")
        unique(node.get("id"))
        if "children" in node:
            children = node["children"]
            ratio = node.get("ratio")
            axis = node.get("axis")
            _require(axis in ("x", "y"))
            _require(_number(ratio) and 0 < ratio < 1)
            _require(isinstance(children, list) and len(children) == 2, "分隔参数无效。")
            for index, child in enumerate(children):
                fraction = ratio if index == 0 else 1 - ratio
                visit(
                    child,
                    cell_width * fraction if axis == "x" else cell_width,
                    cell_height * fraction if axis == "y" else cell_height,
                    depth + 1,
                )
            return

        kind = node.get("kind")
        panels = node.get("panelIds")
        angle = node.get("angle")
        _require(
            isinstance(kind, str)
            and kind in WINDOW_KINDS
            and node.get("hinge") in ("left", "right")
            and node.get("swing") in ("in", "out")
            and node.get("slide") in ("left", "right")
            and type(node.get("count")) is int
            and node["count"] in (2, 3)
            and _number(angle)
            and 10 <= angle <= (90 if _is_hung(kind) else 170)
            and isinstance(panels, list),
            "窗扇参数无效。",
        )
        _require(len(panels) == node["count"], "窗扇参数无效。")
        for panel in panels:
            unique(panel)
        opening = node.get("defaultOpening", 0)
        _require(_number(opening) and 0 <= opening <= 100, "默认开度需在 0–100% 之间。")
        # 推拉组是「一格里再并排 n 扇」，所以宽度下限按扇数翻倍；高度对所有窗型一致。
        _require(
            cell_width + 1e-8 >= MIN_CELL * (node["count"] if kind == "sliding" else 1),
            "分格过小，请先扩大窗户或减少分格。",
        )
        _require(cell_height + 1e-8 >= MIN_CELL, "分格过小，请先扩大窗户或减少分格。")

    # 普通窗型（``ordinary``）只是「切回自定义前的占位树」，不含真实尺寸：用 20×20 的
    # 上限尺寸校验，避免 0.3 m 的普通窗户被分格规则误杀。
    dormant = design["mode"] == "ordinary"
    visit(
        design.get("layout"),
        MAX_SIZE if dormant else width,
        MAX_SIZE if dormant else height,
        0,
    )

    remarks = design.get("sashRemarks", {})
    _require(isinstance(remarks, dict), "窗扇备注无效。")
    _require(len(remarks) <= MAX_REMARKS, "窗扇备注无效。")
    for key, value in remarks.items():
        _require(isinstance(key, str) and 0 < len(key) <= MAX_IDENTITY, "窗扇备注无效。")
        _require(isinstance(value, str) and len(value) <= MAX_REMARK_TEXT, "窗扇备注最多 60 个字。")


def validate_window_designs(document: Any) -> None:
    """遍历草稿里的所有场景，校验带 ``windowDesign`` 的窗户。

    场景既可能挂在 ``document['floors'][*]['scene']`` 下（多楼层户型），也可能就是
    ``document`` 本身（单层 / 老版本草稿）。只校验墙体开洞里的窗户 —— 那是唯一带
    ``windowDesign`` 的来源，放置式窗户没有可校验的结构。
    """
    if not isinstance(document, dict):
        return
    floors = document.get("floors")
    if isinstance(floors, list):
        scenes = [floor.get("scene") for floor in floors if isinstance(floor, dict)]
    else:
        scenes = [document]
    for scene in scenes:
        if not isinstance(scene, dict) or not isinstance(scene.get("windows"), list):
            continue
        for index, window in enumerate(scene["windows"]):
            if not isinstance(window, dict) or "windowDesign" not in window:
                continue
            # 文案必须指名是哪一扇：一个户型十几扇窗，只说「自定义窗户超出墙体」时
            # 用户既不知道改哪扇，也不知道差多少毫米（现场是 7.000 m 窗塞
            # 6.997 m 墙，差 3 mm，看上去完全像按钮坏了）。
            label = f"窗户「{remark}」" if (remark := window.get("remark")) else f"第 {index + 1} 扇窗户"
            design = window["windowDesign"]
            try:
                validate_window_design(design, window.get("width"), window.get("height"))
            except HTTPException as error:
                raise HTTPException(error.status_code, f"{label}：{error.detail}") from None
            if design["mode"] != "custom":
                continue
            walls = scene.get("walls", [])
            _require(isinstance(walls, list))
            wall = _require_present(
                next(
                    (
                        candidate
                        for candidate in walls
                        if isinstance(candidate, dict) and candidate.get("id") == window.get("wallId")
                    ),
                    None,
                ),
                f"{label}：缺少所在墙体。",
            )
            calibration = scene.get("calibration") or {}
            _require(isinstance(calibration, dict))
            pixels_per_meter = calibration.get("pixelsPerMeter") or 100
            _require(
                _number(pixels_per_meter) and pixels_per_meter > 0 and _number(wall.get("height")),
                f"{label}：墙体尺寸无效，无法校验窗洞。",
            )
            start = wall.get("start", {})
            end = wall.get("end", {})
            _require(
                isinstance(start, dict) and isinstance(end, dict),
                f"{label}：墙体坐标无效，无法校验窗洞。",
            )
            coordinates = [start.get("x"), start.get("y"), end.get("x"), end.get("y")]
            _require(
                all(_number(coordinate) for coordinate in coordinates),
                f"{label}：墙体坐标无效，无法校验窗洞。",
            )
            length = math.hypot(end["x"] - start["x"], end["y"] - start["y"]) / pixels_per_meter
            sill = window.get("sill", 0)
            _require(_number(sill), f"{label}：窗台高度无效。")
            # 与前端 `windowSceneError` 一样拆成三条独立判据：合在一条 `and` 里
            # 只能给一句「请先调整窗宽、窗高或窗台」，用户得自己猜是哪条越界。
            _require(
                sill >= 0,
                f"{label}：窗台高度不能为负，请先调整窗台。",
            )
            _require(
                window["width"] <= length + 1e-6,
                f"{label}：超出墙体：窗宽 {round(window['width'] * 1000)} mm，"
                f"墙长只有 {round(length * 1000)} mm。请先缩窄窗宽或加长墙体。",
            )
            _require(
                sill + window["height"] <= wall["height"] + 1e-6,
                f"{label}：超出墙体：窗顶 {round((sill + window['height']) * 1000)} mm，"
                f"墙高只有 {round(wall['height'] * 1000)} mm。请先降低窗高或窗台。",
            )
