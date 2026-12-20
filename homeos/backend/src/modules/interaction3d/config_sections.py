"""配置分区校验：appearance / core / devices / environment / lights / security 六域合一。

拆分时六个域各自成文件，但它们**只被同一批判定使用**（`config.py` 与
`config_diagnostics.py` 都是六条 import 一起写），且共享同一批原语：
`IDENTITY_FIELDS` 与 `WIDGET_TEXT_FIELDS` 此前在 devices / environment 两个文件里
各存一份**完全相同**的定义 —— 合并后收为一处，语义不变。

每域的分节注释保留，便于按域检索。
"""

from __future__ import annotations

# appearance
import json
import re
from typing import Any

from .config_ctx import ValidationContext, validate_panel_extras

#: 可分页的六个页面键。
PAGE_KEYS = frozenset({'light', 'vacuum', 'devices', 'overview', 'security', 'environment'})
#: 分页行为可覆盖的字段（也是全局行为字段）。
BEHAVIOR_FIELDS = frozenset(
    {'autoRotate', 'interaction', 'idleExitFocus', 'idleHideIcons', 'hideIconsWhileRotating'}
)
#: 弹窗/导航放置字段。
PLACEMENT_FIELDS = frozenset({'x', 'y', 'scale'})

#: 导航放置额外支持字号（px，与前端输入框 min/max 一致）。
NAVIGATION_PLACEMENT_FIELDS = PLACEMENT_FIELDS | {'fontSize'}
NAVIGATION_FONT_SIZE_RANGE = (8.0, 48.0)

#: 弹窗放置的**额外**字段：`custom` 显式标记「自定义大小与位置」，`maxHeight` 是面板最大高度占画布的百分比（内容超出时面板内部滚动）。前端 `bridge/editor.ts` 一直是把这两个键一起写进来的，这里不收就等于「一勾选就 422」。
POPUP_PLACEMENT_FIELDS = PLACEMENT_FIELDS | {'custom', 'maxHeight'}

#: 弹窗缩放区间。上游校验器给到 0.5–10（前端滑杆实际只到 200%），按上游口径放行，避免「前端将来放宽」时后端成为唯一的失败点。
POPUP_SCALE_RANGE = (0.5, 10.0)

#: 面板最大高度占画布的百分比区间（与前端滑杆 min/max 一致）。
POPUP_MAX_HEIGHT_RANGE = (30.0, 95.0)
#: 单设备弹窗位置覆盖（`popupLayout.devices`）的条目上限，防止异常大对象落库。
MAX_POPUP_DEVICE_OVERRIDES = 512
#: 顶部导航偏移上限。
MAX_NAVIGATION_OFFSET = 300
#: 楼层字典上限（编号与相机共用）。
MAX_FLOORS = 128
#: 灯光区域覆盖条数上限、键长度上限。
MAX_LIGHT_REGIONS = 1024
MAX_REGION_KEY_LENGTH = 2048
#: 灯光区域必填边界与可选字段。
REGION_BOUNDS: dict[str, tuple[float, float]] = {
    'width': (0.5, 20),
    'depth': (0.5, 20),
    'rotation': (-180, 180),
    'softness': (0.05, 1),
}
REGION_REQUIRED_FIELDS = frozenset({*REGION_BOUNDS, 'shape'})
REGION_OPTIONAL_FIELDS = frozenset(
    {
        'offsetX',
        'offsetZ',
        'heightMax',
        'heightMin',
        'heightAbove',
        'heightBelow',
        'moveCenterEnabled',
    }
)
REGION_SHAPES = ('circle', 'square', 'ellipse', 'strip')
#: 背景与场景风格枚举。
LAYOUT_MODES = ('fill', 'free')
BACKGROUND_THEMES = ('dots', 'grid', 'contours', 'warm-dusk', 'warm-sunlight')
SCENE_STYLES = ('default', 'warm-wood', 'natural-wood')
#: 材质主题 id（`mtheme:<32 hex>`）；与 `panel.schema.MATERIAL_THEME_ID` 同口径。
MATERIAL_THEME_ID = re.compile(r'mtheme:[0-9a-f]{32}')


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
            not ctx.number(reflection.get('resolution', 512), 256, 768)
            or reflection.get('resolution', 512) not in (256, 512, 768)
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


import re

#: 天气实体：只接受 ``weather.*``，长度上限 200 与其它实体校验保持同一档。
WEATHER_ENTITY_PATTERN = 'weather\\.[a-z0-9_]{1,200}'

#: ``navigationDefaults`` 允许的键。
NAVIGATION_DEFAULT_FIELDS = frozenset({'floor', 'categories', 'floorSwitch', 'resetCategoryFromAll'})
#: 楼层切换模式：``same`` 保持当前分类（同类型切换）、``remember`` 用该层设置的分类（跟随自定义）、``default`` 为旧值，运行时按 ``same`` 处理。
FLOOR_SWITCH_MODES = ('default', 'same', 'remember')
#: 可选的楼层分类（与 ``navigation-defaults.js`` 的 ``FLOOR_CATEGORY_CHOICES`` 同步）。``overview`` 即导航里的「3D（总览）」：没有设备配置，但舞台始终有该页签，可设为默认分类。
FLOOR_CATEGORY_CHOICES = ('overview', 'light', 'environment', 'devices', 'vacuum', 'security')
#: 原型污染键：来自 JSON 的 ``__proto__`` 会让 ``Object.assign`` 污染整条原型链。
PROTOTYPE_POLLUTION_KEYS = frozenset({'__proto__', 'constructor', 'prototype'})


def validate_core_sections(ctx: ValidationContext, properties: dict) -> None:
    """顶层键白名单与全局开关校验；不合规处直接经 ``ctx.fail()`` 抛 422。"""

    if not isinstance(properties, dict) or set(properties) - {
        'label',
        'camera',
        'lights',
        'devices',
        'sceneId',
        'floorGap',
        'security',
        'weather',
        'autoRotate',
        'layoutMode',
        'navigation',
        'sceneStyle',
        'environment',
        'interaction',
        'popupLayout',
        'renderScale',
        'wallOpacity',
        'baseLighting',
        'floorCameras',
        'floorNumbers',
        'instanceName',
        'lightingMode',
        'lightingModeVersion',
        'popupOpacity',
        'behaviorScope',
        'idleExitFocus',
        'idleHideIcons',
        'pageBehaviors',
        'floorSelection',
        'pageSaturation',
        'backgroundTheme',
        'pageDimStrength',
        'backgroundMotion',
        'focusDimStrength',
        'groundReflection',
        'templateReadonly',
        'backgroundVisible',
        'motionRenderScale',
        'warmBackgroundTheme',
        'baseLightingByTheme',
        'lightRegionOverrides',
        'lightCombinations',
        'uniformOverviewStack',
        'focusVignetteStrength',
        'hideIconsWhileRotating',
        # 单层浏览手势开关：默认关闭（缺省视为旧行为），只接受布尔。
        'viewGesturesEnabled',
        # 取暖壁挂炉面板样式：温控卡 / 空调卡。
        'heatingPanelStyle',
        # 材质主题引用：主题本体另存，这里只允许一个 `mtheme:` id。
        'materialThemeId',
        'navigationDefaults'}:
        with ctx.scope():
            ctx.fail(reason='包含此版本无法识别的 3D 设置。')
    # 天气实体绑定：空表示不绑定（现场天气仍可用），只接受 weather.* 实体。
    with ctx.scope('weather'):
        weather = properties.get('weather', {})
        ctx.require_mapping(weather, {'entityId'})
        weather_entity = weather.get('entityId', '')
        if not isinstance(weather_entity, str) or (
            weather_entity and not re.fullmatch(WEATHER_ENTITY_PATTERN, weather_entity)
        ):
            ctx.fail()
    with ctx.scope('templateReadonly'):
        if 'templateReadonly' in properties and not isinstance(properties['templateReadonly'], bool):
            ctx.fail()
    with ctx.scope('warmBackgroundTheme'):
        if not isinstance(properties.get('warmBackgroundTheme', 'warm-sunlight'), str) or properties.get(
            'warmBackgroundTheme', 'warm-sunlight'
        ) not in {'warm-dusk', 'warm-sunlight'}:
            ctx.fail()
    # 手势开关只接受布尔（`"true"` 字符串会让前端的 `=== true` 判定失效）。
    with ctx.scope('viewGesturesEnabled'):
        if 'viewGesturesEnabled' in properties and not isinstance(properties['viewGesturesEnabled'], bool):
            ctx.fail('手势开关需要是布尔值。')
    # 壁挂炉面板只有两种实际形态：温控卡 / 空调卡。顶层键与 item 上的同名键（``environment.heatingBoilers[].heatingPanelStyle``）必须同一口径：前端写的是 ``climate``，早期文档里可能有 ``air-conditioner`` —— 三个都放行，只拒绝未知值。
    with ctx.scope('heatingPanelStyle'):
        if properties.get('heatingPanelStyle', 'thermostat') not in {'thermostat', 'climate', 'air-conditioner'}:
            ctx.fail(reason='请选择温控卡或空调卡。')

def validate_navigation_defaults(ctx: ValidationContext, properties: dict) -> None:
    """``navigationDefaults``：记住用户上次停留的楼层 / 分类。

    三个容易踩的坑，这里逐一挡掉：

    - ``categories`` 的键来自楼层 id，**可以**是任意字符串，但绝不能是
      ``__proto__`` / ``constructor`` / ``prototype`` —— 前端会用 ``Object.assign``
      合并这份映射，原型键会污染所有对象；
    - ``categories`` 的值只能是 ``FLOOR_CATEGORY_CHOICES`` 里的一类，否则前端切到该分类时会渲染空白页；
    - 条数上限 256：一个项目不会真有 256 层，超了就是脏数据。
    """
    if 'navigationDefaults' not in properties:
        return
    with ctx.scope('navigationDefaults'):
        defaults = properties['navigationDefaults']
        ctx.require_mapping(defaults, NAVIGATION_DEFAULT_FIELDS)
        floor = defaults.get('floor', 'all')
        if not isinstance(floor, str) or not floor or floor in PROTOTYPE_POLLUTION_KEYS:
            with ctx.scope('floor'):
                ctx.fail()
        if defaults.get('floorSwitch', 'default') not in FLOOR_SWITCH_MODES:
            with ctx.scope('floorSwitch'):
                ctx.fail()
        if 'resetCategoryFromAll' in defaults and type(defaults['resetCategoryFromAll']) is not bool:
            with ctx.scope('resetCategoryFromAll'):
                ctx.fail()
        categories = defaults.get('categories', {})
        if not isinstance(categories, dict) or len(categories) > 256:
            with ctx.scope('categories'):
                ctx.fail()
        for floor_id, category in categories.items():
            with ctx.scope('categories', floor_id):
                if not isinstance(floor_id, str) or not floor_id or floor_id in ('all', *PROTOTYPE_POLLUTION_KEYS):
                    ctx.fail()
                if category not in FLOOR_CATEGORY_CHOICES:
                    ctx.fail()



# devices


from collections.abc import Iterator
from typing import NamedTuple

from .config_ctx import (
    CLICK_ACTIONS_FULL,
    CLICK_ACTIONS_LITE,
    ENTITY_ID_PATTERN,
    MDI_ICON_LOOSE_PATTERN,
    MDI_ICON_PATTERN,
    POSITION_BOUNDS,
    SIZE_FIELDS,
    WidgetRules,
    validate_camera_source,
    validate_layout_widget,
)
from .device import DEVICE_PROFILES, GENERIC_DEVICE_COLLECTIONS, validate_device_bindings
from .field_sets import WIDGET_COMMON_FIELDS
from .media_device import MEDIA_DEVICE_COLLECTIONS, MEDIA_DEVICE_PROFILES

#: 控件身份字段：必须存在且非空。
IDENTITY_FIELDS = ('id', 'floorId', 'modelId')
#: 控件文本字段。
WIDGET_TEXT_FIELDS = ('id', 'floorId', 'modelId', 'label')


# ── 电视
TELEVISION_FIELDS = frozenset(
    {
        *WIDGET_COMMON_FIELDS,
        'powerEntityId',
        'extraDevices',
        'extraControls',
        'screenImage',
    }
)
#: ``powerEntityId`` 可选，不单独绑定时跟随 ``media_player``。
TELEVISION_ENTITY = re.compile(r'media_player\.[a-z0-9_]+')
#: 屏幕图片资源：``user:`` + 32 位十六进制（空值也拒绝：有 ``screenImage`` 就必须有资源）。
SCREEN_IMAGE_ASSET = re.compile(r'user:[0-9a-f]{32}')
TELEVISION_RULES = WidgetRules(
    allowed_fields=TELEVISION_FIELDS,
    click_actions=CLICK_ACTIONS_FULL,
    default_click_action='focus-panel',
    icon_pattern=MDI_ICON_LOOSE_PATTERN,
    position_bounds=POSITION_BOUNDS,
    size_fields=SIZE_FIELDS,
)


