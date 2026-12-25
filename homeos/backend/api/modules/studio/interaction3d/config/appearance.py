"""appearance 分区校验实现。"""
from __future__ import annotations

import json
from typing import Any

from .config_schema import (
    BACKGROUND_THEMES,
    BEHAVIOR_FIELDS,
    LAYOUT_MODES,
    MATERIAL_THEME_ID,
    MAX_FLOORS,
    MAX_LIGHT_REGIONS,
    MAX_NAVIGATION_OFFSET,
    MAX_POPUP_DEVICE_OVERRIDES,
    MAX_REGION_KEY_LENGTH,
    NAVIGATION_FONT_SIZE_RANGE,
    NAVIGATION_PLACEMENT_FIELDS,
    PAGE_KEYS,
    POPUP_MAX_HEIGHT_RANGE,
    POPUP_PLACEMENT_FIELDS,
    POPUP_SCALE_RANGE,
    REGION_BOUNDS,
    REGION_OPTIONAL_FIELDS,
    REGION_REQUIRED_FIELDS,
    REGION_SHAPES,
    SCENE_STYLES,
)
from ..config_ctx import ValidationContext


def validate_appearance_sections(ctx: ValidationContext, properties: dict) -> None:
    """外观与布局分区校验：不合规处直接经 ``ctx.fail()`` 抛 422。"""

    _validate_top_level_flags(ctx, properties)
    _validate_page_behaviors(ctx, properties)
    _validate_page_metrics(ctx, properties)
    _validate_floors(ctx, properties)
    _validate_popup_layout(ctx, properties)
    _validate_navigation(ctx, properties)
    _validate_reflection(ctx, properties)
    _validate_light_regions(ctx, properties)
    _validate_background(ctx, properties)
    validate_behavior_overrides(ctx, properties)


def validate_behavior_overrides(ctx: ValidationContext, properties: dict) -> None:
    """行为字段判定：全局 ``interaction`` / ``autoRotate`` / 空闲行为与分页覆盖同契约。"""
    if 'hideIconsWhileRotating' in properties and not isinstance(
        properties['hideIconsWhileRotating'], bool
    ):
        ctx.fail()
    interaction = properties.get('interaction', {})
    if not isinstance(interaction, dict) or set(interaction) - {
        'panEnabled',
        'zoomEnabled',
        'rotationMode',
    }:
        ctx.fail()
    if interaction.get('rotationMode', 'free') not in {'free', 'vertical', 'horizontal'}:
        ctx.fail()
    if any(not isinstance(interaction.get(key, True), bool) for key in ('panEnabled', 'zoomEnabled')):
        ctx.fail()
    auto_rotate = properties.get('autoRotate', {})
    if not isinstance(auto_rotate, dict) or set(auto_rotate) - {
        'speed',
        'enabled',
        'direction',
        'idleSeconds',
        'returnToDefault',
    }:
        ctx.fail()
    if not isinstance(auto_rotate.get('enabled', False), bool):
        ctx.fail()
    if not isinstance(auto_rotate.get('returnToDefault', False), bool):
        ctx.fail()
    if auto_rotate.get('direction', 'clockwise') not in ('clockwise', 'counterclockwise'):
        ctx.fail()
    idle_seconds = auto_rotate.get('idleSeconds', 30)
    if not isinstance(idle_seconds, int) or not ctx.number(idle_seconds, 1, 3600):
        ctx.fail()
    if not ctx.number(auto_rotate.get('speed', 6), 0.5, 30):
        ctx.fail()
    idle_hide_icons = properties.get('idleHideIcons', {})
    ctx.require_mapping(idle_hide_icons, {'enabled', 'idleSeconds'})
    if not isinstance(idle_hide_icons.get('enabled', False), bool):
        ctx.fail()
    hide_idle_seconds = idle_hide_icons.get('idleSeconds', 30)
    if not isinstance(hide_idle_seconds, int) or not ctx.number(hide_idle_seconds, 1, 3600):
        ctx.fail()
    idle_exit_focus = properties.get('idleExitFocus', {})
    ctx.require_mapping(idle_exit_focus, {'enabled', 'idleSeconds'})
    if not isinstance(idle_exit_focus.get('enabled', False), bool):
        ctx.fail()
    exit_idle_seconds = idle_exit_focus.get('idleSeconds', 30)
    if not isinstance(exit_idle_seconds, int) or not ctx.number(exit_idle_seconds, 1, 3600):
        ctx.fail()


