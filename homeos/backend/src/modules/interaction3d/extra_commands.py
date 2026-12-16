"""附加控件的命令校验：按 HA 域拆开写，合并为一处。

覆盖 services / lists（calendar/todo/weather/update）/ devices（siren/valve/vacuum/
humidifier/lawn_mower/alarm）/ light / inputs（text/date/time/select）/ sources。

**``extra_types`` 不并入**：它的文件头写明「单独立文件是为了断掉一条导入环」——
``config_ctx`` 与 ``device`` 在模块级要 ``EXTRA_TYPES``，而 ``purifier`` 在
``validate_extra_command`` 里延迟导入各域校验器；把类型表挪进来会让那条环复现。
"""

from __future__ import annotations

# ======================================================================
# extra_services
# ======================================================================
import re
from typing import Any, NoReturn

from fastapi import HTTPException

from .capabilities import string_options
from .climate import _number

#: 本校验器负责的域。
SERVICE_DOMAINS = frozenset(
    {
        'stt',
        'tts',
        'notify',
        'remote',
        'ai_task',
        'infrared',
        'wake_word',
        'conversation',
        'radio_frequency',
        'assist_satellite',
        'image_processing',
    }
)
#: TTS 的播放设备必须是媒体实体。
MEDIA_PLAYER_PATTERN = re.compile(r'media_player\.[a-z0-9_]+')
#: 遥控命令类型。
COMMAND_TYPES = frozenset({'ir', 'rf'})
#: 遥控数值参数上限（HA 把这些当"秒 / 次数"，超过就是误输入）。
REMOTE_NUMERIC_LIMITS: dict[str, float] = {
    'num_repeats': 255,
    'delay_secs': 60,
    'hold_secs': 60,
    'timeout': 60,
}
#: 常用文本长度。
TEXT_SHORT = 512
TEXT_MEDIUM = 1024
TEXT_LONG = 2048
INSTRUCTIONS_LIMIT = 32768
COMMAND_LIMIT = 64


def _bad_services(message: str = '此实体不支持该操作或参数。') -> NoReturn:
    raise HTTPException(422, detail=message)


def _text_services(value: Any, limit: int) -> bool:
    return isinstance(value, str) and 0 < len(value) <= limit


def _optional_text(data: dict, key: str, limit: int) -> None:
    if key in data and not _text_services(data[key], limit):
        _bad_services()


def _numbers(data: dict) -> None:
    for key, limit in REMOTE_NUMERIC_LIMITS.items():
        if key not in data:
            continue
        value = data[key]
        if not _number(value) or not 0 <= value <= limit:
            _bad_services()


def _media_pairs(value: Any) -> bool:
    """``attachments`` / ``answers`` 的媒体对：``media_content_id`` + 可选类型。"""
    if value is None:
        return True
    if not isinstance(value, list):
        return False
    for item in value:
        if not isinstance(item, dict) or set(item) - {'media_content_id', 'media_content_type'}:
            return False
        if not _text_services(item.get('media_content_id'), TEXT_LONG):
            return False
        media_type = item.get('media_content_type')
        if media_type is not None and not _text_services(media_type, COMMAND_LIMIT):
            return False
    return True


def _validate_notify(data: dict) -> None:
    if not _text_services(data.get('message'), TEXT_LONG):
        _bad_services()
    _optional_text(data, 'title', TEXT_MEDIUM)


def _validate_conversation(data: dict) -> None:
    if not _text_services(data.get('text'), TEXT_SHORT):
        _bad_services()
    _optional_text(data, 'language', COMMAND_LIMIT)
    _optional_text(data, 'conversation_id', TEXT_SHORT)


def _validate_image_processing(data: dict) -> None:
    # ``scan`` 不接受参数：图像识别由实体自身配置决定。
    if data:
        _bad_services()


def _validate_ai_task(service: str, data: dict) -> None:
    if not _text_services(data.get('task_name'), TEXT_SHORT):
        _bad_services()
    _optional_text(data, 'instructions', INSTRUCTIONS_LIMIT)
    if 'structure' in data:
        if service != 'generate_data' or not isinstance(data['structure'], dict):
            _bad_services()
    if 'attachments' in data and not _media_pairs(data['attachments']):
        _bad_services()


def _validate_assist_satellite(service: str, data: dict) -> None:
    if service == 'announce':
        allowed = {'message', 'media_id', 'preannounce', 'preannounce_media_id'}
        if set(data) - allowed or not (
            _text_services(data.get('message'), TEXT_LONG) or _text_services(data.get('media_id'), TEXT_LONG)
        ):
            _bad_services('请填写播报内容或媒体 ID。')
        _optional_text(data, 'preannounce', TEXT_MEDIUM)
        _optional_text(data, 'preannounce_media_id', TEXT_LONG)
        return
    if service == 'start_conversation':
        allowed = {'preannounce', 'start_message', 'start_media_id', 'extra_system_prompt', 'preannounce_media_id'}
        if set(data) - allowed:
            _bad_services()
        _optional_text(data, 'start_message', TEXT_MEDIUM)
        _optional_text(data, 'start_media_id', TEXT_LONG)
        _optional_text(data, 'extra_system_prompt', INSTRUCTIONS_LIMIT)
        _optional_text(data, 'preannounce', TEXT_MEDIUM)
        _optional_text(data, 'preannounce_media_id', TEXT_LONG)
        return
    # ask_question
    allowed = {'answers', 'question', 'preannounce', 'question_media_id', 'preannounce_media_id'}
    if set(data) - allowed or not (
        _text_services(data.get('question'), TEXT_MEDIUM) or _text_services(data.get('question_media_id'), TEXT_LONG)
    ):
        _bad_services()
    answers = data.get('answers')
    if answers is not None:
        if not isinstance(answers, list):
            _bad_services()
        for answer in answers:
            if (
                not isinstance(answer, dict)
                or set(answer) != {'id', 'sentences'}
                or not _text_services(answer['id'], TEXT_SHORT)
                or not isinstance(answer['sentences'], list)
                or not answer['sentences']
                or any(not _text_services(sentence, TEXT_MEDIUM) for sentence in answer['sentences'])
            ):
                _bad_services()
    _optional_text(data, 'preannounce', TEXT_MEDIUM)
    _optional_text(data, 'preannounce_media_id', TEXT_LONG)


