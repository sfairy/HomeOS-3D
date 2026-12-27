"""3D 交互控制处理器：设备分支校验与下发编排（从 interaction3d_control.py 拆出）。"""

from __future__ import annotations

from dataclasses import dataclass

from .interaction3d_common import (
    LOGGER,
    MEDIA_DEVICE_PROFILES,
    PANEL_EXTRAS,
    CoverMemory,
    DatabaseSession,
    HAEntity,
    HTTPException,
    LicensedViewer,
    MomentarySwitchBlocked,
    ProjectDraft,
    Request,
    _binding_not_found,
    decode_draft_document,
    memory_axis,
    require_viewer_project,
    run_in_threadpool,
    uuid4,
)
from .interaction3d_resources import (
    Interaction3dControlRequest,
    _EnvironmentDeviceFlags,
    active_connection_and_entity_async,
    call_service,
    component_properties_async,
    scene_snapshot_async,
)
from ..interaction3d.environment_command import (
    _bare_binding_id,  # noqa: F401
    _cover_target,
    _environment_declared_bindings,
    _environment_device_flags,
    _environment_device_name,
    _EnvironmentBindingScope,
    _extra_environment_owners,
    _fan_speed_select_owner_binding,
    _filter_environment_bindings,
    _generic_device_bindings,
    _match_media_bindings,
    _primary_entity_mismatch,
    _primary_environment_binding,
    _require_environment_binding_model,
    _require_media_binding_identity,
    _scene_has_model,
    _valid_environment_owners,
    validate_environment_command,
)


@dataclass
class _EnvironmentControlContext:
    """环境类设备控制上下文：绑定、实体状态与模型校验所需数据。"""

    name: str
    flags: _EnvironmentDeviceFlags
    bindings: list[dict]
    generic_bindings: list[tuple[dict, dict]]
    primary: dict | None
    valid_owners: list[dict]
    entity: HAEntity
    states: list[dict]

def _read_project_document(request: Request, project_id: str) -> dict | None:
    with request.app.state.database.session_factory() as database:
        draft = database.get(ProjectDraft, project_id)
        return decode_draft_document(draft)


async def _control_computer_power(
    command: Interaction3dControlRequest,
    request: Request,
    database: DatabaseSession,
    viewer: LicensedViewer,
) -> dict:
    """电脑电源实体分支（`api.py`）。

    前端电源键下发 ``deviceKind='computer'``；``powerEntityId`` 是电脑的顶层
    字段、不进 ``extraControls``，因此必须单独校验“当前电脑的电源实体 + 只允许
    开关服务 + 实体仍在线”，四条错误文案与一致。
    """
    if not command.project_id or not command.component_id:
        raise HTTPException(422, detail='电脑控制缺少仪表盘或控件信息。')
    require_viewer_project(viewer, command.project_id)
    if command.domain not in {'switch', 'input_boolean'} or command.service not in {
        'turn_on',
        'turn_off',
    }:
        raise HTTPException(422, detail='电脑只支持开关电源控制。')
    properties = await component_properties_async(request, command.project_id, command.component_id)
    bindings = [
        binding
        for binding in properties.get('devices', {}).get('computers', [])
        if binding.get('powerEntityId') == command.entity_id
    ]
    # 绑定范围收窄到“当前仪表盘 + 当前控件”（等价 `scoped_control_bindings`）。
    bindings = _filter_environment_bindings(bindings, command)
    if not bindings:
        raise _binding_not_found('电脑')
    binding = bindings[0]
    scene_id = properties.get('sceneId', '')
    try:
        scene = await scene_snapshot_async(request, scene_id)
        from ..interaction3d.device import require_device_model

        require_device_model(binding, scene, 'computer')
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        raise HTTPException(409, detail='户型暂时无法读取，请稍后重试。') from error
    connection, entity = await active_connection_and_entity_async(
        request, command.entity_id, command.domain
    )
    if connection is None:
        raise HTTPException(409, detail='请先配置 Home Assistant 连接。')
    if entity is None:
        raise HTTPException(404, detail='电脑电源实体不存在、已禁用或已失联。')
    states = await request.app.state.studio_ha.state_hub.snapshot({command.entity_id})
    state_row = states[0] if states else None
    if (
        not state_row
        or state_row.get('available') is False
        or state_row.get('state') in (None, '', 'unknown', 'unavailable')
    ):
        raise HTTPException(409, detail='电脑电源状态不可用，请稍后重试。')
    return await call_service(command, request, database, viewer)

