"""家庭模式激活 / 停用编排与联动去重（对齐 home-mode/actions.internals.ts）。

关键流程：
  1. 已激活跳过；解析动作配置；
  2. 用户 / Agent 触发时校验动作实体 ACL；
  3. 联动仲裁（HomeModeLinkageArbiter）；
  4. HA 连接检查；
  5. 互斥组旧模式快照恢复 + 新模式设备快照采集（跨组设备归属见 ``restore.py``）；
  6. 事务内原子切换 isActive；
  7. 联动去重后串行执行动作，失败按配置重试（安防动作不降级）；
  8. 失败达阈值则回滚快照并取消激活；否则记录日志与执行历史。
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any, cast

from .action_execution import (
    _execute_home_mode_action,
    _read_actions,
    _retry_failed_home_mode_actions,
    count_verified,
    filter_home_mode_actions_for_linkage_dedupe,
)
from .actions_context import (
    HomeModeActivateResult,
    HomeModeActivateState,
    HomeModeDeactivateResult,  # noqa: F401  # re-export：``engine.py`` 等从 ``.actions`` 门面消费
    _ActionRunState,
    _ActivationContext,
    _already_active_home_mode_result,
    _ModeTriggerContext,
    _trigger_log_payload,
)
from .deactivation import deactivate_home_mode  # noqa: F401  # re-export：同上，公开边界
from .presence_rules import away_conflict_result, find_blocking_away_mode
from .presets import collect_home_mode_target_actions, resolve_action_kind
from .records import (
    build_action_trace,
    check_mode_conditions,
    new_run_id,
    run_security_actions,
    skipped_result,
)
from .records import (
    execution_record as _execution_record_impl,
)
from .restore import (
    SNAPSHOT_MISSING_KEY,
    HomeModeSnapshotOutcome,  # noqa: F401  # re-export：同上，公开边界
    read_snapshot,
    restore_mode_snapshot,
)
from .snapshot import collect_device_snapshot
from ..exec.execute_action_sequence import execute_action_sequence
from ...security.entity_execute_acl import assert_entity_targets_execute_authorized
from ....platform.http.errors import api_error, bad_request, not_found

logger = logging.getLogger("homeos.home_mode")


  # 激活失败阈值：失败动作占比达到该比例就整体回滚（不能只在「全部失败」时回滚）。
MODE_ACTIVATION_FAILURE_RATIO = 0.5
















async def _reject_home_mode_without_ha(
    deps: Any, mode: dict[str, Any], trigger: _ModeTriggerContext, total_actions: int
) -> HomeModeActivateResult:
    """HA 未连接时记录日志并返回拒绝结果。

    不在这里释放仲裁：本次 claim 由 ``activate_home_mode`` 的 ``finally`` 按 token 释放，
    免得两次释放之间别的来源重新占用后被顺手抹掉。
    """
    deps.warn("Home Assistant 未连接,拒绝激活家庭模式")
    deps.push_trigger_log(_trigger_log_payload(trigger, trigger.raw_reason or "手动切换", False))
    deps.record_execution(
        _execution_record_impl(trigger, trigger.raw_reason or "HA 未连接", False, total=total_actions, executed=0)
    )
    return {
        "success": False,
        "modeId": trigger.mode_id,
        "modeName": mode["name"],
        "active": False,
        "error": "HA 未连接，无法激活家庭模式",
    }


async def _reassert_displaced_modes(deps: Any, activation: _ActivationContext) -> list[str]:
    """激活中止后，把被顶掉的旧模式重新落到设备上。

    两阶段提交里旧模式**从未在 DB 里被停用**（is_active 保持不变、device_snapshot 未清），
    但它们的设备快照已在执行新动作前被恢复过一次；新模式的半执行动作会覆盖其中一部分，
    所以这里按旧快照再回放一遍，让「仍然 active 的旧模式」名实相符。

    返回回放不完整的模式名列表（调用方负责告警，不能静默）。
    """
    incomplete_modes: list[str] = []
    for displaced in activation.displaced_modes:
        if not read_snapshot(displaced.get("deviceSnapshot")):
            continue
        outcome = await restore_mode_snapshot(deps, displaced)
        if outcome["incomplete"]:
            incomplete_modes.append(str(displaced.get("name") or displaced.get("id") or "?"))
    return incomplete_modes


async def _abort_failed_activation(
    deps: Any, state: HomeModeActivateState, activation: _ActivationContext
) -> HomeModeActivateResult:
    """动作失败超过阈值：回滚快照、撤销激活、回放被顶掉的旧模式并记录失败历史。

    异常兜底路径也会走这里（见 ``_rollback_interrupted_activation``），所以先打
    ``aborted`` 标记：回滚本身再抛异常时，外层不会再进来回滚第二遍。
    """
    activation.aborted = True
    mode = activation.mode
    trigger = activation.trigger
    snapshot = activation.snapshot
    results = activation.results
    applied_count = sum(1 for result in results if result.get("success"))
    deps.warn(
        f"模式 {mode['name']} 失败动作超过阈值({MODE_ACTIVATION_FAILURE_RATIO:.0%}),"
        f"回滚快照并取消激活({applied_count}/{len(results)} 成功)"
    )
    rollback = await restore_mode_snapshot(deps, {"deviceSnapshot": snapshot}, respect_active_owners=False)
    # 回滚不完整（HA 断连 / 部分实体恢复失败）时必须保留快照：否则用户失去唯一的手动恢复依据，设备将停留在半执行状态。
    rollback_incomplete = bool(rollback.get("incomplete"))
    # 新模式还没提交 is_active（见 activate_home_mode 的两阶段顺序），这里只清掉上一次激活可能残留的快照列，避免下次激活拿旧快照回滚。回滚不完整时把**本次**快照写进去：通知里承诺「已保留设备快照」，库里就必须真的有可恢复内容 —— 只 keep 不清会留下 NULL 或上一次的旧快照。
    await deps.deactivate_in_db(
        trigger.mode_id,
        keep_snapshot=rollback_incomplete,
        snapshot=snapshot if rollback_incomplete and snapshot else None,
    )
    if rollback_incomplete:
        await deps.notify(
            "warning",
            f"模式 {mode['name']} 激活失败且状态回滚不完整，已保留设备快照，请检查 HA 连接后手动恢复",
            "home-mode",
        )

    displaced_incomplete = await _reassert_displaced_modes(deps, activation)
    if displaced_incomplete:
        await deps.notify(
            "warning",
            f"模式 {mode['name']} 激活失败后，{'、'.join(displaced_incomplete)} 的设备状态未能完整回放，请检查 HA 连接",
            "home-mode",
        )

    # 安防动作也在快照之外：它改的是面板状态机，不会随设备快照回滚。不回滚就会出现「家庭模式激活失败、灯已还原，但房子已经撤防」。
    if activation.security_action_count and activation.previous_security_mode:
        try:
            restored_security = await deps.set_security_mode(activation.previous_security_mode, "home-mode-rollback")
        except Exception as exc:
            restored_security = False
            deps.warn(f"回滚安防模式失败: {exc}")
        if not restored_security:
            await deps.notify(
                "warning",
                f"模式 {mode['name']} 激活失败，但安防模式未能回滚到 "
                f"{activation.previous_security_mode}，请手动检查安防面板",
                "home-mode",
            )

    if state.get_active_mode_id() == trigger.mode_id:
        # 多互斥组：另一个组可能仍有激活模式，指针不能简单清空，要按 DB 重算，否则后续无参停用 / 上下文展示会丢失「另一个组」的激活目标。
        try:
            remaining = await deps.find_first_active()
            remaining_id = remaining["id"] if remaining else None
        except Exception:
            remaining_id = None
        state.set_active_mode_id(None if remaining_id == trigger.mode_id else remaining_id)
    deps.linkage_arbiter.release()

    failed_items = [
        {"entity_id": r["entity_id"], "service": r["service"], "error": r.get("error")}
        for r in results
        if not r.get("success")
    ]
    event_reason = trigger.raw_reason or "手动切换"
    deps.push_trigger_log(_trigger_log_payload(trigger, event_reason, False))
    deps.record_execution(
        _execution_record_impl(
            trigger,
            event_reason,
            False,
            total=len(results),
            executed=applied_count,
            failed_items=failed_items,
            trace=build_action_trace(results),
        )
    )
    return {
        "success": False,
        "modeName": mode["name"],
        "executed": applied_count,
        "appliedCount": applied_count,
        "failedCount": len(failed_items),
        "failedItems": failed_items,
        "modeId": trigger.mode_id,
        "active": False,
        "total": len(results),
        "retried": len(activation.retry_results),
        "results": results,
        "verifiedCount": count_verified(results, True),
        "unverifiedCount": count_verified(results, None),
        "snapshotIncomplete": bool(activation.snapshot_missing),
        "snapshotMissing": list(activation.snapshot_missing),
        "failedRestoreEntities": rollback.get("failedEntities", []),
        "error": "关键设备动作失败，已恢复快照并取消激活",
    }


async def _finalize_home_mode_activation(
    deps: Any, activation: _ActivationContext, final_success: int
) -> HomeModeActivateResult:
    """记录激活成功事件 / 触发日志 / 执行历史，并返回激活结果。"""
    mode = activation.mode
    trigger = activation.trigger
    results = activation.results
    retry_results = activation.retry_results
    executed = count_verified(results, True)
    unverified = count_verified(results, None)
    snapshot_missing = list(activation.snapshot_missing)
    displaced_incomplete = [
        str(item.get("name") or item.get("id") or "?")
        for item in activation.displaced_modes
        if (activation.conflict_restore.get(str(item.get("id") or "")) or {}).get("incomplete")
    ]
    await deps.emit_home_mode_event(
        "homeMode.activated",
        {
            "modeId": trigger.mode_id,
            "modeName": mode["name"],
            "results": results,
            "successCount": final_success,
            "totalCount": len(results),
            "failedCount": sum(1 for r in results if not r.get("success")),
            "verifiedCount": executed,
            "unverifiedCount": unverified,
            "snapshotIncomplete": bool(snapshot_missing),
            "displacedRestoreIncomplete": displaced_incomplete,
            "retried": len(retry_results) > 0,
        },
    )

    deps.log(f"模式 {mode['name']} 激活完成: {final_success}/{len(results)} 成功")
    if unverified:
        deps.warn(f"模式 {mode['name']} 有 {unverified} 个设备已下发但状态未确认")
    if displaced_incomplete:
        deps.warn(f"模式 {mode['name']} 已激活，但原模式 {('、'.join(displaced_incomplete))} 的设备状态未能完整恢复")
        await deps.notify(
            "warning",
            f"模式 {mode['name']} 已激活，但原模式 {('、'.join(displaced_incomplete))} 的设备状态未能完整恢复，请检查 HA 连接",
            "home-mode",
        )
    if snapshot_missing:
        await deps.notify(
            "warning",
            f"模式 {mode['name']} 有 {len(snapshot_missing)} 个设备未采集到快照，停用后无法恢复这些设备",
            "home-mode",
        )
    if retry_results:
        deps.log(f"  其中 {len(retry_results)} 个设备通过重试恢复")

    all_ok = all(r.get("success") for r in results)
    failed_items = [
        {"entity_id": r["entity_id"], "service": r["service"], "error": r.get("error")}
        for r in results
        if not r.get("success")
    ]
    event_reason = trigger.raw_reason or "手动切换"
    deps.push_trigger_log(_trigger_log_payload(trigger, event_reason, all_ok))
    deps.record_execution(
        _execution_record_impl(
            trigger,
            event_reason,
            all_ok,
            total=len(results),
            executed=final_success,
            failed_items=failed_items or None,
            trace=build_action_trace(results),
        )
    )

    return {
        "success": all_ok,
        "modeName": mode["name"],
        "executed": final_success,
        "appliedCount": final_success,
        "failedCount": len(failed_items),
        "failedItems": failed_items,
        "modeId": trigger.mode_id,
        "active": True,
        "total": len(results),
        "retried": len(retry_results),
        "results": results,
        "verifiedCount": executed,
        "unverifiedCount": unverified,
        "snapshotIncomplete": bool(snapshot_missing),
        "snapshotMissing": snapshot_missing,
        "displacedRestoreIncomplete": displaced_incomplete,
    }


async def activate_home_mode(
    state: HomeModeActivateState, deps: Any, mode_id: str, meta: dict[str, Any] | None = None
) -> HomeModeActivateResult:
    """激活家庭模式。四阶段顺序本身就是行为契约，不可重排：

    ① **准入** —— 模式存在 → 未被激活 → 目标实体执行授权 → 联动仲裁 → HA 在线。
       任一步失败都要先 push 一条失败触发日志再抛错，前端靠它解释「为什么没生效」。
    ② **预快照** —— 先把同互斥组里已激活模式的设备恢复到「进入旧模式之前」，再采集
       本轮目标设备快照。旧模式此时**不**在 DB 停用、快照也不清，那是第 ④ 阶段的事。
    ③ **执行** —— 安防动作串行且先行（并发会让最终模式取决于最后一次 set_mode，且整体
       回滚后会停在「模式已切、设备已回滚」的错位态）；其余设备动作走
       `execute_action_sequence` 的开环序列，失败项再重试一次（安防不参与重试）。
    ④ **提交** —— 失败数达阈值就整体回滚并回放旧模式；否则才落库切换激活组。

    Args:
        state: 进程内「当前激活模式 id」指针（多互斥组同时激活时只指向其中之一）。
        deps: 领域依赖注入对象（DB、HA、联动仲裁器、日志、通知）。
        mode_id: 目标模式 id。
        meta: 触发元信息（`source` / `reason` / `actor`），用于触发日志与授权校验。
    """
    # ① 准入
    mode = await deps.find_mode(mode_id)
    if mode is None:
        not_found(api_error("HOME_MODE_NOT_FOUND"))

    if mode.get("isActive"):
        deps.log(f"模式 {mode['name']} 已处于激活状态,跳过重复激活")
        return _already_active_home_mode_result(mode, mode_id)

    # ①b 条件闸门：触发成立 ≠ 应该执行；不满足记为「跳过」（正常结果，不是失败）。
    conditions_ok, unmet = await check_mode_conditions(deps, mode)
    if not conditions_ok:
        return cast(HomeModeActivateResult, skipped_result(deps, mode, mode_id, meta, unmet))
    # ①c 在场互斥：离家/度假生效（家里没人）期间，睡眠、影音、用餐不该被**自动**唤醒。手动切换与「到家类」模式放行：开锁进门必须能结束离家，否则回家回不来。
    blocking_away = find_blocking_away_mode(mode, await deps.get_active_modes(), (meta or {}).get("source"))
    if blocking_away is not None:
        return cast(HomeModeActivateResult, away_conflict_result(deps, mode, mode_id, meta, blocking_away))
    entity_configs = _read_actions(mode.get("config"))

    assert_entity_targets_execute_authorized(
        collect_home_mode_target_actions(entity_configs),
        (meta or {}).get("actor"),
    )

    trigger = _ModeTriggerContext(
        mode_id=mode_id,
        mode_name=mode["name"],
        source=(meta or {}).get("source") or "manual",
        raw_reason=(meta or {}).get("reason"),
        run_id=new_run_id(),
    )

    hm_cfg = deps.get_home_mode_config()
    # ``arbiterSource``：联动来源与仲裁来源可以不同。典型例子是「用户在安防面板上手动布防 → 联动激活家庭模式」：``source`` 仍是 security（决定动作去重与日志），但仲裁维度必须按 manual 计算，否则会被家庭模式自己的 userLocked 锁挡住。
    arbiter = deps.linkage_arbiter.try_acquire(
        (meta or {}).get("arbiterSource") or (meta or {}).get("source"),
        claim_ttl_ms=max(1, int(hm_cfg.get("linkageClaimTtlMin") or 15)) * 60_000,
        manual_lock_ms=max(0, int(hm_cfg.get("manualLockTtlMin") or 30)) * 60_000,
    )
    if not arbiter.get("ok"):
        deps.warn(f"家庭模式激活被联动仲裁拦截: {arbiter.get('reason')}")
        deps.push_trigger_log(_trigger_log_payload(trigger, trigger.raw_reason or arbiter.get("reason"), False))
        bad_request(api_error("HOME_MODE_LINKAGE_BLOCKED", arbiter.get("reason")))

    # 仲裁器已 acquire：这之后的**任何**异常与取消都必须自己释放 claim 并回滚已执行的动作。否则 claim 会一直占着 TTL（低优先级联动被静默拦截 15–30 分钟），设备停在半执行状态，既没有快照回滚也没有触发日志 —— 和「什么都没发生」无法区分。
    claim_token = arbiter.get("token")
    activation = _ActivationContext(
        mode=mode,
        trigger=trigger,
        snapshot={},
        results=[],
        retry_results=[],
        meta=meta,
    )
    try:
        return await _run_home_mode_activation(state, deps, activation, entity_configs)
    except BaseException:
        if not (activation.committed or activation.aborted):
            await _rollback_interrupted_activation(state, deps, activation)
        raise
    finally:
        # 提交成功后保留 claim（与改动前一致：手动激活后给一个不被低优先级联动覆盖的窗口）；其余路径（被拒 / 中止 / 异常 / 取消）都要把 claim 还回去。
        if not activation.committed:
            deps.linkage_arbiter.release(claim_token)


async def _run_home_mode_activation(
    state: HomeModeActivateState,
    deps: Any,
    activation: _ActivationContext,
    entity_configs: list[dict[str, Any]],
) -> HomeModeActivateResult:
    """②③④ 三个阶段；异常不在这里吞，交给 ``activate_home_mode`` 统一回滚。"""
    mode = activation.mode
    trigger = activation.trigger
    # HA 状态读取异常等同于「不可用」。
    try:
        ha_status = await deps.get_ha_status()
    except Exception as exc:
        deps.warn(f"读取 Home Assistant 连接状态失败，按未连接处理: {exc}")
        ha_status = {}
    if not (ha_status or {}).get("connected"):
        return await _reject_home_mode_without_ha(deps, mode, trigger, len(entity_configs))

    await _prepare_activation_snapshot(deps, activation, entity_configs)
    await _execute_activation_actions(deps, activation, entity_configs)

    final_success = sum(1 for result in activation.results if result.get("success"))
    failed_count = len(activation.results) - final_success
    failed_ratio = (failed_count / len(activation.results)) if activation.results else 0.0
    # 明确失败（``verified is False``）与「成功但未确认」必须分开判：动作全被联动去重（results 为空）时**不提交**，报「无可执行动作」——否则会出现「零执行也激活成功」。
    explicit_failures = [result for result in activation.results if result.get("verified") is False]
    if not activation.results and entity_configs:
        return {
            "ok": False,
            "success": False,
            "reason": "no_actions",
            "message": f"家庭模式「{mode['name']}」没有可执行动作（可能已被联动去重）。",
        }
    if explicit_failures or failed_ratio >= MODE_ACTIVATION_FAILURE_RATIO:
        return await _abort_failed_activation(deps, state, activation)

    # ④ 提交：动作达到阈值才算「激活」。提交失败同样要回滚设备并回放旧模式。
    try:
        await deps.switch_active_group(
            activation.displaced_modes,
            activation.conflict_restore,
            trigger.mode_id,
            activation.snapshot,
        )
    except Exception as exc:
        deps.warn(f"模式 {mode['name']} 切换提交失败,回滚设备: {exc}")
        return await _abort_failed_activation(deps, state, activation)

    # 提交即定案：此后收尾失败也不能再把设备滚回去。
    activation.committed = True
    state.set_active_mode_id(trigger.mode_id)
    return await _finalize_safely(deps, activation, final_success)


async def _prepare_activation_snapshot(
    deps: Any, activation: _ActivationContext, entity_configs: list[dict[str, Any]]
) -> None:
    """② 预快照：先恢复同组旧模式的设备，再采集本轮目标设备快照。

    旧模式此时**不**在 DB 停用、快照也不清 —— 那是第 ④ 阶段提交才做的事。
    """
    group = activation.mode.get("exclusiveGroup") or "default"
    active_modes = await deps.list_active_modes()
    conflicting_modes = [
        active
        for active in active_modes
        if active["id"] != activation.trigger.mode_id and (active.get("exclusiveGroup") or "default") == group
    ]
    activation.displaced_modes = list(conflicting_modes)
    # 先把旧模式的设备恢复到「进入该模式之前」的状态，让新动作从干净状态开始。
    for active in conflicting_modes:
        activation.conflict_restore[active["id"]] = await restore_mode_snapshot(deps, active)

    snapshot, snapshot_missing = await collect_device_snapshot(deps, entity_configs)
    if snapshot_missing:
        # 采集不到 = 这些设备一旦被本次激活改过就恢复不回去，必须留痕并带给前端。
        deps.warn(
            f"模式 {activation.mode['name']} 有 {len(snapshot_missing)} 个设备未采集到快照，"
            f"停用后将无法恢复: {', '.join(snapshot_missing[:5])}"
        )
        snapshot[SNAPSHOT_MISSING_KEY] = snapshot_missing
    activation.snapshot = snapshot
    activation.snapshot_missing = snapshot_missing


async def _execute_activation_actions(
    deps: Any, activation: _ActivationContext, entity_configs: list[dict[str, Any]]
) -> None:
    """③ 执行：安防串行且先行，其余设备走开环序列 + 一次失败重试（安防不重试）。"""
    deps.log(f"正在激活模式: {activation.mode['name']}")
    sec_cfg = deps.get_security_config()
    configs_to_run = filter_home_mode_actions_for_linkage_dedupe(entity_configs, activation.meta, sec_cfg)

    # 安防切换必须串行且先行：并发/夹在设备动作里时，最终模式取决于最后一次 set_mode，而且一旦后续设备动作触发整体回滚，房子会停在「模式已切、设备已回滚」的错位状态。
    security_configs = [c for c in configs_to_run if resolve_action_kind(c) == "security"]
    device_configs = [c for c in configs_to_run if resolve_action_kind(c) != "security"]
    activation.security_action_count = len(security_configs)
    activation.previous_security_mode = await deps.get_security_mode() if security_configs else None
    security_results = await run_security_actions(
        deps,
        mode_name=activation.mode["name"],
        current_mode=activation.previous_security_mode,
        source=activation.trigger.source,
        configs=security_configs,
        execute=lambda config: _execute_home_mode_action(deps, config),
    )

    device_results = await execute_action_sequence(
        device_configs,
        lambda config: _execute_home_mode_action(deps, config),
        "milliseconds",
    )
    results = [*security_results, *device_results]
    activation.results = results
    ordered_configs = [*security_configs, *device_configs]

    failed_indices = [idx for idx, result in enumerate(results) if not result.get("success")]
    run = _ActionRunState(configs=ordered_configs, results=results, failed_indices=failed_indices)
    # 安防动作不进入并发重试：多条 security 动作并发重试会让最终模式无法预测。
    run.failed_indices = [idx for idx in run.failed_indices if resolve_action_kind(ordered_configs[idx]) != "security"]
    activation.retry_results = await _retry_failed_home_mode_actions(deps, activation.mode["name"], run)


async def _finalize_safely(deps: Any, activation: _ActivationContext, final_success: int) -> HomeModeActivateResult:
    """④ 收尾记录。已经提交的激活不该因为写日志 / 通知失败而变成 500。"""
    try:
        return await _finalize_home_mode_activation(deps, activation, final_success)
    except Exception as exc:
        deps.warn(f"模式 {activation.mode['name']} 已激活，但收尾记录失败: {exc}")
        return {
            "success": True,
            "modeId": activation.trigger.mode_id,
            "modeName": activation.mode["name"],
            "active": True,
            "executed": final_success,
            "total": len(activation.results),
        }


async def _rollback_interrupted_activation(
    state: HomeModeActivateState, deps: Any, activation: _ActivationContext
) -> None:
    """异常 / 取消兜底：回滚已执行的设备与安防动作，并留下失败触发日志。

    取消（客户端断开、进程收尾）也要走这里：半执行的设备动作不会自己回滚，而 claim
    一旦留着，低优先级联动会被静默拦截 15–30 分钟。
    """
    try:
        # shield：外层被取消时仍然让回滚跑完，否则磁盘上会留下半执行状态。
        await asyncio.shield(_abort_failed_activation(deps, state, activation))
    except asyncio.CancelledError:
        deps.warn(f"模式 {activation.mode['name']} 激活被取消，回滚未完成，请手动检查设备状态与联动仲裁")
    except Exception as exc:
        deps.warn(f"模式 {activation.mode['name']} 激活异常后回滚失败: {exc}")




