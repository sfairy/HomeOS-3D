"""HA 运行时 WebSocket 接口与帧推送辅助。"""

from __future__ import annotations

import asyncio
import json
import logging
import time
import traceback
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from anyio import CancelScope, create_task_group
from fastapi import APIRouter, WebSocket, WebSocketDisconnect
from sqlalchemy import select

from ..ha.integration.runtime_frames import (
    drain_runtime_queue,
    drain_runtime_queue_now,
    merge_runtime_state_events,
    runtime_queue_put,
)
from ...license import features as feature_codes
from ...logs.global_log import event_context
from ....config import DEFAULT_RUNTIME_ACCESS_CACHE_SECONDS
from ....dependencies import (
    ViewerPrincipal,
)
from ....platform.database.models import (
    LoginSession,
    User,
)
from ....platform.http.fast_json import dumps_text
from ....platform.http.websocket_transport import send_websocket_handshake
from ....platform.security.request_origin import browser_origin_allowed
from ....platform.security.session_store import session_token_hash

logger = logging.getLogger(__name__)

runtime_router = APIRouter()


MAX_RUNTIME_ENTITIES = 1000
# 缺失/不可用图表实体的兜底补取退避（秒），对齐上游 api/ha.py::CHART_RETRY_DELAYS。
CHART_RETRY_DELAYS = (0.5, 1, 2, 4, 8)
# 实时连接授权复检间隔（秒）：长连周期性回看，否则过期授权可无限用。
RUNTIME_LICENSE_CHECK_SECONDS = 30


def _runtime_access_cache_seconds(websocket: WebSocket) -> float:
    """实时连接出站帧复用授权复检结果的秒数；非法值回落到默认 30 秒。"""
    settings = getattr(websocket.app.state, "settings", None)
    value = getattr(settings, "runtime_access_cache_seconds", DEFAULT_RUNTIME_ACCESS_CACHE_SECONDS)
    try:
        seconds = float(value)
    except (TypeError, ValueError):  # fmt: skip
        return DEFAULT_RUNTIME_ACCESS_CACHE_SECONDS
    return seconds if seconds >= 0 else DEFAULT_RUNTIME_ACCESS_CACHE_SECONDS


def websocket_viewer(websocket: WebSocket) -> ViewerPrincipal | None:
    settings = websocket.app.state.settings
    token = websocket.cookies.get(settings.cookie_name, "")
    with websocket.app.state.database.session_factory() as database:
        if not token:
            return None
        record = database.scalar(select(LoginSession).where(LoginSession.id_hash == session_token_hash(token)))
        now = datetime.now(UTC)
        if record is None or record.expires_at.replace(tzinfo=UTC) <= now:
            return None
        user = database.get(User, record.user_id)
        if user is None or not user.is_active:
            return None
        database.expunge(user)
        return ViewerPrincipal(user=user)

def websocket_origin_allowed(websocket: WebSocket) -> bool:
    """要求浏览器 WebSocket 必须源自本应用。

    判据统一到 :func:`platform.security.request_origin.browser_origin_allowed`：
    除了 ``APP_BASE_URL`` 与本次请求的 Host，还会认「额外公开访问来源」，并且容忍
    反代把 Host 的端口摘掉（这是「自定义域名/端口反代时实时状态连不上」的根因）。
    """
    return browser_origin_allowed(websocket, websocket=True)

@runtime_router.websocket("/ws/runtime")
async def runtime_websocket(websocket: WebSocket) -> None:
    context = {
        "requestId": uuid4().hex,
        "path": "/api/v1/ws/runtime",
        "method": "WEBSOCKET",
    }
    token = event_context.set(context)
    try:
        await _runtime_websocket(websocket, context)
    except Exception as error:
        await _runtime_log(
            websocket,
            "error",
            f"实时连接异常：{error}",
            context,
            details=traceback.format_exc(),
        )
        raise
    finally:
        event_context.reset(token)

def _runtime_log_source(context: dict) -> str:
    """长连接日志的「来源」：展示设备 / 仪表盘编辑器 / 系统后台。

    单列一个函数是因为它同时被两处使用：``_runtime_log``（关闭原因等带 details 的
    记录）与 ``run_until_closed`` 里「实时连接已建立」那条非阻塞记录。
    """
    if context.get("displayId"):
        return "展示设备"
    if context.get("actor"):
        return "仪表盘编辑器"
    return "系统后台"

