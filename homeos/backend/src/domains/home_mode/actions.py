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
import json
import logging
import time
from dataclasses import dataclass, field
from typing import Any, TypedDict, cast

from .presence_rules import away_conflict_result, find_blocking_away_mode
from .presets import collect_home_mode_target_actions, resolve_action_kind
from .records import (
    build_action_trace,
    build_notify_action_result,
    build_security_action_result,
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
    HomeModeSnapshotOutcome,
    read_snapshot,
    restore_mode_snapshot,
)
from .snapshot import collect_device_snapshot
from .validation import is_action_permitted
from ..automation.exec.execute_action_sequence import execute_action_sequence
from ..proxy.verification import describe_service_verification
from ..security.entity_execute_acl import assert_entity_targets_execute_authorized
from ...platform.core.http.errors import api_error, bad_request, not_found

logger = logging.getLogger("homeos.home_mode")

#: 服务调用响应里没有目标实体时（HA 对离线 / 跳过同样返回 200）回读状态的等待时间。
#: WS 状态回推通常 <100ms，留一点余量后仍读不到就按「未确认」处理，而不是伪造成功。
HA_VERIFY_RETRY_DELAY_SECONDS = 0.25

  # 激活失败阈值：失败动作占比达到该比例就整体回滚（不能只在「全部失败」时回滚）。
MODE_ACTIVATION_FAILURE_RATIO = 0.5


def _read_actions(raw: Any) -> list[dict[str, Any]]:
    if isinstance(raw, list):
        return raw
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
        except (TypeError, ValueError) as exc:
            logger.warning("家庭模式 actions 字段不是合法 JSON: %s", exc)
            bad_request(api_error("HOME_MODE_CONFIG_PARSE_FAILED"))
        if isinstance(parsed, list):
            return parsed
    bad_request(api_error("HOME_MODE_CONFIG_PARSE_FAILED"))
    return []


def filter_home_mode_actions_for_linkage_dedupe(
    entity_configs: list[dict[str, Any]],
    meta: dict[str, Any] | None,
    sec_cfg: dict[str, Any],
) -> list[dict[str, Any]]:
    """联动去重：过滤与安防 / presence / 天气 / 能源链路重复的动作。"""
    source = (meta or {}).get("source")
    reason = str((meta or {}).get("reason") or "")
    if source == "security":
        return [c for c in entity_configs if resolve_action_kind(c) != "security"]
    if (
        source == "trigger"
        and reason == "all_leave"
        and (sec_cfg.get("autoArmOnEveryoneLeft") or sec_cfg.get("autoUpgradeToAwayOnEveryoneLeft"))
    ):
        return [
            c
            for c in entity_configs
            if resolve_action_kind(c) != "security" or str(c.get("entity_id") or "").strip() != "armed_away"
        ]
    if source == "trigger" and reason.startswith("arrive_home") and sec_cfg.get("autoDisarmOnFirstHome"):
        return [
            c
            for c in entity_configs
            if resolve_action_kind(c) != "security" or str(c.get("entity_id") or "").strip() != "armed_home"
        ]
    if source in ("weather_linkage", "energy_linkage"):
        return [c for c in entity_configs if resolve_action_kind(c) != "security"]
    return entity_configs


async def _verify_action_outcome(
    deps: Any,
    domain: str,
    service: str,
    entity_id: str,
    service_data: dict[str, Any],
    response: Any,
) -> dict[str, Any]:
    """判决一次服务调用是否真的落到设备上（三态：True / False / None）。

    HA 对「实体离线 / 被跳过」同样返回 200：只看「没抛异常」会把离线设备记成成功。
    先按响应体校验；响应里没有目标实体时回读一次状态再判定（WS 回推通常 <100ms）。
    """
    verification = describe_service_verification(domain, service, entity_id, service_data, response)
    if verification["verified"] is not None or not verification.get("supported"):
        return verification
    await asyncio.sleep(HA_VERIFY_RETRY_DELAY_SECONDS)
    state = await deps.fetch_entity_state(entity_id)
    if not state:
        # 连状态都读不到：不能断定成功，也不能断定失败，如实标「未确认」。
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


