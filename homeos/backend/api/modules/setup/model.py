"""
`modules/setup` 的实现。

这些模块此前各自一个文件，但只被本包/本域一起引用（importer 集合相同）、
符号无冲突、无相对自引用 —— 合并前后对外形状不变。
各模块的分节注释保留，便于按原文件检索。
"""

from __future__ import annotations

# account_binding.py

"""生活账户绑定类别标签 / 底栏账户引用聚合（对齐 ``@homeos/shared/setup`` 的 account-binding-categories-util 段；原 ``setup/account-binding-categories.util.ts`` 已并入 ``packages/shared/src/domain/setup/index.ts``）。"""


from typing import Any

from ...platform.runtime.concurrency import gather_map

#: 生活账户绑定类别 → 简短中文标签映射（电网/燃气/水务/电信/联通）
ACCOUNT_BINDING_SOURCE_LABELS: dict[str, str] = {
    "grid": "电网",
    "gas": "燃气",
    "water": "水务",
    "ct": "电信",
    "cu": "联通",
}

#: 通信运营商账户类别（ct=中国电信、cu=中国联通）
COMM_ACCOUNT_BINDING_CATEGORIES: tuple[str, ...] = ("ct", "cu")

#: 能源与公用事业账户类别（grid=电网、gas=燃气、water=水务）
ENERGY_ACCOUNT_BINDING_CATEGORIES: tuple[str, ...] = ("grid", "gas", "water")


def is_comm_account_binding_category(cat: str) -> bool:
    return cat in COMM_ACCOUNT_BINDING_CATEGORIES


def resolve_account_binding_settings_route(_cat: str) -> str:
    """账户绑定缺口 / 深链 → 生活账户。"""
    return "/settings?tab=life-accounts"


def collect_footer_account_sources(items: list[Any] | None) -> list[str]:
    """底栏中启用且使用账户绑定的 source 集合。"""
    result: list[str] = []
    seen: set[str] = set()
    for item in items or []:
        if not isinstance(item, dict):
            continue
        if (
            item.get("enabled")
            and item.get("kind") != "entity"
            and str(item.get("primaryField") or "").strip()
            and item.get("source")
        ):
            source = str(item["source"])
            if source not in seen:
                seen.add(source)
                result.append(source)
    return result


def collect_required_account_binding_categories(items: list[Any] | None) -> list[str]:
    """完整性检查：能源 Widget 默认电网 + 底栏引用的账户类别。"""
    ordered = ["grid"]
    for src in collect_footer_account_sources(items):
        if src not in ordered:
            ordered.append(src)
    return ordered


def format_account_binding_label(cat: str) -> str:
    return ACCOUNT_BINDING_SOURCE_LABELS.get(cat, cat)


__all__ = [
    "ACCOUNT_BINDING_SOURCE_LABELS",
    "COMM_ACCOUNT_BINDING_CATEGORIES",
    "ENERGY_ACCOUNT_BINDING_CATEGORIES",
    "collect_footer_account_sources",
    "collect_required_account_binding_categories",
    "format_account_binding_label",
    "is_comm_account_binding_category",
    "resolve_account_binding_settings_route",
]

# energy_config.py

"""跨端最小能源配置契约（对齐 ``@homeos/shared/setup`` 的 energy-config-util 段；原 ``setup/energy-config.util.ts`` 已并入 ``packages/shared/src/domain/setup/index.ts``）。

convention / entity / multi 三模式；用于判断能源账户类别是否已配置。
"""



MODE_CONVENTION = "convention"
MODE_ENTITY = "entity"
MODE_MULTI = "multi"


def create_default_energy_source() -> dict[str, Any]:
    return {"mode": MODE_CONVENTION, "account": "", "entityId": "", "entityMap": {}}


def get_first_account(raw: Any) -> str:
    """从户号字符串（可能逗号拼接多个）中取第一个非空户号。"""
    if not raw:
        return ""
    return str(raw).split(",")[0].strip()


def _first_configured_account_number(cfg: dict[str, Any]) -> str:
    entries = cfg.get("accountEntries")
    if isinstance(entries, list):
        for entry in entries:
            number = str((entry or {}).get("number") or "").strip() if isinstance(entry, dict) else ""
            if number:
                return number
    return get_first_account(cfg.get("account"))


def normalize_energy_source(
    stats_sensors: dict[str, Any] | None, cat: str
) -> dict[str, Any]:
    """从 ``statsSensors.energySources`` 解析类别配置（setup 最小契约）。"""
    stats = stats_sensors or {}
    sources = stats.get("energySources")
    raw = sources.get(cat) if isinstance(sources, dict) else None
    base: dict[str, Any] = {**create_default_energy_source(), **(raw if isinstance(raw, dict) else {})}
    if base.get("mode") == MODE_CONVENTION:
        base = {**base, "account": str(base.get("account") or "").strip()}
    return base


