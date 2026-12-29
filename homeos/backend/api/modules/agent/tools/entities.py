"""实体与设备工具族：检索 / 控制 / 灯光 / 窗帘 / 媒体 / 摄像头 / 状态 / 天气 / 日历。"""

from __future__ import annotations

import inspect
import math
import time
from typing import Any

from .high_risk_denylist import is_high_risk
from .host import (
    MEDIA_ACTION_SERVICES,
    HomeToolsHost,
    _error_message,
    _math_round,
    _or,
    _s,
    extract_domain,
    logger,
    sanitize_entity_attributes,
)
from ...devices.device_profile.climate import validate_climate_command
from ...system.device_health import device_key, is_offline_entity
from ....platform.contracts.agent_actor import AgentActor
from ....platform.database.json_field import object_field
from ....platform.home_assistant.service_catalog import agent_service_allowed
from ....platform.security.entity_access import is_entity_allowed

_OPENING_DEVICE_CLASSES = frozenset({"window", "door", "garage_door", "opening"})
#: 打开后需要补「加热模式」的形态（普通空调不在此列：用户没说模式就不该替人改）
_HEATING_KINDS = frozenset({"floor_heating", "boiler", "water_heater", "bath_heater"})


def _app_key(value: Any) -> str:
    """应用名归一（与设备画像 / 快路径同一口径）：NFKC + 去空白 + 小写。"""
    import unicodedata

    return unicodedata.normalize("NFKC", str(value or "")).replace(" ", "").strip().lower()


#: 域 → 「活跃」状态集合。值与前端 `favorites-categories.config.ts` 的 `activeStates`及 `countQuickAction*` 逐项对齐 —— 两边不一致时，快捷组角标与管家的数字会分叉（例如 `cover` 的 `opening`、`lock` 的 `unlocking`/`open`、`climate` 的 `idle`）。
_ACTIVE_STATES: dict[str, frozenset[str]] = {
    "light": frozenset({"on"}),
    "switch": frozenset({"on"}),
    "cover": frozenset({"open", "opening"}),
    "lock": frozenset({"unlocked", "unlocking", "open"}),
    "media_player": frozenset({"playing"}),
    "fan": frozenset({"on"}),
}

#: 域 → 统计字段。
_ACTIVE_COUNTERS: dict[str, str] = {
    "light": "lights_on",
    "switch": "switches_on",
    "cover": "covers_open",
    "lock": "locks_unlocked",
    "media_player": "media_playing",
    "fan": "fans_on",
}

#: 媒体传输动作 → 允许的「当前状态」集合。与参考实现 ``controlRoomMusic`` 一致：只对**已经在播放 / 暂停**的设备下手，避免「说暂停客厅音乐」时把一台待机音箱打开。
_ROOM_MEDIA_STATES: dict[str, frozenset[str]] = {
    "play": frozenset({"paused"}),
    "pause": frozenset({"playing", "buffering"}),
    "next": frozenset({"playing", "buffering"}),
    "previous": frozenset({"playing", "buffering"}),
    "stop": frozenset({"playing", "buffering", "paused"}),
}

#: 房间音乐定位时排除的媒体类型：电视 / 影片正在播放不算「音乐设备」。
_ROOM_MEDIA_VIDEO_TYPES = frozenset({"video", "movie", "tvshow", "episode", "channel"})

#: `climate` 的活跃判定独立处理：前端 `countQuickActionClimateActive` 只排除``''`` / ``off`` / ``idle``（`unavailable` / `unknown` 会落进排除项）。
_CLIMATE_INACTIVE_STATES = frozenset({"", "off", "idle", "unavailable", "unknown"})


def _as_number(value: Any) -> float | None:
    """把 HA 的 state 收敛成数字：布尔 / 非数字字符串一律返回 None。"""
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        try:
            return float(value.strip())
        except ValueError:
            return None
    return None


def _is_open_opening(state: str, attrs: Any) -> bool:
    """门窗类 binary_sensor 且处于打开态。"""
    if state != "on":
        return False
    return _s((attrs or {}).get("device_class")).lower() in _OPENING_DEVICE_CLASSES


def _count_domain_state(
    stats: dict[str, int],
    domain: str,
    state: str,
    attrs: Any,
    *,
    in_scope: bool = True,
) -> str | None:
    """按域累加计数；alarm 面板返回状态值，其它域返回 None。

    `in_scope=False` 表示该实体不在「常用设备」范围内（见 `_status_scope`），
    控制类计数跳过它 —— 快捷组角标只统计配好的那几盏灯 / 几个开关。

    离线不在这里数：它要按**设备**归组（见 ``_collect_entity_stats``），
    在这里按实体自增会得到与设备健康面板不同的数。
    """
    if in_scope:
        active = _ACTIVE_STATES.get(domain)
        if active is not None and state in active:
            stats[_ACTIVE_COUNTERS[domain]] += 1
        elif domain == "climate" and state not in _CLIMATE_INACTIVE_STATES:
            stats["climate_on"] += 1
    if domain == "binary_sensor" and _is_open_opening(state, attrs):
        stats["openings_open"] += 1
    if domain == "alarm_control_panel":
        return state or None
    return None


def _collect_climate_values(
    temperatures: list[float], humidities: list[float], domain: str, state: str, attrs: Any
) -> None:
    """温度 / 湿度取 device_class；climate 域额外读 current_temperature。"""
    value = _as_number(state)
    device_class = _s((attrs or {}).get("device_class")).lower()
    if value is not None and device_class == "temperature":
        temperatures.append(value)
    elif value is not None and device_class == "humidity":
        humidities.append(value)
    elif domain == "climate":
        current = _as_number((attrs or {}).get("current_temperature"))
        if current is not None:
            temperatures.append(current)


