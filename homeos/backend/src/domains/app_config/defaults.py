"""应用配置默认值（对齐 ``backend/src/shared/app-config/defaults.ts``）。

各分区默认值的权威来源；``DEFAULT_APP_CONFIG`` 为深拷贝基准，服务侧合并
DB 持久化数据时只补缺失键，不覆盖用户已设置的值。
"""

from __future__ import annotations

from typing import Any

from .rooms import DEFAULT_ROOM_CATALOG
from ...platform.core.db.retention import DEFAULT_RETENTION
from ...platform.security.entity_access import WS_PUSH_CRITICAL_DOMAINS

#: 语音告警默认开关矩阵（对齐 packages/shared/src/notification/voice-alert.ts）。
DEFAULT_VOICE_ALERT_RULES: dict[str, bool] = {
    "enabled": True,
    "securityZone": True,
    "securityAnomaly": True,
    "safetySmoke": True,
    "safetyGas": True,
    "safetyWater": True,
    "securityEmergency": True,
    "presenceLeft": True,
    "energyAnomaly": True,
    "energyBudget": False,
    "waterAnomaly": True,
    "envMoldRisk": False,
    "notificationDanger": True,
    "notificationWarn": False,
}

#: 客户端智能充放电全局默认（不含客户端列表）。
DEFAULT_CLIENT_POWER_SETTINGS: dict[str, Any] = {
    "enabled": False,
    "reportIntervalSec": 10,
    "staleTimeoutSec": 300,
    "cooldownMin": 5,
    "linkageRetryCount": 2,
    "linkageRetryDelayMs": 5000,
}

#: EventLog 写入降噪默认域级黑名单。
DEFAULT_EVENT_LOG_RECORD_BLOCK_DOMAINS: tuple[str, ...] = (
    "camera",
    "image",
    "update",
    "device_tracker",
    "event",
    "sun",
    "weather",
    "zone",
)

#: HA 入口合并默认域（高频读数 / 位置 / 更新推送）。
DEFAULT_INGRESS_COALESCE_DOMAINS: tuple[str, ...] = (
    "sensor",
    "binary_sensor",
    "device_tracker",
    "update",
)


def build_default_env_sensor_map() -> dict[str, dict[str, str]]:
    """构建默认环境传感器映射（每个房间仅写入 ``label=defaultLabel``）。"""
    return {room.id: {"label": room.default_label} for room in DEFAULT_ROOM_CATALOG}


def _default_notification_section() -> dict[str, Any]:
    """通知（开关 / 名额 / 去重冷却）。

    登录锁定 / 新设备提醒等 ``auth`` 分区字段从未被运行时读取，已随 v19 下线；
    登录限流与会话有效期由认证接口自身执行，当前没有可配置项，不再暴露死开关。
    """
    return {
        # 通知配置
        "notification": {
            "dndStart": 22,
            "dndEnd": 8,
            "maxNotifications": 500,
            "globalNotifyEnabled": True,
            "importantNotifyEnabled": True,
            "offlineNotifyEnabled": True,
            "lowBatteryNotifyEnabled": True,
            "offlineCooldownMin": 30,
            "lowBatteryCooldownMin": 120,
            # 按来源静音（exact 或「同族前缀」，如 ``earthquake`` 覆盖 ``earthquake-eew``）。
            # danger 级与生命安全通知不受它影响 —— 静音永远不能挡掉真正的告警。
            "mutedSources": [],
            # 免打扰只在指定星期生效（0=周日）；空数组 = 每天。
            "dndWeekdays": [],
        },
    }