async def _runtime_log(
    websocket: WebSocket,
    level: str,
    message: str,
    context: dict,
    *,
    details: str | None = None,
) -> None:
    log = getattr(websocket.app.state, "global_log", None)
    if log is not None:
        await log.append_async(
            level, _runtime_log_source(context), "实时连接", message, context=context, details=details
        )

async def _runtime_send_json(websocket: WebSocket, command: dict) -> None:
    try:
        # 文本帧 + orjson：``send_json`` 走 stdlib ``json.dumps``，而这一条路径上首帧是几百个实体的全量快照、批量帧可达 200 条 —— 实测（bench_json）orjson 约为stdlib 的 8 倍。帧类型仍是 text，客户端解析方式不变。
        await websocket.send({"type": "websocket.send", "text": dumps_text(command)})
    except RuntimeError as error:
        if str(error) in {
            'Cannot call "send" once a close message has been sent.',
            "Unexpected ASGI message 'websocket.send', after sending 'websocket.close'.",
            "Unexpected ASGI message 'websocket.send', after sending 'websocket.close' or response already completed.",
        }:
            raise WebSocketDisconnect(code=1006) from error
        raise

async def _runtime_close_with_log(
    websocket: WebSocket, context: dict, code: int, reason: str, *, send_reason: bool = True
) -> None:
    # 关闭原因码 → 人话。日志里只出现原因码对排查毫无帮助，而这段文案会进入全局日志导出。
    close_explanations = {
        "origin not allowed": "页面来源未获允许",
        "authentication required": "需要登录或重新配对",
        "authentication expired": "登录会话已失效，请重新登录",
        "license restricted": "授权不可用或已到期",
        "subscribe message required": "未收到有效的实体订阅消息",
        "too many entities": "订阅实体数量超过上限",
    }
    await _runtime_log(
        websocket,
        "warning",
        f"实时连接已关闭：{close_explanations.get(reason, reason)}",
        {**context, "code": str(code), "phase": "rejected"},
    )
    # close 也可能撞上「对端先走」：握手窗口内的异常不该冒泡成后台错误。
    await send_websocket_handshake(
        websocket.close(code=code, reason=reason if send_reason else None), "websocket.close"
    )

async def _runtime_authorize(websocket: WebSocket, context: dict) -> ViewerPrincipal | None:
    """来源 / 登录 / 授权三重校验；未通过时按原样关闭连接并返回 None。"""
    if not websocket_origin_allowed(websocket):
        await _runtime_close_with_log(websocket, context, 4403, "origin not allowed")
        return None
    viewer = await asyncio.to_thread(websocket_viewer, websocket)
    if viewer is None:
        await _runtime_close_with_log(websocket, context, 4401, "authentication required", send_reason=False)
        return None
    if viewer.user is not None:
        context["actor"] = getattr(viewer.user, "username", None)
    if not await asyncio.to_thread(websocket.app.state.license_service.allows, feature_codes.FEATURE_RUNTIME_WEBSOCKET):
        await _runtime_close_with_log(websocket, context, 4403, "license restricted", send_reason=False)
        return None
    return viewer

def _runtime_snapshot_frame(
    hub: Any, states: list[dict], *, entity_ids: set[str] | None = None, hydration: bool = False
) -> dict:
    """0.9.6 快照帧：携带来源身份与连接态，前端据此判定实时状态能否采信。

    1.0.2：协商了 ``stateHydration`` 且 HA 在线时附带 `pendingEntityIds`，
    前端先为这些实体建立 pending 占位，等 `state_hydration` 补取结果帧落定。
    """
    frame: dict = {"type": "snapshot", "states": states}
    source = getattr(hub, "runtime_source_identity", "")
    if source:
        frame["haSource"] = source
    online = bool(getattr(hub, "runtime_online", False))
    if not online:
        frame["haConnected"] = False
    if hydration and entity_ids is not None:
        pending_fn = getattr(hub, "pending_ids", None)
        pending = pending_fn(states, entity_ids) if callable(pending_fn) else []
        if pending:
            frame["pendingEntityIds"] = pending
    return frame

