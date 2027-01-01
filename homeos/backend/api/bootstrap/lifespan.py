"""应用 lifespan：服务装配与停机清理。"""

from __future__ import annotations

import asyncio
import logging
import time
from collections.abc import Awaitable, Callable
from contextlib import AsyncExitStack, asynccontextmanager
from typing import TYPE_CHECKING, Any

from fastapi import FastAPI

from . import studio3d_plane
from .state_pipeline import (
    make_energy_attrs_provider,
    make_energy_bindings_provider,
    make_energy_circuit_provider,
    make_energy_primary_provider,
)
from ..config import Settings

if TYPE_CHECKING:
    from ..modules.agent.runtime.service import AgentService

from .state_pipeline import (
    record_lifecycle_failure,
    shutdown_all,
)
from ..modules.automation.home_mode.service import HomeModeService
from ..modules.backup import AutoBackupService, ServerBackupService
from ..modules.backup.business_backup import BackupCoordinator, recover_interrupted_restore
from ..modules.backup.retention.service import DatabaseRetentionService
from ..modules.devices.commands.command_proxy import CommandProxyService
from ..modules.earthquake import (
    EarthquakeCatalogNotifyService,
    EarthquakeService,
    EewLeaderService,
    EewPollService,
)
from ..modules.energy.event_log_service import EventLogService
from ..modules.entities.entity_state.entity_area import EntityAreaEnrichmentService, warm_area_index
from ..modules.entities.entity_state.entity_sync_filter import HaEntitySyncFilterService
from ..modules.environment.weather import WeatherWatchService
from ..modules.home_assistant.ha.config.ha_config import load_active_ha_endpoints
from ..modules.home_assistant.ha.config.state_ingress_coalesce import StateIngressCoalesceService
from ..modules.home_assistant.ha.integration.service import HAConnectorService
from ..modules.license import LicenseService
from ..modules.license.process_lock import LicenseProcessLock
from ..modules.media.lifestyle import MediaSceneService
from ..modules.notifications.service import NotificationService
from ..modules.security.away_simulation import AwaySimulationService
from ..modules.security.bus import LocalEventBus
from ..modules.security.cooldown import NotificationCooldownService
from ..modules.security.frigate import FrigateService
from ..modules.security.hazard_drill import HazardDrillService
from ..modules.security.mmwave import MmWavePresenceService
from ..modules.security.panel import SecurityConfigProvider, SecurityPanelService
from ..modules.security.presence import PresenceService
from ..modules.security.service import SecurityService
from ..modules.settings.app_config import AppConfigBackupService, AppConfigService
from ..modules.settings.ui_config import UiConfigService
from ..modules.setup import SetupWizardService
from ..modules.system import DeviceHealthService, DeviceManagementService, SystemService
from ..modules.system.embed_proxy import EmbedProxyService
from ..modules.system.embed_proxy_util import embed_origin_problem
from ..modules.system.jobs import JobRegistryService
from ..modules.system.ops import ExternalApiService, MoviePilotProxyService
from ..modules.voice.awareness import AdvisorUsageService
from ..platform.database import schema
from ..platform.database.database import Database
from ..platform.database.log_database import LogDatabase
from ..platform.http.resource_publication import recover_resource_publications
from ..platform.runtime.config_events import subscribe as subscribe_config_updates
from ..platform.runtime.distributed_lock import DistributedLockService
from ..platform.runtime.log import configure_app_logging
from ..platform.runtime.observability import (
    EventLoopLagMonitor,
    configure_db_capacity,
    configure_slow_query_threshold,
)
from ..platform.runtime.runtime_logs import RuntimeLogBuffer, install_runtime_log_handler
from ..realtime.gateway import RealtimeGateway
from ..realtime.state_store import StateStore

logger = logging.getLogger("homeos.app")


from .lifespan_domains import (
    _build_agent_domain,
    _build_awareness_and_events,
    _build_business_monitors,
    _build_channels_and_notification,
    _build_home_mode,
    _build_weather_and_earthquake,
    _start_ha_and_license,
)
from .lifespan_runtime import (
    _endpoint_loader,
    _make_state_bus_handlers,
    _make_state_listener,
    _pending,
    _start_services,
)


