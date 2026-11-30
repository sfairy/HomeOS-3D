"""安防面板内部辅助集合（对齐 ``security-panel.internals.ts``）。

包含危险探测识别、告警触发判定、面板状态持久化、HA 联动执行、
入侵告警联动与紧急求助设备联动的对应实现。
"""

from __future__ import annotations

import asyncio
import logging
import re
import time
from collections.abc import Callable
from typing import Any

from .bus import LocalEventBus
from .config import DEFAULT_SECURITY_EMERGENCY
from .entry_delay import EntryDelayController
from .layout import (
    load_active_project_layout,
    parse_hazard_layout_bindings,
    resolve_bound_hazard_kind,
    resolve_numeric_hazard_threshold,
    run_hazard_auto_actions,
    schedule_security_event,
    schedule_security_event_silent,
    summarize_hazard_action_failures,
)
from .linkage_actions import build_inverse_action, is_replayable_action
from .linkage_allowlist import linkage_service_allowed
from .zones import (
    SECURITY_ARMING_MODES,
    normalize_zone_type,
    security_mode_label,
    should_zone_alarm_in_mode,
)
from ..proxy.verification import describe_service_verification
from ...platform.core.db.runtime_kv import load_runtime_kv, persist_runtime_kv
from ...platform.core.entity.entity_domain import get_entity_domain

logger = logging.getLogger("homeos.security.panel")

PANEL_RUNTIME_KEY = "security-panel"

# ── 危险探测识别 ────────────────────────────────────────────────────────

_APPLIANCE_RE = re.compile(
    r"热水器|water_heater|壁挂炉|boiler|燃气灶|灶具|stove|cooktop|range_hood|油烟机|烤箱|oven|"
    r"锅炉|furnace|洗碗|dishwasher|洗衣|washer|dryer|烘干"
)
_DETECTOR_INTENT_RE = re.compile(r"detector|detect|alarm|sensor|leak|泄漏|报警|探测|检测|感应|感测")

#: 「设备自身运行状态」而不是安防探测的实体特征。
#:
#: 与 ``_APPLIANCE_RE`` 分开是因为语义不同：后者是「危险源的载体」（热水器烧燃气，
#: 不等于探测燃气），这里是「设备在做事情」（水流、冰箱门开合）。两者都会以危险源
#: 或门窗关键词命名，但都不该进安防区域 —— 实测一次开热水就会在 ``armed_home`` 下
#: 触发入侵告警，冰箱门开合同理。
_NON_SECURITY_ENTITY_RE = re.compile(
    r"水流|水压|水温|flowstatus|flow_status|water_flow|water_temp|water_pressure|"
    r"冰箱|冷柜|冰柜|refrigerator|refrigerator2|freezer|fridge|"
    r"洗衣机|washing_machine|washer|洗碗机|dishwasher|烤箱|oven|微波炉|microwave|"
    r"热水器|water_heater|壁挂炉|boiler"
)

#: 明确**不是**入侵/危险源探测的 ``binary_sensor.device_class``。
#: 其余未知值一律放行（老集成常见缺 device_class，用白名单会静默废掉正常门磁）。
_NON_SECURITY_DEVICE_CLASSES = frozenset(
    {
        "battery",
        "battery_charging",
        "plug",
        "power",
        "running",
        "connectivity",
        "update",
    }
)


def is_security_trigger_candidate(entity_id: str, attributes: dict[str, Any] | None = None) -> bool:
    """该实体的状态变化是否值得作为安防触发边沿。

    区域里的 ``sensors`` 是用户（或房间自动归组）勾选的列表，历史版本会把
    「燃气热水器 水流状态」「冰箱门」这类实体收进来；光靠前端过滤不够 ——
    已保存的配置仍会告警，所以运行时必须再挡一层。
    """
    attrs = attributes if isinstance(attributes, dict) else {}
    device_class = str(attrs.get("device_class") or "").strip().lower()
    if device_class in _NON_SECURITY_DEVICE_CLASSES:
        return False
    name = str(attrs.get("friendly_name") or "").lower()
    return not _NON_SECURITY_ENTITY_RE.search(f"{entity_id.lower()} {name}")


def classify_hazard_sensor(entity_id: str, attributes: dict[str, Any] | None, state: str) -> str | None:
    """识别危险探测器类型：smoke / gas / leak / None。"""
    if not entity_id.startswith("binary_sensor."):
        return None
    if state != "on":
        return None

    attrs = attributes if isinstance(attributes, dict) else {}
    lowered = entity_id.lower()
    name = str(attrs.get("friendly_name") or "").lower()
    device_class = str(attrs.get("device_class") or "").lower()
    blob = f"{lowered} {name}"

    if _APPLIANCE_RE.search(blob):
        return None
    has_intent = bool(_DETECTOR_INTENT_RE.search(blob))

    if device_class == "smoke" or re.search(r"smoke|烟雾|烟感", blob):
        return "smoke"
    if device_class in ("gas", "carbon_monoxide"):
        return "gas"
    if re.search(r"\bco\b|methane|甲烷|天然气|煤气|可燃气|一氧化碳", blob) or (
        re.search(r"gas|燃气", blob) and has_intent
    ):
        return "gas"
    if device_class == "moisture" or (
        re.search(r"leak|moisture|flood|漏水|水浸|浸水", blob)
        and (device_class == "moisture" or has_intent or re.search(r"漏水|水浸|浸水", blob))
    ):
        return "leak"
    return None