async def _control_extra_environment_entity(
    command: Interaction3dControlRequest,
    request: Request,
    database: DatabaseSession,
    viewer: LicensedViewer,
    context: _EnvironmentControlContext,
    connection,
) -> dict:
    """附加实体分支：逐个校验归属与命令参数，首个通过的下发。"""
    from ..interaction3d.purifier import validate_extra_command

    flags = context.flags
    entity = context.entity
    states = context.states
    failures: list[HTTPException] = []
    panel_owner = PANEL_EXTRAS.get(command.device_kind)
    for owner in context.valid_owners:
        try:
            extra = next(
                (
                    item
                    for item in owner.get('extraControls', [])
                    if item.get('entityId') == command.entity_id
                ),
                None,
            )
            is_main_entity = extra is None
            if (
                is_main_entity
                and flags.generic_device
                and command.entity_id in {owner.get('entityId'), owner.get('mainEntityId')}
            ):
                extra = {'entityId': command.entity_id}
            if extra is not None:
                if is_main_entity:
                    pass
                elif extra.get('independent') is True:
                    if 'sourceDeviceId' in extra or not (
                        command.binding_id and command.binding_floor_id and command.binding_model_id
                    ):
                        raise HTTPException(
                            403, detail='独立实体需要明确的弹窗绑定，请刷新后重试。'
                        )
                elif extra.get('sourceDeviceId'):
                    source_id = extra['sourceDeviceId']
                    if source_id not in {
                        device.get('deviceId') for device in owner.get('extraDevices', [])
                    } or entity.device_id != source_id:
                        raise HTTPException(
                            403, detail='附加实体已不属于所选来源设备，请重新绑定。'
                        )
                elif (
                    flags.generic_device
                    or flags.is_exhaust
                    or flags.is_fan
                    or flags.is_purifier
                    or flags.is_water_heater
                    or (flags.is_climate_extra and owner.get('climateType') == 'bath-heater')
                ) and owner.get('deviceId'):
                    if not owner.get('deviceId') or entity.device_id != owner['deviceId']:
                        raise HTTPException(403, detail='此实体不属于当前绑定设备，请重新选择。')
                else:
                    primary_id = owner.get('entityId', '')
                    if panel_owner and owner.get('cameraSource') == 'go2rtc':
                        raise HTTPException(403, detail='视频地址没有主设备，请添加关联设备。')
                    primary_entity = None
                    if primary_id:
                        primary_domain = (
                            primary_id.split('.')[0]
                            if panel_owner
                            or (flags.is_climate_extra and owner.get('climateType') == 'bath-heater')
                            else 'climate'
                            if flags.is_climate_extra or flags.is_heating_boiler
                            else 'cover'
                            if flags.is_airer
                            else 'water_heater'
                            if flags.is_water_heater
                            else 'fan'
                        )
                        _primary_connection, primary_entity = await active_connection_and_entity_async(
                            request, primary_id, primary_domain
                        )
                    if (
                        primary_entity is None
                        or not primary_entity.device_id
                        or entity.device_id != primary_entity.device_id
                    ):
                        raise HTTPException(
                            403, detail=f'附加实体已不属于当前{context.name}，请重新绑定。'
                        )
            validate_extra_command(extra, command.domain, command.service, command.data, states[0] if states else None)
        except HTTPException as error:
            failures.append(error)
        else:
            return await call_service(command, request, database, viewer)
    raise failures[0]

