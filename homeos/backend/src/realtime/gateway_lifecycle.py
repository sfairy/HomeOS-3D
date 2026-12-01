"""连接生命周期 —— 从 ``RealtimeGateway`` 拆出的协作者之一。

覆盖：握手鉴权 / 授权门禁 / 首次基线推送（含增量回放）/ 断线清理 / 主动踢人
（登出、会话吊销、授权终态）。

拆出来的原因：这段逻辑承载了「连接的每个阶段都在改哪几个集合」这条不变量
（``connected`` / ``_baseline_ready`` / 订阅索引 / 会话镜像），与广播载荷、订阅索引
混在同一个 1100 行类里时，任何一处登记遗漏都会变成「死 sid 参与每次广播」这类
只增不减的泄漏。集中在一处后，登记 / 清理的对称性可以一眼看完。
"""
# 这些实例字段由组合方 ``RealtimeGateway.__init__`` 初始化；mixin 只提供方法，
# 不重复声明默认值（那会在类上留下共享可变对象）。
# pyright: reportUninitializedInstanceVariable=false

from __future__ import annotations

import asyncio
import logging
from typing import TYPE_CHECKING, Any

from .state_delta import parse_state_replay_params, should_replay_state, to_ws_state_change_payload
from .state_store import REPLAY_TRUNCATION_CURSOR_STALE
from .subscription import resolve_user_room_key
from .ws_buffer import resolve_ws_max_buffer_bytes
from .ws_payloads import (
    REPLAY_ONLY_MAX_CHANGES,
    entity_visible,
    ha_status_payload,
    iso_now,
    ms_to_iso,
    resync_suggested_payload,
)
from ..domains.license import features as feature_codes
from ..platform.security.entity_access import (
    filter_entities_by_access,
    sort_entities_by_sync_priority,
)
from ..platform.security.ws_auth import extract_auth_token_from_cookie, resolve_ws_user

if TYPE_CHECKING:
    import socketio

    from .state_store import StateStore

logger = logging.getLogger("homeos.realtime.gateway")


