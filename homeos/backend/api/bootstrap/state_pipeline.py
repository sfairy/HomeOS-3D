from __future__ import annotations

import asyncio
import logging
import os
from collections.abc import Awaitable, Callable
from typing import Any, cast

from fastapi import FastAPI

from shared_py.persistence.schema_core import mark_clean_shutdown

from . import studio3d_plane
from ..modules.energy.backfill import EnergyBackfillService
from ..platform.runtime.background_tasks import background_tasks
from ..platform.runtime.concurrency import gather_map
from ..platform.runtime.observability import record_ha_counter
from ..platform.state.divergence import compare_state_models, record_divergence
from ..realtime.ws_payloads import REPLAY_ONLY_MAX_CHANGES

logger = logging.getLogger("homeos.bootstrap.state_pipeline")


async def build_agent_shared_state(
    app: FastAPI,
    startup: Any,
    agent_config: Any,
    home_tools: Any,
) -> tuple[Any, Any, Any, Any]:
    """装配跨进程状态 / 记忆 / 预算 / LLM / TTS。

    ``startup`` 是 ``lifespan._StartupContext``，但这里不 import 它（类型注解一律 ``Any``）：
    ``lifespan → agent_services`` 是真实依赖，反过来再加一条即使只在 ``TYPE_CHECKING``
    里也会被判成文件级循环（后端分层约定）。

    返回 ``(agent_memory, llm_provider, agent_tts, agent_state_store)``；其余服务挂到
    ``app.state``，由 ``lifespan._build_agent_domain`` 组装 ``AgentService`` 时读取。
    """
    from ..modules.agent.memory.memory_store import AgentMemoryService
    from ..modules.agent.memory.session_store import AgentSessionStoreService
    from ..modules.agent.memory.short_term_memory import AgentShortTermMemoryService
    from ..modules.agent.policy.budget import AgentBudgetService
    from ..modules.agent.providers.resolving_llm_provider import ResolvingLlmProvider
    from ..modules.agent.speech import TtsService
    from ..modules.agent.state.store import build_shared_store

    # 跨进程共享状态（短时记忆 / 批量确认 / 日预算 / MCP 限流共用一份）默认落在 <data_dir>/agent-state.sqlite3；AGENT_STATE_BACKEND=memory 可退回进程内
    agent_state_store = build_shared_store(startup.app_settings.data_dir, env=os.environ)
    app.state.agent_state_store = agent_state_store

    # 会话记忆分两层：10 分钟长会话（内存 LRU + DB 持久化）+ 90s 短时滑窗（共享状态）
    app.state.agent_sessions = AgentSessionStoreService(app.state.database.session_factory)
    app.state.agent_short_term = AgentShortTermMemoryService(agent_state_store)
    # 长期记忆：设备 / 房间别名与用户偏好
    agent_memory = AgentMemoryService(app.state.database.session_factory)
    app.state.agent_memory = agent_memory
    # 工具层与对话链路共用同一份记忆：偏好学习工具写、系统提示与别名展开读
    home_tools.bind_memory(agent_memory)
    # 每日用量预算（token / 成本，按登录用户累计；环境变量可调）
    app.state.agent_budget = AgentBudgetService(store=agent_state_store)

    llm_provider = ResolvingLlmProvider(agent_config, event_bus=startup.security_bus)
    llm_provider.bind_events()
    await llm_provider.refresh()
    app.state.agent_llm_provider = llm_provider

    # 服务端 TTS：对话只签 URL，浏览器取音频时才合成（详见 speech/service.py）
    agent_tts = TtsService(startup.app_config, startup.app_settings.data_dir, env=os.environ)
    app.state.agent_tts = agent_tts
    return agent_memory, llm_provider, agent_tts, agent_state_store