class _StartupContext:

    app_settings: Settings
    version: str
    #: ORM 模型清单的提供者（组合根注入，见 ``create_lifespan``）。
    metadata_provider: Callable[[], Any]
    log_metadata_provider: Callable[[], Any]
    recovery_required: bool
    #: 贯穿整个运行期的进程锁（同一数据目录只允许一个 HomeOS 实例）。由 lifespan 在迁移**之前**获取、停机末尾释放；授权服务只借用不拥有。
    process_lock: LicenseProcessLock = _pending()
    app_config: AppConfigService = _pending()
    license_service: LicenseService = _pending()
    database_retention: DatabaseRetentionService = _pending()
    event_log_service: EventLogService = _pending()
    voice_rest_config: Callable[[], Awaitable[dict[str, Any]]] = _pending()
    gateway: RealtimeGateway = _pending()
    state_store: StateStore = _pending()
    ha_connector: HAConnectorService = _pending()
    ha_state_listener: Callable[[str, Any], Awaitable[None]] = _pending()
    security_bus: LocalEventBus = _pending()
    state_ingress_coalesce: StateIngressCoalesceService = _pending()
    security_config: SecurityConfigProvider = _pending()
    cooldown: NotificationCooldownService = _pending()
    mmwave: MmWavePresenceService = _pending()
    presence: PresenceService = _pending()
    security_service: SecurityService = _pending()
    away_sim: AwaySimulationService = _pending()
    security_panel: SecurityPanelService = _pending()
    frigate: FrigateService = _pending()
    hazard_drill: HazardDrillService = _pending()
    ui_config: UiConfigService = _pending()
    external_api: ExternalApiService = _pending()
    auto_backup: AutoBackupService = _pending()
    #: 启动前的备份包校验结论（``{"state": "ok"|"failed"|"empty", ...}``）。不阻断启动，只供日志与系统诊断读取。
    backup_verification: dict[str, Any] = _pending()
    #: 全局日志「延迟写入」队列的退出栈。作用域是**整个 lifespan**（而不是某个服务），因为退出时它要 ``await queue.join()`` 把队列排空；放在某个服务的 stop() 里会把「还没跑完的写任务」留在已关闭的写线程之后。
    log_deferred_stack: AsyncExitStack = _pending()
    home_mode: HomeModeService = _pending()
    agent_service: AgentService = _pending()
    notification: NotificationService = _pending()
    advisor_usage: AdvisorUsageService = _pending()
    weather_watch: WeatherWatchService = _pending()
    eew_leader: EewLeaderService = _pending()
    earthquake: EarthquakeService = _pending()
    eew_poll: EewPollService = _pending()
    catalog_notify: EarthquakeCatalogNotifyService = _pending()

    def __init__(
        self,
        app_settings: Settings,
        version: str,
        *,
        metadata_provider: Callable[[], Any],
        log_metadata_provider: Callable[[], Any],
    ) -> None:
        self.app_settings = app_settings
        self.version = version
        #: ORM 模型清单的提供者（组合根注入；本模块不 import 域层表定义）。
        self.metadata_provider = metadata_provider
        self.log_metadata_provider = log_metadata_provider
        self.recovery_required = False


def _make_voice_rest_config(app: FastAPI) -> Callable[[], Awaitable[dict[str, Any]]]:
    """构造 HA Assist 所需的 ``{haUrl, token}`` 取数回调。"""

    async def _voice_rest_config() -> dict[str, Any]:
        """取连接器活跃端点，避免内网不可达时打错地址。"""

        def _load() -> dict[str, Any]:
            with app.state.database.session_factory() as session:
                endpoints_now = load_active_ha_endpoints(session, cipher=app.state.studio_ha.cipher)
            return {"haUrl": endpoints_now.ha_url_primary, "token": endpoints_now.token}

        return await asyncio.to_thread(_load)

    return _voice_rest_config


async def _prepare_database_schema(app: FastAPI, startup: _StartupContext) -> None:
    """启动第零阶段：数据目录 / 中断还原回滚 / 建库与迁移。

    单独成 phase 有两个目的：``startup_phases`` 里能把「建库 + 迁移」的耗时与
    后面的服务装配分开看；并让这段纯同步 IO 走线程池，不再阻塞事件循环。
    """
    # 草稿引用索引回填规则由领域模块维护；platform 迁移通过注册点调用，避免反向依赖 domains。
    from ..modules.studio.studio3d.draft_refs import register_draft_ref_extractor

    register_draft_ref_extractor()
    app_settings = startup.app_settings
    app_settings.data_dir.mkdir(parents=True, exist_ok=True)
    # 必须早于建库：先回滚中断的还原，避免在半还原的结构上继续建表。
    startup.recovery_required = await asyncio.to_thread(recover_interrupted_restore, app_settings)
    # 目录级发布（导图 / 用户素材）的崩溃收尾：改名死在两次 os.replace 之间时，日志文件还在磁盘上。必须早于建库（数据库可能引用这些目录）与素材目录扫描。
    await asyncio.to_thread(recover_resource_publications, app_settings)
    await asyncio.to_thread(
        schema.prepare_schema,
        app_settings,
        metadata=startup.metadata_provider(),
        log_metadata=startup.log_metadata_provider(),
    )