def _default_safety_and_iaq_sections() -> dict[str, Any]:
    """用水监测 / 安防（含 Frigate 与离家模拟）/ 昼夜节律 / 空气质量。"""
    return {
        # 用水监测配置
        "water": {
            "anomalyCooldownMin": 30,
            # 「一键关阀」目标（valve.* / switch.*）。水浸传感器本身的告警与自动关阀
            # 由安防危险联动按 3D 布局绑定处理，本字段只服务于手动确认入口。
            "mainValveEntityId": "",
            # 水表与流量表：留空时自动从实体属性识别（device_class / 单位）。
            "meterEntityId": "",
            "flowEntityId": "",
            # 长流水判定：持续高于阈值超过该时长即告警（不自动关阀，见 domains/water）。
            "longFlowMinutes": 30,
            "longFlowRateLpm": 0.5,
            # 日用量异常：今日 ≥ 前 N 天日均 × 该倍数即告警（基线天数不足时不报）。
            "dailyAnomalyRatio": 2.0,
            "usageLearningDays": 7,
        },
        # 安防配置
        "security": {
            "sensorAlertCooldownSec": 60,
            "awayConfirmMin": 5,
            "homeConfirmMin": 2,
            "requireConfiguredPersons": True,
            "presencePersons": [],
            "mmWaveFusePresence": True,
            "autoArmOnEveryoneLeft": False,
            "autoUpgradeToAwayOnEveryoneLeft": False,
            "calendarArmOnAway": False,
            "calendarUpgradeToAway": False,
            "presenceRequireAllAway": True,
            "autoDisarmOnFirstHome": False,
            "linkAwaySimOnArmAway": False,
            "linkHomeModeOnSecurityChange": True,
            "frigatePersonAlarmModes": "armed_away,armed_night",
            "emergencyCooldownSec": 60,
            "frigateMaxEvents": 50,
            "frigateDedupMs": 30_000,
            "awaySimBrightnessMin": 40,
            "awaySimBrightnessRange": 50,
            "awaySimIntervalMinMax": {"min": 8, "max": 25},
            "configCacheTtlMs": 60_000,
            "alertChannels": ["in_app"],
            "alertBypassDnd": True,
            "armExitGraceSeconds": 30,
            # 进入延时：布防后开门进屋先给 N 秒撤防窗口，0 = 关闭。
            # 与「撤离宽限」是两个方向，互不重叠（那个管出门，这个管进门）。
            "entryDelaySeconds": 30,
            # 危险告警（烟雾 / 燃气 / 漏水）是否执行 3D 布局里绑定的自动动作（关阀 / 排风）。
            # 默认开＝保留既有行为；关掉后只告警，由用户在大屏上手动处置。
            "hazardAutoActions": True,
        },
        # 昼夜节律照明配置
        "circadian": {
            "weatherEntityId": "",
            "enabled": False,
            # 参与的灯：为空时整段不执行（绝不能默认改全屋色温）。
            "lightEntityIds": [],
            "dayKelvin": 5000,
            "nightKelvin": 2700,
            # 默认只调色温；开启后连亮度一起按夜间比例调整。
            "applyBrightness": False,
            "nightBrightnessPct": 30,
        },
        "iaq": {
            "moldAlertCooldownMin": 10,
            "moldHumidityThreshold": 65,
            "moldHoldMinutes": 60,
            "pm25Threshold": 75,
            "co2Threshold": 1200,
        },
    }


def _default_security_sections() -> dict[str, Any]:
    """通知 / 用水 / 安防 / 昼夜节律 / 空气质量默认分区。

    拆成两个子块只为可读性与函数长度；`**` 合并顺序即 `DEFAULT_APP_CONFIG` 的键序，
    因此子块顺序不能调换（配置导出与前端快照都按该顺序比对）。
    """
    return {
        **_default_notification_section(),
        **_default_safety_and_iaq_sections(),
    }


def _default_energy_sections() -> dict[str, Any]:
    """能源监测（总表 / 回路 / 学习期）+ 电价计费（分时与阶梯）。"""
    return {
        # 能源监测配置
        "energy": {
            "meterEntityId": "",
            "meterScope": "total",
            "mainPowerEntityId": "",
            "monthMeterEntityId": "",
            "dayMeterEntityId": "",
            "circuitEntityIds": [],
            "learningPeriodDays": 7,
            "learningStartedAt": "",
            "anomalyCooldownMin": 60,
            "budgetAlertCooldownMin": 720,
            # 月度预算（kWh）：0 = 未设置，不做预算告警。
            "monthlyBudgetKwh": 0,
            "budgetWarnRatio": 1.0,
            # 日用量异常阈值：今日超过学习期日均的该倍数即告警。
            "anomalyRatio": 2.0,
            # 预付费余额：低于阈值提醒（欠费会直接断电）。
            "balanceEntityId": "",
            "balanceLowThreshold": 20,
        },
        # 电价计费配置
        "pricing": {
            "pricingMode": "tiered",
            "fixedPrice": 0.4883,
            "regionLabel": "",
            "timeOfUseEnabled": True,
            "peakStart1": "8:00",
            "peakEnd1": "11:00",
            "peakStart2": "18:00",
            "peakEnd2": "23:00",
            "valleyStart": "23:00",
            "valleyEnd": "7:00",
            "peakPrice": 0,
            "valleyPrice": 0,
            "flatPrice": 0,
            "tier1Kwh": 2880,
            "tier1Price": 0.4883,
            "tier2Price": 0.5383,
            "tier3Price": 0.7883,
        },
    }