def make_energy_primary_provider(app_config: Any) -> Callable[[], set[str]]:
    """「本次应计入总耗的电表集合」回调（能耗聚合只认绑定值）。

    HA 里同一块物理表经常同时暴露日累计、月累计、年累计三四个 sensor，再叠加各回路
    电量表。全部当作候选实体聚合会把同一度电重复计费。这里只返回主电表；日/月累计是
    同一块表的另一个统计口径，回路表是主表的下游拆分，二者都不能再加一遍。
    没有绑定主电表时返回空集合，调用方回退到全量识别（老装机不丢数据）。
    """

    def _energy_primary_entities() -> set[str]:
        energy = app_config.get("energy") or {}
        meter_id = str(energy.get("meterEntityId") or "").strip()
        return {meter_id} if meter_id else set()

    return _energy_primary_entities


def make_energy_bindings_provider(app_config: Any) -> Callable[[], dict[str, str]]:
    """「能源绑定全貌」回调，决定每一档粒度的权威读数来源。

    主表口径（``meterScope``）决定它自己在哪一档能直接读表；``dayMeterEntityId`` /
    ``monthMeterEntityId`` 是对应粒度的佐证表。聚合按「有权威读数用读数，没有才差分」
    合并，既拿到账本级精度，又不会把同一度电算两遍。
    """

    def _energy_bindings() -> dict[str, str]:
        energy = app_config.get("energy") or {}
        return {
            "primary": str(energy.get("meterEntityId") or "").strip(),
            "scope": str(energy.get("meterScope") or "total").strip(),
            "day": str(energy.get("dayMeterEntityId") or "").strip(),
            "month": str(energy.get("monthMeterEntityId") or "").strip(),
        }

    return _energy_bindings


def make_energy_circuit_provider(app_config: Any) -> Callable[[], set[str]]:
    """「分回路电量表」回调（``energy.circuitEntityIds``）。

    与主表刻意分开：回路表要各自记账（否则回路排行永远是空的），但**绝不能**并进总耗
    —— 回路是主表的下游拆分，加一遍就是同一度电算两次。
    """

    def _energy_circuits() -> set[str]:
        energy = app_config.get("energy") or {}
        raw = energy.get("circuitEntityIds")
        items = raw if isinstance(raw, list) else []
        return {str(item).strip() for item in items if str(item).strip()}

    return _energy_circuits


def make_energy_attrs_provider(
    resolve_store: Callable[[], Any],
) -> Callable[[str], dict[str, Any] | None]:
    """能源实体属性解析器，供配置保存时的实体角色校验使用。

    ``resolve_store`` 用回调而不是直接给 state_store：配置服务在状态仓之前构造，
    这里必须延迟到真正校验时再去取。查不到实体（未同步 / 刚删除）时返回 None，
    让校验跳过该字段，避免把「暂时没同步」误判成「填错了」。
    """

    def _resolve(entity_id: str) -> dict[str, Any] | None:
        try:
            state = resolve_store().get(entity_id)
        except Exception as error:  # 状态仓未就绪 / 已关闭：跳过角色校验
            logger.debug("能源实体属性读取失败，跳过角色校验: %s", error)
            return None
        if not state:
            return None
        attrs = state.get("attributes") if isinstance(state, dict) else None
        return attrs if isinstance(attrs, dict) else None

    return _resolve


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


def _enrich_entity(app: FastAPI, entity: dict[str, Any]) -> Any:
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
            # 就地补全：下游（安防边沿判定、通知规则、家庭模式触发）都在同一个 dict 上做「旧态 → 新态」比较，只改局部变量会让它们全部看到 old_state=None。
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
    """单条状态变更兼容入口：复用批量扇出，确保单条与批量语义一致。"""
    await _fan_out_domain_state_changes(app, [(entity_id, change)])