async def _init_core_services(app: FastAPI, startup: _StartupContext) -> None:
    """启动第一阶段：数据库 / 日志 / 作业 / 授权 / 保留 / 事件日志。"""
    app_settings = startup.app_settings
    app.state.database = Database(app_settings.database_url)
    # 日志/观测量库（独立 WAL 与 checkpoint），必须在任何写 event_logs 的服务之前建好。
    app.state.log_database = LogDatabase(app_settings.log_database_url)
    # 容量指标：只对文件型 SQLite 有意义（内存库/Postgres 不登记）。
    try:
        configure_db_capacity(
            main=str(app_settings.database_path),
            logs=str(app_settings.log_database_path),
        )
    except Exception:  # pragma: no cover - 指标登记失败不应阻断启动
        logger.debug("数据库容量指标登记失败，已跳过", exc_info=True)
    configure_slow_query_threshold(app_settings.slow_db_query_ms)
    app.state.settings = app_settings
    from types import SimpleNamespace

    from ..modules.home_assistant.routers.media_stream import reset_media_runtime

    app.state.media_runtime = SimpleNamespace(reset_async=reset_media_runtime)
    app.state.version = startup.version
    app.state.started_at = time.monotonic()
    app.state.db_probe = None  # (at, ok)

    # 运行日志环形缓冲：镜像 homeos 日志树，供 /system/runtime-logs 查询
    configure_app_logging()
    app.state.runtime_logs = RuntimeLogBuffer()
    install_runtime_log_handler(app.state.runtime_logs)

    # 调度作业注册中心：/system/jobs 诊断面板数据源
    app.state.jobs = JobRegistryService()

    # 应用配置（运行参数）：内存缓存 + DB 持久化 + 脱敏 + 审计
    app_config = AppConfigService(app.state.database.session_factory)
    app_config.start()
    # 能源绑定的实体角色（累计电量 vs 瞬时功率）只能在服务端拦：前端向导之外还有设置页 / API / 配置文件多条写入路径。
    app_config.set_energy_attrs_provider(make_energy_attrs_provider(lambda: startup.state_store))
    app.state.app_config = app_config
    app.state.app_config_backup = AppConfigBackupService(app_config)
    startup.app_config = app_config

    # 授权服务：构造期即做公钥自检，指纹不符直接启动失败。进程锁由 lifespan 传入（它已持有），因此本服务不负责释放它。
    license_service = LicenseService(
        app_settings, app.state.database, transport=None, process_lock=startup.process_lock
    )
    app.state.license = license_service
    app.state.license_service = license_service
    startup.license_service = license_service

    # 3D Studio 后端平面：必须早于下方 HA 块，以把 ``app.state.ha_connector``指向 3D HA 连接器本身。
    await studio3d_plane.install(app, app_settings, app.state.database)

    def _active_ha_base_url() -> str:
        with app.state.database.session_factory() as session:
            endpoints = load_active_ha_endpoints(session, cipher=app.state.studio_ha.cipher)
        return endpoints.ha_url_primary or ""

    app.state.ha_base_url_resolver = _active_ha_base_url

    # 全局日志的延迟写入队列：中间件摘要、慢请求提示、长连接状态这些热路径只入队，落盘由单个 asyncio 任务顺序执行 —— 日志文件贴着容量上限、prune 持锁重写时，事件循环不再被写盘卡住。
    log_deferred_stack = AsyncExitStack()
    await log_deferred_stack.enter_async_context(app.state.global_log.deferred_writes())
    startup.log_deferred_stack = log_deferred_stack

    # 数据保留：策略面板 + 分批清理（首次延迟 + 周期调度在此接入）
    database_retention = DatabaseRetentionService(
        app.state.database.session_factory,
        app_config,
        jobs=app.state.jobs,
        log_session_factory=app.state.log_database.session_factory,
        # 装饰模型墓碑：`remove()` 只改名不删除，好让「删了但草稿还没保存」的场景能给出可操作提示。但墓碑既不计入配额也不出现在任何列表里，不回收就是无界增长（单模型最多 12 MiB），而设备常年不重启 —— 挂到保留清理的周期上。
        maintenance_hooks=(app.state.studio_models.purge_retired,),
    )
    # 内嵌独立源配置自洽性：配错不会抛异常，只会让内嵌页白屏（见 embed_origin_problem）。
    if app_settings.embed_origin:
        _embed_problem = embed_origin_problem(
            app_settings.embed_origin, app_settings.cookie_domain, app_settings.cookie_name
        )
        if _embed_problem:
            logger.warning("内嵌独立源配置有问题：%s", _embed_problem)
            app.state.global_log.append("warning", "系统后台", "配置", _embed_problem)

    database_retention.start()
    await database_retention.start_schedule()
    app.state.database_retention = database_retention
    startup.database_retention = database_retention
    # 基础设施：进程内互斥锁（保留清理 / 分区维护 / 遗忘检测等）
    distributed_lock = DistributedLockService()
    app.state.distributed_lock = distributed_lock
    database_retention.lock = distributed_lock
    # 事件日志：订阅 HA 冷批状态变更，内存缓冲后批量落库。能耗聚合只认「绑定的主电表」：HA 里同一块物理表常同时暴露日/月/年累计 +若干分路电量，全部聚合会把今日用电重复计费；没有绑定时才回退到全量识别。
    event_log_service = EventLogService(
        app.state.database,
        log_database=app.state.log_database,
        energy_primary_entities=make_energy_primary_provider(app_config),
        energy_bindings=make_energy_bindings_provider(app_config),
        energy_circuit_entities=make_energy_circuit_provider(app_config),
    )
    event_log_service.bind_loop(asyncio.get_running_loop())
    app.state.event_log = event_log_service
    startup.event_log_service = event_log_service
    # HA 端点解析 / 语音 REST 配置：供旁路消费者与 HA Assist 复用的取数回调。
    startup.voice_rest_config = _make_voice_rest_config(app)


