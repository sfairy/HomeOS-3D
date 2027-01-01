"""实时网关：组合生命周期、订阅、广播与传输能力。"""
from __future__ import annotations

import asyncio
import logging
import os
import time
from collections import OrderedDict
from typing import TYPE_CHECKING, Any
from urllib.parse import urlsplit

import socketio

from .gateway_broadcasts import BroadcastMixin
from .gateway_config import (
    HomeOSAsyncManager,
    install_msgpack_ext_hook,
    load_state_store_config,
    load_ws_push_config,
    resolve_ws_manager_mode,
)
from .gateway_lifecycle import ConnectionLifecycleMixin
from .gateway_subscriptions import SubscriptionIndexMixin
from .state_delta import (
    is_entity_visible_to_client,
    resolve_ws_max_buffer_bytes,
    resolve_ws_push_backpressure_frames,
    to_ws_state_change_payload,
)
from .state_store import StateStore
from .ws_payloads import (
    HaStatusSnapshot,
    as_set,
    entity_visible,
    iso_now,
    resync_suggested_payload,
    visibility_cache_for,
)
from ..platform.entity.domain import get_entity_domain
from ..platform.runtime.concurrency import gather_map
from ..platform.runtime.observability import record_ha_sync_fe_latency_samples, record_ha_sync_latency
from ..platform.security.entity_access import (
    resolve_entity_restrictions,
)

# 这些实例字段由组合方 ``RealtimeGateway.__init__`` 初始化；mixin 只提供方法，不重复声明默认值（那会在类上留下共享可变对象）。
# pyright: reportUninitializedInstanceVariable=false


if TYPE_CHECKING:
    import socketio


_SERVER_TOKEN = "server"  # noqa: S105 — 服务端身份标识常量，非凭据

logger = logging.getLogger("homeos.realtime.gateway")


def _restriction_key(user: dict[str, Any]) -> Any:
    """用户实体限制的不可变指纹（``None`` = 无限制）。

    与 ``visibility_cache_for`` 的分桶键同一口径：同一份限制列表只解析一次。
    """
    restrictions = resolve_entity_restrictions(user)
    if restrictions is None:
        return None
    return () if not restrictions else tuple(restrictions)


#: 单客户端 websocket 写缓冲背压阈值默认值（对齐 Nest ``WS_PUSH_BACKPRESSURE_WRITE_BUFFER``）。实际生效值在实例化时由 ``HOMEOS_WS_PUSH_BACKPRESSURE_FRAMES`` 覆盖（见 ws_buffer.py）。
WS_PUSH_BACKPRESSURE_WRITE_BUFFER = 512