# ── 音箱
SPEAKER_FIELDS = frozenset(
    {
        *WIDGET_COMMON_FIELDS,
        'extraDevices',
        'extraControls',
    }
)
SPEAKER_RULES = WidgetRules(
    allowed_fields=SPEAKER_FIELDS,
    click_actions=CLICK_ACTIONS_LITE,
    default_click_action='focus-panel',
    icon_pattern=MDI_ICON_LOOSE_PATTERN,
    position_bounds=POSITION_BOUNDS,
    size_fields=SIZE_FIELDS,
)


# ── 扫地机
VACUUM_FIELDS = frozenset(
    {
        *WIDGET_COMMON_FIELDS,
        'map',
        'deviceId',
        'shortcuts',
        'deviceName',
        'funMessages',
        'followCamera',
        'motionEnabled',
        'extraDevices',
        'extraControls',
        'relatedEntityIds',
        'backgroundOpacity',
        # 扫地机厂商适配：地图跟随 / 石头位置轮询。
        'vacuumPlatform',
        'roborockPolling',
    }
)
VACUUM_ENTITY = re.compile(r'vacuum\.[a-z0-9_]+')
#: 扫地机地图贴片白名单与边界。
VACUUM_MAP_FIELDS = frozenset(
    {
        'x',
        'y',
        'depth',
        'width',
        'opacity',
        'visible',
        'entityId',
        'rotation',
        'sourceMapId',
        # `traceOnly`：用厂商轨迹替代地图底图，不是叠加开关。
        'traceOnly',
    }
)
VACUUM_MAP_ENTITY = re.compile(r'(?:camera|image)\.[a-z0-9_]+')
VACUUM_MAP_BOUNDS: tuple[tuple[str, float, float], ...] = (
    ('x', -1_000_000, 1_000_000),
    ('y', -1_000_000, 1_000_000),
    ('width', 0.01, 1_000_000),
    ('depth', 0.01, 1_000_000),
    ('rotation', -360, 360),
    ('opacity', 0, 100),
)
MAX_SOURCE_MAP_ID_LENGTH = 128
#: 扫地机快捷卡片白名单。
VACUUM_SHORTCUT_FIELDS = frozenset(
    {
        'x',
        'y',
        'id',
        'icon',
        'size',
        'label',
        'height',
        'hitSize',
        'visible',
        'entityId',
        'fontSize',
        'iconSize',
        'iconHidden',
        'labelHidden',
        'buttonHidden',
        'hiddenClickable',
    }
)
VACUUM_SHORTCUT_FLAG_FIELDS = ('hiddenClickable', 'buttonHidden', 'iconHidden', 'labelHidden')
#: 快捷卡片上"出现即必须为正数"的尺寸类字段。
VACUUM_SHORTCUT_SIZE_FIELDS = ('size', 'iconSize', 'hitSize', 'fontSize')
VACUUM_RULES = WidgetRules(
    allowed_fields=VACUUM_FIELDS,
    click_actions=CLICK_ACTIONS_LITE,
    default_click_action='focus-panel',
    icon_pattern=MDI_ICON_LOOSE_PATTERN,
    position_bounds=POSITION_BOUNDS,
    size_fields=SIZE_FIELDS,
)


# ── NAS
NAS_FIELDS = frozenset(
    {
        *WIDGET_COMMON_FIELDS,
        'statusSource',
        'extraDevices',
    }
)
NAS_ENTITY = re.compile(r'(?:binary_sensor|switch|input_boolean)\.[a-z0-9_]+')
#: 状态源：平台枚举、指标域、指标分组与类型。
NAS_STATUS_SOURCE_PLATFORMS = ('fnos', 'synology_dsm')
NAS_STATUS_ENTITY = re.compile(r'(?:sensor|binary_sensor)\.[a-z0-9_]+')
NAS_STATUS_SOURCE_REQUIRED_FIELDS = frozenset(
    {'name', 'metrics', 'deviceId', 'platform', 'primaryEntityId'}
)
NAS_STATUS_SOURCE_OPTIONAL_FIELDS = frozenset({'visibleMetrics', 'groupOrder'})
NAS_METRIC_FIELDS = frozenset({'kind', 'group', 'label', 'entityId'})
NAS_METRIC_GROUPS = ('system', 'storage', 'network', 'health')
NAS_METRIC_KINDS = ('number', 'status', 'problem', 'timestamp')
NAS_RULES = WidgetRules(
    allowed_fields=NAS_FIELDS,
    click_actions=CLICK_ACTIONS_LITE,
    default_click_action='focus',
    icon_pattern=MDI_ICON_PATTERN,
    position_bounds=POSITION_BOUNDS,
    size_fields=SIZE_FIELDS,
)


def validate_devices_section(ctx: ValidationContext, properties: dict) -> None:
    """devices 分区校验：不合规处直接经 ``ctx.fail()`` 抛 422。"""

    with ctx.scope('devices'):
        devices = properties.get('devices', {})
        if not isinstance(devices, dict):
            ctx.fail('3D 设备配置的 devices 必须是对象。')
        known_collections = {
            'nas',
            *MEDIA_DEVICE_COLLECTIONS,
            'speakers',
            'vacuums',
            *GENERIC_DEVICE_COLLECTIONS,
        }
        unknown_collections = set(devices) - known_collections
        if unknown_collections:
            ctx.fail('3D 设备配置包含未知分类：' + '、'.join(sorted(unknown_collections)) + '。')
        for profile in DEVICE_PROFILES.values():
            with ctx.scope(profile['collection']):
                validate_device_bindings(ctx, devices.get(profile['collection'], []), profile['model_type'])
        _validate_media_devices(ctx, devices)
        _validate_speakers(ctx, devices)
        _validate_vacuums(ctx, devices)
        _validate_nas_devices(ctx, devices)
        with ctx.scope('camera'):
            ctx.validate_camera(properties.get('camera'))


class _CollectionSpec(NamedTuple):
    """一类控件集合的取数与白名单（电视 / 音箱 / 扫地机 / NAS）。

    打包成参数对象而非再加一个形参：本文件的棘轮额度是每个函数 2 个参数
    （``ctx`` + 一个对象），多一个位置参数就会顶破额度。
    """

    devices: dict
    field_name: str
    allowed_fields: frozenset[str]


def _layout_devices(ctx: ValidationContext, spec: _CollectionSpec) -> list[Any]:
    """取 ``spec.devices[spec.field_name]``；不是列表即 422（``ctx.fail`` 直接抛）。"""
    widgets = spec.devices.get(spec.field_name, [])
    ctx.require_sequence(widgets)
    return widgets


def _unique_layout_widgets(ctx: ValidationContext, spec: _CollectionSpec) -> Iterator[Any]:
    """逐项做「字段白名单 + ``id``/``(floorId, modelId)`` 去重」两道公共校验。

    这四类控件的前置校验完全同形，差异只在白名单与域内附加结构上；骨架此前被复制了
    四份，收敛到一处后新增控件类型不必再抄一遍。
    """
    seen_ids: set[Any] = set()
    seen_models: set[Any] = set()
    with ctx.scope('devices', spec.field_name):
        for index, widget in enumerate(_layout_devices(ctx, spec)):
            if not ctx.has_only(widget, spec.allowed_fields):
                ctx.fail()
            if not ctx.register_layout_widget(seen_ids, seen_models, widget):
                ctx.fail()
            yield index, widget


def _validate_media_devices(ctx: ValidationContext, devices: dict) -> None:
    """电视 / 投影仪逐种类校验：**每个 collection 重置**去重集合。

    每种媒体设备的 ``id`` / ``(floorId, modelId)`` 只在自身分类内唯一；跨种类复用同一组
    去重集合会把「同层同型号的电视 + 投影仪」判成重复。降级为 ``ctx.fail`` 的形态与
    上游一致：分类不是列表、出现白名单外字段都直接 422。
    """
    for profile in MEDIA_DEVICE_PROFILES.values():
        spec = _CollectionSpec(devices, profile['collection'], TELEVISION_FIELDS)
        for index, media_device in _unique_layout_widgets(ctx, spec):
            with ctx.scope('devices', spec.field_name, index, item=media_device):
                _validate_media_device(ctx, media_device, profile)


def _validate_media_device(ctx: ValidationContext, media_device: Any, profile: dict) -> None:
    ctx.check_device_fields(media_device)
    if not ctx.require_text(media_device, (*WIDGET_TEXT_FIELDS, 'entityId')):
        ctx.fail()
    if not ctx.require_value(media_device, IDENTITY_FIELDS):
        ctx.fail()
    with ctx.scope('entityId'):
        if not ctx.pattern(media_device.get('entityId', ''), TELEVISION_ENTITY):
            ctx.fail()
    with ctx.scope('powerEntityId'):
        if not ctx.pattern(media_device.get('powerEntityId', ''), ENTITY_ID_PATTERN):
            ctx.fail()
    if 'screenImage' in media_device:
        with ctx.scope('screenImage'):
            _validate_screen_image(ctx, media_device['screenImage'], profile)
    validate_panel_extras(ctx, media_device)
    validate_layout_widget(ctx, media_device, TELEVISION_RULES)


def _validate_screen_image(ctx: ValidationContext, screen_image: Any, profile: dict) -> None:
    """屏幕图片：只有带屏幕的种类能写；``screenImage`` 必须是 ``{assetId}`` 且资源合法。"""
    if not profile['screen']:
        ctx.fail()
    ctx.require_mapping(screen_image, {'assetId'})
    asset_id = screen_image.get('assetId', '')
    if not isinstance(asset_id, str) or SCREEN_IMAGE_ASSET.fullmatch(asset_id) is None:
        ctx.fail()


def _validate_speakers(ctx: ValidationContext, devices: dict) -> None:
    spec = _CollectionSpec(devices, 'speakers', SPEAKER_FIELDS)
    for index, speaker in _unique_layout_widgets(ctx, spec):
        with ctx.scope('devices', spec.field_name, index, item=speaker):
            ctx.check_device_fields(speaker)
            validate_panel_extras(ctx, speaker)
            if not ctx.require_text(speaker, (*WIDGET_TEXT_FIELDS, 'entityId')):
                ctx.fail()
            if not ctx.require_value(speaker, IDENTITY_FIELDS):
                ctx.fail()
            with ctx.scope('entityId'):
                if not ctx.pattern(speaker.get('entityId', ''), TELEVISION_ENTITY):
                    ctx.fail()
            validate_layout_widget(ctx, speaker, SPEAKER_RULES)


def _validate_vacuums(ctx: ValidationContext, devices: dict) -> None:
    spec = _CollectionSpec(devices, 'vacuums', VACUUM_FIELDS)
    for index, vacuum in _unique_layout_widgets(ctx, spec):
        with ctx.scope('devices', spec.field_name, index, item=vacuum):
            _validate_vacuum(ctx, vacuum)


def _validate_vacuum(ctx: ValidationContext, vacuum: Any) -> None:
    validate_panel_extras(ctx, vacuum)
    ctx.check_device_fields(vacuum)
    if not ctx.require_text(vacuum, (*WIDGET_TEXT_FIELDS, 'entityId', 'deviceId', 'deviceName')):
        ctx.fail()
    if not ctx.require_value(vacuum, IDENTITY_FIELDS):
        ctx.fail()
    with ctx.scope('entityId'):
        if not ctx.pattern(vacuum.get('entityId', ''), VACUUM_ENTITY):
            ctx.fail()
    with ctx.scope('backgroundOpacity'):
        if 'backgroundOpacity' in vacuum and not ctx.number(vacuum['backgroundOpacity'], 0, 1):
            ctx.fail()
    validate_layout_widget(ctx, vacuum, VACUUM_RULES)
    # 跟随相机独立于 focusCamera。
    with ctx.scope('followCamera'):
        ctx.validate_camera(vacuum.get('followCamera'))
    # 厂商适配：平台枚举 + 石头轮询开关。
    with ctx.scope('vacuumPlatform'):
        if 'vacuumPlatform' in vacuum and vacuum.get('vacuumPlatform') not in ('dreame', 'ecovacs', 'roborock'):
            ctx.fail()
    with ctx.scope('roborockPolling'):
        if 'roborockPolling' in vacuum and not isinstance(vacuum.get('roborockPolling'), bool):
            ctx.fail()
    with ctx.scope('map'):
        _validate_vacuum_map(ctx, vacuum.get('map', {}))
    with ctx.scope('shortcuts'):
        _validate_vacuum_shortcuts(ctx, vacuum.get('shortcuts', []))
    with ctx.scope('relatedEntityIds'):
        related_entity_ids = vacuum.get('relatedEntityIds', [])
        if not isinstance(related_entity_ids, list) or any(
            not ctx.text(related_entity_id)
            or ENTITY_ID_PATTERN.fullmatch(related_entity_id) is None
            for related_entity_id in related_entity_ids
        ):
            ctx.fail()


