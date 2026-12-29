"""工具族的共用基础设施：宿主契约、模块级原语、参数安全校验。

三块原来各占一个文件（``base`` / ``primitives`` / ``args_validator``），但它们的
importer 集合是同一批工具族 mixin —— 拆着放只增加跳转成本：

- :class:`HomeToolsHost`：mixin 看不见主类 ``__init__`` 注入的属性与兄弟族的方法，
  这里统一声明（类体给 ``None`` 默认值以满足 ``reportUninitializedInstanceVariable``）。
- 原语：属性脱敏、JS 语义小工具、查询正则。``logger`` 也在这里，供各族共用。
- 参数校验：``entity_id`` 格式、``service_data`` 白名单。**安全边界**在这里，
  不要绕过它直接调 HA。
"""

from __future__ import annotations

import logging
import math
import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any

from ....platform.http.errors import BusinessException
from ....platform.runtime.json_compat import js_stringify


# base
class HomeToolsHost:
    """宿主与各族 mixin 共享的成员声明（仅类型契约，运行期由实现方覆盖）。"""

    _agent_config: Any = None
    _app_config: Any = None
    _area_service: Any = None
    _command_proxy: Any = None
    _diagnostics: Any = None
    _external_api: Any = None
    _ha_connector: Any = None
    _home_mode: Any = None
    _memory: Any = None
    _notification: Any = None
    _policy: Any = None
    _presence: Any = None
    _scheduler: Any = None
    _session_factory: Any = None
    #: 日志库会话工厂（``homeos-logs.db``：event_logs / agent_context_timeline）。与业务库分开是为了让「读事件历史的工具调用」不去和业务写入抢同一个库。
    _log_session_factory: Any = None
    _state_store: Any = None
    _timeline: Any = None
    _ui_config: Any = None
    _watchdog: Any = None
    _web_search_service: Any = None
    _learning: Any = None
    _habits: Any = None
    _negative: Any = None
    _automation_drafts: Any = None
    _media_service: Any = None
    _device_profiles: Any = None
    _wake_words: Any = None
    _ha_media_announce: Any = None
    _voice_gateway: Any = None
    _voice_devices: Any = None

    _activate_home_mode: Any = None
    _activate_scene: Any = None
    _assert_actor_may_control: Any = None
    _cancel_scheduled_task: Any = None
    _check_app_intercom_permission: Any = None
    _load_area_list: Any = None
    _special_control: Any = None
    _climate_command_error: Any = None
    _ensure_climate_on: Any = None
    _ensure_heat_mode: Any = None
    _profile_kind: Any = None
    _suspend_if_apple_tv: Any = None
    _control_device: Any = None
    _control_room: Any = None
    _energy_today_kwh: Any = None
    _get_area_snapshot: Any = None
    _get_calendar: Any = None
    _get_energy_usage: Any = None
    _get_entity_state: Any = None
    _get_home_status: Any = None
    _get_notifications: Any = None
    _get_weather: Any = None
    _get_weather_forecast: Any = None
    _list_areas: Any = None
    _list_mode_names: Any = None
    _list_scenes_detailed: Any = None
    _list_scheduled_tasks: Any = None
    _manage_calendar: Any = None
    _manage_learning: Any = None
    _manage_memory: Any = None
    _manage_todo: Any = None
    _manage_user_policy: Any = None
    _mark_manual_control: Any = None
    _may_read: Any = None
    _media_control: Any = None
    _media_list_recent_arrivals: Any = None
    _manage_wake_words: Any = None
    _query_camera: Any = None
    _query_device_timeline: Any = None
    _query_events: Any = None
    _query_system_logs: Any = None
    _read_denied: Any = None
    _read_layout: Any = None
    _read_restrictions: Any = None
    _run_proactive_patrol: Any = None
    _scene_voice_gate: Any = None
    _schedule_task: Any = None
    _search_entities: Any = None
    _send_notification: Any = None
    _service_whitelist_error: Any = None
    _set_cover_position: Any = None
    _set_light_brightness: Any = None
    _snapshot_entities: Any = None
    _web_search: Any = None


# primitives
logger = logging.getLogger("homeos.agent.home_tools")

#: 实体属性中含凭证/密钥特征的字段：返回给 LLM 前剔除，避免敏感信息外泄。HA 部分集成（媒体播放器 / 摄像头等）会在 attributes 暴露 access_token 等字段。
SENSITIVE_ATTRIBUTE_KEYS = frozenset(
    {
        "access_token",
        "refresh_token",
        "auth_token",
        "api_token",
        "api_key",
        "apikey",
        "token",
        "secret",
        "password",
        "passwd",
        "private_key",
        "certificate",
        "credentials",
    }
)

#: 单个属性值序列化后允许的最大长度：超出截断，防止大列表属性撑爆 LLM 上下文
MAX_ATTRIBUTE_VALUE_LENGTH = 500