async def _fan_out_domain_state_changes(
    app: FastAPI,
    entries: list[tuple[Any, dict[str, Any]]],
) -> None:
    """安防域（毫米波 / 在场 / 事件 / 面板）按服务分桶并发消费一批状态变更。

    同一服务内部仍按到达顺序处理以维持边沿判定语义；四个域之间用有界并发执行，
    单条异常只影响该条/该域的后续判定，不阻断其它域。服务若提供
    ``handle_state_changes`` 批量接口则优先调用，避免每实体重复进入协程链。
    """
    if not entries:
        return
    services: list[tuple[str, Any]] = []
    for attr in ("mmwave", "presence", "frigate", "security_panel"):
        service = getattr(app.state, attr, None)
        if service is not None:
            services.append((attr, service))
    if not services:
        return

    async def run_service(item: tuple[str, Any], _index: int) -> None:
        attr, service = item
        batch_handler = getattr(service, "handle_state_changes", None)
        if callable(batch_handler):
            changes = [change for _entity_id, change in entries]
            try:
                await cast(Callable[[list[Any]], Awaitable[Any]], batch_handler)(changes)
            except Exception:
                logger.warning("%s 批量状态变更处理失败: count=%d", attr, len(changes), exc_info=True)
            return
        for entity_id, change in entries:
            try:
                await service.handle_state_change(change)
            except Exception:  # 安防域各自独立，失败只影响自身判定
                logger.warning("%s 状态变更处理失败: entity=%s", attr, entity_id, exc_info=True)

    await gather_map(services, run_service, limit=len(services), return_exceptions=True)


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


async def _run_side_effects_batch(
    app: FastAPI,
    entries: list[tuple[Any, dict[str, Any]]],
) -> None:
    """批量冷路径副作用：各消费者按批处理，消费者之间并发且异常隔离。"""
    if not entries:
        return
    home_mode = getattr(app.state, "home_mode", None)
    notification = getattr(app.state, "notification", None)
    advisor_usage = getattr(app.state, "advisor_usage", None)

    async def run_home_mode(_item: Any, _index: int) -> None:
        if home_mode is None:
            return
        for entity_id, change in entries:
            try:
                await home_mode.handle_state_trigger(
                    {
                        "entity_id": entity_id,
                        "old_state": change.get("old_state"),
                        "new_state": change.get("new_state"),
                    }
                )
            except Exception:
                logger.warning("家庭模式状态触发失败: entity=%s", entity_id, exc_info=True)

    async def run_domains(_item: Any, _index: int) -> None:
        await _fan_out_domain_state_changes(app, entries)

    async def run_notifications(_item: Any, _index: int) -> None:
        if notification is None:
            return
        for entity_id, change in entries:
            _fan_out_notifications(notification, entity_id, change)

    async def run_advisor_usage(_item: Any, _index: int) -> None:
        if advisor_usage is None:
            return
        for entity_id, change in entries:
            try:
                advisor_usage.track_usage(change)
            except Exception:
                logger.debug("顾问用量统计失败: entity=%s", entity_id, exc_info=True)

    await gather_map(
        [run_home_mode, run_domains, run_notifications, run_advisor_usage],
        lambda worker, _index: worker(None, 0),
        limit=4,
        return_exceptions=True,
    )


async def _run_reconciled_change_effects_batch(
    app: FastAPI,
    changes: list[dict[str, Any]],
) -> None:
    entries: list[tuple[Any, dict[str, Any]]] = []
    for change in changes:
        entity_id = change.get("entity_id")
        if not entity_id or change.get("removed"):
            continue
        entries.append((entity_id, change))
    await _run_side_effects_batch(app, entries)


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
    if not cold_start_fill and deferred:
        if already_applied:
            await _run_reconciled_change_effects_batch(app, deferred)
        else:
            entries = [(change.get("entity_id"), change) for change in deferred]
            await _run_side_effects_batch(app, entries)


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
        # 带 Hub 侧的 last_updated：否则「事件已到 Hub、L1 还在等批处理」这段传播窗口会被记成真差异，每次快照都刷一条 WARNING 并永久污染指标（实测 9 条全是sensor.fnnas_* 这类每秒都在变的传感器）。
        hub_states, hub_updates = await state_hub.state_pairs_with_updates()
        report = record_divergence(compare_state_models(hub_states, store.get_all(), hub_updates))
    except Exception:
        logger.debug("状态模型漂移采样失败（忽略）", exc_info=True)
        return
    if report.total:
        # 只在真有差异时打日志：正常情况（两边都刚灌完同一份数据）应当恒为 0，每次快照都打一行「0 条差异」会把有用的 WARNING 淹掉。
        logger.warning("状态模型漂移：%s", report.as_dict())
    elif report.pending_apply_count or report.hub_subset_gap_count:
        # 两类「预期但需要看趋势」的量：传播窗口内的待应用，以及 Hub 未订阅的实体。模块文档说「需要看它时读日志里的字段」，否则这两项只在真差异时才出现，等于没有观测入口。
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
    # 全量快照同样要补 device_id：首屏（以及整表重拉）走的就是这条路径。不补的话「刷新一次页面，离线分组又退回按实体」—— 增量路径补了、快照路径没补，会变成更难查的「有时对有时不对」。
    entities = [
        _enrich_entity(app, entity)
        for entity in (raw_states or [])
        if isinstance(entity, dict) and entity.get("entity_id")
    ]
    broadcast_entities = entities
    if sync_filter is not None:
        broadcast_entities = sync_filter.filter_syncable_states(entities)
    # 冷启动时空 L1 的 set_all 会把全量填充算成全量差异（实测 779 条），此时没有客户端持有旧基线，让前端整表重拉纯属多余。所以先取「是否已有基线」，它会被本次调用置为 True。
    had_baseline = store.is_ha_synced()
    # L1 必须收全量（隐藏/禁用只是展示策略）；diff 是对账真正改变的增量，用来补推断连窗口的变化。
    diff = store.set_all(entities, preserve=preserve)
    # 快照点灌完同一份数据后仍不一致就是结构性漏写（调用方须先 state_hub.replace 避免假阳性）。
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
        # ``applied=True``：L1 已由 set_all 写完，下游只补副作用与广播。冷启动时 set_all 把「全量填充」算成了「全量差异」，那些条目没有旧态，不是边沿，不能喂给家庭模式 /告警规则这类「旧态 → 新态」消费者（否则重启就等于「每把锁刚被打开」）。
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