def _validate_vacuum_map(ctx: ValidationContext, mapping: Any) -> None:
    """地图贴片：尺寸/旋转/透明度有界，实体只认相机或图片。"""
    ctx.require_mapping(mapping, VACUUM_MAP_FIELDS)
    if 'sourceMapId' in mapping and (
        not isinstance(mapping['sourceMapId'], str)
        or not 0 < len(mapping['sourceMapId']) <= MAX_SOURCE_MAP_ID_LENGTH
    ):
        ctx.fail()
    map_entity_id = mapping.get('entityId')
    if map_entity_id and (
        not ctx.text(map_entity_id) or VACUUM_MAP_ENTITY.fullmatch(map_entity_id) is None
    ):
        ctx.fail()
    if not ctx.numbers_within(mapping, VACUUM_MAP_BOUNDS):
        ctx.fail()
    if 'visible' in mapping and not isinstance(mapping['visible'], bool):
        ctx.fail()
    if 'traceOnly' in mapping and not isinstance(mapping['traceOnly'], bool):
        ctx.fail()


def _validate_vacuum_shortcuts(ctx: ValidationContext, shortcuts: Any) -> None:
    ctx.require_sequence(shortcuts)
    shortcut_ids: set = set()
    for shortcut in shortcuts:
        if not ctx.has_only(shortcut, VACUUM_SHORTCUT_FIELDS):
            ctx.fail()
        shortcut_id = shortcut.get('id')
        if not ctx.text(shortcut_id) or not shortcut_id or shortcut_id in shortcut_ids:
            ctx.fail()
        shortcut_ids.add(shortcut_id)
        if not ctx.require_text(shortcut, ('label', 'entityId')):
            ctx.fail()
        if not ctx.pattern(shortcut.get('entityId', ''), ENTITY_ID_PATTERN):
            ctx.fail()
        if not ctx.required_numbers(shortcut, (('x', -1_000_000, 1_000_000), ('y', -1_000_000, 1_000_000))):
            ctx.fail()
        if not ctx.positive_fields(shortcut, VACUUM_SHORTCUT_SIZE_FIELDS):
            ctx.fail()
        if 'height' in shortcut and not ctx.number(shortcut['height'], 0, 20):
            ctx.fail()
        if not ctx.icon(shortcut, MDI_ICON_LOOSE_PATTERN):
            ctx.fail()
        if not ctx.flag_fields(shortcut, VACUUM_SHORTCUT_FLAG_FIELDS):
            ctx.fail()
        if 'visible' in shortcut and not isinstance(shortcut['visible'], bool):
            ctx.fail()


def _validate_nas_devices(ctx: ValidationContext, devices: dict) -> None:
    spec = _CollectionSpec(devices, 'nas', NAS_FIELDS)
    for index, nas_device in _unique_layout_widgets(ctx, spec):
        with ctx.scope('devices', spec.field_name, index, item=nas_device):
            ctx.check_device_fields(nas_device)
            if not ctx.require_text(nas_device, (*WIDGET_TEXT_FIELDS, 'entityId')):
                ctx.fail()
            if not ctx.require_value(nas_device, IDENTITY_FIELDS):
                ctx.fail()
            with ctx.scope('entityId'):
                if not ctx.pattern(nas_device.get('entityId', ''), NAS_ENTITY):
                    ctx.fail()
            if 'statusSource' in nas_device:
                with ctx.scope('statusSource'):
                    _validate_nas_status_source(ctx, nas_device['statusSource'])
            validate_layout_widget(ctx, nas_device, NAS_RULES)


def _validate_nas_status_source(ctx: ValidationContext, status_source: Any) -> None:
    """NAS 状态源：指标实体不能重复，主实体必须是其中一个指标（或留空）。"""
    if (
        not isinstance(status_source, dict)
        or not NAS_STATUS_SOURCE_REQUIRED_FIELDS.issubset(status_source)
        or set(status_source) - NAS_STATUS_SOURCE_REQUIRED_FIELDS - NAS_STATUS_SOURCE_OPTIONAL_FIELDS
    ):
        ctx.fail()
    if (
        not ctx.text(status_source['deviceId'])
        or not status_source['deviceId']
        or not ctx.text(status_source['name'])
        or status_source['platform'] not in NAS_STATUS_SOURCE_PLATFORMS
    ):
        ctx.fail()
    primary_entity_id = status_source['primaryEntityId']
    if not isinstance(primary_entity_id, str) or (
        primary_entity_id != '' and NAS_STATUS_ENTITY.fullmatch(primary_entity_id) is None
    ):
        ctx.fail()
    metrics = status_source['metrics']
    ctx.require_sequence(metrics)
    metric_entity_ids: set[str] = set()
    for metric in metrics:
        if not isinstance(metric, dict) or set(metric) != NAS_METRIC_FIELDS:
            ctx.fail()
        metric_entity_id = metric['entityId']
        if (
            not isinstance(metric_entity_id, str)
            or NAS_STATUS_ENTITY.fullmatch(metric_entity_id) is None
            or metric_entity_id in metric_entity_ids
        ):
            ctx.fail()
        metric_entity_ids.add(metric_entity_id)
        if (
            not ctx.text(metric['label'])
            or metric['group'] not in NAS_METRIC_GROUPS
            or metric['kind'] not in NAS_METRIC_KINDS
        ):
            ctx.fail()
    if (metric_entity_ids and primary_entity_id not in metric_entity_ids) or (
        not metric_entity_ids and primary_entity_id != ''
    ):
        ctx.fail()
    if 'visibleMetrics' in status_source:
        visible_metrics = status_source['visibleMetrics']
        if (
            not isinstance(visible_metrics, list)
            or any(
                not isinstance(visible_entity_id, str) or visible_entity_id not in metric_entity_ids
                for visible_entity_id in visible_metrics
            )
            or len(set(visible_metrics)) != len(visible_metrics)
        ):
            ctx.fail()
    if 'groupOrder' in status_source:
        group_order = status_source['groupOrder']
        if (
            not isinstance(group_order, list)
            or len(group_order) > len(NAS_METRIC_GROUPS)
            or any(
                not isinstance(group, str) or group not in NAS_METRIC_GROUPS for group in group_order
            )
            or len(set(group_order)) != len(group_order)
        ):
            ctx.fail()



# environment


import re
from collections.abc import Callable
from dataclasses import dataclass

from .config_ctx import (
    CLICK_ACTIONS,
    CLICK_ACTIONS_PANEL_ONLY,
    CLICK_ACTIONS_WITH_PANEL,
    MDI_ICON_PATTERN,
    POSITION_BOUNDS,
    SIZE_FIELDS,
    WIDGET_FLAG_FIELDS,
    EnumSpec,
    WidgetRules,
    validate_appliance_extras,
)
from .device import validate_device_status_rules
from .door_opener import validate_door_opener_bindings
from .field_sets import WIDGET_COMMON_FIELDS
from .window import validate_window_bindings

#: environment 分区允许出现的键。
ENVIRONMENT_FIELDS = frozenset(
    {
        'curtains',
        'dimStrength',
        'airConditioners',
        'airPurifiers',
        'curtainGroups',
        'temperatureHumidity',
        'fans',
        'exhaustFans',
        'airers',
        'waterHeaters',
        # 取暖壁挂炉（climate 主实体 + 地暖盘管开关）。
        'heatingBoilers',
        'windowOpeners',
        # 环境「开门器」：宿主是户型里画的门，绑定 switch 实体。
        'doorOpeners',
    }
)


# ── 空调空调控件白名单（含浴室暖风档）。
AIR_CONDITIONER_FIELDS = frozenset(
    {
        *WIDGET_COMMON_FIELDS,
        'deviceId',
        'deviceName',
        'climateType',
        'extraControls',
        'extraDevices',
        'bathEffects',
    }
)
#: 普通空调只认 ``climate.*``；浴室暖风可退化为 ``fan.*``（暖风设备常以风扇呈现）。
AIR_CONDITIONER_ENTITY = re.compile(r'climate\.[a-z0-9_]+')
BATH_HEATER_ENTITY = re.compile(r'(climate|fan)\.[a-z0-9_]+')
#: 空调类型枚举与默认值。
CLIMATE_TYPES = ('air-conditioner', 'bath-heater')
#: 空调类型（默认普通空调）。
CLIMATE_TYPE_ENUM = EnumSpec('climateType', CLIMATE_TYPES, 'air-conditioner')
#: 浴室暖风联动：可用效果、禁止作为来源的域（这三类实体只该被读、不该当触发源）、条数上限。
BATH_EFFECTS = frozenset({'fan', 'heat', 'light', 'exhaust'})
BATH_EFFECT_EXCLUDED_SOURCE_DOMAINS = frozenset({'event', 'button', 'input_button'})
BATH_EFFECT_RULE_FIELDS = frozenset({'value', 'effect', 'entityId', 'attribute'})
MAX_BATH_EFFECT_RULES = 12

#: 空调共用骨架。
AIR_CONDITIONER_RULES = WidgetRules(
    allowed_fields=AIR_CONDITIONER_FIELDS,
    click_actions=CLICK_ACTIONS,
    default_click_action='focus',
    icon_pattern=MDI_ICON_PATTERN,
    flag_fields=WIDGET_FLAG_FIELDS,
    position_bounds=POSITION_BOUNDS,
    size_fields=SIZE_FIELDS,
)


# ── 家电（衣架 / 风扇 / 净化器 / 热水器）四类家电公共白名单。
APPLIANCE_FIELDS = frozenset(
    {
        *WIDGET_COMMON_FIELDS,
        'extraControls',
        'extraDevices',
    }
)
#: 风扇外观档位、朝向状态文本上限。
FAN_VISUAL_MODES = ('tower', 'ceiling')
#: 风扇外观（默认塔扇）。
FAN_VISUAL_MODE_ENUM = EnumSpec('visualMode', FAN_VISUAL_MODES, 'tower')
FAN_REVERSE_STATE_MAX_LENGTH = 120
#: 风扇主实体（可空：有 deviceId 时允许纯自定义附加功能驱动动画）与三个绑定实体。
FAN_ENTITY = re.compile(r'(?:fan|switch|input_boolean|binary_sensor)\.[a-z0-9_]+')
FAN_BINDINGS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ('speedEntityId', re.compile(r'(?:input_number|number|fan)\.[a-z0-9_]+')),
    ('directionEntityId', re.compile(r'(?:input_select|select|fan|switch|input_boolean)\.[a-z0-9_]+')),
    ('runEntityId', re.compile(r'(?:fan|switch|input_boolean|binary_sensor)\.[a-z0-9_]+')),
)
#: 净化器联动风速实体：必须是本控件附加控制里已有的实体。
AIRFLOW_ENTITY = re.compile(r'(switch|fan|binary_sensor|input_boolean)\.[a-z0-9_]+')
#: 热水器工作状态：字段、状态类型、状态实体域、状态文本上限。
WORKING_STATE_FIELDS = frozenset({'kind', 'active', 'entityId', 'inactive'})
WORKING_STATE_KINDS = ('flow', 'burning', 'heating')
#: 工作状态类型（无默认：缺失即拒绝）。
WORKING_STATE_KIND_ENUM = EnumSpec('kind', WORKING_STATE_KINDS, '')
WORKING_STATE_ENTITY = re.compile(r'(?:binary_sensor|sensor)\.[a-z0-9_]+')
WORKING_STATE_TEXT_LIMIT = 120
#: 衣架开关字段与行程时长（秒）边界。
AIRER_FLAG_FIELDS = ('animationReversed', 'positionReversed', 'liftReversed')
AIRER_TRAVEL_SECONDS = (5, 180)


@dataclass(frozen=True)
class ApplianceRules:
    """一类家电的判定表：集合名、实体域、白名单、点击动作档位。"""

    entity_pattern: re.Pattern[str]
    allowed_fields: frozenset[str]
    #: 点击动作档位（衣架只有聚焦与面板两档）。
    click_actions: tuple[str, ...] = CLICK_ACTIONS
    #: ``True`` 表示填了 ``deviceId`` 就可以不填 ``entityId``（风扇：纯附加功能驱动动画）。
    device_id_relaxes_entity: bool = False


#: 地暖动画跟随允许的附加功能实体域。
FLOOR_HEATING_ENTITY = re.compile(r'(?:switch|input_boolean|binary_sensor|sensor|climate)\.[a-z0-9_]+')