def has_energy_config(cat: str, stats_sensors: dict[str, Any] | None) -> bool:
    """类别是否已配置（convention / entity / multi 三模式）。"""
    cfg = normalize_energy_source(stats_sensors, cat)
    mode = cfg.get("mode")
    if mode == MODE_CONVENTION:
        return bool(_first_configured_account_number(cfg))
    if mode == MODE_ENTITY:
        rows = cfg.get("accountEntities")
        if isinstance(rows, list) and any(
            str((r or {}).get("entityId") or "").strip() for r in rows if isinstance(r, dict)
        ):
            return True
        return bool(str(cfg.get("entityId") or "").strip())
    if mode == MODE_MULTI:
        rows = cfg.get("multiAccounts")
        if isinstance(rows, list):
            for row in rows:
                if not isinstance(row, dict):
                    continue
                if str(row.get("entityId") or "").strip():
                    return True
                entity_map = row.get("entityMap")
                if isinstance(entity_map, dict) and any(
                    str(v or "").strip() for v in entity_map.values()
                ):
                    return True
        entity_map = cfg.get("entityMap")
        return isinstance(entity_map, dict) and any(
            str(v or "").strip() for v in entity_map.values()
        )
    return False


__all__ = [
    "MODE_CONVENTION",
    "MODE_ENTITY",
    "MODE_MULTI",
    "create_default_energy_source",
    "get_first_account",
    "has_energy_config",
    "normalize_energy_source",
]

# hazard_config.py

"""危险传感器（烟感 / 燃气 / 水浸）绑定解析与安防告警消息构造。

对齐 ``@homeos/shared/setup`` 的 hazard-config-util 段（原 ``setup/hazard-config.util.ts`` 已并入 ``packages/shared/src/domain/setup/index.ts``）：
- 仅识别复数数组字段（hazardSmokeEntityIds / hazardGasEntityIds / hazardLeakEntityIds）；
- 关阀 / 排风字段为单值或逗号分隔字符串，由本模块归一化为数组。
"""


import re
from typing import Literal

from ..security.alerts.messages import format_security_alarm_message  # pyright: ignore[reportUnusedImport]

HazardSensorKind = Literal["smoke", "gas", "leak"]

HAZARD_BINDING_FIELDS: tuple[tuple[HazardSensorKind, str], ...] = (
    ("smoke", "hazardSmokeEntityIds"),
    ("gas", "hazardGasEntityIds"),
    ("leak", "hazardLeakEntityIds"),
)

_SPLIT_RE = re.compile(r"[,;\s]+")


def parse_hazard_entity_id_list(ha_config: dict[str, Any] | None, plural_key: str) -> list[str]:
    """从 haConfig 中解析指定复数数组字段为去空 trim 后的 entityId 列表。"""
    ha = ha_config or {}
    raw = ha.get(plural_key)
    if not isinstance(raw, list):
        return []
    return [str(item if item is not None else "").strip() for item in raw if str(item or "").strip()]


def collect_hazard_binding_summary(ha_config: dict[str, Any] | None) -> dict[str, list[str]]:
    """汇总三类危险传感器的绑定实体（烟/燃气/水浸）。"""
    summary: dict[str, list[str]] = {"smoke": [], "gas": [], "leak": []}
    for kind, plural in HAZARD_BINDING_FIELDS:
        summary[kind] = parse_hazard_entity_id_list(ha_config, plural)
    return summary


def build_hazard_binding_map(ha_config: dict[str, Any] | None) -> dict[str, str]:
    """构建 entityId → 绑定类别（烟/燃气/水浸）的快速查找表。"""
    mapping: dict[str, str] = {}
    summary = collect_hazard_binding_summary(ha_config)
    for kind in ("smoke", "gas", "leak"):
        for entity_id in summary[kind]:
            mapping[entity_id] = kind
    return mapping


def has_any_hazard_sensor_binding(ha_config: dict[str, Any] | None) -> bool:
    summary = collect_hazard_binding_summary(ha_config)
    return bool(summary["smoke"] or summary["gas"] or summary["leak"])


def format_hazard_binding_summary_text(ha_config: dict[str, Any] | None) -> str:
    """格式化为一行中文摘要（如「烟感 3、燃气 2」）。"""
    summary = collect_hazard_binding_summary(ha_config)
    parts: list[str] = []
    if summary["smoke"]:
        parts.append(f"烟感 {len(summary['smoke'])}")
    if summary["gas"]:
        parts.append(f"燃气 {len(summary['gas'])}")
    if summary["leak"]:
        parts.append(f"水浸 {len(summary['leak'])}")
    return "、".join(parts)


def detect_hazard_binding_conflicts(ha_config: dict[str, Any] | None) -> list[dict[str, Any]]:
    """检测同一实体被绑定到多个危险传感器类别的配置冲突。"""
    summary = collect_hazard_binding_summary(ha_config)
    kind_by_entity: dict[str, list[str]] = {}
    for kind in ("smoke", "gas", "leak"):
        for entity_id in summary[kind]:
            kind_by_entity.setdefault(entity_id, []).append(kind)
    return [
        {"entityId": entity_id, "kinds": kinds}
        for entity_id, kinds in kind_by_entity.items()
        if len(kinds) > 1
    ]


def collect_hazard_watched_entity_ids(ha_config: dict[str, Any] | None) -> list[str]:
    """收集安防页需实时订阅的 HA 实体 ID（传感器 + 关阀 + 排风，去重）。"""
    ha = ha_config or {}
    ids: list[str] = []
    seen: set[str] = set()

    def _add(value: str) -> None:
        if value and value not in seen:
            seen.add(value)
            ids.append(value)

    summary = collect_hazard_binding_summary(ha)
    for key in ("smoke", "gas", "leak"):
        for entity_id in summary[key]:
            _add(entity_id)
    _add(str(ha.get("hazardGasValveEntityId") or "").strip())
    _add(str(ha.get("hazardWaterValveEntityId") or "").strip())
    for fan in _SPLIT_RE.split(str(ha.get("hazardExhaustFanEntityIds") or "")):
        _add(fan.strip())
    return ids


