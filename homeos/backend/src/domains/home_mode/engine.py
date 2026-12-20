from __future__ import annotations

import asyncio
import contextlib
import inspect
import json
import logging
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any

from .actions import HomeModeActivateState, HomeModeDeactivateResult, HomeModeSnapshotOutcome
from .linkage import HomeModeLinkageArbiter
from .presets import resolve_action_kind  # noqa: F401  (保持模块语义对齐，供调用方复用)  # pyright: ignore[reportUnusedImport]
from .runtime import assert_mode_actions_allowed, normalize_execution_mode, normalize_home_mode_json_array
from ...platform.core.db.exec import run_db
from ...platform.core.http.errors import bad_request
from ...platform.core.runtime.clock import iso_ms_or_none
from ...platform.core.runtime.params import non_negative_seconds
from ...platform.core.runtime.zoned_time import (
    date_from_zoned_wall_clock,
    home_mode_minute_key,
    normalize_home_mode_time_at,
    zoned_date_parts,
)

logger = logging.getLogger("homeos.home_mode.engine")


class HomeModeDeps:
    """激活 / 触发编排所需依赖集合（对齐 actions.internals / triggers.internals 的 deps）。

    ``request_activate`` / ``request_deactivate`` 是**回调进服务**（转换锁与「同组互斥 +
    快照恢复」那套编排只在服务里）：命名刻意带 ``request_`` —— 写成 ``activate`` 时，
    调用方很容易以为这是「另一条独立的激活通路」。
    """

    def __init__(self, service: Any) -> None:
        self._service = service

    # 日志
    def log(self, message: str) -> None:
        logger.info(message)

    def warn(self, message: str) -> None:
        logger.warning(message)

    # 数据访问
    async def find_mode(self, mode_id: str) -> dict[str, Any] | None:
        return await run_db(self._service._find_mode_row, mode_id)

    async def list_active_modes(self) -> list[dict[str, Any]]:
        return await run_db(self._service._list_active_modes)

    async def persist_time_occurrences(self, day: str, keys: dict[str, int]) -> None:
        """落盘「今日已触发的时间触发器」：重启后不再重放（见 runtime 的 occurrence store）。"""
        await self._service.persist_time_occurrences(day, keys)

    async def find_first_active(self) -> dict[str, Any] | None:
        return await run_db(self._service._find_first_active)

    async def switch_active_group(
        self,
        conflicting_modes: list[dict[str, Any]],
        conflict_restore: dict[str, HomeModeSnapshotOutcome],
        mode_id: str,
        snapshot: dict[str, Any],
    ) -> None:
        await run_db(
            self._service._switch_active_group,
            conflicting_modes,
            conflict_restore,
            mode_id,
            snapshot,
        )

    async def deactivate_in_db(
        self,
        mode_id: str,
        *,
        keep_snapshot: bool = False,
        snapshot: dict[str, Any] | None = None,
    ) -> None:
        await run_db(
            self._service._deactivate_in_db,
            mode_id,
            keep_snapshot=keep_snapshot,
            snapshot=snapshot,
        )

    async def clear_group_active(self, group_ids: list[str], incomplete: bool) -> None:
        await run_db(self._service._clear_group_active, group_ids, incomplete)

    async def get_active_mode(self) -> dict[str, Any] | None:
        return await run_db(self._service.get_active)

    async def get_active_modes(self) -> list[dict[str, Any]]:
        """全部激活模式（可跨互斥组）。

        触发器优先级必须按「同组」比较：只用 ``get_active_mode()``（全局主模式）时，
        多互斥组下目标组的真实对手常被漏掉，让位逻辑会整个失效。
        """
        return await run_db(self._service.get_active_modes)

    def get_active_mode_id(self) -> str | None:
        return self._service.get_active_mode_id()

    # 执行 / 集成
    async def call_service(self, domain: str, service: str, entity_id: str, data: dict[str, Any]) -> Any:
        return await self._service._call_service(domain, service, entity_id, data)

    async def fetch_entity_state(self, entity_id: str) -> dict[str, Any] | None:
        return await self._service._fetch_entity_state(entity_id)

    async def get_ha_status(self) -> dict[str, Any]:
        return await self._service._ha_connector.get_status()

    async def notify(self, level: str, message: str, source: str) -> Any:
        return await self._service._notify(level, message, source)

    async def set_security_mode(self, mode: str, source: str) -> bool:
        return await self._service._apply_security_mode(mode, source)

    async def get_security_mode(self) -> str | None:
        return await self._service._read_security_mode()

    def is_away_simulated_entity(self, entity_id: str) -> bool:
        return self._service.is_away_simulated_entity(entity_id)

    def get_presence_context(self) -> dict[str, Any]:
        """在场上下文：``presence`` 条件靠它求值（没有它条件永远不成立）。"""
        probe = self._service._is_anyone_home
        return {"atHome": bool(probe())} if callable(probe) else {}

    def is_baseline_settling(self) -> bool:
        """HA 连接静置期内返回真；触发链据此整体跳过（见 HomeModeService 同名方法）。"""
        return self._service.is_baseline_settling()

    async def emit_home_mode_event(self, name: str, payload: dict[str, Any]) -> None:
        await self._service._emit_home_mode_event(name, payload)

    def push_trigger_log(self, entry: dict[str, Any]) -> None:
        self._service._runtime_logs.push_trigger_log(entry)

    def record_execution(self, entry: dict[str, Any]) -> None:
        self._service._runtime_logs.record_execution(entry)

    # 配置 / 触发器
    @property
    def linkage_arbiter(self) -> HomeModeLinkageArbiter:
        return self._service.linkage_arbiter

    def get_home_mode_config(self) -> dict[str, Any]:
        return self._service._home_mode_cfg

    def get_security_config(self) -> dict[str, Any]:
        return self._service._security_cfg

    def get_apply_max_retries(self) -> int:
        return int(self._service._home_mode_cfg.get("applyMaxRetries") or 0)

    def get_trigger_cooldown_ms(self) -> int:
        return int(self._service._home_mode_cfg.get("triggerCooldownMs") or 60_000)

    def get_home_timezone(self) -> str | None:
        return self._service._home_timezone

    def is_leader(self) -> bool:
        return bool(self._service._is_leader())

    async def request_activate(self, mode_id: str, meta: dict[str, Any] | None = None) -> Any:
        """触发器路径请求激活：回调进服务的 ``activate``（那里有转换锁与同组互斥编排）。"""
        return await self._service.activate(mode_id, meta)

    async def request_deactivate(self, mode_id: str | None = None) -> Any:
        """触发器路径请求停用：回调进服务的 ``deactivate``。

        ``mode_id`` 必须显式传给「只退某一个组」的调用方：不传会退回内存指针指向的
        主模式（多互斥组下常常是另一个组），把不该退的模式退掉、该退的却还留着。
        """
        return await self._service.deactivate(mode_id)