#: ``集合名 → 判定表``；字典顺序即校验顺序。新增一类家电只加一行。
APPLIANCE_RULES: dict[str, ApplianceRules] = {
    'airers': ApplianceRules(
        re.compile(r'cover\.[a-z0-9_]+'),
        APPLIANCE_FIELDS
        | frozenset({'travelSeconds', 'animationReversed', 'positionReversed', 'liftReversed'}),
        CLICK_ACTIONS_PANEL_ONLY,
    ),
    'fans': ApplianceRules(
        FAN_ENTITY,
        APPLIANCE_FIELDS
        | frozenset(
            {
                'speedEntityId',
                'directionEntityId',
                'runEntityId',
                'visualMode',
                'reverseState',
                'deviceId',
                'deviceName',
            }
        ),
        CLICK_ACTIONS,
        True,
    ),
    # 排气扇：只认 deviceId/deviceName，没有风速/方向/反转字段；主实体是 switch.* 或 fan.*，扇叶与气流只随启停。
    'exhaustFans': ApplianceRules(
        re.compile(r'(?:fan|switch)\.[a-z0-9_]+'),
        APPLIANCE_FIELDS | frozenset({'deviceId', 'deviceName'}),
        CLICK_ACTIONS,
        True,
    ),
    'airPurifiers': ApplianceRules(
        re.compile(r'fan\.[a-z0-9_]+'),
        APPLIANCE_FIELDS | frozenset({'deviceId', 'deviceName', 'airflowEntityId'}),
    ),
    'waterHeaters': ApplianceRules(
        re.compile(r'water_heater\.[a-z0-9_]+'),
        APPLIANCE_FIELDS | frozenset({'deviceId', 'deviceName', 'statusRules', 'workingState', 'floorHeating'}),
    ),
    # 取暖壁挂炉：主实体可以是 climate 或 water_heater；允许仅绑定 deviceId。它的附加功能里会带地暖动画跟随配置（`floorHeating`），旧版 `underfloorHeating` 继续兼容。
    'heatingBoilers': ApplianceRules(
        re.compile(r'(?:climate|water_heater)\.[a-z0-9_]+'),
        APPLIANCE_FIELDS
        | frozenset(
            {
                'deviceId',
                'deviceName',
                'underfloorHeating',
                'floorHeating',
                'heatingPanelStyle',
                'panelStyle',
            }
        ),
        device_id_relaxes_entity=True,
    ),
}


# ── 窗帘
CURTAIN_FIELDS = frozenset(
    {
        *WIDGET_COMMON_FIELDS,
        'coverKind',
        'curtainFabric',
        'coverKindOverride',
        'curtainFabricOverride',
        'coverDirection',
        'unboundPosition',
        'iconStateReversed',
    }
)
COVER_ENTITY = re.compile(r'cover\.[a-z0-9_]+')
COVER_DIRECTIONS = ('auto', 'left', 'right', 'split')
#: 窗帘开合方向（默认自动）。
COVER_DIRECTION_ENUM = EnumSpec('coverDirection', COVER_DIRECTIONS, 'auto')
COVER_KINDS = ('standard', 'dream', 'roller')
#: 窗帘品类（默认标准帘）。
COVER_KIND_ENUM = EnumSpec('coverKind', COVER_KINDS, 'standard')
CURTAIN_FABRICS = ('cloth', 'sheer')
#: 帘布材质（默认布帘）。
CURTAIN_FABRIC_ENUM = EnumSpec('curtainFabric', CURTAIN_FABRICS, 'cloth')
#: 窗帘上的「覆盖」布尔开关（语义与公共开关不同，故单列）。
CURTAIN_OVERRIDE_FIELDS = ('coverKindOverride', 'curtainFabricOverride')

#: 窗帘共用骨架。
CURTAIN_RULES = WidgetRules(
    allowed_fields=CURTAIN_FIELDS,
    click_actions=CLICK_ACTIONS_WITH_PANEL,
    default_click_action='focus',
    icon_pattern=MDI_ICON_PATTERN,
    flag_fields=WIDGET_FLAG_FIELDS,
    position_bounds=POSITION_BOUNDS,
    size_fields=SIZE_FIELDS,
)


# ── 温湿度计
CLIMATE_SENSOR_FIELDS = frozenset(
    {
        'x',
        'y',
        'id',
        'label',
        'floorId',
        'height',
        'columns',
        'size',
        'visible',
        'showMetricNames',
        'opacity',
        'iconSize',
        'hitSize',
        'temperatureEntityId',
        'humidityEntityId',
        'formaldehydeEntityId',
        'pm25EntityId',
        'pm10EntityId',
        'co2EntityId',
        'tvocEntityId',
        'aqiEntityId',
        'illuminanceEntityId',
        'batteryEntityId',
    }
)
#: 温湿度计的 10 个可选绑定实体（出现即必须是文本，非空必须匹配 ``sensor.*``）。
CLIMATE_SENSOR_BINDINGS: tuple[tuple[str, re.Pattern[str]], ...] = tuple(
    (key, re.compile(r'sensor\.[a-z0-9_]+'))
    for key in (
        'temperatureEntityId',
        'humidityEntityId',
        'formaldehydeEntityId',
        'pm25EntityId',
        'pm10EntityId',
        'co2EntityId',
        'tvocEntityId',
        'aqiEntityId',
        'illuminanceEntityId',
        'batteryEntityId',
    )
)
CLIMATE_SENSOR_FLAG_FIELDS = ('visible', 'showMetricNames')
#: 信息框列数上限（0 表示自适应）。
CLIMATE_SENSOR_MAX_COLUMNS = 4


# ── 窗帘分组
CURTAIN_GROUP_FIELDS = frozenset(
    {
        'x',
        'y',
        'id',
        'size',
        'label',
        'height',
        'floorId',
        'hitSize',
        'iconSize',
        'memberIds',
        'visible',
        'clickAction',
        'focusCamera',
        'panelLayout',
        'buttonHidden',
        'hiddenClickable',
    }
)
#: 分组恰好两个成员（成对开合语义）、面板排布枚举。
CURTAIN_GROUP_MEMBERS = 2
PANEL_LAYOUTS = ('horizontal', 'vertical')
#: 分组面板排布（默认横排）。
PANEL_LAYOUT_ENUM = EnumSpec('panelLayout', PANEL_LAYOUTS, 'horizontal')
#: 分组共用骨架（开关字段与其它控件一致）。
CURTAIN_GROUP_RULES = WidgetRules(
    allowed_fields=CURTAIN_GROUP_FIELDS,
    click_actions=CLICK_ACTIONS_WITH_PANEL,
    default_click_action='focus',
    icon_pattern=MDI_ICON_PATTERN,
    flag_fields=WIDGET_FLAG_FIELDS,
    position_bounds=POSITION_BOUNDS,
    size_fields=SIZE_FIELDS,
)


