"""应用 lifespan：服务装配与停机清理。"""

from __future__ import annotations

import logging
import os
from functools import partial
from typing import TYPE_CHECKING, Any, cast

from fastapi import FastAPI

from .state_pipeline import (
    build_agent_shared_state,
)

logger = logging.getLogger("homeos.app")

if TYPE_CHECKING:
    from .lifespan import _StartupContext

from .lifespan_runtime import _endpoint_loader, _reconcile_away_sim_with_panel, _start_services
from .state_pipeline import (
    record_lifecycle_failure,
)
from ..modules.automation.home_mode.service import HomeModeService
from ..modules.devices.client_power import ClientPowerService
from ..modules.earthquake import (
    EarthquakeCatalogNotifyService,
    EarthquakeGlobalService,
    EarthquakeService,
    EewLeaderService,
    EewPollService,
)
from ..modules.entities.entity_state.entity_references import EntityReferencesService
from ..modules.environment.weather import WeatherAutoLinkageService, WeatherWatchService
from ..modules.home_assistant.ha.config.ha_filters import AlertRuleWatchIndex, HaStateChangeRouter
from ..modules.license import features as feature_codes
from ..modules.license.client.discovery import StoreBaseUrlResolver
from ..modules.notifications.channels import (
    ChannelConfigService,
    ChannelsService,
    EmailService,
    WebPushService,
    WecomService,
)
from ..modules.notifications.service import NotificationService
from ..modules.security.linkage import SecurityLinkageService
from ..modules.voice.awareness import AdvisorUsageService, TtsSpeakService, VoiceService
from ..platform.contracts.agent_chat import AgentChatPort
from ..realtime.domain_events import DomainEventBridge


async def _home_mode_set_security_mode(app: FastAPI, mode: str, source: str) -> bool:
    """家庭模式 → 安防：切换成功与否必须如实回报（失败不能让家庭模式记成已切换）。"""
    # 家庭模式驱动安防时仍要求 ``module.security``，避免只买场景模式绕过安防门禁。
    license_service = getattr(app.state, "license_service", None)
    if license_service is not None and not license_service.allows(feature_codes.FEATURE_SECURITY):
        return False
    panel = getattr(app.state, "security_panel", None)
    if panel is None:
        # 面板未挂载时安防动作**没有发生**：此前返回 True 会让家庭模式把「安防已切换」记成成功，实际警报状态一动不动。宁可如实报失败（安防服务总是随启动发布，这条分支只在安防域被裁掉时才会走到）。
        logger.warning("家庭模式请求切换安防，但安防面板未启动：mode=%s", mode)
        return False
    # set_mode 是 async，必须 await：bool(coroutine) 恒为 True，会让安防动作看似成功。
    result = await panel.set_mode(mode, source)
    if not isinstance(result, dict):
        return bool(result)
    if result.get("success"):
        return True
    # 撤防 fail-open：联动降级时 success 可能为 False，但 mode 已提交。
    return mode == "disarmed" and result.get("mode") == "disarmed"


def _home_mode_get_security_mode(app: FastAPI) -> str | None:
    panel = getattr(app.state, "security_panel", None)
    return None if panel is None else panel.get_mode()


async def _home_mode_presence_changed(home_mode: Any, payload: Any = None) -> None:
    if isinstance(payload, dict):
        await home_mode.handle_presence_arrive(payload)


async def _home_mode_everyone_left(home_mode: Any, _payload: Any = None) -> None:
    # 事件无参，触发器只看「全员离家」这个事实。
    await home_mode.handle_everyone_left()


async def _home_mode_calendar_away(home_mode: Any, payload: Any = None) -> None:
    if isinstance(payload, dict):
        await home_mode.handle_calendar_away(payload)