def _install_realtime_state_pipeline(app: FastAPI, startup: _StartupContext) -> None:
    """装配实时网关 / 状态仓库 / HA 连接器 / 安防事件总线与入口合并。"""
    gateway = app.state.realtime
    startup.gateway = gateway
    state_store = gateway.state_store
    startup.state_store = state_store
    # 也挂到 app.state（路由/监测器按此位置取，startup 停机后不再可访问）。
    app.state.state_store = state_store
    # 实体同步过滤共享视图：由 HaConnector 在注册表加载后 configure。
    entity_sync_filter = HaEntitySyncFilterService()
    app.state.entity_sync_filter = entity_sync_filter

    # 单条 HA 连接：``ha_connector`` 与 ``studio_ha`` 是同一对象，业务与 3D 数据面共用。
    ha_connector = app.state.studio_ha
    startup.ha_connector = ha_connector
    ha_connector.attach_state_store(state_store)
    ha_state_listener = _make_state_listener(app, gateway, state_store)
    startup.ha_state_listener = ha_state_listener
    ha_connector.set_state_listener(ha_state_listener)
    app.state.ha_connector = ha_connector
    app.state.entity_area = EntityAreaEnrichmentService(
        ha_connector, state_store, session_factory=app.state.database.session_factory
    )
    # 区域索引必须尽早就绪：设备时序的写入路径不会等它，索引为空时 areaId / peerSnapshot会整列写空且不报错（实测 areaId 非空率 0.005%、peerSnapshot 全空 = 因果复盘失效）。
    warm_area_index(app.state.entity_area)
    ha_connector.attach_sync_filter(
        entity_sync_filter,
        lambda: bool((startup.app_config.get("haConnector") or {}).get("syncOnlyEnabledEntities", True)),
    )
    app.state.command_proxy = CommandProxyService(
        app.state.database.session_factory, ha_connector, getattr(app.state, "license_service", None)
    )

    # 安防域：事件总线 / 冷却 / 面板 / 在场 / Frigate / 离家模拟 / 演习
    security_bus = LocalEventBus()
    startup.security_bus = security_bus
    # 命令代理在总线之前构造；这里回填，离线队列丢命令时才能发 ``automation.dropped``。
    app.state.command_proxy.attach_event_bus(security_bus)
    # 回填事件总线：让 app_config 更新后广播 app.config.updated（各域热更新订阅依赖）
    startup.app_config.set_event_bus(security_bus)
    # HA 入口微窗口合并
    state_ingress_coalesce = StateIngressCoalesceService(
        app.state.database.session_factory,
        security_bus,
        entity_sync_filter,
    )
    state_ingress_coalesce.bind_loop(asyncio.get_running_loop())
    security_bus.on("app.config.updated", lambda _p=None: state_ingress_coalesce.invalidate_config())
    app.state.state_ingress_coalesce = state_ingress_coalesce
    startup.state_ingress_coalesce = state_ingress_coalesce
    # HA 连接器 / 实体区域补全：注册表变更与初始状态事件处理器
    ha_connector.attach_event_bus(security_bus)
    app.state.entity_area.attach_event_bus(security_bus)


async def _replay_offline_commands(app: FastAPI) -> None:
    """HA 重连后补发断连期间积压的幂等控制命令。

    补发失败**不能**让连接建立失败：HA 已经连上了，命令补发只是锦上添花，
    所以整体 try 包住；剩余条目会留到下一次重连。
    """
    command_proxy = getattr(app.state, "command_proxy", None)
    if command_proxy is None:
        return
    try:
        await command_proxy.replay_offline()
    except Exception:
        logger.warning("补发离线命令失败（不影响连接建立）", exc_info=True)


