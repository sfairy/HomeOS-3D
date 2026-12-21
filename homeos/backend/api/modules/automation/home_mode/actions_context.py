"""家庭模式动作执行共享上下文与结果构造（纯类型 / 文案 / 状态结果，不依赖执行编排）。"""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any, TypedDict

from .restore import HomeModeSnapshotOutcome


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
    #: 与 ``success`` 同值的历史键：早返回分支写的是 ``ok``，记录层读的也是``result.get("ok")``，所以它属于契约的一部分。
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
        # 归属仲裁跳过的设备不是「恢复失败」：它们由另一个仍生效的模式接管，硬回放只会把对方刚设好的状态改回去。必须让用户知道是谁在管。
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
