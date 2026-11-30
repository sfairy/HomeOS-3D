"""HA 状态变更的落库与副作用扇出（从 ``bootstrap.lifespan`` 拆出）。

这里只关心「一条 HA 状态变更/对账快照进来之后要做什么」：

- 热路径：把单条变更写进 L1 与环形缓冲（``_apply_state_change``）；
- 删除：从 L1 摘掉实体并交给网关广播删除（``_apply_entity_removal``）；
- 冷路径：家庭模式 / 安防域 / 通知 / 顾问用量的独立副作用（``_run_state_change_effects``）；
- 对账：初始与周期快照的整体写入与全量广播（``_apply_initial_snapshot``）。

拆出的原因是 ``lifespan`` 已经是「装配宿主」，这些纯业务判定放进去只会继续把它撑长；
本模块不持有任何全局状态，``app`` 只作为 service locator 使用。
"""

from __future__ import annotations

import asyncio
import logging
from typing import Any

from fastapi import FastAPI

from ..domains.energy.backfill import EnergyBackfillService
from ..platform.core.runtime.observability import record_ha_counter
from ..realtime.state_divergence import compare_state_models, record_divergence
from ..realtime.ws_payloads import REPLAY_ONLY_MAX_CHANGES

logger = logging.getLogger("homeos.app")

#: 对账差异超过这个条数就不再逐条补推，改为让前端整表重拉。
#:
#: 逐条补推要跑完整套冷路径副作用（家庭模式 / 安防域 / 通知规则）并逐个广播，几百条
#: 会把这个本该是「后台修复」的路径拖成一次全屋事件风暴；而且这些变化多半发生在几小时
#: 前的断连窗口里，边沿触发重放的意义已经不大。超过阈值时直接 ``resync_suggested``，
#: 让客户端用一次 REST 拉取拿到权威结果。
RESYNC_BROADCAST_MAX_CHANGES = min(REPLAY_ONLY_MAX_CHANGES, 200)


def _schedule_energy_backfill(app: FastAPI, entities: list[dict[str, Any]]) -> None:
    """按 attributes 发现电量实体并回填近 N 天（首次快照后按节流策略跑一次）。

    放在这里而不是 ``lifespan`` 装配阶段：``lifespan`` 已经很大，而本模块就是它的
    业务旁路，天然适合承载这类旁路任务。
    服务实例懒加载并挂在 ``app.state`` 上，避免启动早期就依赖 HA 已连接。
    """
    try:
        service = getattr(app.state, "energy_backfill", None)
        if service is None:
            service = EnergyBackfillService(event_log=app.state.event_log, ha=app.state.ha_connector)
            service.bind_loop(asyncio.get_running_loop())
            app.state.energy_backfill = service
        service.on_full_snapshot(entities)
    except Exception:  # 回填属旁路增强：装配失败不能影响快照落库与广播
        logger.debug("能耗回填调度失败", exc_info=True)


def _enrich_entity(app: FastAPI, entity: dict[str, Any]) -> dict[str, Any]:
    """给单个实体补全区域与设备归属；索引未就绪 / 无变化时原样返回。

    抽出来的原因：快照路径要逐条调用它，写成内联会重复「取服务 + 判空」这两步。
    """
    service = getattr(app.state, "entity_area", None)
    enrich = getattr(service, "enrich_entity_sync", None)
    if not callable(enrich):
        return entity
    return enrich(entity)


def _enrich_state_pair(app: FastAPI, change: dict[str, Any]) -> None:
    """给状态变更的 ``new_state`` / ``old_state`` 补全区域与**设备归属**。

    为什么必须在**入库前**做：HA 的 ``/api/states`` 与 WS 推送都**不携带**
    ``attributes.device_id`` —— 它只存在于 HA 的实体注册表里（``config/entity_registry/list``）。
    而 WS 广播（``to_ws_state_change_payload``）把 ``new_state`` 原样透传给前端，
    前端因此永远拿不到设备归属，只能把「一台设备」数成它的实体个数：
    截图里一台路由器会分成「WiFi管理 / 访客WiFi / 指示灯」三台，主卫三件套分成三台。

    补在这一层而不是各消费点：凡是读 ``store`` 的地方（WS 增量、REST 列表、派生索引、
    设备健康、离线计数）都走同一份 dict，补一次全部受益。

    ``enrich_entity_sync`` 在索引未就绪时原样返回，因此早期事件不会报错，只是暂时没有归属；
    索引加载后由 ``publish_entity_area_updates`` 补发（那条路径同样比对 ``device_id``）。
    """
    for key in ("new_state", "old_state"):
        state = change.get(key)
        if not isinstance(state, dict):
            continue
        enriched = _enrich_entity(app, state)
        if enriched is not state:
            change[key] = enriched


