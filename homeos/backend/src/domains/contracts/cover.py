"""已保存的窗帘模型绑定与权威的 HA 能力校验。

与空调模块同一套思路：配置侧确认「普通窗帘模型」仍在场景中，运行侧用 HA 上报的
``supported_features`` 位掩码核对这次服务调用是否被支持。梦幻帘（``coverKind=dream``）额外
一条：轨道停稳在「全开」或「全关」两端时才允许调整叶片。
"""
from __future__ import annotations

from .capabilities import attribute_number, attributes_of, feature_flags
from ...platform.core.ha.service_payload_rules import ServicePayloadRejected
from ...platform.core.runtime.cover_refs import dream_cover_directions

COVER_SERVICES = {
    'open_cover': 1,
    'close_cover': 2,
    'set_cover_position': 4,
    'stop_cover': 8,
    # 叶片（倾斜）控制。
    'open_cover_tilt': 16,
    'close_cover_tilt': 32,
    'stop_cover_tilt': 64,
    'set_cover_tilt_position': 128 }


#: 梦幻帘（带叶片）额外允许/需要校验的 cover 服务集合（与上游 0.9.6 对齐）。
DREAM_BLADE_SERVICES = frozenset({
    'open_cover_tilt',
    'close_cover_tilt',
    'set_cover_position',
    'set_cover_tilt_position',
})


def resolve_cover_context(
    document: dict | None,
    properties: dict | None,
    entity_id: str,
    service: str,
    *,
    dream_blades: bool = False,
) -> tuple[set[bool], bool]:
    """从已保存面板 / 3D 文档推导梦幻帘方向集合与普通轨道标记（0.9.6 `_cover_context`）。"""
    if properties and properties.get('coverKind') == 'dream':
        return ({properties.get('coverMotorDirection') == 'reversed'}, False)
    directions: set[bool] = set()
    if document:
        directions |= dream_cover_directions(document, entity_id)
    if dream_blades and properties is not None and not directions:
        directions.add(properties.get('coverMotorDirection') == 'reversed')
    standard_rail = (
        not dream_blades
        and service == 'set_cover_position'
        and properties is not None
        and properties.get('coverKind') == 'standard'
    )
    return directions, standard_rail


def validate_cover_command(
    service: str,
    data: dict,
    state: dict | None,
    *,
    dream: bool = False,
    motor_reversed: bool | None = None,
    standard_rail: bool = False,
    airer: bool = False,
    window: bool = False,
    door: bool = False,
) -> None:
    """校验一次窗帘服务调用是否被当前设备能力支持（0.9.6 对齐）。

    ``data`` 按服务类型要求恰好带 ``position`` 或 ``tilt_position``，其余服务必须为空。
    晾衣架（``airer``）与开门器 / 开窗器在状态 unknown 时允许部分服务；
    梦幻帘额外校验叶片通道、轨道方向与「整体完全关闭」前置条件。
    """
    opener = window or door
    name = '开门器' if door else '开窗器' if window else '窗帘'
    required_feature = COVER_SERVICES.get(service)
    if service == 'set_cover_position':
        fields = {'position'}
    elif service == 'set_cover_tilt_position':
        fields = {'tilt_position'}
    else:
        fields = set()
    if required_feature is None or not isinstance(data, dict) or set(data) != fields:
        raise ServicePayloadRejected(422, f'3D {name}控制不支持此服务或参数。')
    if service in ('set_cover_position', 'set_cover_tilt_position'):
        position = data['position'] if service == 'set_cover_position' else data['tilt_position']
        if not isinstance(position, int) or isinstance(position, bool) or not 0 <= position <= 100:
            raise ServicePayloadRejected(422, f'{name}位置必须是 0 到 100 的整数。')
    unknown_control = (
        airer
        or opener
    ) and (
        isinstance(state, dict)
        and state.get('state') == 'unknown'
        and state.get('available') is not False
        and state.get('availabilityReason') == 'unknown'
    )
    if not (
        isinstance(state, dict)
        and (
            unknown_control
            or (
                state.get('available') is not False
                and state.get('state') not in (None, '', 'unknown', 'unavailable')
            )
        )
    ):
        raise ServicePayloadRejected(409, f'{name}状态暂不可用，请等待设备重新连接。')
    attributes = attributes_of(state)
    features = feature_flags(attributes)
    raw_features = attribute_number(attributes.get('supported_features'))
    if raw_features is None or not raw_features.is_integer() or not 0 <= raw_features <= 2147483647:
        raise ServicePayloadRejected(409, f'{name}能力尚未载入，请稍后重试。')
    if not features & required_feature:
        raise ServicePayloadRejected(422, f'{name}当前不支持此操作。')
    if opener and service not in ('open_cover', 'close_cover', 'stop_cover', 'set_cover_position'):
        raise ServicePayloadRejected(422, f'{name}不支持此操作。')
    if unknown_control and not opener and service not in ('open_cover', 'close_cover', 'stop_cover'):
        raise ServicePayloadRejected(409, '晾衣架升降状态未知，暂时只能上升、下降或暂停。')
    if dream and service in DREAM_BLADE_SERVICES:
        if standard_rail and service == 'set_cover_position' and features & 240:
            return
        if state.get('state') not in ('open', 'closed') or attributes.get('assumed_state') is True:
            raise ServicePayloadRejected(409, '请等待窗帘停止并确认状态后再调整叶片。')
        number = attribute_number
        has_tilt = number(attributes.get('current_tilt_position')) is not None or bool(features & 240)
        if not has_tilt:
            if attributes.get('current_tilt_position') is not None:
                raise ServicePayloadRejected(409, '无法确认叶片通道。')
            return
        rail = attributes.get('current_position')
        if motor_reversed is None:
            raise ServicePayloadRejected(409, '梦幻帘轨道方向配置不一致。')
        if motor_reversed:
            closed = state['state'] == 'open' and number(rail) == 100
        else:
            closed = state['state'] == 'closed' and (rail is None or number(rail) == 0)
        if service == 'set_cover_position' or closed:
            return
        raise ServicePayloadRejected(409, '只有确认整体完全关闭且停止后，才能调整叶片。')
    return
