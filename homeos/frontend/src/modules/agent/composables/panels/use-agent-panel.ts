import { computed, ref, watch, onMounted, reactive } from 'vue'
import {
  type AgentPingResult,
  agentPing,
  channelsStatus,
  testAgentModel,
  type AgentModelTestStatus,
  type ChannelsStatusResult,
} from '@/modules/agent/api/agent'
import { getApiErrorMessage } from '@/core/base/error-message'
import {
  Activity,
  BellRing,
  Bot,
  Brain,
  CalendarClock,
  CircleCheck,
  GraduationCap,
  Languages,
  MessageCircle,
  MessageSquare,
  ScrollText,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wrench,
  Zap,
} from '@lucide/vue'
import { useChromeStore } from '../../../../core/state/chrome-store'
import { useLayoutStore } from '@/modules/layout/layout.store.ts'
import { clonePlain } from '@/core/format/values'
import { useRegisterSettingsTabPending } from '@/modules/layout/pending'
import { getDefaultLayout } from '@/modules/layout/defaults'
import { SETTINGS_ROUTES } from '@/core/registry/settings-route'
import type {
  AgentCompanionConfig,
  AgentConfig,
  AgentProactiveConfig,
  SceneVoiceControl,
} from '@/modules/layout/layout-config'
import { normalizeAgentCompanion, resolveAgentCompanionPosition } from '@/modules/layout'
import { readAgentQuickPrompts as AGENT_CHAT_QUICK_PROMPTS } from '../../model/chat'

import { useAgentPanelChat } from './use-agent-panel-chat'
import {
  AGENT_PROVIDER_PRESETS,
  AGENT_SECRET_MASK,
  agentQuickPromptsDirty,
  agentQuickPromptsRevert,
  type ChannelDraft,
  type IntentGateMode,
  clampInt,
  clampNumber,
  isAgentMockProvider,
  isAgentSecretMasked,
  normalizeIntentGateMode,
  numberOr,
  readWatchdog,
  toneFromAgentClass,
  useAgentModelStats,
} from '../../model/panels/agent-panel-model'
export {
  AGENT_PROVIDER_PRESETS,
  agentQuickPromptsDirty,
  agentQuickPromptsRevert,
  chatOutcomeLabel,
  chatOutcomeTone,
  isAgentMockProvider,
} from '../../model/panels/agent-panel-model'
export type { ChatLogEntry } from './use-agent-panel-chat'