class ConnectionLifecycleMixin:
    """握手 / 首推 / 断线 / 踢人。由 ``RealtimeGateway`` 组合使用。"""

    sio: socketio.AsyncServer
    app: Any
    state_store: StateStore
    connected: set[str]
    _baseline_ready: set[str]
    _resync_pending: set[str]
    _sessions: dict[str, dict[str, Any]]
    _license_listener_registered: bool
    _loop: asyncio.AbstractEventLoop | None
    #: 正在握手（_on_connect 未返回）的 sid；断连清理早于登记时用来留 tombstone。
    _connecting: set[str]
    _closed_sids: set[str]
    #: 每连接背压丢弃计数（由 RealtimeGateway 的 ``__init__`` 初始化）。
    _backpressure_drops: dict[str, int]

    if TYPE_CHECKING:
        # 由 RealtimeGateway 提供：
        @property
        def settings(self) -> Any: ...

        def _ha_configured(self) -> bool: ...

        def _ha_status_snapshot(self) -> Any: ...

        def _ws_config(self) -> Any: ...

        async def _ws_config_async(self) -> Any: ...

        def _apply_state_config(self) -> None: ...

        async def _apply_state_config_async(self) -> None: ...

        def _index_subscription(self, sid: str, domains_raw: Any, pinned_raw: Any) -> None: ...

        def _unindex_subscription(self, sid: str) -> None: ...

        def _session_for(self, sid: str) -> dict[str, Any]: ...

    # ------------------------------------------------------------------ 首推
    async def _emit_connect_state_replay(self, sid: str, user: Any, auth_fields: dict[str, Any]) -> str:
        # 只有明确声明「本地已有基线」的客户端才走增量：首次打开页面（无缓存）时
        # 前端也会带一个 60s 前的 since，若据此跳过快照，新客户端会拿到空实体表。
        if not auth_fields.get("hasBaseline"):
            return "none"
        since_raw = auth_fields.get("since")
        last_event_raw = auth_fields.get("lastEventId")
        since_ms, last_event_id = parse_state_replay_params(since_raw, last_event_raw)
        if not should_replay_state(since_ms, last_event_id):
            return "none"
        # 客户端基线之后发生过全量同步：``set_all`` 会把差异写进 ``_recent``，但
        # 「查出 0 处差异」或「差异已被环形缓冲挤出」两种情况下回放都会是空的，
        # 而客户端会把空回放当成「已经补齐」→ 实体表永久停在基线时刻。
        # 只有当回放记录确实覆盖到那次全量同步的时刻，增量才可信。
        full_sync_ms = self.state_store.get_last_full_sync_ms()
        if full_sync_ms and since_ms and full_sync_ms > since_ms:
            covered = any(
                float(record["at"]) >= full_sync_ms
                for record in self.state_store.get_recent_changes_since(since_ms, last_event_id)
            )
            if not covered:
                logger.info(
                    "state_replay 覆盖不到上次全量同步(sync=%s since=%s),建议客户端重同步 sid=%s",
                    ms_to_iso(full_sync_ms),
                    ms_to_iso(since_ms),
                    sid,
                )
                await self.sio.emit(
                    "resync_suggested", resync_suggested_payload("full_sync_after_since"), to=sid
                )
                return "resync"
        truncation_reason = self.state_store.replay_truncation_reason(since_ms, last_event_id)
        if truncation_reason is not None:
            # 两种「游标不可信」的处置相同（整包重拉），但原因必须分开记：
            # 后端每次重启后，所有页面的游标都必然「超前」新进程的 seq，缓冲一条都没淘汰；
            # 若统一打成「起点已淘汰」，排障时会把重启噪声误读成缓冲容量不足。
            if truncation_reason == REPLAY_TRUNCATION_CURSOR_STALE:
                logger.info(
                    "state_replay 游标来自旧进程(本进程seq=%d<lastEventId=%d),建议客户端重同步 sid=%s",
                    self.state_store.get_latest_change_id(),
                    last_event_id,
                    sid,
                )
            else:
                logger.info(
                    "state_replay 起点已淘汰(since=%s lastEventId=%d 已滚出缓冲),建议客户端重同步 sid=%s",
                    ms_to_iso(since_ms) if since_ms else "-",
                    last_event_id,
                    sid,
                )
            await self.sio.emit("resync_suggested", resync_suggested_payload("replay_truncated"), to=sid)
            return "resync"
        replay = [
            record
            for record in self.state_store.get_recent_changes_since(since_ms, last_event_id)
            if entity_visible(user, record["entity_id"])
        ]
        if len(replay) > REPLAY_ONLY_MAX_CHANGES:
            # 增量比全量还大时全量更划算（压缩率与分片大小都更可控）。
            logger.info("state_replay 变更过多(%d),退回全量快照 sid=%s", len(replay), sid)
            await self.sio.emit("resync_suggested", resync_suggested_payload("replay_too_large"), to=sid)
            return "resync"
        # 即使回放为空也要下发：客户端靠这条消息判定「基线已补齐」（服务端返回
        # replayed 后不会再发 initial_states），漏发会让前端一直停在未同步状态。
        await self.sio.emit(
            "state_replay",
            {
                "type": "state_replay",
                "changes": [
                    to_ws_state_change_payload(
                        {
                            "entity_id": record["entity_id"],
                            "old_state": None,
                            "new_state": record["new_state"],
                            "changed_at": ms_to_iso(record["at"]),
                            # 回放里 ``new_state is None`` 就是「该实体已被删除」：
                            # 不带标记的话客户端会把它当成一条空 delta 合并掉，
                            # 幽灵实体只能等下一次全量才消失。
                            **({"removed": True} if record["new_state"] is None else {}),
                        }
                    )
                    for record in replay
                ],
                "count": len(replay),
                "lastEventId": self.state_store.get_latest_change_id(),
                "timestamp": iso_now(),
            },
            to=sid,
        )
        return "replayed"

    async def _finish_connect_sync(
        self,
        sid: str,
        user: Any,
        auth_fields: dict[str, Any],
        entities: list[Any],
        replay_chunk_size: int,
        critical_domains: list[str] | None = None,
    ) -> None:
        """全量初态（或增量回放）+ 最终 ha_status。"""
        # 先尝试增量回放：客户端带了可用的 since/lastEventId 且缓冲未截断时，
        # 回放本身就是「当前状态」，再推 705 条全量快照纯属重复下行。
        replay_result = await self._emit_connect_state_replay(sid, user, auth_fields)
        if replay_result != "replayed":
            # 重新取一次快照。``entities`` 是握手早期生成的，之后到这里有几个 await
            # （订阅索引、回放判定）；此期间并发广播会把更新的增量推给本连接，而前端
            # 用 ``initStates(force: true)`` 处理初态 —— 旧快照会把刚推来的新值覆盖回旧值。
            entities = self._fresh_connect_snapshot(user, entities, critical_domains or [])
            try:
                await self._emit_initial_states(sid, entities, replay_chunk_size)
            except Exception:
                # 前端已经收到 sync_error 提示，但服务端此前一个字都没记 ——
                # 初态下发失败（多半是序列化或 socket 异常）只能靠客户端现象反推。
                logger.warning("初态下发失败：sid=%s entities=%d", sid, len(entities), exc_info=True)
                await self.sio.emit(
                    "sync_error",
                    {
                        "type": "sync_error",
                        "code": "initial_states_failed",
                        "count": len(entities),
                    },
                    to=sid,
                )

        final = self._ha_status_snapshot()
        await self.sio.emit(
            "ha_status",
            ha_status_payload("connected" if final["connected"] else "disconnected", final),
            to=sid,
        )

    def _fresh_connect_snapshot(self, user: Any, fallback: list[Any], critical_domains: list[str]) -> list[Any]:
        """重取一份「当前」初态快照；任何异常都退回握手期生成的那份。"""
        getter = getattr(self.state_store, "get_all", None)
        if not callable(getter):
            return fallback
        try:
            rows = getter()
        except Exception:
            logger.debug("重取初态快照失败，沿用握手期快照", exc_info=True)
            return fallback
        if not isinstance(rows, list) or not rows:
            return fallback
        return sort_entities_by_sync_priority(filter_entities_by_access(rows, user), list(critical_domains))

    async def _emit_initial_states(self, sid: str, entities: list[dict[str, Any]], chunk_size: int) -> None:
        chunk_size = max(1, int(chunk_size))
        total = len(entities)
        # 按实体规模自适应 Socket.IO 帧缓冲（对齐 Nest applyEntityCountBufferTuning）
        self.apply_entity_count_buffer_tuning(total)
        timestamp = iso_now()
        if total <= chunk_size:
            await self.sio.emit(
                "initial_states",
                {"type": "initial_states", "entities": entities, "count": total, "timestamp": timestamp},
                to=sid,
            )
            return
        await self.sio.emit(
            "initial_states_begin",
            {"type": "initial_states_begin", "count": total, "chunkSize": chunk_size, "timestamp": timestamp},
            to=sid,
        )
        for offset in range(0, total, chunk_size):
            chunk = entities[offset : offset + chunk_size]
            await self.sio.emit(
                "initial_states_chunk",
                {
                    "type": "initial_states_chunk",
                    "offset": offset,
                    "count": len(chunk),
                    "total": total,
                    "entities": chunk,
                },
                to=sid,
            )
            await asyncio.sleep(0)
        await self.sio.emit(
            "initial_states_end",
            {"type": "initial_states_end", "count": total, "timestamp": iso_now()},
            to=sid,
        )

    async def _wait_for_ha_entity_sync(self, timeout_ms: int) -> None:
        """等首轮全量同步落地（有上限），避免客户端拿到空实体表。

        提前返回的三种情况，缺一个都会让「新建连接」白等满超时：
        1. 已经同步过（``is_ha_synced``）；
        2. 未配置 HA（永远不会同步）；
        3. **HA 当前没连上**（``is_ha_connected`` 为假）：等满 90s 也等不到快照，
           期间客户端只看到空列表，还会误判成「后端挂了」。
        """
        if self.state_store.is_ha_synced():
            return
        # 未配置 HA 时不做长等待（否则每个连接都会阻塞至超时）；直接推当前缓存。
        if not self._ha_configured():
            return
        if not self.state_store.is_ha_connected():
            # 连接断了 / 正在重连：缓存是此刻能给的全部，先推出去，同步完成后再靠
            # 重同步广播与增量补齐。
            logger.debug("HA 未连接，跳过首轮同步等待，先下发缓存快照")
            return
        deadline = asyncio.get_event_loop().time() + timeout_ms / 1000
        while asyncio.get_event_loop().time() < deadline:
            if self.state_store.is_ha_synced():
                return
            # 等待期间 HA 掉线：继续等只会拖住握手。
            if not self.state_store.is_ha_connected():
                return
            await asyncio.sleep(0.25)

    def apply_entity_count_buffer_tuning(self, entity_count: int | None = None) -> None:
        """按实体规模自适应 Socket.IO 帧缓冲（对齐 Nest ``applyEntityCountBufferTuning``）。"""
        count = self.state_store.get_count() if entity_count is None else int(entity_count)
        target = resolve_ws_max_buffer_bytes(count)
        engineio = getattr(self.sio, "eio", None)
        if engineio is not None and getattr(engineio, "max_http_buffer_size", None) != target:
            engineio.max_http_buffer_size = target
            logger.info("Socket.IO 帧缓冲已按实体数 %s 调整为 %sMB", count, round(target / 1024 / 1024))

    # ------------------------------------------------------------------ 握手
    async def _on_connect(self, sid: str, environ: dict[str, Any], auth: Any) -> None:
        """握手入口：标记「正在握手」，并把握手期间断连的 sid 统一收尾清理。

        connect / disconnect 处理函数各自跑在独立 task 里（engineio 对每个消息都走
        start_background_task），所以客户端「连上就断」时 _on_disconnect 完全可能先于
        这里的登记动作跑完。若之后 connect 继续把 sid 写进 connected / _baseline_ready /
        订阅索引 / 会话镜像，清理不会再有第二次机会 —— 该 sid 会成为永久死 sid，参与之后
        的每一次广播。_closed_sids 就是这个交错窗口的墓碑。
        """
        self._connecting.add(sid)
        try:
            await self._establish_connection(sid, environ, auth)
        finally:
            self._connecting.discard(sid)
            if sid in self._closed_sids:
                self._closed_sids.discard(sid)
                # 登记动作可能已经跑过（断连清理早于登记）：按断连路径再清一次。
                # _on_disconnect 是幂等的，正常情况这里是 no-op。
                await self._on_disconnect(sid)

    async def _establish_connection(self, sid: str, environ: dict[str, Any], auth: Any) -> None:
        from socketio.exceptions import ConnectionRefusedError as SocketConnectionRefusedError

        cookie_header = environ.get("HTTP_COOKIE")
        # DB 会话 Cookie（homeos-3d LoginSession）为唯一登录凭证。
        session_token = extract_auth_token_from_cookie(cookie_header, self.settings.cookie_name)
        token = session_token
        if not token:
            raise SocketConnectionRefusedError("auth required")

        database = self.app.state.database

        def _resolve_user() -> Any:
            # 同步 SQLite 会话在握手路径里会阻塞事件循环（connect 处理函数本身是协程），
            # 因此整个「开库 + 查会话 + 读用户」放进工作线程；返回值是纯 dict，不跨线程持有 ORM 对象。
            with database.session_factory() as session:
                return resolve_ws_user(token, session)

        try:
            user = await asyncio.to_thread(_resolve_user)
        except Exception:
            raise SocketConnectionRefusedError("unauthorized") from None

        # 授权门禁：HTTP 侧由 LicenseGuardMiddleware 拦，但 socket.io 的流量走
        # socketio.ASGIApp，根本不经过 FastAPI 中间件栈 —— 这里必须自己再判一次，
        # 否则授权失效后已登录账号仍能通过 WS 持续收到家中状态与站内通知。
        service = getattr(self.app.state, "license_service", None)
        self._watch_license(service)
        if service is not None and self.settings.license_required:
            try:
                allowed = await asyncio.to_thread(service.allows, feature_codes.FEATURE_API)
            except Exception:
                logger.warning("WebSocket 握手读取授权状态失败，按未授权拒绝。", exc_info=True)
                allowed = False
            if not allowed:
                raise SocketConnectionRefusedError("license inactive")

        auth_fields = auth if isinstance(auth, dict) else {}
        session_fields = {
            "user": user,
            "subscribedDomains": auth_fields.get("subscribeDomains"),
            "pinnedEntityIds": auth_fields.get("pinnedEntityIds"),
        }
        await self.sio.save_session(sid, session_fields)
        self._sessions[sid] = session_fields
        await self.sio.enter_room(sid, resolve_user_room_key(user, sid))
        self.connected.add(sid)
        self.app.state.socket_clients = len(self.connected)

        # 1) 尽早推送 HA 状态，避免前端在等全量时误判掉线
        early = self._ha_status_snapshot()
        await self.sio.emit(
            "ha_status",
            ha_status_payload("connected" if early["connected"] else "disconnected", early),
            to=sid,
        )

        ws_cfg = await self._ws_config_async()
        await self._apply_state_config_async()
        await self._wait_for_ha_entity_sync(ws_cfg.ha_sync_wait_ms)

        # 初态下发的是**全量**（仅按 ACL 过滤），增量则按「域订阅 + pinned +
        # coldEntityOnDemand」收窄。这是刻意的口径差异，不是遗漏：
        # - 全量是前端的实体表基线（列表 / 搜索 / 详情 / 设备页都要用），按订阅域裁剪会
        #   让未订阅域的实体彻底消失，连 REST 按需补全的机会都没有；
        # - 增量只推「关心的」实体是冷实体策略的本体，可见的冷实体由前端
        #   `useEnsureVisibleEntities` / cold-refresh 按需 REST 补全；
        # - `coldEntityOnDemand=false` 时增量侧不过滤（见 subscription.py），与全量对齐，
        #   因此不会出现「初态有、之后永不更新」的实体。
        entities = sort_entities_by_sync_priority(
            filter_entities_by_access(self.state_store.get_all(), user),
            list(ws_cfg.critical_domains),
        )
        # 等待期内客户端可能已经断开：connect / disconnect 处理函数各自跑在独立 task 里
        # （engineio 对每个消息都走 start_background_task），所以 _on_disconnect 完全可能
        # 已经跑完并清理过一遍；此刻若继续登记，sid 会被永久留在 _baseline_ready 与订阅
        # 索引里，而 _session_for 对缺失会话是 fail-open（视作无订阅限制），于是每个死 sid
        # 都会参与之后的每一次广播，候选集与内存只增不减。
        # 这里覆盖「等待期断开」；握手更早阶段（鉴权线程 / 授权查询等 await）的断开由
        # _on_connect 的 finally 通过 _closed_sids 墓碑兜底清理。
        if sid not in self.connected:
            return
        # 快照已生成：此刻起该 sid 才有「基线」。
        # 等待期（_wait_for_ha_entity_sync）内的增量不晚于本快照，已包含在 entities 中，
        # 无需再以 delta 下发，可避免前端「全量同步完成前丢弃 delta」的告警与无效带宽。
        self._baseline_ready.add(sid)
        self._index_subscription(
            sid,
            auth_fields.get("subscribeDomains"),
            auth_fields.get("pinnedEntityIds"),
        )

        await self._finish_connect_sync(
            sid,
            user,
            auth_fields,
            entities,
            ws_cfg.replay_chunk_size,
            list(ws_cfg.critical_domains),
        )

    # ------------------------------------------------------------------ 授权终态
    def _watch_license(self, service: Any) -> None:
        """惰性把授权终态监听器挂到授权服务上（只挂一次）。

        WS 连接在握手时一次性完成鉴权，之后不会再查库/查授权，所以授权被吊销后这些
        连接必须被主动踢掉；靠状态监听器而不是轮询，是为了让吊销在秒级生效。
        """
        if service is None or self._license_listener_registered:
            return
        try:
            self._loop = asyncio.get_running_loop()
            service.add_status_listener(self._on_license_status)
        except Exception:
            logger.warning("注册授权状态监听器失败，WS 连接不会主动断开。", exc_info=True)
            return
        self._license_listener_registered = True

    def _on_license_status(self, status: str) -> None:
        """授权进入终态（吊销/停用/实例冲突…）时断开通往客户端的全部 WS 连接。"""
        from ..domains.license.service import TERMINAL_STATES as LICENSE_TERMINAL_STATES

        if status not in LICENSE_TERMINAL_STATES:
            return
        loop = self._loop
        if loop is None or loop.is_closed():
            return
        try:
            future = asyncio.run_coroutine_threadsafe(self.disconnect_all(reason=f"license_{status.lower()}"), loop)
        except RuntimeError:
            # 事件循环已关闭（进程正在退出）：没有需要保护的连接了。
            logger.debug("授权终态断开连接时事件循环已关闭，跳过（进程退出中）", exc_info=True)
            return
        future.add_done_callback(self._log_disconnect_all_result)

    @staticmethod
    def _log_disconnect_all_result(future: Any) -> None:
        try:
            closed = future.result()
        except Exception:
            logger.warning("授权进入终态后断开 WS 连接失败。", exc_info=True)
            return
        if closed:
            logger.info("授权进入终态，已断开 %s 条 WS 连接。", closed)

    # ------------------------------------------------------------------ 断开
    async def _disconnect_sids(self, sids: list[str], *, reason: str) -> int:
        closed = 0
        for sid in sids:
            try:
                await self.sio.disconnect(sid)
                closed += 1
            except Exception:
                logger.warning("断开 WS 连接失败 sid=%s reason=%s", sid, reason)
        return closed

    async def _on_disconnect(self, sid: str, reason: Any = None) -> None:
        if sid in self._connecting:
            # 握手还没返回：登记动作可能尚未执行，这次清理会漏掉之后才写入的
            # connected / _baseline_ready / 订阅索引 / 会话镜像。留 tombstone 让
            # _on_connect 的 finally 在握手结束时再按断连路径清一次。
            self._closed_sids.add(sid)
        self.connected.discard(sid)
        self._baseline_ready.discard(sid)
        self._resync_pending.discard(sid)
        # 每连接背压计数只对活跃连接有意义，断连即释放，避免字典无限增长。
        self._backpressure_drops.pop(sid, None)
        self._unindex_subscription(sid)
        self._sessions.pop(sid, None)
        self.app.state.socket_clients = len(self.connected)

    async def disconnect_user(self, user_id: str, *, reason: str = "session_revoked") -> int:
        """断开某账号的全部在线连接，返回断开条数。

        只删 DB 会话是不够的：WS 连接在握手时一次性完成鉴权，之后不会再查库，因此用户
        登出（或会话被吊销、账号被停用）之后，那条连接仍会持续收到家中的状态变更与站内
        通知 —— 登出在服务端并不是一道真正的边界。调用 ``sio.disconnect`` 会触发
        ``_on_disconnect``，所以这里的清理与正常断线走同一条路径。
        """
        key = str(user_id or "")
        if not key:
            return 0
        targets = [
            sid
            for sid in list(self.connected)
            if str((self._session_for(sid).get("user") or {}).get("userId") or "") == key
        ]
        return await self._disconnect_sids(targets, reason=reason)

    async def disconnect_all(self, *, reason: str = "license_revoked") -> int:
        """断开全部在线连接，返回断开条数（授权进入终态时调用）。

        授权被吊销/停用后，已建立的 WS 连接仍会持续推送状态变更与通知；这里统一走
        _on_disconnect 的清理路径，与正常断线、会话吊销保持同一套收尾逻辑。
        """
        return await self._disconnect_sids(list(self.connected), reason=reason)