#: 单个组件停机的等待上限（秒）。超过就放弃等待并记一条 warning —— 卡住的组件不应该让整机停机拖到看门狗都超时。
SHUTDOWN_TIMEOUT = 5.0


async def record_lifecycle_failure(event_log: Any, what: str, message: str) -> None:
    """生命周期故障留痕：进程日志 + 全局日志（用户能在「系统后台」里看到）。

    走 ``append_async``：停机路径上写日志不能同步占住事件循环（此时其它组件正在等
    超时，主循环被拖住会把 5s 的预算变成更长的假死）。写失败只降级成进程日志 ——
    停机阶段的收尾日志永远不能反过来打断停机。
    """
    logger.warning("%s", message)
    if event_log is None:
        return
    try:
        await event_log.append_async("warning", "系统后台", "生命周期", message, context={"phase": what})
    except Exception:
        logger.debug("生命周期故障写入全局日志失败: %s", what, exc_info=True)


async def shutdown_component(
    what: str,
    stopper: Callable[[], Awaitable[Any]],
    *,
    event_log: Any = None,
) -> None:
    """停机一个组件：超时/异常只记日志，绝不打断停机流程。

    旧写法是十几段复制粘贴的 `try: await asyncio.wait_for(x.stop(), timeout=5) except
    Exception: pass`，两个问题：

    1. `pass` 把失败彻底吞掉 —— 停机为什么慢、哪个组件卡住，日志里一点痕迹都没有；
    2. 地震那组把四个组件塞进同一个 `try`，第一个失败会让后面三个**根本不执行**。
    """
    try:
        await asyncio.wait_for(stopper(), SHUTDOWN_TIMEOUT)
    except TimeoutError:
        logger.warning("%s停机超时（%ss），已放弃等待", what, SHUTDOWN_TIMEOUT)
        await record_lifecycle_failure(event_log, what, f"{what}停机超时（{SHUTDOWN_TIMEOUT}s），已放弃等待")
    except Exception as exc:
        logger.warning("%s停机失败：%s", what, exc)
        await record_lifecycle_failure(event_log, what, f"{what}停机失败: {exc}")


async def shutdown_business_monitors(app: FastAPI, shutdown: Callable[..., Awaitable[None]]) -> None:
    """停掉业务监测器与倒计时（顺序无所谓，各自的 stop 都是幂等的）。"""
    for attr, label in (
        ("water_monitor", "用水监测"),
        ("energy_monitor", "用能监测"),
        ("iaq_monitor", "室内环境监测"),
        ("circadian", "昼夜节律"),
        ("device_timer", "设备倒计时"),
    ):
        service = getattr(app.state, attr, None)
        stopper = getattr(service, "stop", None)
        if callable(stopper):
            await shutdown(label, stopper)