class EnvironmentSectionValidator:
    """一次 ``environment`` 分区校验；实例用完即弃（去重状态跟着校验走）。"""

    def __init__(self, ctx: ValidationContext) -> None:
        self.ctx = ctx
        # 集合级去重：每个集合在校验前各自重置。
        self.seen_ids: set = set()
        self.seen_models: set = set()
        # 窗帘分组回查用：窗帘 id → 该窗帘（成员楼层一致、不能是梦幻帘 …）。
        self.curtain_by_id: dict[str, dict] = {}
        self.used_group_members: set[str] = set()
        # 各家电集合自己的绑定/联动校验（``集合名 → 方法``）。
        self.appliance_bindings: dict[str, Callable[[Any], None]] = {
            'airers': self.validate_airer_bindings,
            'fans': self.validate_fan_bindings,
            'exhaustFans': self.validate_exhaust_fan_bindings,
            'airPurifiers': self.validate_air_purifier_bindings,
            'waterHeaters': self.validate_water_heater_bindings,
            # 壁挂炉：主实体必须是 climate（正则已在 APPLIANCE_RULES 里挡掉其它域）。
            'heatingBoilers': self.validate_heating_boiler_bindings,
        }

    # ── 入口

    def validate(self, environment: Any) -> None:
        if not self.ctx.has_only(environment, ENVIRONMENT_FIELDS):
            self.ctx.fail()
        with self.ctx.scope('dimStrength'):
            if not self.ctx.number(environment.get('dimStrength', 70), 0, 100):
                self.ctx.fail()
        self.validate_air_conditioners(environment)
        self.validate_appliances(environment)
        self.validate_curtains(environment)
        with self.ctx.scope('windowOpeners'):
            self.validate_window_openers(environment)
        with self.ctx.scope('doorOpeners'):
            self.validate_door_openers(environment)
        self.validate_climate_sensors(environment)
        self.validate_curtain_groups(environment)

    # ── 空调

    def validate_air_conditioners(self, environment: dict) -> None:
        with self.ctx.scope('airConditioners'):
            air_conditioners = environment.get('airConditioners', [])
            self.ctx.require_sequence(air_conditioners)
            self.reset_seen()
            for index, air_conditioner in enumerate(air_conditioners):
                with self.ctx.scope(index, item=air_conditioner):
                    if not self.ctx.has_only(air_conditioner, AIR_CONDITIONER_FIELDS):
                        self.ctx.fail()
                    if not self.register_widget(air_conditioner):
                        self.ctx.fail()
                    self.validate_air_conditioner(air_conditioner)

    def validate_air_conditioner(self, air_conditioner: Any) -> None:
        if not self.ctx.require_text(air_conditioner, (*WIDGET_TEXT_FIELDS, 'entityId')):
            self.ctx.fail()
        if not self.ctx.require_value(air_conditioner, IDENTITY_FIELDS):
            self.ctx.fail()
        with self.ctx.scope('climateType'):
            if not self.ctx.enum(air_conditioner, CLIMATE_TYPE_ENUM):
                self.ctx.fail()
        self.ctx.check_device_fields(air_conditioner)
        bound_entity_id = air_conditioner.get('entityId', '')
        with self.ctx.scope('entityId'):
            if air_conditioner.get('climateType') == 'bath-heater':
                entity_pattern = BATH_HEATER_ENTITY
            else:
                entity_pattern = AIR_CONDITIONER_ENTITY
            if not self.ctx.pattern(bound_entity_id, entity_pattern):
                self.ctx.fail()
        validate_layout_widget(self.ctx, air_conditioner, AIR_CONDITIONER_RULES)
        with self.ctx.scope('extraControls'):
            validate_appliance_extras(self.ctx, air_conditioner, bound_entity_id)
        with self.ctx.scope('bathEffects'):
            self.validate_bath_effects(air_conditioner)

    def validate_bath_effects(self, air_conditioner: dict) -> None:
        """浴室暖风联动：来源只能是本控件自身或它的附加控制实体（空实体不算来源）。"""
        rules = air_conditioner.get('bathEffects', [])
        if not isinstance(rules, list) or len(rules) > MAX_BATH_EFFECT_RULES:
            self.ctx.fail()
        allowed_sources = {
            air_conditioner.get('entityId', ''),
            *(control['entityId'] for control in air_conditioner.get('extraControls', [])),
        } - {''}
        for rule in rules:
            if not isinstance(rule, dict) or set(rule) != BATH_EFFECT_RULE_FIELDS:
                self.ctx.fail()
            source_entity_id = rule['entityId']
            source_domain = source_entity_id.split('.')[0] if isinstance(source_entity_id, str) else ''
            if (
                source_entity_id not in allowed_sources
                or source_domain in BATH_EFFECT_EXCLUDED_SOURCE_DOMAINS
                or rule.get('effect') not in BATH_EFFECTS
                or not self.ctx.text(rule.get('attribute'))
                or not self.ctx.text(rule.get('value'))
                or not rule.get('value')
            ):
                self.ctx.fail()

    # ── 家电

    def validate_appliances(self, environment: dict) -> None:
        for collection, rules in APPLIANCE_RULES.items():
            with self.ctx.scope(collection):
                appliances = environment.get(collection, [])
                self.ctx.require_sequence(appliances)
                self.reset_seen()
                for index, appliance in enumerate(appliances):
                    with self.ctx.scope(index, item=appliance):
                        if not self.ctx.has_only(appliance, rules.allowed_fields):
                            self.ctx.fail()
                        if not self.register_widget(appliance):
                            self.ctx.fail()
                        self.validate_appliance(appliance, rules)
                        self.appliance_bindings[collection](appliance)

    def validate_appliance(self, appliance: Any, rules: ApplianceRules) -> None:
        """家电公共判定：文本/身份/实体域/工作状态/附加控制/骨架。"""
        # 风扇主实体选填：有 deviceId 时允许空 entityId（纯自定义附加功能驱动动画）。
        if rules.device_id_relaxes_entity and self.ctx.text(appliance.get('deviceId', '')):
            required_text = WIDGET_TEXT_FIELDS
        else:
            required_text = (*WIDGET_TEXT_FIELDS, 'entityId')
        if not self.ctx.require_text(appliance, required_text):
            self.ctx.fail()
        if not self.ctx.require_value(appliance, IDENTITY_FIELDS):
            self.ctx.fail()
        bound_entity_id = appliance.get('entityId', '')
        with self.ctx.scope('entityId'):
            if not self.ctx.pattern(bound_entity_id, rules.entity_pattern):
                self.ctx.fail()
        with self.ctx.scope('workingState'):
            self.validate_working_state(appliance)
        with self.ctx.scope('extraControls'):
            validate_appliance_extras(self.ctx, appliance, bound_entity_id)
        validate_layout_widget(
            self.ctx,
            appliance,
            WidgetRules(
                allowed_fields=rules.allowed_fields,
                click_actions=rules.click_actions,
                default_click_action='focus',
                icon_pattern=MDI_ICON_PATTERN,
                flag_fields=WIDGET_FLAG_FIELDS,
                position_bounds=POSITION_BOUNDS,
                size_fields=SIZE_FIELDS,
            ),
        )

    def validate_airer_bindings(self, airer: Any) -> None:
        if 'travelSeconds' in airer and not self.ctx.number(airer['travelSeconds'], *AIRER_TRAVEL_SECONDS):
            self.ctx.fail()
        if not self.ctx.flag_fields(airer, AIRER_FLAG_FIELDS):
            self.ctx.fail()

    def validate_fan_bindings(self, fan: Any) -> None:
        self.ctx.check_device_fields(fan, 'runEntityId', 'speedEntityId', 'directionEntityId', 'reverseState')
        with self.ctx.scope('visualMode'):
            if not self.ctx.enum(fan, FAN_VISUAL_MODE_ENUM):
                self.ctx.fail()
        sources = {
            extra.get('entityId')
            for extra in fan.get('extraControls', [])
            if isinstance(extra, dict)
        }
        for key, domains in (
            ('runEntityId', 'switch|fan|binary_sensor|input_boolean'),
            ('speedEntityId', 'number|input_number'),
            ('directionEntityId', 'switch|input_boolean|select|input_select'),
        ):
            source: str = fan.get(key, '')
            if not source:
                continue
            if source not in sources or (
                re.fullmatch(rf'(?:{domains})\.[a-z0-9_]+', source) is None  # type: ignore
            ):
                self.ctx.fail(key, '请重新选择这个设备中已添加的附加功能作为动画来源。')
        reverse_state = fan.get('reverseState', '')
        if reverse_state:
            if not isinstance(reverse_state, str) or len(reverse_state) > FAN_REVERSE_STATE_MAX_LENGTH:
                self.ctx.fail('reverseState')
            if not fan.get('directionEntityId'):
                self.ctx.fail('reverseState')
        direction_entity_id = fan.get('directionEntityId', '')
        if isinstance(direction_entity_id, str) and direction_entity_id.startswith(('switch.', 'input_boolean.')):
            if fan.get('reverseState', '') not in ('', 'on', 'off'):
                self.ctx.fail('reverseState')

    def validate_exhaust_fan_bindings(self, exhaust_fan: Any) -> None:
        """排气扇：有主实体时必须先绑定设备；主实体域由判定表校验（switch / fan）。"""
        self.ctx.check_device_fields(exhaust_fan)
        if exhaust_fan.get('entityId') and not exhaust_fan.get('deviceId'):
            self.ctx.fail('deviceId', '请先绑定排气扇设备，再选择该设备的主实体。')

    def validate_air_purifier_bindings(self, air_purifier: Any) -> None:
        self.ctx.check_device_fields(air_purifier, 'airflowEntityId')
        airflow_entity_id = air_purifier.get('airflowEntityId', '')
        if not airflow_entity_id:
            return
        extra_control_ids = {
            control.get('entityId')
            for control in air_purifier.get('extraControls', [])
            if isinstance(control, dict)
        }
        if not AIRFLOW_ENTITY.fullmatch(airflow_entity_id) or airflow_entity_id not in extra_control_ids:
            self.ctx.fail(
                'airflowEntityId',
                '请在净化器的附加功能中重新选择出风开关，或恢复自动跟随。',
            )

    def validate_water_heater_bindings(self, water_heater: Any) -> None:
        self.ctx.check_device_fields(water_heater)
        status_rules = water_heater.get('statusRules', {})
        if status_rules and not water_heater.get('entityId') and not water_heater.get('deviceId'):
            self.ctx.fail('statusRules')
        with self.ctx.scope('statusRules'):
            validate_device_status_rules(status_rules, self.ctx.fail)
        with self.ctx.scope('floorHeating'):
            self.validate_floor_heating(water_heater)

    def validate_heating_boiler_bindings(self, boiler: Any) -> None:
        """取暖壁挂炉的主实体与地暖开关。

        只校验「这一层多要求什么」：
        - `deviceId` / `deviceName` 必须是文本（与其它家电同口径）；
        - `underfloorHeating` 出现时必须是布尔 —— 它控制「制热时显示本层盘管」，
          写字符串会让前端 `=== true` 判定失效（等于悄悄关掉）；
        - `heatingPanelStyle` 只能是 `thermostat` / `climate`（与 item 字段同名同枚举）；
          - 旧文档里的 `panelStyle`（`thermostat` / `air-conditioner`）继续放行，避免迁移期保存 422。
        """
        self.ctx.check_device_fields(boiler)
        with self.ctx.scope('underfloorHeating'):
            if 'underfloorHeating' in boiler and not isinstance(boiler['underfloorHeating'], bool):
                self.ctx.fail()
        with self.ctx.scope('heatingPanelStyle'):
            if boiler.get('heatingPanelStyle', 'thermostat') not in {'thermostat', 'climate'}:
                self.ctx.fail(reason='请选择温控卡或空调卡。')
        with self.ctx.scope('panelStyle'):
            if boiler.get('panelStyle', 'thermostat') not in {'thermostat', 'air-conditioner'}:
                self.ctx.fail(reason='请选择温控卡或空调卡。')
        with self.ctx.scope('floorHeating'):
            self.validate_floor_heating(boiler)

    def validate_floor_heating(self, item: dict) -> None:
        """地暖动画跟随来源：``false`` 关闭，或从已添加的附加功能中选择实体。"""
        if 'floorHeating' not in item:
            return
        rule = item['floorHeating']
        if rule is False:
            return
        source = rule.get('entityId') if isinstance(rule, dict) else None
        extra_entity_ids = {
            control.get('entityId')
            for control in item.get('extraControls', [])
            if isinstance(control, dict)
        }
        if (
            not isinstance(source, str)
            or FLOOR_HEATING_ENTITY.fullmatch(source) is None
            or source not in extra_entity_ids
        ):
            self.ctx.fail('entityId', '请从已添加的附加功能中选择地暖动画来源。')
        if source.startswith('sensor.'):
            active = rule.get('active')
            if (
                set(rule) != {'entityId', 'active'}
                or not isinstance(active, str)
                or not active.strip()
                or len(active) > 120
                or active.strip().lower() in {'unknown', 'unavailable'}
            ):
                self.ctx.fail('active', '请填写有效的地暖运行状态值。')
        elif set(rule) != {'entityId'}:
            self.ctx.fail('entityId', '只有传感器需要填写运行状态值。')

    def validate_working_state(self, appliance: Any) -> None:
        """热水器工作状态指示（``workingState``）。"""
        rule = appliance.get('workingState')
        if rule is None:
            return
        if not self.ctx.has_only(rule, WORKING_STATE_FIELDS) or set(rule) != set(WORKING_STATE_FIELDS):
            self.ctx.fail()
        with self.ctx.scope('kind'):
            if not self.ctx.enum(rule, WORKING_STATE_KIND_ENUM):
                self.ctx.fail()
        with self.ctx.scope('entityId'):
            if not WORKING_STATE_ENTITY.fullmatch(str(rule.get('entityId', ''))):
                self.ctx.fail()
        active_state = rule['active']
        inactive_state = rule['inactive']
        if any(
            not isinstance(state, str) or not state.strip() or len(state) > WORKING_STATE_TEXT_LIMIT
            for state in (active_state, inactive_state)
        ):
            self.ctx.fail()
        if active_state == inactive_state:
            self.ctx.fail()

    # ── 窗帘

    def validate_curtains(self, environment: dict) -> None:
        with self.ctx.scope('curtains'):
            curtains = environment.get('curtains', [])
            self.ctx.require_sequence(curtains)
            self.reset_seen()
            for index, curtain in enumerate(curtains):
                with self.ctx.scope(index, item=curtain):
                    if not self.ctx.has_only(curtain, CURTAIN_FIELDS):
                        self.ctx.fail()
                    # 窗帘只要求 id（floorId/modelId 允许缺省），但 id 不能为空。
                    if not curtain.get('id'):
                        self.ctx.fail()
                    if not self.register_widget(curtain):
                        self.ctx.fail()
                    self.validate_curtain(curtain)
                    self.curtain_by_id[curtain.get('id')] = curtain

    def validate_curtain(self, curtain: Any) -> None:
        if not self.ctx.require_text(curtain, (*WIDGET_TEXT_FIELDS, 'entityId')):
            self.ctx.fail()
        with self.ctx.scope('entityId'):
            if not self.ctx.pattern(curtain.get('entityId', ''), COVER_ENTITY):
                self.ctx.fail()
        if not self.ctx.flag_fields(curtain, CURTAIN_OVERRIDE_FIELDS):
            self.ctx.fail()
        with self.ctx.scope('coverDirection'):
            if not self.ctx.enum(curtain, COVER_DIRECTION_ENUM):
                self.ctx.fail()
        with self.ctx.scope('coverKind'):
            if not self.ctx.enum(curtain, COVER_KIND_ENUM):
                self.ctx.fail()
        with self.ctx.scope('curtainFabric'):
            if not self.ctx.enum(curtain, CURTAIN_FABRIC_ENUM):
                self.ctx.fail()
        with self.ctx.scope('unboundPosition'):
            if 'unboundPosition' in curtain and not self.ctx.number(curtain['unboundPosition'], 0, 100):
                self.ctx.fail()
        with self.ctx.scope('iconStateReversed'):
            if 'iconStateReversed' in curtain and not isinstance(curtain['iconStateReversed'], bool):
                self.ctx.fail()
        validate_layout_widget(self.ctx, curtain, CURTAIN_RULES)

    # ── 温湿度计

    def validate_climate_sensors(self, environment: dict) -> None:
        with self.ctx.scope('temperatureHumidity'):
            climate_sensors = environment.get('temperatureHumidity', [])
            self.ctx.require_sequence(climate_sensors)
            sensor_ids: set = set()
            for index, climate_sensor in enumerate(climate_sensors):
                with self.ctx.scope(index, item=climate_sensor):
                    if not self.ctx.has_only(climate_sensor, CLIMATE_SENSOR_FIELDS):
                        self.ctx.fail()
                    if not self.ctx.require_text(climate_sensor, ('id', 'floorId', 'label')):
                        self.ctx.fail()
                    sensor_id = climate_sensor.get('id')
                    if not sensor_id or not climate_sensor.get('floorId') or sensor_id in sensor_ids:
                        self.ctx.fail()
                    sensor_ids.add(sensor_id)
                    self.validate_climate_sensor(climate_sensor)

    def validate_climate_sensor(self, climate_sensor: Any) -> None:
        for key, _pattern in CLIMATE_SENSOR_BINDINGS:
            with self.ctx.scope(key):
                if not self.ctx.pattern(climate_sensor.get(key, ''), _pattern):
                    self.ctx.fail(key, '请选择 sensor 类型的实体，或清除这项绑定。')
        if not self.ctx.positive_fields(climate_sensor, SIZE_FIELDS):
            self.ctx.fail()
        if not self.ctx.numbers_within(climate_sensor, POSITION_BOUNDS):
            self.ctx.fail()
        if not self.ctx.flag_fields(climate_sensor, CLIMATE_SENSOR_FLAG_FIELDS):
            self.ctx.fail()
        # 信息框列数：0 表示自适应。
        with self.ctx.scope('columns'):
            if 'columns' in climate_sensor and (
                type(climate_sensor['columns']) is not int
                or not 0 <= climate_sensor['columns'] <= CLIMATE_SENSOR_MAX_COLUMNS
            ):
                self.ctx.fail(reason='请重新选择自动排列或每行 1 到 4 项。')
        with self.ctx.scope('opacity'):
            if 'opacity' in climate_sensor and not self.ctx.number(climate_sensor['opacity'], 0, 1):
                self.ctx.fail()

    # ── 窗帘分组

    # ── 开窗器（窗扇）

    def validate_window_openers(self, environment: dict) -> None:
        """开窗器绑定：字段白名单 / 模型身份 / 检测实体 / 默认开度。

        与窗帘分开走：开窗器的 ``modelId`` 指向**窗扇**（``window:<窗>:<扇>``），
        而不是整扇窗模型；两者的合法字段也不同（开窗器有 ``openPercent`` / ``labelMode``，
        没有 ``coverKind`` / ``curtainFabric``）。
        """
        openers = environment.get('windowOpeners', [])
        validate_window_bindings(openers)

    def validate_door_openers(self, environment: dict) -> None:
        """开门器绑定：宿主是门模型，实体必须是 ``switch.*``。

        与开窗器分开校验：门的 ``modelId`` 是 ``door:<id>``、实体是开关（不是 cover），
        还多一个 ``switchMode``（保持型 / 点动型）。
        """
        door_openers = environment.get('doorOpeners', [])
        validate_door_opener_bindings(door_openers)

    def validate_curtain_groups(self, environment: dict) -> None:
        with self.ctx.scope('curtainGroups'):
            groups = environment.get('curtainGroups', [])
            self.ctx.require_sequence(groups)
            group_ids: set = set()
            self.used_group_members = set()
            for index, group in enumerate(groups):
                with self.ctx.scope(index, item=group):
                    if not self.ctx.has_only(group, CURTAIN_GROUP_FIELDS):
                        self.ctx.fail()
                    if not self.ctx.text(group.get('id')) or not group.get('id') or group.get('id') in group_ids:
                        self.ctx.fail()
                    group_ids.add(group.get('id'))
                    self.validate_curtain_group(group)

    def validate_curtain_group(self, group: Any) -> None:
        if not self.ctx.text(group.get('label', '')):
            self.ctx.fail()
        members = group.get('memberIds')
        if (
            not isinstance(members, list)
            or len(members) != CURTAIN_GROUP_MEMBERS
            or any(not isinstance(member, str) or not member for member in members)
            or len(set(members)) != CURTAIN_GROUP_MEMBERS
        ):
            self.ctx.fail('memberIds', '请重新选择两条同层的窗帘组成组合。')
        # 成员必须都是已存在的窗帘，且不能被别的分组占用。
        if any(member not in self.curtain_by_id or member in self.used_group_members for member in members):
            self.ctx.fail()
        self.used_group_members.update(members)
        floor_id = group.get('floorId')
        if not self.ctx.text(floor_id) or not floor_id:
            self.ctx.fail()
        # 两片窗帘必须同层、且不能是梦幻帘（分组只做成对开合）。
        member_curtains = [self.curtain_by_id[member] for member in members]
        if (
            any(curtain.get('floorId') != floor_id for curtain in member_curtains)
            or any(curtain.get('coverKind') == 'dream' for curtain in member_curtains)
        ):
            self.ctx.fail()
        if floor_id == 'all' or f'curtain-group:{group.get("id")}' in self.curtain_by_id:
            self.ctx.fail()
        if member_curtains[0].get('entityId') and member_curtains[0].get('entityId') == member_curtains[
            1
        ].get('entityId'):
            self.ctx.fail()
        if not self.ctx.enum(group, PANEL_LAYOUT_ENUM):
            self.ctx.fail()
        validate_layout_widget(self.ctx, group, CURTAIN_GROUP_RULES)

    # ── 共享小工具

    def reset_seen(self) -> None:
        """集合之间不共享去重：同一个 ``id`` 出现在两个集合里是合法的。"""
        self.seen_ids = set()
        self.seen_models = set()

    def register_widget(self, widget: Any) -> bool:
        """登记控件的 ``id`` 与 ``(floorId, modelId)``；任一重复即返回 ``False``。

        ``(floorId, modelId)`` 只有两边都非空时才参与去重：缺 ``modelId`` 的控件
        之间不算"同一个模型"。
        """
        if not isinstance(widget, dict):
            return False
        widget_id = widget.get('id')
        model_key = (widget.get('floorId'), widget.get('modelId'))
        if widget_id in self.seen_ids:
            return False
        if all(model_key) and model_key in self.seen_models:
            return False
        self.seen_ids.add(widget_id)
        if all(model_key):
            self.seen_models.add(model_key)
        return True


