from __future__ import annotations

import asyncio
import contextlib
import logging
import math
import os
import time
from collections.abc import Awaitable, Callable
from datetime import datetime
from typing import Any

from .validation import ModeActionRejected, validate_mode_actions
from ...platform.core.db.runtime_kv import load_runtime_kv, persist_runtime_kv
from ...platform.core.http.errors import api_error, bad_request
from ...platform.core.runtime.zoned_time import normalize_home_mode_time_at

logger = logging.getLogger("homeos.home_mode.runtime")

# ===== activation.py =====
EXECUTION_MODES = frozenset({"queued", "single", "restart"})


def normalize_execution_mode(raw: Any) -> str:
    """执行模式归一：非法值回落 ``queued``（旧行为）。"""
    value = str(raw or "").strip().lower()
    return value if value in EXECUTION_MODES else "queued"


async def resolve_execution_mode(fetch_mode: Any, mode_id: str) -> str:
    """读取模式的执行模式；读不到时按 ``queued``（旧行为）处理。

    诊断性读取失败不能阻断激活，但必须留痕 —— 否则「这次为什么排队而不是重启」
    只能靠猜。
    """
    try:
        mode = await fetch_mode(mode_id)
    except Exception:  # 诊断读取失败不能阻断激活
        logger.debug("读取模式执行模式失败，按 queued 处理: %s", mode_id, exc_info=True)
        mode = None
    return normalize_execution_mode((mode or {}).get("executionMode"))


async def run_with_execution_mode(
    mode_id: str,
    *,
    execution_mode: str,
    lock: asyncio.Lock,
    current_task_holder: list[asyncio.Task | None],
    run: Callable[[], Awaitable[Any]],
) -> Any:
    """按执行模式调用一次 ``run()``。

    ``current_task_holder`` 是一个单元素列表，用来让 ``restart`` 找到「进行中的那个任务」
    —— 服务对象上不需要再挂一个可变字段，编排逻辑也因此可以独立测试。
    """
    if execution_mode == "restart":
        current = current_task_holder[0]
        if current is not None and not current.done() and current is not asyncio.current_task():
            current.cancel()
            # 必须等它跑完：取消会走「回滚已执行动作」，回滚与新激活并发会让设备停在
            # 一个既不属于旧模式也不属于新模式的状态上。
            with contextlib.suppress(asyncio.CancelledError, Exception):
                await current
        async with lock:
            task = asyncio.current_task()
            current_task_holder[0] = task
            try:
                return await run()
            finally:
                if current_task_holder[0] is task:
                    current_task_holder[0] = None

    if execution_mode == "single" and lock.locked():
        return {
            "success": False,
            "modeId": mode_id,
            "active": False,
            "error": "另一个模式切换正在进行，请稍后再试",
            "reason": "activation_in_progress",
        }

    async with lock:
        task = asyncio.current_task()
        current_task_holder[0] = task
        try:
            return await run()
        finally:
            if current_task_holder[0] is task:
                current_task_holder[0] = None


# ===== policy.py =====
HOME_MODE_DEFAULT_CONFIG: dict[str, Any] = {
    "triggerCooldownMs": 60_000,
    "applyMaxRetries": 2,
    "maxTriggerLogs": 50,
    "maxExecHistory": 100,
    "showAwayButton": True,
    "showHomeMode": True,
    "manualLockTtlMin": 30,
    "linkageClaimTtlMin": 15,
    #: 单选语义（默认开）：家只有一个「当前状态」。到家后切睡眠，回家模式随之退场，
    #: 而不是两个勾同时挂在 header 上。关掉它才启用「不同互斥组可同时生效」的进阶用法。
    "singleActiveMode": True,
}

SECURITY_DEFAULT_CONFIG: dict[str, Any] = {
    "autoArmOnEveryoneLeft": False,
    "autoUpgradeToAwayOnEveryoneLeft": False,
    "autoDisarmOnFirstHome": False,
}