def is_security_alarm_trigger(entity_id: str, new_state: str, lock_unlock_in_grace: bool = False) -> bool:
    return (
        (entity_id.startswith("binary_sensor.") and new_state == "on")
        or (entity_id.startswith("sensor.") and new_state in ("on", "open"))
        or (entity_id.startswith("lock.") and new_state == "unlocked" and not lock_unlock_in_grace)
        or (entity_id.startswith("alarm_control_panel.") and new_state == "triggered")
    )


# ── 重连后的告警基线保护 ────────────────────────────────────────────────

#: 重连保护窗口（秒）。HA 断线重连 / 重启后会把当前状态重新补发一遍，其中
#: ``unavailable → on`` 只是「又读到了这个值」，并不是刚刚发生的触发；
#: 窗口内这类过渡按基线处理，避免重连瞬间凭空多出几条安防告警。
RECONNECT_BASELINE_WARMUP_SECONDS = 30.0

#: 不携带判定含义的过渡态：断连、实体重载、集成未就绪时都会出现。
TRANSIENT_STATES = frozenset({"unavailable", "unknown", "none", ""})


def is_transient_state(state: Any) -> bool:
    """状态是否是过渡态（unavailable / unknown / 空），不能作为触发边沿的起点。"""
    return str(state or "").strip().lower() in TRANSIENT_STATES


# ── 紧急求助配置 ────────────────────────────────────────────────────────


_EMERGENCY_MODES = ("full_home", "key_areas", "custom", "notify_only")
_EMERGENCY_APPEND_MODES = ("full_home", "key_areas")


def normalize_security_emergency(raw: dict[str, Any] | None) -> dict[str, Any]:
    data = raw if isinstance(raw, dict) else {}
    cfg = {**DEFAULT_SECURITY_EMERGENCY, **data}
    mode = str(cfg.get("mode") or "").strip()
    cfg["mode"] = mode if mode in _EMERGENCY_MODES else DEFAULT_SECURITY_EMERGENCY["mode"]
    append_mode = str(cfg.get("appendMode") or "").strip()
    cfg["appendMode"] = append_mode if append_mode in _EMERGENCY_APPEND_MODES else cfg["mode"]
    cfg["lightPool"] = (
        [item for item in data.get("lightPool", []) if item] if isinstance(data.get("lightPool"), list) else []
    )
    cfg["actions"] = data.get("actions") if isinstance(data.get("actions"), list) else []
    try:
        brightness = int(float(data.get("lightBrightnessPct") or 100))
    except (TypeError, ValueError):  # fmt: skip
        brightness = 100
    cfg["lightBrightnessPct"] = min(100, max(1, brightness))
    return cfg


def resolve_emergency_light_pool(cfg: dict[str, Any], away_light_pool: list[str]) -> list[str]:
    if cfg.get("lightPool"):
        return list(cfg["lightPool"])
    if away_light_pool:
        return list(away_light_pool)
    return []


def should_run_custom_emergency_actions(cfg: dict[str, Any]) -> bool:
    return cfg.get("mode") != "notify_only" and bool(cfg.get("actions"))


def should_run_builtin_emergency(cfg: dict[str, Any]) -> bool:
    if cfg.get("mode") == "notify_only":
        return False
    if cfg.get("mode") in ("full_home", "key_areas"):
        return True
    if cfg.get("mode") == "custom":
        return bool(cfg.get("appendBuiltin"))
    return False


def resolve_builtin_profile(cfg: dict[str, Any]) -> str:
    if cfg.get("mode") == "key_areas":
        return "key_areas"
    if cfg.get("mode") == "full_home":
        return "full_home"
    if cfg.get("mode") == "custom" and cfg.get("appendBuiltin"):
        return "key_areas" if cfg.get("appendMode") == "key_areas" else "full_home"
    return "full_home"


# ── 面板状态持久化 ──────────────────────────────────────────────────────