async def dispatch_home_mode_notify(
    notification: Any | None,
    level: str,
    message: str,
    source: str,
) -> Any:
    """发送通知；返回通知结果。DND/关闭/失败返回 ``None``，调用方不得当成功。"""
    if notification is None:
        logger.info("[notify:%s] %s (%s)", level, message, source)
        return {"logged": True}
    try:
        result = notification.notify(level, message, source)
        if asyncio.iscoroutine(result):
            result = await result
        return result
    except Exception as exc:
        logger.warning("家庭模式通知发送失败: %s", exc)
        return None


async def apply_security_mode_or_fail(
    security_mode_setter: Any | None,
    mode: str,
    source: str,
) -> bool:
    """安防未注入时不能假成功，否则模式会「激活」却从未布防。"""
    if security_mode_setter is None:
        logger.warning("家庭模式安防动作失败: 安防模块未注入 (mode=%s source=%s)", mode, source)
        return False
    result = security_mode_setter(mode, source)
    if asyncio.iscoroutine(result):
        result = await result
    if isinstance(result, dict):
        return bool(result.get("success", True))
    return bool(result)


def _parse_json(raw: Any, fallback: Any) -> Any:
    if raw is None or raw == "":
        return fallback
    if isinstance(raw, (list, dict)):
        return raw
    try:
        return json.loads(raw)
    except (TypeError, ValueError):  # fmt: skip
        logger.debug("JSON 字段解析失败，按兜底值处理: %r", str(raw)[:80])
        return fallback


def _parse_json_loud(raw: Any, fallback: Any, *, field: str, mode_id: str) -> Any:
    """与 ``_parse_json`` 同口径，但解析失败**留日志**，不再静默返回兜底值。

    ``config`` 解析失败 = 这个模式的动作全丢了（激活后什么都不会发生）；
    ``triggers`` / ``conditions`` 解析失败 = 自动化静默失效。界面上它们看起来都正常，
    所以必须留下可查的线索。
    """
    if raw is None or raw == "":
        return fallback
    if isinstance(raw, (list, dict)):
        return raw
    try:
        return json.loads(raw)
    except (TypeError, ValueError) as error:
        logger.error(
            "家庭模式 %s 的 %s 字段不是合法 JSON（%s），已按兜底值处理",
            mode_id or "<unknown>",
            field,
            error,
        )
        return fallback


def coerce_int_field(raw: Any, key: str, default: int) -> int:
    """可选整数字段：非法值给 400 而不是让 ``int()`` 炸成 500。"""
    if raw is None or raw == "":
        return default
    if isinstance(raw, bool) or not isinstance(raw, (int, float, str)):
        bad_request(f"{key} 须为整数")
    try:
        return int(str(raw).strip()) if isinstance(raw, str) else int(raw)
    except (TypeError, ValueError):  # fmt: skip
        logger.warning("%s 不是整数，已拒绝写入: %r", key, raw)
        bad_request(f"{key} 须为整数")
    return default


def mode_to_dict(mode: Any) -> dict[str, Any]:
    """ORM 行 → 对外视图。"""
    mode_id = str(mode.id)
    return {
        "id": mode.id,
        "name": mode.name,
        "icon": mode.icon,
        "config": _parse_json_loud(mode.config, [], field="config", mode_id=mode_id),
        "triggers": _parse_json_loud(mode.triggers, None, field="triggers", mode_id=mode_id),
        "isActive": bool(mode.is_active),
        "deviceSnapshot": _parse_json(mode.device_snapshot, None),
        "sortOrder": mode.sort_order,
        "exclusiveGroup": mode.exclusive_group,
        "priority": mode.priority,
        # 自动回落分钟数（0 = 不回落）：过渡模式到期退回「日常」，不还原设备。
        "settleMinutes": int(getattr(mode, "settle_minutes", 0) or 0),
        # 条件组：None 表示无条件（旧行为）。
        "conditions": _parse_json_loud(mode.conditions, None, field="conditions", mode_id=mode_id),
        "executionMode": mode.execution_mode or "queued",
        "createdAt": iso_ms_or_none(mode.created_at),
        "updatedAt": iso_ms_or_none(mode.updated_at),
    }