async def shutdown_agent_timeline(app: FastAPI, shutdown: Callable[..., Awaitable[Any]]) -> None:
    """把设备时序的写入队列落盘（必须在数据库 dispose 之前）。"""
    timeline = getattr(app.state, "agent_timeline", None)
    if timeline is not None:
        await shutdown("设备时序刷盘", timeline.close)


async def shutdown_agent_automation(app: FastAPI, shutdown: Callable[..., Awaitable[Any]]) -> None:
    """停止看门狗、计划任务与草案清理（先停巡检，避免停机过程中再触发设备控制）。"""
    for service, label in (
        (getattr(app.state, "agent_watchdog", None), "看门狗"),
        (getattr(app.state, "agent_scheduler", None), "计划任务"),
        (getattr(app.state, "automation_drafts", None), "自动化草案清理"),
    ):
        if service is not None:
            await shutdown(label, service.stop)


async def shutdown_media_services(app: FastAPI, shutdown: Any) -> None:
    """媒体入库轮询与影音场景（各自可能未启用）。"""
    media_poller = getattr(app.state, "media_poller", None)
    if media_poller is not None:
        await shutdown("媒体入库轮询", media_poller.stop)
    media_scene = getattr(app.state, "media_scene", None)
    if media_scene is not None and hasattr(media_scene, "stop"):
        await shutdown("影音场景", media_scene.stop)


async def dispose_databases_after_shutdown(app: FastAPI, startup: Any) -> None:
    """收尾释放两个库的连接池（业务库 + 日志库）。

    调度器停掉不代表正在跑的备份线程已经结束；先等协调器锁空闲再释放数据库，
    否则备份线程可能在 VACUUM/zip 时撞上已 dispose 的连接。等待有上界，
    超时则不 dispose（进程即将退出，交给 OS 回收），避免制造 use-after-dispose。
    日志库不参与备份，但同样只在「干净收尾」时 dispose —— 否则它的 WAL 会留在盘上。
    """
    dispose_database = True
    coordinator = getattr(app.state, "business_backup", None)
    if coordinator is not None:
        try:
            await asyncio.wait_for(coordinator.wait_idle(), 10.0)
        except TimeoutError:
            dispose_database = False
            logger.warning("备份作业仍在执行，跳过数据库 dispose 以免中途释放连接")
    database = getattr(app.state, "database", None)
    if database is not None and dispose_database:
        database.dispose()
        # 收尾真跑完（含 WAL 归并）才落「干净关闭」标记：下次启动据此只做 quick_check。dispose 被跳过时（备份线程还在跑）不落标记 —— 那种收尾本来就不算干净，下次启动必须逐页全查。
        mark_clean_shutdown(startup.app_settings.database_path)
    log_database = getattr(app.state, "log_database", None)
    if log_database is not None and dispose_database:
        log_database.dispose()