def summarize_hazard_action_failures(results: list[dict[str, Any]] | None) -> list[str]:
    """汇总联动动作执行结果，返回失败项的人类可读描述列表。"""
    out: list[str] = []
    for item in results or []:
        if not isinstance(item, dict) or item.get("ok"):
            continue
        action = "关阀" if item.get("action") == "close_valve" else "排风"
        out.append(f"{item.get('target')}({action})")
    return out


__all__ = [
    "HAZARD_BINDING_FIELDS",
    "HazardSensorKind",
    "build_hazard_binding_map",
    "collect_hazard_binding_summary",
    "collect_hazard_watched_entity_ids",
    "detect_hazard_binding_conflicts",
    "format_hazard_binding_summary_text",
    "format_security_alarm_message",
    "has_any_hazard_sensor_binding",
    "parse_hazard_entity_id_list",
    "summarize_hazard_action_failures",
]

# bindings_gaps.py

"""首装绑定缺口检测与子域归类（对齐 ``@homeos/shared/setup`` 的 bindings-gaps-util 段；原 ``setup/bindings-gaps.util.ts`` 已并入 ``packages/shared/src/domain/setup/index.ts``）。

汇总各类绑定缺口项（天气 / 摄像头 / 门铃 / 危险传感器 / 燃气与漏水关阀 / 环境房间 /
紧急场景 / 能源账户等），并提供缺口 id → 子域归类与子域过滤。
"""





def resolve_binding_gap_section(gap_id: str) -> str:
    """按缺口 id 解析归属子域（不改检测语义，仅供展示过滤）。"""
    gid = str(gap_id or "").strip()
    if gid == "weather":
        return "weather"
    if gid == "cameras":
        return "cameras"
    if gid == "env" or gid.startswith("energy-"):
        return "external"
    if gid in ("doorbell", "hazard") or gid.startswith("hazard-"):
        return "security"
    return "external"


def has_camera_binding(cameras: Any) -> bool:
    """判断安防摄像头绑定是否至少有一路有效。

    ``securityCameras`` 的项为 ``{entityId, go2rtcUrl?}``：只填 go2rtc 局域网地址也算已绑定。
    """
    if not isinstance(cameras, list):
        return False
    for cam in cameras:
        if isinstance(cam, dict):
            if str(cam.get("entityId") or "").strip() or str(cam.get("go2rtcUrl") or "").strip():
                return True
    return False


def filter_binding_gaps_by_section(
    gaps: list[dict[str, Any]], section: str
) -> list[dict[str, Any]]:
    """过滤某子域缺口；section=overview 返回全量。"""
    if section == "overview":
        return list(gaps)
    return [gap for gap in gaps if resolve_binding_gap_section(gap["id"]) == section]


def _append_weather_and_energy_gaps(
    gaps: list[dict[str, Any]],
    *,
    pick,
    input_config: dict[str, Any],
    stats: dict[str, Any],
) -> None:
    """天气实体与能源账户缺口。"""
    if not pick("weatherEntityId"):
        gaps.append(
            {
                "id": "weather",
                "label": "天气实体",
                "route": "/settings?tab=bindings&section=weather",
                "severity": "warn",
            }
        )

    format_energy_label = input_config.get("formatEnergyLabel") or format_account_binding_label
    check_energy = input_config.get("hasEnergyConfig") or (
        lambda category: has_energy_config(category, stats)
    )
    categories = input_config.get("requiredAccountCategories")
    if not isinstance(categories, list):
        categories = collect_required_account_binding_categories(
            input_config.get("dashboardFooterItems")
        )
    for category in categories:
        if not check_energy(category):
            gaps.append(
                {
                    "id": f"energy-{category}",
                    "label": f"{format_energy_label(category)}账户",
                    "route": resolve_account_binding_settings_route(category),
                    "severity": "info",
                }
            )


def _append_camera_doorbell_gaps(
    gaps: list[dict[str, Any]], *, ha_config: dict[str, Any], pick
) -> None:
    """摄像头与门铃缺口。"""
    cameras = ha_config.get("securityCameras")
    if not has_camera_binding(cameras) and not pick("securityCamera"):
        gaps.append(
            {
                "id": "cameras",
                "label": "安防摄像头",
                "route": "/settings?tab=bindings&section=cameras",
                "severity": "info",
            }
        )

    doorbells = ha_config.get("doorbells")
    has_doorbell = isinstance(doorbells, list) and any(
        str((doorbell or {}).get("triggerEntityId") or "").strip()
        for doorbell in doorbells
        if isinstance(doorbell, dict)
    )
    if not has_doorbell:
        gaps.append(
            {
                "id": "doorbell",
                "label": "门铃触发实体",
                "route": "/settings?tab=bindings&section=security",
                "severity": "warn",
            }
        )