def validate_environment_section(ctx: ValidationContext, properties: dict) -> None:
    """environment 分区校验入口：不合规处直接经 ``ctx.fail()`` 抛 422。"""
    with ctx.scope('environment'):
        EnvironmentSectionValidator(ctx).validate(properties.get('environment', {}))



# lights


import re

from .config_ctx import (
    CLICK_ACTIONS,
    MDI_ICON_PATTERN,
    POSITION_BOUNDS,
    WIDGET_FLAG_FIELDS,
    WidgetRules,
)
from ...domains.studio3d.lighting import (
    BASE_LIGHTING_BOUNDS as LIGHTING_BOUNDS,
)
from ...domains.studio3d.lighting import (
    valid_base_lighting_by_theme,
)

#: ``baseLighting`` 的字段与边界（键表即白名单）。**唯一真源**在:mod:`domains.studio3d.lighting` —— 户型草稿保存与这里的控件校验必须用同一份区间。
BASE_LIGHTING_BOUNDS: dict[str, tuple[float, float]] = dict(LIGHTING_BOUNDS)
#: 顶层文本属性：出现即必须是长度受限文本。
TEXT_PROPERTY_KEYS = ('label', 'instanceName', 'floorSelection')
#: 场景 id：32 位小写十六进制（与前端 sceneId 生成口径一致）。
SCENE_ID_PATTERN = re.compile(r'[0-9a-f]{32}')
#: 灯光卡片字段白名单。
LIGHT_FIELDS = frozenset(
    {
        'x',
        'y',
        'id',
        'icon',
        'size',
        'label',
        'height',
        'floorId',
        'groupId',
        'hitSize',
        'visible',
        'entityId',
        'iconSize',
        'clickAction',
        'effectRange',
        'focusCamera',
        'buttonHidden',
        'fadeDuration',
        'effectDefaults',
        'hiddenClickable',
        'longPressSeconds',
        'longPressOpensPanel',
        'temperatureFallback',
        'standardLightEffects',
    }
)
#: 灯光卡片必须以文本出现的字段。
LIGHT_TEXT_FIELDS = ('id', 'floorId', 'groupId', 'entityId', 'label')
#: 光效色温兜底：``default`` 默认暖白 3500K，``floorplan`` 跟随户型灯具色温。
LIGHT_TEMPERATURE_FALLBACKS = frozenset({'default', 'floorplan'})
#: 灯光卡片数值字段：出现即必须在区间内。``longPressSeconds`` 与上游一致收在 0.3–1.5 秒（前端滑杆同区间）。
LIGHT_NUMBER_BOUNDS: tuple[tuple[str, float, float], ...] = (
    ('fadeDuration', 0, 10),
    ('longPressSeconds', 0.3, 1.5),
)
#: 灯光卡片「出现即必须为正数」的字段（尺寸另判：必须存在）。
LIGHT_POSITIVE_FIELDS = ('iconSize', 'hitSize')
#: 灯光卡片共用骨架。尺寸不交给骨架：灯的 ``size`` 是**必须存在**且为正，而骨架只做「出现即正」。
LIGHT_RULES = WidgetRules(
    allowed_fields=LIGHT_FIELDS,
    click_actions=CLICK_ACTIONS,
    default_click_action='focus',
    icon_pattern=MDI_ICON_PATTERN,
    # 逐灯「长按打开弹窗」开关。灯光是唯一带这个开关的控件，所以不从 WIDGET_FLAG_FIELDS 全局扩，避免其它控件跟着放宽。
    flag_fields=(*WIDGET_FLAG_FIELDS, 'longPressOpensPanel'),
    position_bounds=POSITION_BOUNDS,
    size_fields=(),
    position_required=True,
)
#: 默认灯光效果（亮度 / 色温 K）。上限 150 与前端 ``LIGHT_EFFECT_DEFAULTS`` 一致；收紧到 100 会让含这些灯光的控件在保存时整份 422。
LIGHT_EFFECT_BOUNDS: dict[str, tuple[float, float]] = {
    'brightness': (0, 150),
    'kelvin': (1000, 20000),
}
#: 效果范围：四个键必须齐全（多一个少一个都不合规）。
LIGHT_EFFECT_RANGE_FIELDS = frozenset({'brightnessMax', 'brightnessMin', 'temperatureMax', 'temperatureMin'})
#: 效果范围边界：``(下限键, 上限键, 低, 高)``，并要求下限 ≤ 上限。
LIGHT_EFFECT_RANGE_BOUNDS: tuple[tuple[str, str, float, float], ...] = (
    ('brightnessMin', 'brightnessMax', 0, 150),
    ('temperatureMin', 'temperatureMax', 1000, 20000),
)
#: 逐灯自定义光效的键集：多一个少一个都 422（前端 `standardLightEffectsDraft` 总是写满四个）。
STANDARD_LIGHT_EFFECT_FIELDS = frozenset({'enabled', 'effectRange', 'effectDefaults', 'temperatureFallback'})
#: 自定义光效里的默认值键集：开启自定义后必须两项齐全。
STANDARD_LIGHT_EFFECT_DEFAULT_FIELDS = frozenset({'brightness', 'kelvin'})


class LightsSectionValidator:
    """灯光分区校验：跨件状态（重复 ``id``）挂在实例上，逐灯判定拆成小方法。"""

    def __init__(self, ctx: ValidationContext) -> None:
        self._ctx = ctx
        self._seen_ids: set[Any] = set()

    def validate(self, properties: dict) -> None:
        ctx = self._ctx
        with ctx.scope('baseLighting'):
            if not ctx.bounded_map(properties.get('baseLighting', {}), BASE_LIGHTING_BOUNDS):
                ctx.fail()
        with ctx.scope('baseLightingByTheme'):
            if 'baseLightingByTheme' in properties and not valid_base_lighting_by_theme(
                properties['baseLightingByTheme']
            ):
                ctx.fail()
        for key in TEXT_PROPERTY_KEYS:
            with ctx.scope(key):
                if key in properties and not ctx.text(properties[key]):
                    ctx.fail(reason='需要使用不超过 128 个字符的文本，请检查控件备注或重新选择楼层。')
        with ctx.scope('sceneId'):
            scene_id = properties.get('sceneId', '')
            if not isinstance(scene_id, str) or not scene_id or not ctx.pattern(scene_id, SCENE_ID_PATTERN):
                ctx.fail()
        with ctx.scope('lights'):
            lights = properties.get('lights', [])
            ctx.require_sequence(lights)
            for index, light in enumerate(lights):
                with ctx.scope(index, item=light):
                    self._validate_light(light)
        with ctx.scope('lightCombinations'):
            validate_light_combinations(ctx, properties)

    def _validate_light(self, light: Any) -> None:
        ctx = self._ctx
        light_id = light.get('id') if isinstance(light, dict) else None
        if not ctx.has_only(light, LIGHT_FIELDS) or not ctx.require_text(light, LIGHT_TEXT_FIELDS):
            ctx.fail()
        if not light_id or light_id in self._seen_ids:
            ctx.fail()
        self._seen_ids.add(light_id)
        with ctx.scope('entityId'):
            if not ctx.pattern(light.get('entityId', ''), ENTITY_ID_PATTERN):
                ctx.fail()
        validate_layout_widget(ctx, light, LIGHT_RULES)
        with ctx.scope('size'):
            if not ctx.positive_number(light.get('size')):
                ctx.fail()
        if not ctx.numbers_within(light, LIGHT_NUMBER_BOUNDS) or not ctx.positive_fields(
            light, LIGHT_POSITIVE_FIELDS
        ):
            ctx.fail()
        with ctx.scope('effectDefaults'):
            if 'effectDefaults' in light and not ctx.bounded_map(light['effectDefaults'], LIGHT_EFFECT_BOUNDS):
                ctx.fail()
        effect_range = light.get('effectRange')
        if effect_range is not None:
            with ctx.scope('effectRange'):
                self._validate_effect_range(effect_range)
        with ctx.scope('temperatureFallback'):
            if 'temperatureFallback' in light and light['temperatureFallback'] not in LIGHT_TEMPERATURE_FALLBACKS:
                ctx.fail()
        if 'standardLightEffects' in light:
            with ctx.scope('standardLightEffects'):
                self._validate_standard_effects(light['standardLightEffects'])
        with ctx.scope('focusCamera'):
            ctx.validate_camera(light.get('focusCamera'))

    def _validate_standard_effects(self, effects: Any) -> None:
        """逐灯自定义光效：键集精确、``enabled`` 是布尔、范围与默认值都要齐全。

        与顶层 ``effectRange``/``effectDefaults`` 同口径：范围必须四个键齐全且下限不高于
        上限；默认值必须恰好 ``brightness`` + ``kelvin`` 且落在同一组边界内。
        """
        ctx = self._ctx
        if (
            not isinstance(effects, dict)
            or set(effects) != STANDARD_LIGHT_EFFECT_FIELDS
            or not isinstance(effects['enabled'], bool)
        ):
            ctx.fail()
        if effects['effectRange'] is None:
            ctx.fail()
        self._validate_effect_range(effects['effectRange'])
        effect_defaults = effects['effectDefaults']
        if not isinstance(effect_defaults, dict) or set(effect_defaults) != STANDARD_LIGHT_EFFECT_DEFAULT_FIELDS:
            ctx.fail()
        if not ctx.bounded_map(effect_defaults, LIGHT_EFFECT_BOUNDS):
            ctx.fail()
        if effects['temperatureFallback'] not in LIGHT_TEMPERATURE_FALLBACKS:
            ctx.fail()

    def _validate_effect_range(self, effect_range: Any) -> None:
        ctx = self._ctx
        if not isinstance(effect_range, dict) or set(effect_range) != LIGHT_EFFECT_RANGE_FIELDS:
            ctx.fail()
        for minimum_key, maximum_key, low, high in LIGHT_EFFECT_RANGE_BOUNDS:
            minimum = effect_range[minimum_key]
            maximum = effect_range[maximum_key]
            if not ctx.number(minimum, low, high) or not ctx.number(maximum, low, high) or minimum > maximum:
                ctx.fail()