async def _build_home_mode(app: FastAPI, startup: _StartupContext) -> None:
    """构造并启动家庭模式服务，以及跨模块安全联动。"""
    security_bus = startup.security_bus

    home_mode = HomeModeService(
        app.state.database.session_factory,
        startup.ha_connector,
        startup.state_store,
        set_security_mode=partial(_home_mode_set_security_mode, app),
        get_security_mode=partial(_home_mode_get_security_mode, app),
        is_away_simulated_entity=startup.away_sim.contains_entity,
        # 走统一事件总线：本进程分发（WS fan-out）
        emit_event=security_bus.emit,
        is_leader=lambda: True,
        jobs=app.state.jobs,
        # 动作执行走命令通道（白名单 + 幂等 + 断连拦截 + 后置校验），不再直连连接器。
        command_proxy=getattr(app.state, "command_proxy", None),
        # 在场上下文：模式条件里的「有人在家」靠它求值，不注入则这类条件永远不成立。
        is_anyone_home=startup.presence.is_anyone_home,
    )
    await home_mode.start()
    app.state.home_mode = home_mode
    startup.home_mode = home_mode
    # 配置热更新：homeMode / security / ops 三段都影响家庭模式（定时触发器要用``ops.homeTimezone``，联动去重要用 ``security``）。不订阅的话这些值只在``start()`` 读一次，改完时区 / 开关必须重启才生效。
    security_bus.on("app.config.updated", home_mode.on_config_updated)
    # presence 的成员跟踪同样吃 ``security`` 段（person 实体、阈值），一并订阅。
    security_bus.on("app.config.updated", startup.presence.on_config_updated)

    # 跨模块联动：presence / calendar / 安防模式 → 家庭模式 + 离家模拟
    security_linkage = SecurityLinkageService(
        app.state.database.session_factory,
        security_bus,
        startup.security_panel,
        startup.away_sim,
        home_mode,
        startup.security_config.get,
    )
    app.state.security_linkage = security_linkage

    security_bus.on("presence.changed", partial(_home_mode_presence_changed, home_mode))
    security_bus.on("presence.everyoneLeft", partial(_home_mode_everyone_left, home_mode))
    security_bus.on("calendar.awayChanged", partial(_home_mode_calendar_away, home_mode))

    await _reconcile_away_sim_with_panel(startup)