def count_verified(results: list[dict[str, Any]], expected: bool | None) -> int:
    """统计「成功且校验结论为 expected」的条数。

    没有 ``verified`` 键的动作（notify / security）不参与三态统计，否则它们会被
    永远算进「未确认」，让「未确认数」失去意义。
    """
    count = 0
    for result in results:
        if not result.get("success") or "verified" not in result:
            continue
        if result.get("verified") is expected:
            count += 1
    return count


async def _execute_home_mode_action(deps: Any, action: dict[str, Any]) -> dict[str, Any]:
    """执行一条模式动作，并记录耗时（``durationMs``，供 trace 定位慢步骤）。"""
    started = time.monotonic()
    result = await _execute_home_mode_action_inner(deps, action)
    result["durationMs"] = round((time.monotonic() - started) * 1000)
    return result


async def _execute_home_mode_action_inner(deps: Any, action: dict[str, Any]) -> dict[str, Any]:
    kind = resolve_action_kind(action)
    ref = str(action.get("entity_id") or "").strip()
    if not ref:
        return {"entity_id": "unknown", "service": "unknown", "success": False, "error": "缺少目标"}

    try:
        if kind == "notify":
            message = str(
                (action.get("service_data") or {}).get("message") or action.get("entity_id") or "家庭模式已切换"
            )
            return build_notify_action_result(await deps.notify("info", message, "home-mode"))

        if kind == "security":
            return build_security_action_result(ref, await deps.set_security_mode(ref, "home-mode"))

        domain = action.get("domain") or action.get("entity_id", "").split(".")[0]
        service = action.get("service") or "turn_on"
        service_data = action.get("service_data") or {}
        # 运行时兜底：历史存量配置可能含非白名单服务（写时校验上线之前存的）。
        # 这类动作一律不下发，并如实记为失败 —— 静默放过等于「定时执行任意服务」。
        if not is_action_permitted(action):
            return {
                "entity_id": ref,
                "service": f"{domain}.{service}",
                "success": False,
                "error": "service_not_allowed",
            }
        response = await deps.call_service(domain, service, ref, service_data)
        verification = await _verify_action_outcome(deps, domain, service, ref, service_data, response)
        result: dict[str, Any] = {
            "entity_id": ref,
            "service": f"{domain}.{service}",
            # 只有「确认不一致」的设备才算失败；「未确认」保持 success=True 并单独计数，
            # 否则 transition / 状态回推延迟会把正常动作误判成失败并触发整组回滚。
            "success": verification["verified"] is not False,
            "verified": verification["verified"],
        }
        if verification["verified"] is False:
            result["error"] = f"设备状态未按预期变化（{verification.get('reason') or 'unknown'}）"
        elif verification["verified"] is None and verification.get("supported"):
            result["unverified"] = True
        return result
    except Exception as exc:
        return {
            "entity_id": ref,
            "service": f"{action.get('domain') or '?'}.{action.get('service') or '?'}",
            "success": False,
            "error": str(exc),
        }


class HomeModeActivateState:
    def __init__(self, getter, setter) -> None:
        self._get = getter
        self._set = setter

    def get_active_mode_id(self) -> str | None:
        return self._get()

    def set_active_mode_id(self, mode_id: str | None) -> None:
        self._set(mode_id)


@dataclass(frozen=True)
class _ModeTriggerContext:
    """触发上下文：模式 id / 名称 / 来源 / 原始 reason / 追踪 id，供日志与执行历史复用。"""

    mode_id: str
    mode_name: str
    source: str
    raw_reason: Any
    #: 这一轮激活的追踪 id：触发日志 / 执行历史 / 逐动作 trace 三处共用同一个值。
    run_id: str = ""


@dataclass
class _ActionRunState:
    """动作执行状态：待执行配置、逐条结果与当前失败下标（重试会原地改写）。"""

    configs: list[dict[str, Any]]
    results: list[dict[str, Any]]
    failed_indices: list[int]