def normalize_mode_fields(data: dict[str, Any]) -> dict[str, Any]:
    """写入前的字段归一（JSON 数组 + 动作白名单校验）。

    校验放在这里而不是 API 层：实体解绑后重写 ``config`` 走的是同一条路径，
    只在 API 层校验会漏掉它。
    """
    fields = dict(data)
    if "config" in fields:
        fields["config"] = normalize_home_mode_json_array(fields["config"], "config", True)
        assert_mode_actions_allowed(fields["config"])
    if "triggers" in fields:
        fields["triggers"] = normalize_home_mode_json_array(fields["triggers"], "triggers", False)
    if "conditions" in fields:
        fields["conditions"] = normalize_home_mode_json_array(fields["conditions"], "conditions", False)
    return fields


def build_mode_row(fields: dict[str, Any]) -> dict[str, Any]:
    """请求字段 → ``HomeMode(...)`` 的关键字参数。"""
    return {
        "name": str(fields.get("name") or ""),
        "icon": fields.get("icon") or "home",
        "config": json.dumps(fields.get("config") or [], ensure_ascii=False),
        "triggers": (
            json.dumps(fields["triggers"], ensure_ascii=False) if fields.get("triggers") is not None else None
        ),
        "sort_order": coerce_int_field(fields.get("sortOrder"), "sortOrder", 0),
        "exclusive_group": fields.get("exclusiveGroup") or "default",
        "priority": coerce_int_field(fields.get("priority"), "priority", 50),
        "settle_minutes": coerce_int_field(fields.get("settleMinutes"), "settleMinutes", 0),
        "conditions": json.dumps(fields["conditions"], ensure_ascii=False) if fields.get("conditions") else None,
        "execution_mode": normalize_execution_mode(fields.get("executionMode")),
    }


def _json_or_none(value: Any) -> str | None:
    return json.dumps(value, ensure_ascii=False) if value is not None else None


#: 部分更新：字段名 → 写入 ORM 行的函数（``fields`` 已归一）。
_MODE_FIELD_APPLIERS: dict[str, Any] = {
    "name": lambda row, value: setattr(row, "name", str(value)),
    "icon": lambda row, value: setattr(row, "icon", value),
    "config": lambda row, value: setattr(row, "config", json.dumps(value or [], ensure_ascii=False)),
    "triggers": lambda row, value: setattr(row, "triggers", _json_or_none(value)),
    "sortOrder": lambda row, value: setattr(row, "sort_order", coerce_int_field(value, "sortOrder", 0)),
    "exclusiveGroup": lambda row, value: setattr(row, "exclusive_group", value or "default"),
    "priority": lambda row, value: setattr(row, "priority", coerce_int_field(value, "priority", 50)),
    "settleMinutes": lambda row, value: setattr(row, "settle_minutes", coerce_int_field(value, "settleMinutes", 0)),
    "conditions": lambda row, value: setattr(row, "conditions", _json_or_none(value or None)),
    "executionMode": lambda row, value: setattr(row, "execution_mode", normalize_execution_mode(value)),
}


def apply_mode_fields(row: Any, fields: dict[str, Any]) -> None:
    """把已归一的部分更新字段写进 ORM 行。"""
    for key, apply_field in _MODE_FIELD_APPLIERS.items():
        if key in fields:
            apply_field(row, fields[key])


async def settle_home_mode(state: HomeModeActivateState, deps: Any, mode_id: str) -> HomeModeDeactivateResult:
    """让过渡模式到期失效：清激活标记与快照，不还原设备。

    快照必须一起清：回落不还原设备，留着快照只会变成无法解释的「待恢复设备」。
    回落是正常生命周期终点，不是失败 —— 日志记成功、不触发回滚、不发 warning。
    """
    mode = await deps.find_mode(mode_id)
    if mode is None or not mode.get("isActive"):
        return {"success": True, "modeId": mode_id, "active": False, "message": "模式已不在生效"}
    group = mode.get("exclusiveGroup") or "default"
    active_modes = await deps.list_active_modes()
    group_ids = [m["id"] for m in active_modes if (m.get("exclusiveGroup") or "default") == group]
    await deps.clear_group_active(group_ids, False)
    still_active = await deps.find_first_active()
    state.set_active_mode_id(still_active["id"] if still_active else None)
    if not still_active:
        deps.linkage_arbiter.release()
    minutes = int(mode.get("settleMinutes") or 0)
    message = f"「{mode['name']}」{minutes} 分钟已到，自动回落（设备保持现状）"
    deps.push_trigger_log(
        {"modeId": mode_id, "modeName": mode["name"], "source": "auto_settle", "reason": message, "success": True}
    )
    await deps.emit_home_mode_event(
        "homeMode.deactivated",
        {
            "modeId": mode_id,
            "exclusiveGroup": group,
            "settled": True,
            "remainingActiveModeIds": [m["id"] for m in await deps.list_active_modes() if m["id"] != mode_id],
        },
    )
    deps.log(f"模式 {mode['name']} 自动回落，设备保持当前状态")
    return {
        "success": True,
        "modeId": mode_id,
        "modeName": mode["name"],
        "active": False,
        "settled": True,
        "exclusiveGroup": group,
        "message": message,
    }


#: 时间触发器的补偿窗口：定时检查若被阻塞 / 服务重启跨过了 HH:MM，在这个窗口内仍会补触发一次；超过窗口视为「已经错过」，不再回放几小时前的模式。
TIME_TRIGGER_GRACE_MINUTES = 10