async def _control_speaker(
    command: Interaction3dControlRequest,
    request: Request,
    database: DatabaseSession,
    viewer: LicensedViewer,
) -> dict:
    """智能音响分支：校验绑定、模型与命令参数后下发。"""
    from ..interaction3d.speaker import SPEAKER_MODEL_TYPES, validate_speaker_command

    if command.domain != 'media_player' or not command.project_id or not command.component_id:
        raise HTTPException(422, detail='智能音响控制缺少仪表盘、控件或媒体实体信息。')
    require_viewer_project(viewer, command.project_id)
    properties = await component_properties_async(request, command.project_id, command.component_id)
    matches = [
        binding
        for binding in properties.get('devices', {}).get('speakers', [])
        if binding.get('entityId') == command.entity_id
    ]
    if not matches:
        raise _binding_not_found('智能音响')
    scene_id = properties.get('sceneId', '')
    try:
        scene = await scene_snapshot_async(request, scene_id)
        valid = _scene_has_model(scene, matches, SPEAKER_MODEL_TYPES)
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        raise HTTPException(409, detail='户型暂时无法读取，请稍后重试。') from error
    if not valid:
        raise HTTPException(409, detail='智能音响模型已失联，请重新配置。')
    states = await request.app.state.studio_ha.state_hub.snapshot({command.entity_id})
    validate_speaker_command(command.service, command.data, states[0] if states else None)
    return await call_service(command, request, database, viewer)

async def _control_television(
    command: Interaction3dControlRequest,
    request: Request,
    database: DatabaseSession,
    viewer: LicensedViewer,
) -> dict:
    """媒体设备分支：电视与投影仪共用绑定、模型与 supported_features 校验。"""
    profile = MEDIA_DEVICE_PROFILES.get(command.device_kind) or MEDIA_DEVICE_PROFILES['television']
    label = profile['label']
    _require_media_binding_identity(command)
    if not command.project_id or not command.component_id:
        raise HTTPException(422, detail=f'{label}控制缺少仪表盘或控件信息。')
    require_viewer_project(viewer, command.project_id)
    properties = await component_properties_async(request, command.project_id, command.component_id)
    bindings = properties.get('devices', {}).get(profile['collection'], [])
    power_command = command.service in {'turn_on', 'turn_off'}
    matches = _match_media_bindings(bindings, command)
    if not matches:
        raise _binding_not_found(label)
    scene_id = properties.get('sceneId', '')
    try:
        scene = await scene_snapshot_async(request, scene_id)
        valid = _scene_has_model(scene, matches, profile['model_type'])
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        raise HTTPException(409, detail='户型暂时无法读取，请稍后重试。') from error
    if not valid:
        raise HTTPException(409, detail=f'{label}模型已失联，请重新配置。')
    media_features = {
        'turn_on': 128,
        'turn_off': 256,
        'media_previous_track': 16,
        'media_next_track': 32,
        'media_play': 16384,
        'media_pause': 1,
    }
    if (
        command.domain not in {'switch', 'media_player'}
        or command.service not in media_features
        or command.data
        or (command.domain == 'switch' and not power_command)
    ):
        raise HTTPException(422, detail=f'{label}不支持此控制操作或参数。')
    states = await request.app.state.studio_ha.state_hub.snapshot({command.entity_id})
    state = states[0] if states else {}
    if state.get('available') is False or state.get('state') in {None, '', 'unknown', 'unavailable'}:
        raise HTTPException(409, detail=f'{label}电源状态不可用，请稍后重试。')
    if command.domain == 'media_player':
        features = state.get('attributes', {}).get('supported_features', 0)
        if not isinstance(features, int) or isinstance(features, bool) or not features & media_features[command.service]:
            raise HTTPException(422, detail='此媒体实体不支持该操作。')
        if not power_command and state.get('state') in {'off', 'standby'}:
            raise HTTPException(409, detail=f'请先开启{label}。')
    return await call_service(command, request, database, viewer)