@dataclass
class _ActivationContext:
    """激活过程的共享上下文：模式、触发方、回滚快照与执行 / 重试结果。"""

    mode: dict[str, Any]
    trigger: _ModeTriggerContext
    snapshot: dict[str, Any]
    results: list[dict[str, Any]]
    retry_results: list[dict[str, Any]]
    #: 激活时没采集到快照的实体（无法在失败 / 停用时恢复）。
    snapshot_missing: list[str] = field(default_factory=list)
    #: 执行本次激活的 security 动作之前的安防模式；中止时用它回滚。
    previous_security_mode: str | None = None
    #: 本次实际执行过的 security 动作条数（0 表示无需回滚）。
    security_action_count: int = 0
    #: 被本次激活顶掉的同组旧模式（DB 里尚未停用，只有提交成功后才停用）。
    displaced_modes: list[dict[str, Any]] = field(default_factory=list)
    #: 旧模式设备快照的恢复结果（中止时要用它判断能否回放旧模式）。
    conflict_restore: dict[str, HomeModeSnapshotOutcome] = field(default_factory=dict)
    #: 触发元信息（`source` / `reason` / `actor`），联动去重按来源过滤时要用。
    meta: dict[str, Any] | None = None
    #: 已走过中止流程（避免异常兜底再回滚一次）。
    aborted: bool = False
    #: ④ 提交已完成。提交之后即便收尾记录失败也不能再把设备滚回去。
    committed: bool = False


def _trigger_log_payload(trigger: _ModeTriggerContext, event_reason: Any, success: bool) -> dict[str, Any]:
    """构造 push_trigger_log 的触发日志负载。"""
    return {
        "modeId": trigger.mode_id,
        "modeName": trigger.mode_name,
        "source": trigger.source,
        "reason": event_reason,
        "success": success,
    }


class HomeModeActivateResult(TypedDict, total=False):
    """家庭模式激活/幂等结果。"""

    success: bool
    #: 与 ``success`` 同值的历史键：早返回分支写的是 ``ok``，记录层读的也是
    #: ``result.get("ok")``，所以它属于契约的一部分。
    ok: bool
    modeId: str
    modeName: str
    active: bool
    alreadyActive: bool
    executed: int
    total: int
    retried: int
    results: list[Any]
    failedItems: list[Any]
    appliedCount: int
    failedCount: int
    verifiedCount: int
    unverifiedCount: int
    snapshotIncomplete: bool
    snapshotMissing: list[str]
    # 同互斥组旧模式设备恢复不完整时的模式名列表（提交仍成功，但必须让调用方可见）。
    displacedRestoreIncomplete: list[str]
    failedRestoreEntities: list[str]
    message: str
    error: str
    skipped: bool
    reason: str
    unmetConditions: list[int]


class HomeModeDeactivateResult(TypedDict, total=False):
    """家庭模式停用结果。"""

    success: bool
    modeId: str
    modeName: str
    active: bool
    restored: int
    unchanged: int
    failed: int
    incomplete: bool
    restoreIncomplete: bool
    haOffline: bool
    skippedDomains: list[str]
    #: 被其他激活模式接管的实体：按归属仲裁跳过，不算恢复失败。
    skippedOwned: list[str]
    #: 本次调用是「回放残留快照」（模式本来就不在激活态）。
    retryRestore: bool
    #: 本次是自动回落（模式结束但设备保持现状）。
    settled: bool
    failedEntities: list[str]
    missingEntities: list[str]
    exclusiveGroup: str
    message: str


def _already_active_home_mode_result(mode: dict[str, Any], mode_id: str) -> HomeModeActivateResult:
    """重复激活时直接返回的幂等结果。"""
    return {
        "success": True,
        "modeId": mode_id,
        "modeName": mode["name"],
        "active": True,
        "alreadyActive": True,
        "executed": 0,
        "total": 0,
        "retried": 0,
        "results": [],
    }


