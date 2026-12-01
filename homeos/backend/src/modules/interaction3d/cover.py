"""已保存的窗帘模型绑定与权威的 HA 能力校验。

与空调模块同一套思路：配置侧确认「普通窗帘模型」仍在场景中，运行侧用 HA 上报的
``supported_features`` 位掩码核对这次服务调用是否被支持。梦幻帘（``coverKind=dream``）额外
一条：轨道停稳在「全开」或「全关」两端时才允许调整叶片。
"""
from __future__ import annotations

from fastapi import HTTPException

from .capabilities import attribute_number, attributes_of, feature_flags
from ...platform.core.ha import errors as ha_errors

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


def require_curtain_model(
    bindings: list, entity_id: str, scene: dict, *, model_type: str = 'curtain'
) -> None:
    """只有唯一的普通窗帘模型才能为其绑定的窗帘授权。

    只认 ``type == model_type``：梦幻帘等其它外观即使 ID 相同也不在这里放行，因为两类帘
    可下发的指令集不同（见 ``validate_cover_command`` 的 dream 分支）。
    """
    for binding in bindings:
        # 绑定三要素缺一就跳过：没有楼层或模型 ID 时无法在场景里定位到具体模型。
        if binding.get('entityId') != entity_id or not binding.get('floorId') or not binding.get('modelId'):
            continue
        floors = [floor for floor in scene.get('floors', []) if floor.get('id') == binding['floorId']]
        # 楼层必须唯一命中，避免同名楼层下选错模型。
        if len(floors) != 1:
            continue
        models = [item for item in floors[0].get('scene', {}).get('items', []) if item.get('id') == binding['modelId']]
        # 模型同样必须唯一，且类型是普通窗帘。
        if len(models) == 1 and models[0].get('type') == model_type:
            return
    if model_type == 'airer':
        raise HTTPException(409, detail='晾衣架模型已移除，请重新选择模型。')
    raise HTTPException(409, detail='窗帘模型已失联，请在环境配置中重新选择普通窗帘模型。')