def _validate_remote(service: str, data: dict) -> None:
    if service in ('turn_on', 'turn_off'):
        if set(data) - {'activity'}:
            _bad_services()
        activity = data.get('activity')
        if activity is not None and (
            not isinstance(activity, str) or activity not in string_options(data.get('activity_list'))
        ):
            _bad_services()
        return
    allowed = {
        'send_command': {'device', 'command', 'hold_secs', 'delay_secs', 'num_repeats'},
        'learn_command': {'device', 'command', 'timeout', 'alternative', 'command_type'},
        'delete_command': {'device', 'command', 'command_type'},
    }[service]
    if set(data) - allowed:
        _bad_services()
    if 'command' in data and not _text_services(data['command'], COMMAND_LIMIT):
        _bad_services()
    if 'device' in data and not _text_services(data['device'], TEXT_SHORT):
        _bad_services()
    command_type = data.get('command_type')
    if command_type is not None and command_type not in COMMAND_TYPES:
        _bad_services()
    alternative = data.get('alternative')
    if alternative is not None and not isinstance(alternative, bool):
        _bad_services()
    _numbers(data)


def _validate_tts(data: dict) -> None:
    if not _text_services(data.get('message'), TEXT_LONG):
        _bad_services()
    speaker = data.get('media_player_entity_id')
    if not isinstance(speaker, str) or MEDIA_PLAYER_PATTERN.fullmatch(speaker) is None:
        _bad_services('请选择播放设备。')
    if 'cache' in data and not isinstance(data['cache'], bool):
        _bad_services()
    if 'options' in data and not isinstance(data['options'], dict):
        _bad_services()
    _optional_text(data, 'language', COMMAND_LIMIT)


def validate_service_extra(domain: str, service: str, data: Any, state: Any) -> None:
    """校验语音 / 通知 / AI / 遥控类附加命令。"""
    if domain not in SERVICE_DOMAINS or not isinstance(data, dict):
        _bad_services()
    if domain == 'notify':
        if service != 'send_message' or set(data) - {'message', 'title'}:
            _bad_services()
        _validate_notify(data)
        return
    if domain == 'tts':
        if service != 'speak' or set(data) - {'media_player_entity_id', 'message', 'cache', 'options', 'language'}:
            _bad_services()
        _validate_tts(data)
        return
    if domain == 'conversation':
        if service != 'process' or set(data) - {'text', 'language', 'conversation_id'}:
            _bad_services()
        _validate_conversation(data)
        return
    if domain == 'ai_task':
        if service not in ('generate_data', 'generate_image') or set(data) - {
            'task_name',
            'instructions',
            'structure',
            'attachments',
        }:
            _bad_services()
        _validate_ai_task(service, data)
        return
    if domain == 'assist_satellite':
        if service not in ('announce', 'start_conversation', 'ask_question'):
            _bad_services()
        _validate_assist_satellite(service, data)
        return
    if domain in ('remote', 'infrared'):
        if service not in ('turn_on', 'turn_off', 'send_command', 'learn_command', 'delete_command'):
            _bad_services()
        _validate_remote(service, data)
        return
    if domain == 'image_processing':
        if service != 'scan':
            _bad_services()
        _validate_image_processing(data)
        return
    # stt / wake_word / radio_frequency：只读信息类动作，服务名统一为 ``info``。
    if service != 'info' or data:
        _bad_services()



# ======================================================================
# extra_lists
# ======================================================================


from datetime import date, datetime, timedelta

from .capabilities import attributes_of, feature_flags

#: 本校验器负责的域。
LIST_DOMAINS = frozenset({'todo', 'update', 'weather', 'calendar'})

#: 日历能力位。
CALENDAR_FEATURES = {'create_event': 1, 'delete_event': 2, 'update_event': 4}
#: 待办能力位。
TODO_FEATURES = {
    'add_item': 1,
    'remove_item': 2,
    'update_item': 4,
    'move_item': 8,
    'remove_completed_items': 2,
}
#: 待办字段能力位：截止日期 / 截止日期时间 / 描述。
TODO_FIELD_FEATURES = {'due_date': 16, 'due_datetime': 32, 'description': 64}
#: 天气预报能力位。
WEATHER_FORECAST_FEATURES = {'daily': 1, 'hourly': 2, 'twice_daily': 4}
#: 更新实体能力位。
UPDATE_INSTALL = 1
UPDATE_SPECIFIC_VERSION = 2
UPDATE_BACKUP = 8
UPDATE_RELEASE_NOTES = 16