async def _retry_failed_home_mode_actions(deps: Any, mode_name: str, run: _ActionRunState) -> list[dict[str, Any]]:
    """按配置次数串行重试失败动作（原地更新 run.results），返回重试成功的条目。"""
    retry_results: list[dict[str, Any]] = []
    if not run.failed_indices:
        return retry_results

    deps.warn(f"模式 {mode_name} 有 {len(run.failed_indices)} 个设备执行失败,开始重试...")
    apply_max_retries = int(deps.get_apply_max_retries() or 0)
    attempt = 0
    while attempt < apply_max_retries and run.failed_indices:
        deps.log(f"重试第 {attempt + 1}/{apply_max_retries} 次,共 {len(run.failed_indices)} 个设备")
        await asyncio.sleep(1)
        retry_batch = await asyncio.gather(
            *(_execute_home_mode_action(deps, run.configs[idx]) for idx in run.failed_indices)
        )
        still_failed: list[int] = []
        for position, original_idx in enumerate(run.failed_indices):
            result = retry_batch[position]
            run.results[original_idx] = result
            if result.get("success"):
                retry_results.append(result)
            else:
                still_failed.append(original_idx)
        run.failed_indices = still_failed
        attempt += 1
    return retry_results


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
    # 回滚不完整（HA 断连 / 部分实体恢复失败）时必须保留快照：
    # 否则用户失去唯一的手动恢复依据，设备将停留在半执行状态。
    rollback_incomplete = bool(rollback.get("incomplete"))
    # 新模式还没提交 is_active（见 activate_home_mode 的两阶段顺序），这里只清掉
    # 上一次激活可能残留的快照列，避免下次激活拿旧快照回滚。
    # 回滚不完整时把**本次**快照写进去：通知里承诺「已保留设备快照」，库里就必须真的
    # 有可恢复内容 —— 只 keep 不清会留下 NULL 或上一次的旧快照。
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

    # 安防动作也在快照之外：它改的是面板状态机，不会随设备快照回滚。
    # 不回滚就会出现「家庭模式激活失败、灯已还原，但房子已经撤防」。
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
        # 多互斥组：另一个组可能仍有激活模式，指针不能简单清空，要按 DB 重算，
        # 否则后续无参停用 / 上下文展示会丢失「另一个组」的激活目标。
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
    # ①c 在场互斥：离家/度假生效（家里没人）期间，睡眠、影音、用餐不该被**自动**唤醒。
    # 手动切换与「到家类」模式放行：开锁进门必须能结束离家，否则回家回不来。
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
    # ``arbiterSource``：联动来源与仲裁来源可以不同。典型例子是「用户在安防面板上
    # 手动布防 → 联动激活家庭模式」：``source`` 仍是 security（决定动作去重与日志），
    # 但仲裁维度必须按 manual 计算，否则会被家庭模式自己的 userLocked 锁挡住。
    arbiter = deps.linkage_arbiter.try_acquire(
        (meta or {}).get("arbiterSource") or (meta or {}).get("source"),
        claim_ttl_ms=max(1, int(hm_cfg.get("linkageClaimTtlMin") or 15)) * 60_000,
        manual_lock_ms=max(0, int(hm_cfg.get("manualLockTtlMin") or 30)) * 60_000,
    )
    if not arbiter.get("ok"):
        deps.warn(f"家庭模式激活被联动仲裁拦截: {arbiter.get('reason')}")
        deps.push_trigger_log(_trigger_log_payload(trigger, trigger.raw_reason or arbiter.get("reason"), False))
        bad_request(api_error("HOME_MODE_LINKAGE_BLOCKED", arbiter.get("reason")))

    # 仲裁器已 acquire：这之后的**任何**异常与取消都必须自己释放 claim 并回滚已执行的动作。
    # 否则 claim 会一直占着 TTL（低优先级联动被静默拦截 15–30 分钟），设备停在半执行状态，
    # 既没有快照回滚也没有触发日志 —— 和「什么都没发生」无法区分。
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
        # 提交成功后保留 claim（与改动前一致：手动激活后给一个不被低优先级联动覆盖的窗口）；
        # 其余路径（被拒 / 中止 / 异常 / 取消）都要把 claim 还回去。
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
    # 明确失败（``verified is False``）与「成功但未确认」必须分开判：
    # - 任一动作**明确没到位**就整组回滚（此前要失败 ≥50% 才回滚，1/9 失败也会提交，
    #   用户看到「已激活」而灯没亮）；
    # - 全部「未确认」不算失败，但提交后标 ``partial``，界面显示「部分设备未确认」；
    # - 动作全被联动去重（results 为空）时**不提交**，报「无可执行动作」——
    #   否则会出现「零执行也激活成功」。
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

    # 安防切换必须串行且先行：并发/夹在设备动作里时，最终模式取决于最后一次 set_mode，
    # 而且一旦后续设备动作触发整体回滚，房子会停在「模式已切、设备已回滚」的错位状态。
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


def _should_clear_group(group_ids: list[str], restore_incomplete: bool, force: bool) -> bool:
    """是否清除同组激活标记：恢复成功，或用户显式强制退出。"""
    if not group_ids:
        return False
    return not restore_incomplete or force