def _apply_state_change(app: FastAPI, gateway: Any, store: Any, change: dict[str, Any]) -> bool:
    """把单条 HA 状态变更落到 L1（同步热路径）；返回是否真的写入。

    旧状态缺失时从本地 L1 补全，保证副作用消费者拿到完整变更。

    写入走 ``apply_state_changed_hot``（带 ``last_updated`` 单调守卫）：实时事件完全可能
    「晚到但更旧」（合并窗口、重连回放、HA 侧重发），无条件覆盖会让 L1 永久停在旧值上，
    而且**没有任何后续机制**能纠正 —— HA 只在真变化时才推送。
    被拒时返回 ``False``，调用方据此跳过副作用与广播（旧帧不该再次触发自动化）。
    """
    entity_id = change.get("entity_id")
    if not entity_id:
        return False
    # 先补全 device_id / 区域，再写库并向下扇出：前端拿到的每一份状态都要带设备归属。
    _enrich_state_pair(app, change)
    if change.get("old_state") is None:
        previous = store.get(str(entity_id))
        if previous is not None:
            # 就地补全：下游（安防边沿判定、通知规则、家庭模式触发）都在同一个 dict 上做
            # 「旧态 → 新态」比较，只改局部变量会让它们全部看到 old_state=None。
            change["old_state"] = previous
    accepted = store.apply_state_changed_hot(
        {
            "entity_id": str(entity_id),
            "new_state": change.get("new_state"),
            "changed_at": change.get("changed_at"),
        }
    )
    if not accepted:
        record_ha_counter("state_stale_rejected")
    return bool(accepted)


def _apply_entity_removal(app: FastAPI, store: Any, change: dict[str, Any]) -> dict[str, Any] | None:
    """实体在 HA 中被删除（``state_changed`` 且 ``new_state=None``）。

    只做「从 L1 摘掉 + 交给网关广播删除」两件事：

    - 不跑冷路径副作用（家庭模式 / 安防 / 通知规则）。这些消费者都是拿「旧态 → 新态」
      做边沿比较，而删除事件没有新态，喂进去只会让它们把实体判成 ``unknown`` 而不是
      「消失」；真正需要感知设备离线的链路（``unavailable`` 状态、注册表变更）另有来源。
    - 删除也要进环形缓冲（``apply_change`` 传 ``None``）：断线重连的增量回放必须能拿到
      「这条被删了」，否则客户端只能等下一次全量才把幽灵实体清掉。
    """
    entity_id = str(change.get("entity_id") or "")
    if not entity_id:
        return None
    previous = store.remove(entity_id, change.get("changed_at"))
    if previous is None:
        # 本地本来就没有：不用广播，但也不能算一次变更（否则重复删除事件会刷屏）。
        return None
    if change.get("old_state") is None:
        change["old_state"] = previous
    app.state.ha_entity_count = max(0, int(getattr(app.state, "ha_entity_count", 0)) - 1)
    return change


async def _fan_out_domain_state_change(app: FastAPI, entity_id: Any, change: dict[str, Any]) -> None:
    """安防域（毫米波 / 在场 / 事件 / 面板）各自独立消费状态变更，单个失败不影响其它域。"""
    for attr in ("mmwave", "presence", "frigate", "security_panel"):
        service = getattr(app.state, attr, None)
        if service is None:
            continue
        try:
            await service.handle_state_change(change)
        except Exception:  # 同上：安防域各自独立，失败只影响自身判定
            logger.warning("%s 状态变更处理失败: entity=%s", attr, entity_id, exc_info=True)