def _register_ha_event_handlers(app: FastAPI, startup: _StartupContext) -> None:
    """注册 HA 状态 / 连接事件处理器与连接器生命周期监听。"""
    gateway = startup.gateway
    state_store = startup.state_store
    security_bus = startup.security_bus

    # HA 状态 / 连接事件处理器
    async def _on_ha_connected(payload: Any) -> None:
        state_store.handle_ha_connected()
        data = payload if isinstance(payload, dict) else {}
        await _replay_offline_commands(app)
        await gateway.broadcast_ha_status("connected", ha_version=data.get("ha_version"))

    async def _on_ha_disconnected(_payload: Any = None) -> None:
        state_store.handle_ha_disconnected()
        await gateway.broadcast_ha_status("disconnected")
        await gateway.broadcast_entities_stale("ha_disconnected")

    async def _on_ha_reconnecting(payload: Any) -> None:
        data = payload if isinstance(payload, dict) else {}
        await gateway.broadcast_ha_status("reconnecting", attempt=data.get("attempt"))

    async def _on_ha_queue_dropped(payload: Any) -> None:
        """实时状态积压丢弃：广播给前端，触发重同步与乐观更新回滚。"""
        data = payload if isinstance(payload, dict) else {}
        await gateway.broadcast_ha_queue_dropped(data)

    state_handlers = _make_state_bus_handlers(app, gateway, state_store)
    for event, handler in {
        **state_handlers,
        "ha.connected": _on_ha_connected,
        "ha.disconnected": _on_ha_disconnected,
        "ha.reconnecting": _on_ha_reconnecting,
        "ha.queue_dropped": _on_ha_queue_dropped,
    }.items():
        security_bus.on(event, handler)

    # 连接器是唯一 HA 连接，其生命周期即 ``ha_connected`` 与 ha.connected / disconnected / reconnecting 的唯一事实源。必须晚于上面的处理器注册，事件发出时订阅方已在位。
    studio_connector = getattr(app.state, "studio_ha", None)
    if studio_connector is not None:

        async def _on_connector_connection(status: str, payload: dict[str, Any]) -> None:
            if status == "connected":
                app.state.ha_connected = True
                ha_version = payload.get("ha_version")
                if ha_version:
                    app.state.ha_version = ha_version
                await security_bus.emit("ha.connected", {"ha_version": app.state.ha_version})
            elif status == "disconnected":
                app.state.ha_connected = False
                await security_bus.emit("ha.disconnected", {})
            elif status == "reconnecting":
                app.state.ha_reconnect_attempt = payload.get("attempt")
                await security_bus.emit("ha.reconnecting", {"attempt": payload.get("attempt")})

        studio_connector.set_connection_listener(_on_connector_connection)

        # 全量快照与增量直接走状态监听；StateHub 只承载 3D 侧 watched 子集，供 /ws/runtime。
        studio_connector.set_state_listener(startup.ha_state_listener)


def _build_security_services(app: FastAPI, startup: _StartupContext) -> None:
    """构造安防域服务：配置提供者 / 冷却 / 毫米波 / 在场 / 面板 / Frigate / 离家 / 演习。"""
    security_bus = startup.security_bus

    security_config = SecurityConfigProvider(app.state.database.session_factory)
    startup.security_config = security_config
    # 冷却持久化到 ``runtime_kv``：不带 session_factory 时进程重启会清空冷却，崩溃循环就会变成「每重启一次重发一轮告警」。
    cooldown = NotificationCooldownService(security_bus, app.state.database.session_factory)
    startup.cooldown = cooldown
    startup.database_retention.cooldown = cooldown
    mmwave = MmWavePresenceService(security_bus)
    startup.mmwave = mmwave
    presence = PresenceService(
        app.state.database.session_factory,
        security_bus,
        security_config.get,
        startup.state_store,
        mmwave,
        jobs=app.state.jobs,
    )
    startup.presence = presence
    security_service = SecurityService(app.state.database.session_factory, cipher=app.state.studio_ha.cipher)
    startup.security_service = security_service
    away_sim = AwaySimulationService(
        app.state.database.session_factory, startup.ha_connector, security_bus, security_config.get
    )
    startup.away_sim = away_sim
    security_panel = SecurityPanelService(
        app.state.database.session_factory,
        startup.ha_connector,
        security_bus,
        cooldown,
        security_config,
    )
    startup.security_panel = security_panel
    frigate = FrigateService(app.state.database.session_factory, security_bus, security_panel, security_config.get)
    startup.frigate = frigate
    hazard_drill = HazardDrillService(app.state.database.session_factory, security_bus, startup.ha_connector)
    startup.hazard_drill = hazard_drill

    app.state.security_bus = security_bus