def _status_scope(favorite_entities: Any, domain: str) -> set[str] | None:
    """该域的统计范围，与前端 `resolveDeviceGroupEntityIds` 一致。

    - 配了 `favoriteEntities[domain]`（非空）→ **只统计这几个**，快捷组角标就是它们；
    - 没配 → 返回 ``None``，调用方按「全屋该域实体」统计。

    这一条是「管家说 4 盏灯、角标说 2 盏」的根源：角标只看用户在常用设备里挑的
    22 盏（其中 2 盏开着），管家此前数全屋所有灯。两边都按同一范围统计后，
    同一句话和同一块界面就不会出现两个数。
    """
    if not isinstance(favorite_entities, dict):
        return None
    favorites = favorite_entities.get(domain)
    if not isinstance(favorites, list):
        return None
    ids = {str(item) for item in favorites if str(item or "").strip()}
    return ids or None


def _collect_entity_stats(
    entities: list[dict[str, Any]],
    favorite_entities: Any = None,
) -> tuple[dict[str, int], list[float], list[float], str | None]:
    """遍历可见实体统计开关 / 温湿度 / 安防；返回 (stats, temperatures, humidities, alarm_state)。

    两个口径都必须与前端常用设备快捷组一致，否则同一份状态数据会给出两个数：

    1. **控制类计数**（灯 / 开关 / 窗帘 / 门锁 / 媒体 / 风扇 / 空调）只统计
       `favorite_entities[domain]` 里配好的实体；没配才退化为全屋该域。
       角标就是这么算的（`countQuickAction*`），管家也该这么算。
    2. **离线**按**设备**计（`stats["unavailable"]`），范围是
       `is_offline_entity`（域白名单 + 排除监控噪声 + unknown 不算）。
       另给按实体计的 `stats["unavailable_entities"]` 供诊断。
    """
    stats = {
        "lights_on": 0,
        "switches_on": 0,
        "covers_open": 0,
        "locks_unlocked": 0,
        "media_playing": 0,
        "fans_on": 0,
        "climate_on": 0,
        "openings_open": 0,
        "unavailable": 0,
        "unavailable_entities": 0,
    }
    scopes = {domain: _status_scope(favorite_entities, domain) for domain in _ACTIVE_COUNTERS}
    scopes["climate"] = _status_scope(favorite_entities, "climate")
    temperatures: list[float] = []
    humidities: list[float] = []
    alarm_state: str | None = None
    offline_devices: set[str] = set()
    for entity in entities:
        entity_id = str(entity.get("entity_id") or "")
        domain = entity_id.split(".", 1)[0]
        state = _s(entity.get("state")).lower()
        attrs = object_field(entity, "attributes")
        if is_offline_entity(entity_id, state):
            stats["unavailable_entities"] += 1
            offline_devices.add(device_key(entity_id, attrs))
        scope = scopes.get(domain)
        alarm = _count_domain_state(stats, domain, state, attrs, in_scope=scope is None or entity_id in scope)
        if alarm and alarm_state is None:
            alarm_state = alarm
        _collect_climate_values(temperatures, humidities, domain, state, attrs)
    stats["unavailable"] = len(offline_devices)
    return stats, temperatures, humidities, alarm_state