def _fan_out_notifications(notification: Any, entity_id: Any, change: dict[str, Any]) -> None:
    """通知域：设备健康检查（离线/低电量）与告警规则边沿求值，两个 handler 相互独立。"""
    for handler in (
        notification.handle_state_change,
        notification.handle_alert_rule_state_change,
    ):
        try:
            handler(change)
        except Exception:  # 同上：两个 handler 相互独立
            logger.warning("通知 %s 处理状态变更失败: entity=%s", handler.__name__, entity_id, exc_info=True)


async def _run_side_effects(app: FastAPI, entity_id: Any, change: dict[str, Any]) -> None:
    """冷路径副作用扇出：家庭模式 / 安防域 / 通知 / 顾问用量。

    与 L1 写入解耦：对账差异（``_run_reconciled_change_effects``）已经由 ``set_all``
    写过 L1，只需要这一半，不能为了复用把 L1 再写一遍（那会往回放缓冲里塞重复记录）。
    """
    home_mode = getattr(app.state, "home_mode", None)
    if home_mode is not None:
        try:
            await home_mode.handle_state_trigger(
                {
                    "entity_id": entity_id,
                    "old_state": change.get("old_state"),
                    "new_state": change.get("new_state"),
                }
            )
        except Exception:  # 冷路径副作用互不隔离：单个失败不能带塌其余副作用
            logger.warning("家庭模式状态触发失败: entity=%s", entity_id, exc_info=True)
    await _fan_out_domain_state_change(app, entity_id, change)
    notification = getattr(app.state, "notification", None)
    if notification is not None:
        _fan_out_notifications(notification, entity_id, change)
    advisor_usage = getattr(app.state, "advisor_usage", None)
    if advisor_usage is not None:
        try:
            advisor_usage.track_usage(change)
        except Exception:  # 用量统计属旁路观测，失败不得阻断状态广播
            logger.debug("顾问用量统计失败: entity=%s", entity_id, exc_info=True)


async def _run_reconciled_change_effects(app: FastAPI, change: dict[str, Any]) -> None:
    """对账快照算出的差异：L1 已由 ``set_all`` 写入，这里只补副作用。

    删除不参与：``_apply_entity_removal`` 的语义是「从 L1 摘掉 + 广播」，而差异里的
    删除已经不在 L1 里了，也不该拿「消失」去喂边沿判定（见该函数 docstring）。
    """
    entity_id = change.get("entity_id")
    if not entity_id or change.get("removed"):
        return
    await _run_side_effects(app, entity_id, change)


async def _run_state_change_effects(
    app: FastAPI,
    gateway: Any,
    store: Any,
    change: dict[str, Any],
    *,
    broadcast: bool = True,
) -> dict[str, Any] | None:
    """冷路径副作用：家庭模式触发 / 安防域 / 通知 / 顾问用量 + WS 广播。

    批量调用时传 ``broadcast=False``，由调用方把整批变更一次性交给网关，
    避免每个实体各开一轮广播（每轮都会重算订阅与可见性并逐连接 emit）。
    """
    entity_id = change.get("entity_id")
    if not entity_id:
        return None
    if change.get("removed"):
        return _apply_entity_removal(app, store, change)
    if not _apply_state_change(app, gateway, store, change):
        # 更旧的帧：不写 L1、不跑副作用、不广播。放过去等于「用旧值再触发一次自动化」。
        return None
    await _run_side_effects(app, entity_id, change)
    if broadcast:
        sync_filter = getattr(app.state, "entity_sync_filter", None)
        if sync_filter is None or sync_filter.is_entity_syncable(str(entity_id)):
            await gateway.broadcast_state_changed_batch([change])
    return change