_AWAY_NAME_RE = __import__("re").compile(r"离家|away|外出|vacation", __import__("re").IGNORECASE)


@dataclass
class HomeModeTriggerBinding:
    mode_id: str
    mode_name: str
    trigger: dict[str, Any]


@dataclass
class HomeModeTriggersState:
    trigger_bindings: list[HomeModeTriggerBinding] = field(default_factory=list)
    cached_modes: list[dict[str, Any]] = field(default_factory=list)
    trigger_cooldown: dict[str, int] = field(default_factory=dict)
    last_time_trigger_minute: str = ""
    #: 已触发过的时间触发器 occurrence：``mode_id@HH:MM@YYYY-MM-DD``。用它替代「当前分钟相等」判定，错过一整分钟也能在宽限期内补触发。
    fired_time_occurrences: dict[str, int] = field(default_factory=dict)
    #: occurrence 集合所属的自然日（跨天时清空，避免无界增长）。
    time_occurrence_day: str = ""
    calendar_away: bool = False
    #: 日历外出**开始时**还处于激活态的模式 id 集合（可能跨多个互斥组）。只记内存指针会漏掉「另一个互斥组同时激活」的模式，外出结束后它就永远留在激活态。
    pre_away_mode_ids: list[str] = field(default_factory=list)
    #: 持续判定（``forSeconds``）的待触发定时器：key 是「模式:类型:实体」。回落时必须取消，否则「开一下就关」的门磁仍会在到点时触发。
    hold_timers: dict[str, Any] = field(default_factory=dict)
    #: 定时器到点后创建的异步任务（持有引用防止被 GC 提前回收）。
    hold_tasks: set[Any] = field(default_factory=set)


def _read_json_array(raw: Any, *, mode_id: str = "") -> list[Any]:
    """把 triggers 列解析成数组；解析失败**留日志**而不是静默当成空触发列表。

    静默返回 `[]` 的后果是「这个模式的自动化从此再也不会触发」，而界面上它看起来一切正常
    （触发器还在那里、开关也是开的）——用户只会觉得「不灵了」，排查时没有任何线索。
    """
    if raw is None:
        return []
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
        except (TypeError, ValueError) as error:
            logger.error(
                "家庭模式 %s 的 triggers 字段不是合法 JSON（%s），已按空触发处理：该模式的自动化不会生效",
                mode_id or "<unknown>",
                error,
            )
            return []
    else:
        parsed = raw
    return parsed if isinstance(parsed, list) else []


def can_fire_home_mode_trigger(cooldown_map: dict[str, int], key: str, cooldown_ms: int) -> bool:
    """只做冷却判定，不消费冷却。动作真正执行后才调用 ``mark_home_mode_trigger_fired``。"""
    import time

    last = cooldown_map.get(key) or 0
    now = int(time.time() * 1000)
    return now - last >= cooldown_ms


def mark_home_mode_trigger_fired(cooldown_map: dict[str, int], key: str) -> None:
    """动作成功后消费一次冷却窗口。"""
    import time

    cooldown_map[key] = int(time.time() * 1000)


def prune_home_mode_trigger_cooldown(cooldown_map: dict[str, int], max_age_ms: int = 24 * 3600_000) -> None:
    import time

    cutoff = int(time.time() * 1000) - max_age_ms
    for key in [k for k, ts in cooldown_map.items() if ts < cutoff]:
        del cooldown_map[key]


def parse_home_mode_trigger_bindings(
    modes: list[dict[str, Any]],
) -> list[HomeModeTriggerBinding]:
    bindings: list[HomeModeTriggerBinding] = []
    for mode in modes:
        raw_triggers = mode.get("triggers")
        if not raw_triggers:
            continue
        triggers = _read_json_array(raw_triggers, mode_id=str(mode.get("id") or ""))
        for trigger in triggers:
            if not isinstance(trigger, dict) or not trigger.get("type"):
                continue
            if trigger["type"] in ("manual", "calendar_away"):
                continue
            if trigger.get("enabled") is False:
                continue
            if trigger["type"] in ("lock_unlock", "state") and not str(trigger.get("entityId") or "").strip():
                # 历史配置里可能有解绑后残留的空 entityId：留着会被状态事件当成通配符，在加载绑定这一步就丢掉，比在每次事件里判空更稳。
                logger.warning(
                    "忽略缺少 entityId 的家庭模式触发器 mode=%s type=%s",
                    mode.get("id"),
                    trigger["type"],
                )
                continue
            bindings.append(HomeModeTriggerBinding(mode_id=mode["id"], mode_name=mode["name"], trigger=trigger))
    return bindings


def resolve_calendar_away_mode(modes: list[dict[str, Any]]) -> dict[str, Any] | None:
    marked = None
    for mode in modes:
        triggers = _read_json_array(mode.get("triggers"), mode_id=str(mode.get("id") or ""))
        if any(
            isinstance(t, dict)
            and t.get("enabled") is not False
            and (t.get("type") == "calendar_away" or t.get("calendarAway") is True)
            for t in triggers
        ):
            marked = mode
            break
    if marked is not None:
        return marked
    return next((m for m in modes if _AWAY_NAME_RE.search(str(m.get("name") or ""))), None)