async def _build_agent_domain(app: FastAPI, startup: _StartupContext) -> None:
    """构造智能管家域：LLM 工具调用 / 快路径 / 命令缓存 / 会话记忆 + MCP 网关。"""
    # 智能管家域的服务模块在此按需导入：它们是启动期最重的一串 import，放在阶段内导入可让 `import api.main` 只付「应用骨架」的钱。
    from ..modules.agent.config_service import AgentConfigService
    from ..modules.agent.mcp.service import McpGatewayService
    from ..modules.agent.memory.command_cache import CommandCacheService
    from ..modules.agent.runtime.area_service import AgentAreaService
    from ..modules.agent.runtime.fast_path import FastPathService
    from ..modules.agent.runtime.lang_template_service import LangTemplateService
    from ..modules.agent.runtime.service import AgentService
    from ..modules.agent.tools.service import HomeToolsService

    app_config = startup.app_config

    # 智能管家域：LLM 工具调用 / 快路径 / 命令缓存 / 会话记忆 + MCP 网关
    agent_config = AgentConfigService(
        app.state.database.session_factory,
        app_config,
        event_bus=startup.security_bus,
    )
    agent_config.bind_events()
    app.state.agent_config = agent_config

    lang_templates = LangTemplateService(agent_config, event_bus=startup.security_bus)
    await lang_templates.init()
    app.state.agent_lang_templates = lang_templates

    agent_area = AgentAreaService(app.state.entity_area, startup.state_store)

    home_tools = HomeToolsService(
        startup.state_store,
        app.state.command_proxy,
        agent_area,
        startup.ui_config,
        app_config,
        startup.ha_connector,
        startup.home_mode,
        app.state.database.session_factory,
        startup.external_api,
        agent_config,
        log_session_factory=app.state.log_database.session_factory,
    )
    app.state.home_tools = home_tools

    # 自动化族（时序 / 诊断 / 家规 / 联网搜索 / 计划任务 / 看门狗）单独装配：服务多、依赖交叉，拆出去避免把本函数撑成「什么都装」的长函数。
    env_context = _build_agent_automation(app, startup, app_config, agent_config, home_tools)
    # 草案过期清理循环：与看门狗/计划任务同属自动化族，但服务是同步构造的，启动放在这里。
    automation_drafts = getattr(app.state, "automation_drafts", None)
    if automation_drafts is not None:
        await _start_services(automation_drafts.start())

    fast_path = FastPathService(
        agent_area,
        startup.state_store,
        lang_templates,
        event_bus=startup.security_bus,
        agent_config=agent_config,
    )
    fast_path.bind_events()
    # 电视应用快路径需要画像判目标（Apple TV / 电视）；画像服务在前一阶段已建。
    fast_path.bind_device_profiles(getattr(app.state, "device_profiles", None))
    app.state.agent_fast_path = fast_path

    command_cache = CommandCacheService(app.state.database.session_factory)
    app.state.agent_command_cache = command_cache

    # 学习体系：别名 / 房间默认 / 习惯候选 / 负经验。工具族与对话服务共用同一份实例。
    from ..modules.agent.learning import (
        HabitCandidateService,
        LearningStore,
        NegativeExperienceService,
    )

    learning_store = LearningStore(app.state.database.session_factory)
    habit_candidates = HabitCandidateService(app.state.database.session_factory)
    negative_experience = NegativeExperienceService()
    home_tools.bind_learning(learning_store, habit_candidates, negative_experience)
    # 快路径也读同一份学习表：「客厅默认开这台空调」教过之后要能命中
    fast_path.bind_learning(learning_store)
    app.state.agent_learning = learning_store
    app.state.agent_habits = habit_candidates
    app.state.agent_negative = negative_experience

    # 跨进程状态 / 记忆 / 预算 / LLM / TTS 单独装配：服务多且互相依赖，拆出去避免把本函数撑成「什么都装」的长函数。
    agent_memory, llm_provider, agent_tts, agent_state_store = await build_agent_shared_state(
        app, startup, agent_config, home_tools
    )
    # TTS 缓存清理是常驻后台任务：启动即扫一遍过期音频，之后定期执行（停机由 TtsService.stop 收）
    await _start_services(agent_tts.start())

    # HA 媒体音箱广播：配置文件与数据库同 data_dir，播报复用当前 TTS 选项与命令代理。
    from ..modules.voice.ha_broadcast import HaMediaAnnounceService

    ha_media_announce = HaMediaAnnounceService(
        state_store=getattr(app.state, "state_store", None),
        command_proxy=getattr(app.state, "command_proxy", None),
        tts_service=agent_tts,
        data_dir=getattr(startup.app_settings, "data_dir", None),
        device_profiles=getattr(app.state, "device_profiles", None),
        entity_area=getattr(app.state, "entity_area", None),
    )
    app.state.ha_media_announce = ha_media_announce

    agent_service = AgentService(
        llm_provider,
        home_tools,
        fast_path,
        command_cache,
        lang_templates,
        agent_config,
        app.state.agent_sessions,
        app.state.agent_short_term,
        app.state.agent_budget,
        app.state.global_log,
        memory=agent_memory,
        env_context=env_context,
        tts=agent_tts,
        state_store=agent_state_store,
    )
    app.state.agent_service = agent_service
    startup.agent_service = agent_service
    agent_service.bind_learning(learning_store, negative_experience, habit_candidates)
    # 点歌候选槽必须在这里绑：候选槽在 `_build_agent_automation`（更早）里建好，但那时 AgentService 还不存在。绑定之后「播放第 N 个版本」才真正可达。
    agent_service.bind_media(
        getattr(app.state, "media_service", None),
        getattr(app.state, "media_choices", None),
    )
    if getattr(app.state, "media_choices", None) is not None:
        logger.info("点歌候选槽已接入（多版本同名可说「播放第 N 个版本」）")

    app.state.mcp_gateway = McpGatewayService(
        agent_service,
        home_tools,
        agent_config,
        app.state.database.session_factory,
        env=os.environ,
        server_version=startup.version,
        is_production=startup.app_settings.is_production,
        lang_templates=lang_templates,
        store=agent_state_store,
        audit_log=getattr(app.state, "global_log", None),
    )