class SecurityPanelStateHelper:
    def __init__(self, session_factory, accessors: dict[str, Callable[..., Any]]) -> None:
        self._session_factory = session_factory
        self._state = accessors

    async def load_persisted_state(self) -> None:
        try:
            with self._session_factory() as session:
                data = load_runtime_kv(session, PANEL_RUNTIME_KEY)
        except Exception as exc:
            # 读不到就沿用当前（默认）状态，但配置读坏了必须留痕，否则布防状态会莫名回到默认。
            logger.warning("加载安防面板持久化状态失败，沿用当前状态: %s", exc)
            return
        if not isinstance(data, dict):
            return
        mode = data.get("mode")
        if isinstance(mode, str) and mode.strip():
            normalized = mode.strip()
            if normalized in SECURITY_ARMING_MODES:
                self._state["setMode"](normalized)
            else:
                # 非法模式会让 /status、徽标、家庭模式联动全部显示乱值，且会一直落库。
                logger.error("安防持久化模式非法，已回退为 disarmed: %r", mode)
                self._state["setMode"]("disarmed")
        zones = data.get("zones")
        if isinstance(zones, list):
            persisted_zones = [
                {
                    "id": z.get("id"),
                    "name": z.get("name"),
                    "sensors": list(z.get("sensors") or []),
                    "armed": bool(z.get("armed")),
                    "zoneType": normalize_zone_type(z.get("zoneType")),
                    "roomId": (str(z.get("roomId")).strip() if z.get("roomId") else None),
                }
                for z in zones
                if isinstance(z, dict)
            ]
            if self._state["getMode"]() == "disarmed":
                # 撤防态不允许存在 armed 区域：否则 /status 自相矛盾，且告警判定会打架。
                for zone in persisted_zones:
                    zone["armed"] = False
            self._state["setZones"](persisted_zones)
        armed_at = data.get("armedAt")
        if isinstance(armed_at, (int, float)):
            self._state["setArmedAt"](int(armed_at))
        logger.info(
            "安防面板状态已恢复：%s，%s 个区域",
            security_mode_label(self._state["getMode"]()),
            len(self._state["getZones"]()),
        )

    async def persist_panel_state_async(self) -> bool:
        """把当前模式/区域/布防时刻写进运行时 KV（线程池），返回是否写入成功。

        返回布尔值而不是静默吞掉异常：写失败时模式只存在于内存里，重启后会被
        ``load_persisted_state`` 恢复成旧模式 —— 那正是「界面显示已布防、重启后其实没布防」
        这种「虚假安全感」的来源。调用方据此把失败如实报给客户端。

        必须走线程池：同步 SQLAlchemy 的 SELECT + COMMIT 会阻塞事件循环，而布防/撤防/改
        防区都发生在持 ``_transition_lock`` 的时候，一次 SQLite 写锁等待就能让实时推送、
        传感器入口和进入延时定时器一起冻住。**这里刻意不保留同步版本**：留一个能在协程里
        直接调用的同名同步方法，下一个调用方迟早会用它。
        """
        payload = self._panel_state_payload()
        try:
            await asyncio.to_thread(persist_runtime_kv, self._session_factory, PANEL_RUNTIME_KEY, payload)
        except Exception as exc:
            logger.error(
                "安防面板状态写入失败（模式只存在于内存，重启后会回退到上一次成功落库的状态）: %s",
                exc,
            )
            return False
        return True

    def _panel_state_payload(self) -> dict[str, Any]:
        return {
            "mode": self._state["getMode"](),
            "zones": self._state["getZones"](),
            "armedAt": self._state["getArmedAt"](),
        }

    def schedule_security_event(
        self,
        event_type: str,
        detail: str,
        *,
        mode: str | None = None,
        entity_id: str | None = None,
        zones: list[str] | None = None,
        source: str | None = None,
        actor: str | None = None,
    ) -> None:
        schedule_security_event_silent(
            self._session_factory,
            event_type,
            detail,
            mode=mode,
            entity_id=entity_id,
            zones=zones,
            default_mode=self._state["getMode"](),
            source=source,
            actor=actor,
        )


# ── HA 联动执行 ─────────────────────────────────────────────────────────