#: HA 连接静置窗口（毫秒）：刚连上/刚启动时，状态是快照补齐而非「旧态 → 新态」，
#: 触发器整体跳过。0 关闭。
BASELINE_SETTLE_ENV = "HOMEOS_HOME_MODE_TRIGGER_SETTLE_MS"
DEFAULT_BASELINE_SETTLE_MS = 30_000


def seconds_until_next_minute(now: datetime | None = None) -> float:
    """到下一个整分钟的秒数（至少 0.5s，避免恰好卡在边界上与上一轮同分钟）。

    时间触发器按「分钟边界」唤醒而不是固定 30s 轮询：``at=HH:MM`` 语义与分钟对齐，
    落在边界上才能保证 60s 内必然求值一次，且不会一小时多跑 60 次。
    """
    current = now or datetime.now()
    remaining = 60.0 - current.second - current.microsecond / 1_000_000
    return max(0.5, remaining)


def resolve_baseline_settle_ms() -> int:
    """读取静置窗口长度（``HOMEOS_HOME_MODE_TRIGGER_SETTLE_MS``，非法值回落默认）。"""
    raw = os.getenv(BASELINE_SETTLE_ENV)
    if raw is None:
        return DEFAULT_BASELINE_SETTLE_MS
    try:
        return max(0, int(float(raw)))
    except (TypeError, ValueError):  # fmt: skip
        logger.debug("HOMEOS_HOME_MODE_TRIGGER_SETTLE_MS 非法，回落默认值: %r", raw)
        return DEFAULT_BASELINE_SETTLE_MS


def compute_baseline_settling(state_store: Any) -> bool:
    """HA 刚连上/刚启动的静置期内返回真（触发器应整体跳过）。

    语义与安防的「重连基线预热」一致：这段时间内收到的状态是快照补齐或首轮上报，
    不能当成「旧态 → 新态」的边沿。状态存储没接（单测）时按「不在静置期」处理。
    """
    settle_ms = resolve_baseline_settle_ms()
    if settle_ms <= 0:
        return False
    link_age = getattr(state_store, "get_ha_link_age_ms", None)
    if not callable(link_age):
        return False
    try:
        age = link_age()
    except Exception:  # 诊断读取失败不能阻断自动化
        logger.debug("读取 HA 连接时长失败，按非静置期处理", exc_info=True)
        return False
    return age is not None and age < settle_ms


def assert_mode_actions_allowed(config: Any) -> None:
    """模式动作写时校验：不合法直接 400（文案带动作序号）。

    与 ``actions._execute_home_mode_action`` 的运行时兜底共用 ``validation`` 的判据；
    这里只负责把领域异常翻成 HTTP 语义。
    """
    try:
        validate_mode_actions(config)
    except ModeActionRejected as rejected:
        logger.warning("家庭模式动作被拒绝: %s", rejected.message())
        bad_request(rejected.message())


#: 应急开关：设为 ``0`` 时家庭模式动作退回直连连接器（跳过命令通道）。
#: 只用于线上排障 —— 此时写时校验与运行时白名单兜底仍然生效，损失的是幂等、
#: 断连高风险拦截与后置三态校验。
PROXY_CALL_ENV = "HOMEOS_HOME_MODE_PROXY_CALL"


def _proxy_call_enabled() -> bool:
    raw = os.getenv(PROXY_CALL_ENV)
    return raw is None or raw.strip().lower() not in {"0", "false", "no", "off"}


