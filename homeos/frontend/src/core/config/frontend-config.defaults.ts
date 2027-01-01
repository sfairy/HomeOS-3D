/** 前端公开配置的代码兜底默认值（无运行期依赖，可被 runtime/store 安全引用）。 */
import { AGENT_QUICK_PROMPTS, SS_DEFAULTS } from '@/core/config/default-presets'
import { DEFAULT_VOICE_ALERT_RULES } from '@homeos/shared/notification/voice-alert'
import type { AppPublicConfig } from '@/core/config/frontend-config.types.ts'

export const FRONTEND_CONFIG_DEFAULTS: AppPublicConfig = {
  frontend: {
    apiTimeoutMs: 15000,
    apiRetryMax: 2,
    haDisconnectDebounceMs: 5000,
    initialStatesWaitMs: 8000,
    entityCacheEnabled: true,
    entityCacheMaxAgeMs: 24 * 60 * 60 * 1000,
    entityCacheSaveDebounceMs: 10_000,
    rebuildChunkSize: 500,
    rebuildDebounceMs: 50,
    maxListeners: 200,
    callDedupWindowMs: 500,
    maxRemoteNotifications: 100,
    sessionRefreshHours: 6,
    widgetPollIntervals: {},
    optimisticTtlMs: 6000,
    largeEntityThreshold: 2000,
    workerDerivedThreshold: 2000,
    initStatesBatchSize: 400,
    apiRetryDelayMs: 1000,
  },
  ui: {
    scaleBaseWidth: 1366,
    scaleBaseHeight: 1024,
    accentColor: '#f2a20d',
    // 管家快捷指令：配置里带了这个键就用配置（含空数组 = 关闭），缺省用内置默认。这里显式写一份，是为了在「未登录 / 公开配置拉取失败」时面板仍有入口可用。
    agentQuickPrompts: AGENT_QUICK_PROMPTS.map((item) => ({ ...item })),
  },
  screensaver: {
    screensaverEnabled: true,
    screensaverIdleMs: 120000,
    // 几何 / 显示默认值与面板共用一份（shared/constants/screensaver-defaults），不再各抄 25 个键。
    ...SS_DEFAULTS,
  },
  voice: {
    sttMode: 'browser',
    language: 'zh-CN',
    sttEntityId: '',
    useHaConversation: false,
    ttsEnabled: true,
    ttsOutputMode: 'ha',
    ttsMediaPlayerId: '',
    ttsMediaPlayerIds: [],
    dailyAdvisorSpeak: false,
    dailyAdvisorSpeakHour: 20,
    dailyAdvisorTtsDaytime: '',
    dailyAdvisorTtsEvening: '',
    interactionMode: 'push',
    wakeWordEnabled: false,
    continuousConversation: false,
    wakeWords: ['小智'],
    ttsAlertTemplates: {},
    customTtsAlerts: [],
    entityTtsAlerts: [],
    rooms: [],
    // 与后端 DEFAULT_NOTIFICATION_CONFIG["voice"]["ttsAlerts"] 同源（见 voice-alert.ts）。展开而不是直接引用：调用方会就地改这个对象，共享单例会被跨实例改写。
    ttsAlerts: { ...DEFAULT_VOICE_ALERT_RULES },
  },
  voiceCommands: [],
  eventLog: {
    retentionDays: 7,
    maxQueryHours: 168,
    hourOptions: [3, 6, 12, 24, 48, 72, 168],
    timelineHours: 12,
    timelineLimit: 500,
    overlayHours: 2,
  },
  energy: {
    learningPeriodDays: 7,
    chartHours: 168,
  },
  security: {
    sensorAlertCooldownSec: 60,
  },
  clientPowerWake: {
    clients: [],
  },
  other: {
    advisorTipActionsBound: [],
  },
  external: {
    weatherFallbackEntityId: '',
  },
  homeTimezone: 'Asia/Shanghai',
  roomMeta: {
    roomLabels: {},
    deviceGroupLabels: { other: '其他' },
  },
}