#: 灯光组合字段白名单。
LIGHT_COMBINATION_FIELDS = frozenset(
    {
        'x',
        'y',
        'id',
        'icon',
        'size',
        'label',
        'height',
        'floorId',
        'hitSize',
        'iconSize',
        'memberIds',
        'clickAction',
        'focusCamera',
        'buttonHidden',
        'hiddenClickable',
    }
)
#: 灯光组合 id：``light-combo:`` + 允许字符。
LIGHT_COMBO_ID_PATTERN = re.compile(r'light-combo:[a-zA-Z0-9_-]+')
#: 灯光组合点击动作。
LIGHT_COMBINATION_CLICK_ACTIONS = ('focus', 'panel')


def validate_light_combinations(ctx: ValidationContext, properties: dict) -> None:
    """校验顶层 ``lightCombinations``：标识、同层成员、唯一归属与布局数值。"""
    combinations = properties.get('lightCombinations', [])
    if not isinstance(combinations, list):
        with ctx.scope():
            ctx.fail()
    lights = properties.get('lights', [])
    floors: dict[str, Any] = {}
    if isinstance(lights, list):
        for light in lights:
            if isinstance(light, dict) and isinstance(light.get('id'), str):
                floors[light['id']] = light.get('floorId')
    entries: set[str] = set()
    used: set[str] = set()
    for index, group in enumerate(combinations):
        with ctx.scope('lightCombinations', index, item=group):
            if not isinstance(group, dict) or set(group) - LIGHT_COMBINATION_FIELDS:
                ctx.fail()
            combo_id = group.get('id')
            floor = group.get('floorId')
            members = group.get('memberIds')
            with ctx.scope('id'):
                if (
                    not isinstance(combo_id, str)
                    or not ctx.text(combo_id)
                    or LIGHT_COMBO_ID_PATTERN.fullmatch(combo_id) is None  # type: ignore
                    or combo_id in entries
                ):
                    ctx.fail(reason='灯光组合标识无效或重复。')
            with ctx.scope('floorId'):
                if (
                    not ctx.text(floor)
                    or not floor
                    or floor == 'all'
                    or not ctx.text(group.get('label', ''))
                ):
                    ctx.fail()
            with ctx.scope('memberIds'):
                if (
                    not isinstance(members, list)
                    or len(members) < 2
                    or any(
                        not isinstance(member, str)
                        or not member
                        or floors.get(member) != floor
                        or member in used
                        for member in members
                    )
                    or len(set(members)) != len(members)
                ):
                    ctx.fail(reason='请选择至少两盏同楼层且未重复组合的灯。')
            if any(
                not ctx.number(group.get(axis), low, high)
                for axis, low, high in (
                    ('x', -1_000_000, 1_000_000),
                    ('y', -1_000_000, 1_000_000),
                    ('height', 0, 20),
                )
            ):
                ctx.fail()
            if any(
                not ctx.positive_number(group.get(field))
                for field in ('size', 'iconSize', 'hitSize')
            ):
                ctx.fail()
            with ctx.scope('clickAction'):
                if group.get('clickAction', 'focus') not in LIGHT_COMBINATION_CLICK_ACTIONS:
                    ctx.fail()
            if any(
                field in group and type(group[field]) is not bool
                for field in ('buttonHidden', 'hiddenClickable')
            ):
                ctx.fail()
            with ctx.scope('icon'):
                if 'icon' in group and (
                    not isinstance(group.get('icon'), str)
                    or MDI_ICON_PATTERN.fullmatch(group['icon']) is None
                ):
                    ctx.fail()
            with ctx.scope('focusCamera'):
                ctx.validate_camera(group.get('focusCamera'))
            entries.add(combo_id)  # type: ignore — 已在上文 isinstance + ctx.text 保证 str
            used.update(members)


def validate_lights_section(ctx: ValidationContext, properties: dict) -> None:
    """灯光与场景分区校验：baseLighting 边界、场景 id、灯光列表；不合规处直接经 ``ctx.fail()`` 抛 422。"""
    LightsSectionValidator(ctx).validate(properties)



# security


import re
from itertools import pairwise

from .config_ctx import MDI_ICON_PATTERN, EnumSpec
from .lock import validate_lock_bindings

# ── 白名单与判定表

#: ``security`` 分区允许出现的集合。
SECURITY_SECTIONS = frozenset({'presenceSensors', 'cameras', 'locks', 'alarms', 'windows'})

#: 告警卡片数量上限。
MAX_ALARMS = 100
#: 告警卡片字段白名单。
ALARM_FIELDS = frozenset(
    {
        'id',
        'kind',
        'floorId',
        'x',
        'y',
        'height',
        'size',
        'fontSize',
        'opacity',
        'label',
        'entityId',
        'secondaryEntityId',
        'batteryEntityId',
        'visible',
        'modelId',
        'workStateEntityId',
        'theme',
        'overlay',
        'icon',
        'iconSize',
        'hitSize',
        'buttonHidden',
        'hiddenClickable',
        'focusCamera',
        'cardWidth',
        'labelMode',
        'positionMode',
        'fixedX',
        'fixedY',
    }
)
#: 告警类型枚举（缺字段即不合规，因此默认值取空串）。
ALARM_KIND = EnumSpec('kind', ('moisture', 'smoke', 'gas'), '')
#: 告警标签显示：隐藏 / 常驻 / 报警时显示（默认常驻）。
ALARM_LABEL_MODE = EnumSpec('labelMode', ('hidden', 'always', 'alarm'), 'always')
#: 告警主题枚举。
ALARM_THEME = EnumSpec('theme', ('default', 'warm-wood'), 'default')
#: 主实体：按类型区分可接受的域（烟雾额外接受 ``event.*``）。
ALARM_ENTITY_PATTERNS: dict[str, re.Pattern[str]] = {
    'gas': re.compile(r'(?:binary_sensor|sensor)\.[a-z0-9_]+'),
    'smoke': re.compile(r'(?:binary_sensor|sensor|event)\.[a-z0-9_]+'),
    'moisture': re.compile(r'binary_sensor\.[a-z0-9_]+'),
}
#: 漏水副传感器（只有 ``moisture`` 允许）。
ALARM_SECONDARY_PATTERN = re.compile(r'binary_sensor\.[a-z0-9_]+')
#: 电量实体。
ALARM_BATTERY_PATTERN = re.compile(r'sensor\.[a-z0-9_]+')
#: 工作状态实体。
ALARM_WORK_STATE_PATTERN = re.compile(r'(?:sensor|binary_sensor)\.[a-z0-9_]+')
#: 告警卡片数值字段边界（``size`` 改用「只要求正数」，与图标尺寸同口径）。
ALARM_NUMBER_BOUNDS: tuple[tuple[str, float, float], ...] = (
    ('x', -1_000_000, 1_000_000),
    ('y', -1_000_000, 1_000_000),
    ('height', 0, 20),
    ('opacity', 0, 1),
    ('cardWidth', 80, 480),
)
#: 告警卡片「只要求为正数」的字段（字号 / 基准尺寸都不设上限：放大是用户明确意图）。
ALARM_SIZE_FIELDS = ('size', 'iconSize', 'hitSize', 'fontSize')
#: 告警标签在画面中的定位方式：跟随 3D 位置，或固定到仪表盘画面（0..100 百分比）。
ALARM_POSITION_MODE = EnumSpec('positionMode', ('follow', 'fixed'), 'follow')
#: 固定定位的坐标边界（百分比）。
ALARM_POSITION_BOUNDS: tuple[tuple[str, float, float], ...] = (
    ('fixedX', 0, 100),
    ('fixedY', 0, 100),
)
#: 告警卡片开关字段。
ALARM_FLAG_FIELDS = ('visible', 'overlay', 'buttonHidden', 'hiddenClickable')

#: 摄像头字段白名单。
CAMERA_FIELDS = frozenset(
    {
        'x',
        'y',
        'id',
        'icon',
        'size',
        'label',
        'height',
        'floorId',
        'hitSize',
        'modelId',
        'visible',
        'entityId',
        'fontSize',
        'iconSize',
        'focusCamera',
        'buttonHidden',
        'cameraSource',
        'secondSource',
        'fit',
        'go2rtcUrl',
        'backgroundOpacity',
        'viewEnabled',
        'viewAnimated',
        'viewAngle',
        'viewDistance',
        'viewTransparency',
        'extraDevices',
        'extraControls',
    }
)
#: 摄像头身份字段：必须存在、非空、且是长度受限文本。
CAMERA_IDENTITY_FIELDS = ('id', 'floorId', 'modelId')
#: 摄像头来源枚举：默认 HA 实体；选 go2rtc 时地址必须能通过白名单归一（据此才能反代）。
CAMERA_SOURCE = EnumSpec('cameraSource', ('entity', 'go2rtc'), 'entity')
#: 摄像头弹窗画面比例：默认 contain（完整可见），fill 为铺满裁切。
CAMERA_FIT = EnumSpec('fit', ('fill', 'contain'), 'contain')
#: 摄像头实体：只接受 ``camera.*``。
CAMERA_ENTITY_PATTERN = re.compile(r'camera\.[a-z0-9_]+')
#: go2rtc 地址长度上限。
MAX_GO2RTC_URL_LENGTH = 2048
#: 摄像头数值字段边界（高度可负：贴附天花板的机位；尺寸字段只要求正数）。
CAMERA_NUMBER_BOUNDS: tuple[tuple[str, float, float], ...] = (
    ('x', -1_000_000, 1_000_000),
    ('y', -1_000_000, 1_000_000),
    ('height', -1000, 1000),
    ('backgroundOpacity', 0, 1),
    ('viewAngle', 15, 180),
    ('viewDistance', 0.5, 20),
    ('viewTransparency', 0, 100),
)
#: 摄像头「只要求为正数」的尺寸字段：上限由前端画布约束，服务端不再卡死区间。
CAMERA_SIZE_FIELDS = ('size', 'iconSize', 'fontSize', 'hitSize')
#: 摄像头开关字段。
CAMERA_FLAG_FIELDS = ('visible', 'buttonHidden', 'viewEnabled', 'viewAnimated')

#: 人体感应字段白名单。
PRESENCE_FIELDS = frozenset(
    {
        'id',
        'size',
        'color',
        'label',
        'route',
        'speed',
        'floorId',
        'modelId',
        'deviceId',
        'entityId',
        'character',
        'waveScale',
        'deviceName',
        'hitPadding',
        'focusCamera',
        'routeClosed',
        'triggerMode',
        'waveEnabled',
        'waveOpacity',
        'clickToFocus',
        'displayPages',
        'triggerValue',
        'displayDuration',
        'triggerThreshold',
    }
)
#: 人物造型 / 配色 / 触发方式枚举。
PRESENCE_CHARACTER = EnumSpec('character', ('traveler', 'bean', 'glow'), 'traveler')
PRESENCE_COLOR = EnumSpec('color', ('cyan', 'orange'), 'cyan')
PRESENCE_TRIGGER_MODE = EnumSpec('triggerMode', ('auto', 'threshold', 'equals', 'change'), 'auto')
#: ``displayPages`` 允许的页面集合。
PRESENCE_PAGES = frozenset({'overview', 'light', 'environment', 'devices', 'vacuum', 'security'})
#: ``displayPages`` 默认值（必须是 ``list``：``'all'`` 与自定义列表是两种形态）。
PRESENCE_DEFAULT_PAGES: list[str] = ['overview', 'light', 'security']
#: 页面数量上限。
MAX_PRESENCE_PAGES = 6
#: 感应实体写法：``domain.object_id``，对象名放宽到 200 字符（模板生成的实体较长）。
PRESENCE_ENTITY_PATTERN = re.compile(r'[a-z_]+\.[a-z0-9_]{1,200}')
#: 事件型实体前缀：``event.*`` 的传感器按事件驱动估算停留时长。
EVENT_ENTITY_PREFIX = 'event.'
#: ``triggerValue`` 长度上限。
MAX_TRIGGER_VALUE_LENGTH = 128
#: 阈值 / 坐标 / 时长的数值边界。
PRESENCE_THRESHOLD_MAX = 1_000_000
PRESENCE_COORDINATE_MAX = 1_000_000
MAX_DISPLAY_DURATION = 3600
#: 路线点数：闭合路线至少 3 点，开放路线允许空。
ROUTE_CLOSED_MIN_POINTS = 3
MAX_ROUTE_POINTS = 128
#: 路线点必须是恰好含 ``x`` / ``y`` 的字典。
ROUTE_POINT_FIELDS = frozenset({'x', 'y'})
#: 三点共线判定阈值（叉积绝对值超过它才算"有拐角"）。
CROSS_PRODUCT_EPSILON = 1e-6