async def shutdown_all(app: FastAPI, startup: Any) -> None:
    """停机全部组件：逐个隔离超时 / 异常，最后释放数据库。

    **顺序即约束**（与启动顺序大致相反）：

    - 先停采样与授权（它们只读状态，早停能少一批日志）；
    - 业务监测 / 家庭模式 / Agent 巡检 / 通知 / 媒体 / 通道：这些都会**发命令**，
      必须在 HA 连接器之前停，否则停机过程中还会往外发设备控制；
    - 事件日志刷盘 → 设备时序刷盘 → 全局日志刷盘 → 后台任务：写者先关，读侧最后关；
    - 数据库 dispose 收尾。
    """
    loop_lag = getattr(app.state, "loop_lag", None)
    event_log = getattr(app.state, "global_log", None)

    async def shutdown(what: str, stopper: Callable[[], Awaitable[Any]]) -> None:
        # 统一带上全局日志：停机失败既要进进程日志，也要让用户在「系统后台」看得到。
        await shutdown_component(what, stopper, event_log=event_log)

    if loop_lag is not None:
        await shutdown("事件循环延迟采样", loop_lag.stop)
    agent_tts = getattr(app.state, "agent_tts", None)
    if agent_tts is not None:
        await shutdown("TTS 缓存清理", agent_tts.stop)
    await shutdown("3D 平面", lambda: studio3d_plane.shutdown(app))
    await shutdown("授权服务", startup.license_service.stop)
    await shutdown("数据库保留调度", startup.database_retention.stop_schedule)
    await shutdown("外部 API", startup.external_api.stop)
    for service, label in (
        (startup.presence, "在场检测"),
        (startup.mmwave, "毫米波"),
        (startup.away_sim, "离家模拟"),
    ):
        await shutdown(label, service.stop)
    await shutdown_business_monitors(app, shutdown)
    device_profiles = getattr(app.state, "device_profiles", None)
    if device_profiles is not None:
        await shutdown("设备画像同步", lambda: asyncio.to_thread(device_profiles.shutdown, 2.0))
    await shutdown("家庭模式", startup.home_mode.stop)
    # 客户端在线/电池状态由两个裸 task 周期落库；服务没登记在 startup 上，只能从app.state 取。stop() 会 cancel 两个循环并 flush 待落库的运行时状态，必须赶在数据库 dispose 之前。
    client_power = getattr(app.state, "client_power", None)
    if client_power is not None:
        await shutdown("客户端系统信息", client_power.stop)
    proactive = getattr(app.state, "agent_proactive", None)
    if proactive is not None:
        await shutdown("主动管家", proactive.stop)
    await shutdown_agent_automation(app, shutdown)
    await shutdown("通知", startup.notification.stop)
    await shutdown_media_services(app, shutdown)
    channels_service = getattr(app.state, "channels_service", None)
    if channels_service is not None:
        await shutdown("消息通道", channels_service.stop)
    for service, label in (
        (startup.catalog_notify, "目录通知"),
        (startup.eew_poll, "地震预警轮询"),
        (startup.earthquake, "地震服务"),
        (startup.eew_leader, "地震预警主节点"),
    ):
        await shutdown(label, service.stop)
    for service, label in (
        (startup.weather_watch, "天气监视"),
        (startup.advisor_usage, "顾问用量"),
    ):
        await shutdown(label, service.stop)
    await shutdown("HA 连接器", startup.ha_connector.stop)
    await shutdown("状态汇聚", startup.state_ingress_coalesce.close)
    from ..modules.agent.shared_http import close_shared_http_client as close_agent_shared_http
    from ..modules.home_assistant.routers.proxy import close_shared_media_clients
    from ..modules.system.embed_proxy import close_shared_upstream_clients
    from ..platform.http.shared_client import close_shared_http_client
    from ..platform.security.auth_context import flush_session_renewals

    await shutdown("媒体代理连接池", close_shared_media_clients)
    await shutdown("内嵌代理连接池", close_shared_upstream_clients)
    await shutdown("Agent 共享 HTTP 连接池", close_agent_shared_http)
    await shutdown("共享 HTTP 连接池", close_shared_http_client)
    # 会话续期脏表要在数据库释放前写回，否则停机窗口内的最后几次续期会丢。
    # flush 是同步 DB 写，必须经 to_thread 包成 awaitable（shutdown 契约会 await 其返回值）。
    await shutdown("会话续期写回", lambda: asyncio.to_thread(flush_session_renewals))
    # aclose 会先取消待触发的定时刷盘、等在途批次结束，再刷缓冲区剩余日志；直接调 flush 会与在途任务并发抢同一份 buffer。
    await shutdown("事件日志刷盘", startup.event_log_service.aclose)
    # 设备时序的写入队列要先落盘再释放数据库（否则关停窗口里的状态变更会丢）。
    await shutdown_agent_timeline(app, shutdown)
    # 延迟写入队列要在关写线程**之前**排空：它里面的每一条最终都走 ``append``，排空后再关线程，停机窗口产生的诊断日志才不会滞留在内存队列里丢掉。
    deferred_stack = getattr(startup, "log_deferred_stack", None)
    if deferred_stack is not None:
        await shutdown("全局日志延迟队列", deferred_stack.aclose)
    # 全局日志最后刷盘：必须等所有组件停止后再关写线程，否则停机期间产生的诊断日志会滞留在内存队列里丢掉。
    if event_log is not None:
        await shutdown("全局日志刷盘", lambda: asyncio.to_thread(event_log.close, 5.0))
    # 兜底收尾用 background_tasks.spawn 起的后台任务（不属于任何具体服务，服务 stop() 覆盖不到）。
    await shutdown("后台任务", background_tasks.shutdown)
    cooldown = getattr(startup, "cooldown", None)
    if cooldown is not None:
        await shutdown("通知冷却落盘", cooldown.shutdown)
    startup.auto_backup.stop()
    await dispose_databases_after_shutdown(app, startup)