def _build_agent_automation(
    app: FastAPI,
    startup: _StartupContext,
    app_config: Any,
    agent_config: Any,
    home_tools: Any,
) -> Any:
    """装配智能管家自动化族，返回环境上下文服务（供系统提示注入）。

    时序与诊断订阅状态变更总线，写库全在后台任务里；调度器 / 看门狗只先拿工具服务，
    通知服务在下一阶段就绪后再 ``bind_notification`` 并 ``start``。
    """
    from ..modules.agent.memory.timeline import AgentTimelineService
    from ..modules.agent.policy.policy import AgentPolicyService
    from ..modules.agent.policy.scheduler import AgentSchedulerService
    from ..modules.agent.policy.watchdog import AgentWatchdogService
    from ..modules.agent.runtime.diagnostics import AgentDiagnosticsService
    from ..modules.agent.runtime.env_context import HomeEnvironmentContextService
    from ..modules.agent.runtime.web_search import AgentWebSearchService

    session_factory = app.state.database.session_factory

    agent_timeline = AgentTimelineService(
        session_factory,
        startup.state_store,
        enrichment=app.state.entity_area,
        event_bus=startup.security_bus,
        log_session_factory=app.state.log_database.session_factory,
    )
      # ``eventLogSkipSensorTimeline`` 的消费者：控制 sensor 域是否写入设备时序。
    agent_timeline.set_ops_provider(lambda: app.state.app_config.get("ops"))
      # 推送时间戳使用家庭时区（provider），配置热更新自动生效。
    from ..platform.runtime.home_time import configure_default_timezone_provider

    configure_default_timezone_provider(app.state.app_config.get_home_timezone)
    agent_timeline.bind_events()
    app.state.agent_timeline = agent_timeline

    agent_diagnostics = AgentDiagnosticsService(
        app.state.global_log,
        startup.state_store,
        event_bus=startup.security_bus,
    )
    agent_diagnostics.bind_events()
    app.state.agent_diagnostics = agent_diagnostics
    # 对话服务先于诊断服务装配：这里回填，意图门影子样本与执行实证才能落进诊断日志。
    _agent_service = getattr(app.state, "agent_service", None)
    if _agent_service is not None:
        _agent_service.bind_diagnostics(agent_diagnostics)

    agent_policy = AgentPolicyService(session_factory)
    app.state.agent_policy = agent_policy

    # 家庭时区 / 天气 / 日出日落：注入系统提示，也给 cron 任务用作默认时区
    env_context = HomeEnvironmentContextService(
        startup.state_store,
        app_config,
        command_proxy=app.state.command_proxy,
        session_factory=app.state.database.session_factory,
    )
    app.state.agent_env_context = env_context

    agent_web_search = AgentWebSearchService(env=os.environ)
    app.state.agent_web_search = agent_web_search

    agent_scheduler = AgentSchedulerService(
        session_factory,
        tools=home_tools,
        jobs=app.state.jobs,
        timezone_provider=env_context.timezone_name,
        # 到期执行时要叠加「设置 → 设备范围」白名单，与对话链路同一份权限
        agent_config=agent_config,
    )
    app.state.agent_scheduler = agent_scheduler

    agent_watchdog = AgentWatchdogService(
        home_tools,
        agent_config,
        areas=app.state.entity_area,
        state_store=startup.state_store,
        timeline=agent_timeline,
        policy=agent_policy,
        presence=startup.presence,
        session_factory=session_factory,
        jobs=app.state.jobs,
        # 免打扰时段按家庭时区判定（容器默认 UTC 时不能拿服务器本地时间比较）
        timezone_provider=env_context.timezone_name,
    )
    app.state.agent_watchdog = agent_watchdog

    # 自动化草案（Phase 1：只预览）：只读发现 + 草案 CRUD，供 Agent 工具与设置页共用。
    from ..modules.automation import AutomationDraftService

    automation_drafts = AutomationDraftService(
        session_factory, startup.state_store, scheduler=agent_scheduler, policy=agent_policy
    )
    app.state.automation_drafts = automation_drafts

    home_tools.bind_automation(
        scheduler=agent_scheduler,
        policy=agent_policy,
        timeline=agent_timeline,
        diagnostics=agent_diagnostics,
        web_search=agent_web_search,
        watchdog=agent_watchdog,
        automation_drafts=automation_drafts,
    )
    # 媒体扩展动作：点歌（Music Assistant）与电视应用（设备画像）。
    home_tools.bind_media(
        getattr(app.state, "media_service", None),
        getattr(app.state, "device_profiles", None),
    )
    # 点歌候选槽：多版本同名时「播放第二个版本」的落点。注意：这里**只能**建槽，不能顺手绑定到 AgentService —— 本函数在`app.state.agent_service` 赋值之前执行（同一条启动链的前半段），此时取到的永远是None，绑了个寂寞。
    from ..modules.media.choices import MediaChoiceSlot

    app.state.media_choices = MediaChoiceSlot(getattr(app.state, "agent_state_store", None))
    return env_context