#: ``list_events`` 单次最多读 93 天（三个月），超出要求分段。
CALENDAR_READ_LIMIT_DAYS = 93
#: 文本上限（与 HA 校验口径一致）。
UID_LIMIT = 512
SUMMARY_LIMIT = 1024
ITEM_LIMIT = 2048
VERSION_LIMIT = 128
#: 待办状态枚举。
TODO_STATUSES = frozenset({'completed', 'needs_action'})


def _fail(message: str = '列表操作或参数无效。') -> NoReturn:
    raise HTTPException(422, detail=message)


def _text_lists(value: Any, limit: int) -> bool:
    return isinstance(value, str) and len(value) <= limit


def _when(value: Any) -> date | datetime:
    """解析 ISO 日期或日期时间；两者形状不同，不能互相比较。

    日期时间必须带时区（``Z`` / ``+08:00`` 等）：HA 的服务参数一律按绝对时刻
    比较，裸时间会在不同楼层 / 浏览器时区下漂移，所以这里直接拒绝。
    """
    if not isinstance(value, str):
        _fail('日期时间格式无效。')
    try:
        parsed = (
            datetime.fromisoformat(value)
            if 'T' in value
            else date.fromisoformat(value)
        )
    except (ValueError, TypeError):
        raise HTTPException(422, detail='日期时间格式无效。') from None
    if isinstance(parsed, datetime) and parsed.tzinfo is None:
        _fail('日期时间必须包含时区。')
    return parsed


def _interval(start: Any, end: Any, limit_days: int = 0) -> None:
    """结束必须晚于开始；给了 ``limit_days`` 就限制单次跨度。"""
    first, last = _when(start), _when(end)
    # 日期与日期时间形状不同，不能互相比较。``_when`` 保证两者只在「都有时间」或
    # 「都只有日期」时才是同一种类型，但 ``type(a) is not type(b)`` 收窄不了联合类型，
    # 故按分支显式判断，静态检查才能在相减时看到同一个类型。
    if isinstance(first, datetime) and isinstance(last, datetime):
        span = last - first
    elif isinstance(first, datetime) or isinstance(last, datetime):
        _fail('结束时间必须晚于开始时间。')
        return
    else:
        span = last - first
    if span <= timedelta(0):
        _fail('结束时间必须晚于开始时间。')
    if limit_days and span.days > limit_days:
        _fail('读取范围过大，请分段读取。')


def _validate_calendar(service: str, data: dict, flags: int) -> None:
    if service == 'list_events':
        if set(data) != {'start', 'end'}:
            _fail()
        _interval(data['start'], data['end'], CALENDAR_READ_LIMIT_DAYS)
        return
    bit = CALENDAR_FEATURES.get(service)
    if not bit or not flags & bit:
        _fail('此日历不支持该编辑功能。')
    if service == 'delete_event':
        if set(data) - {'uid', 'recurrence_id', 'recurrence_range'} or not _text_lists(
            data.get('uid'), UID_LIMIT
        ):
            _fail()
        for key in ('recurrence_id', 'recurrence_range'):
            if key in data and not isinstance(data[key], str):
                _fail()
        return
    allowed = (
        {'summary', 'end_date', 'location', 'start_date', 'description', 'end_date_time', 'start_date_time'}
        if service == 'create_event'
        else {'uid', 'event', 'recurrence_id', 'recurrence_range'}
    )
    if set(data) - allowed:
        _fail()
    event = data if service == 'create_event' else data.get('event', {})
    if not isinstance(event, dict) or not _text_lists(event.get('summary'), SUMMARY_LIMIT):
        _fail('请填写日程标题。')
    if service == 'update_event':
        if not _text_lists(data.get('uid'), UID_LIMIT) or set(event) - {
            'end',
            'start',
            'summary',
            'location',
            'description',
        }:
            _fail()
        _interval(event.get('start'), event.get('end'))
    else:
        timed = 'start_date_time' in event
        if timed and ('start_date' in event or 'end_date' in event):
            _fail()
        _interval(
            event.get('start_date_time' if timed else 'start_date'),
            event.get('end_date_time' if timed else 'end_date'),
        )
    for key in ('description', 'location'):
        if key in event and not isinstance(event[key], str):
            _fail()


def _validate_todo(service: str, data: dict, flags: int) -> None:
    if service == 'get_items':
        if not data:
            return
        if (
            set(data) == {'status'}
            and isinstance(data['status'], list)
            and all(item in TODO_STATUSES for item in data['status'])
        ):
            return
        _fail()
    bit = TODO_FEATURES.get(service)
    if not bit or not flags & bit:
        _fail('此待办列表不支持该编辑功能。')
    if service == 'remove_completed_items':
        if data:
            _fail()
        return
    if service == 'move_item':
        if (
            set(data) - {'uid', 'previous_uid'}
            or not _text_lists(data.get('uid'), UID_LIMIT)
            or ('previous_uid' in data and not _text_lists(data['previous_uid'], UID_LIMIT))
        ):
            _fail()
        return
    if service == 'remove_item':
        if set(data) != {'item'} or not _text_lists(data.get('item'), ITEM_LIMIT):
            _fail()
        return
    allowed = {'item', 'rename', 'status', 'due_date', 'description', 'due_datetime'}
    if set(data) - allowed or not _text_lists(data.get('item'), ITEM_LIMIT):
        _fail()
    if 'status' in data and (
        not isinstance(data['status'], str) or data['status'] not in TODO_STATUSES
    ):
        _fail()
    if 'rename' in data and not _text_lists(data['rename'], ITEM_LIMIT):
        _fail()
    if 'due_date' in data and 'due_datetime' in data:
        _fail()
    for key, bit_value in TODO_FIELD_FEATURES.items():
        if key not in data:
            continue
        if not flags & bit_value:
            _fail('此待办列表未提供该字段的编辑能力。')
        if key in ('due_date', 'due_datetime'):
            _when(data[key])
        elif not isinstance(data[key], str):
            _fail()