async def _control_lock(
    command: Interaction3dControlRequest,
    request: Request,
    database: DatabaseSession,
    viewer: LicensedViewer,
) -> dict:
    """门锁分支：校验绑定模型、实体归属与命令参数。"""
    from ..interaction3d.lock import require_lock_model, validate_lock_command

    if command.domain != 'lock' or not command.project_id or not command.component_id:
        raise HTTPException(422, detail='门锁控制缺少仪表盘或控件信息。')
    require_viewer_project(viewer, command.project_id)
    properties = await component_properties_async(request, command.project_id, command.component_id)
    binding = next(
        (
            entry
            for entry in properties.get('security', {}).get('locks', [])
            if entry.get('entityId') == command.entity_id
        ),
        None,
    )
    if not binding:
        raise _binding_not_found('门锁')
    scene_id = properties.get('sceneId', '')
    try:
        require_lock_model(binding, await scene_snapshot_async(request, scene_id))
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        raise HTTPException(409, detail='户型暂时无法读取。') from error
    _connection, entity = await active_connection_and_entity_async(request, command.entity_id, 'lock')
    if not entity:
        raise HTTPException(404, detail='门锁实体不存在、已禁用或已失联。')
    if binding.get('deviceId') and entity.device_id != binding['deviceId']:
        raise HTTPException(403, detail='门锁实体已不属于所选设备，请重新绑定。')
    states = await request.app.state.studio_ha.state_hub.snapshot({command.entity_id})
    validate_lock_command(command.service, command.data, states[0] if states else None)
    return await call_service(command, request, database, viewer)

async def _dispatch_environment_command(
    command: Interaction3dControlRequest,
    request: Request,
    database: DatabaseSession,
    viewer: LicensedViewer,
    primary: dict | None,
    flags,
) -> dict:
    """下发命令并维护窗帘行程记忆：失败不记目标位置（否则动画会朝没发生的位移跑）。"""
    # 点动开关：下发前先过防重发闸门。放在这里而不是各分支里，是因为「门机 / 点动窗帘」都走这条统一下发路径。
    momentary_press = _begin_momentary_press(request, primary, command.entity_id)
    memory, ticket = _begin_cover_memory(request, command, primary, flags)
    try:
        result = await call_service(command, request, database, viewer)
    except BaseException:
        if momentary_press is not None:
            _finish_momentary_press(request, command.entity_id)
        if memory is not None:
            memory.complete(ticket, ok=False)
        raise
    if momentary_press is not None:
        _finish_momentary_press(request, command.entity_id)
    if memory is not None:
        memory.complete(ticket, ok=True)
        await _publish_cover_memory_changed(request, command.entity_id)
    return result

def _momentary_guard(request: Request):
    """取点动开关闸门；没有状态中枢时返回 ``None``（单测 / 早期启动）。"""
    hub = getattr(request.app.state, 'studio_ha', None)
    return getattr(getattr(hub, 'state_hub', None), 'momentary_switches', None)

def _begin_momentary_press(request: Request, primary: dict | None, entity_id: str):
    """点动型绑定的下发前登记。非点动型 / 没闸门时返回 ``None``。

    拒绝时给 409 + 一句能指导用户的话：只说「操作失败」会让用户以为按钮坏了而连点，
    那正好会把门机打到反向。
    """
    if not isinstance(primary, dict) or primary.get('switchMode') != 'momentary':
        return None
    guard = _momentary_guard(request)
    if guard is None:
        return None
    try:
        guard.press(entity_id)
    except MomentarySwitchBlocked as error:
        raise HTTPException(
            409,
            detail='点动型开关尚未复位，请等待设备回报后再试。',
        ) from error
    return guard

def _finish_momentary_press(request: Request, entity_id: str) -> None:
    """下发完成（无论成败）：关闭发送窗口，等待状态回报。"""
    guard = _momentary_guard(request)
    if guard is not None:
        guard.dispatched(entity_id)