class HomeToolsEntitiesMixin(HomeToolsHost):
    """实体与设备工具族：检索 / 控制 / 灯光 / 窗帘 / 媒体 / 摄像头 / 状态 / 天气 / 日历。"""

    async def _search_entities(self, query: str, actor: AgentActor | None = None) -> dict[str, Any]:
        """搜索设备：仅在 HomeOS 白名单内匹配（房间映射 + 常用监控列表 favoriteEntities）。"""
        denied = self._read_denied(actor)
        if denied is not None:
            return denied
        lower = query.lower()
        try:
            areas = await self._area_service.find_all()
        except Exception as exc:
            return {"error": f"房间列表加载失败: {_error_message(exc)}"}
        whitelist: dict[str, None] = {}
        entity_room: dict[str, str] = {}

        # find_all 已带 entities，避免逐房 find_one N+1
        for area in areas:
            for ae in area.entities or []:
                entity_id = str(ae.entity_id)
                if entity_id not in whitelist:
                    whitelist[entity_id] = None
                if entity_id not in entity_room:
                    entity_room[entity_id] = area.name

        # 追加常用监控列表 favoriteEntities 到白名单
        favorites: list[str] = []
        try:
            layout = await self._read_layout()
            favorite_entities = (layout or {}).get("favoriteEntities") or {}
            if isinstance(favorite_entities, dict):
                for ids in favorite_entities.values():
                    if not isinstance(ids, list):
                        continue
                    for entity_id in ids:
                        ident = str(entity_id)
                        whitelist[ident] = None
                        favorites.append(ident)
        except Exception:  # 白名单/收藏持久化容错：坏行跳过，其余字段照常返回
            pass

        # 在白名单内按关键词匹配
        restrictions = self._read_restrictions(actor)
        matched: list[dict[str, Any]] = []
        for entity in self._state_store.get_all():
            entity_id = str(entity.get("entity_id") or "")
            if entity_id not in whitelist:
                continue
            # 读路径 ACL：受限账号只能搜到自己可见的实体
            if restrictions is not None and not is_entity_allowed(entity_id, restrictions):
                continue
            attributes = object_field(entity, "attributes")
            friendly = str((attributes or {}).get("friendly_name") or "")
            if lower not in entity_id.lower() and lower not in friendly.lower():
                continue
            matched.append(
                {
                    "entity_id": entity_id,
                    "name": _or((attributes or {}).get("friendly_name"), entity_id),
                    "state": entity.get("state"),
                    "room": entity_room.get(entity_id, ""),
                    "source": "monitored" if entity_id in favorites else "room",
                }
            )
            if len(matched) >= 12:
                break

        result: dict[str, Any] = {
            "count": len(matched),
            "total_whitelisted": len(whitelist),
        }
        if not matched:
            result["hint"] = f'HomeOS 已配置的设备中未找到匹配"{query}"的设备。请将设备绑定到房间或加入常用监控列表。'
        result["entities"] = matched
        return result

    def _get_entity_state(self, entity_id: str, actor: AgentActor | None = None) -> dict[str, Any]:
        """查询单个设备的当前状态（读路径 ACL：受限账号看不到白名单外实体）。"""
        denied = self._read_denied(actor)
        if denied is not None:
            return denied
        if not self._may_read(entity_id, actor):
            logger.warning("Agent 读 ACL 拒绝: get_entity_state %s", entity_id)
            return {"error": f"当前账号无权查看设备 {entity_id}"}
        entity = self._state_store.get(entity_id)
        if entity is None:
            return {"error": f"未找到设备 {entity_id}"}
        attributes = object_field(entity, "attributes")
        result: dict[str, Any] = {
            "entity_id": entity.get("entity_id"),
            "name": _or((attributes or {}).get("friendly_name"), entity.get("entity_id")),
            "state": entity.get("state"),
        }
        # 剔除凭证类属性并截断超长值，避免敏感信息外泄 / 上下文膨胀
        sanitized = sanitize_entity_attributes(attributes if isinstance(attributes, dict) else None)
        if sanitized is not None:
            result["attributes"] = sanitized
        return result

    # 控制

    async def _control_device(
        self,
        args: dict[str, Any],
        actor: AgentActor | None = None,
    ) -> dict[str, Any]:
        """控制单个设备。参数校验 → 服务白名单 → 高危 denylist → 实体 ACL → CommandProxy。"""
        domain = _s(args.get("domain"))
        service = _s(args.get("service"))
        entity_id = _s(args.get("entity_id"))
        actual_domain = extract_domain(entity_id) or domain
        # 服务白名单：与 HTTP /ha/services/call 共用 core/ha_service_catalog，防止 LLM说出任意 domain.service（如 light.reload / shell_command.turn_on）直达 HA。
        if not agent_service_allowed(actual_domain, service):
            logger.warning("服务不在白名单,已拒绝: %s.%s (%s)", actual_domain, service, entity_id)
            return self._service_whitelist_error(actual_domain, service)
        raw_data = args.get("service_data")
        service_data = raw_data if isinstance(raw_data, dict) else None
        # climate 能力 / 形态校验：温度越界、实体不支持的模式、地暖没有风速 —— 下发前拦住。
        climate_error = self._climate_command_error(entity_id, actual_domain, service, service_data)
        if climate_error:
            logger.info("climate 命令被能力校验拒绝: %s.%s %s (%s)", actual_domain, service, entity_id, climate_error)
            return {"success": False, "blocked": True, "message": climate_error}
        # scene / script 内部动作无法静态审计：仅在用户白名单内才放行（automation 永久拦截）
        scene_voice = await self._scene_voice_gate() if actual_domain in ("scene", "script") else None
        risk = is_high_risk(actual_domain, service, entity_id, service_data, scene_voice)
        if risk.get("blocked"):
            logger.warning(
                "已拦截高危语音控制: %s.%s %s (%s)",
                actual_domain,
                service,
                entity_id,
                risk.get("reason"),
            )
            return {
                "success": False,
                "blocked": True,
                "message": f"出于安全考虑，「{risk.get('reason')}」不支持语音直接控制，请通过手机 App 二次确认。",
            }
        auth = await self._assert_actor_may_control(
            actor,
            {
                "domain": actual_domain,
                "service": service,
                "entity_id": entity_id,
                "service_data": service_data,
            },
        )
        if not auth.get("ok"):
            logger.warning("Agent ACL 拒绝: %s.%s %s (%s)", actual_domain, service, entity_id, auth.get("message"))
            return {"success": False, "blocked": True, "message": auth.get("message")}
        special = await self._special_control(entity_id, actual_domain, service, actor)
        if special is not None:
            return special
        try:
            # 上游已用 ``agent_service_allowed`` 与 ``sanitize_service_data`` 校验过，这里只复检服务键（字段口径由 sanitizer 负责，比逐服务白名单更宽）。
            result = await self._command_proxy.call_service(
                {
                    "domain": actual_domain,
                    "service": service,
                    "entity_id": entity_id,
                    "service_data": service_data,
                },
                policy="agent",
            )
        except Exception as exc:
            return {"success": False, "message": _error_message(exc, "控制失败")}
        # 下发成功后打一个短标记：随后的状态翻转归因为「手动操作」而不是外部设备
        if not (isinstance(result, dict) and result.get("success") is False):
            self._mark_manual_control(entity_id, actor)
        return result

    async def _special_control(
        self,
        entity_id: str,
        domain: str,
        service: str,
        actor: AgentActor | None,
    ) -> dict[str, Any] | None:
        """需要绕过普通下发的两种情况；``None`` 表示继续走 CommandProxy。

        - Apple TV 的「关」是待机：走后置挂起 + 状态确认，比单纯 turn_off 更贴近遥控器；
        - 空调已关机时先开机再调温，否则 HA 会接受命令但温度不生效。
        """
        if domain == "media_player" and service == "turn_off":
            suspend = await self._suspend_if_apple_tv(entity_id)
            if suspend is not None:
                if suspend.get("success"):
                    self._mark_manual_control(entity_id, actor)
                return suspend
        if domain in ("climate", "water_heater") and service == "set_temperature":
            await self._ensure_climate_on(entity_id)
        if domain in ("climate", "water_heater") and service == "turn_on":
            # 「打开地暖 / 热水器」不只是通电：形态需要加热类模式，否则温度设了也不生效。
            await self._ensure_heat_mode(entity_id, domain)
        return None

    def _climate_command_error(
        self,
        entity_id: str,
        domain: str,
        service: str,
        service_data: dict[str, Any] | None,
    ) -> str | None:
        """climate 能力 / 形态校验；非 climate / water_heater 或画像未启用时直接放行。"""
        if domain not in ("climate", "water_heater"):
            return None
        entity = self._state_store.get(entity_id)
        attributes = object_field(entity, "attributes") if isinstance(entity, dict) else None
        kind: str | None = None
        profiles = self._device_profiles
        kind_of = getattr(profiles, "kind_of", None)
        if callable(kind_of):
            try:
                resolved = kind_of(entity_id)
            except Exception as exc:
                logger.debug("读取设备画像 kind 失败: %s", exc)
                resolved = None
            kind = resolved if isinstance(resolved, str) else None
        return validate_climate_command(
            entity_id,
            attributes if isinstance(attributes, dict) else {},
            kind,
            service,
            service_data,
        )

    async def _ensure_climate_on(self, entity_id: str) -> bool:
        """调温前把已关机 / 待机的空调 / 热水器打开；失败只记日志，不阻断调温本身。"""
        entity = self._state_store.get(entity_id)
        state = _s((entity or {}).get("state")).lower() if isinstance(entity, dict) else ""
        if state not in ("off", "standby"):
            return True
        domain = entity_id.split(".", 1)[0] or "climate"
        try:
            await self._command_proxy.call_service(
                {"domain": domain, "service": "turn_on", "entity_id": entity_id},
                policy="agent",
            )
            logger.info("调温前自动开机: %s（原状态 %s）", entity_id, state)
            return True
        except Exception as exc:
            logger.warning("调温前自动开机失败 %s: %s", entity_id, _error_message(exc, "失败"))
            return False

    async def _ensure_heat_mode(self, entity_id: str, domain: str) -> bool:
        kind = self._profile_kind(entity_id)
        if kind not in _HEATING_KINDS:
            return True
        entity = self._state_store.get(entity_id)
        attributes = object_field(entity, "attributes") if isinstance(entity, dict) else None
        attrs = attributes if isinstance(attributes, dict) else {}
        if domain == "water_heater":
            supported = [str(item) for item in attrs.get("operation_list") or []]
            target = next((item for item in ("heat", "eco") if item in supported), "")
            service, payload = "set_operation_mode", {"operation_mode": target}
        else:
            supported = [str(item) for item in attrs.get("hvac_modes") or []]
            target = "heat" if "heat" in supported else ""
            service, payload = "set_hvac_mode", {"hvac_mode": target}
        if not target:
            return True
        try:
            await self._command_proxy.call_service(
                {"domain": domain, "service": service, "entity_id": entity_id, "service_data": payload},
                policy="agent",
            )
            logger.info("打开制热设备后切到加热模式: %s → %s", entity_id, target)
            return True
        except Exception as exc:
            logger.warning("自动切换加热模式失败 %s: %s", entity_id, _error_message(exc, "失败"))
            return False

    def _profile_kind(self, entity_id: str) -> str | None:
        """读取画像 kind（未启用 / 读取失败时返回 ``None``）。"""
        kind_of = getattr(self._device_profiles, "kind_of", None)
        if not callable(kind_of):
            return None
        try:
            value = kind_of(entity_id)
        except Exception as exc:
            logger.debug("读取设备画像 kind 失败: %s", exc)
            return None
        return value if isinstance(value, str) else None

    async def _suspend_if_apple_tv(self, entity_id: str) -> dict[str, Any] | None:
        """Apple TV 的关机走设备画像的 suspend；不是 Apple TV 返回 ``None`` 走普通 turn_off。"""
        profiles = self._device_profiles
        suspend = getattr(profiles, "suspend_tv", None)
        if not callable(suspend) or self._profile_kind(entity_id) != "apple_tv":
            return None
        result = suspend(entity_id)
        if inspect.isawaitable(result):
            result = await result
        return result if isinstance(result, dict) else None

    async def _percent_service(
        self,
        args: dict[str, Any],
        actor: AgentActor | None,
        *,
        domain: str,
        service: str,
        field: str,
        target_key: str,
    ) -> dict[str, Any]:
        """把 0-100 的百分比参数下发到单个实体（灯光亮度 / 窗帘开合度同构）。

        ``field`` 是模型传入的参数名，也是错误文案里的称呼；``target_key`` 是 HA
        ``service_data`` 里的字段名。两者不一致（brightness → brightness_pct）时不能合并。
        """
        entity_id = _s(args.get("entity_id"))
        raw_value = args.get(field)
        try:
            value = float(raw_value) if raw_value is not None else float("nan")
        except (TypeError, ValueError):  # fmt: skip
            value = float("nan")
        if not entity_id.startswith(f"{domain}."):
            return {"error": f"entity_id 须为 {domain}.*"}
        if math.isnan(value) or value < 0 or value > 100:  # NaN 判定
            return {"error": f"{field} 须为 0-100"}
        return await self._control_device(
            {
                "domain": domain,
                "service": service,
                "entity_id": entity_id,
                # 对齐 JS Math.round：四舍五入到最近整数
                "service_data": {target_key: _math_round(value)},
            },
            actor,
        )

    async def _set_light_brightness(
        self,
        args: dict[str, Any],
        actor: AgentActor | None = None,
    ) -> dict[str, Any]:
        return await self._percent_service(
            args, actor, domain="light", service="turn_on", field="brightness", target_key="brightness_pct"
        )

    async def _set_cover_position(
        self,
        args: dict[str, Any],
        actor: AgentActor | None = None,
    ) -> dict[str, Any]:
        return await self._percent_service(
            args, actor, domain="cover", service="set_cover_position", field="position", target_key="position"
        )

    async def _media_control(
        self,
        args: dict[str, Any],
        actor: AgentActor | None = None,
    ) -> dict[str, Any]:
        entity_id = _s(args.get("entity_id"))
        action = _s(args.get("action")).lower()
        # 媒体扩展动作：点歌走 Music Assistant，打开电视应用走设备画像。
        if action in ("search_music", "play_music", "play_track", "open_tv_app"):
            return await self._media_extended_action(action, entity_id, args, actor)
        if not entity_id:
            # 传输类动作允许只给房间：按房间内「正在播放 / 已暂停」的音乐设备定位。与参考实现 controlRoomMusic 同一口径 —— 房间唯一命中才执行，多台要求点名。
            if action not in _ROOM_MEDIA_STATES:
                return {"error": "entity_id 须为 media_player.*；on/off/volume 必须点名实体"}
            entity_id, room_error = await self._room_media_entity(action, args, actor)
            if room_error is not None:
                return room_error
        if not entity_id.startswith("media_player."):
            return {"error": "entity_id 须为 media_player.*"}
        service = MEDIA_ACTION_SERVICES.get(action)
        if not service:
            return {"error": "action 须为 on/off/play/pause/stop/next/previous/volume"}
        service_data: dict[str, Any] | None = None
        if action == "volume":
            raw_volume = args.get("volume")
            try:
                volume = float(raw_volume) if raw_volume is not None else 0.0
            except (TypeError, ValueError):  # fmt: skip
                volume = 0.0
            if math.isnan(volume):  # NaN → 对齐 JS Number(...) || 0
                volume = 0.0
            service_data = {"volume_level": max(0.0, min(1.0, volume))}
        return await self._control_device(
            {
                "domain": "media_player",
                "service": service,
                "entity_id": entity_id,
                "service_data": service_data,
            },
            actor,
        )

    def _media_list_recent_arrivals(self, args: dict[str, Any]) -> dict[str, Any]:
        """最近入库（MoviePilot → 通知服务入库表）：按媒体类型过滤，最新在前。"""
        media = self._media_service
        if media is None:
            return {"success": False, "message": "媒体服务未启用（未配置 MoviePilot 入库）。"}
        lister = getattr(media, "list_arrivals", None)
        if not callable(lister):
            return {"success": False, "message": "当前媒体服务不支持入库查询。"}
        try:
            limit = int(args.get("limit") or 10)
        except (TypeError, ValueError):  # fmt: skip
            limit = 10
        limit = max(1, min(20, limit))
        try:
            # 先多取一批再按类型过滤：`list_arrivals` 只按时间排序，不认 media_type。
            rows = lister(limit=min(200, max(limit * 4, 20)))
        except Exception as exc:  # 媒体库读失败不该让整轮对话报错
            logger.warning("查询媒体入库失败: %s", exc)
            return {"success": False, "message": f"读取入库记录失败：{_error_message(exc) or '未知错误'}"}
        media_type = _s(args.get("media_type")).strip().lower()
        items = [row for row in (rows if isinstance(rows, list) else []) if isinstance(row, dict)]
        if media_type == "movie":
            items = [row for row in items if not _s(row.get("season")).strip()]
        elif media_type == "tv":
            items = [row for row in items if _s(row.get("season")).strip()]
        normalized = [
            {
                "title": _s(row.get("title")),
                "season": _s(row.get("season")) or None,
                "mediaType": "tv" if _s(row.get("season")).strip() else "movie",
                "tmdbId": row.get("tmdbId"),
                "posterUrl": _s(row.get("posterUrl")),
                "arrivedAt": row.get("arrivedAt"),
            }
            for row in items[:limit]
        ]
        if not normalized:
            return {"success": True, "items": [], "message": "影视库里还没有可展示的入库记录。"}
        return {"success": True, "items": normalized, "count": len(normalized)}

    async def _resolve_room(self, args: dict[str, Any]) -> tuple[Any, dict[str, Any] | None]:
        """把 ``area_id`` / ``area_name``（``room``）解析成房间对象。

        只给名称时要求**唯一**命中：参考实现在房间音乐控制里对同名房间直接报错，
        这里沿用同一口径 —— 猜错房间比让用户补一句代价大得多。
        """
        area_id = _s(args.get("area_id") or args.get("areaId")).strip()
        area_name = _s(args.get("area_name") or args.get("areaName") or args.get("room")).strip()
        if not area_id and not area_name:
            return None, None
        service = self._area_service
        if service is None:
            return None, {"success": False, "message": "房间服务未启用，无法按房间定位设备。"}
        try:
            areas = await service.find_all() or []
        except Exception as exc:
            return None, {"error": f"房间列表加载失败: {_error_message(exc)}"}
        if area_id:
            for area in areas:
                if str(getattr(area, "id", "")) == area_id:
                    return area, None
            return None, {"success": False, "message": f"没有找到房间 {area_id}。"}
        needle = area_name.lower()
        exact = [area for area in areas if str(getattr(area, "name", "")).strip().lower() == needle]
        matched = exact or [
            area for area in areas if needle and needle in str(getattr(area, "name", "")).lower()
        ]
        if not matched:
            return None, {"success": False, "message": f"没有找到房间「{area_name}」。"}
        if len(matched) > 1:
            names = "、".join(str(getattr(area, "name", "")) for area in matched[:5])
            return None, {
                "success": False,
                "clarification": True,
                "message": f"「{area_name}」匹配到多个房间（{names}），请说具体一点。",
            }
        return matched[0], None

    async def _room_media_entity(
        self,
        action: str,
        args: dict[str, Any],
        actor: AgentActor | None,
    ) -> tuple[str, dict[str, Any] | None]:
        """按房间定位音乐设备；返回 ``(entity_id, error)``。

        只认「已经在播放 / 暂停」的设备（见 ``_ROOM_MEDIA_STATES``），且排除电视 /
        影片 —— 「暂停客厅音乐」不该把一台正在放电影的电视停掉，也不该唤醒待机音箱。
        """
        area, error = await self._resolve_room(args)
        if error is not None:
            return "", error
        if area is None:
            return "", {"error": "action 需要 entity_id，或用 area_id / area_name 指定房间"}
        states = _ROOM_MEDIA_STATES.get(action, frozenset())
        restrictions = self._read_restrictions(actor)
        eligible: list[tuple[str, dict[str, Any]]] = []
        for ref in getattr(area, "entities", None) or []:
            entity_id = _s(getattr(ref, "entity_id", ""))
            if not entity_id.startswith("media_player."):
                continue
            if restrictions is not None and not is_entity_allowed(entity_id, restrictions):
                continue
            entity = self._state_store.get(entity_id)
            if not isinstance(entity, dict):
                continue
            attributes = object_field(entity, "attributes") or {}
            if _s(attributes.get("media_content_type")).lower() in _ROOM_MEDIA_VIDEO_TYPES:
                continue
            if _s(entity.get("state")).lower() in states:
                eligible.append((entity_id, entity))
        room = _s(getattr(area, "name", "")) or _s(getattr(area, "id", ""))
        if not eligible:
            verb = "已暂停" if action == "play" else "正在播放"
            return "", {"success": False, "message": f"「{room}」没有检测到{verb}的音乐设备。"}
        if len(eligible) > 1 and action == "stop":
            active = [
                item
                for item in eligible
                if _s(item[1].get("state")).lower() in ("playing", "buffering")
            ]
            if active:
                eligible = active
        if len(eligible) > 1:
            speaker_default = self._speaker_default(area_id=_s(getattr(area, "id", "")))
            if speaker_default is not None:
                default_entity = _s(speaker_default.get("entityId"))
                if default_entity:
                    direct = [item for item in eligible if item[0] == default_entity]
                    if len(direct) == 1:
                        eligible = direct
                else:
                    ma_queue_id = _s(speaker_default.get("maPlayerId")).strip()
                    if ma_queue_id:
                        ma_matches = [
                            item
                            for item in eligible
                            if self._is_music_assistant_entity(item[1])
                            and _s((object_field(item[1], "attributes") or {}).get("active_queue")).strip()
                            == ma_queue_id
                        ]
                        if len(ma_matches) == 1:
                            eligible = ma_matches
        if len(eligible) > 1:
            eligible = self._deduplicate_ma_speaker_pairs(eligible)
        if len(eligible) > 1:
            names = self._format_media_clarification_names(eligible)
            return "", {
                "success": False,
                "clarification": True,
                "message": f"「{room}」有多个音乐设备，请指定要控制哪一个：{'、'.join(names[:5])}。",
            }
        return eligible[0][0], None

    def _speaker_default(self, *, area_id: str) -> dict[str, Any] | None:
        """读取房间默认音箱配置；画像服务不可用或读取失败时返回 ``None``。"""
        if not area_id:
            return None
        profiles = self._device_profiles
        lister = getattr(profiles, "defaults", None)
        if not callable(lister):
            return None
        try:
            rows = lister(area_id)
        except Exception as exc:
            logger.debug("读取房间默认设备失败: %s", exc)
            return None
        if not isinstance(rows, list):
            return None
        return next(
            (
                row
                for row in rows
                if isinstance(row, dict)
                and _s(row.get("areaId")) == area_id
                and _s(row.get("kind")) == "speaker"
            ),
            None,
        )

    @staticmethod
    def _is_music_assistant_entity(entity: dict[str, Any] | None) -> bool:
        if not isinstance(entity, dict):
            return False
        attributes = object_field(entity, "attributes") or {}
        return attributes.get("app_id") == "music_assistant" or bool(attributes.get("mass_player_type"))

    @classmethod
    def _deduplicate_ma_speaker_pairs(
        cls,
        entities: list[tuple[str, dict[str, Any]]],
    ) -> list[tuple[str, dict[str, Any]]]:
        """同名 MA / 原生双实体折叠：恰好两台且一台是 MA 时保留 MA 实体。"""
        import re

        def normalize_name(entity: dict[str, Any]) -> str:
            attrs = object_field(entity, "attributes") or {}
            raw = _s(attrs.get("friendly_name")).strip().lower()
            return re.sub(r"[\s_-]+", "", raw)

        groups: dict[str, list[tuple[str, dict[str, Any]]]] = {}
        for item in entities:
            key = normalize_name(item[1])
            if key:
                groups.setdefault(key, []).append(item)
        collapsed: dict[str, tuple[str, dict[str, Any]]] = {}
        for key, group in groups.items():
            if len(group) != 2:
                continue
            ma_entities = [item for item in group if cls._is_music_assistant_entity(item[1])]
            if len(ma_entities) == 1:
                collapsed[key] = ma_entities[0]
        if not collapsed:
            return entities
        emitted: set[str] = set()
        result: list[tuple[str, dict[str, Any]]] = []
        for item in entities:
            key = normalize_name(item[1])
            preferred = collapsed.get(key) if key else None
            if preferred is not None:
                if key not in emitted:
                    result.append(preferred)
                    emitted.add(key)
            else:
                result.append(item)
        return result

    @classmethod
    def _format_media_clarification_names(
        cls,
        entities: list[tuple[str, dict[str, Any]]],
    ) -> list[str]:
        """澄清文案：``friendly_name`` 重复时追加 ``(entity_id)``。"""
        base_names: list[str] = []
        for entity_id, entity in entities:
            attrs = object_field(entity, "attributes") or {}
            base_names.append(_s(attrs.get("friendly_name")).strip() or entity_id)
        counts: dict[str, int] = {}
        for name in base_names:
            counts[name] = counts.get(name, 0) + 1
        labels: list[str] = []
        for (entity_id, _entity), base_name in zip(entities, base_names, strict=True):
            if counts.get(base_name, 0) > 1 and base_name != entity_id:
                labels.append(f"{base_name} ({entity_id})")
            else:
                labels.append(base_name)
        return labels

    def _tv_app_entity(self, app: str, area_id: str) -> str:
        """按房间 + 应用选电视实体；只有唯一候选时返回，其余交给用户指定。"""
        profiles = self._device_profiles
        lister = getattr(profiles, "list", None)
        if not callable(lister):
            return ""
        try:
            loaded = lister(area_id or None)
        except Exception as exc:
            logger.debug("读取设备画像失败: %s", exc)
            return ""
        rows = loaded if isinstance(loaded, list) else []
        candidates = [
            row
            for row in rows
            if isinstance(row, dict)
            and row.get("kind") in ("apple_tv", "tv")
            and (row.get("available") or row.get("kind") == "apple_tv")
        ]
        normalized = _app_key(app)
        with_source = [row for row in candidates if self._has_tv_source(str(row.get("entityId") or ""), normalized)]
        chosen = with_source if len(with_source) == 1 else candidates
        return _s(chosen[0].get("entityId")) if len(chosen) == 1 else ""

    def _has_tv_source(self, entity_id: str, normalized_app: str) -> bool:
        """实体 ``source_list`` 里是否列出了该应用（应用名已归一）。"""
        if not entity_id:
            return False
        entity = self._state_store.get(entity_id)
        if not isinstance(entity, dict):
            return False
        attributes = object_field(entity, "attributes") or {}
        sources = attributes.get("source_list")
        if not isinstance(sources, list):
            return False
        return any(_app_key(str(source)) == normalized_app for source in sources)

    async def _assert_media_actor(
        self,
        actor: AgentActor | None,
        action: str,
        target: str,
    ) -> dict[str, Any] | None:
        """媒体扩展动作的准入闸门（返回非 ``None`` 表示拒绝）。

        这些动作走 Music Assistant / 设备画像，不经过 ``_control_device``，如果不在这里
        自己校验，「未绑定执行身份」的 MCP 网关就能点歌、开电视，且不会留下任何控制审计。
        搜索是只读动作，不控制设备，只需有身份。

        **关于房间级 ACL**：HomeOS 当前是单一管理员模型，``resolve_restrictions`` 恒返回
        ``None``（见 ``platform/security/auth_context``），不存在「受限房间账号」。因此
        下面那条「按房间点歌必须指明实体」的分支**当前永远不会触发**，它是白名单能力
        落地时的接线口，不是正在生效的防护。真正的防护是上面的 ``actor is None`` 拒绝：
        MCP 网关未绑定执行身份时，任何媒体控制都被挡住。
        """
        if actor is None:
            return {
                "success": False,
                "blocked": True,
                "message": "未绑定执行身份，禁止通过智能管家控制媒体设备。",
            }
        if action == "search_music":
            return None
        if target:
            auth = await self._assert_actor_may_control(
                actor,
                {"domain": "media_player", "service": "turn_on", "entity_id": target, "service_data": {}},
            )
            if not auth.get("ok"):
                logger.warning("Agent 媒体 ACL 拒绝: %s %s (%s)", action, target, auth.get("message"))
                return {"success": False, "blocked": True, "message": auth.get("message")}
            return None
        # 无具体目标（按房间点歌）：一旦实体级白名单落地，这里必须要求调用方指明实体，否则「随便找个房间的音箱播放」会绕过房间 ACL。当前白名单恒为空 → 不触发。
        if self._read_restrictions(actor) is not None:
            return {
                "success": False,
                "blocked": True,
                "message": "当前账号只能控制指定范围内的设备，请说明在哪个房间播放。",
            }
        return None

    async def _media_extended_action(
        self,
        action: str,
        entity_id: str,
        args: dict[str, Any],
        actor: AgentActor | None = None,
    ) -> dict[str, Any]:
        """媒体扩展动作（点歌 / 打开电视应用）；独立成方法以压低 ``_media_control`` 复杂度。"""
        area, room_error = await self._resolve_room(args)
        if room_error is not None:
            return room_error
        area_id = _s(getattr(area, "id", "")) if area is not None else ""
        target = entity_id
        if action == "open_tv_app" and not target:
            target = self._tv_app_entity(_s(args.get("app")), area_id)
        gate = await self._assert_media_actor(actor, action, target)
        if gate is not None:
            return gate
        if action == "open_tv_app":
            profiles = self._device_profiles
            if profiles is None:
                return {"error": "设备画像未启用"}
            app = _s(args.get("app"))
            if not target:
                return {
                    "success": False,
                    "reason": "tv_target_missing",
                    "message": "没有可用的电视 / Apple TV 目标，先到「设备画像」确认电视类型。",
                }
            return await profiles.open_tv_app(target, app)
        media = self._media_service
        if media is None:
            return {"error": "媒体服务未启用"}
        artist = _s(args.get("artist"))
        track = _s(args.get("track")) or _s(args.get("query"))
        if action == "search_music":
            return await media.search_music(track or artist)
        return await media.play_music(artist=artist, track=track, area_id=area_id)

    def _query_camera(self, entity_id: str, actor: AgentActor | None = None) -> dict[str, Any]:
        if not entity_id.startswith("camera."):
            return {"error": "entity_id 须为 camera.*"}
        result = self._get_entity_state(entity_id, actor)
        if not isinstance(result, dict) or result.get("error"):
            return result
        # 快照走同源代理（`/api/camera_proxy/<entity>`），前端直接当图片渲染；URL 不含 token，可安全写入会话存储。`hb` 参数避免浏览器复用旧帧。
        stamp = int(time.time() * 1000)
        result["snapshotUrl"] = f"/api/camera_proxy/{entity_id}?hb={stamp}"
        result["snapshotAt"] = stamp
        return result

    async def _get_home_status(self, actor: AgentActor | None = None) -> dict[str, Any]:
        """全屋整体状态概览：模式 / 开关统计 / 平均温湿度 / 安防 / 今日用电。

        只统计当前身份可见的实体（读路径 ACL），避免受限账号借状态概览窥探其它房间。

        控制类计数（灯 / 开关 / 窗帘 / 门锁 / 媒体）与离线台数都按**常用设备快捷组**
        的范围统计 —— 那是用户眼前那块界面上的数字，两者必须一致（见
        `_collect_entity_stats` 与 `_status_scope` 的注释）。
        """
        try:
            try:
                active = self._home_mode.get_active()
            except Exception as exc:
                logger.warning("状态概览读取家庭模式失败: %s", _error_message(exc))
                active = None
            try:
                raw_entities = self._state_store.get_all()
            except Exception as exc:
                logger.warning("状态概览读取实体快照失败: %s", _error_message(exc))
                raw_entities = []
            entities = [
                entity
                for entity in (raw_entities or [])
                if isinstance(entity, dict)
                and entity.get("entity_id")
                and self._may_read(str(entity["entity_id"]), actor)
            ]
            # 常用设备配置：读不出来就退化为「全屋该域」统计，不要让概览整体失败。
            try:
                layout = await self._read_layout()
                favorite_entities = (layout or {}).get("favoriteEntities")
            except Exception as exc:
                logger.debug("状态概览读取常用设备配置失败: %s", _error_message(exc))
                favorite_entities = None
            stats, temperatures, humidities, alarm_state = _collect_entity_stats(entities, favorite_entities)

            energy_today: float | None = None
            if self._session_factory is not None:
                energy_today = await self._energy_today_kwh(actor)

            payload: dict[str, Any] = {
                "active_mode": ({"id": active.get("id"), "name": active.get("name")} if active else None),
                "entity_count": len(entities),
                **stats,
                "alarm_state": alarm_state,
                "average_temperature": (round(sum(temperatures) / len(temperatures), 1) if temperatures else None),
                "average_humidity": (round(sum(humidities) / len(humidities), 1) if humidities else None),
                "energy_today_kwh": energy_today,
            }
            payload.update(await self._presence_summary(actor))
            return payload
        except Exception as exc:
            return {"error": f"状态概览获取失败: {_error_message(exc)}"}

    async def _presence_summary(self, actor: AgentActor | None) -> dict[str, Any]:
        """在家人数 / 有人房间。

        有可见范围限制的账号不返回任何占用信息：全屋概览本来就会按实体 ACL 过滤，
        这里再补人的位置，会让受限账号借「概览」反推家庭成员行踪。
        """
        if self._presence is None:
            return {}
        if actor is not None and actor.restrictions:
            return {}
        try:
            anyone_home = bool(self._presence.is_anyone_home())
            at_home_count = int(self._presence.get_at_home_count())
        except Exception as exc:
            logger.debug("读取在家状态失败: %s", exc)
            return {}
        occupied_rooms: list[str] = []
        try:
            if self._area_service is not None:
                areas = await self._area_service.find_all() or []
                for area in areas:
                    name = str(getattr(area, "name", "") or "")
                    area_id = str(getattr(area, "id", "") or "")
                    if not name:
                        continue
                    if self._presence.is_room_occupied(name) or (area_id and self._presence.is_room_occupied(area_id)):
                        occupied_rooms.append(name)
        except Exception as exc:
            logger.debug("读取有人房间失败: %s", exc)
        return {
            "anyone_home": anyone_home,
            "at_home_count": at_home_count,
            "occupied_rooms": occupied_rooms,
        }

    async def _get_weather(self) -> dict[str, Any]:
        """查询室外当前天气：优先 HA weather 实体，未配置时回退 OpenWeather。"""
        circadian = self._app_config.get("circadian") or {}
        ha_id = _s((circadian or {}).get("weatherEntityId") if isinstance(circadian, dict) else "").strip()
        if ha_id:
            entity = self._state_store.get(ha_id)
            if entity:
                attrs = object_field(entity, "attributes")

                def _num(value: Any) -> float | None:
                    if isinstance(value, bool):
                        return None
                    if isinstance(value, (int, float)):
                        return float(value)
                    if isinstance(value, str):
                        try:
                            return float(value)
                        except ValueError:
                            return None
                    return None

                return {
                    "source": "ha",
                    "condition": _s(entity.get("state")),
                    "temperature": _num((attrs or {}).get("temperature")),
                    "humidity": _num((attrs or {}).get("humidity")),
                }
        return await self._external_api.get_current_weather()

    def _get_calendar(self) -> dict[str, Any]:
        """查询日历外出安排（来自外部日历源）。"""
        try:
            return self._external_api.get_calendar_summary()
        except Exception as exc:
            return {"error": f"日历查询失败: {_error_message(exc)}"}

    # 快捷控制工具