async def _build_ui_and_system_services(app: FastAPI, startup: _StartupContext) -> None:
    """构造 UI 配置 / 系统 / 影音 / 运维 / 备份 / 首装向导等基础域。"""
    app_settings = startup.app_settings
    app_config = startup.app_config

    # UI 配置域：布局方案 / 终端绑定 / 静态资源
    ui_config = UiConfigService(
        app.state.database.session_factory,
        app_config,
        event_bus=startup.security_bus,
        ui_assets_root=app_settings.ui_assets_dir,
    )
    ui_config._static_assets.ensure_dirs()
    app.state.ui_config = ui_config
    startup.ui_config = ui_config

    # 系统域：版本 / 健康 / 网络信息 + 设备管理（僵尸绑定扫描与解绑）
    app.state.system_service = SystemService(app_settings, ui_config)
    app.state.device_health = DeviceHealthService(startup.state_store)
    app.state.device_management = DeviceManagementService(
        app.state.database.session_factory,
        startup.state_store,
        ui_config,
        startup.ha_connector,
        app.state.app_config,
    )
    # 设备画像：媒体 / 空调的 kind、别名与房间默认设备；Apple TV 应用唤起走命令通道。
    from ..modules.devices.device_profile import DeviceProfileService

    def _entity_registry_source() -> Any:
        """HA 实体注册表（Apple TV 遥控实体定位用）；连接器尚未就绪时返回空列表。"""
        connector = getattr(app.state, "studio_ha", None)
        fetch = getattr(connector, "fetch_entity_registry", None)
        return fetch() if callable(fetch) else []

    app.state.device_profiles = DeviceProfileService(
        app.state.database.session_factory,
        startup.state_store,
        app.state.command_proxy,
        entity_registry=_entity_registry_source,
    )
    # 状态事件驱动增量同步：设备改名 / 换类型 / 上线离线后画像自己跟上，不用等面板打开。
    app.state.device_profiles.bind_events(startup.security_bus)

    # 智能音箱域：配对授权 + 唤醒词网关 + 语音端「添加唤醒词」确认流。
    from ..modules.voice.voice_device import VoiceDeviceService, WakeWordGateway
    from ..modules.voice.voice_device.wake_word_flow import VoiceWakeWordFlow
    from ..modules.voice.voice_gateway import VoiceGatewayService

    voice_devices = VoiceDeviceService(app.state.database.session_factory)
    wake_word_gateway = WakeWordGateway(app_config)
    voice_gateway = VoiceGatewayService(app_settings.data_dir, app_config)
    app.state.voice_devices = voice_devices
    app.state.wake_word_gateway = wake_word_gateway
    app.state.voice_gateway = voice_gateway
    app.state.voice_wake_word_flow = VoiceWakeWordFlow(voice_devices, wake_word_gateway)
    app.state.voice_current_turns = {}

    # 媒体域：Music Assistant 点歌 + MoviePilot 入库轮询（通知服务后置注入）。
    from ..modules.media import ArrivalPoller, MediaService

    media_service = MediaService(app.state.database.session_factory, ui_config)
    app.state.media_service = media_service
    media_poller = ArrivalPoller(media_service)
    app.state.media_poller = media_poller
    media_poller.start()

    # 生活方式域：影音场景
    media_scene = MediaSceneService(startup.ha_connector, app_config)
    media_scene.start()
    app.state.media_scene = media_scene

    # 系统运维域：外部数据源（天气/日历）+ MoviePilot 透明代理 + 内嵌反代
    external_api = ExternalApiService(
        app_config,
        event_bus=startup.security_bus,
        jobs=app.state.jobs,
        state_store=startup.state_store,
    )
    external_api.start()
    app.state.external_api = external_api
    startup.external_api = external_api

    app.state.moviepilot_proxy = MoviePilotProxyService(ui_config, event_bus=startup.security_bus)
    app.state.embed_proxy = EmbedProxyService(ui_config, app_settings)

    # 备份与还原：统一全量备份（含数据库）/ 服务器备份文件 / 定时自动备份
    server_backup = ServerBackupService(app_settings)
    # 协调器先于自动备份作业构造：定时作业要能与手动恢复互斥（维护期跳过 + 共用一把锁）。
    business_backup = BackupCoordinator(app)
    auto_backup = AutoBackupService(app_config, server_backup, business_backup)
    app.state.server_backup = server_backup
    app.state.auto_backup = auto_backup
    # 启动前校验最新备份包（公告「强化启动前数据库自动备份校验」）。放在建库/迁移之前：这是「升级前那份备份到底还能不能恢复」的最后一次问询机会。
    from ..modules.backup.business_backup import verify_latest_archive

    try:
        verification = await asyncio.to_thread(verify_latest_archive, app_settings)
    except Exception as error:  # pragma: no cover - 校验自身失败不该拦住启动
        verification = {"state": "failed", "message": f"校验异常：{error}"}
    startup.backup_verification = verification
    app.state.backup_verification = verification
    if verification.get("state") == "ok":
        logger.info(
            "启动前备份校验通过：%s（%s 个条目）",
            verification.get("name"),
            verification.get("entries"),
        )
    elif verification.get("state") == "failed":
        logger.warning(
            "启动前备份校验未通过：%s（%s）。服务继续启动，但建议先在「备份与恢复」重新导出一份。",
            verification.get("name") or "-",
            verification.get("message"),
        )
    auto_backup.start()
    startup.auto_backup = auto_backup

    # 上次恢复中断时这里可能要复制/替换数据库并清理回退目录；放到线程池，避免启动阶段卡住事件循环（启动耗时与日志时间线都受影响）。
    await asyncio.to_thread(business_backup.cleanup_startup)
    if startup.recovery_required:
        business_backup.recovery_required = True
    app.state.business_backup = business_backup

    # 首装向导：进度 / 引导清单 / 绑定缺口 / 配置健康评分
    app.state.setup_wizard = SetupWizardService(
        app_config,
        app.state.database.session_factory,
        startup.ha_connector,
        startup.state_store,
    )