async def _fire_triggered_home_mode(
    state: HomeModeTriggersState,
    deps: Any,
    binding: HomeModeTriggerBinding,
    reason: str,
    meta: dict[str, Any] | None = None,
) -> bool:
    """尝试按触发绑定激活模式。

    返回值语义：``True`` 表示「本次不需要再重试」（已激活 / 让位 / 冷却中 / 激活成功），
    ``False`` 表示激活失败且应当允许在宽限期内重试。调用方据此决定是否消费冷却与
    记录时间触发 occurrence —— 消费早了会让一次失败把整天的自动化吞掉。
    """
    # 「本次模式是否已在激活态」必须读库：多互斥组下内存指针只指向其中一个，拿指针判断会把「另一个组里已经激活的同名模式」当成未激活，于是反复走一遍激活流程（幂等但空转、还会占掉冷却），日历 / 在场链路也会据此误判。
    active_modes = await deps.get_active_modes()
    if any(str(mode.get("id")) == binding.mode_id for mode in active_modes):
        return True
    key = f"{binding.mode_id}:{binding.trigger.get('type')}:{reason}"
    if not can_fire_home_mode_trigger(state.trigger_cooldown, key, deps.get_trigger_cooldown_ms()):
        return True
    incoming = await deps.find_mode(binding.mode_id)
    if not incoming:
        return True
    incoming_group = incoming.get("exclusiveGroup") or "default"
    # 只在**同一个互斥组**里比优先级：全局主模式可能属于另一个组，拿它当对手会让「同组互斥 + 优先级让位」在多互斥组下完全失效（低优先级模式直接顶掉同组高优先级）。
    active = next(
        (
            mode
            for mode in active_modes
            if mode["id"] != binding.mode_id and (mode.get("exclusiveGroup") or "default") == incoming_group
        ),
        None,
    )
    if active is not None:
        incoming_priority = incoming.get("priority")
        active_priority = active.get("priority")
        # 严格小于才让位：同优先级视为「后触发的意图更新」，必须能切过去。用 ``<=`` 会让两个预置模式（回家 / 离家，都没配 priority，默认都是 50）同组互斥时永远卡在离家：回家开锁的触发器被判定为「让位」，家里保持关灯 +布防，下一次移动就触发入侵告警。
        if (50 if incoming_priority is None else incoming_priority) < (
            50 if active_priority is None else active_priority
        ):
            # 已评估但按优先级让位，同样消费冷却，避免每个状态变更都重复查库。
            mark_home_mode_trigger_fired(state.trigger_cooldown, key)
            return True
    deps.log(f"触发器激活模式 [{binding.mode_name}]: {reason}")
    result = await deps.request_activate(
        binding.mode_id,
        {
            "source": (meta or {}).get("source", "trigger"),
            "reason": (meta or {}).get("reason", reason),
        },
    )
    if isinstance(result, dict) and result.get("success") is False:
        deps.warn(f"触发器激活模式失败，保留冷却窗口等待重试: {binding.mode_name}")
        return False
    # 冷却只在动作真正执行后消费：activate 抛错时可立即重试，不被冷却挡住。
    mark_home_mode_trigger_fired(state.trigger_cooldown, key)
    return True


async def check_home_mode_time_triggers(state: HomeModeTriggersState, deps: Any) -> None:
    if not deps.is_leader():
        return
    now = datetime.now(UTC)
    timezone_name = (deps.get_home_timezone() or "").strip() or None
    minute_key = home_mode_minute_key(now, timezone_name)
    if minute_key == state.last_time_trigger_minute:
        return
    parts = zoned_date_parts(now, timezone_name)
    weekday = parts["weekday"]
    day_key = f"{parts['year']:04d}-{parts['month']:02d}-{parts['day']:02d}"
    if state.time_occurrence_day != day_key:
        state.fired_time_occurrences.clear()
        state.time_occurrence_day = day_key
        # 跨天清空也要落盘：否则重启后读到昨天的记录，当天触发会被当成「已触发」跳过。
        persist = getattr(deps, "persist_time_occurrences", None)
        if callable(persist):
            with contextlib.suppress(Exception):
                # 依赖口允许同步桩：``callable()`` 窄化后返回类型退化成 ``object``，无条件 await 既过不了类型检查，也会在同步实现上抛 TypeError。
                pending = persist(day_key, {})
                if inspect.isawaitable(pending):
                    await pending

    # 日出日落只在这批绑定里真的存在时才去读 sun.sun（避免每轮都多一次取数）。
    sun = await _read_sun_state(state, deps)
    for binding in state.trigger_bindings:
        await _handle_time_binding(state, deps, binding, now, parts, weekday, day_key, sun)
    # 只有整轮求值完成后才标记该分钟已处理：中途异常不会吞掉本分钟的触发机会。
    state.last_time_trigger_minute = minute_key


#: 日出 / 日落：HA ``sun.sun`` 的候选属性（不同版本命名不同）。
_SUN_ATTRIBUTE_KEYS: dict[str, tuple[str, ...]] = {
    "sunrise": ("next_dawn", "next_rising", "next_sunrise"),
    "sunset": ("next_dusk", "next_setting", "next_sunset"),
}


