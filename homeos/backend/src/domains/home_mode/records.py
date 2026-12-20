from __future__ import annotations

import logging
import time
import uuid
from typing import Any

from .conditions import evaluate_mode_condition_group
from .presets import is_security_downgrade
from ..security.zones import security_mode_label
from ...platform.core.runtime.concurrency import gather_map

logger = logging.getLogger("homeos.home_mode.records")

_MISSING_FAILED_ITEMS: Any = object()


def new_run_id() -> str:
    """生成一次激活的追踪 id（``run-<毫秒>-<随机>``，便于日志与历史里肉眼对齐）。"""
    return f"run-{int(time.time() * 1000)}-{uuid.uuid4().hex[:6]}"


def build_action_trace(results: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """把逐条结果整理成 trace（只保留排障需要的字段，避免历史条目膨胀）。"""
    return [
        {
            "index": index,
            "entityId": result.get("entity_id"),
            "service": result.get("service"),
            "ok": bool(result.get("success")),
            "verified": result.get("verified"),
            "durationMs": result.get("durationMs"),
            "error": result.get("error"),
        }
        for index, result in enumerate(results)
    ]


def execution_record(
    trigger: Any,
    event_reason: Any,
    success: bool,
    *,
    total: int,
    executed: int,
    failed_items: Any = _MISSING_FAILED_ITEMS,
    trace: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """构造 ``record_execution`` 的执行历史负载。

    ``runId`` 是这一轮激活的追踪 id：同一个 id 同时出现在触发日志、执行历史与
    逐动作 trace 里，排障时可以直接按 id 把三处串起来（否则只能按时间去猜）。

    ``trace`` 是逐动作的耗时与结论，用于回答「整组动作里到底是哪一步慢/失败」——
    只有汇总计数时无从下手。
    """
    record: dict[str, Any] = {
        "modeId": trigger.mode_id,
        "modeName": trigger.mode_name,
        "success": success,
        "source": trigger.source,
        "reason": event_reason,
        "executed": executed,
        "total": total,
    }
    run_id = getattr(trigger, "run_id", "")
    if run_id:
        record["runId"] = run_id
    if trace:
        record["trace"] = trace
    if failed_items is not _MISSING_FAILED_ITEMS:
        record["failedItems"] = failed_items
    return record


async def _collect_condition_context(deps: Any, conditions: list[dict[str, Any]]) -> dict[str, Any]:
    """按条件里引用的实体去取状态（只查需要的，不做全量扫描）。"""
    states: dict[str, dict[str, Any]] = {}
    entity_ids = list(
        dict.fromkeys(
            str(condition.get("entityId"))
            for condition in conditions
            if isinstance(condition, dict) and condition.get("entityId")
        )
    )

    async def fetch_one(entity_id: str, _index: int) -> dict[str, Any] | None:
        try:
            return await deps.fetch_entity_state(entity_id)
        except Exception:  # 读不到就当成「缺数据」→ 条件不满足
            logger.debug("条件引用的实体状态读取失败: %s", entity_id, exc_info=True)
            return None

    rows = await gather_map(entity_ids, fetch_one, limit=8, return_exceptions=True)
    for entity_id, row in zip(entity_ids, rows, strict=False):
        if row and isinstance(row, dict):
            states[entity_id] = row
    presence: dict[str, Any] = {}
    presence_probe = getattr(deps, "get_presence_context", None)
    if callable(presence_probe):
        try:
            probed = presence_probe()
            # 探测回调是 ``Any``：拿到的不是映射就按「不知道」处理（否则 presence条件会因为一个形状不符的返回值整组报错，而不是判不满足）。
            presence = probed if isinstance(probed, dict) else {}
        except Exception:  # 在场信息拿不到时按「不知道」处理（presence 条件会判不满足）
            logger.debug("读取在场信息失败，presence 条件按不满足处理", exc_info=True)
            presence = {}
    return {"states": states, "presence": presence}


async def check_mode_conditions(deps: Any, mode: dict[str, Any]) -> tuple[bool, list[int]]:
    """求值模式的条件组；返回 ``(是否全部满足, 不满足的下标)``。"""
    conditions = mode.get("conditions")
    if not isinstance(conditions, list) or not conditions:
        return True, []
    context = await _collect_condition_context(deps, conditions)
    timezone_name: str | None = None
    timezone_probe = getattr(deps, "get_home_timezone", None)
    if callable(timezone_probe):
        try:
            # 探测回调是 ``Any``：非字符串（含 None）一律当「没配时区」。
            probed_zone = timezone_probe()
            timezone_name = (probed_zone.strip() or None) if isinstance(probed_zone, str) else None
        except Exception:
            logger.debug("读取家庭时区失败，时间条件按本机时区判定", exc_info=True)
            timezone_name = None
    return evaluate_mode_condition_group(conditions, context, timezone_name=timezone_name)


def skipped_result(
    deps: Any, mode: dict[str, Any], mode_id: str, meta: dict[str, Any] | None, unmet: list[int]
) -> dict[str, Any]:
    """条件不满足时的激活结果：记触发日志并返回「跳过」（不是失败）。

    跳过与失败的区别是**用户可见语义**：失败会出现在错误提示与失败计数里，
    而「今天深夜不执行回家模式」是完全正常的行为，不该让用户以为出了问题。
    """
    deps.log(f"模式 {mode['name']} 条件不满足，跳过本次激活: {unmet}")
    reason = f"「{mode['name']}」的 {len(unmet)} 项启用条件当前不满足，本次未执行"
    deps.push_trigger_log(
        {
            "modeId": mode_id,
            "modeName": mode["name"],
            "source": (meta or {}).get("source") or "manual",
            "reason": "condition_unmet",
            "success": True,
            "unmetConditions": unmet,
        }
    )
    return {
        "success": True,
        "modeId": mode_id,
        "modeName": mode["name"],
        "active": False,
        "skipped": True,
        "reason": "condition_unmet",
        "unmetConditions": unmet,
        # 前端直接展示这句：只说「条件不满足」用户不知道自己配错了哪一条。
        "message": reason,
        "executed": 0,
        "total": 0,
    }


def build_notify_action_result(sent: Any) -> dict[str, Any]:
    """``deps.notify`` 返回值：非 ``None`` 视为已发送。"""
    ok = sent is not None
    return {
        "entity_id": "notify:app",
        "service": "notify.send_message",
        "success": ok,
        "error": None if ok else "通知未发送（勿扰或已关闭）",
    }


def build_security_action_result(ref: str, ok: bool) -> dict[str, Any]:
    return {
        "entity_id": f"security:{ref}",
        "service": "security.set_mode",
        "success": bool(ok),
        "error": None if ok else "安防模式切换失败（需安防模块授权）",
    }


def should_skip_security_downgrade(action: dict[str, Any], current: str | None, source: str | None) -> bool:
    """该安防动作是否会降低当前布防强度（自动来源才拦）。"""
    if str(source or "") == "manual":
        return False
    return is_security_downgrade(current, str(action.get("entity_id") or "").strip())


def _skipped_result(action: dict[str, Any], held: str) -> dict[str, Any]:
    """被降级保护跳过的动作：成功但标记 ``skipped``（不计失败、不触发回滚）。"""
    return {
        "entity_id": str(action.get("entity_id") or ""),
        "service": "security.arm",
        "success": True,
        "skipped": "security_armed_stricter",
        "reason": f"当前布防 {held} 更强，自动触发不降级",
    }


async def run_security_actions(
    deps: Any,
    *,
    mode_name: str,
    current_mode: str | None,
    source: str | None,
    configs: list[dict[str, Any]],
    execute: Any,
) -> list[dict[str, Any]]:
    """串行执行安防动作（必须先行且不并发：否则最终模式取决于最后一次 ``set_mode``）。

    Args:
        deps: 领域依赖（只需 ``warn`` / ``notify``）。
        mode_name: 模式名（日志与通知用）。
        current_mode: 执行前的布防档位，用于判定降级。
        source: 触发来源（``manual`` 允许降级）。
        configs: 本次要执行的安防动作。
        execute: 执行单条动作的协程（由 ``actions`` 注入，避免循环依赖）。
    """
    results: list[dict[str, Any]] = []
    held: str | None = None
    for config in configs:
        if should_skip_security_downgrade(config, current_mode, source):
            held = str(current_mode or "")
            deps.warn(f"模式 {mode_name} 的安防动作 {config.get('entity_id')} 会降级 {held}，已跳过")
            results.append(_skipped_result(config, held))
            continue
        results.append(await execute(config))
    if held:
        await deps.notify(
            "info",
            f"模式 {mode_name} 已应用，但安防保持「{security_mode_label(held)}」：自动触发不会降低布防等级",
            "home-mode",
        )
    return results