class SecurityLinkageHelper:
    def __init__(self, session_factory, ha_connector, bus: LocalEventBus) -> None:
        self._session_factory = session_factory
        self._ha = ha_connector
        self._bus = bus

    async def load_security_mode_actions(self, mode: str) -> list[dict[str, Any]]:
        _, layout = await asyncio.to_thread(load_active_project_layout, self._session_factory)
        security_modes = layout.get("securityModes")
        if isinstance(security_modes, list):
            for item in security_modes:
                if isinstance(item, dict) and item.get("key") == mode:
                    actions = item.get("actions")
                    return actions if isinstance(actions, list) else []
        return []

    async def execute_ha_actions(
        self, actions: list[dict[str, Any]], label: str, failure_event_type: str
    ) -> dict[str, Any]:
        if not actions:
            return {
                "executed": 0,
                "failed": 0,
                "failedItems": [],
                "appliedItems": [],
                "irreversibleItems": [],
                "unverifiedItems": [],
                "verified": 0,
                "unverified": 0,
            }

        status = await self._ha.get_status()
        if not status.get("connected"):
            logger.warning("%s 联动动作跳过:HA 未连接", label)
            return {
                "executed": 0,
                "failed": len(actions),
                "failedItems": [
                    {"entity_id": a.get("entity_id"), "message": "HA 未连接，联动动作未执行"} for a in actions
                ],
                "appliedItems": [],
                "irreversibleItems": [],
                "unverifiedItems": [],
                "verified": 0,
                "unverified": len(actions),
            }

        executed = 0
        failed = 0
        verified_count = 0
        unverified_count = 0
        failed_items: list[dict[str, Any]] = []
        applied_items: list[dict[str, Any]] = []
        irreversible_items: list[dict[str, Any]] = []
        unverified_items: list[dict[str, Any]] = []
        for act in actions:
            entity_id = str(act.get("entity_id") or "").strip()
            service = str(act.get("service") or "").strip()
            if not entity_id or not service:
                continue
            domain = act.get("domain") or get_entity_domain(entity_id)
            service_data = act.get("service_data") or {}
            # 白名单：联动动作来自可被任意编辑的布局，无法静态审计的服务
            # （script / scene / shell_command / lock.unlock …）一律不执行。
            if not linkage_service_allowed(str(domain), service):
                failed += 1
                message = "该服务的联动执行未被允许（不在安防联动白名单内）"
                failed_items.append({"entity_id": entity_id, "message": message})
                logger.warning("%s 联动被白名单拒绝 [%s]: %s.%s", label, entity_id, domain, service)
                schedule_security_event(
                    self._session_factory,
                    failure_event_type,
                    f"{label} 联动被拒绝 [{entity_id}]: {domain}.{service} 不在白名单内",
                    entity_id=entity_id,
                )
                continue
            try:
                response = await self._ha.call_service(domain, service, entity_id, service_data)
                verification = await self._verify_action(str(domain), service, entity_id, service_data, response)
                if verification.get("verified") is False:
                    # HA 对「实体离线 / 被跳过」也可能回 200；状态明确不一致时绝不能记成功。
                    failed += 1
                    message = f"设备状态未按预期变化（{verification.get('reason') or 'state_mismatch'}）"
                    failed_items.append({"entity_id": entity_id, "message": message})
                    logger.warning("%s 联动失败 [%s]: %s", label, entity_id, message)
                    schedule_security_event(
                        self._session_factory,
                        failure_event_type,
                        f"{label} 联动失败 [{entity_id}]: {message}",
                        entity_id=entity_id,
                    )
                    continue
                executed += 1
                if verification.get("verified") is True:
                    verified_count += 1
                elif verification.get("supported"):
                    unverified_count += 1
                    unverified_items.append(
                        {
                            "entity_id": entity_id,
                            "domain": domain,
                            "service": service,
                            "reason": verification.get("reason"),
                        }
                    )
                    schedule_security_event(
                        self._session_factory,
                        "linkage_action_unverified",
                        f"{label} 联动结果未能确认 [{entity_id}]: {verification.get('reason') or 'unverified'}",
                        entity_id=entity_id,
                    )
                inverse = build_inverse_action(str(domain), service, entity_id)
                if inverse is None:
                    irreversible_items.append({"entity_id": entity_id, "domain": domain, "service": service})
                else:
                    applied_items.append(inverse)
            except Exception as exc:
                failed += 1
                message = str(exc)
                failed_items.append({"entity_id": entity_id, "message": message})
                logger.warning("%s 联动失败 [%s]: %s", label, entity_id, message)
                schedule_security_event(
                    self._session_factory,
                    failure_event_type,
                    f"{label} 联动失败 [{entity_id}]: {message}",
                    entity_id=entity_id,
                )
        if executed or failed:
            logger.info("%s 联动: %s 成功, %s 失败", label, executed, failed)
        return {
            "executed": executed,
            "failed": failed,
            "failedItems": failed_items,
            "appliedItems": applied_items,
            "irreversibleItems": irreversible_items,
            "unverifiedItems": unverified_items,
            "verified": verified_count,
            "unverified": unverified_count,
        }

    async def _verify_action(
        self,
        domain: str,
        service: str,
        entity_id: str,
        service_data: dict[str, Any],
        response: Any,
    ) -> dict[str, Any]:
        """按可推导目标校验服务调用是否真的落到设备上（三态）。"""
        verification = describe_service_verification(domain, service, entity_id, service_data, response)
        if not verification.get("supported") or verification.get("verified") is not None:
            return verification
        # 响应里没有目标实体：等一个状态回推再读一次，仍读不到就如实标「未确认」。
        await asyncio.sleep(0.25)
        try:
            state = await self._ha.fetch_entity_state(entity_id)
        except Exception as exc:
            logger.debug("读取联动目标状态失败 [%s]: %s", entity_id, exc)
            return verification
        if not state:
            return verification
        return describe_service_verification(
            domain,
            service,
            entity_id,
            service_data,
            [
                {
                    "entity_id": entity_id,
                    "state": state.get("state"),
                    "attributes": state.get("attributes") or {},
                }
            ],
        )

    async def compensate_applied_actions(self, applied_items: list[dict[str, Any]], label: str) -> dict[str, Any]:
        """逆序回滚已执行的联动动作（只回滚幂等可逆的那些）。

        补偿本身失败必须留痕（事件 + 日志）：一次「布防失败但水阀已经关了」如果连补偿
        也失败，房子就停在第三种状态，用户只能被告知而不是被静默。
        """
        restored = 0
        failed = 0
        failed_items: list[dict[str, Any]] = []
        for item in reversed(applied_items):
            try:
                await self._ha.call_service(item["domain"], item["service"], item["entity_id"], item.get("data") or {})
                restored += 1
            except Exception as exc:
                failed += 1
                message = str(exc)
                failed_items.append({"entity_id": item["entity_id"], "message": message})
                logger.error("%s 补偿失败 [%s]: %s", label, item["entity_id"], message)
                schedule_security_event(
                    self._session_factory,
                    "linkage_compensation_failed",
                    f"{label} 补偿失败 [{item['entity_id']}]: {message}",
                    entity_id=item["entity_id"],
                )
        if restored or failed:
            logger.warning("%s 补偿: %s 已回滚, %s 失败", label, restored, failed)
        return {"restored": restored, "failed": failed, "failedItems": failed_items}

    async def execute_security_mode_actions(
        self,
        mode: str,
        skip_domains: set[str] | None = None,
        *,
        reversible_only: bool = False,
    ) -> dict[str, Any]:
        """执行安防模式的联动动作。

        ``reversible_only=True`` 用于「HA 重连后的重放」：只重放**可逆**动作（灯、窗帘、
        阀门、门锁这类状态型）。``script`` / ``notify`` / ``tts`` / ``shell_command`` 这类
        一次性或不可逆动作重放会变成「每次重连都再发一遍通知 / 再跑一遍脚本」。
        """
        try:
            actions = await self.load_security_mode_actions(mode)
        except Exception as exc:
            message = str(exc)
            logger.error("加载安防联动动作失败，拒绝布防: %s", message)
            return {
                "executed": 0,
                "failed": 1,
                "failedItems": [{"entity_id": "", "message": f"联动配置读取失败: {message}"}],
                "appliedItems": [],
                "irreversibleItems": [],
            }
        if skip_domains:
            # 紧急求助自动布防等场景只跳过冲突域（声/光），门锁、阀门照常执行。
            actions = [
                act
                for act in actions
                if str(act.get("domain") or get_entity_domain(str(act.get("entity_id") or ""))).strip().lower()
                not in skip_domains
            ]
        if reversible_only:
            actions = [act for act in actions if is_replayable_action(act)]
        return await self.execute_ha_actions(actions, f"安防模式 {mode}", "linkage_action_failed")

    async def call_service_batch(
        self,
        items: list[dict[str, Any]],
        label: str,
        failure_event_type: str,
        concurrency: int = 10,
    ) -> dict[str, int]:
        if not items:
            return {"ok": 0, "failed": 0}
        status = await self._ha.get_status()
        if not status.get("connected"):
            logger.warning("%s 跳过:HA 未连接", label)
            return {"ok": 0, "failed": len(items)}

        ok = 0
        failed = 0
        for start in range(0, len(items), concurrency):
            chunk = items[start : start + concurrency]
            results = await asyncio.gather(
                *[
                    self._ha.call_service(
                        item["domain"],
                        item["service"],
                        item["entity_id"],
                        item.get("data") or {},
                    )
                    for item in chunk
                ],
                return_exceptions=True,
            )
            for item, result in zip(chunk, results, strict=False):
                if isinstance(result, BaseException):
                    failed += 1
                    message = str(result)
                    schedule_security_event(
                        self._session_factory,
                        failure_event_type,
                        f"{label} 联动失败 [{item['entity_id']}]: {message}",
                        entity_id=item["entity_id"],
                    )
                else:
                    ok += 1
        return {"ok": ok, "failed": failed}


