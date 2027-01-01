"""应用 lifespan：服务装配与停机清理。"""

from __future__ import annotations

import asyncio
import logging
import os
from collections.abc import Awaitable
from typing import TYPE_CHECKING, Any

from fastapi import FastAPI

if TYPE_CHECKING:
    from .lifespan import _StartupContext

from .state_pipeline import (
    _apply_initial_snapshot,
    _run_state_change_effects,
    apply_state_changed_batch,
)
from ..modules.home_assistant.ha.config.ha_config import load_ha_endpoints

logger = logging.getLogger("homeos.app")


def _parallel_startup_enabled() -> bool:
    """启动期叶子服务是否并发拉起；`HOMEOS_PARALLEL_STARTUP=0` 可一键回退串行。"""
    raw = os.environ.get("HOMEOS_PARALLEL_STARTUP", "1").strip().lower()
    return raw not in {"0", "false", "no", "off"}


async def _start_services(*starts: Awaitable[Any]) -> None:
    """按顺序或并发执行一组叶子服务的 start()。

    并发只用于彼此不读对方启动产物的服务；依赖顺序仍由调用点显式分成多批。
    回退开关走环境变量，便于线上出问题时不需要改代码/重建产物。
    """
    if _parallel_startup_enabled():
        await asyncio.gather(*starts)
        return
    for start in starts:
        await start


def _make_state_listener(app: FastAPI, gateway: Any, store: Any):
    """HA 状态监听：全量快照写入 L1 内存；增量变更经事件总线路由。

    状态变更统一走 ``ha.state_changed.batch`` / ``ha.state_changed`` 事件：
    本进程事件总线负责 fan-out，避免双写与重复广播。
    """

    async def _listener(kind: str, payload: Any) -> None:
        bus = getattr(app.state, "security_bus", None)
        sync_filter = getattr(app.state, "entity_sync_filter", None)
        if kind == "initial":
            await _apply_initial_snapshot(app, store, payload, bus, sync_filter)
            return
        event = payload if isinstance(payload, dict) else {}
        raw_data = event.get("data")
        data = raw_data if isinstance(raw_data, dict) else event
        if not data.get("entity_id"):
            return
        change = {
            "entity_id": data.get("entity_id"),
            "old_state": data.get("old_state"),
            "new_state": data.get("new_state"),
            "changed_at": event.get("time_fired") or data.get("last_changed"),
            "context": data.get("context"),
        }
        if data.get("removed"):
            change["removed"] = True
        if bus is None:
            # 事件总线尚未装配（启动早期）：直接走本地副作用路径
            await _run_state_change_effects(app, gateway, store, change)
            return
        coalesce = getattr(app.state, "state_ingress_coalesce", None)
        if coalesce is not None:
            # 入口微窗口合并：同 entity 连续变更在窗口内合并，关键/非合并域立即下发。
            coalesce.enqueue(change)
            return
        await bus.emit("ha.state_changed.batch", {"changes": [change]})

    return _listener


def _make_state_bus_handlers(app: FastAPI, gateway: Any, store: Any) -> dict[str, Any]:
    """构造 HA 事件总线处理器。"""

    async def _handle_state_changed_batch(payload: Any) -> None:
        # 逐条副作用与广播的编排整体下沉到 ``ha_state_effects``：这里只留事件名绑定，避免 ``lifespan`` 继续膨胀（它的文件规模被棘轮锁住）。
        await apply_state_changed_batch(app, gateway, store, payload)

    async def _handle_resync_suggested(payload: Any) -> None:
        """对账差异过大 / 回放不可用：让客户端整表重拉，而不是逐条补推。"""
        reason = str(payload.get("reason") or "resync") if isinstance(payload, dict) else "resync"
        await gateway.broadcast_resync_suggested(reason)

    async def _handle_entity_catalog_changed(payload: Any) -> None:
        """实体目录变更（新增 / 删除 / 注册表刷新）→ 浏览器端刷新实体列表。

        ``/ws/runtime`` 侧走 ``StateHub.publish``，SPA 侧走 socket.io；两条通道的消费者
        不同，只发一条就会出现「墙屏看到新设备、网页端还在等下一次整表刷新」。
        """
        event = payload if isinstance(payload, dict) else {}
        await gateway.broadcast_entity_catalog_changed(event)

    async def _handle_state_changed(payload: Any) -> None:
        # 单条状态变更（区域补全等本地生产者走这条）→ 复用批量路径
        if isinstance(payload, dict) and payload.get("entity_id"):
            await _run_state_change_effects(app, gateway, store, payload)

    async def _handle_initial_states(payload: Any) -> None:
        entities = payload.get("entities") if isinstance(payload, dict) else None
        if not isinstance(entities, list):
            return
        sync_filter = getattr(app.state, "entity_sync_filter", None)
        broadcast_entities = entities
        if sync_filter is not None:
            broadcast_entities = sync_filter.filter_syncable_states(entities)
        app.state.ha_entity_count = len(broadcast_entities)

    return {
        "ha.state_changed": _handle_state_changed,
        "ha.state_changed.batch": _handle_state_changed_batch,
        "ha.initial_states": _handle_initial_states,
        "ha.resync_suggested": _handle_resync_suggested,
        "ha.entity_catalog_changed": _handle_entity_catalog_changed,
    }


def _pending() -> Any:
    """给「声明在类体、由启动阶段填入」的字段一个编译期占位值。

    这些字段在声明期只能是 `None`（真正的构造发生在后面的装配阶段），但把类型标成
    `X | None` 会让**每一处**读取都要额外收窄 —— 而那正是本次要清掉的噪声。类体上
    的注解才是字段的真实类型（读取侧拿到的是它，不是 `Any`），这里的 `None` 只是
    让 pyright 的 `reportUninitializedInstanceVariable`（CI 硬失败规则）不再触发。
    """
    return None


def _endpoint_loader(app: FastAPI) -> Any:
    """读取连接器静态 HA 端点，供旁路消费者（语音 / 摄像头 WS / 安防）取用。"""
    with app.state.database.session_factory() as session:
        # 传 cipher：令牌只以密文存在，不传 ha_configured 会误判为未配置。
        return load_ha_endpoints(session, cipher=app.state.studio_ha.cipher)


async def _reconcile_away_sim_with_panel(startup: _StartupContext) -> None:
    """启动时把「离家模拟」与面板真实模式对齐。

    模拟的运行态是持久化的：上次在 armed_away 时开启，进程重启后会恢复成 enabled。
    若这次启动时面板是 disarmed / armed_home，模拟会继续随机开关灯与窗帘（家里其实有人）
    —— 只有下一次模式变化才会被 ``_on_security_mode_changed`` 关掉，而那时可能已经过去
    几个小时，正是「度假防盗」最该可信的场景里制造假象。
    """
    cfg = await startup.security_config.get_async()
    if not cfg.get("linkAwaySimOnArmAway"):
        # 模拟由用户独立开关（不跟随布防）：启动时不做对账。
        return
    try:
        enabled = bool(startup.away_sim.get_status().get("enabled"))
    except Exception as exc:
        logger.warning("读取离家模拟状态失败，跳过启动对账: %s", exc)
        return
    if not enabled:
        return
    mode = startup.security_panel.get_mode()
    if mode == "armed_away":
        return
    try:
        await startup.away_sim.disable()
    except Exception as exc:
        logger.warning("启动对账关闭离家模拟失败: %s", exc)
        return
    logger.info("启动对账：面板为 %s，已关闭离家模拟", mode)