def _should_report_incomplete(restore_incomplete: bool, force: bool) -> bool:
    """是否需要以「停用未完成」返回（未强制退出时）。"""
    return restore_incomplete and not force


async def _forced_incomplete_note(
    deps: Any,
    mode: dict[str, Any],
    restore_outcome: HomeModeSnapshotOutcome,
    restore_incomplete: bool,
    force: bool,
    failed: int,
    attempted: int,
) -> tuple[str, bool]:
    """强制退出时追加文案并发 warning 通知；返回 ``(结果后缀, 是否强制退出)``。"""
    if not (restore_incomplete and force):
        return "", False
    ha_offline = bool(restore_outcome.get("haOffline"))
    await deps.notify(
        "warning",
        f"模式 {mode['name']} 已退出，但设备状态未完全恢复"
        + ("（HA 未连接）" if ha_offline else f"（{failed}/{attempted} 失败）")
        + "，快照已保留",
        "home-mode",
    )
    if ha_offline:
        return "；HA 未连接，设备未恢复（已强制退出，快照保留供手动恢复）", True
    return f"；{failed} 个设备恢复失败（已强制退出，快照保留供手动恢复）", True


def _pending_restore_done_message(name: str, restored: int, skipped_owned: list[str]) -> str:
    """待恢复快照回放成功的文案（与停用文案区分：模式本来就不在激活态）。"""
    message = f"「{name}」的残留设备快照已恢复 {restored} 个"
    if skipped_owned:
        message += f"，{len(skipped_owned)} 个设备由其他激活模式控制，保持现状"
    return message


def _pending_restore_incomplete_message(mode: dict[str, Any], outcome: HomeModeSnapshotOutcome) -> str:
    """待恢复快照回放失败的文案：说清是「没恢复完」而不是「模式还激活着」。"""
    if outcome.get("haOffline"):
        return f"「{mode['name']}」的残留快照未能恢复：HA 未连接，快照已保留可稍后重试"
    return (
        f"「{mode['name']}」的残留快照恢复未完成："
        f"{outcome['failed']}/{outcome['attempted']} 个设备失败，快照已保留可重试"
    )


async def _report_incomplete_deactivate(
    deps: Any,
    mode: dict[str, Any],
    restore_outcome: HomeModeSnapshotOutcome,
    prev_mode_id: str,
    group: str,
) -> HomeModeDeactivateResult:
    """恢复不完整且未强制退出：保持激活态、保留快照，并返回可重试的失败结果。

    ``attempted`` 为 0 且 ``haOffline`` 时不能说「0/0 个设备恢复失败」—— 那不是设备
    失败，而是根本没开始恢复（HA 未连接）。
    """
    ha_offline = bool(restore_outcome.get("haOffline"))
    message = (
        "HA 未连接，无法恢复设备状态（快照已保留，可稍后重试恢复或强制退出）"
        if ha_offline
        else (
            f"模式 {mode['name']} 停用未完成："
            f"{restore_outcome['failed']}/{restore_outcome['attempted']} 个设备恢复失败，已保留快照"
        )
    )
    await deps.notify("warning", message, "home-mode")
    deps.push_trigger_log(
        {
            "modeId": prev_mode_id,
            "modeName": mode["name"],
            "source": "deactivate",
            "reason": f"恢复不完整：成功 {restore_outcome['restored']}、失败 {restore_outcome['failed']}",
            "success": False,
        }
    )
    return {
        "success": False,
        "modeId": prev_mode_id,
        "modeName": mode["name"],
        "active": True,
        "restored": restore_outcome["restored"],
        "unchanged": restore_outcome["unchanged"],
        "failed": restore_outcome["failed"],
        "incomplete": True,
        "restoreIncomplete": True,
        "haOffline": ha_offline,
        "skippedDomains": restore_outcome["skippedDomains"],
        "failedEntities": restore_outcome["failedEntities"],
        "missingEntities": restore_outcome["missingEntities"],
        "exclusiveGroup": group,
        "message": message,
    }