async def _start_notification_service(app: FastAPI, startup: _StartupContext, channels_service: Any) -> Any:
    """构造并启动通知域；同时把通知服务回填给媒体入库。"""
    notification = NotificationService(
        app.state.database.session_factory,
        event_bus=startup.security_bus,
        cooldown_service=startup.cooldown,
        channels_service=channels_service,  # Phase 6：Email / WebPush / 企微 外部通知
        ha_areas_provider=lambda: (
            app.state.entity_area.get_cached_ha_areas() if hasattr(app.state, "entity_area") else []
        ),
        state_store=startup.state_store,  # 设备离线告警需复查实体状态 / HA 连接
    )
    notification.bind_events()
    await notification.start()
    app.state.notification = notification
    # 媒体入库通知：媒体服务先于通知服务装配，这里回填。
    media = getattr(app.state, "media_service", None)
    if media is not None:
        media.bind_notification(notification)
    startup.notification = notification
    return notification


async def _build_channels_and_notification(app: FastAPI, startup: _StartupContext) -> None:
    """构造消息通道域、客户端电量联动、通知域与实体反向引用。"""
    # 主动管家依赖智能管家域的 home_tools / agent_config，故在本阶段内导入。
    from ..modules.agent.policy.proactive import AgentProactiveService

    app_config = startup.app_config

    # 消息通道：Email / WebPush / 企业微信（Phase 6）
    channel_config = ChannelConfigService(startup.ui_config, event_bus=startup.security_bus)
    channel_config.bind_events()
    app.state.channel_config = channel_config

    email_service = EmailService(channel_config, event_bus=startup.security_bus)
    email_service.bind_events()
    app.state.email_service = email_service

    web_push_service = WebPushService(
        channel_config, app.state.database.session_factory, event_bus=startup.security_bus
    )
    web_push_service.bind_events()
    app.state.web_push_service = web_push_service

    wecom_service = WecomService(channel_config, event_bus=startup.security_bus)
    wecom_service.bind_events()
    app.state.wecom_service = wecom_service

    # 三个通道各自只读配置/自检；先全部构造完再并发启动，避免启动顺序改变装配结果。
    await _start_services(
        email_service.reload(),
        web_push_service.start(),
        wecom_service.start(),
    )

    channels_service = ChannelsService(
        email_service,
        web_push_service,
        wecom_service,
        cast(AgentChatPort, startup.agent_service),
        channel_config,
        app.state.database.session_factory,
    )
    channels_service.start()
    # 入站限流走共享状态：多 worker 时同一用户的消息按一份计数
    channels_service.bind_state_store(getattr(app.state, "agent_state_store", None))
    app.state.channels_service = channels_service

    # 客户端电量联动（Phase 6）
    client_power = ClientPowerService(
        app_config,
        app.state.database.session_factory,
        startup.ha_connector,
        startup.security_bus,
        startup.cooldown,
        jobs=app.state.jobs,
    )
    await client_power.start()
    app.state.client_power = client_power

    # 通知域：站内通知 / 告警规则 / 偏好 / 领域事件订阅
    notification = await _start_notification_service(app, startup, channels_service)

    # 工具层注入通知 / 在场 / 长期记忆：主动推送、全屋有人状态、偏好学习都依赖它们
    home_tools = getattr(app.state, "home_tools", None)
    if home_tools is not None:
        home_tools.bind_notification(notification)
        # 音箱授权服务（语音域）：`send_notification` 的「发到手机」据此解析默认接收人 / 点名。
        voice_devices = getattr(app.state, "voice_devices", None)
        if voice_devices is not None:
            home_tools.bind_voice_devices(voice_devices)
        ha_media_announce = getattr(app.state, "ha_media_announce", None)
        if ha_media_announce is not None:
            home_tools.bind_ha_media_announce(ha_media_announce)
        voice_gateway = getattr(app.state, "voice_gateway", None)
        if voice_gateway is not None:
            home_tools.bind_voice_gateway(voice_gateway)
        # 唤醒词网关：`manage_wake_words` 读写共享词表；未配置时工具回退本机镜像。
        wake_word_gateway = getattr(app.state, "wake_word_gateway", None)
        if wake_word_gateway is not None:
            home_tools.bind_wake_words(wake_word_gateway)
        presence_service = getattr(app.state, "presence", None)
        if presence_service is not None:
            home_tools.bind_presence(presence_service)

    # 主动管家：定时巡检 + 简报（只读工具 → 通知中心；默认关闭，配置见 agentConfig.proactive）冷却窗口落在共享状态库：重启后不会重新推一遍，多 worker 也不会各推一次。
    shared_state = getattr(app.state, "agent_state_store", None)
    proactive = AgentProactiveService(
        app.state.home_tools,
        app.state.agent_config,
        notification=notification,
        jobs=app.state.jobs,
        # 免打扰时段按家庭时区判定（与计划任务的 cron 口径一致）
        timezone_provider=app.state.agent_env_context.timezone_name,
        cooldown_store=shared_state,
    )
    await proactive.start()
    app.state.agent_proactive = proactive

    # 计划任务 / 看门狗：依赖通知服务（失败告警 / 空转提醒），在通知就绪后才启动
    agent_scheduler = getattr(app.state, "agent_scheduler", None)
    if agent_scheduler is not None:
        agent_scheduler.bind_notification(notification)
        voice_devices_state = getattr(app.state, "voice_devices", None)
        if voice_devices_state is not None:
            agent_scheduler.bind_voice_devices(voice_devices_state)
        voice_gateway_state = getattr(app.state, "voice_gateway", None)
        if voice_gateway_state is not None:
            agent_scheduler.bind_voice_gateway(voice_gateway_state)
        ha_announce_state = getattr(app.state, "ha_media_announce", None)
        if ha_announce_state is not None:
            agent_scheduler.bind_ha_media_announce(ha_announce_state)
        area_service_state = getattr(app.state, "entity_area", None)
        if area_service_state is not None:
            agent_scheduler.bind_area_service(area_service_state)
        await _start_services(agent_scheduler.start())
    agent_watchdog = getattr(app.state, "agent_watchdog", None)
    if agent_watchdog is not None:
        agent_watchdog.bind_notification(notification)
        # 提醒冷却 / 单设备关停冷却：共享状态库此时已由智能管家域装配好
        agent_watchdog.bind_cooldown_store(getattr(app.state, "agent_state_store", None))
        presence_service = getattr(app.state, "presence", None)
        if presence_service is not None:
            agent_watchdog.bind_presence(presence_service)
        await _start_services(agent_watchdog.start())

    # 实体反向引用：布局 / 家庭模式 / 告警规则 / 系统配置 的「哪些功能引用了该实体」
    _build_entity_references(app, startup, app_config)