def _default_misc_and_frontend_sections() -> dict[str, Any]:
    """其他杂项（日志保留 / 冷却）+ 前端运行时（超时 / 重试 / 实体缓存 / 监听上限）。"""
    return {
        # 其他杂项配置
        "other": {
            "haHistoryCacheMin": 5,
            "speakCooldownMin": 10,
            "tipCooldownHours": 2,
            #: 已知死配置（PR-31 待接）：管家建议的「绑定动作」表。
            #:
            #: 现在只被 ``service.get_public`` 转成 ``advisorTipActionsBound`` 下发，
            #: 而前端对该字段没有任何渲染或执行器 —— 用户绑定了动作也不会执行。
            #: 保留结构是避免前端 JSON 编辑器出现「字段消失」；接上需要一个「建议动作执行器」
            #: （读取这里 → 匹配 suggestion id → 调 command_proxy），属独立特性，不在清理范围。
            "advisorTipActions": {},
            "setupChecklistDismissedAt": None,
        },
        # 前端配置
        "frontend": {
            "apiTimeoutMs": 15000,
            "apiRetryMax": 2,
            "haDisconnectDebounceMs": 5000,
            "initialStatesWaitMs": 8000,
            "entityCacheEnabled": True,
            "entityCacheMaxAgeMs": 24 * 60 * 60 * 1000,
            "entityCacheSaveDebounceMs": 10_000,
            "rebuildChunkSize": 500,
            "rebuildDebounceMs": 50,
            "maxListeners": 200,
            "callDedupWindowMs": 500,
            "maxRemoteNotifications": 100,
            "sessionRefreshHours": 6,
            "widgetPollIntervals": {},
            "optimisticTtlMs": 6000,
            "largeEntityThreshold": 2000,
            "workerDerivedThreshold": 2000,
            "initStatesBatchSize": 400,
            "apiRetryDelayMs": 1000,
        },
    }


def _default_profile_and_ui_sections() -> dict[str, Any]:
    """用户配置文件（激活档案 / 终端绑定）+ 界面缩放与主题色。"""
    return {
        # 用户配置文件配置
        "profiles": {
            "activeProfileId": "default",
            "newTerminalDefault": "activeProfile",
            "terminalBindings": [],
        },
        # 用户界面配置
        # accentColor 默认系统蓝：暖铜（#ffc46a）只属于 597637a3 的收敛配色，
        # 新装实例直接落到彩色模块主题，不再需要前端运行时兜底迁移。
        "ui": {
            "scaleBaseWidth": 1366,
            "scaleBaseHeight": 1024,
            "accentColor": "#3b82f6",
            "agentQuickPrompts": _default_agent_quick_prompts(),
        },
    }


def _default_agent_quick_prompts() -> list[dict[str, str]]:
    """智能管家对话面板的快捷指令。

    `label` 是按钮上的短文案（≤6 个汉字，保证 300px 停靠栏里两行放得下），
    `prompt` 才是真正下发给管家的完整指令，`hint` 供悬浮提示与读屏使用。
    一条对准一个智能家居支柱：灯光 / 温控 / 窗帘 / 家庭模式 / 全屋感知 / 能耗。
    """
    return [
        {"label": "全关所有灯", "prompt": "把家里所有开着的灯都关掉", "hint": "灯光：一键关闭全屋照明"},
        {"label": "空调调到25度", "prompt": "把客厅空调调到25度", "hint": "温控：设定客厅空调温度"},
        {"label": "窗帘开一半", "prompt": "把客厅窗帘打开一半", "hint": "窗帘：按比例开合"},
        {"label": "开启睡眠模式", "prompt": "切换到睡眠模式", "hint": "家庭模式：一键切换全屋场景"},
        {"label": "家里什么状态", "prompt": "家里现在什么状态", "hint": "全屋感知：灯、温湿度、安防概览"},
        {"label": "今天耗电多少", "prompt": "今天用了多少电", "hint": "能耗：今日用电统计"},
    ]