def _validate_top_level_flags(ctx: ValidationContext, properties: dict) -> None:
    with ctx.scope('uniformOverviewStack'):
        if 'uniformOverviewStack' in properties and not isinstance(properties['uniformOverviewStack'], bool):
            ctx.fail()
    with ctx.scope('floorGap'):
        if 'floorGap' in properties and not ctx.number(properties['floorGap'], 0, 20):
            ctx.fail(reason='楼层间距应为 0 到 20 米，请调整后重新保存。')
    with ctx.scope('behaviorScope'):
        if properties.get('behaviorScope', 'global') not in ('global', 'page'):
            ctx.fail()


def _validate_page_behaviors(ctx: ValidationContext, properties: dict) -> None:
    page_behaviors = properties.get('pageBehaviors', {})
    ctx.require_mapping(page_behaviors, PAGE_KEYS)
    for page_behavior in page_behaviors.values():
        ctx.require_mapping(page_behavior, BEHAVIOR_FIELDS)
        normalized = {
            field: {'enabled': field_value}
            if field in {'autoRotate', 'idleHideIcons'} and type(field_value) is bool
            else field_value
            for field, field_value in page_behavior.items()
        }
        validate_behavior_overrides(ctx, normalized)


def _validate_page_metrics(ctx: ValidationContext, properties: dict) -> None:
    saturation = properties.get('pageSaturation', {})
    if (
        not isinstance(saturation, dict)
        or set(saturation) - PAGE_KEYS
        or any(not ctx.number(saturation_value, 0, 100) for saturation_value in saturation.values())
    ):
        ctx.fail()
    page_dim = properties.get('pageDimStrength', {})
    ctx.require_mapping(page_dim, PAGE_KEYS)
    if any(not ctx.number(dim_value, 0, 100) for dim_value in page_dim.values()) or not ctx.number(
        properties.get('focusDimStrength', 15), 0, 100
    ):
        ctx.fail()


def _validate_floors(ctx: ValidationContext, properties: dict) -> None:
    with ctx.scope('floorNumbers'):
        floor_numbers = properties.get('floorNumbers', {})
        if not isinstance(floor_numbers, dict) or len(floor_numbers) > MAX_FLOORS:
            ctx.fail()
        for floor_id, floor_number in floor_numbers.items():
            with ctx.scope(floor_id):
                if (
                    not ctx.text(floor_id)
                    or not floor_id
                    or floor_id == 'all'
                    or type(floor_number) is not int
                    or floor_number == 0
                    or not -99 <= floor_number <= 99
                ):
                    ctx.fail()
    with ctx.scope('floorCameras'):
        floor_cameras = properties.get('floorCameras', {})
        if not isinstance(floor_cameras, dict) or len(floor_cameras) > MAX_FLOORS:
            ctx.fail()
        for floor_id, camera in floor_cameras.items():
            with ctx.scope(floor_id):
                if not ctx.text(floor_id) or not floor_id or camera is None:
                    ctx.fail()
                ctx.validate_camera(camera)


def _validate_popup_placement(ctx: ValidationContext, placement: Any) -> None:
    """单个弹窗放置：键集合 + `custom` 必须是真布尔 + `maxHeight` 区间 + 其余数值区间。

    `custom` 用 ``type(...) is bool`` 而不是 ``isinstance``：``1`` 也是 ``int`` 的子类实例，
    ``isinstance(1, bool)`` 为 False 但 ``bool(1)`` 会被后续逻辑当开关用 —— 这里要求它
    写出来就是 ``true`` / ``false``，与上游一致。
    """
    ctx.require_mapping(placement, POPUP_PLACEMENT_FIELDS)
    if 'custom' in placement and type(placement['custom']) is not bool:
        ctx.fail()
    if 'maxHeight' in placement and not ctx.number(placement['maxHeight'], *POPUP_MAX_HEIGHT_RANGE):
        ctx.fail()
    for axis, axis_value in placement.items():
        # `custom` / `maxHeight` 已单独校验；其余按「scale 用缩放区间、其他按百分比」判。
        if axis in {'custom', 'maxHeight'}:
            continue
        bounds = POPUP_SCALE_RANGE if axis == 'scale' else (0, 100)
        if not ctx.number(axis_value, *bounds):
            ctx.fail()