def _build_entity_references(app: FastAPI, startup: _StartupContext, app_config: Any) -> None:
    """装配实体反向引用服务。

    watch 索引必须复用通知服务持有的那**一份**：规则求值读的是它，实体解绑删规则后
    也必须刷它。各建一份的后果是删除只刷新了没人读的索引 —— 规则「删了还在报警」
    直到进程重启。
    """
    notification = getattr(app.state, "notification", None)
    shared_watch_index = getattr(notification, "alert_rule_watch_index", None)
    if shared_watch_index is None:
        logger.warning("通知服务未就绪，告警规则 watch 索引退化为独立实例（删除后需重启才生效）")
        shared_watch_index = AlertRuleWatchIndex()
    app.state.alert_rule_watch_index = shared_watch_index
    app.state.entity_references = EntityReferencesService(
        app.state.database.session_factory,
        app_config,
        startup.ui_config,
        shared_watch_index,
        update_home_mode=startup.home_mode.update_sync,
        reload_home_mode_triggers=startup.home_mode.reload_trigger_bindings,
        refresh_alert_rules=getattr(notification, "refresh_alert_rules_sync", None),
    )


async def _build_awareness_and_events(app: FastAPI, startup: _StartupContext) -> None:
    """构造语音播报 / 领域事件广播桥 / 语音与顾问用量服务。"""
    app_config = startup.app_config

    # 语音播报服务：领域事件（tts.speak）与语音链路共用，需先于 WS 广播桥创建
    tts_speak = TtsSpeakService(app_config, startup.ha_connector)
    app.state.tts_speak = tts_speak
    startup.security_bus.on("app.config.updated", tts_speak.on_config_updated)
    # 数据保留：ops 变更时热更新清理周期 / 首次延迟
    startup.security_bus.on("app.config.updated", startup.database_retention.on_config_updated)

    # 领域事件 → WS 客户端广播（对齐 ws-push domain-events helper 全量事件集）
    domain_events = DomainEventBridge(startup.security_bus, startup.gateway, tts_speak)
    domain_events.bind()
    app.state.domain_events = domain_events

    # 语音 / 智能顾问用量（Phase 6：awareness）
    voice_service = VoiceService(
        app_config=app_config,
        ha_connector=startup.ha_connector,
        command_proxy=app.state.command_proxy,
        home_mode=startup.home_mode,
        state_store=startup.state_store,
        entity_area=app.state.entity_area,
        tts_speak=tts_speak,
        session_factory=app.state.database.session_factory,
        agent_service=startup.agent_service,
        get_ha_rest_config=startup.voice_rest_config,
        version=startup.version,
    )
    app.state.voice = voice_service

    advisor_usage = AdvisorUsageService(
        app_config=app_config,
        ha_connector=startup.ha_connector,
        state_store=startup.state_store,
        state_router=HaStateChangeRouter(AlertRuleWatchIndex()),
        entity_area=app.state.entity_area,
        session_factory=app.state.database.session_factory,
        event_bus=startup.security_bus,
        jobs=app.state.jobs,
        lock=app.state.distributed_lock,
    )
    await advisor_usage.start()
    app.state.advisor_usage = advisor_usage
    startup.advisor_usage = advisor_usage
    startup.security_bus.on("app.config.updated", advisor_usage.on_app_config_updated)
    # HA 连上后重建房间设备映射：启动期 HA 未就绪会拿到空映射（见 build_room_device_map_from_config）
    startup.security_bus.on("ha.connected", advisor_usage.on_ha_connected)