def _append_hazard_gaps(
    gaps: list[dict[str, Any]], *, ha_config: dict[str, Any], pick
) -> None:
    """危险传感器、关阀、冲突与紧急场景缺口。"""
    if not has_any_hazard_sensor_binding(ha_config):
        gaps.append(
            {
                "id": "hazard",
                "label": "危险传感器（烟/气/水浸）",
                "route": "/settings?tab=bindings&section=security",
                "severity": "warn",
            }
        )

    has_smoke_or_gas = bool(
        parse_hazard_entity_id_list(ha_config, "hazardSmokeEntityIds")
        or parse_hazard_entity_id_list(ha_config, "hazardGasEntityIds")
    )
    has_leak = bool(parse_hazard_entity_id_list(ha_config, "hazardLeakEntityIds"))
    if has_smoke_or_gas and not pick("hazardGasValveEntityId"):
        gaps.append(
            {
                "id": "hazard-gas-valve",
                "label": "燃气紧急关阀实体",
                "route": "/settings?tab=bindings&section=security",
                "severity": "info",
            }
        )
    if has_leak and not pick("hazardWaterValveEntityId"):
        gaps.append(
            {
                "id": "hazard-water-valve",
                "label": "漏水紧急关阀实体",
                "route": "/settings?tab=bindings&section=security",
                "severity": "info",
            }
        )

    if detect_hazard_binding_conflicts(ha_config):
        gaps.append(
            {
                "id": "hazard-conflict",
                "label": "危险传感器绑定冲突",
                "route": "/settings?tab=bindings&section=security",
                "severity": "warn",
            }
        )


def _append_env_sensor_gaps(
    gaps: list[dict[str, Any]], *, input_config: dict[str, Any]
) -> None:
    """环境传感器房间缺口。"""
    env_sensor_map_raw = input_config.get("envSensorMap")
    env_map: dict[str, Any] = env_sensor_map_raw if isinstance(env_sensor_map_raw, dict) else {}
    env_rooms = 0
    for room_entry in env_map.values():
        if not isinstance(room_entry, dict) or room_entry.get("_hidden"):
            continue
        if str(room_entry.get("temperature") or "").strip() or str(
            room_entry.get("humidity") or ""
        ).strip():
            env_rooms += 1
    if env_rooms < 1:
        gaps.append(
            {
                "id": "env",
                "label": "环境传感器房间",
                "route": "/settings?tab=env-health",
                "severity": "info",
            }
        )


def _append_hazard_scene_gap(
    gaps: list[dict[str, Any]], *, ha_config: dict[str, Any], pick
) -> None:
    if not pick("hazardEmergencySceneId") and has_any_hazard_sensor_binding(ha_config):
        gaps.append(
            {
                "id": "hazard-scene",
                "label": "紧急场景 ID",
                "route": "/settings?tab=bindings&section=security",
                "severity": "info",
            }
        )