async def _send_runtime_state_frames(
    states: list[dict], subscription: _RuntimeSubscriptionState, send_licensed
) -> bool:
    """把一批 hub 状态按协商结果下发：能批量就一帧，否则逐条。

    返回 ``False`` 表示连接已不可写（调用方应结束推送）。
    """
    if not states:
        return True
    if len(states) >= 2 and subscription.supports_state_batch:
        return await send_licensed({"type": "state_changed_batch", "events": states})
    for state in states:
        if not await send_licensed(state):
            return False
    return True

async def _runtime_subscribe_and_stream(
    websocket: WebSocket,
    context: dict,
    subscription: _RuntimeSubscriptionState,
    close_with_log,
    send_licensed,
    access_allowed,
) -> None:
    """等订阅帧 → 建立订阅 → 持续推送，直到两路协作任务任一路结束。"""
    subscribe = await asyncio.wait_for(websocket.receive_json(), timeout=30)
    if (
        not isinstance(subscribe, dict)
        or subscribe.get("type") != "subscribe"
        or not isinstance(subscribe.get("entityIds"), list)
    ):
        await close_with_log(4400, "subscribe message required")
        return
    entity_ids = {str(value) for value in subscribe["entityIds"] if isinstance(value, str)}
    subscription.entity_ids = entity_ids
    subscription.supports_state_batch = subscribe.get("supportsStateBatch") is True
    subscription.state_hydration = subscribe.get("stateHydration") is True
    raw_chart_hint = subscribe.get("chartEntityIds")
    if isinstance(raw_chart_hint, list) and len(raw_chart_hint) <= MAX_RUNTIME_ENTITIES:
        subscription.chart_ids = {
            str(value) for value in raw_chart_hint if isinstance(value, str) and str(value) in entity_ids
        }
    else:
        subscription.chart_ids = set()
    if len(entity_ids) > MAX_RUNTIME_ENTITIES:
        await close_with_log(4400, "too many entities")
        return
    hub = websocket.app.state.studio_ha.state_hub
    hub.set_subscription_entities(subscription.queue, entity_ids)
    if hasattr(hub, "set_subscription_hydration"):
        hub.set_subscription_hydration(subscription.queue, subscription.state_hydration)
    await websocket.app.state.studio_ha.add_runtime_entity_watch(entity_ids, ensure_states=False)
    subscription.watching = True

    def missing_charts(ids: set[str], states: list[dict]) -> set[str]:
        """未下发或状态为空/unknown/unavailable 的图表实体集合。"""
        if not ids:
            return set()
        present = {
            str(state.get("entityId") or "")
            for state in states
            if isinstance(state, dict)
            and str(state.get("entityId") or "") in ids
            and str(state.get("state") or "").strip().lower() not in ("", "unknown", "unavailable")
        }
        return set(ids) - present

    async def hydrate_chart_states(identity: tuple[str, int], pending: set[str]) -> None:
        """按 CHART_RETRY_DELAYS 兜底补取缺失/不可用图表实体，不阻塞主状态流。"""
        connector = websocket.app.state.studio_ha
        hub = connector.state_hub
        remaining = {str(entity_id) for entity_id in pending if str(entity_id)}
        for delay in (0, *CHART_RETRY_DELAYS):
            if not remaining:
                return
            if delay:
                await asyncio.sleep(delay)
            remaining &= subscription.chart_ids & subscription.entity_ids
            if not remaining:
                return
            remaining = missing_charts(remaining, await hub.snapshot(remaining))
            if not remaining:
                return
            if not await access_allowed():
                return
            if not getattr(hub, "runtime_online", False):
                return
            current_identity = (
                getattr(hub, "runtime_source_identity", ""),
                getattr(hub, "runtime_epoch", 0),
            )
            if identity != current_identity:
                return
            try:
                changed = await connector.ensure_entity_states(remaining)
                if changed:
                    hydrated = await hub.snapshot(changed)
                    if hydrated:
                        runtime_queue_put(
                            subscription.queue,
                            _runtime_snapshot_frame(
                                hub, hydrated, entity_ids=subscription.entity_ids, hydration=subscription.state_hydration
                            ),
                        )
            except asyncio.CancelledError:
                raise
            except Exception:
                await _runtime_log(
                    websocket,
                    "warning",
                    "实时连接暂时无法补取缺失状态",
                    {**context, "phase": "runtime-hydration", "eventType": "运行故障"},
                    details=traceback.format_exc(),
                )

    def apply_chart_hint(raw_ids: Any) -> None:
        """登记客户端 chart-hint 新增图表实体，并后台补取缺失状态。"""
        if not isinstance(raw_ids, list) or len(raw_ids) > MAX_RUNTIME_ENTITIES:
            return
        hinted = {
            str(value)
            for value in raw_ids
            if isinstance(value, str) and str(value) in subscription.entity_ids
        }
        added = hinted - subscription.chart_ids
        if not added:
            return
        subscription.chart_ids.update(added)
        hub = websocket.app.state.studio_ha.state_hub
        if getattr(hub, "runtime_online", False):
            identity = (
                getattr(hub, "runtime_source_identity", ""),
                getattr(hub, "runtime_epoch", 0),
            )
            tasks.start_soon(hydrate_chart_states, identity, added)

    async def apply_subscription_update(payload: dict) -> None:
        raw_ids = payload.get("entityIds")
        if not isinstance(raw_ids, list):
            return
        next_ids = {str(value) for value in raw_ids if isinstance(value, str)}
        if len(next_ids) > MAX_RUNTIME_ENTITIES:
            await close_with_log(4400, "too many entities")
            return
        added = next_ids - subscription.entity_ids
        removed = subscription.entity_ids - next_ids
        if not added and not removed:
            return
        if payload.get("supportsStateBatch") is not None:
            subscription.supports_state_batch = payload.get("supportsStateBatch") is True
        if payload.get("stateHydration") is not None:
            subscription.state_hydration = payload.get("stateHydration") is True
        studio_ha = websocket.app.state.studio_ha
        subscription.entity_ids = next_ids
        subscription.chart_ids &= next_ids
        # set_subscription_entities 会顺带清空握手期残留帧：随后的快照才是权威数据。
        studio_ha.state_hub.set_subscription_entities(subscription.queue, next_ids)
        if hasattr(studio_ha.state_hub, "set_subscription_hydration"):
            studio_ha.state_hub.set_subscription_hydration(subscription.queue, subscription.state_hydration)
        # 先登记新增、再移除旧项：remove_runtime_entity_watch 会触发 state_hub.retain，
        # 顺序反了会把同批新增实体在 hub 里已有的缓存状态一起清掉。
        if added:
            await studio_ha.add_runtime_entity_watch(added, ensure_states=False)
        if removed:
            await studio_ha.remove_runtime_entity_watch(removed)
        runtime_queue_put(
            subscription.queue,
            _runtime_snapshot_frame(
                studio_ha.state_hub,
                await studio_ha.state_hub.snapshot(next_ids),
                entity_ids=next_ids,
                hydration=subscription.state_hydration,
            ),
        )
        # 增量订阅的新增实体往往不在 state_hub 缓存里（编辑器刚勾选的附加功能实体等）：
        # 上游 0.9.8 换订阅会新建连接并在握手后 `ensure_entity_states` 补全；
        # 这里走 `update_subscription` 原地换订阅，必须同样异步补全并回推补全快照，
        # 否则新实体在 HA 下次状态变化前会一直缺失（卡片停在「正在读取… / 设备不可用」）。
        if added:

            async def hydrate_added(connector: Any, added_ids: set[str]) -> None:
                try:
                    outcome = await connector.ensure_entity_states_outcome(added_ids)
                    if outcome.changed:
                        hydrated = await connector.state_hub.snapshot(outcome.changed)
                        if hydrated:
                            runtime_queue_put(
                                subscription.queue,
                                _runtime_snapshot_frame(
                                    connector.state_hub,
                                    hydrated,
                                    entity_ids=subscription.entity_ids,
                                    hydration=subscription.state_hydration,
                                ),
                            )
                    if subscription.state_hydration and hasattr(connector.state_hub, "finish_hydration"):
                        connector.state_hub.finish_hydration(subscription.queue, added_ids, outcome.missing, outcome.failed)
                except asyncio.CancelledError:
                    raise
                except Exception:
                    await _runtime_log(
                        websocket,
                        "warning",
                        "实时订阅增量状态补全失败，继续转发事件",
                        {**context, "phase": "subscribe_update_hydrate"},
                        details=traceback.format_exc(),
                    )

            tasks.start_soon(hydrate_added, studio_ha, set(added))
        if payload.get("chartEntityIds") is not None:
            apply_chart_hint(payload.get("chartEntityIds"))
        await _runtime_log(
            websocket,
            "info",
            "实时订阅已更新",
            {**context, "phase": "subscribe_update", "added": len(added), "removed": len(removed)},
        )

    async def send_updates() -> None:
        """推送初始快照，然后持续转发状态事件并保活。"""
        # 先清握手期残留帧再取快照：快照本身已经包含它们。
        drain_runtime_queue_now(subscription.queue)
        initial_snapshot = await websocket.app.state.studio_ha.state_hub.snapshot(entity_ids)
        if not await send_licensed(
            _runtime_snapshot_frame(
                websocket.app.state.studio_ha.state_hub,
                initial_snapshot,
                entity_ids=entity_ids,
                hydration=subscription.state_hydration,
            )
        ):
            return
        # 首个状态帧必须无条件下发（不依赖订阅队列里是否残留过事件）：墙屏需要立刻知道中枢此刻是否在线，否则「HA 掉线」与「设备关着」在界面上完全一样。
        connector = websocket.app.state.studio_ha
        if not await send_licensed(
            {
                "type": "ha_status",
                "status": "connected" if connector.connected else "disconnected",
            }
        ):
            return
        # 状态补全是「尽力而为」：初始快照已经发出，补全失败不该拆掉整条实时推送。ensure_entity_states 内部已逐实体容错并带退避重试，这里再兜一层，防的是未预期的异常（如取连接 / 合并阶段出错）把 send_updates 整体带崩。
        hydration_outcome = None
        try:
            hydration_outcome = await websocket.app.state.studio_ha.ensure_entity_states_outcome(entity_ids)
            hydrated_ids = hydration_outcome.changed
        except Exception:
            await _runtime_log(
                websocket,
                "warning",
                "实时连接初始状态补全失败，继续转发事件",
                {**context, "phase": "hydrate"},
                details=traceback.format_exc(),
            )
            hydrated_ids = set()
            if subscription.state_hydration:
                from ..ha.integration.service_sync import StateReadOutcome

                hydration_outcome = StateReadOutcome(failed=set(entity_ids))
        # 补全只会「新增 / 更新」少量实体：只对实际写入的实体取快照并推差异帧，不再整包重发一份快照，也避免第二次全量 snapshot + diff + 序列化。
        if hydrated_ids:
            hydrated_snapshot = await websocket.app.state.studio_ha.state_hub.snapshot(hydrated_ids)
            if hydrated_snapshot and not await _send_runtime_state_frames(
                hydrated_snapshot, subscription, send_licensed
            ):
                return
        if subscription.state_hydration and hydration_outcome is not None:
            hub = websocket.app.state.studio_ha.state_hub
            if hasattr(hub, "finish_hydration"):
                hub.finish_hydration(
                    subscription.queue,
                    entity_ids,
                    hydration_outcome.missing,
                    hydration_outcome.failed,
                )
        if subscription.chart_ids:
            # 初始补全后仍缺失/不可用的图表实体交给后台退避循环，避免长期占住主推送流。
            hub = websocket.app.state.studio_ha.state_hub
            pending_chart_ids = missing_charts(
                subscription.chart_ids & subscription.entity_ids,
                await hub.snapshot(subscription.chart_ids),
            )
            if pending_chart_ids:
                tasks.start_soon(
                    hydrate_chart_states,
                    (getattr(hub, "runtime_source_identity", ""), getattr(hub, "runtime_epoch", 0)),
                    pending_chart_ids,
                )
        while True:
            try:
                event = await asyncio.wait_for(subscription.queue.get(), timeout=25)
            except TimeoutError:
                if not await send_licensed({"type": "ping"}):
                    return
                continue
            # 出站合并：一次场景切换/全屋开关会在同一瞬间产生几十上百条状态事件，逐条一帧会让墙屏解析 + 逐组件重绘的成本被放大同样的倍数。这里只等一个 12ms 的网络抖动级窗口（比一帧 16ms 还短），然后按实体取最后一条，把「N 条同一实体的中间态」压成一条。
            batch = [event] + await drain_runtime_queue(subscription.queue)
            merged = merge_runtime_state_events(batch)
            state_events = [item for item in merged if item.get("type") == "state_changed"]
            for item in merged:
                if item.get("type") == "state_changed":
                    continue
                if not await send_licensed(item):
                    return
            if not await _send_runtime_state_frames(state_events, subscription, send_licensed):
                return
        return

    async def receive_client_messages() -> None:
        """感知客户端断开，并处理订阅增量更新帧。"""
        while True:
            message = await websocket.receive()
            if message["type"] == "websocket.disconnect":
                raise WebSocketDisconnect(code=message.get("code", 1000))
            raw_text = message.get("text")
            if not raw_text or len(raw_text) > 1048576:
                continue
            try:
                payload = json.loads(raw_text)
            except (TypeError, ValueError, RecursionError):  # fmt: skip
                logger.debug("实时连接收到非 JSON 客户端消息，已跳过")
                continue
            if not isinstance(payload, dict):
                continue
            if payload.get("type") == "update_subscription":
                await apply_subscription_update(payload)
            elif payload.get("type") == "chart-hint":
                apply_chart_hint(payload.get("chartEntityIds"))

    # 收包任务同时承担两件事：感知断开、处理订阅增量更新帧。
    async def receive_disconnect() -> None:
        await receive_client_messages()

    async def run_until_closed(operation) -> None:
        """跑一路任务，结束后取消另一路，并把真正的异常留给外层分流。"""
        nonlocal failure
        try:
            await operation()
        except Exception as error:
            if failure is None or not isinstance(error, WebSocketDisconnect):
                failure = error
        finally:
            tasks.cancel_scope.cancel()

    failure = None
    # shield=True：这一段的收尾（推送尾包 / 摘除订阅）不能被外层的取消打断，否则连接断开时会把内存里的订阅登记留成孤儿。
    with CancelScope(shield=True):
        async with create_task_group() as tasks:
            tasks.start_soon(run_until_closed, send_updates)
            tasks.start_soon(run_until_closed, receive_disconnect)
    if failure is not None:
        raise failure