async def call_service_via_proxy(
    proxy: Any,
    connector: Any,
    domain: str,
    service: str,
    entity_id: str,
    data: dict[str, Any],
) -> Any:
    """下发一次 HA 服务调用：优先命令通道，缺省/应急时直连连接器。

    命令通道（``CommandProxyService``）才有服务白名单、幂等去重、HA 断连时的高风险
    拦截与三态后置校验。直连连接器是**降级路径**，用于早期启动阶段、单测与
    ``HOMEOS_HOME_MODE_PROXY_CALL=0`` 的应急回退。
    """
    if proxy is None or not _proxy_call_enabled():
        return await connector.call_service(domain, service, entity_id, data)
    # 延迟导入：``domains.proxy`` 反过来依赖 ``platform``，放在模块顶层会形成导入环。
    from ..proxy.command_proxy import build_service_call_dto, dispatch_service_call

    envelope = await dispatch_service_call(
        proxy,
        build_service_call_dto(domain=domain, service=service, entity_id=entity_id, service_data=data),
    )
    # 统一出口返回信封；动作执行只关心 HA 的 ``data``（后置校验拿它做三态判定）。
    return envelope.get("data") if isinstance(envelope, dict) else envelope


# ===== runtime.py =====
HOME_MODE_RUNTIME_CONFIG_ID = "home-mode-runtime"

#: 时间触发器「当天已触发」记录的 runtime_kv 键。
#:
#: 为什么必须持久化：``fired_time_occurrences`` 原先只在内存里。进程在触发后的
#: 宽限期（默认 10 分钟）内重启 —— 傍晚发版就是常态 —— 那次 22:30 的触发已经执行过，
#: 但新进程没有任何记录，于是**再执行一遍**（模式脚本 / 场景重放，锁与阀门动两次）。
TIME_OCCURRENCES_CONFIG_ID = "home-mode-time-occurrences-v1"


class HomeModeTriggerOccurrenceStore:
    """时间触发器 occurrence（``mode@HH:MM@日期``）的持久化。

    只在「真的触发成功」与「跨天清空」时写一次：一天最多几次写，不构成热点。
    读失败按空记录处理（宁可在重启后多触发一次，也不能因此起不来）。
    """

    def __init__(self, session_factory: Any) -> None:
        self._session_factory = session_factory

    def load(self) -> tuple[str, dict[str, int]]:
        """返回 ``(day, {occurrenceKey: 1})``；读不到返回 ``("", {})``。"""
        try:
            with self._session_factory() as session:
                data = load_runtime_kv(session, TIME_OCCURRENCES_CONFIG_ID)
        except Exception as exc:
            logger.warning("加载时间触发器触发记录失败，按无记录继续: %s", exc)
            return "", {}
        if not isinstance(data, dict):
            return "", {}
        day = str(data.get("day") or "")
        raw = data.get("keys")
        keys = {str(item): 1 for item in raw if str(item)} if isinstance(raw, list) else {}
        return day, keys

    def persist(self, day: str, keys: dict[str, int]) -> None:
        """落盘（同步；调用方负责放进线程池）。"""
        try:
            persist_runtime_kv(
                self._session_factory,
                TIME_OCCURRENCES_CONFIG_ID,
                {"day": day, "keys": sorted(keys)},
            )
        except Exception as exc:
            logger.warning("保存时间触发器触发记录失败: %s", exc)