def _default_energy_and_frontend_sections() -> dict[str, Any]:
    """能源 / 电价 / 杂项 / 前端 / 用户配置文件 / 界面默认分区。

    三个子块的 `**` 顺序即键序，调换会让配置导出的 diff 变成全量抖动。
    """
    return {
        **_default_energy_sections(),
        **_default_misc_and_frontend_sections(),
        **_default_profile_and_ui_sections(),
    }


def _screensaver_defaults() -> dict[str, Any]:
    """屏保：启用开关、空闲超时与各元素字号（按视口宽度 vw 缩放，屏越小字越小）。"""
    return {
        "screensaverEnabled": True,
        "screensaverIdleMs": 120000,
        "scale": 1.35,
        "defaultMode": "random",
        "enableWeatherMode": False,
        "instantEnter": True,
        "instantLeave": True,
        "brightness": 1,
        "showBrand": True,
        "showSeconds": True,
        "showGregorianDate": True,
        "showLunar": True,
        "showWeatherIcon": True,
        "showWeatherDesc": True,
        "showWeatherStats": True,
        "showWeatherMeta": True,
        "timeSizeVw": 24,
        "sepSizeVw": 17,
        "secSizeVw": 7,
        "metaSizeVw": 3,
        "subMetaSizeVw": 2,
        "brandSizePx": 22,
        "weatherTempSizeVw": 22,
        "weatherIconSizeVw": 10,
        "weatherStatsSizePx": 15,
        "brandTopVh": 5,
        "contentShiftVh": 0,
    }


def _external_service_defaults() -> dict[str, Any]:
    """外部服务：天气、TTS、日历、动态电价与天气告警。"""
    return {
        "openWeatherApiKey": "",
        "weatherLat": 39.9,
        "weatherLon": 116.4,
        "ttsMediaPlayerId": "",
        "ttsMediaPlayerIds": [],
        "calendarUrl": "",
        "calendarSyncMin": 60,
        "calendarSyncShortMin": 5,
        "calendarIncrementalEnabled": True,
        "weatherFallbackEntityId": "",
        "dynamicPricingEnabled": False,
        "dynamicPricingUrl": "",
        "dynamicPricingApiKey": "",
        "dynamicPricingRefreshHours": 24,
        "weatherAlertRefreshMs": 30 * 60_000,
        "weatherAlertEnabled": True,
        "weatherAlertNotifyLevel": "orange",
        "weatherAlertSceneId": "",
        "weatherAlertModeId": "",
        "weatherAlertCooldownMin": 120,
    }


def _ha_connector_defaults() -> dict[str, Any]:
    """HA 连接器：重连、入站合流、心跳与压缩状态流。"""
    return {
        "reconnectBaseMs": 1000,
        "maxReconnectDelayMs": 10_000,
        "historyCacheMaxSize": 300,
        "ingressCoalesceEnabled": True,
        # 入口微窗默认 4ms（一帧的四分之一）：只吸收同一瞬间到达的突发，不再让单条
        # 更新白等 8ms；env HOMEOS_HA_INGRESS_COALESCE_WINDOW_MS 可覆盖。
        "ingressCoalesceWindowMs": 4,
        "ingressCoalesceDomains": list(DEFAULT_INGRESS_COALESCE_DOMAINS),
        "syncOnlyEnabledEntities": True,
        # 应用层心跳：15s 一次 ping、单次等待 10s、连续 2 次未响应即判死。
        # 判死窗口 ≈ 25s（ping 间隔 + 超时），是「拔网线/Wi-Fi 漫游后墙屏多久变离线」
        # 的实际上限。此前 45s/25s×3 ≈ 120s：家庭网络抖动常被拖成两分钟「假死」，
        # 期间面板仍在展示冻结的旧值。WS 事件帧极少（一帧最多几百字节），
        # 15s 一次 ping 的额外流量可忽略。
        "wsPingIntervalMs": 15_000,
        "wsPongTimeoutMs": 10_000,
        "wsHeartbeatMaxMisses": 2,
        "useSubscribeEntities": False,
        # 诊断期影子对比：同时订阅 state_changed 校验解码结果（流量翻倍，别长期开）。
        "subscribeEntitiesShadow": False,
        # 重连时若距上次全量成功不足该窗口（且在用压缩状态流），跳过全量同步，
        # 由 subscribe_entities 首帧补齐差异 —— 一次 1 秒抖动不再等于数秒全量重建。
        "fastReconnectEnabled": True,
        "fastReconnectWindowMs": 120_000,
    }


