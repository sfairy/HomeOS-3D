"""lights 分区校验实现。"""
from __future__ import annotations

import re
from typing import Any

from ..config_ctx import (
    CLICK_ACTIONS,
    ENTITY_ID_PATTERN,
    MDI_ICON_PATTERN,
    POSITION_BOUNDS,
    WIDGET_FLAG_FIELDS,
    ValidationContext,
    WidgetRules,
    validate_layout_widget,
)
from ...studio3d.lighting import (
    BASE_LIGHTING_BOUNDS as LIGHTING_BOUNDS,
)
from ...studio3d.lighting import (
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
        'heightOffset',
        'followFloor',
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
        from ..marker_height import validate_marker_height

        validate_marker_height(light, low=-6, high=20, path='灯光标签')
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
        'heightOffset',
        'followFloor',
        'floorId',
        'hitSize',
        'iconSize',
        'memberIds',
        'clickAction',
        'focusCamera',
        'buttonHidden',
        'adjustTurnsOn',
        'hiddenClickable',
    }
)
#: 单个灯光组合最多容纳的灯数。
MAX_COMBINATION_LIGHTS = 6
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
            from ..marker_height import validate_marker_height

            validate_marker_height(group, low=-1000, high=1000, path='灯光组合标签')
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
            if 'adjustTurnsOn' in group:
                with ctx.scope('adjustTurnsOn'):
                    if type(group['adjustTurnsOn']) is not bool:
                        ctx.fail(reason='请重新设置调节时是否自动开灯。')
            if isinstance(members, list) and len(members) > MAX_COMBINATION_LIGHTS:
                with ctx.scope('memberIds'):
                    ctx.fail(reason=f'每个灯光组合最多选择 {MAX_COMBINATION_LIGHTS} 盏灯。')
            if any(
                not ctx.number(group.get(axis), low, high)
                for axis, low, high in (
                    ('x', -1_000_000, 1_000_000),
                    ('y', -1_000_000, 1_000_000),
                    ('height', -6, 20),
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