def sun_event_hhmm(
    sun: dict[str, Any] | None, event: str, offset_minutes: int, timezone_name: str | None = None
) -> str | None:
    """``sun.sun`` → 加上偏移后的 ``HH:mm``（**家庭时区**墙钟）。

    必须按家庭时区取时分：``next_dusk`` 带的是 UTC 偏移，容器本地时区又常常是 UTC+8，
    直接取 ``.hour`` 会把「日落后 3 分钟」算成「8 小时后」——触发窗口整体错位。

    读不到太阳时间时返回 ``None``：调用方跳过本次求值并留日志，**绝不**退回到
    「固定 06:00 / 18:00」这种猜测 —— 冬夏差两小时，猜错就是天没黑就开灯。
    """
    if not isinstance(sun, dict):
        return None
    attrs = sun.get("attributes")
    if not isinstance(attrs, dict):
        return None
    keys = _SUN_ATTRIBUTE_KEYS.get(event)
    if not keys:
        return None
    raw = next((attrs.get(key) for key in keys if attrs.get(key)), None)
    if not raw:
        return None
    try:
        moment = datetime.fromisoformat(str(raw))
    except ValueError:
        logger.warning("无法解析 sun.sun 的 %s 时间: %r", event, raw)
        return None
    if moment.tzinfo is None:
        moment = moment.replace(tzinfo=UTC)
    shifted = moment + timedelta(minutes=offset_minutes)
    if timezone_name:
        try:
            from zoneinfo import ZoneInfo

            shifted = shifted.astimezone(ZoneInfo(timezone_name))
        except Exception:
            logger.debug("家庭时区无效，日出日落时刻按原偏移取时分: %s", timezone_name)
    return f"{shifted.hour:02d}:{shifted.minute:02d}"


def _time_binding_due(
    binding: HomeModeTriggerBinding,
    now: datetime,
    parts: dict[str, Any],
    weekday: int,
    timezone_name: str | None,
    sun: dict[str, Any] | None = None,
) -> tuple[str, str] | None:
    """该绑定本次是否到期；到期返回 ``(at, occurrence)``，否则 ``None``。

    支持两类时刻：

    - ``type: "time"``：固定 ``HH:mm``；
    - ``type: "sun"``：``event: sunrise|sunset`` + ``offsetMinutes``（±180），
      时刻取自 ``sun.sun`` 的 ``next_dawn`` / ``next_dusk``。

    判据是「现在是否已过 occurrence」而不是「分钟是否恰好相等」：后者在事件循环被
    阻塞或服务重启跨过该分钟时会永久漏触发（当天再也不会补）。
    """
    trigger = binding.trigger
    kind = trigger.get("type")
    if kind not in ("time", "sun"):
        return None
    days = trigger.get("days")
    # ``days`` 是 JS ``getDay()`` 口径的整数（0=周日 … 6=周六），与 zoned_date_parts 一致。
    if isinstance(days, list) and days and weekday not in days:
        return None
    if kind == "sun":
        event = str(trigger.get("event") or "sunrise").strip().lower()
        try:
            offset = int(trigger.get("offsetMinutes") or 0)
        except (TypeError, ValueError):  # fmt: skip
            logger.debug("日出日落偏移不是整数，按 0 处理: %r", trigger.get("offsetMinutes"))
            offset = 0
        offset = max(-180, min(180, offset))
        resolved = sun_event_hhmm(sun, event, offset, timezone_name)
        if resolved is None:
            # 太阳时间不可用：本轮跳过（不猜）。
            return None
        at = resolved
    else:
        raw_at = trigger.get("at")
        if not isinstance(raw_at, str) or not raw_at:
            return None
        at = normalize_home_mode_time_at(raw_at.strip())
    if not at:
        return None
    hour, minute = (int(item) for item in at.split(":", 1))
    due_at = date_from_zoned_wall_clock(timezone_name, parts["year"], parts["month"], parts["day"], hour, minute)
    delay = now - due_at
    if delay < timedelta(0) or delay > timedelta(minutes=TIME_TRIGGER_GRACE_MINUTES):
        return None
    label = f"sun:{trigger.get('event')}@{at}" if kind == "sun" else at
    return at, f"{binding.mode_id}@{label}@{parts['year']:04d}-{parts['month']:02d}-{parts['day']:02d}"


async def _read_sun_state(state: HomeModeTriggersState, deps: Any) -> dict[str, Any] | None:
    """按需读取 ``sun.sun``（只有存在日出/日落绑定时才取）。"""
    if not any(binding.trigger.get("type") == "sun" for binding in state.trigger_bindings):
        return None
    probe = getattr(deps, "fetch_entity_state", None)
    if not callable(probe):
        return None
    try:
        # 同上：``callable()`` 窄化把返回类型退化成 ``object``，用 ``isawaitable``兜住同步桩（内存实现直接给 dict），也避免无条件 await 的类型告警。
        pending = probe("sun.sun")
        if inspect.isawaitable(pending):
            pending = await pending
        return pending if isinstance(pending, dict) else None
    except Exception:
        logger.debug("读取 sun.sun 失败，日出/日落触发本轮跳过", exc_info=True)
        return None


async def _handle_time_binding(
    state: HomeModeTriggersState,
    deps: Any,
    binding: HomeModeTriggerBinding,
    now: datetime,
    parts: dict[str, Any],
    weekday: int,
    day_key: str,
    sun: dict[str, Any] | None = None,
) -> None:
    """单个时间绑定的求值与执行（异常只影响自身）。"""
    due = _time_binding_due(binding, now, parts, weekday, (deps.get_home_timezone() or "").strip() or None, sun)
    if due is None:
        return
    at, occurrence_key = due
    if occurrence_key in state.fired_time_occurrences:
        return
    try:
        fired = await _fire_triggered_home_mode(state, deps, binding, f"time@{at}")
    except Exception:  # 仲裁拒绝 / 模式暂不可用：记录后继续下一个绑定
        logger.warning("时间触发器执行失败: mode=%s at=%s", binding.mode_id, at, exc_info=True)
        return
    if fired:
        # 只有整轮动作成功（activate 未抛错且未返回 success=False）才记 occurrence，失败可在宽限期内重试。
        state.fired_time_occurrences[occurrence_key] = 1
        # 落盘：进程在宽限期内重启（傍晚发版）时，新进程要能知道这次已经执行过 ——否则模式脚本 / 场景 / 锁阀会被重放第二遍。落盘失败不影响本次触发。
        persist = getattr(deps, "persist_time_occurrences", None)
        if callable(persist):
            with contextlib.suppress(Exception):
                pending = persist(state.time_occurrence_day, dict(state.fired_time_occurrences))
                if inspect.isawaitable(pending):
                    await pending