def _ops_defaults() -> dict[str, Any]:
    """运维：保留策略、事件日志缓冲与分层采样、审计与自动备份。"""
    return {
        "retentionCleanupIntervalHours": 1,
        "retentionDeleteBatchSize": 800,
        "retentionFirstDelaySec": 15,
        "eventLogFlushIntervalMs": 5000,
        "eventLogMaxBuffer": 200,
        "eventLogMaxRequeueBuffer": 500,
        "eventLogTimelineMax": 500,
        "eventLogTimelineHours": 12,
        "eventLogOverlayHours": 2,
        "eventLogTierEnabled": True,
        "eventLogTierCSampleRate": 0,
        "eventLogSkipSensorTimeline": True,
        "eventLogRecordFilterEnabled": True,
        "eventLogRecordFilterMode": "block",
        "eventLogRecordBlockDomains": list(DEFAULT_EVENT_LOG_RECORD_BLOCK_DOMAINS),
        "eventLogRecordAllowDomains": [],
        "eventLogRecordBlockEntityIds": [],
        "configAuditMaxEntries": 100,
        "configAuditPersistEnabled": False,
        "autoBackupEnabled": True,
        "autoBackupRetainDays": 7,
        "homeTimezone": "Asia/Shanghai",
    }


def _default_device_sections() -> dict[str, Any]:
    """屏保 / 外部服务 / HA 连接器 / 运维默认分区。

    四个子块各自独立成函数（每块一类配置，改一处不必在 100 行字面量里找位置）；
    这里只负责按固定顺序拼接 —— **顺序即 `/api/v1/config` 的键序**，前端按序渲染
    设置页分区，调整顺序会改变界面分组顺序，属行为变更。
    """
    return {
        "screensaver": _screensaver_defaults(),
        "external": _external_service_defaults(),
        "haConnector": _ha_connector_defaults(),
        "ops": _ops_defaults(),
    }


def _default_data_pipeline_sections() -> dict[str, Any]:
    """历史保留 / 状态存储 / WS 推送 / 命令代理 / WebRTC 默认分区。"""
    return {
        # 各业务表历史数据保留天数
        "retention": dict(DEFAULT_RETENTION),
        # 状态存储配置
        "stateStore": {
            "maxRecentChanges": 3000,
            "staleThresholdMs": 12_000,
            "initialStatesPriorityEnabled": True,
        },
        # WebSocket 推送配置
        #: 注意：`sensorFlushIntervalMs` / `stateBatchMax` 已移除。
        #:
        #: 它们从来没有运行时消费者（``ws_config`` 只装 criticalDomains / haSyncWaitMs /
        #: replayChunkSize / coldEntityOnDemand），却在设置页暴露成「可调参数」——
        #: 用户改了不生效，比不提供更糟。合批窗口与批量上限由摄取层常量决定
        #: （见 ``live_events`` / ``state_ingress_coalesce``）。
        "wsPush": {
            "criticalDomains": list(WS_PUSH_CRITICAL_DOMAINS),
            "haSyncWaitMs": 90_000,
            "replayChunkSize": 400,
            "coldEntityOnDemand": True,
        },
        # 命令代理配置
        "commandProxy": {
            "idempotencyTtlMs": 3000,
            "idempotencyCleanupIntervalMs": 60_000,
        },
        "webrtc": {
            "iceUrls": "",
            "iceUsername": "",
            "iceCredential": "",
        },
    }