async def _control_environment_device(
    command: Interaction3dControlRequest,
    request: Request,
    database: DatabaseSession,
    viewer: LicensedViewer,
) -> dict:
    """风扇 / 窗帘 / 空调 / 热水器 / 净化器 / 通用设备分支的校验与下发编排。"""
    flags = _environment_device_flags(command)
    panel_owner = PANEL_EXTRAS.get(command.device_kind)
    name = panel_owner[3] if panel_owner else _environment_device_name(command, flags)
    if not command.project_id or not command.component_id:
        raise HTTPException(422, detail=f'{name}控制缺少仪表盘或控件信息。')
    require_viewer_project(viewer, command.project_id)
    properties = await component_properties_async(request, command.project_id, command.component_id)
    bindings, generic_bindings = _generic_device_bindings(properties, flags)
    if flags.is_heating_boiler:
        if command.device_kind == 'heating-boiler' and command.domain != 'climate':
            raise HTTPException(422, detail='取暖壁挂炉必须使用 climate 主实体。')
        if not (command.binding_id and command.binding_floor_id and command.binding_model_id):
            raise HTTPException(422, detail='取暖壁挂炉控制缺少模型绑定，请重新打开 3D 交互。')
    if panel_owner:
        if not (command.binding_id and command.binding_floor_id and command.binding_model_id):
            raise HTTPException(422, detail=f'{name}附加控制缺少绑定身份。')
        group, collection = panel_owner[0], panel_owner[1]
        bindings = properties.get(group, {}).get(collection, [])
    elif not flags.generic_device:
        bindings = _environment_declared_bindings(properties, command, flags)
    bindings = _filter_environment_bindings(bindings, command)
    # 风速档位选择实体的 entityId 不是主风机绑定：提前取实体，用同设备 deviceId / object_id 前缀反查归属。
    early_connection = early_entity = None
    if flags.is_fan_speed_select:
        early_connection, early_entity = await active_connection_and_entity_async(
            request, command.entity_id, command.domain
        )
        if early_connection is None:
            raise HTTPException(409, detail='请先配置 Home Assistant 连接。')
        if early_entity is None:
            raise HTTPException(404, detail=f'{name}实体不存在、已禁用或已失联。')
    primary = _primary_environment_binding(bindings, command, flags)
    if primary is None and flags.is_fan_speed_select:
        primary = _fan_speed_select_owner_binding(
            bindings, command, str(getattr(early_entity, 'device_id', '') or '')
        )
    owners = _extra_environment_owners(bindings, command, flags)
    if not primary and not owners:
        raise _binding_not_found('浴霸' if flags.is_bath_heater else name)
    scene_id = properties.get('sceneId', '')
    try:
        scene = await scene_snapshot_async(request, scene_id)
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        raise HTTPException(409, detail='户型暂时无法读取，请稍后重试。') from error

    scope = _EnvironmentBindingScope(
        flags=flags, bindings=bindings, generic_bindings=generic_bindings, primary=primary
    )
    valid_owners: list[dict] = []
    if flags.extra_domain:
        valid_owners = _valid_environment_owners(command, scene, scope, owners)
    else:
        # 风速档位 select 不是主绑定实体：模型校验要指向它归属的风机主绑定，
        # 否则 require_air_conditioner_model 按 select.entity_id 找不到任何绑定会误报模型失联。
        _require_environment_binding_model(
            command, scene, scope, primary if flags.is_fan_speed_select else None
        )
    if flags.is_fan_speed_select:
        connection, entity = early_connection, early_entity
    else:
        connection, entity = await active_connection_and_entity_async(
            request, command.entity_id, command.domain
        )
        if connection is None:
            raise HTTPException(409, detail='请先配置 Home Assistant 连接。')
        if entity is None:
            raise HTTPException(404, detail=f'{name}实体不存在、已禁用或已失联。')
    states = await request.app.state.studio_ha.state_hub.snapshot({command.entity_id})

    if flags.extra_domain:
        return await _control_extra_environment_entity(
            command,
            request,
            database,
            viewer,
            _EnvironmentControlContext(
                name=name,
                flags=flags,
                bindings=bindings,
                generic_bindings=generic_bindings,
                primary=primary,
                valid_owners=valid_owners,
                entity=entity,
                states=states,
            ),
            connection,
        )
    if _primary_entity_mismatch(primary, flags, entity):
        raise HTTPException(403, detail='主实体已不属于当前绑定设备，请重新绑定。')
    cover_document = None
    if flags.is_cover and command.project_id:
        try:
            cover_document = await run_in_threadpool(_read_project_document, request, command.project_id)
        except Exception:
            cover_document = None
    validate_environment_command(
        command,
        name,
        flags,
        bindings,
        states,
        properties=properties,
        cover_document=cover_document,
    )
    return await _dispatch_environment_command(command, request, database, viewer, primary, flags)