class SecuritySectionValidator:
    """``security`` 分区校验：跨件状态（重复键）挂在实例上，逐件判定拆成小方法。"""

    def __init__(self, ctx: ValidationContext) -> None:
        self._ctx = ctx
        self._alarm_ids: set[Any] = set()
        self._camera_ids: set[Any] = set()
        self._camera_models: set[tuple[Any, Any]] = set()
        self._presence_ids: set[Any] = set()
        self._presence_models: set[tuple[Any, Any]] = set()

    def validate(self, properties: dict) -> None:
        with self._ctx.scope('security'):
            security = properties.get('security', {})
            if not isinstance(security, dict) or set(security) - SECURITY_SECTIONS:
                self._ctx.fail()
            with self._ctx.scope('locks'):
                validate_lock_bindings(self._ctx, security.get('locks', []))
            with self._ctx.scope('windows'):
                validate_window_bindings(security.get('windows', []))
            self._validate_alarms(security.get('alarms', []))
            self._validate_cameras(security.get('cameras', []))
            self._validate_presence_sensors(security.get('presenceSensors', []))

    # ── 告警卡片

    def _validate_alarms(self, alarms: Any) -> None:
        with self._ctx.scope('alarms'):
            if not isinstance(alarms, list) or len(alarms) > MAX_ALARMS:
                self._ctx.fail()
            for index, alarm in enumerate(alarms):
                with self._ctx.scope(index, item=alarm):
                    self._validate_alarm(alarm)
                    alarm_id = alarm['id']
                    if alarm_id in self._alarm_ids:
                        self._ctx.fail()
                    self._alarm_ids.add(alarm_id)

    def _validate_alarm(self, alarm: Any) -> None:
        ctx = self._ctx
        if not ctx.has_only(alarm, ALARM_FIELDS) or not ctx.enum(alarm, ALARM_KIND):
            ctx.fail()
        if not ctx.requires(alarm, ('id', 'floorId')) or not ctx.require_text(alarm, ('id', 'floorId', 'label')):
            ctx.fail()
        with ctx.scope('id'):
            if alarm['floorId'] == 'all' or alarm['id'] in self._alarm_ids:
                ctx.fail()
        alarm_kind = alarm['kind']
        with ctx.scope('entityId'):
            if not ctx.pattern(alarm.get('entityId', ''), ALARM_ENTITY_PATTERNS[alarm_kind]):
                ctx.fail()
        secondary_entity = alarm.get('secondaryEntityId', '')
        if secondary_entity and (
            alarm_kind != 'moisture' or not ctx.pattern(secondary_entity, ALARM_SECONDARY_PATTERN)
        ):
            ctx.fail()
        with ctx.scope('batteryEntityId'):
            if not ctx.pattern(alarm.get('batteryEntityId', ''), ALARM_BATTERY_PATTERN):
                ctx.fail()
        with ctx.scope('workStateEntityId'):
            if not ctx.pattern(alarm.get('workStateEntityId', ''), ALARM_WORK_STATE_PATTERN):
                ctx.fail()
        model_id = alarm.get('modelId', '')
        if not ctx.enum(alarm, ALARM_THEME) or (model_id and not ctx.text(model_id)):
            ctx.fail()
        if not ctx.enum(alarm, ALARM_LABEL_MODE) or not ctx.enum(alarm, ALARM_POSITION_MODE):
            ctx.fail()
        if not ctx.numbers_within(alarm, ALARM_NUMBER_BOUNDS) or not ctx.numbers_within(
            alarm, ALARM_POSITION_BOUNDS
        ):
            ctx.fail()
        if not ctx.positive_fields(alarm, ALARM_SIZE_FIELDS) or not ctx.flag_fields(alarm, ALARM_FLAG_FIELDS):
            ctx.fail()
        if not ctx.icon(alarm, MDI_ICON_PATTERN):
            ctx.fail()
        ctx.validate_camera(alarm.get('focusCamera'))

    # ── 摄像头

    def _validate_cameras(self, cameras: Any) -> None:
        with self._ctx.scope('cameras'):
            if not isinstance(cameras, list):
                self._ctx.fail()
            for index, camera in enumerate(cameras):
                with self._ctx.scope(index, item=camera):
                    self._validate_camera(camera)
                    if not self._ctx.register_layout_widget(self._camera_ids, self._camera_models, camera):
                        self._ctx.fail()
                    if camera['floorId'] == 'all':
                        self._ctx.fail()

    def _validate_camera(self, camera: Any) -> None:
        ctx = self._ctx
        if not ctx.has_only(camera, CAMERA_FIELDS):
            ctx.fail()
        validate_panel_extras(ctx, camera)
        if not ctx.require_value(camera, CAMERA_IDENTITY_FIELDS) or not ctx.require_text(
            camera, CAMERA_IDENTITY_FIELDS
        ):
            ctx.fail()
        if (
            not ctx.require_text(camera, ('label', 'icon'))
            or not ctx.enum(camera, CAMERA_SOURCE)
            or not ctx.enum(camera, CAMERA_FIT)
        ):
            ctx.fail()
        with ctx.scope('cameraSource'):
            validate_camera_source(camera, ctx.fail, required='secondSource' in camera)
        if 'secondSource' in camera:
            second = camera['secondSource']
            if (
                not isinstance(second, dict)
                or set(second) - {'entityId', 'go2rtcUrl', 'cameraSource'}
            ):
                ctx.fail()
            validate_camera_source(second, ctx.fail, required=True)
        if not ctx.numbers_within(camera, CAMERA_NUMBER_BOUNDS):
            ctx.fail()
        if not ctx.positive_fields(camera, CAMERA_SIZE_FIELDS) or not ctx.flag_fields(camera, CAMERA_FLAG_FIELDS):
            ctx.fail()
        ctx.validate_camera(camera.get('focusCamera'))

    # ── 人体感应

    def _route_point_ok(self, point: Any) -> bool:
        """路线点：恰好 ``{x, y}`` 且两个分量都是有限数。"""
        if not isinstance(point, dict) or set(point) != ROUTE_POINT_FIELDS:
            return False
        # 遍历 ``ROUTE_POINT_FIELDS`` 而不是写字面量 ``('x', 'y')``：Cython 会把「单字符字符串字面量容器」的循环变量推断成 unicode 字符码，``point[axis]`` 因此变成按字符码查表（Cython 3.3 会就这条推断告警）。换成模块级名字后不做这层推断，且字段集保持单一来源 —— 将来加轴不会出现「形状校验放行、数值校验漏查」的分叉。
        return all(
            self._ctx.number(point[axis], -PRESENCE_COORDINATE_MAX, PRESENCE_COORDINATE_MAX)
            for axis in ROUTE_POINT_FIELDS
        )

    def _validated_route(self, route: Any, route_closed: Any) -> list:
        """路线整体形状：列表、点数下限随 ``routeClosed`` 变化、每个点都合规。

        返回**收窄后的列表**而不是 ``bool``：调用方随后要 ``len`` / 下标 / 迭代，
        判定与收窄分家会让「已经校验过」这个事实对静态分析不可见，只能靠 ``# type: ignore``
        把它和真正的空值风险一起遮掉。
        """
        if not isinstance(route, list):
            self._ctx.fail()
        min_points = 0 if route_closed is False else ROUTE_CLOSED_MIN_POINTS
        if not min_points <= len(route) <= MAX_ROUTE_POINTS:
            self._ctx.fail()
        if not all(self._route_point_ok(point) for point in route):
            self._ctx.fail()
        return route

    def _pages_ok(self, pages: Any) -> bool:
        """``displayPages``：1..6 个互不重复的已知页面。"""
        if not isinstance(pages, list) or not 1 <= len(pages) <= MAX_PRESENCE_PAGES:
            return False
        if any(not isinstance(page, str) or page not in PRESENCE_PAGES for page in pages):
            return False
        return len(set(pages)) == len(pages)

    def _validate_presence_sensors(self, sensors: Any) -> None:
        with self._ctx.scope('presenceSensors'):
            if not isinstance(sensors, list):
                self._ctx.fail()
            for index, sensor in enumerate(sensors):
                with self._ctx.scope(index, item=sensor):
                    self._validate_presence_sensor(sensor)

    def _validate_presence_sensor(self, sensor: Any) -> None:
        ctx = self._ctx
        if not ctx.has_only(sensor, PRESENCE_FIELDS) or not ctx.require_text(sensor, ('deviceId', 'deviceName')):
            ctx.fail()
        sensor_id = sensor.get('id')
        if not ctx.text(sensor_id) or not sensor_id or sensor_id in self._presence_ids:
            ctx.fail()
        self._presence_ids.add(sensor_id)
        if (
            not isinstance(sensor.get('waveEnabled', True), bool)
            or not ctx.number(sensor.get('waveScale', 1), 0.25, 3)
            or not ctx.number(sensor.get('waveOpacity', 68), 0, 100)
        ):
            ctx.fail()
        if (
            not ctx.require_text(sensor, ('label',))
            or not ctx.text(sensor.get('floorId'))
            or sensor.get('floorId') == 'all'
        ):
            ctx.fail()
        if 'modelId' in sensor:
            self._register_presence_model(sensor)
        sensor_entity = sensor.get('entityId')
        with ctx.scope('entityId'):
            if not isinstance(sensor_entity, str) or (
                sensor_entity and not ctx.pattern(sensor_entity, PRESENCE_ENTITY_PATTERN)
            ):
                ctx.fail()
        if not ctx.enum(sensor, PRESENCE_CHARACTER) or not ctx.enum(sensor, PRESENCE_COLOR):
            ctx.fail()
        if not ctx.enum(sensor, PRESENCE_TRIGGER_MODE):
            ctx.fail()
        trigger_mode = sensor.get('triggerMode', 'auto')
        if 'triggerValue' in sensor and (
            not isinstance(sensor['triggerValue'], str) or len(sensor['triggerValue']) > MAX_TRIGGER_VALUE_LENGTH
        ):
            ctx.fail()
        if trigger_mode == 'equals' and not str(sensor.get('triggerValue', 'on')).strip():
            ctx.fail()
        if 'triggerThreshold' in sensor and not ctx.number(
            sensor['triggerThreshold'], -PRESENCE_THRESHOLD_MAX, PRESENCE_THRESHOLD_MAX
        ):
            ctx.fail()
        self._validate_presence_duration(sensor)
        self._validate_presence_behavior(sensor)
        self._validate_presence_route(sensor)

    def _register_presence_model(self, sensor: dict) -> None:
        model_id = sensor['modelId']
        if not self._ctx.text(model_id) or not model_id:
            self._ctx.fail()
        model_key = (sensor.get('floorId'), model_id)
        if model_key in self._presence_models:
            self._ctx.fail()
        self._presence_models.add(model_key)

    def _validate_presence_duration(self, sensor: dict) -> None:
        """停留时长：事件型传感器（``equals`` / ``change`` / ``event.*``）按事件持续时间估算。"""
        trigger_mode = sensor.get('triggerMode', 'auto')
        sensor_entity = sensor.get('entityId')
        bound_entity = sensor_entity if isinstance(sensor_entity, str) else ''
        event_sensor = trigger_mode in ('equals', 'change') or (
            trigger_mode == 'auto' and bound_entity.startswith(EVENT_ENTITY_PREFIX)
        )
        default_duration = 30 if event_sensor else 0
        min_duration = 1 if event_sensor else 0
        if not self._ctx.number(
            sensor.get('displayDuration', default_duration), min_duration, MAX_DISPLAY_DURATION
        ):
            self._ctx.fail()

    def _validate_presence_behavior(self, sensor: dict) -> None:
        ctx = self._ctx
        pages = sensor.get('displayPages', PRESENCE_DEFAULT_PAGES)
        if pages != 'all' and not self._pages_ok(pages):
            ctx.fail()
        if not ctx.number(sensor.get('speed', 0.45), 0.1, 2) or not ctx.number(sensor.get('size', 1), 0.25, 3):
            ctx.fail()
        if not isinstance(sensor.get('clickToFocus', False), bool) or not ctx.number(
            sensor.get('hitPadding', 8), 0, 80
        ):
            ctx.fail()
        ctx.validate_camera(sensor.get('focusCamera'))

    def _validate_presence_route(self, sensor: dict) -> None:
        ctx = self._ctx
        if not isinstance(sensor.get('routeClosed', True), bool):
            ctx.fail()
        route_closed = sensor.get('routeClosed')
        route = self._validated_route(sensor.get('route'), route_closed)
        if route_closed is False:
            return
        if len({(point['x'], point['y']) for point in route}) != len(route):
            ctx.fail()
        first_point = route[0]
        if not any(
            abs(
                (second['x'] - first_point['x']) * (third['y'] - first_point['y'])
                - (second['y'] - first_point['y']) * (third['x'] - first_point['x'])
            )
            > CROSS_PRODUCT_EPSILON
            for second, third in pairwise(route)
        ):
            ctx.fail()


def validate_security_section(ctx: ValidationContext, properties: dict) -> None:
    """security 分区校验：告警卡片、摄像头、人体感应、门锁与窗户；不合规处直接经 ``ctx.fail()`` 抛 422。"""
    SecuritySectionValidator(ctx).validate(properties)