async def _restore_note_suffixes(
    deps: Any,
    mode: dict[str, Any],
    outcome: HomeModeSnapshotOutcome,
    force: bool,
    failed: int,
    attempted: int,
) -> tuple[str, bool]:
    """拼「停用结果」文案并补齐相关通知，返回 ``(文案后缀, 是否强制退出且未完全恢复)``。

    每种没恢复的原因都必须说清：域不支持 / 被其他模式接管 / 激活时就没快照。
    只给一句「已恢复 N 个设备」会让用户以为剩下的设备也恢复了。
    """
    forced_note, forced_incomplete = await _forced_incomplete_note(
        deps, mode, outcome, bool(outcome["incomplete"]), force, failed, attempted
    )
    message = forced_note
    skipped_domains = outcome["skippedDomains"]
    if skipped_domains:
        message += f"，{len(skipped_domains)} 类域不支持恢复（{'/'.join(skipped_domains)}）"
    if outcome["skippedOwned"]:
        # 归属仲裁跳过的设备不是「恢复失败」：它们由另一个仍生效的模式接管，
        # 硬回放只会把对方刚设好的状态改回去。必须让用户知道是谁在管。
        owners = set(outcome["ownedElsewhere"].values())
        message += (
            f"，{len(outcome['skippedOwned'])} 个设备由其他激活模式（{'、'.join(sorted(owners))}）控制，保持其设置"
        )
    missing_entities = outcome["missingEntities"]
    if missing_entities:
        # 激活时就没采集到快照的设备：它们的状态永远不会被恢复，必须点名而不是沉默。
        message += f"，{len(missing_entities)} 个设备激活时未采集快照（无法恢复）"
        await deps.notify(
            "warning",
            f"模式 {mode['name']} 有 {len(missing_entities)} 个设备未采集过快照，已跳过恢复："
            + "、".join(missing_entities[:5]),
            "home-mode",
        )
    return message, forced_incomplete


async def _restore_pending_snapshot(
    deps: Any,
    mode: dict[str, Any],
    mode_id: str,
    group: str,
    restore_outcome: HomeModeSnapshotOutcome,
) -> HomeModeDeactivateResult:
    if restore_outcome["incomplete"]:
        message = _pending_restore_incomplete_message(mode, restore_outcome)
        await deps.notify("warning", message, "home-mode")
        return {
            "success": False,
            "modeId": mode_id,
            "modeName": mode["name"],
            "active": False,
            "restoreIncomplete": True,
            "retryRestore": True,
            "haOffline": bool(restore_outcome.get("haOffline")),
            "failed": restore_outcome["failed"],
            "failedEntities": restore_outcome["failedEntities"],
            "skippedOwned": restore_outcome["skippedOwned"],
            "exclusiveGroup": group,
            "message": message,
        }
    await deps.deactivate_in_db(mode_id)
    message = _pending_restore_done_message(mode["name"], restore_outcome["restored"], restore_outcome["skippedOwned"])
    deps.push_trigger_log(
        {"modeId": mode_id, "modeName": mode["name"], "source": "deactivate", "reason": message, "success": True}
    )
    return {
        "success": True,
        "modeId": mode_id,
        "modeName": mode["name"],
        "active": False,
        "restored": restore_outcome["restored"],
        "unchanged": restore_outcome["unchanged"],
        "failed": 0,
        "incomplete": False,
        "restoreIncomplete": False,
        "retryRestore": True,
        "skippedOwned": restore_outcome["skippedOwned"],
        "exclusiveGroup": group,
        "message": message,
    }