def validate_cover_command(
    service: str,
    data: dict,
    state: dict | None,
    *,
    dream: bool = False,
    airer: bool = False,
    window: bool = False,
) -> None:
    """校验一次窗帘服务调用是否被当前设备能力支持。

    ``data`` 按服务类型要求恰好带 ``position`` 或 ``tilt_position``，其余服务必须为空。
    晾衣架在状态 unknown 时仍允许 open/close/stop（``airer=True``）。

    ``window=True`` 表示这次是**开窗器**（绑定到窗扇的 cover 实体）：能力位判定与窗帘
    完全一致（HA 里就是 ``cover`` 域），只有文案要换成「开窗器」——否则用户在窗户面板上
    看到「窗帘当前不支持此操作」会以为是配置错了。
    """
    name = '开窗器' if window else '窗帘'
    required_feature = COVER_SERVICES.get(service)
    # 每类服务允许出现的参数集合是固定的：位置类带一个位置值，其余服务必须不带参数。
    if service == 'set_cover_position':
        fields = {'position'}
    elif service == 'set_cover_tilt_position':
        fields = {'tilt_position'}
    else:
        fields = set()
    if required_feature is None or not isinstance(data, dict) or set(data) != fields:
        raise HTTPException(422, detail=f'3D {name}控制不支持此服务或参数。')
    if service in ('set_cover_position', 'set_cover_tilt_position'):
        # 位置只接受 0~100 的整数：bool 是 int 子类须单独排除，浮点与字符串也一律拒绝，
        # 否则 HA 侧按各自规则截断，行程会与用户预期不一致。
        position = data['position'] if service == 'set_cover_position' else data['tilt_position']
        if not isinstance(position, int) or isinstance(position, bool) or not 0 <= position <= 100:
            raise HTTPException(422, detail=f'{name}位置必须是 0 到 100 的整数。')
    unknown_airer = (
        airer
        and isinstance(state, dict)
        and state.get('available') is not False
        and state.get('state') == 'unknown'
        and service in {'open_cover', 'close_cover', 'stop_cover', 'set_cover_position'}
    )
    # 状态缺失 / unknown / unavailable 一律按不可用处理，不做乐观转发。
    # 晾衣架 unknown 例外：仅允许上升、下降或暂停。
    if not isinstance(state, dict) or state.get('available') is False or state.get('state') in (
        None,
        '',
        'unavailable',
    ):
        raise HTTPException(409, detail=ha_errors.screen_state_unavailable(name))
    if state.get('state') == 'unknown' and not unknown_airer:
        if airer:
            raise HTTPException(
                409, detail='晾衣架升降状态未知，暂时只能上升、下降或暂停。'
            )
        raise HTTPException(409, detail=ha_errors.screen_state_unavailable(name))
    attributes = attributes_of(state)
    features = feature_flags(attributes)
    # 原始能力位：用于区分「真的还没载入」与「属性结构本身不对」（负数 / 非整数）。
    raw_features = attribute_number(attributes.get('supported_features'))
    if raw_features is None or not raw_features.is_integer() or not 0 <= raw_features <= 2147483647:
        if unknown_airer:
            return
        raise HTTPException(409, detail=f'{name}能力尚未载入，请稍后重试。')
    # 位掩码比对：请求的服务必须出现在设备声明支持的能力位里。
    if not features & required_feature:
        if unknown_airer and required_feature in (1, 2, 4, 8):
            return
        raise HTTPException(422, detail=f'{name}当前不支持此操作。')
    if dream and service in ('set_cover_position', 'set_cover_tilt_position', 'open_cover_tilt', 'close_cover_tilt'):
        # 梦幻帘的叶片判断要做数值解析：HA 常把位置上报成数字字符串，这里统一转成有限浮点。
        number = attribute_number

        # 是否真有叶片能力：要么上报了 current_tilt_position，要么 240（16+32+64+128）
        # 中任意一个能力位被置起。
        has_tilt = number(attributes.get('current_tilt_position')) is not None or bool(features & 240)
        # 没有独立叶片反馈的设备（如 supported_features=15 的小米梦幻帘电机）只有一根轴：
        # 仪表盘 / 3D 的滑杆都走 set_cover_position，位置本身就是「整体」行程，语义与普通
        # 窗帘完全一致，因此不能套叶片前置条件。网关还会把 state 卡在 opening / closing
        # 不动（同型号实测一次 closing 停了 37 分钟），一旦拦住，用户在全开位拖滑杆也会被拒。
        if not has_tilt and service == 'set_cover_position':
            return
        # 轨道还在动就别调叶片：此时行程电机与叶片电机抢状态，HA 侧结果不确定。
        if state.get('state') in ('opening', 'closing'):
            raise HTTPException(409, detail=f'{name}正在运行，请停止后再调整叶片。')
        # 有叶片反馈时，轨道必须停在「全开」或「全关」两端才允许调叶片：
        # 中间位置先让轨道走到端点，否则叶片与行程的配合结果不确定。
        # 实测（小米梦幻帘，supported_features=15）两端终态的实体属性：
        #   全关：state="closed"  is_closed=true   current_position=0
        #   全开：state="open"    is_closed=false  current_position=100
        # is_closed 只有 true / false 两种取值，没有 "open" 这种文案：全开只能靠 state="open"
        # 表态，全关则可以由 state="closed" 或 is_closed=true 表态。
        reported_position = number(attributes.get('current_position'))
        settled_at_end = (
            reported_position in (0, 100)
            if reported_position is not None
            else attributes.get('is_closed') is True or state.get('state') in ('open', 'closed')
        )
        if not settled_at_end:
            raise HTTPException(409, detail='只有整体完全开启或完全关闭后，才能调整叶片。')
    return