async def _build_weather_and_earthquake(app: FastAPI, startup: _StartupContext) -> None:
    """构造天气预警监听 / 极端天气联动与地震预警（轮询 / 目录 / 全球目录）。"""
    app_config = startup.app_config

    # 天气预警监听 + 极端天气安全联动（Phase 6：weather）
    weather_watch = WeatherWatchService(
        external_api=startup.external_api,
        notification=startup.notification,
        jobs=app.state.jobs,
        app_config=app_config,
        event_bus=startup.security_bus,
    )
    app.state.weather_watch = weather_watch
    startup.weather_watch = weather_watch

    weather_linkage = WeatherAutoLinkageService(
        app_config=app_config,
        session_factory=app.state.database.session_factory,
        cooldown_service=startup.cooldown,
        ha_connector=startup.ha_connector,
        home_mode=startup.home_mode,
        notification=startup.notification,
    )
    startup.security_bus.on("weather.alert", weather_linkage.on_weather_alert)
    app.state.weather_linkage = weather_linkage

    # 地震预警（Phase 6）：Wolfx WS + SC/CENC 轮询 + 目录 + 全球目录
    eew_leader = EewLeaderService()
    app.state.eew_leader = eew_leader
    startup.eew_leader = eew_leader

    # 两个叶子服务不互相依赖；earthquake/eew_poll/catalog_notify 依赖 eew_leader 已就绪，因此仍放在下一批串行启动。
    await _start_services(weather_watch.start(), eew_leader.start())

    earthquake = EarthquakeService(
        event_bus=startup.security_bus,
        session_factory=app.state.database.session_factory,
        leader=eew_leader,
        jobs=app.state.jobs,
        get_ha_rest_config=startup.voice_rest_config,
        cipher=app.state.studio_ha.cipher,
    )
    app.state.earthquake = earthquake
    startup.earthquake = earthquake

    earthquake_global = EarthquakeGlobalService(earthquake)
    app.state.earthquake_global = earthquake_global

    eew_poll = EewPollService(earthquake, eew_leader, app.state.jobs)
    app.state.eew_poll = eew_poll
    startup.eew_poll = eew_poll

    catalog_notify = EarthquakeCatalogNotifyService(
        earthquake,
        earthquake_global,
        eew_leader,
        startup.notification,
        startup.cooldown,
        app.state.jobs,
        app_config=app_config,
    )
    app.state.earthquake_catalog_notify = catalog_notify
    startup.catalog_notify = catalog_notify

    await earthquake.start()
    await eew_poll.start()
    await catalog_notify.start()