class RealtimeGateway(BroadcastMixin, ConnectionLifecycleMixin, SubscriptionIndexMixin):
    def __init__(self, app: Any) -> None:
        self.app = app
        install_msgpack_ext_hook()
        manager_kwargs: dict[str, Any] = {}
        if resolve_ws_manager_mode() != "builtin":
            manager_kwargs["client_manager"] = HomeOSAsyncManager()
        self.sio = socketio.AsyncServer(
            **manager_kwargs,
            async_mode="asgi",
            serializer="msgpack",
            cors_allowed_origins=self._is_origin_allowed,
            cors_credentials=True,
            logger=False,
            engineio_logger=False,
            max_http_buffer_size=resolve_ws_max_buffer_bytes(),
            # 心跳必须显式给值：engineio 默认 25s/20s，一块断电/断网的墙屏会先「在线」最多约 45 秒，期间照收广播帧、照占一个订阅队列。20/10 把僵尸连接收敛到~30s，对正常网络抖动仍然宽松（一次丢包不会误判断线）。
            ping_interval=20,
            ping_timeout=10,
        )
        self.connected: set[str] = set()
        #: 已收到全量基线的 sid。未就绪前不参与 ``state_changed_batch`` 广播：全量快照生成前的增量已包含在快照里，再以 delta 下发只会被前端丢弃并告警。
        self._baseline_ready: set[str] = set()
        #: 已完成订阅索引的 sid：空候选只回退「未索引」的基线连接，不再无差别全量。
        self._indexed_sids: set[str] = set()
        #: 订阅索引：域 / 钉选 → sid，广播时先收窄候选再做精确过滤。
        self._sub_domain_sids: dict[str, set[str]] = {}
        self._sub_wildcard_sids: set[str] = set()
        self._sub_pinned_sids: dict[str, set[str]] = {}
        self._sid_sub_domains: dict[str, set[str] | None] = {}
        self._sid_pinned: dict[str, set[str]] = {}
        #: 订阅范围缓存：``(区域 ids, 设备 ids, 索引 generation) → 实体集合``。
        #: 使用 OrderedDict 做单条 LRU 淘汰；generation 变化时只清掉旧 generation 的条目，绝不整表清空。
        self._scope_cache: OrderedDict[tuple[tuple[str, ...], tuple[str, ...], int], set[str]] = OrderedDict()
        self._scope_cache_generation: int | None = None
        self._scope_cache_limit = 256
        #: 会话镜像（sid → session dict）。
        self._sessions: dict[str, dict[str, Any]] = {}
        #: 已就背压发过 ``resync_suggested`` 的 sid。背压期间每个变更都发一条只会往engineio 的无界写队列里继续灌水，形成正反馈；同一轮背压内只提示一次，待该连接恢复正常（不再背压）后清除，下次真正背压时再提示。
        self._resync_pending: set[str] = set()
        #: 单连接写队列背压帧上限（env 可调）。超过该值的连接不再收状态批量推送。
        self._backpressure_frames = resolve_ws_push_backpressure_frames()
        #: 每连接因背压被丢弃的批次计数（随断连清理，避免字典随历史 sid 无限增长）。
        self._backpressure_drops: dict[str, int] = {}
        #: 全局背压丢弃计数，供状态接口/日志快速观测。
        self._backpressure_drop_total = 0
        #: 正在握手（``_on_connect`` 尚未返回）的 sid。``connect``/``disconnect`` 各自跑在独立 task 里，客户端「连上就断」时断连清理可能先于登记跑完；这些集合用来识别这种交错，避免死 sid 被重新登记后永久参与广播。
        self._connecting: set[str] = set()
        #: 握手期间收到断连的 sid（tombstone，只存活到该次 ``_on_connect`` 收尾）。
        self._closed_sids: set[str] = set()
        #: 广播分桶的一次性房间序号（同可见集的连接共用一个临时房间，只序列化一次）。
        self._batch_room_seq = 0
        #: 授权终态监听器只注册一次。注册时机只能是首次 connect：__init__ 跑在 lifespan之前，那时 app.state.license_service 还不存在。
        self._license_listener_registered = False
        #: 监听器可能在任意线程被调用，跨线程调度协程需要事件循环句柄。
        self._loop: asyncio.AbstractEventLoop | None = None
        self.state_store: StateStore = StateStore()
        self._state_cfg_at = 0.0
        self._ws_cfg_cache: Any | None = None
        self._ws_cfg_at = 0.0
        self._register_handlers()

    # CORS
    @staticmethod
    def _is_origin_allowed(origin: str | None, environ: dict | None = None) -> bool:
        if not origin:
            return True
        from ..platform.security.cookies import is_origin_allowed, resolve_allowed_origins

        try:
            if is_origin_allowed(origin, resolve_allowed_origins()):
                return True
        except Exception as error:
            # 这个 callable 由 engineio 在**每次响应**的 CORS 头阶段调用，且位于它的try/except 之外（见 platform/http/socketio_transport.py 的同源说明）：这里抛任何异常都会把一次来源判定失败升级成整条 socket.io 通道的 500。判定不出来就按「不受理」，同源兜底在下面继续，权限面只收紧不放宽。
            logger.warning("Socket.IO 来源白名单判定失败，按未授权处理：%r", error)
        # 同源兜底：握手一定带 Origin，而请求的 Host 就是浏览器此刻真正在访问的地址。这条不能只靠白名单：`APP_BASE_URL` 在客户机那份 compose 里默认留空（客户用自己的域名 / 穿透域名访问时根本不知道该填什么），只认白名单会把公网域名的实时通道判成「Not an accepted origin」，表现为面板连上又掉、状态不刷新。
        host = str((environ or {}).get("HTTP_HOST") or "").strip()
        if not host:
            return False
        try:
            return (urlsplit(origin).netloc or "").casefold() == host.casefold()
        except ValueError:
            return False

    # 依赖读取（lifespan 之后才可用）
    @property
    def settings(self) -> Any:
        return self.app.state.settings

    def _ha_configured(self) -> bool:
        if getattr(self.app.state, "ha_configured", None) is not None:
            return bool(self.app.state.ha_configured)
        return bool(os.getenv("HA_URL", "").strip() or os.getenv("HA_BASE_URL", "").strip())

    def _ha_status_snapshot(self) -> HaStatusSnapshot:
        return {
            "connected": bool(getattr(self.app.state, "ha_connected", False)),
            "ha_version": getattr(self.app.state, "ha_version", None),
            "attempt": getattr(self.app.state, "ha_reconnect_attempt", None),
        }

    def _ws_config(self):
        """同步读 WS 推送配置（仅供非事件循环线程 / 测试）。热路径请用 ``_ws_config_async``。"""
        now = time.monotonic()
        cached = getattr(self, "_ws_cfg_cache", None)
        cached_at = getattr(self, "_ws_cfg_at", 0.0)
        if cached is not None and now - cached_at < 5.0:
            return cached
        database = self.app.state.database
        with database.session_factory() as session:
            cfg = load_ws_push_config(session)
        self._ws_cfg_cache = cfg
        self._ws_cfg_at = now
        return cfg

    async def _ws_config_async(self):
        now = time.monotonic()
        cached = getattr(self, "_ws_cfg_cache", None)
        cached_at = getattr(self, "_ws_cfg_at", 0.0)
        if cached is not None and now - cached_at < 5.0:
            return cached
        database = self.app.state.database

        def _load():
            with database.session_factory() as session:
                return load_ws_push_config(session)

        cfg = await asyncio.to_thread(_load)
        self._ws_cfg_cache = cfg
        self._ws_cfg_at = now
        return cfg

    def _state_config(self):
        database = self.app.state.database
        with database.session_factory() as session:
            return load_state_store_config(session)

    async def _state_config_async(self):
        database = self.app.state.database

        def _load():
            with database.session_factory() as session:
                return load_state_store_config(session)

        return await asyncio.to_thread(_load)

    def _apply_state_config(self) -> None:
        """同步热更新（仅非 async 热路径）。async 调用方请用 ``_apply_state_config_async``。"""
        now = time.monotonic()
        if now - self._state_cfg_at < 5.0:
            return
        self._state_cfg_at = now
        try:
            cfg = self._state_config()
        except Exception:
            logger.warning("读取 stateStore 配置失败，本次沿用上次配置", exc_info=True)
            return
        self.state_store.apply_config(
            max_recent_changes=cfg.max_recent_changes,
            stale_threshold_ms=cfg.stale_threshold_ms,
        )

    async def _apply_state_config_async(self) -> None:
        """把 ``stateStore`` 分区配置热更新到 L1 存储（5s TTL 缓存，避免每批都读库）。"""
        now = time.monotonic()
        if now - self._state_cfg_at < 5.0:
            return
        self._state_cfg_at = now
        try:
            cfg = await self._state_config_async()
        except Exception:
            logger.warning("读取 stateStore 配置失败，本次沿用上次配置", exc_info=True)
            return
        self.state_store.apply_config(
            max_recent_changes=cfg.max_recent_changes,
            stale_threshold_ms=cfg.stale_threshold_ms,
        )

    # 事件注册
    def _register_handlers(self) -> None:
        self.sio.on("connect", self._on_connect)
        self.sio.on("disconnect", self._on_disconnect)
        self.sio.on("update_subscription", self._on_update_subscription)
        self.sio.on("ha_sync_fe_latency", self._on_ha_sync_fe_latency)

    async def _on_ha_sync_fe_latency(self, sid: str, message: Any = None) -> dict[str, Any]:
        samples = message.get("samples") if isinstance(message, dict) else None
        accepted = record_ha_sync_fe_latency_samples(samples)
        return {"ok": True, "accepted": accepted}

    # 广播 API（供 HA connector / state pipeline / 领域事件调用）
    def client_count(self) -> int:
        """当前在线 Socket.IO 客户端数（对齐 Nest ``WsPushGateway.getClientCount``）。"""
        return len(self.connected)

    def _scope_entities_for(self, session: dict[str, Any]) -> set[str] | None:
        """解析该连接的「区域 / 设备」订阅范围（带缓存，按会话内容 + 索引版本失效）。

        缓存而不是每次广播重算：区域索引是注册表级别的大表，按实体逐个线性扫描会落在
        广播热路径上。缓存键用会话里声明的原值 + 索引 generation，客户端改变订阅或
        注册表重建时自然失效。
        """
        areas = session.get("areaIds")
        devices = session.get("deviceIds")
        if not areas and not devices:
            return None
        # ``entity_area`` 是启动期才挂到 ``app.state`` 的（lifespan 顺序 + 精简装配 / 测试替身都可能没有它），静态类型在这里拿不到真实类型，故按 ``Any`` 处理并**逐个校验实际用到的成员**：``callable`` 判方法、``isinstance`` 判返回集合。
        entity_area: Any = getattr(self.app.state, "entity_area", None)
        resolver = getattr(entity_area, "resolve_scope_entities", None)
        if not callable(resolver):
            # 注册表索引还没就绪：本轮不收窄（宁可多推，也不要漏推导致墙屏空白）。
            return None
        # 索引未加载时 resolver 会返回空集合 —— 但空集合的语义是「范围内确实没有实体」，与「索引还没建」必须区分。把前者缓存下来会让这个会话永久收不到任何推送，而且是按范围键共享的：一个早到连接会毒化所有同房间的客户端。
        readiness = getattr(entity_area, "is_ready", None)
        if readiness is not None and not bool(readiness):
            return None
        generation = int(getattr(entity_area, "generation", 0) or 0)
        scope_cache = self._scope_cache
        cache_generation = getattr(self, "_scope_cache_generation", None)
        if cache_generation != generation:
            # 按 generation 维度增量失效：只移除旧版本缓存键，保留新 generation 已写入的条目。
            stale_keys = [key for key in scope_cache if key[2] != generation]
            for key in stale_keys:
                scope_cache.pop(key, None)
            self._scope_cache_generation = generation
        cache_key = (tuple(areas or ()), tuple(devices or ()), generation)
        cached = scope_cache.get(cache_key)
        if cached is not None:
            if hasattr(scope_cache, "move_to_end"):
                scope_cache.move_to_end(cache_key)
            return cached
        try:
            raw_scope = resolver(areas, devices)
        except Exception:  # 解析失败按「不收窄」处理，但留痕
            logger.warning("解析区域/设备订阅范围失败，本轮按不收窄处理", exc_info=True)
            return None
        # 只接受集合（注册表索引的实现返回 ``set[str]``）。拿到别的形状就按「不收窄」处理：宁可不缓存，也不要把脏值写进共享缓存让后续连接跟着错。
        if not isinstance(raw_scope, (set, frozenset)):
            logger.warning(
                "区域/设备订阅范围返回了非集合值（%s），本轮按不收窄处理",
                type(raw_scope).__name__,
            )
            return None
        scope: set[str] = {str(item) for item in raw_scope}
        # 缓存上限：连接数 × 区域组合不会太多，但也不能无界。
        # 超限时只淘汰最旧的单条 LRU 记录，避免整表清空后所有连接同时重算。
        scope_cache_limit = int(getattr(self, "_scope_cache_limit", 256) or 256)
        while len(scope_cache) >= scope_cache_limit:
            if hasattr(scope_cache, "popitem"):
                try:
                    scope_cache.popitem(last=False)
                except TypeError:
                    scope_cache.popitem()
            else:
                oldest_key = next(iter(scope_cache), None)
                if oldest_key is None:
                    break
                scope_cache.pop(oldest_key, None)
        scope_cache[cache_key] = scope
        if hasattr(scope_cache, "move_to_end"):
            scope_cache.move_to_end(cache_key)
        return scope

    def _log_state_changes(self, event_log: Any, changes: list[dict[str, Any]]) -> None:
        """事件日志流水线：与 WS 广播共用同一批冷批变更（内存缓冲，不阻塞本协程）。

        删除事件不进事件日志：日志表按「状态样本」建模，``new_state=None`` 存不进也
        没有分析价值（实体没了，历史样本仍应留在日志里供回溯）。
        """
        loggable = [change for change in changes if not change.get("removed")]
        if not loggable:
            return
        try:
            event_log.handle_state_change_batch({"changes": loggable})
        except Exception:  # 事件日志批量落库失败不能带塌 WS 广播
            logger.warning(
                "事件日志批量落库失败（本批 %d 条状态变更未入事件日志，WS 广播继续）",
                len(loggable),
                exc_info=True,
            )

    async def broadcast_state_changed_batch(self, changes: list[dict[str, Any]]) -> None:
        if not changes:
            return
        event_log = getattr(self.app.state, "event_log", None)
        # 没有已完成基线的连接：一个帧都不会发，但历史照写（事件列表是产品功能，与「当前有没有人看」无关）。提前返回省掉整批 delta 计算与时间戳注入。
        if not self._baseline_ready:
            self._log_state_changes_if_present(event_log, changes)
            return
        started = time.monotonic()
        ws_cfg = await self._ws_config_async()
        await self._apply_state_config_async()
        critical = set(ws_cfg.critical_domains)
        # 先算候选再构 payload：没有任何连接关心这批变更时，delta 计算与 `_pipelineTs`注入都是白做。候选为空是常态（例如只订阅了别的域的墙板 + 没有钉选）。
        candidates = self._candidate_sids_for_changes(changes, critical)
        if not candidates:
            self._log_state_changes_if_present(event_log, changes)
            return
        payloads = [to_ws_state_change_payload(change) for change in changes]
        # 出站时刻（epoch ms）：前端据此对齐「后端广播 → UI apply」这一段。之前 payloads 只读 event.pipeline_ts，而没有任何地方写入它，于是前端fe_e2e_apply 永远没有样本 —— 实时性无法回归，等于没有基线。
        emitted_at_ms = time.time() * 1000
        for payload in payloads:
            payload.setdefault("_pipelineTs", emitted_at_ms)
        timestamp = iso_now()
        # 可见性判定按用户缓存：同一账号可能有多个连接（多端/多标签），`is_entity_allowed` 会对每个 (连接 × 变更) 重算一次限制列表；这里按「限制列表指纹」复用同一批次内的判定结果。
        visibility_cache: dict[Any, dict[str, bool]] = {}
        # 先按域/钉选收窄候选，再对候选做精确可见性过滤（见 _baseline_ready 说明）。记录「可见的 payload 下标」而不是 payload 本身：多客户端往往看到完全相同的集合，按集合下标分桶后可以共享同一份列表、只序列化一次。
        deliveries = self._collect_deliveries(candidates, changes, critical, ws_cfg, visibility_cache)
        if deliveries:
            buckets: dict[tuple[tuple[int, ...], bool], list[str]] = {}
            for sid, indices, has_pinned in deliveries:
                buckets.setdefault((indices, has_pinned), []).append(sid)
            # 逐连接串行 await 会让一轮广播的耗时 = Σ 每个连接的写队列/背压耗时，慢连接会拖住其后所有连接（队头阻塞）。这里并发投递：每个连接仍只收到一条本批消息、批内顺序不变；整个 gather 结束后才返回，故跨批次顺序不变。
            bucket_items = list(buckets.items())

            async def emit_bucket(
                item: tuple[tuple[tuple[int, ...], bool], list[str]],
                _index: int,
            ) -> Any:
                (indices, has_pinned), bucket_sids = item
                return await self._emit_state_changes(
                    bucket_sids,
                    [payloads[index] for index in indices],
                    timestamp,
                    has_pinned,
                )

            results = await gather_map(bucket_items, emit_bucket, limit=16, return_exceptions=True)
            for ((_indices, _pinned), bucket_sids), result in zip(buckets.items(), results, strict=False):
                if isinstance(result, Exception):
                    # 单个连接发送失败（连接刚断、序列化异常等）不能让整轮广播中断，否则后面所有订阅者都会漏掉这一批变更。
                    logger.warning("推送状态变更失败 sids=%s", bucket_sids, exc_info=result)
        record_ha_sync_latency("ws_emit", (time.monotonic() - started) * 1000)
        # 事件日志放在广播**之后**。
        self._log_state_changes_if_present(event_log, changes)

    def _log_state_changes_if_present(self, event_log: Any, changes: list[dict[str, Any]]) -> None:
        """事件日志是旁路：没装配（测试 / 精简部署）时什么都不做。"""
        if event_log is not None:
            self._log_state_changes(event_log, changes)

    def _collect_deliveries(
        self,
        candidates: set[str],
        changes: list[dict[str, Any]],
        critical: set[str],
        ws_cfg: Any,
        visibility_cache: dict[Any, dict[str, bool]],
    ) -> list[tuple[str, tuple[int, ...], bool]]:
        """逐连接算出「本批谁可见」，返回 ``(sid, 可见下标元组, 是否含钉选)``。

        下标而不是 payload：多客户端往往看到完全相同的集合，按集合分桶后可以共享
        同一份列表、只序列化一次。
        """
        deliveries: list[tuple[str, tuple[int, ...], bool]] = []
        for sid in candidates:
            visible_indices, has_pinned = self._visible_indices_for(sid, changes, critical, ws_cfg, visibility_cache)
            if visible_indices:
                deliveries.append((sid, tuple(visible_indices), has_pinned))
        return deliveries

    def _visible_indices_for(
        self,
        sid: str,
        changes: list[dict[str, Any]],
        critical: set[str],
        ws_cfg: Any,
        visibility_cache: dict[Any, dict[str, bool]],
    ) -> tuple[list[int], bool]:
        """某个连接在本批可见的 payload 下标，以及是否含钉选。"""
        session = self._session_for(sid)
        user = session.get("user") or {}
        subscribed = as_set(session.get("subscribedDomains"))
        pinned = as_set(session.get("pinnedEntityIds"), require_dot=True)
        scope_entities = self._scope_entities_for(session)
        # 快路径：无实体限制、无区域范围、不限域 —— 整批都可见。这是墙屏的默认形态（`subscribeDomains` 为空即「全收」），占安装里的大多数；跳过逐条判定能把这类连接的扇出成本从「变更条数 × 3 次函数调用」压到一次列表构造。
        if scope_entities is None and subscribed is None and _restriction_key(user) is None:
            if not pinned:
                return list(range(len(changes))), False
            changed_ids = [str(change.get("entity_id") or "") for change in changes]
            has_pinned = any(entity_id in pinned for entity_id in changed_ids)
            return list(range(len(changes))), has_pinned
        visible_indices: list[int] = []
        has_pinned = False
        # 第二道快路径：订阅了具体域（仪表盘默认发 ~30 个域）但本批**全部落在**订阅集合或关键域里 —— 逐条判定只会重复同样的结论。用一次集合运算替代 E 次函数调用，这是墙屏最常见的形态，此前却因为 ``subscribed is not None`` 一直走慢路径。
        if scope_entities is None and _restriction_key(user) is None and pinned is None and subscribed:
            critical = set(critical) if not isinstance(critical, set) else critical
            covered = subscribed | critical
            batch_domains = {get_entity_domain(str(change.get("entity_id") or "")) for change in changes}
            if batch_domains <= covered:
                return list(range(len(changes))), False
        user_cache = visibility_cache_for(visibility_cache, user)
        for index, change in enumerate(changes):
            entity_id = change["entity_id"]
            allowed = user_cache.get(entity_id)
            if allowed is None:
                allowed = entity_visible(user, entity_id)
                user_cache[entity_id] = allowed
            if not allowed:
                continue
            if not is_entity_visible_to_client(
                entity_id,
                subscribed,
                pinned,
                critical,
                ws_cfg.cold_entity_on_demand,
                scope_entities,
            ):
                continue
            visible_indices.append(index)
            if pinned is not None and entity_id in pinned:
                has_pinned = True
        return visible_indices, has_pinned

    async def _emit_pinned_under_backpressure(
        self,
        sid: str,
        visible: list[dict[str, Any]],
        timestamp: str,
    ) -> None:
        """背压时只强制推送该连接的钉选子集，避免整批灌爆慢墙板写队列。"""
        session = self._session_for(sid)
        pinned = as_set(session.get("pinnedEntityIds"), require_dot=True) or set()
        pinned_changes = [change for change in visible if change.get("entity_id") in pinned]
        if not pinned_changes:
            return
        await self.sio.emit(
            "state_changed_batch",
            {
                "type": "state_changed_batch",
                "changes": pinned_changes,
                "count": len(pinned_changes),
                "timestamp": timestamp,
            },
            to=sid,
        )

    async def _suggest_resync_under_backpressure(self, sid: str, *, has_pinned: bool) -> None:
        dropped = self._note_backpressure_drop(sid)
        if sid in self._resync_pending:
            return
        self._resync_pending.add(sid)
        logger.debug(
            "WS 背压丢弃状态批次 sid=%s dropped=%s limit=%s pinned=%s",
            sid,
            dropped,
            self._backpressure_frames,
            has_pinned,
        )
        await self.sio.emit("resync_suggested", resync_suggested_payload(), to=sid)

    async def _emit_batch_to_ready(self, ready: list[str], batch: dict[str, Any]) -> None:
        if not ready:
            return
        if len(ready) == 1:
            await self.sio.emit("state_changed_batch", batch, to=ready[0])
            return
        room = self._next_batch_room()
        joined: list[str] = []
        # 直调 manager 的同步原语：`sio.enter_room/leave_room` 是协程，且内部每次都会走一遍 logger.info（server logger 关掉了，但调用开销仍在）。
        manager = self.sio.manager
        try:
            for sid in ready:
                try:
                    manager.basic_enter_room(sid, "/", room)
                except (KeyError, ValueError):  # fmt: skip
                    # 期间断开的连接：跳过即可，不能让整桶推送失败。
                    continue
                joined.append(sid)
            if joined:
                await self.sio.emit("state_changed_batch", batch, to=room)
        finally:
            for sid in joined:
                try:
                    manager.basic_leave_room(sid, "/", room)
                except (KeyError, ValueError):  # fmt: skip
                    continue

    async def _emit_state_changes(
        self,
        sids: list[str],
        visible: list[dict[str, Any]],
        timestamp: str,
        has_pinned: bool,
    ) -> None:
        """向一批可见集相同的连接推送同一批变更；背压连接单独降级。

        同桶连接共享同一份 payload：通过临时房间 ``emit(to=room)`` 让 socket.io 只
        序列化一次（逐连接 emit 会重复 ``json.dumps`` 同一份大 batch）。
        """
        batch = {
            "type": "state_changed_batch",
            "changes": visible,
            "count": len(visible),
            "timestamp": timestamp,
        }
        ready: list[str] = []
        backpressured: list[str] = []
        for sid in sids:
            if not self._is_socket_backpressured(sid):
                self._resync_pending.discard(sid)
                ready.append(sid)
                continue
            backpressured.append(sid)

        async def handle_backpressure(sid: str, _index: int) -> None:
            # 背压时即使有钉选，也不得整批（含非钉选）绕过：只强制推送该连接的钉选子集，其余走 resync_suggested，避免慢墙板写队列被传感器洪水灌爆。
            if has_pinned:
                await self._emit_pinned_under_backpressure(sid, visible, timestamp)
            await self._suggest_resync_under_backpressure(sid, has_pinned=has_pinned)

        if backpressured:
            await gather_map(backpressured, handle_backpressure, limit=16, return_exceptions=True)
        await self._emit_batch_to_ready(ready, batch)

    def _note_backpressure_drop(self, sid: str) -> int:
        """记录某连接因背压被丢弃的一个状态批次，返回该连接累计丢弃数。"""
        dropped = self._backpressure_drops.get(sid, 0) + 1
        self._backpressure_drops[sid] = dropped
        self._backpressure_drop_total += 1
        return dropped


    def _next_batch_room(self) -> str:
        """生成一次性的广播桶房间名（带自增序号，避免并发广播撞名）。"""
        self._batch_room_seq += 1
        return f"__state_batch:{self._batch_room_seq}"

    def _is_socket_backpressured(self, sid: str) -> bool:
        """客户端写缓冲背压检测（对齐 Nest ``isSocketBackpressured``，fail-open）。

        仅对已升级为 websocket 的传输生效；拿不到内部写缓冲返回 False（绝不误报）。

        ``sid`` 是 **socket.io** 的 sid，而 ``eio.sockets`` 以 **engine.io** 的 sid 为键
        （两者在连接时各自生成、互不相同）。直接 ``eio.sockets.get(sid)`` 永远返回
        ``None``，于是背压检测长期失效、慢客户端把无界写队列堆到 OOM —— 所以先做一次
        sid 映射，映射不到才放弃。
        """
        eio_socket = None
        try:
            eio = getattr(self.sio, "eio", None)
            sockets = getattr(eio, "sockets", None)
            if isinstance(sockets, dict):
                eio_sid = None
                manager = getattr(self.sio, "manager", None)
                resolver = getattr(manager, "eio_sid_from_sid", None)
                if callable(resolver):
                    try:
                        eio_sid = resolver(sid, "/")
                    except Exception:
                        logger.debug("engine.io sid 映射失败", exc_info=True)
                # 兜底：部分实现（或测试替身）直接用同一个 sid 建表。
                for candidate in (eio_sid, sid):
                    if candidate and candidate in sockets:
                        eio_socket = sockets[candidate]
                        break
        except Exception:
            logger.debug("_is_socket_backpressured 忽略异常", exc_info=True)
            return False
        if eio_socket is None:
            return False
        # 注意：**不能**在 ``upgraded`` 为假时直接放行。前端是 polling 优先（弱网 / 移动端首连），那一阶段写队列同样会被撑大；此前这里 return False等于给「连接建立期」开了个无保护的窗口。
        queue = getattr(eio_socket, "queue", None)
        size = getattr(queue, "qsize", None)
        if callable(size):
            try:
                pending = size()
            except Exception:
                logger.debug("_is_socket_backpressured 忽略异常", exc_info=True)
                return False
            # ``getattr`` 拿到的是 ``object``，先收窄再与阈值比较，避免误把非数值当 0/大数。
            return isinstance(pending, int) and pending > self._backpressure_frames
        transport = getattr(eio_socket, "transport", None)
        buffer = getattr(transport, "write_buffer", None)
        if isinstance(buffer, list):
            return len(buffer) > self._backpressure_frames
        # polling 传输的 write_buffer 是 bytes：积压量按帧数算不出来，退化成按字节。
        if isinstance(buffer, (bytes, bytearray)):
            return len(buffer) > self._backpressure_frames * 1024
        return False


def create_realtime_gateway(app: Any) -> RealtimeGateway:
    return RealtimeGateway(app)


_ = _SERVER_TOKEN