def _install_ha_reconnect_handlers(app: FastAPI, startup: _StartupContext) -> None:
    """布局 HA 配置变更 → 按指纹比对后重连 HA。"""
    ha_connector = startup.ha_connector
    boot_endpoints = _endpoint_loader(app)
    fingerprint_state = {
        "value": "|".join(
            [
                boot_endpoints.ha_url_primary,
                boot_endpoints.ha_url_fallback,
                boot_endpoints.token,
            ]
        )
    }

    async def _on_system_config_updated(_payload: Any = None) -> None:
        endpoints_now = _endpoint_loader(app)
        fingerprint = "|".join([endpoints_now.ha_url_primary, endpoints_now.ha_url_fallback, endpoints_now.token])
        if fingerprint == fingerprint_state["value"]:
            return
        fingerprint_state["value"] = fingerprint
        app.state.ha_configured = bool(endpoints_now.ha_url_primary and endpoints_now.token)
        if not app.state.ha_configured:
            return
        try:
            await ha_connector.stop()
            # HAConnectorService.start 是同步方法（不能 await）。
            ha_connector.start()
            logger.info("HA 连接配置变更，已按新地址重连")
        except Exception as exc:
            logger.warning("HA 重连失败：%s", exc)
            await record_lifecycle_failure(getattr(app.state, "global_log", None), "HA 连接器", f"HA 重连失败: {exc}")

    subscribe_config_updates(startup.security_bus, _on_system_config_updated)


def _publish_security_services(app: FastAPI, startup: _StartupContext) -> None:
    """把安防域服务挂到 ``app.state``，供冷路径副作用与运行时读取。"""
    app.state.security_config = startup.security_config
    app.state.security_cooldown = startup.cooldown
    app.state.mmwave = startup.mmwave
    app.state.presence = startup.presence
    app.state.security_service = startup.security_service
    app.state.away_sim = startup.away_sim
    app.state.frigate = startup.frigate
    app.state.hazard_drill = startup.hazard_drill
    app.state.security_panel = startup.security_panel


async def _start_security_services(app: FastAPI, startup: _StartupContext) -> None:
    """启动安防域需要异步首启的服务（四个服务互不读取对方的启动产物）。"""
    # 冷却与安防配置在启动期显式异步预载，运行期热路径不再同步读 SQLite。
    await startup.security_config.refresh_async(force=True)
    await startup.cooldown.preload()
    await _start_services(
        startup.security_panel.start(),
        startup.frigate.start(),
        startup.away_sim.start(),
        startup.presence.start(),
    )


@asynccontextmanager
async def _startup_phase(app: FastAPI, name: str):
    """记录一个顶层启动阶段的耗时；不改变阶段内的调用顺序与异常语义。"""
    started = time.perf_counter()
    try:
        yield
    finally:
        phases = getattr(app.state, "startup_phases", None)
        if phases is None:
            phases = []
            app.state.startup_phases = phases
        phases.append((name, round((time.perf_counter() - started) * 1000.0, 2)))


# 启动阶段在**给人看的摘要**里的中文名。英文原名仍然是 ``/metrics`` 的 ``phase`` 标签与``app.state.startup_phases`` 的内容（抓取端与面板按英文名对齐），这里只换展示形态。
_STARTUP_PHASE_LABELS: dict[str, str] = {
    "schema": "数据库结构",
    "core_services": "核心服务",
    "loop_lag_start": "事件环监控",
    "realtime_pipeline": "实时管道",
    "security_services_build": "安防装配",
    "ui_system_services": "界面与系统服务",
    "security_services_publish": "安防发布",
    "security_services_start": "安防启动",
    "home_mode": "家庭模式",
    "agent_domain": "智能管家",
    "channels_notification": "通道与通知",
    "awareness_events": "在场与事件",
    "weather_earthquake": "天气与地震",
    "ha_license": "HA与授权",
}

# 摘要里最多点名几个阶段：够看出「谁拖慢了启动」，又不至于把一行日志铺成表格。
_STARTUP_SUMMARY_TOP_N = 4
# 占比达到这个阈值的阶段才标百分比：给占 2% 的小项标占比只是噪音。
_STARTUP_SUMMARY_SHARE_FLOOR = 0.10