def build_monitors(app: Any, startup: Any) -> dict[str, Any]:
    """构造（不启动）四个监测器与三个按需服务，挂到 ``app.state``。"""
    from ..modules.devices.device_timer.service import DeviceTimerService
    from ..modules.energy.monitor import EnergyMonitor
    from ..modules.environment.circadian.engine import CircadianEngine
    from ..modules.environment.iaq.monitor import IaqMonitor
    from ..modules.water.monitor import WaterMonitor
    from ..modules.water.usage import WaterUsageStore
    from ..modules.water.valve import WaterValveService

    database = app.state.database
    state_store = startup.state_store
    bus = startup.security_bus
    cooldown = startup.cooldown
    config = startup.app_config
    notification = getattr(startup, "notification", None)
    # 通知在 channels_notification 阶段才装配，监测器在之后启动时再取一次。
    notification = getattr(app.state, "notification", None) or notification

    usage_store = WaterUsageStore(database.session_factory)
    app.state.water_usage = usage_store

    monitors: dict[str, Any] = {}
    try:
        monitors["water_monitor"] = WaterMonitor(
            state_store=state_store,
            app_config=config,
            event_bus=bus,
            cooldown=cooldown,
            presence=getattr(startup, "presence", None),
            usage=usage_store,
        )
    except Exception:
        logger.warning("用水监测器构造失败，用水安全功能不可用", exc_info=True)
    try:
        monitors["energy_monitor"] = EnergyMonitor(
            database=database,
            state_store=state_store,
            app_config=config,
            event_bus=bus,
            cooldown=cooldown,
            primary_entities=startup.event_log_service.energy_primary_entities,
        )
    except Exception:
        logger.warning("用能监测器构造失败，能耗异常/预算告警不可用", exc_info=True)
    try:
        monitors["iaq_monitor"] = IaqMonitor(
            state_store=state_store,
            app_config=config,
            event_bus=bus,
            cooldown=cooldown,
        )
    except Exception:
        logger.warning("室内环境监测器构造失败，霉菌/IAQ 告警不可用", exc_info=True)
    try:
        monitors["circadian"] = CircadianEngine(
            state_store=state_store,
            app_config=config,
            command_proxy=app.state.command_proxy,
        )
    except Exception:
        logger.warning("昼夜节律引擎构造失败（不影响其它功能）", exc_info=True)

    # 按需服务（随请求使用，不需要后台循环）。
    app.state.water_valve = WaterValveService(
        app_config=config,
        command_proxy=app.state.command_proxy,
        session_factory=database.session_factory,
        notification=notification,
        event_bus=bus,
    )
    app.state.device_timer = DeviceTimerService(
        database=database,
        command_proxy=app.state.command_proxy,
        notification=notification,
        event_bus=bus,
    )

    for name, service in monitors.items():
        setattr(app.state, name, service)
    return monitors


def diagnostics(app: Any) -> dict[str, Any]:
    """监测器存活状态（排错用：一眼看出「告警为什么没响」）。"""
    out: dict[str, Any] = {}
    for name in ("water_monitor", "energy_monitor", "iaq_monitor", "circadian"):
        service = getattr(app.state, name, None)
        probe = getattr(service, "diagnostics", None)
        out[name] = probe() if callable(probe) else None
    timer = getattr(app.state, "device_timer", None)
    out["device_timer"] = {"tasks": len(getattr(timer, "_tasks", {}) or {}) if timer is not None else None}
    return out