#: control_room 的“全屋”语义判定
WHOLE_HOME_QUERY = re.compile(
    r"全屋|整屋|全家|所有房间|全部房间|整个家|全部区域|所有区域|"
    r"whole house|whole home|all rooms|everywhere|entire house|entire home",
    re.IGNORECASE,
)

#: 场景 / 脚本名称解析：剥离动作词与类别后缀
SCENE_QUERY_ACTION_PREFIX = re.compile(
    r"^(执行|激活|启动|运行|开启|打开|触发|触发一下|run|activate|start|execute|turn on)\s*"
)
SCENE_QUERY_CATEGORY_SUFFIX = re.compile(r"(场景|模式|脚本|scene|script|mode)\s*$")

#: media_control 的 action → HA 服务映射
MEDIA_ACTION_SERVICES: dict[str, str] = {
    "on": "turn_on",
    "off": "turn_off",
    "play": "media_play",
    "pause": "media_pause",
    "stop": "media_stop",
    "next": "media_next_track",
    "previous": "media_previous_track",
    "volume": "volume_set",
}


def _s(value: Any) -> str:
    """对齐 JS ``String(value ?? '')``：None → 空串，其余转字符串。"""
    return "" if value is None else str(value)


def friendly_name(entity: dict[str, Any]) -> str:
    """实体的展示名：优先 ``attributes.friendly_name``，回退 ``entity_id``，都没有给空串。

    ``lists`` 与 ``calendar`` 两个工具族各有一份逐字相同的实现（都依赖本模块的 ``_or``）。
    """
    attributes = entity.get("attributes")
    if isinstance(attributes, dict):
        return str(_or(attributes.get("friendly_name"), entity.get("entity_id")))
    return str(entity.get("entity_id") or "")


@dataclass(frozen=True)
class DomainEntityTexts:
    """「单实体解析」的四类错误文案：各工具族措辞不同，但结构完全一致。"""

    #: 单数称呼，用于「无权查看 X」「未找到 X」
    label: str
    #: 多选提示里的称呼（「有多个 …」）
    plural: str
    #: 空可用列表里的称呼（「家里没有可用的 …」）
    none_hint: str


def resolve_domain_entity(
    host: HomeToolsHost,
    args: dict[str, Any],
    actor: Any,
    *,
    domain: str,
    texts: DomainEntityTexts,
    lister: Callable[[Any], list[dict[str, Any]]],
) -> dict[str, Any]:
    """解析目标实体：显式 ``entity_id`` 优先，否则要求该 domain 下唯一可读实体。

    清单（todo.*）与日历（calendar.*）的解析规则逐行同构 —— 前缀校验、读权限、
    不存在、空列表、多选候选五步都一样，只有文案与实体枚举函数不同。返回
    ``{"entity_id", "name"}`` 或 ``{"error", "candidates"?}``，错误文案就是模型看到的内容。
    """
    explicit = _s(args.get("entity_id")).strip()
    if explicit:
        if not explicit.startswith(f"{domain}."):
            return {"error": f"entity_id 须为 {domain}.*"}
        if not host._may_read(explicit, actor):
            return {"error": f"当前账号无权查看{texts.label} {explicit}"}
        entity = host._state_store.get(explicit)
        if entity is None:
            return {"error": f"未找到{texts.label} {explicit}"}
        return {"entity_id": explicit, "name": friendly_name(entity)}
    candidates = [
        entity
        for entity in lister(host._state_store)
        if host._may_read(str(entity.get("entity_id") or ""), actor)
    ]
    if not candidates:
        return {"error": f"家里没有可用的{texts.none_hint}（HA 未配置 {domain} 实体）"}
    if len(candidates) > 1:
        return {
            "error": f"有多个{texts.plural}，请先确认要操作哪一个",
            "candidates": [
                {"entity_id": entity.get("entity_id"), "name": friendly_name(entity)} for entity in candidates[:10]
            ],
        }
    entity = candidates[0]
    return {"entity_id": str(entity.get("entity_id")), "name": friendly_name(entity)}


def _or(value: Any, default: Any) -> Any:
    """对齐 JS ``value ?? default``：仅 None / 缺失时回退。"""
    return default if value is None else value


def _math_round(value: float) -> int:
    """对齐 JS ``Math.round``（.5 向 +∞ 取整，非 Python 的银行家舍入）。"""

    return math.floor(value + 0.5)


def _js_stringify(value: Any) -> str | None:
    """对齐 JS ``JSON.stringify``（序列化失败返回 None，等价 undefined）。"""
    return js_stringify(value, fallback=None)


def _error_message(exc: BaseException, fallback: str = "") -> str:
    """对齐 Nest ``getErrorMessage``：取异常 message，空则用兜底文案。"""
    text = str(exc or "").strip()
    if not text and isinstance(exc, BusinessException):
        text = str(exc.message or "").strip()
    return text or fallback