def _validate_weather(service: str, data: dict, flags: int) -> None:
    if (
        service == 'get_forecasts'
        and set(data) == {'type'}
        and isinstance(data['type'], str)
        and flags & WEATHER_FORECAST_FEATURES.get(data['type'], 0)
    ):
        return
    _fail()


def _validate_update(service: str, data: dict, flags: int, attrs: dict) -> None:
    if service == 'release_notes':
        if flags & UPDATE_RELEASE_NOTES and not data:
            return
        _fail()
    if service in ('skip', 'clear_skipped'):
        if not data:
            return
        _fail()
    if service == 'install' and flags & UPDATE_INSTALL:
        if set(data) - {'version', 'backup'}:
            _fail()
        if attrs.get('in_progress'):
            _fail('更新正在进行。')
        if 'version' in data and (
            not flags & UPDATE_SPECIFIC_VERSION or not _text_lists(data['version'], VERSION_LIMIT)
        ):
            _fail()
        if 'backup' in data and (
            not flags & UPDATE_BACKUP or type(data['backup']) is not bool
        ):
            _fail()
        return
    _fail()


def validate_list_extra(domain: str, service: str, data: Any, state: Any) -> None:
    """校验 ``calendar`` / ``todo`` / ``weather`` / ``update`` 的附加命令。"""
    if domain not in LIST_DOMAINS or not isinstance(data, dict):
        _fail()
    attrs = attributes_of(state)
    flags = feature_flags(attrs)
    if domain == 'calendar':
        _validate_calendar(service, data, flags)
    elif domain == 'todo':
        _validate_todo(service, data, flags)
    elif domain == 'weather':
        _validate_weather(service, data, flags)
    else:
        _validate_update(service, data, flags, attrs)



# ======================================================================
# extra_devices
# ======================================================================




from .capabilities import attribute_number

#: 本校验器负责的域。
COMPOUND_DOMAINS = frozenset(
    {'siren', 'valve', 'vacuum', 'humidifier', 'lawn_mower', 'alarm_control_panel'}
)

#: 警报器能力位（HA ``SirenEntityFeature``）。
SIREN_TURN_ON = 1
SIREN_TURN_OFF = 2
SIREN_TONES = 4
SIREN_VOLUME_SET = 8
SIREN_DURATION = 16
#: 阀门能力位（HA ``ValveEntityFeature``）。
VALVE_OPEN = 1
VALVE_CLOSE = 2
VALVE_SET_POSITION = 4
VALVE_STOP = 8
#: 割草机能力位（HA ``LawnMowerEntityFeature``）。
LAWN_MOWER_START = 1
LAWN_MOWER_PAUSE = 2
LAWN_MOWER_DOCK = 4
#: 扫地机能力位（HA ``VacuumEntityFeature``）。
VACUUM_PAUSE = 4
VACUUM_STOP = 8
VACUUM_RETURN_HOME = 16
VACUUM_FAN_SPEED = 32
VACUUM_SEND_COMMAND = 256
VACUUM_LOCATE = 512
VACUUM_CLEAN_SPOT = 1024
VACUUM_START = 8192
VACUUM_CLEAN_AREA = 16384
#: 安防能力位（HA ``AlarmControlPanelEntityFeature``）。
ALARM_ARM_HOME = 1
ALARM_ARM_AWAY = 2
ALARM_ARM_NIGHT = 4
ALARM_TRIGGER = 8
ALARM_ARM_CUSTOM_BYPASS = 16
ALARM_ARM_VACATION = 32

#: 安防密码长度上限（HA 允许 1..128 个字符）。
ALARM_CODE_LIMIT = 128
#: 扫地机 ``send_command`` 的命令串上限、区域 id 上限。
VACUUM_COMMAND_LIMIT = 256
VACUUM_AREA_ID_LIMIT = 128

_BAD_DETAIL = '此设备不支持该能力或参数。'


def _bad_devices(message: str = _BAD_DETAIL) -> NoReturn:
    raise HTTPException(422, detail=message)


def _plain_action(service: str, data: dict, flags: int, services: dict[str, int]) -> bool:
    """无参数服务 + 能力位：支持且没带参数时返回 True（直接放行）。"""
    return service in services and bool(flags & services[service]) and not data