# ── 入侵告警与危险传感器联动 ────────────────────────────────────────────


class SecurityAlarmHelper:
    def __init__(
        self,
        *,
        session_factory,
        bus: LocalEventBus,
        ha_connector,
        state_helper: SecurityPanelStateHelper,
        config_reader: Callable[[], dict[str, Any]],
        get_current_mode: Callable[[], str],
        get_zones: Callable[[], list[dict[str, Any]]],
        get_armed_at: Callable[[], int | None],
        is_zone_alarm_in_cooldown: Callable[[str], bool],
        set_zone_alarm_cooldown: Callable[[str, float], None],
    ) -> None:
        self._session_factory = session_factory
        self._bus = bus
        self._ha = ha_connector
        self._state_helper = state_helper
        self._config_reader = config_reader
        self._get_current_mode = get_current_mode
        self._get_zones = get_zones
        self._get_armed_at = get_armed_at
        self._is_zone_alarm_in_cooldown = is_zone_alarm_in_cooldown
        self._set_zone_alarm_cooldown = set_zone_alarm_cooldown
        self._safety_last_alarm: dict[str, int] = {}
        # 进程刚启动、还没走满一个 HA 连接周期时，同样按「建立基线」处理：
        # 启动瞬间补发的状态里没有真实的触发边沿。
        self._baseline_warmup_until = time.monotonic() + RECONNECT_BASELINE_WARMUP_SECONDS
        self._ha_link_down = False
        bus.on("ha.disconnected", self._on_ha_disconnected)
        bus.on("ha.connected", self._on_ha_connected)
        self.entry_delay = EntryDelayController(
            config_reader=config_reader,
            get_current_mode=get_current_mode,
            dispatch=self._dispatch_alarm,
            event_bus=bus,
        )

    def _on_ha_disconnected(self, _payload: Any = None) -> None:
        """HA 断连：断连期间的实体状态不可信，重连后需要重新建立基线。"""
        self._ha_link_down = True

    def _on_ha_connected(self, _payload: Any = None) -> None:
        """HA 重新连上：开一个短暂保护窗口，压掉重连补发造成的伪触发。"""
        if not self._ha_link_down:
            return
        self._ha_link_down = False
        self._baseline_warmup_until = time.monotonic() + RECONNECT_BASELINE_WARMUP_SECONDS
        logger.debug("HA 已重新连接，安防告警在 %.0f 秒内按基线处理", RECONNECT_BASELINE_WARMUP_SECONDS)

    def _is_baseline_event(self, entity_id: str, old_state: Any, new_state: Any) -> bool:
        """这条变更是否只是在建立基线，而不是一次真实触发。

        - 旧状态缺失：HA 重连/重启后补发的快照、新建实体没有 ``old_state``，
          无法构成 ``off → on`` 边沿；
        - 保护窗口内旧状态是过渡态（``unavailable`` / ``unknown``）：重连后读到的是
          当前值，不代表刚刚发生。
        窗口之外 ``unavailable → on`` 仍按真实触发处理，避免漏报。
        """
        if old_state is None or str(old_state).strip() == "":
            logger.debug("安防基线：%s 首次上报状态 %s，不视为触发", entity_id, new_state)
            return True
        if is_transient_state(old_state) and time.monotonic() < self._baseline_warmup_until:
            logger.debug(
                "安防基线：%s 由过渡态 %s 恢复为 %s，保护窗口内不视为触发",
                entity_id,
                old_state,
                new_state,
            )
            return True
        return False

    def _prune_safety_last_alarm(self, now: int, cooldown_ms: int) -> None:
        if cooldown_ms <= 0:
            return
        for entity_id, last_at in list(self._safety_last_alarm.items()):
            if now - last_at >= cooldown_ms:
                self._safety_last_alarm.pop(entity_id, None)

    def _is_in_arm_exit_grace(self) -> bool:
        """布防后出口宽限窗口内：本次布防的物理离开动作不应立刻算入侵。"""
        grace_sec = int(self._config_reader().get("armExitGraceSeconds") or 0)
        if grace_sec <= 0:
            return False
        armed_at = self._get_armed_at()
        if armed_at is None:
            return False
        return time.time() * 1000 - armed_at < grace_sec * 1000

    def _is_trigger_candidate(self, entity_id: str, new_state_obj: dict[str, Any]) -> bool:
        """区域命中的实体是否真的值得告警（挡掉家电运行状态）。"""
        if is_security_trigger_candidate(entity_id, new_state_obj.get("attributes")):
            return True
        logger.debug(
            "安防触发候选过滤：%s 是设备运行状态（非入侵/危险源探测），已忽略",
            entity_id,
        )
        return False

    def _is_real_alarm_edge(
        self,
        entity_id: str,
        new_state_obj: dict[str, Any],
        old_state: Any,
        new_state: Any,
    ) -> bool:
        """这一条状态变化是否算「真实告警边沿」。

        三件事按顺序判，任一不成立就丢弃：

        1. **候选过滤**：家电运行状态（水流、冰箱门…）不是入侵/危险源探测；
        2. **出口宽限**：布防后 ``armExitGraceSeconds`` 内，开门离开不算入侵
           （必须覆盖门磁/人体，只对 ``lock.unlocked`` 生效会让真实离开立刻告警）；
        3. **边沿与基线**：重连/重启后补发的状态没有真实边沿。
        """
        if not self._is_trigger_candidate(entity_id, new_state_obj):
            return False
        if self._is_in_arm_exit_grace():
            logger.debug(
                "安防出口宽限：%s → %s 在布防后 %.0f 秒内，不视为入侵",
                entity_id,
                new_state,
                float(self._config_reader().get("armExitGraceSeconds") or 0),
            )
            return False
        if not is_security_alarm_trigger(
            entity_id,
            new_state,
            # 出口宽限在**上面**已经判过了：走到这里说明 ``_is_in_arm_exit_grace()``
            # 为 False，而这个标志的取值就来自同一个方法 —— 它在这里恒为 False。
            # 原先单列一个 ``_is_lock_unlock_in_arm_exit_grace`` 看起来像「锁只对
            # lock.unlocked 放宽」，实际从未生效过，只会误导后来人。
            False,
        ):
            return False
        return not self._is_baseline_event(entity_id, old_state, new_state)

    async def handle_sensor_trigger(self, event: dict[str, Any]) -> None:
        if self._get_current_mode() == "disarmed":
            return
        entity_id = str(event.get("entity_id") or "")
        new_state_obj = event.get("new_state") or {}
        old_state_obj = event.get("old_state") or {}
        new_state = new_state_obj.get("state")
        old_state = old_state_obj.get("state")
        if not new_state or new_state == old_state:
            return

        triggered = [
            zone
            for zone in self._get_zones()
            if zone.get("armed")
            and entity_id in (zone.get("sensors") or [])
            and should_zone_alarm_in_mode(self._get_current_mode(), zone.get("zoneType"))
        ]
        if not triggered:
            return
        # 已保存的区域配置可能含「家电运行状态」实体（水流、冰箱门…）。它们以危险源/
        # 门窗关键词命名，但触发的是设备自身状态，不能算入侵。前端已不再收这类实体，
        # 这里再挡一层，保证历史配置也不会误报。
        if not self._is_real_alarm_edge(entity_id, new_state_obj, old_state, new_state):
            return

        cooldown_sec = int(self._config_reader().get("sensorAlertCooldownSec") or 0)
        zones_to_alert = (
            triggered
            if cooldown_sec <= 0
            else [z for z in triggered if not self._is_zone_alarm_in_cooldown(str(z.get("id")))]
        )
        if not zones_to_alert:
            return

        # 进入延时（门/窗/锁生效，人体传感器不延迟）：见 security/entry_delay.py。
        # **冷却必须等真正告警时再写**：撤防会取消 pending，而旧顺序在 pending 之前就把
        # 区域冷却消耗掉了 —— 用户正常回家并撤防后，冷却窗口内的一次真实入侵会被静默吞掉。
        # 窗口内任何其它已布防触发都并入同一 pending：否则「开门 + 走廊人体」会立刻拉响
        # 警笛，撤防窗口等于不存在，到点还会再响一次。
        if self.entry_delay.absorb(entity_id, new_state_obj, zones_to_alert, cooldown_sec):
            return
        if self.entry_delay.begin(entity_id, new_state_obj, new_state, zones_to_alert, cooldown_sec):
            return
        await self._dispatch_alarm(entity_id, new_state_obj, zones_to_alert, cooldown_sec)

    async def _dispatch_alarm(
        self,
        entity_id: str,
        new_state_obj: dict[str, Any],
        zones_to_alert: list[dict[str, Any]],
        cooldown_sec: int,
    ) -> None:
        """真正发告警（进入延时到点或不需要延时时走到这里）。"""
        if cooldown_sec > 0:
            # 走到这里说明告警确实要发（没被进入延时挂起、或挂起后未被撤防），此时才消费冷却。
            for zone in zones_to_alert:
                self._set_zone_alarm_cooldown(str(zone.get("id")), cooldown_sec / 60)
        friendly_name = (new_state_obj.get("attributes") or {}).get("friendly_name") or entity_id
        zone_names = "、".join(str(z.get("name")) for z in zones_to_alert)
        logger.warning("🚨 安防告警：%s 触发（区域：%s）", friendly_name, zone_names)

        zone_ids = [str(z.get("id")) for z in zones_to_alert]
        await self._bus.emit(
            "security.alarm",
            {
                "entityId": entity_id,
                "friendlyName": friendly_name,
                "zones": zone_ids,
                "zoneNames": zone_names,
                "mode": self._get_current_mode(),
                "timestamp": _iso_now(),
            },
        )
        self._state_helper.schedule_security_event(
            "alarm",
            f"{friendly_name} 触发告警 ({zone_names})",
            entity_id=entity_id,
            zones=zone_ids,
            source="sensor",
        )

    async def _run_hazard_actions(
        self, bindings: Any, hazard: str, friendly_name: str
    ) -> tuple[list[dict[str, Any]], list[str]]:
        """执行 3D 布局里绑定的危险自动动作（关阀 / 排风），失败逐条告警。

        抽成独立方法有两个理由：``handle_safety_sensor`` 本来就已经是圈复杂度上限附近，
        再加一个开关分支就压不住；而「执行 + 汇总失败」是完整的一件事，单独看更清楚。
        """
        if self._config_reader().get("hazardAutoActions") is False:
            # 用户关掉了自动处置：只告警，不碰阀门 / 排风。绑定仍然保留，
            # 重新打开开关即恢复（比要求用户删掉 3D 布局里的绑定友好得多）。
            logger.info("危险自动动作已关闭，仅告警: %s (%s)", friendly_name, hazard)
            return [], []
        action_results = await run_hazard_auto_actions(
            bindings,
            hazard,
            self._ha.call_service_via_rest,
        )
        failures = summarize_hazard_action_failures(action_results)
        if failures:
            logger.warning("危险传感器联动部分失败：%s", "、".join(failures))
        return action_results, failures

    async def handle_safety_sensor(self, event: dict[str, Any]) -> None:
        entity_id = str(event.get("entity_id") or "")
        new_state_obj = event.get("new_state") or {}
        new_state = new_state_obj.get("state")
        old_state = (event.get("old_state") or {}).get("state")
        if not new_state or new_state == old_state:
            return
        is_binary_on = new_state in ("on", "wet")
        numeric_value = None if is_binary_on else _parse_positive_float(new_state)
        if not is_binary_on and numeric_value is None:
            return

        _, layout = await asyncio.to_thread(load_active_project_layout, self._session_factory)
        bindings = parse_hazard_layout_bindings(layout)

        hazard = classify_hazard_sensor(entity_id, new_state_obj.get("attributes") or {}, new_state)
        numeric_threshold: float | None = None
        if not hazard:
            hazard = resolve_bound_hazard_kind(entity_id, bindings)
        if hazard and not is_binary_on:
            # 数值型实体必须有显式阈值：燃气表累计用量（0.02 m³）、水流量这类
            # 表计任意 >0 的读数都不是泄漏，按「>0 即危险」会误关阀并触发紧急场景。
            numeric_threshold = resolve_numeric_hazard_threshold(entity_id, bindings)
            if numeric_threshold is None:
                logger.debug("危险判定跳过：%s 为数值型实体但未配置 hazardNumericThresholds", entity_id)
                return
            if numeric_value is None or numeric_value < numeric_threshold:
                return
            old_numeric = _parse_positive_float(old_state)
            # 已经高于阈值说明是持续读数（表计周期性上报），不是新的泄漏边沿。
            if old_numeric is not None and old_numeric >= numeric_threshold:
                return
        if not hazard:
            return
        baseline = self._is_baseline_event(entity_id, old_state, new_state)  # 重启 / 首次上报常无 old_state
        if baseline:  # 已在危险态也必须动作：不按基线丢弃，否则重启期间正在漏气也不关阀
            logger.warning("安全告警：%s 基线补发时已在危险态 %s，按真实告警处理", entity_id, new_state)

        now = int(time.time() * 1000)
        cooldown_ms = int(self._config_reader().get("sensorAlertCooldownSec") or 0) * 1000
        self._prune_safety_last_alarm(now, cooldown_ms)
        last = self._safety_last_alarm.get(entity_id, 0)
        if cooldown_ms > 0 and now - last < cooldown_ms:
            return
        self._safety_last_alarm[entity_id] = now

        is_smoke = hazard == "smoke"
        is_gas = hazard == "gas"
        friendly_name = (new_state_obj.get("attributes") or {}).get("friendly_name") or entity_id
        label = "烟雾" if is_smoke else ("燃气泄漏" if is_gas else "漏水")
        logger.warning("🔴 安全告警：%s 检测到%s", friendly_name, label)

        if bindings.hazard_drill_mode:
            # 旧布局里的持久「演习模式」不再有拦截权：真实危险告警必须照常关阀 / 排风。
            logger.warning(
                "检测到已废弃的持久演习开关（hazardDrillMode），真实告警仍执行关阀/排风；请改用一次性演习入口"
            )

        action_results, action_failures = await self._run_hazard_actions(bindings, hazard, friendly_name)

        await self._bus.emit(
            "security.alarm",
            {
                "entityId": entity_id,
                "friendlyName": friendly_name,
                "type": "smoke" if is_smoke else ("gas_leak" if is_gas else "water_leak"),
                "autoActions": True,
                "drillMode": False,
                "baseline": baseline,  # 基线补发时已在危险态：告警照发，来源可区分
                "numericThreshold": numeric_threshold,
                "triggerValue": numeric_value,
                "actionResults": action_results,
                "actionFailures": action_failures,
                "zones": [],
                "zoneNames": "烟雾告警" if is_smoke else ("燃气泄漏" if is_gas else "漏水告警"),
                "mode": "safety",
                "timestamp": _iso_now(),
            },
        )

        suffix = f"（联动失败：{'、'.join(action_failures)}）" if action_failures else ""
        self._state_helper.schedule_security_event(
            "hazard",
            f"{friendly_name} {label}告警{suffix}",
            entity_id=entity_id,
            mode="safety",
            source="sensor",
        )

        for scene_id in bindings.emergency_scene_ids:
            try:
                await self._ha.call_service(get_entity_domain(scene_id) or "scene", "turn_on", scene_id, {})
            except Exception as exc:
                logger.warning("紧急场景触发失败 [%s]: %s", scene_id, exc)