def collect_binding_gaps(input_data: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    """检测当前配置下的各类首装绑定缺口。"""
    input_config = input_data or {}
    gaps: list[dict[str, Any]] = []
    # 一律「先绑定再收窄」：写成 `x.get(K) if isinstance(x.get(K), dict) else {}` 时，静态分析给出的是 `Any | dict | None`，于是下面每个把 ha_config / stats 传下去的调用都被判成类型不匹配（6 条噪声），而 `x.get(K)` 还要读两遍。
    ha_config_raw = input_config.get("haConfig")
    ha_config: dict[str, Any] = ha_config_raw if isinstance(ha_config_raw, dict) else {}
    stats_raw = input_config.get("statsSensors")
    stats: dict[str, Any] = stats_raw if isinstance(stats_raw, dict) else {}

    def pick(key: str) -> str:
        return str(ha_config.get(key) or "").strip()

    _append_weather_and_energy_gaps(gaps, pick=pick, input_config=input_config, stats=stats)
    _append_camera_doorbell_gaps(gaps, ha_config=ha_config, pick=pick)
    _append_hazard_gaps(gaps, ha_config=ha_config, pick=pick)
    _append_env_sensor_gaps(gaps, input_config=input_config)
    _append_hazard_scene_gap(gaps, ha_config=ha_config, pick=pick)

    return gaps


__all__ = [
    "collect_binding_gaps",
    "filter_binding_gaps_by_section",
    "resolve_binding_gap_section",
]

# wizard.py

"""首装向导服务（对齐 ``modules/system/setup/wizard.service.ts``）。

- ``get_status``：各步骤完成度（connection / security / energy / environment / dashboard / complete）
- ``validate_entities``：批量校验 entity（state-store 未命中再查 HA 实时状态）
- ``complete_wizard``：完成向导（幂等）
- ``reduce_security_sensitivity``：误报反馈时延长传感器告警冷却
- ``get_post_setup_checklist``：首装后引导任务清单（户型图 / 常用设备 / 语音）
- ``get_binding_gaps`` / ``get_config_health_score``：集成绑定缺口与配置健康评分
"""


import asyncio
import logging
import time
from collections.abc import Callable
from datetime import UTC, datetime

from sqlalchemy import func, select

from ..studio.studio3d.projects.schema import Project
from ...platform.contracts.energy_meter import (
    describe_energy_entity,
    describe_meter_scope,
    normalize_meter_scope,
    suggest_meter_scope,
)
from ...platform.database.exec import run_db
from ...platform.database.json_field import object_field, read_json_object
from ...platform.database.models import ProjectConfig, SecurityEvent
from ...platform.http.errors import api_error, bad_request

logger = logging.getLogger("homeos.setup.wizard")

#: 环境步骤达标所需的最少已绑定房间数（与前端 useSetupWizardEnvStep 口径一致）
ENV_ROOM_MIN = 3
#: 计入「房间已绑定」的环境传感器字段（与前端 SENSOR_KEYS 一致，含 tvoc）
ENV_SENSOR_KEYS = ("temperature", "humidity", "pm25", "co2", "tvoc")

#: 首装后引导任务清单项 ID
CHECKLIST_ITEM_IDS = ("studio3d", "favorites", "voice")

#: 配置健康评分缓存 TTL（毫秒）
HEALTH_CACHE_TTL_MS = 60_000
#: 引导清单短缓存 TTL（毫秒）
CHECKLIST_CACHE_TTL_MS = 15_000


def _grain_source(grain: str, scope: str, scope_direct: list[str], day_id: str, month_id: str) -> str:
    """某一粒度由谁提供：``meter`` 主表直接读、``aux`` 佐证表直接读、``derived`` 只能差分。

    优先级固定为「主表口径 → 佐证表 → 差分」，与 ``_SCOPE_DIRECT_GRAINS`` 保持同一份规则；
    新增口径时只改那张表，这里不需要再判断 ``scope == "..."``。
    """
    if grain in scope_direct:
        return "meter"
    if grain == "day" and day_id:
        return "aux"
    if grain == "month" and month_id:
        return "aux"
    return "derived"


def _remember_energy_entity(
    entity_id: str,
    attributes: Any,
    entities: dict[str, dict[str, Any]],
    friendly_names: dict[str, str],
) -> None:
    """把单实体的能源类型与友好名记进校验结果（attributes 可能缺失/脏类型）。"""
    resolved = attributes if isinstance(attributes, dict) else None
    entities[entity_id] = describe_energy_entity(resolved)
    name = (resolved or {}).get("friendly_name")
    if isinstance(name, str) and name.strip():
        friendly_names[entity_id] = name.strip()


class SetupWizardService:
    def __init__(
        self,
        app_config: Any,
        session_factory: Callable[[], Any],
        ha_connector: Any,
        state_store: Any,
    ) -> None:
        self._app_config = app_config
        self._session_factory = session_factory
        self._ha_connector = ha_connector
        self._state_store = state_store
        self._health_cache: dict[str, Any] | None = None
        self._checklist_cache: dict[str, Any] | None = None

    # 内部工具
    def resolve_active_project_id(self) -> str:
        profiles = self._app_config.get("profiles") or {}
        return str(profiles.get("activeProfileId") or "").strip() or "default"

    def _get_project_layout(self) -> dict[str, Any] | None:
        try:
            with self._session_factory() as session:
                row = session.execute(
                    select(ProjectConfig).where(ProjectConfig.project_id == self.resolve_active_project_id())
                ).scalar_one_or_none()
            if row is None or not row.layout:
                return None
            return read_json_object(row.layout, {})
        except Exception as err:
            logger.debug("读取项目布局失败: %s", err)
            return None

    def get_ha_config_snapshot(self) -> dict[str, Any]:
        layout = self._get_project_layout() or {}
        ha_config = layout.get("haConfig")
        return ha_config if isinstance(ha_config, dict) else {}

    @staticmethod
    def _ha_config_from_layout(layout: dict[str, Any] | None) -> dict[str, Any]:
        if not isinstance(layout, dict):
            return {}
        ha_config = layout.get("haConfig")
        return ha_config if isinstance(ha_config, dict) else {}

    @staticmethod
    def _configured_doorbell_count_in_layout(layout: dict[str, Any] | None) -> int:
        ha = SetupWizardService._ha_config_from_layout(layout)
        doorbells = ha.get("doorbells")
        if not isinstance(doorbells, list):
            return 0
        return sum(1 for item in doorbells if isinstance(item, dict) and str(item.get("triggerEntityId") or "").strip())

    @staticmethod
    def _configured_motion_sensor_in_layout(layout: dict[str, Any] | None) -> bool:
        ha = SetupWizardService._ha_config_from_layout(layout)
        return bool(str(ha.get("motionSensorEntityId") or "").strip())

    def _get_configured_doorbell_count(self, layout: dict[str, Any] | None = None) -> int:
        if layout is None:
            layout = self.get_ha_config_snapshot()
            ha = layout if isinstance(layout, dict) else {}
            doorbells = ha.get("doorbells")
            if not isinstance(doorbells, list):
                return 0
            return sum(
                1
                for item in doorbells
                if isinstance(item, dict) and str(item.get("triggerEntityId") or "").strip()
            )
        return self._configured_doorbell_count_in_layout(layout)

    def _get_configured_motion_sensor(self, layout: dict[str, Any] | None = None) -> bool:
        if layout is None:
            return bool(str(self.get_ha_config_snapshot().get("motionSensorEntityId") or "").strip())
        return self._configured_motion_sensor_in_layout(layout)

    def _load_status_inputs(self) -> tuple[dict[str, Any] | None, bool]:
        """一次线程任务读取布局与 3D 项目存在性，避免重复查询同一张表。"""
        layout = self._get_project_layout()
        has_studio_project = self._has_studio_project()
        return layout, has_studio_project

    @staticmethod
    def _count_favorite_entities(layout: dict[str, Any] | None) -> int:
        favorites = (layout or {}).get("favoriteEntities")
        if not isinstance(favorites, dict):
            return 0
        total = 0
        for ids in favorites.values():
            if isinstance(ids, list):
                total += sum(1 for item in ids if item)
        return total

    def _has_studio_project(self) -> bool:
        """是否已存在 3D 户型项目（旧 2D 楼层底图判定已退役）。"""
        try:
            with self._session_factory() as session:
                return bool(session.scalar(select(func.count()).select_from(Project)))
        except Exception:
            logger.debug("_has_studio_project 忽略异常", exc_info=True)
            return False

    @staticmethod
    def _count_env_rooms(env_map: Any) -> int:
        if not isinstance(env_map, dict):
            return 0
        count = 0
        for entry in env_map.values():
            if not isinstance(entry, dict) or entry.get("_hidden"):
                continue
            if any(str(entry.get(key) or "").strip() for key in ENV_SENSOR_KEYS):
                count += 1
        return count

    # 向导状态
    async def get_status(self) -> dict[str, Any]:
        ha_status = await self._ha_connector.get_status()
        entity_count = self._state_store.get_count()
        energy = self._app_config.get("energy") or {}
        env_map = self._app_config.get("envSensorMap")
        layout, has_studio_project = await asyncio.to_thread(self._load_status_inputs)
        doorbell_count = self._configured_doorbell_count_in_layout(layout)
        motion_configured = self._configured_motion_sensor_in_layout(layout)
        env_room_count = self._count_env_rooms(env_map)

        favorite_count = self._count_favorite_entities(layout)
        dashboard_done = has_studio_project or favorite_count >= 1

        connection_done = bool(ha_status.get("connected")) and entity_count > 0
        energy_done = bool(str(energy.get("meterEntityId") or "").strip())

        steps = {
            "connection": {
                "done": connection_done,
                "hint": None if connection_done else "请确认 HA 地址与 Token，并保持 HA 在线",
            },
            "security": {
                "done": doorbell_count > 0 or motion_configured,
                "hint": "至少配置一路门铃触发实体或移动传感器",
            },
            "energy": {
                "done": energy_done,
                "hint": "请绑定主电表，并选择它的清零口径（终身/年/月/日累计）",
            },
            "environment": {
                "done": env_room_count >= ENV_ROOM_MIN,
                "hint": f"在 HA 配置区域后，至少为 {ENV_ROOM_MIN} 个区域绑定环境传感器",
            },
            "dashboard": {
                "done": dashboard_done,
                "hint": (None if dashboard_done else "可选：绘制 3D 户型图，或在常用设备中收藏至少 1 个实体"),
            },
            "complete": {
                "done": bool(energy.get("learningStartedAt")),
                "hint": "完成向导以启用能源学习期",
            },
        }
        # 未完成步骤不返回 hint=None 的冗余字段（Nest 侧 undefined 会被 JSON 丢弃）
        for step in steps.values():
            if step["hint"] is None:
                del step["hint"]

        completed = sum(1 for step in steps.values() if step["done"])
        circuit_ids = energy.get("circuitEntityIds")
        circuit_ids = circuit_ids if isinstance(circuit_ids, list) else []
        retention = self._app_config.get("retention") or {}
        return {
            "steps": steps,
            "progress": round(completed / len(steps) * 100),
            "ha": {"connected": bool(ha_status.get("connected")), "entityCount": entity_count},
            "retentionDays": retention.get("eventLog") if retention.get("eventLog") is not None else 7,
            "circuitCount": sum(1 for cid in circuit_ids if str(cid or "").strip()),
            "learningPeriodDays": energy.get("learningPeriodDays", 7),
            "learningStartedAt": energy.get("learningStartedAt") or None,
            "energy": self._build_energy_binding_status(energy),
        }

    def _build_energy_binding_status(self, energy: dict[str, Any]) -> dict[str, Any]:
        """能源绑定现状：口径、覆盖的粒度与缺什么。

        只绑一个「累计电量」并不等于三档曲线都有数：日/月/年哪一档能直接读表，
        取决于该表的清零周期；没有的粒度要么靠差分（可能因离线丢读数），
        要么根本算不出来。这里把结论算好，前端只负责展示，不再各自猜规则。
        """
        meter_id = str(energy.get("meterEntityId") or "").strip()
        scope = normalize_meter_scope(energy.get("meterScope"))
        scope_info = describe_meter_scope(scope)
        scope_direct = scope_info["directGrains"]
        direct = set(scope_direct)
        month_id = str(energy.get("monthMeterEntityId") or "").strip()
        day_id = str(energy.get("dayMeterEntityId") or "").strip()
        power_id = str(energy.get("mainPowerEntityId") or "").strip()
        circuit_ids = [str(cid).strip() for cid in (energy.get("circuitEntityIds") or []) if str(cid or "").strip()]
        # 佐证口径同样能「直接读表」：绑了日累计表，当日用量就不必靠差分。「哪些粒度能直接读」的规则只在 client_power.energy_meter 里写一份（_SCOPE_DIRECT_GRAINS），这里只做「主表 ∪ 佐证表」的合并，不再按 scope 分支判断。
        if day_id:
            direct.add("day")
        if month_id:
            direct.add("month")
        grains = {
            grain: {
                "available": grain in direct,
                "source": _grain_source(grain, scope, scope_direct, day_id, month_id),
            }
            for grain in ("day", "month", "year")
        }
        # 缺粒度时的具体建议：优先补最细的日累计，其次月累计。
        advice: str | None = None
        if meter_id:
            if not grains["day"]["available"]:
                advice = "尚未绑定日累计表：今日用量靠读数差分，跨零点离线会缺当天数据"
            elif not grains["month"]["available"]:
                advice = "月总量由日行求和，若想要账单级精度可补绑月累计表"
        return {
            "meterEntityId": meter_id,
            "meterScope": scope,
            "scopeResetLabel": scope_info["resetLabel"],
            "directGrains": sorted(direct),
            "grains": grains,
            "mainPowerEntityId": power_id,
            "monthMeterEntityId": month_id,
            "dayMeterEntityId": day_id,
            "circuitCount": len(circuit_ids),
            "hasRealtimePower": bool(power_id),
            "advice": advice,
        }

    @staticmethod
    def suggest_energy_scope(entity_ids: list[str], names: dict[str, str] | None = None) -> dict[str, str]:
        """按 entity_id + friendly_name 猜口径，供向导在用户选完电表后预填（可手动改）。"""
        resolved_names = names or {}
        out: dict[str, str] = {}
        for raw in entity_ids or []:
            eid = str(raw or "").strip()
            if eid:
                out[eid] = suggest_meter_scope(eid, resolved_names.get(eid))
        return out

    async def validate_entities(self, entity_ids: list[str]) -> dict[str, Any]:
        """批量校验 entity_id 是否可用，并返回能源类型（energy / power / other）。

        ``entities`` 里的类型依据 state-store / HA 实时状态的 ``attributes`` 判定，
        state-store 未命中时才去 HA 取一次；取不到 attributes 的实体归为 ``other``，
        不在这里直接拒绝 —— 让前端把「绑定到哪个槽位」的语义错误显式提示给用户。
        """
        missing: list[str] = []
        entities: dict[str, dict[str, Any]] = {}
        friendly_names: dict[str, str] = {}
        need_ha: list[str] = []
        for raw in entity_ids or []:
            eid = str(raw or "").strip()
            if not eid:
                continue
            state = self._state_store.get(eid)
            if state:
                _remember_energy_entity(eid, state.get("attributes"), entities, friendly_names)
            else:
                need_ha.append(eid)
        need_ha = list(dict.fromkeys(need_ha))

        async def fetch_one(eid: str, _index: int) -> dict[str, Any] | None:
            return await self._fetch_live_entity(eid)

        live_rows = await gather_map(need_ha, fetch_one, limit=8, return_exceptions=True)
        for eid, live in zip(need_ha, live_rows, strict=False):
            if not isinstance(live, dict):
                missing.append(eid)
            else:
                _remember_energy_entity(eid, live.get("attributes"), entities, friendly_names)
        # 口径建议按 entity_id + friendly_name 关键词猜（「日/月/年/累计」），猜错用户也能手动改，但省掉让普通用户理解「清零周期」的成本。
        hints = self.suggest_energy_scope(list(entities), friendly_names)
        for eid, info in entities.items():
            info["suggestedScope"] = hints.get(eid, "total")
        return {
            "valid": list(entities),
            "missing": missing,
            "allOk": not missing,
            "entities": entities,
        }

    async def _fetch_live_entity(self, entity_id: str) -> dict[str, Any] | None:
        """回源 HA 取单实体状态；不可达或状态为空时返回 None（由调用方记为缺失）。"""
        try:
            live = await self._ha_connector.fetch_entity_state(entity_id)
        except Exception as error:  # HA 单实体失败不该让整批校验报错
            logger.debug("能源实体回源失败 %s: %s", entity_id, error)
            return None
        return live if isinstance(live, dict) and live.get("entity_id") else None

    async def complete_wizard(self, opts: dict[str, Any] | None = None) -> dict[str, Any]:
        """完成首装向导（幂等）。"""
        status = await self.get_status()
        # 与前端一致：安防 / 户型收藏可稍后补齐，不阻断完成向导
        required = ("connection", "energy", "environment")
        pending = [step for step in required if not status["steps"].get(step, {}).get("done")]
        if pending:
            bad_request(api_error("SETUP_WIZARD_STEPS_PENDING", "、".join(pending)))
        energy = self._app_config.get("energy") or {}
        days = (opts or {}).get("learningPeriodDays")
        if days is None:
            days = energy.get("learningPeriodDays", 7)
        # 幂等：已完成则保留首次 learningStartedAt，避免重复调用重置能源学习期
        update: dict[str, Any] = {"learningPeriodDays": days}
        if not energy.get("learningStartedAt"):
            update["learningStartedAt"] = datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        self._app_config.update({"energy": update})
        return {"success": True, "learningPeriodDays": days}

    async def reduce_security_sensitivity(self, opts: dict[str, Any] | None = None) -> dict[str, Any]:
        """降低安防传感器告警灵敏度（误报反馈时调用）。"""
        options = opts or {}
        sec = self._app_config.get("security") or {}
        next_value = min(600, int(sec.get("sensorAlertCooldownSec") or 60) + 120)
        self._app_config.update({"security": {"sensorAlertCooldownSec": next_value}})

        if options.get("recordFeedback"):
            source = options.get("source") or "unknown"
            detail = f"用户误报反馈，冷却延长至 {next_value}s（来源: {source}）"
            try:
                await run_db(self._record_false_alarm_feedback, detail)
            except Exception as err:
                logger.warning("写入误报反馈事件失败: %s", err)

        return {"sensorAlertCooldownSec": next_value}

    def _record_false_alarm_feedback(self, detail: str) -> None:
        with self._session_factory() as session, session.begin():
            session.add(
                SecurityEvent(
                    type="false_alarm_feedback",
                    mode="disarmed",
                    detail=detail,
                    zones="[]",
                )
            )

    # 首装后引导清单
    async def get_post_setup_checklist(self) -> dict[str, Any]:
        now = time.monotonic() * 1000
        if self._checklist_cache and now - self._checklist_cache["at"] < CHECKLIST_CACHE_TTL_MS:
            return self._checklist_cache["data"]
        data = await self._build_post_setup_checklist()
        self._checklist_cache = {"at": now, "data": data}
        return data

    async def _build_post_setup_checklist(
        self,
        layout: dict[str, Any] | None = None,
        status: dict[str, Any] | None = None,
        *,
        has_studio_project: bool | None = None,
    ) -> dict[str, Any]:
        voice = self._app_config.get("voice") or {}
        external = self._app_config.get("external") or {}
        other = self._app_config.get("other") or {}
        if layout is None or has_studio_project is None:
            loaded_layout, loaded_studio = await asyncio.to_thread(self._load_status_inputs)
            if layout is None:
                layout = loaded_layout
            if has_studio_project is None:
                has_studio_project = loaded_studio
        favorite_count = self._count_favorite_entities(layout)
        tts_ids = external.get("ttsMediaPlayerIds")
        voice_ready = bool(
            (isinstance(tts_ids, list) and any(str(item or "").strip() for item in tts_ids))
            or voice.get("dailyAdvisorSpeak")
        )

        items = [
            {
                "id": "studio3d",
                "label": "绘制 3D 户型图",
                "done": has_studio_project,
                "hint": "设置 → 布局 → 3D 户型图绘制",
                "route": "/settings?tab=layout",
            },
            {
                "id": "favorites",
                "label": "配置 3 个常用设备",
                "done": favorite_count >= 3,
                "hint": f"已配置 {favorite_count}/3 个",
                "route": "/settings?tab=favorites",
            },
            {
                "id": "voice",
                "label": "测试语音播报",
                "done": voice_ready,
                "hint": "设置 → 语音 → 播报输出",
                "route": "/settings?tab=voice&section=output",
            },
        ]

        completed = sum(1 for item in items if item["done"])
        dismissed = bool(other.get("setupChecklistDismissedAt"))
        if status is not None:
            wizard_complete = bool(status["steps"]["complete"]["done"])
        else:
            energy = self._app_config.get("energy") or {}
            wizard_complete = bool(energy.get("learningStartedAt"))

        return {
            "items": items,
            "completed": completed,
            "total": len(items),
            "dismissed": dismissed,
            "dismissedAt": other.get("setupChecklistDismissedAt") or None,
            # 仅在向导完成 + 未 dismissed + 还有未完成项时显示
            "visible": wizard_complete and not dismissed and completed < len(items),
        }

    async def dismiss_post_setup_checklist(self) -> dict[str, Any]:
        at = datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        self._app_config.update({"other": {"setupChecklistDismissedAt": at}})
        self._checklist_cache = None
        return {"dismissedAt": at}

    # 绑定缺口 / 健康评分
    async def get_binding_gaps(self) -> dict[str, Any]:
        layout = await asyncio.to_thread(self._get_project_layout) or {}
        ha_config = object_field(layout, "haConfig")
        stats = object_field(layout, "statsSensors")
        env_map = self._app_config.get("envSensorMap")
        footer = layout.get("dashboardFooter")
        footer_items = footer.get("items") if isinstance(footer, dict) else None
        gaps = collect_binding_gaps(
            {
                "haConfig": ha_config,
                "statsSensors": stats,
                # envSensorMap 持久化在 appConfig（非 layout），与前端 useBindingsRecommend 口径一致
                "envSensorMap": env_map,
                "dashboardFooterItems": footer_items if isinstance(footer_items, list) else None,
            }
        )
        return {"gaps": gaps}

    async def get_config_health_score(self) -> dict[str, Any]:
        now = time.monotonic() * 1000
        if self._health_cache and now - self._health_cache["at"] < HEALTH_CACHE_TTL_MS:
            return self._health_cache["data"]
        data = await self._compute_config_health_score()
        self._health_cache = {"at": now, "data": data}
        return data

    async def _compute_config_health_score(self) -> dict[str, Any]:
        gaps = (await self.get_binding_gaps())["gaps"]
        score = 100
        for gap in gaps:
            score -= 8 if gap.get("severity") == "warn" else 4
        ha_ok = bool(self._ha_connector.get_status_snapshot().get("connected"))
        if not ha_ok:
            score -= 15
        score = max(0, min(100, score))
        return {
            "score": score,
            "haConnected": ha_ok,
            "bindingGapCount": len(gaps),
            "gaps": gaps,
        }


__all__ = [
    "CHECKLIST_CACHE_TTL_MS",
    "CHECKLIST_ITEM_IDS",
    "ENV_ROOM_MIN",
    "ENV_SENSOR_KEYS",
    "HEALTH_CACHE_TTL_MS",
    "SetupWizardService",
]