def sanitize_entity_attributes(
    attrs: dict[str, Any] | None,
) -> dict[str, Any] | None:
    """清理实体属性：剔除凭证字段，截断超长值。"""
    if attrs is None:
        return attrs
    out: dict[str, Any] = {}
    for key, value in attrs.items():
        if key in SENSITIVE_ATTRIBUTE_KEYS:
            continue
        serialized = _js_stringify(value)
        if serialized and len(serialized) > MAX_ATTRIBUTE_VALUE_LENGTH:
            out[key] = f"{serialized[:MAX_ATTRIBUTE_VALUE_LENGTH]}…(截断)"
        else:
            out[key] = value
    return out


# args_validator entity_id 格式正则：domain.entity，domain 与 entity 均为小写字母/数字/下划线
ENTITY_ID_PATTERN = re.compile(r"^[a-z_][a-z0-9_]*\.[a-z0-9_]+$")

#: service_data 白名单字段：仅允许常见的 HA 服务安全参数。危险字段（如 entity_id / service / domain / token / password 等）会被过滤，防止 LLM 通过 service_data 注入覆盖目标实体或服务，或注入敏感凭证字段。
SERVICE_DATA_ALLOWED_FIELDS = frozenset(
    {
        # 温度 / 湿度
        "temperature",
        "target_temp_high",
        "target_temp_low",
        "humidity",
        # 空调模式
        "hvac_mode",
        "fan_mode",
        "swing_mode",
        "preset_mode",
        "aux_heat",
        # 灯光
        "brightness",
        "brightness_pct",
        "color_temp",
        "color_temp_kelvin",
        "rgb_color",
        "xy_color",
        "hs_color",
        "effect",
        "flash",
        "transition",
        # 窗帘 / 遮罩
        "position",
        "tilt_position",
        "current_position",
        # 媒体播放器
        "volume",
        "volume_level",
        "is_volume_muted",
        "media_content_id",
        "media_content_type",
        "media_position",
        "media_seek_position",
        # 风扇
        "percentage",
        "percentage_step",
        "direction",
        # 扫地机
        "mode",
        "fan_speed",
        # 通用
        "duration",
        "delay",
        "value",
    }
)

#: 按 domain 额外放行的 service_data 字段（`code` 只对需要口令的域生效）。HA 的 ``alarm_control_panel.alarm_arm_*`` / ``lock.*`` 需要 ``code`` 参数，但 ``code``属于凭证类字段，不能进全局白名单——否则 LLM 可以把它塞进任何域的调用里。
DOMAIN_SERVICE_DATA_FIELDS: dict[str, frozenset[str]] = {
    "alarm_control_panel": frozenset({"code"}),
    "lock": frozenset({"code"}),
}

#: 单次 ``code`` 参数的最大长度（防止把超长文本塞进 HA 调用）
MAX_ACCESS_CODE_LENGTH = 64


def validate_entity_id(entity_id: str) -> dict[str, Any]:
    """校验 entity_id 格式是否合法（必须为 domain.entity 格式）。

    返回 ``{"valid": bool, "error"?: str}``。
    """
    ident = str(entity_id or "").strip()
    if not ident:
        return {"valid": False, "error": "entity_id 不能为空"}
    if not ENTITY_ID_PATTERN.match(ident):
        return {"valid": False, "error": f"entity_id 格式非法（应为 domain.entity）: {ident}"}
    return {"valid": True}


def extract_domain(entity_id: str) -> str:
    """从 entity_id 提取 domain（点号前的部分）。

    用于安全校验：以 entity_id 自身的 domain 为准，而非 LLM 传入的 domain 参数，
    防止 LLM 伪造 domain 绕过 is_high_risk 高危设备拦截。
    """
    ident = str(entity_id or "").strip()
    idx = ident.find(".")
    return ident[:idx] if idx > 0 else ""


def sanitize_service_data(
    data: Mapping[str, Any] | None,
    domain: str | None = None,
) -> dict[str, Any] | None:
    """对 service_data 做白名单字段过滤，仅保留已知安全字段。

    ``domain`` 用于按实体实际域放行少量专属字段（目前仅 ``alarm_control_panel`` /
    ``lock`` 的 ``code``）。跨域调用（例如把 ``code`` 塞进 ``light.turn_on``）仍会被过滤，
    避免 LLM 借 service_data 注入凭证类参数。

    无安全字段时返回 None。
    """
    if not data or not isinstance(data, Mapping):
        return None
    extra = DOMAIN_SERVICE_DATA_FIELDS.get(str(domain or "").strip().lower(), frozenset())
    result: dict[str, Any] = {}
    for key, value in data.items():
        if key in SERVICE_DATA_ALLOWED_FIELDS:
            result[key] = value
            continue
        if key in extra:
            # code 只接受短字符串 / 整数：拒绝嵌套对象与超长文本
            if isinstance(value, bool) or not isinstance(value, (str, int)):
                continue
            text = str(value).strip()
            if text:
                result[key] = text[:MAX_ACCESS_CODE_LENGTH]
    return result or None