# ── 紧急求助设备联动 ────────────────────────────────────────────────────


class SecurityEmergencyRunnerHelper:
    def __init__(self, *, session_factory, bus: LocalEventBus, ha_connector, linkage, arm) -> None:
        self._session_factory = session_factory
        self._bus = bus
        self._ha = ha_connector
        self._linkage = linkage
        self._arm = arm

    async def load_emergency_layout(self) -> tuple[dict[str, Any], list[str]]:
        # 紧急求助主路径不能把同步 DB 查询压在事件循环上；读取逻辑整体放 worker 线程。
        return await asyncio.to_thread(self._load_emergency_layout_blocking)

    def _load_emergency_layout_blocking(self) -> tuple[dict[str, Any], list[str]]:
        try:
            _project_id, layout = load_active_project_layout(self._session_factory)
            if not isinstance(layout, dict) or not layout:
                return normalize_security_emergency(None), []
            light_pool = layout.get("awaySimulationLightPool")
            return (
                normalize_security_emergency(layout.get("securityEmergency")),
                [item for item in light_pool if item] if isinstance(light_pool, list) else [],
            )
        except Exception as exc:
            logger.warning("读取紧急求助配置失败，回退默认：%s", exc)
            return normalize_security_emergency(None), []

    async def run_builtin_emergency(
        self, profile: str, cfg: dict[str, Any], away_light_pool: list[str]
    ) -> dict[str, int]:
        results = {"sirens": 0, "lights": 0, "failed": 0}
        brightness = cfg.get("lightBrightnessPct")

        try:
            sirens = await self._ha.fetch_entities_by_domain("siren")
            siren_result = await self._linkage.call_service_batch(
                [{"domain": "siren", "service": "turn_on", "entity_id": s["entity_id"], "data": {}} for s in sirens],
                "紧急求助 sirens",
                "emergency_action_failed",
            )
            results["sirens"] = siren_result["ok"]
            results["failed"] += siren_result["failed"]
        except Exception as exc:
            # 紧急求助里「拉不起警报器」必须留痕：它是这条链路的核心动作，静默吞等于假成功。
            logger.warning("紧急求助获取/驱动警报器失败: %s", exc)
            schedule_security_event(
                self._session_factory,
                "emergency_siren_failed",
                f"紧急求助驱动警报器失败: {exc}",
            )

        light_ids: list[str] = []
        if profile == "full_home":
            try:
                lights = await self._ha.fetch_entities_by_domain("light")
                light_ids = [light["entity_id"] for light in lights]
            except Exception as exc:
                logger.warning("紧急求助获取灯具列表失败: %s", exc)
                schedule_security_event(
                    self._session_factory,
                    "emergency_lights_failed",
                    f"紧急求助获取灯具列表失败: {exc}",
                )
        else:
            light_ids = resolve_emergency_light_pool(cfg, away_light_pool)
            if not light_ids:
                logger.warning(
                    "重点区域模式未配置灯池,已跳过灯光联动(仍可配置 emergency.lightPool 或 awaySimulationLightPool)"
                )

        if light_ids:
            light_result = await self._linkage.call_service_batch(
                [
                    {
                        "domain": "light",
                        "service": "turn_on",
                        "entity_id": entity_id,
                        "data": {"brightness_pct": brightness},
                    }
                    for entity_id in light_ids
                ],
                "紧急求助 lights",
                "emergency_action_failed",
            )
            results["lights"] = light_result["ok"]
            results["failed"] += light_result["failed"]
        return results

    async def run_emergency_actions(self) -> dict[str, int]:
        cfg, away_light_pool = await self.load_emergency_layout()
        results = {"executed": 0, "sirens": 0, "lights": 0, "failed": 0}

        if should_run_custom_emergency_actions(cfg):
            custom = await self._linkage.execute_ha_actions(
                cfg.get("actions") or [], "紧急求助", "emergency_action_failed"
            )
            results["executed"] = custom["executed"]
            results["failed"] += custom["failed"]

        if should_run_builtin_emergency(cfg):
            builtin = await self.run_builtin_emergency(resolve_builtin_profile(cfg), cfg, away_light_pool)
            results["sirens"] = builtin["sirens"]
            results["lights"] = builtin["lights"]
            results["failed"] += builtin["failed"]
        elif not should_run_custom_emergency_actions(cfg):
            if cfg.get("mode") == "notify_only":
                logger.warning("紧急求助:静默通知模式,跳过设备联动")
            elif cfg.get("mode") == "custom" and not cfg.get("appendBuiltin"):
                logger.warning("紧急求助:完全自定义且无叠加内置,无设备联动")

        if cfg.get("autoArmAway"):
            try:
                await self._arm(
                    "armed_away",
                    None,
                    {
                        "source": "emergency",
                        # 只跳过声光域：门锁/阀门等安全动作仍要执行，不能整体跳过。
                        "skipActionDomains": ["siren", "light"],
                        "force": True,
                    },
                )
                logger.warning("紧急求助:已自动离家布防(跳过声光联动,避免与求救声光冲突)")
            except Exception as exc:
                schedule_security_event(
                    self._session_factory,
                    "emergency_action_failed",
                    f"紧急求助自动布防失败: {exc}",
                )

        await self._bus.emit(
            "security.emergencyCompleted",
            {**results, "mode": cfg.get("mode"), "timestamp": _iso_now()},
        )
        logger.warning(
            "求救联动完成: 自定义 %s, 警报器 %s, 灯具 %s, 失败 %s",
            results["executed"],
            results["sirens"],
            results["lights"],
            results["failed"],
        )
        return results


def _parse_positive_float(value: Any) -> float | None:
    """解析为有限正数；``on``/``off``/空值/NaN/inf 一律返回 ``None``。"""
    import math

    try:
        parsed = float(value)
    except (TypeError, ValueError):  # fmt: skip
        return None
    if not math.isfinite(parsed) or parsed <= 0:
        return None
    return parsed


def _iso_now() -> str:
    from datetime import UTC, datetime

    now = datetime.now(UTC)
    return now.strftime("%Y-%m-%dT%H:%M:%S.") + f"{now.microsecond // 1000:03d}Z"
