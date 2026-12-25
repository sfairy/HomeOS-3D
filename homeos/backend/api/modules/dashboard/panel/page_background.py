from __future__ import annotations

import re
from collections.abc import Iterable
from typing import Any

#: 页面背景组件的类型名（与前端 `PAGE_BACKGROUND_TYPE` 一致）。
PAGE_BACKGROUND_TYPE = "page-background"

#: 背景来源与布局的枚举（与前端 `PAGE_BACKGROUND_SOURCES` / `_LAYOUTS` 一致）。
BACKGROUND_SOURCES = frozenset({"preset", "image"})
BACKGROUND_LAYOUTS = frozenset({"free", "fill"})
BACKGROUND_TONES = frozenset({"light", "dark"})
ALTERNATE_BACKGROUND_FIELDS = frozenset({"preset", "assetId", "backgroundTone", "backgroundSource"})
PAGE_BACKGROUND_PRESETS = frozenset(
    {
        "default/grid",
        "default/dots",
        "warm-wood/warm-sunlight",
        "warm-wood/warm-dusk",
        "natural-wood/warm-sunlight",
        "natural-wood/warm-dusk",
    }
)
USER_ASSET_ID = re.compile(r"^user:[0-9a-f]{32}$")

#: 字段名：来源存在 `backgroundSource`（旧移植期的 `source` 不再被读）。
BACKGROUND_SOURCE_KEY = "backgroundSource"
BACKGROUND_LAYOUT_KEY = "layoutMode"


def _is_static_action(action: Any) -> bool:
    """静态判据：`type == 'none'` 的动作不算动态。"""
    return getattr(action, "type", "none") == "none"


def _check_static(component: Any) -> None:
    """拒绝绑定 / 子控件 / 非 none 动作（`validate_id` 的同一段）。"""
    actions = getattr(component, "actions", None) or {}
    if getattr(component, "bindings", None) or getattr(component, "children", None):
        raise ValueError("页面背景只支持静态显示。")
    if not all(_is_static_action(action) for action in actions.values()):
        raise ValueError("页面背景只支持静态显示。")


def _check_source(properties: dict[str, Any]) -> None:
    if BACKGROUND_SOURCE_KEY not in properties and "source" in properties:
        properties[BACKGROUND_SOURCE_KEY] = properties["source"]
    if properties.setdefault(BACKGROUND_SOURCE_KEY, "preset") not in BACKGROUND_SOURCES:
        raise ValueError("页面背景来源无效。")


def _check_layout(properties: dict[str, Any]) -> None:
    """布局必须是 `free` / `fill`；缺省写入 `fill`（与 setdefault 一致）。"""
    if properties.setdefault(BACKGROUND_LAYOUT_KEY, "fill") not in BACKGROUND_LAYOUTS:
        raise ValueError("页面背景布局无效。")


def validate_page_background_component(component: Any) -> None:
    """校验单个页面背景组件（三条取值规则）。"""
    properties = getattr(component, "properties", None)
    if properties is None:
        properties = {}
        component.properties = properties
    _check_static(component)
    _check_source(properties)
    _check_layout(properties)
    _check_tone(properties)
    _check_alternate_background(properties)


def _check_tone(properties: dict[str, Any]) -> None:
    if properties.get("backgroundTone", "light") not in BACKGROUND_TONES:
        raise ValueError("背景明暗无效。")


def _check_alternate_background(properties: dict[str, Any]) -> None:
    if "alternateBackground" not in properties:
        return
    other = properties["alternateBackground"]
    if not isinstance(other, dict) or set(other) - ALTERNATE_BACKGROUND_FIELDS:
        raise ValueError("备用页面背景无效。")
    if other.get("backgroundTone", "light") not in BACKGROUND_TONES:
        raise ValueError("备用页面背景无效。")
    source = other.get("backgroundSource", "preset")
    if source not in BACKGROUND_SOURCES:
        raise ValueError("备用页面背景无效。")
    if source == "image":
        if not USER_ASSET_ID.fullmatch(str(other.get("assetId", ""))):
            raise ValueError("请选择备用背景图片。")
        return
    if "assetId" in other or other.get("preset") not in PAGE_BACKGROUND_PRESETS:
        raise ValueError("备用内置背景无效。")


def validate_page_backgrounds(
    *,
    pages: list[Any],
    shared_components: list[Any],
    walk: Any,
) -> None:
    """位置校验：只允许出现在**共享组件顶层**或**页面顶层**（同口径）。

    `walk` 是调用方传入的「递归产出自身与全部子组件」的生成器，这里不重复实现遍历
    （schema 里已经有一份，两处各写一份必然会漂移）。
    """
    root_component_ids = {getattr(component, "id", "") for component in shared_components}
    for page in pages:
        root_component_ids.update(getattr(component, "id", "") for component in page.components)

    for component in _walk_all(shared_components, pages, walk):
        if getattr(component, "type", "") != PAGE_BACKGROUND_TYPE:
            continue
        if getattr(component, "id", "") not in root_component_ids:
            raise ValueError("页面背景只能添加到主页面或侧边栏的顶层。")
        validate_page_background_component(component)


def _walk_all(shared_components: list[Any], pages: list[Any], walk: Any) -> Iterable[Any]:
    """共享组件 + 全部页面的完整遍历（顺序与 all_components 一致）。"""
    yield from walk(shared_components)
    for page in pages:
        yield from walk(page.components)
