"""core 分区校验实现。"""
from __future__ import annotations

import re

from ..config_ctx import ValidationContext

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
        'immersiveMode',
        'immersiveScale',
        'hideSidebarWhenZoomed',
        'hideIconsWhileRotating',
        # 单层浏览手势开关：默认关闭（缺省视为旧行为），只接受布尔。
        'viewGesturesEnabled',
        # 取暖壁挂炉面板样式：温控卡 / 空调卡。
        'heatingPanelStyle',
        # 材质主题引用：主题本体另存，这里只允许一个 `mtheme:` id。
        'materialThemeId',
        # 日夜切换的备用 3D 外观；开启日夜后前端总会写入。
        'alternateAppearance',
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
    with ctx.scope('hideSidebarWhenZoomed'):
        if 'hideSidebarWhenZoomed' in properties and not isinstance(properties['hideSidebarWhenZoomed'], bool):
            ctx.fail()
    with ctx.scope('immersiveMode'):
        if 'immersiveMode' in properties and not isinstance(properties['immersiveMode'], bool):
            ctx.fail()
    with ctx.scope('immersiveScale'):
        if not ctx.number(properties.get('immersiveScale', 110), 50, 150):
            ctx.fail(reason='沉浸缩放比例应在 50% 到 150% 之间。')
    if properties.get('immersiveMode') and properties.get('layoutMode', 'free') != 'fill':
        with ctx.scope('immersiveMode'):
            ctx.fail(reason='请先将 3D 交互布局设为「铺满」，再开启沉浸式交互。')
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
