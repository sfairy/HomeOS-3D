"""家庭模式停用编排：快照回放、清激活组与内存指针重算（从 actions.py 拆出）。"""

from __future__ import annotations

from typing import Any

from .actions_context import (
    HomeModeActivateState,
    HomeModeDeactivateResult,
    _pending_restore_done_message,
    _pending_restore_incomplete_message,
    _report_incomplete_deactivate,
    _restore_note_suffixes,
    _should_clear_group,
    _should_report_incomplete,
)
from .restore import HomeModeSnapshotOutcome, read_snapshot, restore_mode_snapshot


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
    # force=true 时即使恢复不完整也清激活标记；``incomplete=True`` 让``clear_group_active`` **保留** device_snapshot，用户仍可手动恢复。
    if _should_clear_group(group_ids, restore_incomplete, force):
        await deps.clear_group_active(group_ids, restore_incomplete)

    still_active = await deps.find_first_active()
    state.set_active_mode_id(still_active["id"] if still_active else None)
    if not still_active:
        deps.linkage_arbiter.release()

    # 多互斥组可同时激活：前端据此只移除本条，而不是清空所有激活标记。
    remaining_active_ids = [m["id"] for m in await deps.list_active_modes() if m["id"] != prev_mode_id]

    # 恢复不完整时「已停用」是假象：模式仍是激活态、快照仍保留，用户可重试恢复。``force=true`` 是离线场景的逃生口：退出模式，但设备仍停在半执行状态，必须明确告警并保留快照。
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