def _format_startup_phases(phases: list[tuple[str, float]], total_ms: float) -> str:
    """把阶段耗时压成一行中文摘要：按耗时降序、大头标占比、零碎项合并计数。

    ``[('schema', 835.02), ...]`` 是 ``repr`` 直接漏进日志的样子，扫一眼读不出「哪一步慢」。
    完整清单仍在 ``app.state.startup_phases``、``/metrics`` 与 DEBUG 日志里，
    因此这里可以放心只留摘要；未登记中文名的阶段回落到英文原名，新增阶段不会报错。
    """
    if not phases:
        return "无阶段耗时"
    ranked = sorted(phases, key=lambda item: item[1], reverse=True)
    head, rest = ranked[:_STARTUP_SUMMARY_TOP_N], ranked[_STARTUP_SUMMARY_TOP_N:]
    parts: list[str] = []
    for name, value in head:
        part = f"{_STARTUP_PHASE_LABELS.get(name, name)} {value:.1f} ms"
        share = value / total_ms if total_ms > 0 else 0.0
        if share >= _STARTUP_SUMMARY_SHARE_FLOOR:
            part += f"(占 {share:.1%})"
        parts.append(part)
    if rest:
        parts.append(f"其余 {len(rest)} 项合计 {sum(value for _, value in rest):.1f} ms")
    return f"共 {len(phases)} 个阶段,耗时降序:{' · '.join(parts)}"


async def _run_startup_phases(app: FastAPI, startup: _StartupContext, started: float) -> None:
    async with _startup_phase(app, "schema"):
        await _prepare_database_schema(app, startup)
    async with _startup_phase(app, "core_services"):
        await _init_core_services(app, startup)
    loop_lag = EventLoopLagMonitor()
    app.state.loop_lag = loop_lag
    async with _startup_phase(app, "loop_lag_start"):
        await loop_lag.start()
    async with _startup_phase(app, "realtime_pipeline"):
        _install_realtime_state_pipeline(app, startup)
        _register_ha_event_handlers(app, startup)
    async with _startup_phase(app, "security_services_build"):
        _build_security_services(app, startup)
    async with _startup_phase(app, "ui_system_services"):
        await _build_ui_and_system_services(app, startup)
    async with _startup_phase(app, "security_services_publish"):
        _install_ha_reconnect_handlers(app, startup)
        _publish_security_services(app, startup)
    async with _startup_phase(app, "security_services_start"):
        await _start_security_services(app, startup)
    async with _startup_phase(app, "home_mode"):
        await _build_home_mode(app, startup)
    async with _startup_phase(app, "agent_domain"):
        await _build_agent_domain(app, startup)
    async with _startup_phase(app, "channels_notification"):
        await _build_channels_and_notification(app, startup)
    async with _startup_phase(app, "awareness_events"):
        await _build_awareness_and_events(app, startup)
    async with _startup_phase(app, "business_monitors"):
        await _build_business_monitors(app, startup)
    async with _startup_phase(app, "weather_earthquake"):
        await _build_weather_and_earthquake(app, startup)
    async with _startup_phase(app, "ha_license"):
        await _start_ha_and_license(app, startup)
    app.state.startup_duration_ms = round((time.perf_counter() - started) * 1000.0, 2)
    startup_phases = app.state.startup_phases
    logger.info(
        "应用启动完成:%.1f ms | %s",
        app.state.startup_duration_ms,
        _format_startup_phases(startup_phases, app.state.startup_duration_ms),
    )
    # 摘要只点名最慢的几项；完整阶段表在 DEBUG（与 /metrics 的 phase 标签同名，便于对齐回归）。
    logger.debug("启动阶段原始耗时(ms):%s", startup_phases)


def create_lifespan(
    app_settings: Settings,
    version: str,
    *,
    metadata_provider: Callable[[], Any],
    log_metadata_provider: Callable[[], Any],
):
    """构造 FastAPI lifespan 上下文管理器。

    ``metadata_provider`` / ``log_metadata_provider`` 由 ``main.create_app`` 注入
    （指向 ``schema_assembly.py``）：本模块是 bootstrap 层，虽然可以依赖域层，但
    「模型清单」属于组合根的知识；写死在这里会让 ``lifespan`` 再次变成十五个潜在
    依赖的汇聚点，启动顺序也会更难看清。
    """

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        startup_started = time.perf_counter()
        app.state.startup_phases = []
        startup = _StartupContext(
            app_settings=app_settings,
            version=version,
            metadata_provider=metadata_provider,
            log_metadata_provider=log_metadata_provider,
        )
        # 进程锁必须在**迁移与装配之前**拿到：两个进程同时对同一个数据目录跑建表 /回滚中断的还原，损坏的是用户的真实数据，而不是「第二个实例启动失败」这么轻。顺序即约束：数据目录检查 → acquire → 装配与运行 → release。
        process_lock = LicenseProcessLock(app_settings.data_dir)
        process_lock.acquire()
        startup.process_lock = process_lock
        try:
            await _run_startup_phases(app, startup, startup_started)
            try:
                yield
            finally:
                await shutdown_all(app, startup)
        finally:
            # 放在最外层：启动阶段或停机中途抛异常，也不能把锁「带」到下一个人手里。
            process_lock.release()

    return lifespan