async def _runtime_run_until_closed(
    websocket: WebSocket,
    context: dict,
    subscription: _RuntimeSubscriptionState,
    monitor_access,
    subscribe_and_stream,
) -> None:
    """三路任务编排：订阅推送、授权周期复检、连接断开感知；并处理断开与超时。"""
    failure = None
    try:
        async with create_task_group() as tasks:
            # 三路：订阅并推送、授权周期复检、连接断开感知。任一路结束都会取消其余两路。
            async def run_until_closed(operation) -> None:
                nonlocal failure
                try:
                    await operation()
                except Exception as error:
                    if failure is None or not isinstance(error, WebSocketDisconnect):
                        failure = error
                finally:
                    tasks.cancel_scope.cancel()

            tasks.start_soon(run_until_closed, monitor_access)
            tasks.start_soon(run_until_closed, subscribe_and_stream)
        if failure is not None:
            raise failure
    except WebSocketDisconnect as error:
        if error.code not in {1000, 1001, 1005}:
            await _runtime_log(
                websocket,
                "warning",
                "实时连接异常断开",
                {**context, "code": str(error.code), "phase": "disconnected"},
            )
    except TimeoutError:
        await _runtime_log(
            websocket,
            "warning",
            "实时连接等待订阅超时",
            {**context, "code": "SUBSCRIBE_TIMEOUT", "phase": "subscribe"},
        )
    finally:
        try:
            if subscription.watching:
                await websocket.app.state.studio_ha.remove_runtime_entity_watch(subscription.entity_ids)
        finally:
            websocket.app.state.studio_ha.state_hub.unsubscribe(subscription.queue)