def _begin_cover_memory(request: Request, command: Interaction3dControlRequest, primary: dict | None, flags) -> tuple[CoverMemory | None, str]:
    """在下发**之前**登记这次行程（供 ``complete`` 回滚顺序）。

    只用连接器持有的那一份历史：它同时被状态流（``StateHub.observe``）写入，
    接口侧自建第二份会互相覆盖。没有连接器（单测 / 早期启动）时直接跳过。
    """
    if command.domain != 'cover' or primary is None:
        return None, ''
    memory = getattr(getattr(request.app.state, 'ha_connector', None), 'cover_memory', None)
    if memory is None:
        return None, ''
    target = _cover_target(command)
    if target is None:
        return None, ''
    token = uuid4().hex
    axis = memory_axis(primary, airer=bool(getattr(flags, 'is_airer', False)))
    memory.begin(token, command.entity_id, target=target, axis=axis)
    return memory, token

async def _publish_cover_memory_changed(request: Request, entity_id: str) -> None:
    """广播「姿态历史变了」，让墙屏不必各自轮询这份快照。"""
    hub = getattr(request.app.state, 'studio_ha', None)
    if hub is None:
        return
    try:
        await hub.state_hub.publish({'type': 'cover_memory_changed', 'entityId': entity_id})
    except Exception:
        LOGGER.warning('姿态历史变更广播失败：%s', entity_id, exc_info=True)

async def _control_game_console(
    command: Interaction3dControlRequest,
    request: Request,
    database: DatabaseSession,
    viewer: LicensedViewer,
) -> dict:
    """游戏机分支：主实体 + 模型 + 能力位三重校验。

    游戏机在设备档案里是"一个模型 + 一个显式主实体"，主实体域随机型不同
    （Switch 走 nxapi 的 ``sensor.*`` presence，PlayStation 走 ``media_player.*``）。
    因此这里不按域猜，而是**按主实体反查绑定**，再用档案里的 ``model_type``
    校验模型是否仍在户型里。
    """
    if not command.project_id or not command.component_id:
        raise HTTPException(422, detail='游戏机控制缺少主实体或模型绑定信息。')
    if command.domain not in {'media_player', 'sensor', 'switch'}:
        raise HTTPException(422, detail='游戏机控制缺少主实体或模型绑定信息。')
    require_viewer_project(viewer, command.project_id)
    properties = await component_properties_async(request, command.project_id, command.component_id)
    devices = properties.get('devices', {}) if isinstance(properties.get('devices'), dict) else {}
    collections = (
        ('switchConsoles', 'switch-console'),
        ('playstations', 'playstation'),
    )
    binding = None
    model_type = ''
    for key, candidate_type in collections:
        for item in devices.get(key, []) or []:
            if isinstance(item, dict) and item.get('mainEntityId') == command.entity_id:
                binding, model_type = item, candidate_type
                break
        if binding is not None:
            break
    if binding is None:
        raise _binding_not_found('PlayStation' if command.device_kind == 'playstation' else 'Switch 游戏机')
    scene_id = properties.get('sceneId', '')
    try:
        from ..interaction3d.device import require_device_model

        scene = await scene_snapshot_async(request, scene_id)
        require_device_model(binding, scene, model_type)
    except HTTPException:
        raise
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as error:
        raise HTTPException(409, detail='户型暂时无法读取，请稍后重试。') from error
    states = await request.app.state.studio_ha.state_hub.snapshot({command.entity_id})
    from ..interaction3d.game_console import validate_game_console_command

    validate_game_console_command(command.service, command.data, states[0] if states else None)
    return await call_service(command, request, database, viewer)
