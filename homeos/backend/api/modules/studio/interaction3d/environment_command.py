"""3D 环境 / 媒体设备控制的纯绑定选择与模型校验规则。

从 ``modules/studio/routers/interaction3d_control.py`` 与 ``modules/studio/routers/interaction3d_common.py`` 下沉，路由只做
鉴权、DTO 与调用编排；本模块不依赖 API / Pydantic 请求模型。
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any

from fastapi import HTTPException

from .climate import require_air_conditioner_model, validate_climate_command
from .cover import require_curtain_model, validate_cover_command
from .media_device import MEDIA_DEVICE_PROFILES
from .speaker import SPEAKER_MODEL_TYPES

#: 面板类控件的附加控制 dispatch 映射：设备类型 → (分区, 集合, 模型类型, 名称)。
PANEL_EXTRAS: dict[str, tuple[str, str, tuple[str, ...], str]] = {
    **{
        f'{kind}-extra': ('devices', profile['collection'], (profile['model_type'],), profile['label'])
        for kind, profile in MEDIA_DEVICE_PROFILES.items()
    },
    'speaker-extra': ('devices', 'speakers', tuple(SPEAKER_MODEL_TYPES), '智能音响'),
    'vacuum-extra': ('devices', 'vacuums', ('robotvacuum',), '扫地机'),
    'camera-extra': ('security', 'cameras', ('camera', 'outdoor-camera'), '摄像头'),
}
#: 全部设备附加控制类型集合。
APPLIANCE_EXTRA_KINDS = frozenset({
    'climate-extra',
    'airer-extra',
    'fan-extra',
    'exhaust-fan-extra',
    'purifier-extra',
    'water-heater-extra',
    'heating-boiler-extra',
    'device-extra',
    *PANEL_EXTRAS,
})

@dataclass(frozen=True)
class _EnvironmentDeviceFlags:
    """环境类设备分支的布尔开关（由 device_kind / domain 派生）。"""

    is_climate_extra: bool
    is_bath_heater: bool
    is_airer: bool
    is_fan: bool
    is_exhaust: bool
    is_cover: bool
    is_water_heater: bool
    generic_device: bool
    extra_domain: bool
    is_purifier: bool
    is_window_opener: bool
    #: 环境「开门器」：绑定集合 ``doorOpeners``，实体是 ``switch.*``。
    is_door_opener: bool
    #: 取暖壁挂炉：主实体 ``climate.*``，绑定集合 ``heatingBoilers``。
    is_heating_boiler: bool
    #: 新风 / 净化器的同设备「风速档位」选择实体（海信新风「自动」档）。
    is_fan_speed_select: bool

def _scene_has_model(scene: dict, bindings: list[dict], model_type: str | frozenset[str]) -> bool:
    """绑定的 modelId 是否仍能在户型对应楼层里找到指定类型的模型。

    ``model_type`` 可以是单个类型或类型集合（智能音响有音箱 / 长条 / 立式三种造型）。
    """
    allowed_types = frozenset({model_type}) if isinstance(model_type, str) else model_type
    return any(
        model.get('id') == binding.get('modelId') and model.get('type') in allowed_types
        for binding in bindings
        for floor in scene.get('floors', [])
        if floor.get('id') == binding.get('floorId')
        for model in floor.get('scene', {}).get('items', [])
    )

def _environment_device_flags(command: Any) -> _EnvironmentDeviceFlags:
    """派生环境类设备分支的布尔开关。"""
    is_climate_extra = command.device_kind == 'climate-extra'
    is_bath_heater = command.device_kind == 'bath-heater'
    is_airer = command.device_kind in {'airer', 'airer-extra'}
    is_fan = command.device_kind in {'fan', 'fan-extra'}
    # 排气扇：主实体是 `switch.*` 或 `fan.*`，但语义与电风扇/净化器都不同。
    is_exhaust = command.device_kind in {'exhaust-fan', 'exhaust-fan-extra'}
    is_cover = command.domain == 'cover'
    # 开窗器：HA 里同样是 ``cover`` 域，但绑定集合、文案与模型校验都不同。
    is_window_opener = command.device_kind in {'window-opener', 'window-opener-extra'}
    # 开门器：宿主是户型里的门，实体是开关；与开窗器共用「开/关/停」心智但集合不同。
    is_door_opener = command.device_kind in {'door-opener', 'door-opener-extra'}
    is_heating_boiler = command.device_kind in {'heating-boiler', 'heating-boiler-extra'}
    is_water_heater = command.domain == 'water_heater' or command.device_kind == 'water-heater-extra'
    is_fan_speed_select = bool(getattr(command, 'fan_speed_select', False))
    generic_device = command.device_kind == 'device-extra'
    extra_domain = command.device_kind in APPLIANCE_EXTRA_KINDS or command.device_kind in {
        'window-opener-extra',
        'door-opener-extra',
    }
    is_purifier = not (
        command.device_kind in PANEL_EXTRAS
        or is_climate_extra
        or is_bath_heater
        or is_airer
        or is_fan
        or is_exhaust
        or is_water_heater
        or generic_device
        or is_cover
        # 开门器的实体也是 switch 域，不排掉会被当成净化器兜底（文案与集合都会错）。
        or is_door_opener
        or is_heating_boiler
    ) and (
        command.domain == 'fan'
        or command.device_kind == 'purifier-extra'
        or is_fan_speed_select
    )
    return _EnvironmentDeviceFlags(
        is_climate_extra=is_climate_extra,
        is_bath_heater=is_bath_heater,
        is_airer=is_airer,
        is_fan=is_fan,
        is_exhaust=is_exhaust,
        is_cover=is_cover,
        is_water_heater=is_water_heater,
        generic_device=generic_device,
        extra_domain=extra_domain,
        is_purifier=is_purifier,
        is_window_opener=is_window_opener,
        is_door_opener=is_door_opener,
        is_heating_boiler=is_heating_boiler,
        is_fan_speed_select=is_fan_speed_select,
    )

_ENVIRONMENT_DEVICE_KINDS: tuple[tuple[str, str, str | None], ...] = (
    ('is_heating_boiler', '取暖壁挂炉', 'heatingBoilers'),
    ('is_climate_extra', '空调', 'airConditioners'),
    ('is_bath_heater', '浴霸', 'airConditioners'),
    ('is_airer', '晾衣架', 'airers'),
    ('is_fan', '电风扇', 'fans'),
    ('is_exhaust', '排气扇', 'exhaustFans'),
    ('is_water_heater', '热水器', 'waterHeaters'),
    ('generic_device', '设备', None),
    ('is_window_opener', '开窗器', 'windowOpeners'),
    ('is_door_opener', '开门器', 'doorOpeners'),
    ('is_cover', '窗帘', 'curtains'),
)

def _environment_device_kind(
    command: Any, flags: _EnvironmentDeviceFlags
) -> tuple[str, str]:
    """设备中文名 + 绑定集合名；未识别类型按空气净化器/空调兜底。"""
    fallback = (
        ('空气净化器', 'airPurifiers')
        if command.domain == 'fan' or flags.extra_domain or getattr(flags, 'is_fan_speed_select', False)
        else ('空调', 'airConditioners')
    )
    for flag, label, collection in _ENVIRONMENT_DEVICE_KINDS:
        if getattr(flags, flag):
            return (label, collection or fallback[1])
    return fallback

def _environment_device_name(
    command: Any, flags: _EnvironmentDeviceFlags
) -> str:
    """错误文案里使用的设备中文名。"""
    return _environment_device_kind(command, flags)[0]

def _environment_bindings_collection(
    command: Any, flags: _EnvironmentDeviceFlags
) -> str:
    """按设备类型选择 environment 下的绑定集合名。"""
    return _environment_device_kind(command, flags)[1]

def _environment_declared_bindings(
    properties: dict, command: Any, flags: _EnvironmentDeviceFlags
) -> list[dict]:
    """取控件声明的绑定列表，浴霸再按 climateType 过滤。"""
    collection = _environment_bindings_collection(command, flags)
    bindings = properties.get('environment', {}).get(collection, [])
    if flags.is_bath_heater:
        bindings = [binding for binding in bindings if binding.get('climateType') == 'bath-heater']
    return bindings

def _filter_environment_bindings(
    bindings: list[dict], command: Any
) -> list[dict]:
    """按 binding_id / floor / model 过滤绑定；三者都未提供时原样返回。"""
    if not (command.binding_id or command.binding_floor_id or command.binding_model_id):
        return bindings
    return [
        binding
        for binding in bindings
        if (not command.binding_id or binding.get('id') == command.binding_id)
        and (not command.binding_floor_id or binding.get('floorId') == command.binding_floor_id)
        and (not command.binding_model_id or binding.get('modelId') == command.binding_model_id)
    ]

def _primary_environment_binding(
    bindings: list[dict], command: Any, flags: _EnvironmentDeviceFlags
) -> dict | None:
    """主绑定：extra 分支没有主实体。"""
    if flags.extra_domain:
        return None
    return next((binding for binding in bindings if binding.get('entityId') == command.entity_id), None)

def _fan_speed_select_owner_binding(
    bindings: list[dict], command: Any, select_device_id: str = ''
) -> dict | None:
    """风速档位选择实体的归属主绑定：按同设备 deviceId 或实体 object_id 前缀关联到风机。"""
    select_object_id = str(getattr(command, 'entity_id', '') or '').partition('.')[2]
    scored: list[tuple[int, dict]] = []
    for binding in bindings:
        binding_entity_id = str(binding.get('entityId') or '')
        fan_object_id = binding_entity_id.partition('.')[2]
        score = 0
        if select_device_id and binding.get('deviceId') == select_device_id:
            score += 4
        if (
            select_object_id
            and fan_object_id
            and (select_object_id == fan_object_id or select_object_id.startswith(fan_object_id + '_'))
        ):
            score += 2
        if score:
            scored.append((score, binding))
    if not scored:
        return None
    best_score = max(score for score, _ in scored)
    best_bindings = [binding for score, binding in scored if score == best_score]
    return best_bindings[0] if len(best_bindings) == 1 else None

def _extra_environment_owners(
    bindings: list[dict], command: Any, flags: _EnvironmentDeviceFlags
) -> list[dict]:
    """附加实体所属的绑定列表（仅 extra 分支）。"""
    if not flags.extra_domain:
        return []
    owners = [
        binding
        for binding in bindings
        if any(extra.get('entityId') == command.entity_id for extra in binding.get('extraControls', []))
    ]
    if owners or not flags.generic_device:
        return owners
    # 通用设备无附加卡片时，主实体本身可作为唯一主开关被角标点击控制。
    if command.domain not in {'switch', 'input_boolean', 'fan'} or command.service not in {
        'turn_on',
        'turn_off',
    }:
        return []
    return [
        binding
        for binding in bindings
        if binding.get('entityId') == command.entity_id or binding.get('mainEntityId') == command.entity_id
    ]

@dataclass(frozen=True)
class _EnvironmentBindingScope:
    """模型校验所需的绑定视图：声明绑定、通用设备画像与主绑定。"""

    flags: _EnvironmentDeviceFlags
    bindings: list[dict]
    generic_bindings: list[tuple[dict, dict]]
    primary: dict | None

_ENVIRONMENT_MODEL_TYPES: tuple[tuple[str, tuple[str, ...] | str], ...] = (
    ('is_fan', ('fan', 'ceiling-fan')),
    ('is_exhaust', 'exhaust-fan'),
    ('is_purifier', 'airpurifier'),
    ('is_water_heater', ('storagewaterheater', 'gaswaterheater')),
)

def _model_check_bindings(scope: _EnvironmentBindingScope, owner: dict | None) -> list[dict]:
    """校验对象：附加实体只看 owner，否则看整组声明绑定。"""
    return [owner] if owner else scope.bindings

def _model_check_entity_id(command: Any, owner: dict | None) -> str:
    """错误文案里指向的实体 id（与校验对象保持一致）。"""
    return owner.get('entityId', '') if owner else command.entity_id

def _require_environment_binding_model(
    command: Any,
    scene: dict,
    scope: _EnvironmentBindingScope,
    owner: dict | None = None,
) -> None:
    """校验绑定（含附加实体 owner）对应模型是否仍存在于户型中。"""
    try:
        _require_binding_model_by_kind(command, scene, scope, owner)
    except (ValueError, KeyError, TypeError, AttributeError) as error:
        raise HTTPException(409, detail='户型暂时无法读取，请稍后重试。') from error

def _require_binding_model_by_kind(
    command: Any,
    scene: dict,
    scope: _EnvironmentBindingScope,
    owner: dict | None,
) -> None:
    """按设备类型分派到对应的模型校验器。"""
    flags = scope.flags
    panel_owner = PANEL_EXTRAS.get(command.device_kind)
    if panel_owner:
        _, _, model_types, label = panel_owner
        target = owner or scope.primary
        if target is None:
            raise ValueError('附加实体绑定缺失。')
        models = [
            model
            for floor in scene.get('floors', [])
            if floor.get('id') == target.get('floorId')
            for model in floor.get('scene', {}).get('items', [])
            if model.get('id') == target.get('modelId')
        ]
        if len(models) != 1 or models[0].get('type') not in model_types:
            raise HTTPException(409, detail=f'{label}模型已移除，请重新选择。')
        return
    if flags.is_heating_boiler:
        binding = owner or scope.primary
        if binding is None:
            raise ValueError('取暖壁挂炉绑定缺失。')
        require_air_conditioner_model(
            [binding],
            binding.get('entityId', ''),
            scene,
            model_type='heating-boiler',
        )
        return
    if flags.generic_device:
        from .device import require_device_model

        if owner is None:
            raise ValueError('设备绑定缺失。')
        profile = next(profile for profile, binding in scope.generic_bindings if binding is owner)
        require_device_model(owner, scene, profile['model_type'])
        return
    if flags.is_window_opener:
        from .window import require_window_model

        target = owner or scope.primary
        if target is None:
            raise ValueError('开窗器绑定缺失。')
        require_window_model(target, scene)
        return
    if flags.is_airer:
        target = owner or scope.primary
        if target is None:
            raise ValueError('晾衣架绑定缺失。')
        require_curtain_model([target], target['entityId'], scene, model_type='airer')
        return
    for flag, model_type in _ENVIRONMENT_MODEL_TYPES:
        if not getattr(flags, flag):
            continue
        require_air_conditioner_model(
            _model_check_bindings(scope, owner),
            _model_check_entity_id(command, owner),
            scene,
            model_type=model_type,
        )
        return
    (require_curtain_model if flags.is_cover else require_air_conditioner_model)(
        _model_check_bindings(scope, owner),
        _model_check_entity_id(command, owner),
        scene,
    )

def _require_media_binding_identity(command: Any) -> None:
    """投影仪没有屏幕，只能靠「这台模型」定位。三个绑定身份缺一就分不清是哪一台。"""
    if command.device_kind == 'projector' and not (
        command.binding_id and command.binding_floor_id and command.binding_model_id
    ):
        raise HTTPException(422, detail='投影仪控制缺少绑定身份。')

def _bare_binding_id(binding_id: str | None, device_kind: str | None) -> str:
    """剥掉舞台内部定位键前缀（``television:<id>``），兼容缓存中的旧运行时。"""
    value = str(binding_id or '')
    prefix = f'{device_kind}:' if device_kind else ''
    return value[len(prefix):] if prefix and value.startswith(prefix) else value

def _match_media_bindings(
    bindings: list[dict],
    command: Any,
) -> list[dict]:
    """先按实体筛；命令带了任意绑定身份字段时再逐字段收窄（投影仪必须带齐三项）。"""
    power_command = command.service in {'turn_on', 'turn_off'}
    matches = [
        binding
        for binding in bindings
        if (
            (binding.get('powerEntityId') or binding.get('entityId'))
            if power_command
            else binding.get('entityId')
        )
        == command.entity_id
    ]
    requested_binding_id = _bare_binding_id(command.binding_id, command.device_kind)
    return [
        binding
        for binding in matches
        if (not requested_binding_id or binding.get('id') == requested_binding_id)
        and (not command.binding_floor_id or binding.get('floorId') == command.binding_floor_id)
        and (not command.binding_model_id or binding.get('modelId') == command.binding_model_id)
    ]

def _generic_device_bindings(properties: dict, flags) -> tuple[list[dict], list[tuple[dict, dict]]]:
    """通用设备分支：摊平 ``devices`` 下各 collection，同时保留 ``(profile, binding)``。"""
    if not flags.generic_device:
        return [], []
    from .device import DEVICE_PROFILES

    pairs = [
        (profile, binding)
        for profile in DEVICE_PROFILES.values()
        for binding in properties.get('devices', {}).get(profile['collection'], [])
    ]
    return [binding for _, binding in pairs], pairs

def _valid_environment_owners(
    command: Any,
    scene: dict,
    scope: _EnvironmentBindingScope,
    owners: list[dict],
) -> list[dict]:
    """附加实体逐个校验模型；一个都不合法时抛第一个错误（保留最具体的文案）。"""
    failures: list[HTTPException] = []
    valid: list[dict] = []
    for owner in owners:
        try:
            _require_environment_binding_model(command, scene, scope, owner)
        except HTTPException as error:
            failures.append(error)
        else:
            valid.append(owner)
    if not valid:
        raise failures[0]
    return valid

def _primary_entity_mismatch(primary: dict | None, flags, entity) -> bool:
    """主实体是否已不属于绑定设备（只对带 deviceId 的净化器/热水器/浴霸强制）。"""
    if primary is None or not primary.get('deviceId'):
        return False
    if not (
        flags.is_purifier
        or flags.is_water_heater
        or flags.is_heating_boiler
        or primary.get('climateType') == 'bath-heater'
    ):
        return False
    return entity.device_id != primary['deviceId']

_COVER_TARGET_SERVICES = {
    'open_cover': 100.0,
    'close_cover': 0.0,
}

def _cover_target(command: Any) -> float | None:
    """从命令里取本次下发的目标行程（0–100），取不到就返回 ``None``。"""
    if command.service in _COVER_TARGET_SERVICES:
        return _COVER_TARGET_SERVICES[command.service]
    if command.service == 'set_cover_position':
        raw = (command.data or {}).get('position')
        # 先挡掉 ``None``：``float(None)`` 会抛 TypeError，虽被下面的 except 接住，但那是"用异常兜底"，不是"这里本来就没有值"。分开写两者语义也更清楚。
        if raw is None:
            return None
        try:
            value = float(raw)
        except (TypeError, ValueError):
            return None
        return max(0.0, min(100.0, value))
    return None

def validate_environment_command(
    command: Any,
    name: str,
    flags: _EnvironmentDeviceFlags,
    bindings: list[dict],
    states: list[dict],
    *,
    properties: dict | None = None,
    cover_document: dict | None = None,
) -> None:
    """按设备类型分发到空调 / 窗帘 / 热水器 / 净化器的命令参数校验。"""
    state_row = states[0] if states else None
    if flags.is_water_heater:
        from .water_heater import validate_water_heater_command

        validate_water_heater_command(command.service, command.data, state_row)
    elif flags.is_cover:
        from .cover import resolve_cover_context

        dream = (
            any(
                binding.get('entityId') == command.entity_id and binding.get('coverKind') == 'dream'
                for binding in bindings
            )
            or (properties or {}).get('coverKind') == 'dream'
        )
        directions, standard_rail = resolve_cover_context(
            cover_document,
            properties,
            command.entity_id,
            command.service,
            dream_blades=dream,
        )
        motor_reversed = None if len(directions) > 1 else (True in directions)
        validate_cover_command(
            command.service,
            command.data,
            state_row,
            dream=dream,
            motor_reversed=motor_reversed,
            standard_rail=standard_rail,
            airer=flags.is_airer,
            window=flags.is_window_opener,
            door=bool(getattr(flags, 'is_door_opener', False)),
        )
    elif flags.is_exhaust:
        # 排气扇主实体：switch 只允许开关，fan 额外允许 set_percentage；其余 422。
        if command.domain == 'switch':
            allowed_services = {'turn_on', 'turn_off'}
        elif command.domain == 'fan':
            allowed_services = {'turn_on', 'turn_off', 'set_percentage'}
        else:
            raise HTTPException(422, detail=f'{name}主实体只支持 switch 或 fan。')
        if command.service not in allowed_services:
            raise HTTPException(422, detail=f'{name}只支持开关' + ('控制。' if command.domain == 'switch' else '与风速控制。'))
    elif flags.is_fan_speed_select:
        from .purifier import validate_fan_speed_select_command

        validate_fan_speed_select_command(command.service, command.data, state_row, name=name)
    elif command.domain == 'fan':
        from .purifier import validate_purifier_command

        validate_purifier_command(command.service, command.data, state_row, name=name)
    else:
        validate_climate_command(command.service, command.data, state_row)