async def _runtime_websocket(websocket: WebSocket, context: dict) -> None:
    viewer = await _runtime_authorize(websocket, context)
    if viewer is None:
        return
    # 握手应答与页面离开可能撞车：客户端在 accept 之前就断开时，这几条异常属于「对端先走」而不是故障，交给 helper 收敛，别在后台留一坨 traceback。
    if not await send_websocket_handshake(websocket.accept(), "websocket.accept"):
        return
    # 「已建立」是每条长连都会写的一条：入队即返回，不与写盘锁抢同一个事件循环。
    runtime_log = getattr(websocket.app.state, "global_log", None)
    if runtime_log is not None:
        runtime_log.append_deferred(
            "info",
            _runtime_log_source(context),
            "实时连接",
            "实时连接已建立",
            context={**context, "phase": "accepted"},
        )
    subscription = _RuntimeSubscriptionState(websocket.app.state.studio_ha.state_hub.subscribe())
    # 授权与登录态在长连期间仍会变化：access_closed 记住「已经因为授权/登录问题关过连接」，之后所有发送一律短路，避免在关闭途中继续往外推数据。
    access_closed = False
    # 授权复检缓存：_runtime_authorize 刚刚做过「授权 + 登录会话」的权威校验，先 seed 缓存。稳态下每条出站帧不再 to_thread 查库；周期复检任务仍按 RUNTIME_LICENSE_CHECK_SECONDS做权威复检，因此吊销 / 会话失效的收敛延迟上限 = 缓存窗口 + 该间隔。
    access_cache_seconds = _runtime_access_cache_seconds(websocket)
    access_checked_at = time.monotonic()

    async def recheck_access() -> bool:
        """权威复检：能力码仍有效，且登录会话还是同一个人；失败即关闭连接。"""
        nonlocal access_closed, access_checked_at
        if access_closed:
            return False
        allowed = await asyncio.to_thread(
            websocket.app.state.license_service.allows, feature_codes.FEATURE_RUNTIME_WEBSOCKET
        )
        if not allowed:
            if not access_closed:
                access_closed = True
                await close_with_log(4403, "license restricted", send_reason=False)
            return False
        if access_closed:
            return False
        current = await asyncio.to_thread(websocket_viewer, websocket)
        if current is None or current.user is None or current.user.id != viewer.user.id:
            if not access_closed:
                access_closed = True
                await close_with_log(4401, "authentication expired", send_reason=False)
            return False
        access_checked_at = time.monotonic()
        return True

    async def access_allowed() -> bool:
        """出站帧的授权判定：缓存窗口内直接放行，过期后回落到权威复检。"""
        if access_closed:
            return False
        if (
            access_cache_seconds > 0
            and access_checked_at > 0
            and time.monotonic() - access_checked_at < access_cache_seconds
        ):
            return True
        return await recheck_access()

    async def send_licensed(command: dict) -> bool:
        """所有出站消息的唯一出口：先确认还有效，再发送。"""
        if not await access_allowed():
            return False
        await _runtime_send_json(websocket, command)
        return True

    async def monitor_access() -> None:
        """单独一路任务周期性复检授权，断开已经失效的长连（不复用缓存）。"""
        if not await recheck_access():
            return
        while True:
            await asyncio.sleep(RUNTIME_LICENSE_CHECK_SECONDS)
            if not await recheck_access():
                return

    async def close_with_log(code: int, reason: str, *, send_reason: bool = True) -> None:
        await _runtime_close_with_log(websocket, context, code, reason, send_reason=send_reason)

    async def subscribe_and_stream() -> None:
        """等订阅帧 → 建立订阅 → 持续推送。"""
        await _runtime_subscribe_and_stream(
            websocket, context, subscription, close_with_log, send_licensed, access_allowed
        )

    await _runtime_run_until_closed(websocket, context, subscription, monitor_access, subscribe_and_stream)
    return

class _RuntimeSubscriptionState:
    """运行时长连的订阅状态：事件队列、订阅实体与是否已建立订阅。"""

    def __init__(self, queue: Any) -> None:
        self.queue = queue
        self.entity_ids: set[str] = set()
        self.watching = False
        #: 客户端是否声明能处理 ``state_changed_batch``（新前端在 subscribe 帧里带上）。旧的 SPA 缓存不认识批量帧，所以批量下发必须显式协商，否则会静默不更新。
        self.supports_state_batch = False
        #: 客户端是否协商 `stateHydration: true`（1.0.2 补取契约：快照 pending + 补取结果帧）。
        self.state_hydration = False
        #: 客户端声明的折线图实体；对其中缺失/不可用的状态走 CHART_RETRY_DELAYS 后台补取。
        self.chart_ids: set[str] = set()