def clamp_int(value: Any, minimum: int, maximum: int) -> int:
    try:
        number = float(value)
    except (TypeError, ValueError):  # fmt: skip
        return minimum
    if not math.isfinite(number):
        return minimum
    return min(max(int(number // 1), minimum), maximum)


def _new_id(prefix: str) -> str:
    return f"{prefix}{int(time.time() * 1000)}_{_rand_suffix()}"


def _rand_suffix() -> str:
    import random
    import string

    return "".join(random.choices(string.ascii_lowercase + string.digits, k=6))


def aggregate_home_mode_trigger_logs(logs: list[dict[str, Any]]) -> dict[str, Any]:
    by_source: dict[str, int] = {}
    by_day: dict[str, int] = {}
    ok = 0
    fail = 0
    for row in logs:
        src = str(row.get("source") or "manual")
        by_source[src] = by_source.get(src, 0) + 1
        if row.get("success") is False:
            fail += 1
        else:
            ok += 1
        day = str(row.get("executedAt") or "")[:10]
        if day:
            by_day[day] = by_day.get(day, 0) + 1
    source_buckets = sorted(
        ({"key": key, "count": count} for key, count in by_source.items()),
        key=lambda item: item["count"],
        reverse=True,
    )
    day_buckets = [{"date": date, "count": by_day[date]} for date in sorted(by_day.keys())]
    return {
        "sourceBuckets": source_buckets,
        "dayBuckets": day_buckets,
        "ok": ok,
        "fail": fail,
        "total": len(logs),
    }


class HomeModeRuntimeLogStore:
    """内存中的触发 / 执行日志缓冲 + 防抖持久化。"""

    def __init__(self, session_factory, get_limits) -> None:
        self._session_factory = session_factory
        self._get_limits = get_limits
        self._trigger_logs: list[dict[str, Any]] = []
        self._execution_history: list[dict[str, Any]] = []
        self._persist_task: asyncio.Task | None = None

    # 持久化
    async def load(self) -> None:
        limits = self._get_limits()
        try:
            with self._session_factory() as session:
                data = load_runtime_kv(session, HOME_MODE_RUNTIME_CONFIG_ID)
        except Exception as exc:
            logger.warning("加载家庭模式运行日志失败: %s", exc)
            return
        if not isinstance(data, dict):
            return
        logs = data.get("triggerLogs")
        if isinstance(logs, list):
            self._trigger_logs = logs[: limits["maxTriggerLogs"]]
        history = data.get("executionHistory")
        if isinstance(history, list):
            self._execution_history = history[: limits["maxExecHistory"]]

    def _persist(self) -> None:
        try:
            persist_runtime_kv(
                self._session_factory,
                HOME_MODE_RUNTIME_CONFIG_ID,
                {
                    "triggerLogs": self._trigger_logs,
                    "executionHistory": self._execution_history,
                },
            )
        except Exception as exc:
            logger.warning("家庭模式运行日志持久化失败: %s", exc)

    async def flush_now(self) -> None:
        if self._persist_task is not None:
            self._persist_task.cancel()
            self._persist_task = None
        await asyncio.to_thread(self._persist)

    def _schedule_persist(self) -> None:
        if self._persist_task is not None:
            self._persist_task.cancel()
        self._persist_task = asyncio.get_event_loop().create_task(self._debounced_persist())

    async def _debounced_persist(self) -> None:
        try:
            await asyncio.sleep(0.5)
        except asyncio.CancelledError:
            return
        self._persist_task = None
        await asyncio.to_thread(self._persist)

    def push_trigger_log(self, entry: dict[str, Any]) -> None:
        limits = self._get_limits()
        self._trigger_logs.insert(
            0,
            {
                **entry,
                "id": _new_id(""),
                "executedAt": _iso_now(),
            },
        )
        if len(self._trigger_logs) > limits["maxTriggerLogs"]:
            del self._trigger_logs[limits["maxTriggerLogs"] :]
        self._schedule_persist()

    def record_execution(self, entry: dict[str, Any]) -> None:
        limits = self._get_limits()
        self._execution_history.insert(
            0,
            {
                **entry,
                "id": _new_id("hm_"),
                "executedAt": _iso_now(),
            },
        )
        if len(self._execution_history) > limits["maxExecHistory"]:
            del self._execution_history[limits["maxExecHistory"] :]
        self._schedule_persist()

    def get_trigger_logs(self, limit: int = 20) -> list[dict[str, Any]]:
        limits = self._get_limits()
        return self._trigger_logs[: clamp_int(limit, 1, limits["maxTriggerLogs"])]

    def get_trigger_logs_paginated(
        self, page: int = 1, page_size: int = 20, filters: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        filters = filters or {}
        limits = self._get_limits()
        source = filters.get("source")
        success = filters.get("success")

        def _match(log: dict[str, Any]) -> bool:
            if source and str(log.get("source") or "manual") != source:
                return False
            if success is True and log.get("success") is False:
                return False
            return not (success is False and log.get("success") is not False)

        filtered = [log for log in self._trigger_logs if _match(log)]
        total = len(filtered)
        safe_page = max(1, page)
        safe_size = clamp_int(page_size, 1, limits["maxTriggerLogs"])
        start = (safe_page - 1) * safe_size
        return {
            "items": filtered[start : start + safe_size],
            "total": total,
            "page": safe_page,
            "pageSize": safe_size,
            "totalPages": max(1, -(-total // safe_size)),
            "analytics": aggregate_home_mode_trigger_logs(filtered),
        }

    def get_execution_history(self, limit: int = 30) -> list[dict[str, Any]]:
        limits = self._get_limits()
        return self._execution_history[: clamp_int(limit, 1, limits["maxExecHistory"])]

    def find_execution_by_run_id(self, run_id: str) -> dict[str, Any] | None:
        """按 ``runId`` 取单次激活记录（含逐动作 trace）；找不到返回 ``None``。"""
        return next((e for e in self._execution_history if e.get("runId") == run_id), None)

    def find_execution_by_mode_id(self, mode_id: str) -> dict[str, Any] | None:
        return next((e for e in self._execution_history if e.get("modeId") == mode_id), None)

    def get_latest_execution(self) -> dict[str, Any] | None:
        return self._execution_history[0] if self._execution_history else None

    def trim_to_limits(self) -> None:
        limits = self._get_limits()
        if len(self._trigger_logs) > limits["maxTriggerLogs"]:
            del self._trigger_logs[limits["maxTriggerLogs"] :]
        if len(self._execution_history) > limits["maxExecHistory"]:
            del self._execution_history[limits["maxExecHistory"] :]
        self._schedule_persist()


def _iso_now() -> str:
    # 毫秒精度时间戳单点在 ``platform.core.runtime.clock``；此前本文件用 isoformat()
    # 产出微秒 6 位，与其余写入方（毫秒 3 位）不一致。
    from ...platform.core.runtime.clock import iso_now_ms

    return iso_now_ms()


def normalize_home_mode_json_array(
    raw: Any, label: str, require_entity_id: bool = False
) -> list[dict[str, Any]] | None:
    """校验并规范化 config / triggers JSON 数组（返回可写入的数组）。"""
    if raw is None:
        return None
    if not isinstance(raw, list):
        bad_request(api_error("VALIDATION_JSON_ARRAY_TYPE", label))
    parsed: list[Any] = raw
    for index, item in enumerate(parsed):
        if not isinstance(item, dict):
            bad_request(api_error("VALIDATION_ARRAY_ITEM_INVALID", label, index))
        if require_entity_id and not str(item.get("entity_id") or "").strip():
            bad_request(api_error("VALIDATION_ARRAY_ITEM_ENTITY_ID", label, index))
        if not require_entity_id:
            trigger_type = str(item.get("type") or "").strip()
            if not trigger_type:
                bad_request(api_error("VALIDATION_ARRAY_ITEM_TYPE", label, index))
            if trigger_type == "time":
                at = normalize_home_mode_time_at(item.get("at"))
                if not at:
                    bad_request(api_error("VALIDATION_ARRAY_ITEM_TIME", label, index))
                item["at"] = at
            if trigger_type == "lock_unlock" and not str(item.get("entityId") or "").strip():
                bad_request(api_error("VALIDATION_ARRAY_ITEM_LOCK_ENTITY", label, index))
            if trigger_type == "state":
                if not str(item.get("entityId") or "").strip():
                    bad_request(api_error("VALIDATION_ARRAY_ITEM_STATE_ENTITY", label, index))
                if not str(item.get("to") or "").strip():
                    bad_request(api_error("VALIDATION_ARRAY_ITEM_STATE_TO", label, index))
    return parsed
