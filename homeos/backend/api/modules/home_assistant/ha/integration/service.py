"""Home Assistant 连接器服务（宿主类：生命周期、监听器、通知分发）。"""

from __future__ import annotations

import asyncio
import inspect
import random
import time
from collections import (
    Counter,
    OrderedDict,
)
from contextvars import copy_context
from typing import Any

from sqlalchemy import select

from .control_pool import ControlCatalog, HAControlPool
from .cover_learning import CoverLearning, CoverWatches
from .cover_memory import CoverMemory
from .crypto import CredentialCipher
from .endpoints import HAEndpoint
from .homeos_facade import HomeOSFacadeMixin
from .http_pool import HAHttpClientPool
from .service_contract import HAConnectorHost
from .service_endpoint import HAEndpointMixin
from .service_live import HALiveMixin
from .service_registry import HARegistryMixin
from .service_retry import (
    _HA_TUNING_TTL_SECONDS,
    HISTORY_FETCH_CONCURRENCY,
    LOGGER,
)
from .service_sync import HASyncMixin
from .state_hub import StateHub, runtime_source_identity
from ....logs.global_log import (
    GlobalLogStore,
    event_context,
)
from ....settings.app_config.defaults import DEFAULT_APP_CONFIG
from .....config import Settings
from .....platform.database.database import Database
from .....platform.database.models import HAConnection
from .....platform.runtime.app_config import load_raw_config
from .....platform.runtime.concurrency import gather_map
from .....platform.runtime.observability import record_ha_counter