/** 智能管家设置面板：聚合模型配置草稿、通知渠道、管家对话与连通性检测，供 AgentPanel.vue 使用 */
export function useSettingsAgentPanel(props: { activeTab: string }) {
  const layoutStore = useLayoutStore()
  const chrome = useChromeStore()
  const showApiKey = ref(false)
  /** 已配置密钥时默认展示「已加密存储」；点「更换」后进入明文输入 */
  const editingApiKey = ref(false)
  const section = ref('model')
  const subnavSections = [
    { id: 'model', label: '模型配置', icon: Sparkles },
    { id: 'scene-voice', label: '场景语音', icon: ShieldAlert },
    { id: 'device-scope', label: '设备范围', icon: ShieldCheck },
    { id: 'companion', label: '悬浮伴侣', icon: Bot },
    { id: 'proactive', label: '主动管家', icon: BellRing },
    { id: 'policies', label: '家规', icon: ScrollText },
    { id: 'schedules', label: '计划任务', icon: CalendarClock },
    { id: 'diagnostics', label: '诊断日志', icon: Activity },
    { id: 'memory', label: '长期记忆', icon: Brain },
    { id: 'learning', label: '学习调优', icon: GraduationCap },
    { id: 'channels', label: '消息通道', icon: MessageSquare },
    { id: 'chat', label: '对话', icon: MessageCircle },
  ]

  const providerPresets = AGENT_PROVIDER_PRESETS
  /** 快捷指令随 `ui.agentQuickPrompts` 热更新：设置页改完保存后这里立刻跟着变 */
  const chatQuickPrompts = computed(() => AGENT_CHAT_QUICK_PROMPTS())
  /** 会话空态提示：清单被用户清空时，不能再让人去「点一条预设」 */
  const chatEmptyHint = computed(() =>
    chatQuickPrompts.value.length
      ? '先点一条预设执行，再追问「那把它关掉」，验证多轮理解'
      : '直接输入指令开始对话；快捷指令已在下方「快捷指令」卡片里清空',
  )

  function emptyAgent(): AgentConfig {
    return { ...getDefaultLayout().agentConfig! }
  }

  /** 场景语音控制草稿：字段缺失或格式非法时回退为「全禁 + 空清单」 */
  function readSceneVoiceControl(): SceneVoiceControl {
    const raw = layoutStore.layoutConfig?.agentConfig?.sceneVoiceControl
    if (!raw || typeof raw !== 'object') return { enabled: false, allow: [] }
    const allow = Array.isArray(raw.allow) ? raw.allow.map((id) => String(id ?? '').trim()).filter(Boolean) : []
    return { enabled: raw.enabled === true, allow }
  }

  /** 主动管家草稿：嵌套字段逐个兜底，避免旧布局缺字段导致 NaN */
  function readProactive(): AgentProactiveConfig {
    const d = getDefaultLayout().agentConfig!.proactive!
    const raw = layoutStore.layoutConfig?.agentConfig?.proactive
    if (!raw || typeof raw !== 'object') return { ...d }
    return {
      enabled: raw.enabled === true,
      intervalSeconds: Math.max(60, numberOr(raw.intervalSeconds, d.intervalSeconds)),
      cooldownSeconds: Math.max(60, numberOr(raw.cooldownSeconds, d.cooldownSeconds)),
      quietStart: clampInt(raw.quietStart, d.quietStart, 0, 23),
      // 分钟粒度：旧布局缺字段时沿用默认（23:30），不能在保存时静默写回整点
      quietStartMinute: clampInt(raw.quietStartMinute, d.quietStartMinute, 0, 59),
      quietEnd: clampInt(raw.quietEnd, d.quietEnd, 0, 23),
      quietEndMinute: clampInt(raw.quietEndMinute, d.quietEndMinute, 0, 59),
      energyMultiplier: Math.max(1, numberOr(raw.energyMultiplier, d.energyMultiplier)),
      minEnergyKwh: Math.max(0, numberOr(raw.minEnergyKwh, d.minEnergyKwh)),
      forecastSlots: clampInt(raw.forecastSlots, d.forecastSlots, 1, 12),
      forecastPopThreshold: clampNumber(raw.forecastPopThreshold, d.forecastPopThreshold, 0, 1),
      ...readWatchdog(raw, d),
    }
  }

  /** 悬浮伴侣草稿：这里只做展示配置，关掉只是收起入口，不影响后端能力 */
  function readCompanion(): AgentCompanionConfig {
    return normalizeAgentCompanion(layoutStore.layoutConfig?.agentConfig?.companion)
  }

  /** Agent 专属设备白名单：非法项丢弃，空列表 = 不额外限制 */
  function readDeviceAllowlist(): string[] {
    const raw = layoutStore.layoutConfig?.agentConfig?.deviceAllowlist
    if (!Array.isArray(raw)) return []
    const seen = new Set<string>()
    for (const item of raw) {
      const id = String(item ?? '').trim()
      if (id) seen.add(id)
    }
    return [...seen].slice(0, 200)
  }

  function readAgent(): AgentConfig {
    return {
      ...emptyAgent(),
      ...(layoutStore.layoutConfig?.agentConfig || {}),
      sceneVoiceControl: readSceneVoiceControl(),
      proactive: readProactive(),
      companion: readCompanion(),
      deviceAllowlist: readDeviceAllowlist(),
    }
  }

  function emptyChannels(): ChannelDraft {
    const d = getDefaultLayout().channelConfig!
    return {
      email: { ...d.email! },
      webpush: { ...d.webpush! },
      wecom: { ...d.wecom! },
    }
  }

  function readChannels(): ChannelDraft {
    const base = emptyChannels()
    const cur = layoutStore.layoutConfig?.channelConfig
    return {
      email: { ...base.email, ...(cur?.email || {}) },
      webpush: { ...base.webpush, ...(cur?.webpush || {}) },
      wecom: { ...base.wecom, ...(cur?.wecom || {}) },
    }
  }

  /** 用户是否已动过悬浮伴侣表单：动过就不再被异步到达的布局覆盖 */
  const companionTouched = ref(false)

  const agentDraft = reactive<AgentConfig>(readAgent())
  const channelDraft = reactive<ChannelDraft>(readChannels())
  const channelStatus = ref<ChannelsStatusResult | null>(null)
  const statusLoading = ref(false)
  const baseline = ref('')
  const pending = computed(() =>
    JSON.stringify({ agent: agentDraft, channels: channelDraft }) !== baseline.value ? 1 : 0,
  )
  /** 服务端已存密钥（脱敏占位或 apiKeyConfigured），且用户未点「更换」 */
  const apiKeyLocked = computed(
    () => !editingApiKey.value && (agentDraft.apiKeyConfigured === true || isAgentSecretMasked(agentDraft.apiKey)),
  )

  /** 进入更换模式：清空占位符，避免「显示」只能看到 •••••••• */
  function beginEditApiKey() {
    editingApiKey.value = true
    agentDraft.apiKey = ''
    showApiKey.value = false
  }
  const saving = ref(false)
  const saveTip = ref('')
  const saveTipOk = ref(true)
  const pinging = ref(false)
  const pingInfo = ref<AgentPingResult | null>(null)
  /** 模型连接自检：先测后存，草稿里的 base/model/key 不落库。 */
  const testingModel = ref(false)
  const modelTestStatus = ref<AgentModelTestStatus | ''>('')
  const modelTestTip = ref('')

  /** 自检状态 → 人话。分开显示「认证失败 / 模型不可用 / 超时」才有助于排障。 */
  const MODEL_TEST_MESSAGES: Record<AgentModelTestStatus, string> = {
    success: '连接正常，模型可用',
    invalidInput: '请检查 API 地址、模型名与 API Key 格式（仅支持 ASCII 字符）',
    missingKey: '缺少 API Key（内网地址或自定义 provider 可免密钥）',
    authentication: '认证失败：API Key 无效或无权限',
    modelUnavailable: '模型不存在或该 Key 无权访问',
    timeout: '连接超时：检查网络或 API 地址',
    rateLimited: '被上游限流，请稍后再试',
    providerError: '上游返回错误，请检查服务商状态',
    invalidResponse: '上游返回了无法解析的响应',
    endpoint: '连不上 API 地址',
  }

  async function testModelConnection() {
    if (testingModel.value) return
    const apiBase = String(agentDraft.apiBase || '').trim()
    const model = String(agentDraft.model || '').trim()
    if (!apiBase || !model) {
      modelTestStatus.value = 'invalidInput'
      modelTestTip.value = MODEL_TEST_MESSAGES.invalidInput
      return
    }
    testingModel.value = true
    modelTestStatus.value = ''
    modelTestTip.value = ''
    try {
      // 已保存密钥在前端是脱敏占位（••••••••）或为空：测试连接时用后端约定的 ASCII 掩码占位
      // 告诉后端「沿用已保存密钥」，不要把非 ASCII 圆点字符发过去拼进 Authorization 请求头。
      const rawKey = String(agentDraft.apiKey || '')
      const apiKey = apiKeyLocked.value || isAgentSecretMasked(rawKey) ? '********' : rawKey
      const status = await testAgentModel({
        apiBase,
        model,
        apiKey,
        provider: agentDraft.provider,
      })
      modelTestStatus.value = status
      modelTestTip.value = MODEL_TEST_MESSAGES[status] || '测试失败'
    } catch (err) {
      modelTestStatus.value = 'providerError'
      modelTestTip.value = getApiErrorMessage(err, '测试连接失败')
    } finally {
      testingModel.value = false
    }
  }

  const envHealthHref = computed(() => SETTINGS_ROUTES.envHealth())

  const providerLabel = computed(
    () => providerPresets.find((p) => p.id === agentDraft.provider)?.label ?? agentDraft.provider,
  )
  const isMockProvider = computed(() =>
    isAgentMockProvider({
      draftProvider: agentDraft.provider,
      pingProvider: pingInfo.value?.provider,
      pingReady: pingInfo.value?.ready,
      apiKey: agentDraft.apiKey,
      apiKeyConfigured: agentDraft.apiKeyConfigured,
    }),
  )
  const languageLabel = computed(() => (agentDraft.language === 'zh' ? '中文' : 'English'))
  const chatFlowModelLabel = computed(() => agentDraft.model || providerLabel.value)

  const chat = useAgentPanelChat({
    isMockProvider,
    pending,
    pingInfo,
  })

  const {
    modelStatProvider,
    modelStatReadyLabel,
    modelStatReadyClass,
    modelStatReadyValClass,
    modelStatDetail,
    usageTodayLabel,
    modelUsagePercent,
  } = useAgentModelStats({ pending, pingInfo, providerLabel })

  /** 场景语音控制总开关。关闭时**不**清空草稿里的清单：那会让「误触关→再开」在下次保存时静默丢掉用户精心勾选的全部场景（数据丢失不可撤销）。 */
  const sceneVoiceEnabled = computed<boolean>({
    get: () => agentDraft.sceneVoiceControl?.enabled === true,
    set: (enabledValue) => {
      if (!agentDraft.sceneVoiceControl) agentDraft.sceneVoiceControl = { enabled: false, allow: [] }
      agentDraft.sceneVoiceControl.enabled = enabledValue === true
    },
  })

  /** 允许语音触发的场景 / 脚本实体清单（v-model 绑定 EntityMultiSelect） */
  const sceneVoiceAllow = computed<string[]>({
    get: () => agentDraft.sceneVoiceControl?.allow ?? [],
    set: (allowListValue) => {
      if (!agentDraft.sceneVoiceControl) agentDraft.sceneVoiceControl = { enabled: false, allow: [] }
      agentDraft.sceneVoiceControl.allow = Array.isArray(allowListValue) ? [...allowListValue] : []
    },
  })

  /** 清单内可被语音触发的数量（供面板统计展示） */
  const sceneVoiceAllowCount = computed(() => sceneVoiceAllow.value.length)

  /** Agent 专属设备白名单（空 = 不额外限制，v-model 绑定 EntityMultiSelect） */
  const deviceAllowlist = computed<string[]>({
    get: () => agentDraft.deviceAllowlist ?? [],
    set: (deviceAllowlistValue) => {
      agentDraft.deviceAllowlist = Array.isArray(deviceAllowlistValue) ? [...deviceAllowlistValue] : []
    },
  })
  const deviceAllowlistCount = computed(() => deviceAllowlist.value.length)

  /** 意图门模式（默认 shadow：只记录不拦截；切 enforce 前先看 /agent/intent/replay） */
  const intentGateMode = computed<IntentGateMode>({
    get: () => normalizeIntentGateMode(agentDraft.intentGate?.mode),
    set: (modeValue) => {
      agentDraft.intentGate = { mode: normalizeIntentGateMode(modeValue) }
    },
  })

  /** 联网搜索开关（默认开启：后两级搜索源无需密钥；关闭后工具直接返回未启用） */
  const webSearchEnabled = computed<boolean>({
    get: () => agentDraft.webSearchEnabled !== false,
    set: (enabledValue) => {
      agentDraft.webSearchEnabled = enabledValue === true
    },
  })

  /** 悬浮伴侣当前值：没动过表单就读布局里的真实值，动过就读草稿。面板可能先于布局加载挂载（硬刷新 /settings），只读草稿会显示成默认值，和仪表盘上实际停靠的位置对不上。 */
  function effectiveCompanion(): AgentCompanionConfig {
    return companionTouched.value ? normalizeAgentCompanion(agentDraft.companion) : readCompanion()
  }

  /** 改一项就把整份配置写回草稿：夹紧规则统一走 normalizeAgentCompanion */
  function patchCompanion(patch: Partial<AgentCompanionConfig>): void {
    companionTouched.value = true
    agentDraft.companion = normalizeAgentCompanion({ ...effectiveCompanion(), ...patch })
  }

  /** 悬浮伴侣开关：写入草稿，保存时随 agentConfig 一起落库 */
  const companionEnabled = computed<boolean>({
    get: () => effectiveCompanion().enabled,
    set: (enabledValue) => patchCompanion({ enabled: enabledValue === true }),
  })

  /** 当前落点（两轴都已归一到 0-100） */
  function effectiveCompanionPosition() {
    return resolveAgentCompanionPosition(effectiveCompanion())
  }

  /** 是否已经拖过 / 自定义过位置（决定设置页是否提示「恢复默认位置」） */
  const companionPositionCustomized = computed(() => {
    const cfg = effectiveCompanion()
    const defaults = getDefaultLayout().agentConfig!.companion!
    return cfg.xPercent !== defaults.xPercent || cfg.yPercent !== defaults.yPercent
  })

  /** 水平位置：改一轴时把另一轴也落成数字，避免只存了一半的自由位置 */
  const companionXPercent = computed<number>({
    get: () => Math.round(effectiveCompanionPosition().xPercent),
    set: (value) =>
      patchCompanion({
        xPercent: Number(value),
        yPercent: effectiveCompanionPosition().yPercent,
      }),
  })

  /** 垂直位置：0% 贴顶、100% 贴底，与仪表盘拖动共用同一坐标 */
  const companionYPercent = computed<number>({
    get: () => Math.round(effectiveCompanionPosition().yPercent),
    set: (value) =>
      patchCompanion({
        xPercent: effectiveCompanionPosition().xPercent,
        yPercent: Number(value),
      }),
  })

  /** 恢复默认位置：左侧 3%、垂直 60% */
  function resetCompanionPosition(): void {
    companionTouched.value = true
    const defaults = getDefaultLayout().agentConfig!.companion!
    agentDraft.companion = {
      enabled: effectiveCompanion().enabled,
      xPercent: defaults.xPercent,
      yPercent: defaults.yPercent,
    }
  }

  function buildAgentPayload() {
    return {
      provider: agentDraft.provider,
      // 「更换」后未输入新密钥时回传脱敏占位，避免空串覆盖服务端明文
      apiKey: editingApiKey.value && !String(agentDraft.apiKey || '').trim() ? AGENT_SECRET_MASK : agentDraft.apiKey,
      apiBase: agentDraft.apiBase,
      model: agentDraft.model,
      language: agentDraft.language,
      // 只用于本地展示「密钥已就绪」，后端保存时会 pop 掉；一起写入是为了避免保存瞬间layoutConfig.agentConfig 少一个字段、被全局快照记成「未保存」。
      apiKeyConfigured: Boolean(String(agentDraft.apiKey || '').trim()) || agentDraft.apiKeyConfigured === true,
      systemPrompt: agentDraft.systemPrompt || '',
      mcpGatewaySecret: agentDraft.mcpGatewaySecret || '',
      mcpActorUserId: agentDraft.mcpActorUserId || '',
      // 场景语音控制：清单原样保留（含总开关关闭时）。放行与否只看 enabled —— 后端闸门 isSceneVoiceAllowed 已强制要求 enabled===true，关闭时清单一律无效，因此保留清单不降低安全性，却能避免「误触开关→保存」丢数据。
      sceneVoiceControl: {
        enabled: agentDraft.sceneVoiceControl?.enabled === true,
        allow: (agentDraft.sceneVoiceControl?.allow ?? []).map((id) => String(id ?? '').trim()).filter(Boolean),
      },
      // 主动管家：保留完整频控参数；back-end 默认关闭，只有 enabled===true 才巡检
      proactive: buildProactivePayload(),
      // 联网搜索：默认开启；关闭后 web_search 工具直接返回未启用
      webSearchEnabled: webSearchEnabled.value,
      // 悬浮伴侣：与 agentConfig 同一次保存，避免改完位置又被旧 payload 覆盖
      companion: effectiveCompanion(),
      // Agent 专属设备白名单：空 = 不额外限制；后端与用户 ACL 取交集
      deviceAllowlist: (agentDraft.deviceAllowlist ?? [])
        .map((id) => String(id ?? '').trim())
        .filter(Boolean)
        .slice(0, 200),
      // 意图门：默认 shadow；enforce 会拦截规则型表达的一次性执行
      intentGate: { mode: normalizeIntentGateMode(intentGateMode.value) },
    }
  }

  /** 主动管家 + 看门狗：保存前的夹紧快照（保持 saveConfig 线性） */
  function buildProactivePayload(): AgentProactiveConfig {
    const raw = agentDraft.proactive
    const d = getDefaultLayout().agentConfig!.proactive!
    return {
      enabled: raw?.enabled === true,
      intervalSeconds: clampInt(raw?.intervalSeconds, d.intervalSeconds, 60, 86400),
      cooldownSeconds: clampInt(raw?.cooldownSeconds, d.cooldownSeconds, 60, 86400),
      quietStart: clampInt(raw?.quietStart, d.quietStart, 0, 23),
      quietStartMinute: clampInt(raw?.quietStartMinute, d.quietStartMinute, 0, 59),
      quietEnd: clampInt(raw?.quietEnd, d.quietEnd, 0, 23),
      quietEndMinute: clampInt(raw?.quietEndMinute, d.quietEndMinute, 0, 59),
      energyMultiplier: Math.max(1, numberOr(raw?.energyMultiplier, d.energyMultiplier)),
      minEnergyKwh: Math.max(0, numberOr(raw?.minEnergyKwh, d.minEnergyKwh)),
      forecastSlots: clampInt(raw?.forecastSlots, d.forecastSlots, 1, 12),
      forecastPopThreshold: clampNumber(raw?.forecastPopThreshold, d.forecastPopThreshold, 0, 1),
      watchdogEnabled: raw?.watchdogEnabled === true,
      motionIdleMinutes: clampInt(raw?.motionIdleMinutes, d.motionIdleMinutes, 1, 1440),
      idleDeviceMinutes: clampInt(raw?.idleDeviceMinutes, d.idleDeviceMinutes, 1, 1440),
      idleSwitchMinutes: clampInt(raw?.idleSwitchMinutes, d.idleSwitchMinutes, 1, 1440),
      autoCloseEnabled: raw?.autoCloseEnabled === true,
      maxAutoCloseDevices: clampInt(raw?.maxAutoCloseDevices, d.maxAutoCloseDevices, 1, 20),
    }
  }

  /** 主动管家草稿：readAgent 已补全默认值，这里只做非空断言供模板 v-model 使用 */
  const proactive = computed(() => {
    if (!agentDraft.proactive) {
      agentDraft.proactive = { ...getDefaultLayout().agentConfig!.proactive! }
    }
    return agentDraft.proactive
  })

  /** 分钟输入 → 秒存储（Vue 模板只负责把 Event 交进来） */
  function setProactiveMinutes(field: 'intervalSeconds' | 'cooldownSeconds', event: Event): void {
    const minutes = Number((event.target as HTMLInputElement).value)
    if (!Number.isFinite(minutes)) return
    proactive.value[field] = Math.min(1440, Math.max(1, minutes)) * 60
  }

  /** 百分比输入 → 0-1 存储 */
  function setProactivePercent(event: Event): void {
    const percent = Number((event.target as HTMLInputElement).value)
    if (!Number.isFinite(percent)) return
    proactive.value.forecastPopThreshold = Math.min(100, Math.max(0, percent)) / 100
  }

  /** 免打扰时间：小时 + 分钟合成 `<input type="time">` 的 HH:MM */
  function quietTimeLabel(kind: 'start' | 'end'): string {
    const hour = kind === 'start' ? proactive.value.quietStart : proactive.value.quietEnd
    const minute = kind === 'start' ? proactive.value.quietStartMinute : proactive.value.quietEndMinute
    return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
  }

  /** 时间输入 → 小时 + 分钟两个字段（后端按家庭时区判定，分钟粒度必须落库） */
  function setQuietTime(kind: 'start' | 'end', event: Event): void {
    const match = /^(\d{1,2}):(\d{1,2})$/.exec(String((event.target as HTMLInputElement).value || '').trim())
    if (!match) return
    const hour = Math.min(23, Math.max(0, Number(match[1])))
    const minute = Math.min(59, Math.max(0, Number(match[2])))
    if (kind === 'start') {
      proactive.value.quietStart = hour
      proactive.value.quietStartMinute = minute
      return
    }
    proactive.value.quietEnd = hour
    proactive.value.quietEndMinute = minute
  }

  const modelFlowSteps = computed(() => [
    { label: '自然语言', meta: languageLabel.value, icon: Languages, tone: 'in' as const },
    {
      label: '大模型',
      meta: agentDraft.model || providerLabel.value,
      icon: Sparkles,
      tone: 'mid' as const,
    },
    { label: '工具调用', meta: 'HA 实体 · 场景', icon: Wrench, tone: 'amber' as const },
    { label: '智能回复', meta: '多轮追问', icon: MessageCircle, tone: 'out' as const },
  ])

  const chatFlowSteps = computed(() => [
    { label: '自然语言', meta: '输入指令', icon: MessageSquare, tone: 'in' as const },
    { label: '快路径', meta: '缓存 · 温湿度', icon: Zap, tone: 'sky' as const },
    { label: '大模型', meta: chatFlowModelLabel.value, icon: Sparkles, tone: 'mid' as const },
    { label: '执行反馈', meta: '工具 · 播报', icon: CircleCheck, tone: 'out' as const },
  ])

  function applyPreset(providerId?: string | number) {
    const id = String(providerId ?? agentDraft.provider)
    const p = providerPresets.find((x) => x.id === id)
    if (!p || id === 'custom') return
    if (p.apiBase) agentDraft.apiBase = p.apiBase
    if (p.model) agentDraft.model = p.model
  }

  function snapshotBaseline() {
    baseline.value = JSON.stringify({
      agent: clonePlain(agentDraft),
      channels: clonePlain(channelDraft),
    })
  }

  function resetDraft() {
    Object.assign(agentDraft, readAgent())
    companionTouched.value = false
    const ch = readChannels()
    Object.assign(channelDraft.email, ch.email)
    Object.assign(channelDraft.webpush, ch.webpush)
    Object.assign(channelDraft.wecom, ch.wecom)
    editingApiKey.value = false
    showApiKey.value = false
    snapshotBaseline()
    saveTip.value = ''
  }

  async function refreshChannelStatus() {
    statusLoading.value = true
    try {
      channelStatus.value = await channelsStatus()
    } catch {
      channelStatus.value = null
    } finally {
      statusLoading.value = false
    }
  }

  /** 保存成功后的密钥收尾：接口 / MCP 网关都不在内存里留明文。 */
  function maskSavedMcpSecret(): void {
    if (!String(agentDraft.mcpGatewaySecret || '').trim()) return
    agentDraft.mcpGatewaySecret = AGENT_SECRET_MASK
    // 保存成功后的脱敏占位符不是用户编辑：写进 layoutConfig 不能把刚清掉的 dirty 又点亮
    layoutStore.runWithoutDirtyTracking(() => {
      const saved = layoutStore.layoutConfig.agentConfig
      if (saved) saved.mcpGatewaySecret = AGENT_SECRET_MASK
    })
  }

  async function saveConfig() {
    saving.value = true
    saveTip.value = ''
    try {
      // 布局未加载完成时 layoutConfig 还是默认值：此时保存会把默认的 provider / model 写回服务端（apiKey 虽然会被后端密钥兜底保留，其它字段仍会被静默覆盖）。
      if (!layoutStore.isConfigLoaded) {
        throw new Error('布局尚未加载完成，请稍后再保存')
      }
      layoutStore.layoutConfig.agentConfig = buildAgentPayload()
      layoutStore.layoutConfig.channelConfig = {
        email: { ...channelDraft.email },
        webpush: { ...channelDraft.webpush },
        wecom: { ...channelDraft.wecom },
      }
      const ok = await layoutStore.saveLayout(true)
      if (!ok) throw new Error('保存失败')
      // 保存成功后恢复锁定态：接口不会回传明文，避免误以为「显示」能看到原密钥
      const keyKeptOrSet = Boolean(String(agentDraft.apiKey || '').trim()) || agentDraft.apiKeyConfigured === true
      if (keyKeptOrSet || editingApiKey.value) {
        if (keyKeptOrSet) {
          agentDraft.apiKey = AGENT_SECRET_MASK
          agentDraft.apiKeyConfigured = true
          if (layoutStore.layoutConfig.agentConfig) {
            layoutStore.runWithoutDirtyTracking(() => {
              if (!layoutStore.layoutConfig.agentConfig) return
              layoutStore.layoutConfig.agentConfig.apiKey = AGENT_SECRET_MASK
              layoutStore.layoutConfig.agentConfig.apiKeyConfigured = true
            })
          }
        } else {
          agentDraft.apiKey = ''
          agentDraft.apiKeyConfigured = false
        }
        editingApiKey.value = false
        showApiKey.value = false
      }
      // MCP 网关密钥同样不回显明文：保存成功后换成占位符，避免长期留在内存 / DOM 里。
      maskSavedMcpSecret()
      snapshotBaseline()
      saveTipOk.value = true
      saveTip.value = '已保存。大模型与消息通道将自动热更新。'
      chrome.notify('智能管家配置已保存', 'success')
      await Promise.all([refreshPing(), refreshChannelStatus()])
    } catch (e: unknown) {
      saveTipOk.value = false
      const msg = getApiErrorMessage(e, '保存失败')
      saveTip.value = msg
      chrome.notify(msg, 'error')
    } finally {
      saving.value = false
    }
  }

  async function refreshPing() {
    pinging.value = true
    try {
      const info = await agentPing()
      pingInfo.value = info
      if (pending.value > 0) {
        chrome.notify(
          `检测完成：当前生效的仍是上次已保存配置（${info.provider}，${info.ready ? '已就绪' : '未就绪'}）。请先保存表单后再检测。`,
          'warning',
          6000,
        )
      } else if (info.ready) {
        chrome.notify(`智能管家就绪（${info.provider}）`, 'success')
      } else {
        chrome.notify(`智能管家未就绪（${info.provider}）。请确认已保存有效接口密钥后再试。`, 'warning', 6000)
      }
    } catch (e: unknown) {
      pingInfo.value = { ok: false, provider: 'unknown', ready: false }
      chrome.notify(`检测失败：${getApiErrorMessage(e, '请稍后重试')}`, 'error')
    } finally {
      pinging.value = false
    }
  }

  watch(
    () => props.activeTab,
    (tab) => {
      if (tab === 'agent') {
        resetDraft()
      }
    },
  )

  /** 布局加载完成 = 配置真源可用（硬刷新 / 切换显示方案 / 断线后重载）。面板可能先于 loadConfig 挂载，此时 readAgent() 读到的是默认值；不重读草稿的话，界面会显示默认配置（保存还会把默认值写回服务端）。 */
  watch(
    () => layoutStore.isConfigLoaded,
    (loaded) => {
      if (loaded) resetDraft()
    },
    { immediate: true },
  )

  onMounted(() => {
    void refreshPing()
    void refreshChannelStatus()
  })

  /** 未保存确认：layout 表单 + 快捷指令子卡（app config，另一条保存链路）。只在这里注册一次 —— 子卡自己再按同一个 tab id 注册，两个 watch 会互相覆盖pendingByTab，出现「明明改了却提示没有未保存」。 */
  useRegisterSettingsTabPending(
    'agent',
    () => pending.value > 0 || agentQuickPromptsDirty.value,
    () => {
      resetDraft()
      agentQuickPromptsRevert.value?.()
    },
  )

  return {
    showApiKey,
    apiKeyLocked,
    beginEditApiKey,
    section,
    subnavSections,
    providerPresets,
    chatQuickPrompts,
    chatEmptyHint,
    agentDraft,
    channelDraft,
    channelStatus,
    statusLoading,
    refreshChannelStatus,
    pending,
    saving,
    saveTip,
    saveTipOk,
    pinging,
    testingModel,
    modelTestStatus,
    modelTestTip,
    testModelConnection,
    ...chat,
    envHealthHref,
    isMockProvider,
    languageLabel,
    sceneVoiceEnabled,
    companionEnabled,
    companionXPercent,
    companionYPercent,
    companionPositionCustomized,
    resetCompanionPosition,
    sceneVoiceAllow,
    sceneVoiceAllowCount,
    deviceAllowlist,
    deviceAllowlistCount,
    webSearchEnabled,
    intentGateMode,
    proactive,
    setProactiveMinutes,
    setProactivePercent,
    quietTimeLabel,
    setQuietTime,
    toneFromAgentClass,
    modelFlowSteps,
    chatFlowSteps,
    modelStatProvider,
    modelStatReadyLabel,
    modelStatReadyClass,
    modelStatReadyValClass,
    modelStatDetail,
    usageTodayLabel,
    modelUsagePercent,
    applyPreset,
    resetDraft,
    saveConfig,
    refreshPing,
  }
}
