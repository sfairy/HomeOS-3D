"""Studio 3D 删除级联清理：把 3D 场景里被删掉的物件/灯组/门/窗扇/楼层从项目交互配置中摘除。

原 ``modules/interaction3d/studio_cleanup.py`` 已并入本模块（C1），那里只保留了
一段时间的 re-export 垫片，随零引用清理一并删除。这里只保留业务规则：

- ``identities`` 决定「哪些绑定目标被删了」（模型、灯组、门、窗扇，以及**楼层本身**）；
- ``remove_bindings`` 是「摘除」的唯一实现：删除级联与显式修复共用同一套集合与
  窗帘组清理口径，只改交互配置，绝不碰实体或设备状态；
- ``plan_cleanup`` 产出新文档、可回滚归档与影响清单；
- ``repair_binding_document`` 产出「只读修复预览」（改了哪几项、为什么失效），
  真正落库仍走项目编辑器的 PUT，历史与乐观锁不变；
- ``confirmation_token`` 给「一次删除影响多个项目」的场景做一次性确认凭据。

行为约束（与迁移前一致）：快照文件缺失的组件仍然不改变其绑定 —— 宁可留下不可达
绑定，也不凭缺失文件误删用户配置；区别是现在会记录警告，而不是静默跳过。
静默跳过会让「删了家具、但项目里的交互项还在」这类反馈无从排查。
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
from collections.abc import Iterable
from copy import deepcopy
from typing import Any

from fastapi import HTTPException, status

from . import draft_repository
from ....platform.contracts.scene_components import (
    GENERIC_DEVICE_COLLECTIONS,
    MEDIA_DEVICE_COLLECTIONS,
    canonical_door_id,
    configuration_location,
    courtyard_gate_model_ids,
    module_components,
    scene_snapshot_file,
    window_targets,
)

logger = logging.getLogger(__name__)

#: 户型快照里标记来源的键：``'template'`` 表示随包分发的模板户型（不可编辑，也不会跟着用户的 3D 绘制草稿走）；缺省表示用户自己绘制的户型。
SCENE_SOURCE_KEY = "interaction3dSource"

#: 交互配置里各集合的绑定口径。顺序即「摘除记录」的输出顺序，保持稳定便于前端 diff。
COLLECTIONS = (
    ("lights",),
    ("environment", "airConditioners"),
    ("environment", "airers"),
    ("environment", "fans"),
    ("environment", "exhaustFans"),
    ("environment", "airPurifiers"),
    ("environment", "waterHeaters"),
    ("environment", "curtains"),
    ("environment", "windowOpeners"),
    ("environment", "doorOpeners"),
    ("environment", "temperatureHumidity"),
    ("devices", "nas"),
    *(("devices", key) for key in MEDIA_DEVICE_COLLECTIONS),
    ("devices", "speakers"),
    ("devices", "vacuums"),
    *(("devices", key) for key in GENERIC_DEVICE_COLLECTIONS),
    ("security", "alarms"),
    ("security", "cameras"),
    ("security", "presenceSensors"),
    ("security", "locks"),
    ("security", "windows"),
)

#: 主设备显示名有 128 字符上限的集合。
PRIMARY_DEVICE_NAMES = frozenset(
    {("environment", key) for key in ("airConditioners", "heatingBoilers", "fans", "exhaustFans", "airPurifiers", "waterHeaters")}
    | {("devices", "vacuums"), ("security", "presenceSensors")}
    | {("devices", key) for key in GENERIC_DEVICE_COLLECTIONS}
)

#: 带 ``extraDevices`` 的集合：附加设备的显示名上限 256 字符。
EXTRA_DEVICE_COLLECTIONS = frozenset(
    {("environment", key) for key in ("airConditioners", "heatingBoilers", "airers", "fans", "exhaustFans", "airPurifiers", "waterHeaters")}
    | {("devices", key) for key in GENERIC_DEVICE_COLLECTIONS}
)

#: 「绑定在楼层上」而不是绑定在某个模型上的集合：整层温湿度、整层报警。它们的绑定键是 ``(floorId, 'floor', floorId)``。
FLOOR_COLLECTIONS = frozenset({("security", "alarms"), ("environment", "temperatureHumidity")})

#: 绑定在**窗扇**上的集合：钥匙是 ``window:{windowId}:{sashId}``。
WINDOW_COLLECTIONS = frozenset({("security", "windows"), ("environment", "windowOpeners")})

#: 绑定在**门**上的集合：钥匙是 ``door:{doorId}``（与 ``security.locks`` 同一身份空间）。必须与 :func:`binding_key` 的 ``door`` 分支配套：只加进 COLLECTIONS 而不给它定身份，每次保存都会被判成孤儿而删掉。
DOOR_COLLECTIONS = frozenset({("environment", "doorOpeners")})


def identities(scene) -> set[tuple[str, str, str]]:
    """场景中所有「可被交互配置绑定」的目标身份：`(floorId, kind, id)`。

    kind 取 `floor` / `model` / `light` / `door` / `window`：门用 `door:<id>` 前缀，
    窗扇用 :func:`window_targets` 的 ``window:{窗}：{扇}`` 身份，避免与同层模型 id 撞车。
    缺 id 的条目直接丢弃 —— 没有身份就无法判断它是否被删。
    """
    result: set[tuple[str, str, str]] = set()
    for floor in (scene or {}).get("floors", []):
        if not isinstance(floor, dict) or not floor.get("id"):
            continue
        result.add((floor["id"], "floor", floor["id"]))
        # 先落成变量再窄化：``floor.get("scene")`` 是 ``Unknown | None``，直接在条件表达式里 isinstance 判不干净 —— 检查器拿不到同一个值，``payload`` 会留成``Unknown | dict | None``，后面每次 ``.get`` 都报可选链访问。
        payload = floor.get("scene")
        if not isinstance(payload, dict):
            payload = {}
        for kind, field in (("model", "items"), ("light", "lightGroups")):
            result.update((floor["id"], kind, item["id"]) for item in payload.get(field, []) if item.get("id"))
        result.update(
            (floor["id"], "door", f"door:{item['id']}") for item in payload.get("doors", []) if item.get("id")
        )
        result.update((floor["id"], "door", model_id) for model_id in courtyard_gate_model_ids(payload))
        # 窗扇：只有「自定义窗型 + 版式 v1」的窗才有可绑定的叶子窗扇。``window_targets`` 是单场景视角（校验开窗器时按楼层取 scene），这里补齐 floorId，让它与其它绑定身份同构。
        result.update((floor["id"], "window", model_id) for model_id in window_targets(payload))
    return result


def collection(properties, path):
    """按 `path` 取 `(父容器, 列表)`，供调用方原地改写 `父容器[path[-1]]`。

    注意：中间层级缺失时返回的是一个**游离**的空 dict，对其写回不会影响 `properties`。
    这是刻意的 —— 项目里没有该集合时本来就不该凭空造出一层。
    """
    parent = properties
    for key in path[:-1]:
        parent = parent.get(key, {})
    return (parent, parent.get(path[-1], []))


def binding_key(item, path):
    """交互项 → 它绑定的目标身份（与 `identities()` 的三元组同构）。

    分五档，顺序即优先级：

    - 楼层级控件（``security.alarms`` / ``temperatureHumidity``）绑楼层；
    - 锁绑门、开窗器/窗磁绑窗扇（都用 ``modelId``，语义由集合决定）；
    - 灯绑灯组、其余绑模型；
    - 绑定键缺失时返回含 `None` 的元组，天然匹配不上任何目标。
    """
    if path in FLOOR_COLLECTIONS:
        return (item.get("floorId"), "floor", item.get("floorId"))
    if path == ("security", "locks"):
        model_id = item.get("modelId")
        return (
            item.get("floorId"),
            "door",
            canonical_door_id(model_id) if isinstance(model_id, str) and model_id else model_id,
        )
    if path in WINDOW_COLLECTIONS:
        return (item.get("floorId"), "window", item.get("modelId"))
    # 开门器与锁共用「门」这个身份空间：墙体门 `door:{id}`、庭院门 `courtyard-gate:{id}`。容错补前缀：校验层允许裸门 id（上层会补），若有人存了裸 id 而不补，身份就会永远对不上、每次保存都被当孤儿删掉。
    if path in DOOR_COLLECTIONS:
        model_id = item.get("modelId")
        if isinstance(model_id, str) and model_id:
            model_id = canonical_door_id(model_id)
        return (item.get("floorId"), "door", model_id)
    return (
        item.get("floorId"),
        "light" if path == ("lights",) else "model",
        item.get("groupId") if path == ("lights",) else item.get("modelId"),
    )


def _hashable(values):
    """把值收成集合；遇到不可哈希元素返回 None（调用方回退逐项比较）。"""
    result = set()
    for value in values:
        try:
            result.add(value)
        except TypeError:
            return None
    return result


def _binding_present(items, item, path, key):
    ids = _hashable(other.get("id") for other in items)
    if ids is not None and item.get("id") in ids:
        return True
    if path in FLOOR_COLLECTIONS:
        return False
    keys = _hashable(binding_key(other, path) for other in items)
    if keys is None:
        return any(other.get("id") == item.get("id") or binding_key(other, path) == tuple(key) for other in items)
    return tuple(key) in keys


def remove_bindings(
    properties,
    predicate,
    *,
    removed_floors: frozenset[str] | set[str] = frozenset(),
    positions: dict[int, dict] | None = None,
):
    """在调用方传入的副本上原地摘除绑定，返回**精确的**被删记录供撤销/前端展示。

    删除级联与显式修复共用这一处集合清理 + 窗帘组清理口径。只动交互配置，绝不碰
    实体或设备状态。返回 ``[(path, item, key)]``：``key`` 是绑定身份三元组，
    ``None`` 表示窗帘组或灯光组合（它们没有单一绑定身份）。
    """
    removed: list[tuple[tuple, dict, tuple | None]] = []
    curtain_ids: set[str] = set()
    for parts in COLLECTIONS:
        parent, items = collection(properties, parts)
        deleted: list[dict] = []
        kept: list[dict] = []
        for index, item in enumerate(items):
            if isinstance(item, dict) and predicate(item, parts):
                deleted.append(item)
                if positions is not None:
                    position = {"position": index}
                    positions[id(item)] = position
                    if index and isinstance(items[index - 1], dict):
                        position["previousId"] = items[index - 1].get("id")
                    if index + 1 < len(items) and isinstance(items[index + 1], dict):
                        position["nextId"] = items[index + 1].get("id")
            else:
                kept.append(item)
        if not deleted:
            continue
        parent[parts[-1]] = kept
        removed.extend((parts, item, binding_key(item, parts)) for item in deleted)
        if parts == ("environment", "curtains"):
            curtain_ids.update(item["id"] for item in deleted)
    lost = {item["id"] for parts, item, _ in removed if parts == ("lights",) and isinstance(item.get("id"), str)}
    if lost:
        kept_groups = []
        for index, group in enumerate(collection(properties, ("lightCombinations",))[1]):
            ids = group.get("memberIds") if isinstance(group, dict) else None
            if isinstance(ids, list) and all(isinstance(mid, str) for mid in ids) and lost.intersection(ids):
                rest = [mid for mid in ids if mid not in lost]
                if len(rest) >= 2:
                    kept_groups.append({**group, "memberIds": rest})
                removed.append((("lightCombinations",), group, None))
                if positions is not None:
                    positions[id(group)] = {"remainingMembers": rest, "position": index}
            else:
                kept_groups.append(group)
        if "lightCombinations" in properties:
            properties["lightCombinations"] = kept_groups
    environment = properties.get("environment", {})
    groups = environment.get("curtainGroups", [])

    def broken_group(group):
        return isinstance(group, dict) and (
            group.get("floorId") in removed_floors
            or (isinstance(group.get("memberIds"), list) and any(member in curtain_ids for member in group["memberIds"]))
        )

    broken = [group for group in groups if broken_group(group)]
    if broken:
        environment["curtainGroups"] = [group for group in groups if group not in broken]
        removed.extend((("environment", "curtainGroups"), group, None) for group in broken)
    return removed


def is_template_scene(snapshot) -> bool:
    """户型快照是不是「随包模板」：模板户型不跟着用户的可编辑草稿走。

    只认显式来源标记。旧快照没有标记时按用户户型处理 —— 宁可多校验一次，
    也不要把用户的房子当成模板而跳过清理。
    """
    return isinstance(snapshot, dict) and snapshot.get(SCENE_SOURCE_KEY) == "template"


def _binding_conflict(message: str) -> HTTPException:
    """``STUDIO3D_BINDING_CONFLICT`` 的唯一构造点（文案由调用方给）。"""
    return HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail={"code": "STUDIO3D_BINDING_CONFLICT", "message": message},
    )


def _load_snapshot(path, *, strict: bool, errors: dict | None = None, scene_id: str | None = None) -> dict | None:
    """读一份户型快照；读不出来时 ``strict`` 抛 409，否则记 warning 并返回 ``None``。

    ``None`` 在调用方一律按「未知来源」处理（跳过校验、不允许据此做破坏性修复）。
    """
    try:
        snapshot = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(snapshot, dict):
            raise ValueError("invalid snapshot")
    # `# fmt: skip`：括号不能省，否则 ruff format（target py314）会按 PEP 758
    # 改写成无括号形式，而 Cython 3.3.0 会把后者按 `except A as B:` 误解析（3 个以上的异常名则直接解析失败）。守卫见 gate:infra 的 check:cython。
    except (OSError, UnicodeDecodeError, ValueError):  # fmt: skip
        if errors is not None and scene_id is not None:
            errors[scene_id] = "保存的户型来源无法读取。请从「户型与布局」重新载入对应户型，再检查。"
        elif strict:
            raise _binding_conflict("户型来源无法读取，未清理任何配置。请先检查或重新载入户型。") from None
        else:
            logger.warning("3D 交互场景快照无法解析，跳过绑定校验：%s", path, exc_info=True)
        return None
    return snapshot


def current_binding_sources(settings, database, scene_ids: Iterable[str], *, strict: bool = False, errors: dict | None = None):
    """本次保存/修复使用的「权威户型身份」：``{sceneId: set[身份] | None}``。

    必须在资产写锁内调用。当前草稿（``studio_drafts``）优先；模板快照永远不跟随
    可编辑草稿，直接用快照自身。未知来源（快照缺失/不可解析）返回 ``None`` ——
    保存侧保持旧行为（跳过校验），但**不允许**据此做破坏性修复。

    ``strict=True`` 时，「快照坏了」直接 409 而不是跳过：修复会把配置真的删掉，
    证明不了户型现状就不许动手。
    """
    sources: dict[str, set | None] = {}
    current: dict | None = None
    loaded = False
    for scene_id in dict.fromkeys(scene_ids):
        sources[scene_id] = None
        if not isinstance(scene_id, str) or re.fullmatch("[a-f0-9]{32}", scene_id) is None:
            continue
        path = scene_snapshot_file(settings, scene_id)
        if path is None:
            continue
        snapshot = _load_snapshot(path, strict=strict, errors=errors, scene_id=scene_id)
        if snapshot is None or is_template_scene(snapshot):
            continue
        if not loaded:
            current = _current_draft_scene(database)
            loaded = True
        scene = current
        if scene is None:
            scene = snapshot.get("scene")
            if not isinstance(scene, dict):
                logger.warning("3D 交互场景快照缺少 scene（旧格式），跳过绑定校验：%s", path)
                continue
        try:
            sources[scene_id] = identities(scene)
        except (OSError, UnicodeDecodeError, ValueError, TypeError, KeyError, AttributeError) as error:
            if errors is not None:
                errors[scene_id] = "无法核对最新户型。请打开户型绘制，确认户型可加载并保存后再检查。"
            else:
                raise _binding_conflict("无法核对最新户型，请先打开户型绘制检查，再保存新增或复制的 3D 配置。") from error
    return sources


def _current_draft_scene(database) -> dict | None:
    """当前可编辑户型草稿的 scene；没有草稿返回 ``None``。

    读不出来（草稿损坏）不能当成「没有草稿」放行 —— 那就是「证明不了就不许写」。
    """
    try:
        snapshot = draft_repository.read_snapshot(database)
    except HTTPException as error:
        raise _binding_conflict("无法核对最新户型，请先打开户型绘制检查，再保存新增或复制的 3D 配置。") from error
    return snapshot.scene if snapshot is not None else None


def _binding_reference_map(document):
    """文档里所有「交互项 → 绑定的户型身份」，键为 ``(sceneId, (floorId, kind, id))``。

    值与 ``identities()`` 同构，因此可以直接和「当前户型图的身份集合」求差；
    ``label`` 只用于错误文案，取交互项自己的 label / id。
    """
    result = {}
    for _, component in module_components(document or {}):
        properties = component.get("properties") or {}
        scene_id = properties.get("sceneId") or ""
        if not isinstance(scene_id, str) or re.fullmatch("[a-f0-9]{32}", scene_id) is None:
            continue
        for parts in COLLECTIONS:
            _, items = collection(properties, parts)
            for item in items:
                if not isinstance(item, dict):
                    continue
                key = (scene_id, tuple(binding_key(item, parts)))
                result[key] = item.get("label") or item.get("id") or ""
    return result


def new_binding_references(document, previous=None):
    """``document`` 里**新出现**的绑定引用：``[(sceneId, key, label)]``。

    只检查新增身份是刻意的：普通保存会带上历史遗留的失效绑定（删过的模型），
    全部重校验会让「任何一次保存」都失败。真正需要拦的是撤销 / 粘贴 / 复制把已经
    删掉的模型、楼层、灯组、门又绑回来。
    """
    before = _binding_reference_map(previous)
    return [
        (scene_id, key, label)
        for (scene_id, key), label in _binding_reference_map(document).items()
        if (scene_id, key) not in before
    ]


def require_current_binding_references(settings, database, references) -> None:
    """新增绑定必须存在于**当前**户型图，否则 409 ``STUDIO3D_BINDING_CONFLICT``。

    锁由调用方一直持有到项目提交（共享同一条资产写锁）：校验与写库之间不能插进
    一次户型保存，否则校验通过的是「刚才那一版」户型。
    """
    if not references:
        return
    sources = current_binding_sources(settings, database, (reference[0] for reference in references))
    missing = [
        (scene_id, key, label)
        for scene_id, key, label in references
        if sources.get(scene_id) is not None and key not in sources[scene_id]
    ]
    if not missing:
        return
    # 文案只点名第一个失效项；完整清单在 detail.bindings 里交给前端逐条展示。
    label = missing[0][2]
    raise HTTPException(
        status_code=status.HTTP_409_CONFLICT,
        detail={
            "code": "STUDIO3D_BINDING_CONFLICT",
            "message": (
                f"户型已更新，‘{label}’关联的模型或楼层已不存在。请先使用“检查失效配置”修复，或在户型绘制中撤销删除。"
            ),
            "bindings": [
                {"sceneId": scene_id, "floorId": key[0], "kind": key[1], "modelId": key[2], "label": item_label}
                for scene_id, key, item_label in missing
            ],
        },
    )


def _interaction3d_components(document, selected: set):
    """深度遍历文档，产出参与修复的 ``interaction3d`` 组件。

    没有选中任何容器时全量返回；选中了容器就把它和它的子组件一起带上（容器级选中
    的意思是「这棵树都算」），未选中的组件原样跳过。
    """

    def visit(value, active):
        if isinstance(value, list):
            for item in value:
                yield from visit(item, active)
            return
        if not isinstance(value, dict):
            return
        active = active or (bool(value.get("type")) and value.get("id") in selected)
        if value.get("type") == "interaction3d":
            if not selected or active:
                yield value
            return
        for item in value.values():
            yield from visit(item, active)

    yield from visit(document, False)


def propose_device_name_repairs(properties, location):
    """把超长 ``deviceName`` 原地截断，并产出对应的修复提案。"""

    def shorten(container, maximum, parts, binding):
        name = container.get("deviceName")
        if isinstance(name, str) and len(name) > maximum:
            container["deviceName"] = name[:maximum]
            return {
                **location,
                "kind": "deviceName",
                "collection": list(parts),
                "bindingId": binding.get("id"),
                "label": binding.get("label") or binding.get("id") or "设备",
                "reason": f"HA 设备显示名超过 {maximum} 个字符",
                "action": f"缩短保存的显示名至 {maximum} 个字符，保留设备与实体关联。",
            }
        return None

    for parts in COLLECTIONS:
        if parts not in PRIMARY_DEVICE_NAMES and parts[0] != "security":
            continue
        for binding in collection(properties, parts)[1]:
            if not isinstance(binding, dict):
                continue
            maximum = 255 if parts in {("security", "locks"), ("security", "windows")} else 128
            issue = shorten(binding, maximum, parts, binding)
            if issue:
                yield issue
            extras = binding.get("extraDevices")
            if parts not in EXTRA_DEVICE_COLLECTIONS or not isinstance(extras, list):
                continue
            for source in extras:
                if not isinstance(source, dict):
                    continue
                issue = shorten(source, 256, (*parts, "extraDevices"), binding)
                if issue:
                    yield {**issue, "sourceDeviceId": source.get("deviceId")}


def repair_binding_document(
    document, settings, database, component_ids, *, problems=None, validate_component=None
):
    updated = deepcopy(document)
    components = list(_interaction3d_components(updated, set(component_ids or ())))
    source_errors: dict[str, str] = {}
    sources = current_binding_sources(
        settings,
        database,
        (component.get("properties", {}).get("sceneId", "") for component in components),
        strict=True,
        errors=source_errors if problems is not None else None,
    )
    issues: list[dict[str, Any]] = []
    for component in components:
        properties = component.get("properties", {})
        if not isinstance(properties, dict):
            properties = {}
            component["properties"] = properties
        scene_id = properties.get("sceneId", "")
        ids = sources.get(scene_id) if isinstance(scene_id, str) else None
        location = configuration_location(component)
        if ids is not None:

            def missing(item, parts, ids=ids):
                key = binding_key(item, parts)
                return (bool(key[0]) and (key[0], "floor", key[0]) not in ids) or (bool(key[2]) and key not in ids)

            dropped_floors: set[str] = set()
            if problems is not None:
                for group in collection(properties, ("environment", "curtainGroups"))[1]:
                    floor = group.get("floorId") if isinstance(group, dict) else None
                    if isinstance(floor, str) and floor and (floor, "floor", floor) not in ids:
                        dropped_floors.add(floor)
            for parts, item, key in remove_bindings(properties, missing, removed_floors=dropped_floors):
                floor = item.get("floorId", "")
                if isinstance(floor, str) and (floor, "floor", floor) not in ids:
                    reason = "楼层已删除"
                elif key is None:
                    reason = "关联成员失效"
                else:
                    reason = "模型或灯组已删除"
                issues.append(
                    {
                        **location,
                        "sceneId": scene_id,
                        "collection": list(parts),
                        "bindingId": item.get("id"),
                        "floorId": floor,
                        "label": item.get("label") or item.get("id") or "设备",
                        "reason": reason,
                    }
                )
        if problems is None:
            continue
        issues.extend(propose_device_name_repairs(properties, location))
        if validate_component is not None:
            findings: list[dict] = []
            validate_component(deepcopy(component), findings)
            problems.extend({**location, **finding} for finding in findings)
        if isinstance(scene_id, str) and scene_id in source_errors:
            problems.append(
                {
                    **location,
                    "path": ["sceneId"],
                    "reason": source_errors[scene_id],
                    "label": "",
                }
            )
    return (updated, issues)

def _restore_position(items, entry) -> int:
    """按归档里的相邻元素（``previousId`` / ``nextId``）定位插入点，找不到退回原下标。"""
    for key, offset in (("previousId", 1), ("nextId", 0)):
        neighbour = entry.get(key)
        if not neighbour:
            continue
        for index, item in enumerate(items):
            if item.get("id") == neighbour:
                return index + offset
    position = entry.get("position")
    if isinstance(position, int) and position >= 0:
        return min(position, len(items))
    return len(items)


def _restore_binding_entry(properties, entry, asset_exists) -> str | None:
    """把一条归档绑定放回组件；封面图资产已不存在时只恢复条目、丢掉图。

    返回恢复的灯光 id（非灯光返回 ``None``），供灯光组合联动恢复使用。
    """
    parts = tuple(entry["path"])
    parent, items = collection(properties, parts)
    item = entry["item"]
    if _binding_present(items, item, parts, entry["key"]):
        return None
    restored = deepcopy(item)
    if parts in (("devices", "computers"), ("devices", "televisions")) and asset_exists is not None:
        image = restored.get("screenImage")
        if isinstance(image, dict) and isinstance(image.get("assetId"), str) and not asset_exists(image["assetId"]):
            restored.pop("screenImage")
    position = _restore_position(items, entry)
    parent[parts[-1]] = [*items[:position], restored, *items[position:]]
    return item["id"] if parts == ("lights",) else None


def _restore_light_combinations(properties, saved, scope, restored_lights, consumed) -> None:
    """按归档逆序恢复灯光组合：保留后续编辑，必要时插回原位置。"""
    if not restored_lights:
        return
    floors = {item["id"]: item.get("floorId") for item in properties.get("lights", [])}
    for entry in reversed(list(saved)):
        if entry["scope"] != scope or entry["path"] != ["lightCombinations"]:
            continue
        group = entry["item"]
        rest = entry["remainingMembers"]
        ids = set(group["memberIds"])
        if not restored_lights.intersection(ids.difference(rest)):
            continue
        if not ids <= floors.keys():
            continue
        groups = properties.get("lightCombinations", [])
        live = next((item for item in groups if item["id"] == group["id"]), None)
        unchanged = live is None if len(rest) < 2 else bool(live and live["memberIds"] == rest)
        occupied = any(item is not live and ids.intersection(item["memberIds"]) for item in groups)
        if (
            unchanged
            and not occupied
            and group["id"] not in floors
            and all(floors[mid] == group["floorId"] for mid in ids)
        ):
            if live:
                live["memberIds"] = deepcopy(group["memberIds"])
            else:
                position = min(entry.get("position", len(groups)), len(groups))
                properties["lightCombinations"] = [*groups[:position], deepcopy(group), *groups[position:]]
        consumed.add(id(entry))


def _restorable_curtain_group(environment, entry) -> dict | None:
    """归档里的窗帘组现在能否重新挂上：能则返回副本，不能（成员缺失/冲突/不合法）返回 ``None``。"""
    group = entry["item"]
    members = environment.get("curtains", [])
    member_ids = {item["id"] for item in members}
    if not set(group["memberIds"]) <= member_ids:
        return None
    groups = environment.get("curtainGroups", [])
    if any(g["id"] == group["id"] or set(g["memberIds"]) & set(group["memberIds"]) for g in groups):
        return None
    selected = [item for item in members if item["id"] in group["memberIds"]]
    valid = all(item.get("floorId") == group["floorId"] and item.get("coverKind") != "dream" for item in selected)
    valid = valid and not (selected[0].get("entityId") and selected[0].get("entityId") == selected[1].get("entityId"))
    return deepcopy(group) if valid else None


def plan_cleanup(documents, old_scene, new_scene, archives, settings, *, asset_exists=None):
    """计算删除级联清理计划，返回 `(新文档, 新归档, 影响清单)`，且不修改任何入参。

    四步：
    1. 用 `identities()` 对比新旧场景，得到被删/新增的绑定目标（含整层删除）；
    2. 逐项目逐组件，用 `remove_bindings()` 把绑定了「被删目标」的交互项摘出来，
       写进归档（整层删除的条目额外记 `restoreFloorId`，便于按楼层整批恢复）；
    3. 反方向处理「新增目标」—— 从归档里捞回此前被摘掉、如今又能绑上的条目。
       整层恢复按 `restoreFloorId` 匹配；恢复电脑/电视的封面图前先用 `asset_exists`
       确认资产还在，否则只恢复条目、丢掉已失效的 `screenImage`；
    4. 幂等：已消费的归档条目按 `id()` 去重，末尾按原顺序过滤，等价于逐条 `saved.remove`。

    `documents` 只返回**真的变了**的项目（`updated != document`），避免无谓写库。
    """
    before = identities(old_scene)
    after = identities(new_scene)
    removed = before - after
    added = after - before
    removed_floors = {key[0] for key in removed if key[1] == "floor"}
    added_floors = {key[0] for key in added if key[1] == "floor"}
    if not removed and not added:
        return ({}, deepcopy(archives), [])
    output = {}
    saved = deepcopy(archives)
    impacts = []
    reported_missing = set()
    # 按 scope 分桶：原实现每个组件都重扫整份归档（O(组件数 × 归档数)），归档越多越慢。分桶后每个组件只遍历自己 scope 的条目；桶内顺序与 saved 中的原始顺序一致，因此「按身份标记已消费 + 末尾按原顺序过滤」与逐条 `saved.remove(entry)` 等价。
    saved_by_scope: dict[tuple, list[dict]] = {}
    for archived in saved:
        saved_by_scope.setdefault(tuple(archived["scope"]), []).append(archived)
    consumed: set[int] = set()

    def append_saved(entry: dict) -> None:
        saved.append(entry)
        saved_by_scope.setdefault(tuple(entry["scope"]), []).append(entry)

    def missing(item, parts):
        return item.get("floorId") in removed_floors or binding_key(item, parts) in removed

    # 同一份场景快照常被多个组件复用：每快照只读盘/解析一次，避免逐组件重复 I/O 与 JSON 解析。
    snapshot_cache: dict[str, tuple[str, dict | None]] = {}
    for project_id, document in documents.items():
        updated = deepcopy(document)
        for _, component in module_components(updated):
            properties = component.get("properties", {})
            scene_id = properties.get("sceneId", "")
            if scene_id not in snapshot_cache:
                snapshot = scene_snapshot_file(settings, scene_id)
                if snapshot is None:
                    snapshot_cache[scene_id] = ("missing", None)
                else:
                    try:
                        parsed = json.loads(snapshot.read_text(encoding="utf-8"))
                        snapshot_cache[scene_id] = ("ok", parsed if isinstance(parsed, dict) else None)
                    except (OSError, UnicodeDecodeError, json.JSONDecodeError, TypeError):  # fmt: skip
                        logger.warning("3D 交互场景快照无法解析，跳过级联清理：%s", snapshot, exc_info=True)
                        snapshot_cache[scene_id] = ("invalid", None)
            state, payload = snapshot_cache[scene_id]
            if state == "missing":
                # 不静默跳过：记录一次（同一组件只记一次），继续处理其余组件/项目。
                if scene_id and (project_id, component.get("id"), scene_id) not in reported_missing:
                    reported_missing.add((project_id, component.get("id"), scene_id))
                    logger.warning(
                        "3D 交互场景快照缺失，跳过该组件的级联清理（绑定保持不变）：project=%s component=%s scene=%s",
                        project_id,
                        component.get("id"),
                        scene_id,
                    )
                continue
            if state == "invalid" or payload is None:
                continue
            if is_template_scene(payload):
                # 模板户型不是用户的房子：既不清理，也不参与「删了又加回来」的恢复。
                continue
            scope = [project_id, component.get("id"), scene_id]
            positions: dict[int, dict] = {}
            deleted = remove_bindings(properties, missing, removed_floors=removed_floors, positions=positions)
            for parts, item, key in deleted:
                entry = {
                    "scope": scope,
                    "path": list(parts),
                    "item": deepcopy(item),
                    "key": list(key) if key is not None else None,
                }
                if key is not None or tuple(parts) == ("lightCombinations",):
                    entry.update(positions[id(item)])
                if item.get("floorId") in removed_floors:
                    entry["restoreFloorId"] = item["floorId"]
                append_saved(entry)
                if key is None:
                    continue
                impacts.append(
                    {
                        "projectId": project_id,
                        "componentId": component.get("id"),
                        "label": item.get("label") or item.get("id"),
                    }
                )
            environment = properties.get("environment", {})
            restored_lights: set[str] = set()
            bucket = saved_by_scope.get(tuple(scope), [])
            for entry in list(bucket):
                if id(entry) in consumed or entry["key"] is None:
                    continue
                if tuple(entry["key"]) not in added and entry.get("restoreFloorId") not in added_floors:
                    continue
                restored_light = _restore_binding_entry(properties, entry, asset_exists)
                if restored_light is not None:
                    restored_lights.add(restored_light)
                consumed.add(id(entry))
            _restore_light_combinations(properties, bucket, scope, restored_lights, consumed)
            for entry in list(bucket):
                if id(entry) in consumed or entry["key"] is not None:
                    continue
                if entry["path"] == ["lightCombinations"]:
                    continue
                group = entry["item"]
                members = environment.get("curtains", [])
                if not set(group["memberIds"]) <= {item["id"] for item in members}:
                    continue
                restored_group = _restorable_curtain_group(environment, entry)
                if restored_group is not None:
                    environment["curtainGroups"] = [*environment.get("curtainGroups", []), restored_group]
                consumed.add(id(entry))
        if updated != document:
            output[project_id] = updated
    if consumed:
        saved = [entry for entry in saved if id(entry) not in consumed]
    return (output, saved, impacts)


def confirmation_token(revision, scene, documents, impacts):
    """「一次删除影响多个项目」的一次性确认凭据。

    对 `[revision, scene, documents, impacts]` 的规范化 JSON（键排序、无空格）取 SHA-256，
    因此入参任一字节变化都会让旧 token 失效 —— 前端必须带着与服务端一致的影响面回传。
    """
    return hashlib.sha256(
        json.dumps([revision, scene, documents, impacts], sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