class HAConnectorService(
    HAEndpointMixin,
    HALiveMixin,
    HARegistryMixin,
    HASyncMixin,
    HAConnectorHost,
    HomeOSFacadeMixin,
):
    """HA 连接器：同步 / 实时事件 / 状态分发；各族实现见 ``service_*.py``。"""

    def __init__(
        self,
        settings: Settings,
        database: Database,
        event_log: GlobalLogStore | None = None,
    ) -> None:
        self.settings = settings
        self.database = database
        self.event_log = event_log
        self.cipher = CredentialCipher(settings.credential_key_path)
        self.cover_memory = CoverMemory(
            settings.data_dir / 'modules' / 'interaction3d' / 'cover-memory' / 'history.json',
            credential=lambda connection: self.cipher.decrypt(connection.encrypted_access_token),
            event_log=event_log,
        )
        self.state_hub = StateHub(observe=self._observe_states)
        self.cover_learning = CoverLearning(self)
        self.state_hub.cover_profile = self.cover_learning.summary
        self._runner = None
        #: 停/起/重启必须互斥：并发 stop 与 restart 会把子任务与连接池拆成两半。
        self._lifecycle_lock = asyncio.Lock()
        #: 设备控制请求的连接池（按连接隔离，见 HAControlPool）。
        self._control_pool = HAControlPool(self._control_configuration)
        #: 区域注册表 single-flight 锁：在实例初始化时一次创建，避免并发请求各自创建锁导致去重失效。
        self._area_registry_lock = asyncio.Lock()
        #: 连接代次/取数代次：换连接或重新建连后自增，用于丢弃过期的同步与控制准入。
        self._state_fetch_generation = 0
        #: 进行中的目录/状态抓取窗口，记录期间的实时事件变化（见 CatalogFetchChanges）。
        self._catalog_fetch_changes: dict[str, Any] = {}
        #: 控制目标的单飞注册表读取任务（按实体去重）。
        self._registry_reads: dict[tuple[str, str], asyncio.Task[Any]] = {}
        #: 读取类请求的共享 HTTP 池。
        self._http_pool = HAHttpClientPool()
        #: 重连抖动专用随机源（可注入测试断言）。
        self._jitter_random = random.Random()
        self._sync_lock = asyncio.Lock()
        #: 实时链路的后台周期对账任务（见 HASyncMixin.schedule_reconcile）。
        self._reconcile_task: asyncio.Task[Any] | None = None
        #: 最近一次全量同步的轻量基线，供 subscribe_entities 解码器抑制重连重复派发。
        self._live_seed: dict[str, tuple[str, float | None]] = {}
        #: 最近一次全量同步成功的单调时钟（秒）；重连时用于判定能否跳过全量。
        self._last_full_sync_at: float = 0.0
        #: ``_live_seed`` / ``_last_full_sync_at`` 属于哪条连接。
        self._live_seed_connection_id: str | None = None
        #: 压缩流解码器缺基线的待补实体。
        self._decoder_heal_pending: set[str] = set()
        #: 注册表事件队列（收包循环只入队，落库由独立 worker 成批完成）。
        self._registry_event_queue: asyncio.Queue[tuple[str, dict[str, Any]]] | None = None
        #: 读取类请求「单飞」的共享登记表：HAClient 每次 client_for 都是新实例，在途任务挂在实例上等于没有合并。
        self._states_snapshot_tasks: dict[str, asyncio.Task[Any]] = {}
        self._database_lock = asyncio.Lock()
        self._connected = False
        #: 当前连接的 HA 版本号（内存镜像，权威值在 ``HAConnection.ha_version``）。
        self.ha_version: str | None = None
        self._runtime_error = None
        #: 重连失败日志状态：本轮故障归类和上次提示时刻，用来把高频同一条失败压成一行。
        self._failure_kind: str | None = None
        self._failure_logged_at = 0.0
        self._offline_since: float | None = None
        #: 连接生命周期外发通道：homeos 侧据此维护 app.state.ha_connected 与 ha.* 事件。
        self._connection_listener: Any = None
        self._last_connection_status: str | None = None
        #: homeos 状态监听：StateHub 只承载 3D 侧 watched 子集，homeos 读模型与 socket.io 广播需要全部实体，所以两者分开走。
        self._state_listener: Any = None
        #: 上一次「状态外发失败」告警的时刻（单调时钟）：限流用，避免每个事件刷一行。
        self._notify_state_failed_at: float = 0.0
        self._known_entity_ids = set()
        self._incremental_flushed_at = { }
        self._persistent_entity_ids = set()
        self._runtime_entity_watch_counts = Counter()
        self._watch_lock = asyncio.Lock()
        self._registry_refresh_tasks = { }
        self._history_semaphore = asyncio.Semaphore(HISTORY_FETCH_CONCURRENCY)
        # 缓存用 OrderedDict 做 O(1) LRU：超限时用 `min(...)` 找最旧键是 O(n) 且持锁执行，而历史缓存上限 256、翻译缓存 32，清理一旦触发就会阻塞并发请求。
        self._history_cache: OrderedDict[tuple[str, str, int], tuple[float, list[dict[str, Any]]]] = OrderedDict()
        self._history_fetches: dict[tuple[str, str, int], asyncio.Task[list[dict[str, Any]]]] = {}
        self._history_cache_lock = asyncio.Lock()
        # 历史缓存的「代」：每次作废（停连 / 换连接）自增。进行中的查询带着发起时的代，回来发现代变了就只把结果交给调用方、不写回缓存 —— 否则一次换连接后旧连接的数据会重新灌进新缓存，图表显示上一台 HA 的历史。
        self._history_generation = 0
        self._translation_cache: OrderedDict[tuple[str, str, tuple[str, ...]], tuple[float, dict[str, str]]] = OrderedDict()
        self._translation_lock = asyncio.Lock()
        self._initial_sync_logged = False
        self._endpoint: HAEndpoint | None = None
        self._endpoint_signature: tuple | None = None
        self._endpoint_probed_at = 0.0
        self._endpoint_lock = asyncio.Lock()
        # haConnector / other 高级参数缓存（5s TTL），供重连退避、心跳、历史缓存读取。
        self._ha_tuning_cache: dict[str, Any] | None = None
        self._ha_tuning_at = 0.0

    # 窗帘姿态历史

    def _active_connection_row(self):
        """当前活跃连接行（读不到时返回 ``None``）。

        抽出来是因为「连接身份」与「姿态历史作用域」都要看同一行：两次独立查询会在
        切换连接的瞬间读到不同结果，导致身份与作用域错位（正是要修的残留问题）。
        """
        try:
            with self.database.session_factory() as database:
                return database.scalar(select(HAConnection).where(HAConnection.is_active.is_(True)))
        except Exception:
            return None


    def _observe_states(self, states) -> None:
        """``StateHub`` 的状态观察回调：把窗帘状态喂给姿态历史。

        传入 ``source`` 的是当前连接作用域，历史据此丢弃上一轮连接迟到的状态。
        """
        self.cover_memory.observe_states(states, source=self.state_hub.source_key)
        learning = getattr(self, 'cover_learning', None)
        if learning is None:
            return
        for state in states:
            if not isinstance(state, dict):
                continue
            entity_id = str(state.get('entityId') or '')
            if entity_id.startswith('cover.'):
                learning.feed(entity_id, state, None)
            elif entity_id in learning.watches.sensors:
                learning.device_report(entity_id, state)

    def configure_covers(self, watches: Any = None) -> CoverWatches:
        """登记需要学习行程时长的窗帘（可由目录元数据自动分类，或直接传 ``CoverWatches``）。"""
        resolved = watches if isinstance(watches, CoverWatches) else CoverWatches()
        if not isinstance(watches, CoverWatches) and watches is not None:
            resolved.classify(watches)
        try:
            with self.database.session_factory() as database:
                resolved.resolve(database)
        except Exception:
            LOGGER.debug("cover watches resolve failed", exc_info=True)
        self.cover_learning.configure(resolved)
        return resolved

    def configure_covers_from_projects(self) -> CoverWatches:
        """从全部仪表盘草稿中收集被引用的窗帘，用于行程学习白名单。

        上游的窗帘手表只跟随用户实际配置进仪表盘的实体；这里扫描每个项目的
        ``document_json``，让 ``CoverWatches.classify`` 识别 ``coverKind`` /
        方向反转 / 梦幻帘等元数据，再与当前 HA 目录交叉校验。
        """
        documents: list[Any] = []
        try:
            from sqlalchemy import select as sa_select

            from .....platform.database.models import ProjectDraft

            with self.database.session_factory() as database:
                rows = database.scalars(sa_select(ProjectDraft.document_json)).all()
            import json

            for raw in rows:
                try:
                    documents.append(json.loads(raw))
                except (TypeError, ValueError):
                    continue
        except Exception:
            LOGGER.debug("cover project document scan failed", exc_info=True)
        return self.configure_covers(documents)


    def _refresh_cover_times(self) -> None:
        """为当前登记的窗帘触发一次有界历史回填（后台单飞，失败静默）。"""
        learning = getattr(self, 'cover_learning', None)
        if learning is not None and learning.watches.covers and learning.eligible_any():
            learning.request(set(learning.watches.covers))

    async def refresh_cover_travel(self, entity_id: str) -> None:
        await self.state_hub.refresh_cover_travel(entity_id)

    def invalidate_entity(self, entity_id: str) -> None:
        learning = getattr(self, 'cover_learning', None)
        if learning is not None:
            learning.invalidate_entity(entity_id)

    def refresh_cover_memory_scope(self, connection: Any = None) -> str:
        """按指定（缺省为当前活跃）连接重新激活历史，并同步到 ``StateHub.source_key``。

        连上 HA 之后（以及换连接之后）必须调用：作用域变了就要换一份历史文件视图，
        否则新连接的墙屏会读到上一台机器的位置。
        """
        if connection is None:
            connection = self._active_connection_row()
        memory = self.cover_memory
        memory.activate(connection)
        self.state_hub.source_key = memory.scope
        try:
            self.configure_covers_from_projects()
        except Exception:
            LOGGER.debug("cover watches reconfigure failed", exc_info=True)
        # 同时刷新「面向浏览器的连接身份」。身份只由 base_url + 凭据指纹决定，因此同一台 HA 断连重连不会换身份（前端缓存继续有效），换 HA 才会换（旧页面失效）。
        base_url = str(getattr(connection, 'base_url', '') or '')
        identity = runtime_source_identity(connection)
        self.state_hub.set_runtime_online(bool(base_url), identity)
        return memory.scope

    # 高级参数（haConnector / other）

    def _ha_tuning(self) -> dict[str, Any]:
        """读取 haConnector / other 分区运行参数（缺省合并 DEFAULT_APP_CONFIG）。

        5s TTL 缓存，避免重连循环与每次历史查询都读库；读写失败一律回退默认值。
        """
        now = time.monotonic()
        if self._ha_tuning_cache is not None and now - self._ha_tuning_at < _HA_TUNING_TTL_SECONDS:
            return self._ha_tuning_cache
        connector = dict(DEFAULT_APP_CONFIG.get('haConnector') or {})
        other = dict(DEFAULT_APP_CONFIG.get('other') or {})
        try:
            with self.database.session_factory() as session:
                raw = load_raw_config(session)
            connector_raw = raw.get('haConnector')
            if isinstance(connector_raw, dict):
                connector.update(connector_raw)
            other_raw = raw.get('other')
            if isinstance(other_raw, dict):
                other.update(other_raw)
        except Exception:  # 本配置节缺失/格式坏则保留默认值，继续解析其余节
            pass
        cfg = {'haConnector': connector, 'other': other}
        self._ha_tuning_cache = cfg
        self._ha_tuning_at = now
        return cfg

    async def _log_event(
        self,
        level: str,
        category: str,
        message: str,
        *,
        details: str | None = None,
        context: dict[str, Any] | None = None,
    ) -> None:
        """把一条 HA 运行日志写进全局日志（异步：不占事件循环做写盘）。

        ``context`` 承载稳定事实（错误码 / 连接指纹 / 参数字段），与前端日志的分类词表
        对齐，供「关联日志」按同一请求 / 同一连接聚合。
        """
        if self.event_log is not None:
            await self.event_log.append_async(
                level, 'Home Assistant', category, message, details=details, context=context
            )

    @property

    def connected(self) -> bool:
        return self._connected

    @property
    def control_catalog(self) -> ControlCatalog | None:
        """当前控制准入使用的实体目录快照。"""
        return self._control_pool.catalog

    def _catalog_source(self, connection: HAConnection) -> str:
        """控制目录身份：与浏览器侧连接身份一致，换 HA 必然变化。"""
        identity = runtime_source_identity(connection)
        if identity:
            return identity
        return str(getattr(connection, 'id', '') or '')

    @property

    def runtime_error(self) -> str | None:
        return self._runtime_error

    @property

    def endpoint_kind(self) -> str | None:
        return self._endpoint.kind if self._endpoint is not None else None

    @property

    def active_base_url(self) -> str | None:
        return self._endpoint.base_url if self._endpoint is not None else None

    def start(self) -> None:
        if self._runner is not None and not self._runner.done():
            return
        # stop() 关过连接池（aclose 之后不可再用）：重启前换一个新的。
        if self._control_pool.closed:
            self._control_pool = HAControlPool(self._control_configuration)
        if self._http_pool.closed:
            self._http_pool = HAHttpClientPool()
        context = copy_context()
        context.run(event_context.set, { })
        self._runner = asyncio.create_task(self._run(), name = 'ha-connector', context = context)

    async def stop(self) -> None:
        """停掉主循环与所有子任务，等待它们真正结束。

        与 ``start`` / ``restart`` 共用一把生命周期锁：并发的 stop / restart 不能交错执行，
        否则会出现「新连接刚建好就被旧 stop 关掉连接池」这类竞态。
        """
        async with self._lifecycle_lock:
            await self._stop()

    async def _stop(self) -> None:
        """真正执行停机：先让连接池拒绝新租约，再收尾任务与主循环。

        顺序刻意固定：``invalidate`` 放在最前面 —— 之后新来的控制请求会立刻失败，
        而不是排在一个即将关闭的池后面干等。
        """
        pool = self._control_pool
        http_pool = self._http_pool
        pool.invalidate()
        http_pool.invalidate()
        try:
            await self._stop_tasks()
        finally:
            # 无论任务收尾是否正常，连接都必须关掉，字段也要复位。
            self._connected = False
            # 姿态历史写盘是 2 秒节流：关闭时先收尾在途任务并立即落盘，避免丢失最后一段行程与悬挂任务。
            await self.cover_memory.aclose()
            await pool.aclose()
            await http_pool.aclose()

    async def _stop_tasks(self) -> None:
        """取消并等待所有后台子任务与主循环。

        先取消子任务（防抖中的注册表刷新、进行中的历史查询、周期对账）再取消主循环，
        否则主循环退出后这些任务会变成没人回收的孤儿任务。
        """
        reconcile = self._reconcile_task
        self._reconcile_task = None
        if reconcile is not None:
            reconcile.cancel()
            await asyncio.gather(reconcile, return_exceptions = True)
        endpoint_probe = getattr(self, '_endpoint_probe_task', None)
        self._endpoint_probe_task = None
        if endpoint_probe is not None:
            endpoint_probe.cancel()
            await asyncio.gather(endpoint_probe, return_exceptions = True)
        registry_tasks = list(self._registry_refresh_tasks.values())
        self._registry_refresh_tasks.clear()
        for task in registry_tasks:
            task.cancel()
        if registry_tasks:
            # 实体多时去抖任务可能有上百个：有界收尾，避免停机瞬间同时恢复大量协程。
            await gather_map(registry_tasks, lambda task, _index: task, limit=16, return_exceptions=True)
        history_tasks = list(self._history_fetches.values())
        self._history_fetches.clear()
        # 先作废缓存再取消任务：在飞的查询即使没被取消干净，也会因「代」不符而不写回。
        async with self._history_cache_lock:
            self._history_generation += 1
            self._history_cache.clear()
        for task in history_tasks:
            task.cancel()
        if history_tasks:
            await gather_map(history_tasks, lambda task, _index: task, limit=16, return_exceptions=True)
        if self._runner is None:
            return
        self._runner.cancel()
        try:
            await self._runner
        except asyncio.CancelledError:
            # 主动取消，属预期路径。
            pass
        self._runner = None
        self._connected = False

    async def restart(self) -> None:
        async with self._lifecycle_lock:
            await self._stop()
            self._runtime_error = None
            self.invalidate_endpoint()
            self.start()

    def active_connection(self) -> HAConnection | None:
        with self.database.session_factory() as database:
            return database.scalar(select(HAConnection).where(HAConnection.is_active.is_(True)))

    async def _run_database(self, operation, *args, **kwargs):
        """串行化连接器的数据库操作，同时不阻塞异步服务循环。"""
        async with self._database_lock:
            return await asyncio.to_thread(operation, *args, **kwargs)

    def set_connection_listener(self, listener: Any) -> None:
        """注册连接生命周期监听（``listener(status, payload)``，可为同步或协程）。"""
        self._connection_listener = listener

    def set_state_listener(self, listener: Any) -> None:
        """注册状态监听（``listener(kind, payload)``）：``initial`` 收全量、``change`` 收增量。

        对齐原 homeos ``HaConnectorService`` 的同名契约：homeos 读模型
        （``StateStore``）的 ``set_all`` / ``apply_change``、``ha.initial_states`` /
        ``ha.state_changed.batch`` 事件总线与 socket.io 广播，全部由这条流驱动。
        """
        self._state_listener = listener

    async def _notify_state(self, kind: str, state_update: Any) -> None:
        """外发一次状态（失败不拖垮连接循环：状态外发是旁路，不是主链路）。

        但失败**必须**可见：这条链是「HA 事件 → L1 / StateHub / socket.io」的唯一出口，
        静默失败的表现是「界面显示已连接，状态再也不刷新」，而日志里只有 DEBUG。
        因此计数 + 每 60 秒一条 WARNING。
        """
        listener = self._state_listener
        if listener is None:
            return
        try:
            result = listener(kind, state_update)
            if inspect.isawaitable(result):
                await result
        except Exception as error:
            record_ha_counter('notify_state_failed')
            now = time.monotonic()
            if now - self._notify_state_failed_at >= 60.0:
                self._notify_state_failed_at = now
                LOGGER.warning(
                    'HA 状态外发失败（kind=%s）：%s；状态可能停在旧值，60s 内不再重复',
                    kind,
                    error,
                    exc_info=True,
                )
            else:
                LOGGER.debug('HA 状态外发失败: %s', kind, exc_info=True)


    async def _notify_connection(self, status: str, **extra: Any) -> None:
        """外发一次连接状态变化。

        连续相同的状态去重：重连风暴里每个失败周期都会走同一条路径，
        不去重会把前端横幅刷成高频重连提示。

        除了既有的生命周期监听器（socket.io 侧），这里还把状态推进 ``StateHub``：
        ``/ws/runtime``（3D 墙屏）订阅的是 StateHub，拿不到 socket.io 的 ``ha_status``，
        于是 HA 掉线时墙屏只会看到「数值再也不变」，无法区分「设备关着」与「中枢失联」。
        """
        # StateHub 推送不受去重影响：新连上的墙屏需要立刻拿到当前状态（见``_runtime_subscribe_and_stream`` 的快照）。它按事件类型走同一条队列。
        await self.state_hub.publish({
            'type': 'ha_status',
            'status': status,
            **{key: value for key, value in extra.items() if value is not None},
        })
        if status != "connected":
            self.state_hub.set_runtime_online(False)
        listener = self._connection_listener
        if status == 'reconnecting':
            record_ha_counter('reconnect')
        if listener is None or status == self._last_connection_status:
            return
        self._last_connection_status = status
        try:
            result = listener(status, extra)
            if inspect.isawaitable(result):
                await result
        except Exception:
            LOGGER.debug('HA 连接状态外发失败: %s', status, exc_info = True)