def _validate_siren(service: str, data: dict, attrs: dict, flags: int) -> None:
    if service == 'turn_off':
        if flags & SIREN_TURN_OFF and not data:
            return
        _bad_devices()
    if service != 'turn_on' or flags & SIREN_TURN_ON == 0:
        _bad_devices()
    if set(data) - {'tone', 'duration', 'volume_level'}:
        _bad_devices()
    if 'tone' in data:
        tones = attrs.get('available_tones', [])
        # HA 的 ``available_tones`` 既可能是列表，也可能是「值 -> 展示名」字典。
        choices = (
            tones
            if isinstance(tones, list)
            else list(tones)
            if isinstance(tones, dict)
            else []
        )
        if flags & SIREN_TONES == 0 or data['tone'] not in choices:
            _bad_devices()
    if 'volume_level' in data:
        value = data['volume_level']
        if flags & SIREN_VOLUME_SET == 0 or not _number(value) or not 0 <= value <= 1:
            _bad_devices()
    if 'duration' in data:
        value = data['duration']
        if (
            flags & SIREN_DURATION == 0
            or not _number(value)
            or value <= 0
            or not float(value).is_integer()
        ):
            _bad_devices()


def _validate_valve(service: str, data: dict, flags: int) -> None:
    if _plain_action(
        service,
        data,
        flags,
        {'open_valve': VALVE_OPEN, 'close_valve': VALVE_CLOSE, 'stop_valve': VALVE_STOP},
    ):
        return
    if service == 'set_valve_position' and flags & VALVE_SET_POSITION:
        if set(data) == {'position'}:
            position = data['position']
            if _number(position) and 0 <= position <= 100:
                return
    _bad_devices()


def _validate_vacuum(service: str, data: dict, attrs: dict, flags: int) -> None:
    if _plain_action(
        service,
        data,
        flags,
        {
            'start': VACUUM_START,
            'pause': VACUUM_PAUSE,
            'stop': VACUUM_STOP,
            'return_to_base': VACUUM_RETURN_HOME,
            'locate': VACUUM_LOCATE,
            'clean_spot': VACUUM_CLEAN_SPOT,
        },
    ):
        return
    if service == 'set_fan_speed' and flags & VACUUM_FAN_SPEED:
        if set(data) == {'fan_speed'} and data['fan_speed'] in string_options(
            attrs.get('fan_speed_list')
        ):
            return
        _bad_devices()
    if service == 'send_command' and flags & VACUUM_SEND_COMMAND:
        if set(data) - {'command', 'params'}:
            _bad_devices()
        command = data.get('command')
        params = data.get('params')
        if (
            isinstance(command, str)
            and 0 < len(command) <= VACUUM_COMMAND_LIMIT
            and (params is None or isinstance(params, (list, dict)))
        ):
            return
        _bad_devices()
    if service == 'clean_area' and flags & VACUUM_CLEAN_AREA:
        area = data.get('cleaning_area_id')
        if (
            set(data) == {'cleaning_area_id'}
            and isinstance(area, list)
            and area
            and all(
                isinstance(item, str) and 0 < len(item) <= VACUUM_AREA_ID_LIMIT
                for item in area
            )
        ):
            return
        _bad_devices()
    _bad_devices()


def _validate_humidifier(service: str, data: dict, attrs: dict, flags: int) -> None:
    if service in ('turn_on', 'turn_off') and not data:
        return
    if service == 'set_mode' and flags & 1:
        if set(data) == {'mode'} and data['mode'] in string_options(attrs.get('available_modes')):
            return
        _bad_devices()
    if service == 'set_humidity':
        low = attribute_number(attrs.get('min_humidity'))
        high = attribute_number(attrs.get('max_humidity'))
        if (
            set(data) == {'humidity'}
            and low is not None
            and high is not None
            and _number(data['humidity'])
            and low <= data['humidity'] <= high
            and float(data['humidity']).is_integer()
        ):
            return
        _bad_devices()
    _bad_devices()


def _validate_lawn_mower(service: str, data: dict, flags: int) -> None:
    if _plain_action(
        service,
        data,
        flags,
        {'start_mowing': LAWN_MOWER_START, 'pause': LAWN_MOWER_PAUSE, 'dock': LAWN_MOWER_DOCK},
    ):
        return
    _bad_devices()


def _validate_alarm(service: str, data: dict, attrs: dict, flags: int) -> None:
    bits = {
        'alarm_arm_home': ALARM_ARM_HOME,
        'alarm_arm_away': ALARM_ARM_AWAY,
        'alarm_arm_night': ALARM_ARM_NIGHT,
        'alarm_trigger': ALARM_TRIGGER,
        'alarm_arm_custom_bypass': ALARM_ARM_CUSTOM_BYPASS,
        'alarm_arm_vacation': ALARM_ARM_VACATION,
    }
    if service != 'alarm_disarm' and (service not in bits or not flags & bits[service]):
        _bad_devices()
    if set(data) - {'code'}:
        _bad_devices()
    code = data.get('code')
    if code is not None and (not isinstance(code, str) or not 1 <= len(code) <= ALARM_CODE_LIMIT):
        _bad_devices('安防密码格式无效。')
    # 设备配置了 code_format 时，撤防 / 触发警报必须带密码；
    # 布防是否必须带密码由 code_arm_required 决定（缺省为 True）。
    required = bool(attrs.get('code_format')) and (
        service in frozenset({'alarm_disarm', 'alarm_trigger'})
        or attrs.get('code_arm_required', True)
    )
    if required and not code:
        _bad_devices('此操作需要密码。')
    if code and attrs.get('code_format') == 'number' and not code.isdecimal():
        _bad_devices('请输入数字密码。')