async def _start_ha_and_license(app: FastAPI, startup: _StartupContext) -> None:
    """收尾启动：HA 连接器状态对齐 / 授权门禁自举 / 版本更新发现。"""
    app_settings = startup.app_settings

    endpoints = _endpoint_loader(app)
    app.state.ha_configured = bool(endpoints.ha_url_primary and endpoints.token)
    # 连接器在 studio3d_plane.install 阶段已启动：这里必须沿用它的真实状态，否则会把可能已经置上的「已连接」按回 False（socket.io 首推快照与 /metrics 都读该字段）。
    app.state.ha_connected = bool(getattr(startup.ha_connector, "connected", False))
    if not hasattr(app.state, "ha_version"):
        app.state.ha_version = None
    if app.state.ha_configured:
        try:
            # 同步方法（见 modules/home_assistant/ha/integration/service.py 的 ``def start``）；连接器自身做幂等，平面已启动过时再调一次是安全的。
            startup.ha_connector.start()
        except Exception as exc:
            logger.warning("HA 连接器启动失败：%s", exc)
            await record_lifecycle_failure(
                getattr(app.state, "global_log", None), "HA 连接器", f"HA 连接器启动失败: {exc}"
            )

    # 商业授权：门禁自举（公钥取回 / 状态恢复 / 续租循环）。
    await startup.license_service.start()

    # 商店对外地址的解析器（登录页的「忘记密码 / 商店」链接要用）。
    app.state.store_base_url_resolver = StoreBaseUrlResolver(app_settings)


async def _build_business_monitors(app: FastAPI, startup: _StartupContext) -> None:
    """业务监测（用水 / 用能 / IAQ / 昼夜节律）+ 设备倒计时装配与启动。

    依赖顺序即约束：状态仓、配置、事件总线、冷却、通知都已就绪（``awareness_events``
    之后）。监测器启动失败只降级对应功能并留警告，不阻断整机启动。
    """
    from .state_pipeline import build_monitors

    monitors = build_monitors(app, startup)
    starts = [service.start() for service in monitors.values()]
    device_timer = getattr(app.state, "device_timer", None)
    if device_timer is not None:
        # 倒计时是「用户已经离开，指望它自己关」的场景，必须在启动阶段就把落库的计时器续上（过期项会立即补发一次）。
        starts.append(device_timer.start())
    if starts:
        await _start_services(*starts)