def _validate_popup_layout(ctx: ValidationContext, properties: dict) -> None:
    with ctx.scope('popupLayout'):
        popup_layout = properties.get('popupLayout', {})
        ctx.require_mapping(popup_layout, {'general', 'camera', 'devices'})
        for key, placement in popup_layout.items():
            if key == 'devices':
                continue
            with ctx.scope(key):
                _validate_popup_placement(ctx, placement)
        device_overrides = popup_layout.get('devices', {})
        if not isinstance(device_overrides, dict) or len(device_overrides) > MAX_POPUP_DEVICE_OVERRIDES:
            ctx.fail()
        for item_id, placement in device_overrides.items():
            with ctx.scope('devices', item_id):
                if not ctx.text(item_id) or not item_id:
                    ctx.fail()
                _validate_popup_placement(ctx, placement)


def _validate_navigation(ctx: ValidationContext, properties: dict) -> None:
    with ctx.scope('navigation'):
        navigation = properties.get('navigation', {})
        ctx.require_mapping(navigation, {'floors', 'categories', 'followOffset'})
        if not ctx.number(navigation.get('followOffset', 16), 0, MAX_NAVIGATION_OFFSET):
            ctx.fail()
        for key, placement in navigation.items():
            if key == 'followOffset':
                continue
            with ctx.scope(key):
                ctx.require_mapping(placement, NAVIGATION_PLACEMENT_FIELDS)
                if any(
                    not ctx.number(axis_value, 0, 100)
                    for axis, axis_value in placement.items()
                    if axis in {'x', 'y'}
                ):
                    ctx.fail()
                if 'scale' in placement and not ctx.number(placement['scale'], 0.5, 10):
                    ctx.fail()
                if 'fontSize' in placement and not ctx.number(placement['fontSize'], *NAVIGATION_FONT_SIZE_RANGE):
                    ctx.fail()


def _validate_reflection(ctx: ValidationContext, properties: dict) -> None:
    with ctx.scope('lightingMode'):
        if properties.get('lightingMode', 'standard') not in ('standard', 'region'):
            ctx.fail()
    # 版本位是标准光影 v2 的显式开关：只接受真正的 int 2（`True`/`2.0`/`3` 都不算），且必须与 `lightingMode` 同时出现，否则前端会拿半新半旧的属性组合去渲染。
    with ctx.scope('lightingModeVersion'):
        if 'lightingModeVersion' in properties and (
            type(properties['lightingModeVersion']) is not int
            or properties['lightingModeVersion'] != 2
            or properties.get('lightingMode') not in ('standard', 'region')
        ):
            ctx.fail()
    with ctx.scope('groundReflection'):
        reflection = properties.get('groundReflection', {})
        ctx.require_mapping(reflection, {'mode', 'strength', 'resolution'})
        if reflection.get('mode', 'off') not in ('off', 'inside', 'outside', 'all'):
            ctx.fail()
        if (
            not ctx.number(reflection.get('resolution', 512), 256, 1024)
            or reflection.get('resolution', 512) not in (256, 512, 768, 1024)
        ):
            ctx.fail()
        if not ctx.number(reflection.get('strength', 0.18), 0, 0.45):
            ctx.fail()


def _validate_light_regions(ctx: ValidationContext, properties: dict) -> None:
    with ctx.scope('lightRegionOverrides'):
        overrides = properties.get('lightRegionOverrides', {})
        if not isinstance(overrides, dict) or len(overrides) > MAX_LIGHT_REGIONS:
            ctx.fail()
        for region_key, region in overrides.items():
            with ctx.scope(region_key):
                if not ctx.text(region_key, MAX_REGION_KEY_LENGTH):
                    ctx.fail()
                try:
                    region_pair = json.loads(region_key)
                except (ValueError, RecursionError):
                    ctx.fail()
                if (
                    not isinstance(region_pair, list)
                    or len(region_pair) != 2
                    or any(not ctx.text(pair_item) or not pair_item for pair_item in region_pair)
                ):
                    ctx.fail()
                if json.dumps(region_pair, ensure_ascii=False, separators=(',', ':')) != region_key:
                    ctx.fail()
                if (
                    not isinstance(region, dict)
                    or not set(region) >= REGION_REQUIRED_FIELDS
                    or set(region) - REGION_REQUIRED_FIELDS - REGION_OPTIONAL_FIELDS
                ):
                    ctx.fail()
                if any(
                    field in region and not ctx.number(region[field], -100, 100)
                    for field in ('offsetX', 'offsetZ')
                ):
                    ctx.fail()
                if any(
                    field in region and not ctx.number(region[field], 0, 20)
                    for field in ('heightAbove', 'heightBelow', 'heightMin', 'heightMax')
                ):
                    ctx.fail()
                if 'heightMin' in region and 'heightMax' in region and region['heightMin'] > region['heightMax']:
                    ctx.fail()
                if 'moveCenterEnabled' in region and not isinstance(region['moveCenterEnabled'], bool):
                    ctx.fail()
                if region['shape'] not in REGION_SHAPES:
                    ctx.fail()
                if any(not ctx.number(region[field], *bounds) for field, bounds in REGION_BOUNDS.items()):
                    ctx.fail()