def validate_device_extra(domain: str, service: str, data: Any, state: Any) -> None:
    """校验复合设备（警报器 / 阀门 / 扫地机 / 加湿器 / 割草机 / 安防）的附加命令。

    气候域的 ``set_humidity`` 也由这里校验（与加湿器共享湿度范围口径）。
    """
    if (domain not in COMPOUND_DOMAINS and domain != 'climate') or not isinstance(data, dict):
        _bad_devices()
    attrs = attributes_of(state)
    flags = feature_flags(attrs)
    if domain == 'climate':
        # 气候实体只接 ``set_humidity``：bit 4（TARGET_HUMIDITY）必须在，且落在上下限内。
        low = attribute_number(attrs.get('min_humidity'))
        high = attribute_number(attrs.get('max_humidity'))
        if (
            service == 'set_humidity'
            and flags & 4
            and set(data) == {'humidity'}
            and low is not None
            and high is not None
            and _number(data['humidity'])
            and low <= data['humidity'] <= high
        ):
            return
        _bad_devices()
    if domain == 'siren':
        _validate_siren(service, data, attrs, flags)
    elif domain == 'valve':
        _validate_valve(service, data, flags)
    elif domain == 'vacuum':
        _validate_vacuum(service, data, attrs, flags)
    elif domain == 'humidifier':
        _validate_humidifier(service, data, attrs, flags)
    elif domain == 'lawn_mower':
        _validate_lawn_mower(service, data, flags)
    else:
        _validate_alarm(service, data, attrs, flags)



# ======================================================================
# extra_light
# ======================================================================




from .capabilities import (
    BRIGHTNESS_MODES,
)

#: 单次命令允许出现的参数（``turn_on`` 全集）。
LIGHT_TURN_ON_FIELDS = frozenset(
    {
        'flash',
        'white',
        'effect',
        'hs_color',
        'xy_color',
        'rgb_color',
        'brightness',
        'rgbw_color',
        'transition',
        'rgbww_color',
        'color_temp_kelvin',
    }
)
#: ``turn_off`` 只允许过渡时间。
LIGHT_TURN_OFF_FIELDS = frozenset({'transition'})
#: 颜色参数：同一时刻只能给一种（HA 会以最后一个为准，这里直接拒绝歧义）。
LIGHT_COLOR_FIELDS = frozenset(
    {
        'white',
        'hs_color',
        'xy_color',
        'rgb_color',
        'rgbw_color',
        'rgbww_color',
        'color_temp_kelvin',
    }
)
#: 颜色参数 → ``supported_color_modes`` 里的模式名（``hs_color`` → ``hs``）。
LIGHT_COLOR_MODES = {
    'hs_color': 'hs',
    'xy_color': 'xy',
    'rgb_color': 'rgb',
    'rgbw_color': 'rgbw',
    'rgbww_color': 'rgbww',
    'white': 'white',
    'color_temp_kelvin': 'color_temp',
}
#: RGB 三通道 / 四通道 / 五通道的数值个数。
RGB_CHANNEL_COUNTS = {
    'rgb_color': 3,
    'rgbw_color': 4,
    'rgbww_color': 5,
}
#: 过渡时间上限（秒）：HA 没有硬上限，但超过 1 小时基本是误输入。
TRANSITION_LIMIT_SECONDS = 3600
#: 灯实体支持位：turn_on = 32，turn_off = 16（与净化器共用同一套 HA 位域）。
LIGHT_TURN_ON_FLAG = 32
LIGHT_TURN_OFF_FLAG = 16
#: 本校验器只处理灯。
LIGHT_DOMAINS = frozenset({'light'})


def _bad_light() -> NoReturn:
    raise HTTPException(422, detail='灯光不支持此能力或参数。')


def _channels(value: Any, count: int) -> bool:
    """``[r, g, b(, w, ww)]``：长度固定、每项 0..255 的整数。"""
    return (
        isinstance(value, list)
        and len(value) == count
        and all(
            isinstance(channel, int) and not isinstance(channel, bool) and 0 <= channel <= 255
            for channel in value
        )
    )


