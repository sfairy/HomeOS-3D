"""入侵告警与危险传感器联动：触发边沿判定、基线保护、告警派发与危险自动处置。"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from typing import Any

from .bus import LocalEventBus
from .layout import (
    load_active_project_layout,
    parse_hazard_layout_bindings,
    resolve_bound_hazard_kind,
    resolve_numeric_hazard_threshold,
    run_hazard_auto_actions,
    summarize_hazard_action_failures,
)
from .linkage_policy import EntryDelayController
from .panel_detection import (
    RECONNECT_BASELINE_WARMUP_SECONDS,
    classify_hazard_sensor,
    is_security_alarm_trigger,
    is_security_trigger_candidate,
    is_transient_state,
    parse_positive_float,
)
from .panel_state import SecurityPanelStateHelper
from .zones import should_zone_alarm_in_mode
from ...platform.entity.domain import get_entity_domain
from ...platform.runtime.clock import iso_now_ms

logger = logging.getLogger("homeos.security.panel")


class SecurityAlarmHelper:
    def __init__(
        self,
        *,
        session_factory,
        bus: LocalEventBus,
        ha_connector,
        state_helper: SecurityPanelStateHelper,
        config_reader: Callable[[], dict[str, Any]],
        config_reader_async: Callable[[], Awaitable[dict[str, Any]]] | None = None,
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
        self._config_reader_async = config_reader_async
        self._get_current_mode = get_current_mode
        self._get_zones = get_zones
        self._get_armed_at = get_armed_at
        self._is_zone_alarm_in_cooldown = is_zone_alarm_in_cooldown
        self._set_zone_alarm_cooldown = set_zone_alarm_cooldown
        self._safety_last_alarm: dict[str, int] = {}
        # 进程刚启动、还没走满一个 HA 连接周期时，同样按「建立基线」处理：启动瞬间补发的状态里没有真实的触发边沿。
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
            False,
        ):
            return False
        return not self._is_baseline_event(entity_id, old_state, new_state)

    async def _read_config_async(self) -> dict[str, Any]:
        if self._config_reader_async is not None:
            return await self._config_reader_async()
        return self._config_reader()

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
        # 已保存的区域配置可能含「家电运行状态」实体（水流、冰箱门…）。它们以危险源/门窗关键词命名，但触发的是设备自身状态，不能算入侵。
        if not self._is_real_alarm_edge(entity_id, new_state_obj, old_state, new_state):
            return

        config = await self._read_config_async()
        cooldown_sec = int(config.get("sensorAlertCooldownSec") or 0)
        zones_to_alert = (
            triggered
            if cooldown_sec <= 0
            else [z for z in triggered if not self._is_zone_alarm_in_cooldown(str(z.get("id")))]
        )
        if not zones_to_alert:
            return

        # 进入延时（门/窗/锁生效，人体传感器不延迟）：见 security/entry_delay.py。冷却必须等真正告警时再写**：撤防会取消 pending，而旧顺序在 pending 之前就把区域冷却消耗掉了 —— 用户正常回家并撤防后，冷却窗口内的一次真实入侵会被静默吞掉。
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
                "timestamp": iso_now_ms(),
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
        config = await self._read_config_async()
        if config.get("hazardAutoActions") is False:
            # 用户关掉了自动处置：只告警，不碰阀门 / 排风。绑定仍然保留，重新打开开关即恢复（比要求用户删掉 3D 布局里的绑定友好得多）。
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
        is_binary_on = new_state in ("on", "wet", "open", "detected")
        numeric_value = None if is_binary_on else parse_positive_float(new_state)
        if not is_binary_on and numeric_value is None:
            return

        _, layout = await asyncio.to_thread(load_active_project_layout, self._session_factory)
        bindings = parse_hazard_layout_bindings(layout)

        hazard = classify_hazard_sensor(entity_id, new_state_obj.get("attributes") or {}, new_state)
        numeric_threshold: float | None = None
        if not hazard:
            hazard = resolve_bound_hazard_kind(entity_id, bindings)
        if hazard and not is_binary_on:
            # 数值型实体必须有显式阈值：燃气表累计用量（0.02 m³）、水流量这类表计任意 >0 的读数都不是泄漏，按「>0 即危险」会误关阀并触发紧急场景。
            numeric_threshold = resolve_numeric_hazard_threshold(entity_id, bindings)
            if numeric_threshold is None:
                logger.debug("危险判定跳过：%s 为数值型实体但未配置 hazardNumericThresholds", entity_id)
                return
            if numeric_value is None or numeric_value < numeric_threshold:
                return
            old_numeric = parse_positive_float(old_state)
            # 已经高于阈值说明是持续读数（表计周期性上报），不是新的泄漏边沿。
            if old_numeric is not None and old_numeric >= numeric_threshold:
                return
        if not hazard:
            return
        baseline = self._is_baseline_event(entity_id, old_state, new_state)  # 重启 / 首次上报常无 old_state
        if baseline:  # 已在危险态也必须动作：不按基线丢弃，否则重启期间正在漏气也不关阀
            logger.warning("安全告警：%s 基线补发时已在危险态 %s，按真实告警处理", entity_id, new_state)

        now = int(time.time() * 1000)
        config = await self._read_config_async()
        cooldown_ms = int(config.get("sensorAlertCooldownSec") or 0) * 1000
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
                "timestamp": iso_now_ms(),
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


__all__ = [
    "SecurityAlarmHelper",
]