def _default_home_mode_and_media_sections() -> dict[str, Any]:
    """家庭模式 / 环境传感器映射 / 媒体播放列表 / 语音 / 语音命令默认分区。"""
    return {
        # 家庭模式配置
        "homeMode": {
            "triggerCooldownMs": 60_000,
            "applyMaxRetries": 2,
            "maxTriggerLogs": 50,
            "maxExecHistory": 100,
            "showAwayButton": True,
            "showHomeMode": True,
            # 单选语义：家只有一个当前状态（用餐 / 影音等叠加活动除外）。
            "singleActiveMode": True,
            "manualLockTtlMin": 30,
            "linkageClaimTtlMin": 15,
        },
        # 环境传感器映射（由房间目录构建）
        "envSensorMap": build_default_env_sensor_map(),
        # 媒体播放列表配置
        "mediaPlaylists": {},
        # 语音配置
        "voice": {
            "sttMode": "browser",
            "language": "zh-CN",
            "sttEntityId": "",
            "useHaConversation": False,
            "agentFallback": False,
            "dailyAdvisorSpeak": False,
            "dailyAdvisorSpeakHour": 20,
            "dailyAdvisorTtsDaytime": "",
            "dailyAdvisorTtsEvening": "",
            "interactionMode": "push",
            "wakeWordEnabled": False,
            "wakeWords": ["小智"],
            "continuousConversation": False,
            "ttsEnabled": True,
            "ttsOutputMode": "ha",
            # 服务端 TTS（智能管家播报）：引擎 / 音色 / 语速 / 音调 / OpenAI 兼容接入
            "ttsEngine": "edge",
            "ttsVoice": "zh-CN-XiaoxiaoNeural",
            "ttsRate": "+0%",
            "ttsPitch": "+0Hz",
            "ttsApiBase": "",
            "ttsApiKey": "",
            "ttsModel": "tts-1",
            # 百炼业务空间 ID（aliyun 引擎）与熔断时长（秒）：后者 30 秒对齐参考实现
            "ttsWorkspaceId": "",
            "ttsCircuitSeconds": 30,
            "ttsAlerts": dict(DEFAULT_VOICE_ALERT_RULES),
            "ttsAlertTemplates": {},
            "customTtsAlerts": [],
            "entityTtsAlerts": [],
        },
        # 语音命令列表
        "voiceCommands": [],
    }


def _default_client_power_section() -> dict[str, Any]:
    """客户端功耗上报（间隔 / 超时 / 冷却 / 联动重试）。"""
    return {
        # 客户端功耗配置
        "clientPower": {
            "enabled": DEFAULT_CLIENT_POWER_SETTINGS["enabled"],
            "reportIntervalSec": DEFAULT_CLIENT_POWER_SETTINGS["reportIntervalSec"],
            "staleTimeoutSec": DEFAULT_CLIENT_POWER_SETTINGS["staleTimeoutSec"],
            "cooldownMin": DEFAULT_CLIENT_POWER_SETTINGS["cooldownMin"],
            "linkageRetryCount": DEFAULT_CLIENT_POWER_SETTINGS["linkageRetryCount"],
            "linkageRetryDelayMs": DEFAULT_CLIENT_POWER_SETTINGS["linkageRetryDelayMs"],
            "clients": [],
        },
    }


def _default_runtime_sections() -> dict[str, Any]:
    """保留天数 / 状态存储 / WS 推送 / 命令代理 / WebRTC / 家庭模式 / 语音 / 客户端功耗默认分区。

    三个子块的 `**` 顺序即键序，调换会让配置导出的 diff 变成全量抖动。
    """
    return {
        **_default_data_pipeline_sections(),
        **_default_home_mode_and_media_sections(),
        **_default_client_power_section(),
    }


def build_default_app_config() -> dict[str, Any]:
    """返回一份全新的应用配置默认值（每次调用构造新对象，避免跨调用共享引用）。"""
    return {
        **_default_security_sections(),
        **_default_energy_and_frontend_sections(),
        **_default_device_sections(),
        **_default_runtime_sections(),
    }


#: 各配置分区默认值（模块级单例，只读使用；需要修改时先深拷贝）。
DEFAULT_APP_CONFIG: dict[str, Any] = build_default_app_config()

__all__ = [
    "DEFAULT_APP_CONFIG",
    "DEFAULT_CLIENT_POWER_SETTINGS",
    "DEFAULT_EVENT_LOG_RECORD_BLOCK_DOMAINS",
    "DEFAULT_INGRESS_COALESCE_DOMAINS",
    "DEFAULT_VOICE_ALERT_RULES",
    "build_default_app_config",
    "build_default_env_sensor_map",
]