async def handle_home_mode_state_trigger(state: HomeModeTriggersState, deps: Any, event: dict[str, Any]) -> None:
    if not deps.is_leader():
        return
    # 重连/冷启动静置期：这一窗口内的状态变更来自快照补齐或首轮上报，没有可信的「旧态 → 新态」语义。默认「回家模式」以 `lock_unlock` 为触发，若不抑制，进程重启时门锁当前就是 unlocked 也会被判成一次「刚开锁」并直接布防。
    settle_check = getattr(deps, "is_baseline_settling", None)
    if callable(settle_check) and settle_check():
        logger.debug("HA 连接静置期内跳过家庭模式状态触发器: entity=%s", event.get("entity_id"))
        return
    entity_id = event.get("entity_id")
    new_state = (event.get("new_state") or {}).get("state")
    old_state = (event.get("old_state") or {}).get("state")
    if not new_state or new_state == old_state:
        return
    if deps.is_away_simulated_entity(str(entity_id or "")):
        # 离家模拟自己开关的灯不是「有人到家」：否则度假期间每轮模拟都会撤防/切居家。
        logger.info("跳过离家模拟实体触发的家庭模式状态触发器: %s → %s", entity_id, new_state)
        return

    for binding in state.trigger_bindings:
        await _handle_state_binding(state, deps, binding, str(entity_id or ""), old_state, new_state)


async def _handle_state_binding(
    state: HomeModeTriggersState,
    deps: Any,
    binding: HomeModeTriggerBinding,
    entity_id: str,
    old_state: Any,
    new_state: str,
) -> None:
    """单个状态绑定的匹配判定与（可选的）持续判定派发。

    抽成函数是为了让 ``handle_home_mode_state_trigger`` 保持「前置抑制 + 遍历」两层结构：
    锁边沿与 state 边沿的判据各自有 4–5 个分支，堆在遍历里会同时抬高圈复杂度与可读性成本。

    ``forSeconds`` 的语义是「状态进入匹配后**持续**满足这么久才触发」：进入匹配时起一个
    定时复核，回落时取消。它不是冷却 —— 冷却管「触发后多久内别再触发」，这里管
    「触发条件本身要不要再等一等」。典型用途：`门磁开` 持续 5 分钟才判定「门没关」，
    而不是一开就报警。
    """
    trigger = binding.trigger
    if not _state_binding_matches(trigger, entity_id, old_state, new_state):
        _cancel_hold(state, binding)
        return
    hold_seconds = non_negative_seconds(trigger.get("forSeconds"))
    reason = f"{trigger.get('type')}:{entity_id}→{new_state}"
    if hold_seconds <= 0:
        await _fire_triggered_home_mode(state, deps, binding, reason)
        return
    _schedule_hold(state, deps, binding, entity_id, new_state, hold_seconds, reason)


def _state_binding_matches(trigger: dict[str, Any], entity_id: str, old_state: Any, new_state: str) -> bool:
    """该状态绑定是否在本次事件上进入匹配（只判定，不执行）。"""
    trigger_type = trigger.get("type")
    if trigger_type == "lock_unlock":
        bound_lock = str(trigger.get("entityId") or "").strip()
        if not bound_lock:
            # 空 entityId 绝不能当通配符：一旦被当成「任意锁」，删掉前门锁之后任意一把锁解锁都会激活回家模式。跳过并留日志。
            logger.warning("跳过缺少 entityId 的 lock_unlock 触发器 trigger=%s", trigger)
            return False
        # 必须是**锁本体**从 locked → unlocked 的真实边沿。缺旧态时（首次观测、快照补齐、实体重建）一律不触发 —— 那不是「有人开了门」。
        if old_state != "locked":
            return False
        return bound_lock == entity_id and entity_id.startswith("lock.") and new_state == "unlocked"
    if trigger_type != "state" or trigger.get("entityId") != entity_id:
        return False
    if trigger.get("to") and new_state != trigger["to"]:
        return False
    if trigger.get("from") and old_state != trigger["from"]:
        return False
    # 只声明了 `to` 的触发器依赖「真的发生了这次变化」。没有旧态说明这是首次观测（冷启动 / 重连补齐），不是边沿，跳过。
    return not (trigger.get("to") and not trigger.get("from") and old_state is None)


def _hold_key(binding: HomeModeTriggerBinding) -> str:
    trigger = binding.trigger
    return f"{binding.mode_id}:{trigger.get('type')}:{trigger.get('entityId')}"


def _cancel_hold(state: HomeModeTriggersState, binding: HomeModeTriggerBinding) -> None:
    """回落时取消待触发的持续判定（否则「开一下就关」的门磁仍会触发）。"""
    handle = state.hold_timers.pop(_hold_key(binding), None)
    if handle is not None:
        handle.cancel()