def validate_light_extra(domain: str, service: str, data: Any, state: Any) -> None:
    """校验一条附加灯命令；通过则返回，不通过直接 422。"""
    if domain not in LIGHT_DOMAINS:
        _bad_light()
    attrs = attributes_of(state)
    modes = set(string_options(attrs.get('supported_color_modes')))
    flags = feature_flags(attrs)
    if service not in ('turn_on', 'turn_off') or not isinstance(data, dict):
        _bad_light()
    if set(data) - (LIGHT_TURN_OFF_FIELDS if service == 'turn_off' else LIGHT_TURN_ON_FIELDS):
        _bad_light()
    # 同一时刻只能给一种颜色表达；亮度/过渡可以并存。
    if len(LIGHT_COLOR_FIELDS & set(data)) > 1:
        _bad_light()
    if 'flash' in data and data['flash'] not in ('short', 'long'):
        _bad_light()
    if 'transition' in data:
        transition = attribute_number(data['transition'])
        if transition is None or not 0 <= transition <= TRANSITION_LIMIT_SECONDS:
            _bad_light()
    if 'brightness' in data:
        brightness = data['brightness']
        if (
            not _number(brightness)
            or not 1 <= brightness <= 255
            or not BRIGHTNESS_MODES.intersection(modes)
        ):
            _bad_light()
    if 'effect' in data:
        effects = string_options(attrs.get('effect_list'))
        # ``effect_list`` 缺失时无法判断，按 HA 的口径：没有列表就不允许指定特效。
        if not isinstance(data['effect'], str) or data['effect'] not in effects:
            _bad_light()
    if 'white' in data:
        white = attribute_number(data['white'])
        if 'white' not in modes or white is None or not 0 <= white <= 255:
            _bad_light()
    for key, count in RGB_CHANNEL_COUNTS.items():
        if key in data and (
            LIGHT_COLOR_MODES[key] not in modes or not _channels(data[key], count)
        ):
            _bad_light()
    if 'hs_color' in data:
        value = data['hs_color']
        if (
            'hs' not in modes
            or not isinstance(value, list)
            or len(value) != 2
            or any(attribute_number(part) is None for part in value)
        ):
            _bad_light()
    if 'xy_color' in data:
        value = data['xy_color']
        if (
            'xy' not in modes
            or not isinstance(value, list)
            or len(value) != 2
            or any(not 0 <= (attribute_number(part) or -1) <= 1 for part in value)
        ):
            _bad_light()
    if 'color_temp_kelvin' in data:
        value = attribute_number(data['color_temp_kelvin'])
        low = attribute_number(attrs.get('min_color_temp_kelvin'))
        high = attribute_number(attrs.get('max_color_temp_kelvin'))
        if (
            'color_temp' not in modes
            or value is None
            or low is None
            or high is None
            or not 0 < low <= value <= high
        ):
            _bad_light()
    # 能力位里没有 turn_on / turn_off 的实体，HA 通常也不会给可写属性；
    # 缺 ``supported_features`` 时按旧口径放行（老集成不上报位域）。
    if flags and service == 'turn_on' and not flags & LIGHT_TURN_ON_FLAG:
        _bad_light()
    if flags and service == 'turn_off' and not flags & LIGHT_TURN_OFF_FLAG:
        _bad_light()



# ======================================================================
# extra_inputs
# ======================================================================


import re
from datetime import time

#: 本校验器负责的域。
INPUT_DOMAINS = frozenset({'text', 'date', 'time', 'datetime', 'number', 'input_number'})
#: 日期 / 时间 / 日期时间的字面文法（``fromisoformat`` 之前先挡掉明显不对的形状）。
DATE_PATTERN = re.compile(r'\d{4}-\d{2}-\d{2}')
TIME_PATTERN = re.compile(r'\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?')
#: 文本输入缺省的长度上限：设备没给 ``min``/``max`` 时的安全边界。
DEFAULT_TEXT_LIMIT = 255


def _bad_inputs() -> NoReturn:
    raise HTTPException(422, detail='输入内容不符合设备要求。')


def _text_value(attrs: dict[str, Any], value: Any) -> None:
    """文本：长度落在设备声明的区间内，且匹配设备给的正则。"""
    if not isinstance(value, str):
        _bad_inputs()
    low = attribute_number(attrs.get('min'))
    high = attribute_number(attrs.get('max'))
    low = 0 if low is None else max(0, int(low))
    high = DEFAULT_TEXT_LIMIT if high is None else min(DEFAULT_TEXT_LIMIT, int(high))
    if not low <= len(value) <= high:
        raise HTTPException(422, detail='文本长度不符合设备要求。')
    pattern = attrs.get('pattern')
    if pattern in (None, ''):
        return
    if not isinstance(pattern, str):
        raise HTTPException(422, detail='设备的文本格式规则无效。')
    try:
        compiled = re.compile(pattern)
    except re.error:
        raise HTTPException(422, detail='设备的文本格式规则无效。') from None
    # ``fullmatch``：HA 前端也用整串匹配，避免 ``abc`` 命中 ``ab`` 这类半截输入。
    if compiled.fullmatch(value) is None:
        raise HTTPException(422, detail='文本格式不符合设备要求。')


def _date_value(value: Any) -> None:
    if not isinstance(value, str) or DATE_PATTERN.fullmatch(value) is None:
        _bad_inputs()
    try:
        date.fromisoformat(value)
    except (ValueError, OverflowError):
        _bad_inputs()


def _time_value(value: Any) -> None:
    if not isinstance(value, str) or TIME_PATTERN.fullmatch(value) is None:
        _bad_inputs()
    try:
        time.fromisoformat(value)
    except (ValueError, OverflowError):
        _bad_inputs()


def _datetime_value(value: Any) -> None:
    if not isinstance(value, str) or 'T' not in value:
        _bad_inputs()
    try:
        parsed = datetime.fromisoformat(value)
    except (ValueError, OverflowError):
        raise HTTPException(422, detail='日期时间格式无效。') from None
    # 没有时区的 datetime 在 HA 里会被当成"本地时间"解释，跨设备就是错的。
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        raise HTTPException(422, detail='日期时间需要包含时区。')