async def deactivate_home_mode(
    state: HomeModeActivateState, deps: Any, mode_id: str | None = None, *, force: bool = False
) -> HomeModeDeactivateResult:
    """停用家庭模式（或指定的某一个互斥组）。

    顺序：解析目标（缺省用内存指针，为空时退化为「优先级最高的激活模式」，因为多互斥组
    同时激活时指针只记得一个）→ 回放快照恢复设备 → 清组内激活标记 → 重算内存指针，
    无任何激活模式时释放联动仲裁。

    「恢复不完整」是唯一允许的中间态：服务端保持模式激活、保留快照，返回
    `restoreIncomplete=True` 与失败明细，前端据此给出重试入口 —— 不能假装已经退出。

    Args:
        state: 进程内「当前激活模式 id」指针。
        deps: 领域依赖注入对象。
        mode_id: 目标模式 id；`None` 表示停用当前指针指向的模式。
        force: HA 离线/部分恢复失败时仍允许退出模式（保留快照供手动恢复）。
            默认 ``False``：保持「未完全恢复就不算退出」的严格语义。
    """
    target_id = mode_id or state.get_active_mode_id()
    if not target_id:
        # 多互斥组场景下内存指针可能只指向其中一个；为空时退化为「优先级最高的激活模式」。
        first_active = await deps.find_first_active()
        target_id = first_active["id"] if first_active else None
    if not target_id:
        return {"success": True, "message": "无激活模式"}

    mode = await deps.find_mode(target_id)
    if mode is None:
        if state.get_active_mode_id() == target_id:
            state.set_active_mode_id(None)
        return {"success": True, "message": "无激活模式"}
    was_active = bool(mode.get("isActive"))
    pending_restore = bool(read_snapshot(mode.get("deviceSnapshot")))
    if not was_active and not pending_restore and state.get_active_mode_id() != target_id:
        return {"success": True, "message": "模式未激活"}

    prev_mode_id = target_id
    group = mode.get("exclusiveGroup") or "default"
    restore_outcome = await restore_mode_snapshot(deps, mode)
    restored = restore_outcome["restored"]
    attempted = restore_outcome["attempted"]
    failed = restore_outcome["failed"]
    skipped_domains = restore_outcome["skippedDomains"]
    skipped_owned = restore_outcome["skippedOwned"]
    failed_entities = restore_outcome["failedEntities"]
    missing_entities = restore_outcome["missingEntities"]
    restore_incomplete = bool(restore_outcome["incomplete"])

    if not was_active:
        return await _restore_pending_snapshot(deps, mode, prev_mode_id, group, restore_outcome)

    active_modes = await deps.list_active_modes()
    group_ids = [m["id"] for m in active_modes if (m.get("exclusiveGroup") or "default") == group]
    # force=true 时即使恢复不完整也清激活标记；``incomplete=True`` 让
    # ``clear_group_active`` **保留** device_snapshot，用户仍可手动恢复。
    if _should_clear_group(group_ids, restore_incomplete, force):
        await deps.clear_group_active(group_ids, restore_incomplete)

    still_active = await deps.find_first_active()
    state.set_active_mode_id(still_active["id"] if still_active else None)
    if not still_active:
        deps.linkage_arbiter.release()

    # 多互斥组可同时激活：前端据此只移除本条，而不是清空所有激活标记。
    remaining_active_ids = [m["id"] for m in await deps.list_active_modes() if m["id"] != prev_mode_id]

    # 恢复不完整时「已停用」是假象：模式仍是激活态、快照仍保留，用户可重试恢复。
    # ``force=true`` 是离线场景的逃生口：退出模式，但设备仍停在半执行状态，
    # 必须明确告警并保留快照。
    if _should_report_incomplete(restore_incomplete, force):
        return await _report_incomplete_deactivate(deps, mode, restore_outcome, prev_mode_id, group)

    await deps.emit_home_mode_event(
        "homeMode.deactivated",
        {
            "modeId": prev_mode_id,
            "exclusiveGroup": group,
            "remainingActiveModeIds": remaining_active_ids,
        },
    )
    if skipped_domains:
        await deps.emit_home_mode_event(
            "homeMode.restoreIncomplete",
            {
                "modeId": prev_mode_id,
                "exclusiveGroup": group,
                "skippedDomains": skipped_domains,
                "restored": restored,
            },
        )
    restored_message = f"已恢复 {restored} 个设备"
    forced_note, forced_incomplete = await _restore_note_suffixes(deps, mode, restore_outcome, force, failed, attempted)
    restored_message += forced_note
    deps.push_trigger_log(
        {
            "modeId": prev_mode_id,
            "modeName": mode["name"],
            "source": "deactivate",
            "reason": restored_message,
            "success": True,
        }
    )
    suffix = f";仍激活: {still_active['name']}" if still_active else ""
    deps.log(f'模式组"{group}"已停用({mode["name"]}),{restored_message}{suffix}')
    return {
        "success": True,
        "modeId": prev_mode_id,
        "modeName": mode["name"],
        "active": False,
        "restored": restored,
        "unchanged": restore_outcome["unchanged"],
        "failed": failed,
        "incomplete": False,
        "restoreIncomplete": forced_incomplete,
        "haOffline": bool(restore_outcome.get("haOffline")),
        "skippedDomains": skipped_domains,
        "skippedOwned": skipped_owned,
        "failedEntities": failed_entities,
        "missingEntities": missing_entities,
        "exclusiveGroup": group,
        "message": restored_message,
    }