def _stage_batch_changes(
    app: FastAPI,
    store: Any,
    changes: list[Any],
    *,
    already_applied: bool,
    sync_filter: Any,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """逐条落 L1 并分流成「要广播的」与「要跑副作用的」两批。

    两者不是同一集合：隐藏实体要走副作用但不推给客户端；删除事件要走广播（让客户端
    清掉幽灵实体）但不跑「旧态 → 新态」副作用。
    """
    applied: list[dict[str, Any]] = []
    deferred: list[dict[str, Any]] = []
    for change in changes:
        if not isinstance(change, dict) or not change.get("entity_id"):
            continue
        if already_applied:
            result: dict[str, Any] | None = change
        elif change.get("removed"):
            result = _apply_entity_removal(app, store, change)
        else:
            # 只写 L1，副作用延后（见 apply_state_changed_batch 的顺序说明）。
            result = change if _apply_state_change(app, None, store, change) else None
        if result is None:
            continue
        if not change.get("removed"):
            deferred.append(change)
        if sync_filter is not None and not sync_filter.is_entity_syncable(str(change.get("entity_id"))):
            # 隐藏实体照样走安防/自动化副作用，只是不推给客户端。
            continue
        applied.append(result)
    return applied, deferred


async def apply_state_changed_batch(app: FastAPI, gateway: Any, store: Any, payload: Any) -> None:
    changes = payload.get("changes") if isinstance(payload, dict) else None
    if not isinstance(changes, list):
        return
    sync_filter = getattr(app.state, "entity_sync_filter", None)
    already_applied = isinstance(payload, dict) and payload.get("applied") is True
    cold_start_fill = already_applied and isinstance(payload, dict) and payload.get("baseline") is False

    applied, deferred = _stage_batch_changes(
        app,
        store,
        changes,
        already_applied=already_applied,
        sync_filter=sync_filter,
    )
    # 先广播（客户端看到 HA 的权威状态），再串行跑副作用。
    if applied:
        await gateway.broadcast_state_changed_batch(applied)
    if not cold_start_fill:
        for change in deferred:
            if already_applied:
                await _run_reconciled_change_effects(app, change)
            else:
                await _run_side_effects(app, change.get("entity_id"), change)


async def _sample_state_divergence(app: FastAPI, store: Any) -> None:
    """在快照点比较 Hub 与 L1，并把差异计入 ``/metrics``。

    刻意**不抛**：这是一条观测路径，Hub 未装配、快照实现变更都不该让「对账」失败。
    也刻意不用 gauge：瞬时差异会被下一次快照覆盖，看不出一段时间里的累计趋势。
    """
    studio_ha = getattr(app.state, "studio_ha", None)
    state_hub = getattr(studio_ha, "state_hub", None) if studio_ha is not None else None
    if state_hub is None:
        return
    try:
        # 带 Hub 侧的 last_updated：否则「事件已到 Hub、L1 还在等批处理」这段传播窗口
        # 会被记成真差异，每次快照都刷一条 WARNING 并永久污染指标（实测 9 条全是
        # sensor.fnnas_* 这类每秒都在变的传感器）。
        hub_states, hub_updates = await state_hub.state_pairs_with_updates()
        report = record_divergence(compare_state_models(hub_states, store.get_all(), hub_updates))
    except Exception:
        logger.debug("状态模型漂移采样失败（忽略）", exc_info=True)
        return
    if report.total:
        # 只在真有差异时打日志：正常情况（两边都刚灌完同一份数据）应当恒为 0，
        # 每次快照都打一行「0 条差异」会把有用的 WARNING 淹掉。
        logger.warning("状态模型漂移：%s", report.as_dict())
    elif report.pending_apply_count or report.hub_subset_gap_count:
        # 两类「预期但需要看趋势」的量：传播窗口内的待应用，以及 Hub 未订阅的实体。
        # 模块文档说「需要看它时读日志里的字段」，否则这两项只在真差异时才出现，
        # 等于没有观测入口。debug 级别，默认关闭，开着也只多一行。
        logger.debug(
            "状态模型趋势：pendingApply=%d hubSubsetGap=%d（均不计入差异）",
            report.pending_apply_count,
            report.hub_subset_gap_count,
        )


async def _apply_initial_snapshot(app: FastAPI, store: Any, payload: Any, bus: Any, sync_filter: Any) -> None:
    """初始 / 周期对账快照：L1 收全量，广播按展示过滤。

    载荷既可能是裸列表（旧契约），也可能是 ``{'states': [...], 'preserve': [...]}``
    （周期对账会带上窗口内已更新的实体，见 ``service_sync.sync_once``）。两种都认，
    避免漏一层就整表回退。
    """
    raw_states = payload.get("states") if isinstance(payload, dict) else payload
    preserve = payload.get("preserve") if isinstance(payload, dict) else None
    # 全量快照同样要补 device_id：首屏（以及整表重拉）走的就是这条路径。
    # 不补的话「刷新一次页面，离线分组又退回按实体」—— 增量路径补了、快照路径没补，
    # 会变成更难查的「有时对有时不对」。
    entities = [
        _enrich_entity(app, entity)
        for entity in (raw_states or [])
        if isinstance(entity, dict) and entity.get("entity_id")
    ]
    broadcast_entities = entities
    if sync_filter is not None:
        broadcast_entities = sync_filter.filter_syncable_states(entities)
    # 首次快照 vs 周期对账必须分开看：L1 是进程内内存表，冷启动时为空，``set_all``
    # 会把「全量填充」算成「全量差异」（本机实测 779 条 = 全部活跃实体）。这份差异
    # 不是断连窗口里漏掉的变化，此时也没有任何客户端持有旧基线，让前端整表重拉纯属
    # 多余（还会再刷一行 WARN）。所以要在 ``set_all`` 之前取「是否已有基线」，它会被
    # 本次调用置为 True。
    had_baseline = store.is_ha_synced()
    # L1 必须收全量：隐藏/禁用只是展示策略，安全实体仍需要基线来做边沿判定。
    # 返回值是「这次对账真正改变了什么」：断连窗口里错过的变化全在这里，不补推的话
    # 已连接的客户端会一直停在旧值上（它们不会重新拉 initial_states）。
    diff = store.set_all(entities, preserve=preserve)
    # 快照点是「两边刚被灌入同一份权威数据」的时刻：此时仍不一致就是结构性漏写，
    # 而不是正常的传播窗口。漂移计数见 realtime/state_divergence 的模块说明。
    await _sample_state_divergence(app, store)
    app.state.ha_entity_count = len(broadcast_entities)
    # 能耗回填：按 attributes 发现电量实体并补齐近 N 天（旁路任务 + 节流，绝不阻塞快照）。
    _schedule_energy_backfill(app, broadcast_entities)
    presence = getattr(app.state, "presence", None)
    if presence is not None:
        try:
            presence.seed_from_state_store()
        except Exception:  # 在场推断预热属 best-effort，失败不阻断初始快照
            logger.warning("在场推断初始播种失败", exc_info=True)
    if bus is None:
        return
    changes = diff
    if sync_filter is not None:
        changes = [change for change in diff if sync_filter.is_entity_syncable(str(change["entity_id"]))]
    if changes and len(changes) <= RESYNC_BROADCAST_MAX_CHANGES:
        # ``applied=True``：L1 已由 set_all 写完，下游只补副作用与广播。
        # ``baseline``：这份差异是否建立在**已有基线**之上。冷启动时 set_all 把「全量
        # 填充」算成了「全量差异」，那些条目没有旧态，不是边沿，不能喂给家庭模式 /
        # 告警规则这类「旧态 → 新态」消费者（否则重启就等于「每把锁刚被打开」）。
        await bus.emit(
            "ha.state_changed.batch",
            {"changes": changes, "applied": True, "reason": "resync", "baseline": had_baseline},
        )
    elif changes and had_baseline:
        # 只有「已有基线」的差异才是对账差异：冷启动的 diff 是首次填充，整表重拉没有意义。
        logger.warning(
            "对账差异 %d 条，超过逐条补推上限（%d），改为建议客户端整表重拉",
            len(changes),
            RESYNC_BROADCAST_MAX_CHANGES,
        )
        await bus.emit("ha.resync_suggested", {"reason": "resync_too_large", "count": len(changes)})
    # 广播全量事件
    await bus.emit("ha.initial_states", {"entities": broadcast_entities})