def _number_value(attrs: dict[str, Any], value: Any) -> None:
    low = attribute_number(attrs.get('min'))
    high = attribute_number(attrs.get('max'))
    numeric = attribute_number(value)
    if numeric is None or not isinstance(value, (int, float)) or isinstance(value, bool):
        _bad_inputs()
    if low is not None and numeric < low:
        _bad_inputs()
    if high is not None and numeric > high:
        _bad_inputs()
    step = attribute_number(attrs.get('step'))
    if step and step > 0 and low is not None:
        increments = (numeric - low) / step
        if abs(increments - round(increments)) > 1e-5:
            _bad_inputs()


def validate_input_command(domain: str, service: str, data: Any, state: Any) -> None:
    """校验 ``text`` / ``date`` / ``time`` / ``datetime`` / ``number`` 的命令。"""
    if domain not in INPUT_DOMAINS or service != 'set_value':
        _bad_inputs()
    if not isinstance(data, dict) or set(data) != {'value'}:
        _bad_inputs()
    attrs = attributes_of(state)
    value = data['value']
    if domain == 'text':
        _text_value(attrs, value)
    elif domain == 'date':
        _date_value(value)
    elif domain == 'time':
        _time_value(value)
    elif domain == 'datetime':
        _datetime_value(value)
    else:
        _number_value(attrs, value)



# ======================================================================
# extra_sources
# ======================================================================


from collections.abc import Callable

#: 来源设备允许的字段（白名单）。
EXTRA_DEVICE_FIELDS = frozenset({'deviceId', 'deviceName'})

#: 单台设备的来源数量上限。再多是配置错误，不是需求。
MAX_EXTRA_DEVICES = 32

#: 设备 id / 名称长度上限。
MAX_DEVICE_ID = 128
MAX_DEVICE_NAME = 256


def _check_extra_source_entry(source: Any, fail: Callable[[], NoReturn]) -> str:
    """单个来源设备的结构校验，返回它的 ``deviceId``。"""
    if not isinstance(source, dict) or set(source) - EXTRA_DEVICE_FIELDS:
        fail()
    device_id = source.get('deviceId')
    if not isinstance(device_id, str) or not device_id.strip() or len(device_id) > MAX_DEVICE_ID:
        fail()
    name = source.get('deviceName', '')
    if not isinstance(name, str) or len(name) > MAX_DEVICE_NAME:
        fail()
    return device_id


def _validate_extra_sources(item: dict, fail: Callable[[], NoReturn]) -> set[str]:
    """``extraDevices`` 整体校验；返回所有来源设备 id。"""
    sources = item.get('extraDevices', [])
    if not isinstance(sources, list):
        fail()
    if len(sources) > MAX_EXTRA_DEVICES:
        fail()
    ids: set[str] = set()
    for source in sources:
        device_id = _check_extra_source_entry(source, fail)
        # 重复的来源设备、以及「来源就是主设备本身」都只会让配置退化成空操作。
        if device_id in ids or device_id == item.get('deviceId'):
            fail()
        ids.add(device_id)
    return ids


def _foreign_entities(item: dict, ids: set[str], fail: Callable[[], NoReturn]) -> set[str]:
    """``extraControls`` 里被独立实体或来源设备占用的实体 id 集合。"""
    foreign_entities: set[str] = set()
    for extra in item.get('extraControls', []) or []:
        if not isinstance(extra, dict):
            fail()
        if 'independent' in extra:
            if extra['independent'] is not True or 'sourceDeviceId' in extra:
                fail()
            foreign_entities.add(extra.get('entityId'))
            continue
        if 'sourceDeviceId' not in extra:
            continue
        source = extra['sourceDeviceId']
        if not isinstance(source, str) or source not in ids:
            fail()
        foreign_entities.add(extra.get('entityId'))
    return foreign_entities


def _contains_foreign_source(value: Any, foreign_entities: set[str]) -> bool:
    """递归查找「已被独立实体 / 来源设备占用的实体」是否又出现在主实体位置上。"""
    if isinstance(value, dict):
        for key, child in value.items():
            if (
                (key.endswith('EntityId') or key == 'entityId')
                and isinstance(child, str)
                and child in foreign_entities
            ):
                return True
            if _contains_foreign_source(child, foreign_entities):
                return True
        return False
    if isinstance(value, list):
        return any(_contains_foreign_source(child, foreign_entities) for child in value)
    return False


def validate_extra_sources(item: dict, fail: Callable[[], NoReturn]) -> None:
    """校验 ``item`` 的 ``extraDevices`` / ``extraControls`` 关联关系。

    ``fail`` 由调用方注入：3D 配置的校验失败文案统一由 ``config.py`` 给出，
    本模块只负责结构判定，不重复维护文案。

    ``fail`` 必须标成 ``NoReturn``（``ValidationContext.fail`` 就是这样）：
    类型检查器只有知道「这一支不会继续往下走」，才能把 ``if not isinstance(x, str):
    fail()`` 后面的 ``x`` 窄化成 ``str``；否则下面每个 ``len(x)`` / ``ids.add(x)``
    都得再判一次类型。
    """
    ids = _validate_extra_sources(item, fail)
    foreign_entities = _foreign_entities(item, ids, fail)
    if not foreign_entities:
        return
    # 只检查 ``extraControls`` 之外的字段：来源控制自己当然会引用那些实体。
    for key, value in item.items():
        if key in ('extraControls', 'extraDevices'):
            continue
        if _contains_foreign_source(value, foreign_entities):
            fail()