def _validate_alternate_appearance(ctx: ValidationContext, other: Any) -> None:
    """日夜切换的备用 3D 外观：字段与主外观同口径，缺省背景按主外观默认值。"""
    allowed = {'sceneStyle', 'backgroundTheme', 'materialThemeId', 'warmBackgroundTheme'}
    if not isinstance(other, dict) or set(other) - allowed:
        ctx.fail(reason='备用 3D 外观无效。')
    scene_style = other.get('sceneStyle')
    if not isinstance(scene_style, str) or scene_style not in SCENE_STYLES:
        ctx.fail(reason='备用 3D 外观无效。')
    if other.get('backgroundTheme', 'grid') not in ('grid', 'dots'):
        ctx.fail(reason='备用 3D 外观无效。')
    if other.get('warmBackgroundTheme', 'warm-sunlight') not in ('warm-sunlight', 'warm-dusk'):
        ctx.fail(reason='备用 3D 外观无效。')
    material_theme_id = other.get('materialThemeId')
    if material_theme_id not in (None, '') and (
        not isinstance(material_theme_id, str) or not MATERIAL_THEME_ID.fullmatch(material_theme_id)
    ):
        ctx.fail(reason='备用 3D 外观无效。')


def _validate_background(ctx: ValidationContext, properties: dict) -> None:
    with ctx.scope('layoutMode'):
        layout_mode = properties.get('layoutMode', 'free')
        if layout_mode not in LAYOUT_MODES:
            ctx.fail()
    with ctx.scope('backgroundVisible'):
        if not isinstance(properties.get('backgroundVisible', True), bool):
            ctx.fail()
    with ctx.scope('backgroundTheme'):
        background_theme = properties.get('backgroundTheme', 'grid')
        if not isinstance(background_theme, str) or background_theme not in BACKGROUND_THEMES:
            ctx.fail()
    with ctx.scope('sceneStyle'):
        scene_style = properties.get('sceneStyle', 'default')
        if not isinstance(scene_style, str) or scene_style not in SCENE_STYLES:
            ctx.fail()
    # 材质主题：可选引用，格式固定 `mtheme:<32 hex>`（主题本体另存，不随组件属性下发）。
    with ctx.scope('materialThemeId'):
        material_theme_id = properties.get('materialThemeId')
        if material_theme_id is not None and (
            not isinstance(material_theme_id, str) or not MATERIAL_THEME_ID.fullmatch(material_theme_id)
        ):
            ctx.fail(reason='材质主题编号无效，请重新选择主题。')
    with ctx.scope('alternateAppearance'):
        if 'alternateAppearance' in properties:
            _validate_alternate_appearance(ctx, properties['alternateAppearance'])
    with ctx.scope('wallOpacity'):
        if properties.get('wallOpacity') is not None and not ctx.number(properties['wallOpacity'], 0, 1):
            ctx.fail()
    with ctx.scope('backgroundMotion'):
        if not isinstance(properties.get('backgroundMotion', True), bool):
            ctx.fail()
    # 转动分辨率有专属提示语，故不复用通用 422 文案。
    with ctx.scope('motionRenderScale'):
        if properties.get('motionRenderScale') is not None and not ctx.number(
            properties['motionRenderScale'], 0.25, 1
        ):
            ctx.fail(reason='转动分辨率应设为自动或 25% 到 100%，请重新选择。')
    with ctx.scope('renderScale'):
        if not ctx.number(properties.get('renderScale', 1), 0.25, 2):
            ctx.fail()
    with ctx.scope('focusVignetteStrength'):
        if not ctx.number(properties.get('focusVignetteStrength', 14), 0, 60):
            ctx.fail()
    with ctx.scope('popupOpacity'):
        if not ctx.number(properties.get('popupOpacity', 74), 0, 100):
            ctx.fail()



# core