def cancel_home_mode_holds(state: HomeModeTriggersState, *, cancel_tasks: bool = True) -> list[Any]:
    """取消全部待触发的持续判定定时器；返回被取消的到点任务供调用方 await 收尾。

    ``cancel_tasks=False`` 只取消尚未到点的定时器，让已经到点、正在激活模式的异步任务自然收尾
    （触发器配置热更新时不应拦腰掐断一次进行中的模式激活）。
    """
    for handle in state.hold_timers.values():
        handle.cancel()
    state.hold_timers.clear()
    if not cancel_tasks:
        return []
    tasks = list(state.hold_tasks)
    state.hold_tasks.clear()
    for task in tasks:
        task.cancel()
    return tasks


def _schedule_hold(
    state: HomeModeTriggersState,
    deps: Any,
    binding: HomeModeTriggerBinding,
    entity_id: str,
    new_state: str,
    hold_seconds: float,
    reason: str,
) -> None:
    """起一个持续判定定时器；同一绑定已有定时器时不重复起。"""
    key = _hold_key(binding)
    existing = state.hold_timers.get(key)
    if existing is not None and not existing.cancelled():
        return
    loop = asyncio.get_running_loop()

    async def _fire_after_hold() -> None:
        state.hold_timers.pop(key, None)
        # 定时到点后再确认一次：这段时间里实体可能已经回落，或者 HA 已断开。
        try:
            current = await deps.fetch_entity_state(entity_id)
        except Exception:
            logger.debug("持续判定复核读取状态失败，跳过本次触发: %s", entity_id, exc_info=True)
            current = None
        if not current or str(current.get("state") or "") != new_state:
            logger.debug("持续判定到点时状态已变化，跳过触发: %s", entity_id)
            return
        await _fire_triggered_home_mode(state, deps, binding, reason)

    def _on_timeout() -> None:
        task = loop.create_task(_fire_after_hold())
        state.hold_tasks.add(task)
        task.add_done_callback(state.hold_tasks.discard)

    state.hold_timers[key] = loop.call_later(hold_seconds, _on_timeout)


async def handle_home_mode_presence_arrive(state: HomeModeTriggersState, deps: Any, data: dict[str, Any]) -> None:
    if not deps.is_leader():
        return
    if not data.get("atHome"):
        return
    for binding in state.trigger_bindings:
        if binding.trigger.get("type") != "arrive_home":
            continue
        await _fire_triggered_home_mode(state, deps, binding, f"arrive_home:{data.get('name') or 'member'}")


async def _activate_calendar_away_mode(state: HomeModeTriggersState, deps: Any, away_mode: dict[str, Any]) -> None:
    deps.log(f"日历外出事件触发,激活模式: {away_mode['name']}")
    await _fire_triggered_home_mode(
        state,
        deps,
        HomeModeTriggerBinding(
            mode_id=away_mode["id"],
            mode_name=away_mode["name"],
            trigger={"type": "calendar_away", "enabled": True},
        ),
        "calendar_away",
        {"source": "calendar", "reason": "日历外出事件"},
    )


async def _restore_modes_after_away(state: HomeModeTriggersState, deps: Any, away_id: str, away_name: str) -> None:
    """日历外出结束：先退出外出模式，再恢复先前激活的模式。

    顺序不能反：① 先前模式在同一个互斥组时会顶掉外出模式，但快照回放顺序被打乱；
    ② 先前模式在**另一个**组时根本顶不掉，外出模式从此一直激活。
    """
    deps.log(f"日历外出结束,退出模式: {away_name}")
    await deps.request_deactivate(away_id)
    for restore_id in [mid for mid in state.pre_away_mode_ids if mid and mid != away_id]:
        restore_mode = await deps.find_mode(restore_id)
        if not restore_mode:
            continue
        deps.log(f"日历外出结束,恢复先前模式: {restore_mode['name']}")
        await deps.request_activate(
            restore_mode["id"],
            {"source": "calendar", "reason": "日历外出结束，恢复先前模式"},
        )


async def handle_home_mode_calendar_away(state: HomeModeTriggersState, deps: Any, data: dict[str, Any]) -> None:
    if not deps.is_leader():
        return
    away = bool(data.get("away"))
    # 激活态必须读库（可跨互斥组）：内存指针只指向「优先级最高的那一个」，用它判「是否已激活 / 该退哪一个」会让另一个组的外部模式残留（退出后仍占着激活态）。
    active_ids = {str(mode.get("id")) for mode in await deps.get_active_modes()}
    if away and not state.calendar_away:
        state.pre_away_mode_ids = sorted(active_ids)
    state.calendar_away = away
    away_mode = resolve_calendar_away_mode(state.cached_modes)
    if away_mode is None:
        if not away:
            state.pre_away_mode_ids = []
        return
    away_id = str(away_mode["id"])
    try:
        if away:
            if away_id not in active_ids:
                await _activate_calendar_away_mode(state, deps, away_mode)
        elif away_id in active_ids:
            await _restore_modes_after_away(state, deps, away_id, away_mode["name"])
            state.pre_away_mode_ids = []
    except Exception as exc:
        deps.warn(f"日历联动模式失败: {exc}")


async def handle_home_mode_everyone_left(state: HomeModeTriggersState, deps: Any) -> None:
    if not deps.is_leader():
        return
    bindings = [b for b in state.trigger_bindings if b.trigger.get("type") == "all_leave"]
    if not bindings:
        return
    # 逐条隔离：一个绑定被仲裁拒绝不该让其余「全员离家」绑定失去这次触发机会。
    for binding in bindings:
        try:
            await _fire_triggered_home_mode(state, deps, binding, "all_leave")
        except Exception as exc:  # 单条失败只影响自身
            deps.warn(f"自动离家模式触发失败（mode={binding.mode_id}）: {exc}")
