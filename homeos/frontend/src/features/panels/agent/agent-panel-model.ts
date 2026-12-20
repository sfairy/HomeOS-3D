import { computed, ref, type Ref } from 'vue'
import type { AgentPingResult } from '@/domain/api/agent'
import { AGENT_PROVIDER_LABELS, agentProviderLabel } from '../../../domain/agent/chat'
import { clamp } from '@homeos/shared/math/clamp'
import type { AgentProactiveConfig, ChannelConfig } from '@/kernel/layout-config'

/** 智能管家设置面板：纯辅助 / 常量 */

/** 统计卡片色调（与 FlowStat.vue 的 FlowStatTone 保持对齐） */
export type FlowStatTone = 'accent' | 'secondary' | 'emerald' | 'amber' | 'sky' | 'rose' | 'violet'

export function mapFlowStatTone(cls: string): FlowStatTone {
  if (cls.includes('emerald') || cls.includes('green')) return 'emerald'
  if (cls.includes('amber') || cls.includes('yellow') || cls.includes('warn')) return 'amber'
  if (cls.includes('rose') || cls.includes('red') || cls.includes('danger')) return 'rose'
  if (cls.includes('violet') || cls.includes('indigo') || cls.includes('purple')) return 'violet'
  if (cls.includes('secondary') || cls.includes('slate') || cls.includes('muted')) return 'secondary'
  if (cls.includes('accent')) return 'accent'
  return 'sky'
}

/** GET 脱敏占位符（与后端 CONFIG_MASK_PLACEHOLDER 对齐） */
export const AGENT_SECRET_MASK = '••••••••'

/** 是否为脱敏占位（接口不会回传明文密钥） */
export function isAgentSecretMasked(val: unknown): boolean {
  const key = String(val ?? '').trim()
  return key === AGENT_SECRET_MASK || key === '********'
}

/** Agent Mock / 演示模式判定（设置页与单测共用） */
export function isAgentMockProvider(opts: {
  draftProvider?: string | null
  pingProvider?: string | null
  pingReady?: boolean | null
  apiKey?: string | null
  apiKeyConfigured?: boolean | null
}): boolean {
  if (String(opts.draftProvider || '').toLowerCase() === 'mock') return true
  if (String(opts.pingProvider || '').toLowerCase() === 'mock') return true
  const hasKey =
    opts.apiKeyConfigured === true || (Boolean(String(opts.apiKey || '').trim()) && !isAgentSecretMasked(opts.apiKey))
  if (opts.pingReady === false && !hasKey) return true
  return false
}

/** 厂商展示名与对话面板顶栏共用一张表，避免同一家在两个页面叫不同名字 */
export const AGENT_PROVIDER_PRESETS = [
  {
    id: 'deepseek',
    label: AGENT_PROVIDER_LABELS.deepseek,
    apiBase: 'https://api.deepseek.com',
    model: 'deepseek-v4-flash',
  },
  {
    id: 'doubao',
    label: AGENT_PROVIDER_LABELS.doubao,
    apiBase: 'https://ark.cn-beijing.volces.com/api/v3',
    model: '',
  },
  { id: 'minimax', label: AGENT_PROVIDER_LABELS.minimax, apiBase: 'https://api.minimax.chat/v1', model: '' },
  {
    id: 'qwen',
    label: AGENT_PROVIDER_LABELS.qwen,
    apiBase: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: '',
  },
  { id: 'moonshot', label: AGENT_PROVIDER_LABELS.moonshot, apiBase: 'https://api.moonshot.cn/v1', model: '' },
  { id: 'custom', label: AGENT_PROVIDER_LABELS.custom, apiBase: '', model: '' },
  { id: 'mock', label: '演示（无密钥）', apiBase: '', model: '' },
]

export { readAgentQuickPrompts as AGENT_CHAT_QUICK_PROMPTS } from '../../../domain/agent/chat'

/** 快捷指令子卡（存在 app config `ui` 分区）的未保存状态与回滚入口。 */
export const agentQuickPromptsDirty = ref(false)
export const agentQuickPromptsRevert = ref<(() => void) | null>(null)

export function chatOutcomeLabel(outcome: string) {
  if (outcome === 'success') return '已执行'
  if (outcome === 'answer') return '已回复'
  if (outcome === 'blocked') return '已拦截'
  if (outcome === 'failed') return '失败'
  if (outcome === 'error') return '错误'
  return outcome
}

export function chatOutcomeTone(outcome?: string): FlowStatTone {
  if (outcome === 'success' || outcome === 'answer') return 'emerald'
  if (outcome === 'blocked') return 'amber'
  if (outcome === 'failed' || outcome === 'error') return 'rose'
  return 'sky'
}

export function toneFromAgentClass(cls: string): FlowStatTone {
  if (cls.includes('emerald')) return 'emerald'
  if (cls.includes('amber')) return 'amber'
  if (cls.includes('violet') || cls.includes('indigo') || cls.includes('purple')) return 'violet'
  if (cls.includes('rose') || cls.includes('danger')) return 'rose'
  if (cls.includes('accent')) return 'sky'
  if (cls.includes('secondary') || cls.includes('slate')) return 'secondary'
  return mapFlowStatTone(cls)
}

/** 智能管家设置：模型就绪统计派生 */

export type AgentUsageToday = NonNullable<AgentPingResult['usageToday']>

/** 今日 token 预算使用率（0-100）；未配置预算时返回 null，侧栏进度条据此隐藏 */
function usagePercentOf(usage: AgentUsageToday | null | undefined): number | null {
  const budget = usage?.dailyTokenBudget ?? 0
  return budget > 0 && usage ? Math.round((usage.totalTokens / budget) * 100) : null
}

export function useAgentModelStats(opts: {
  pending: Ref<number>
  pingInfo: Ref<AgentPingResult | null>
  providerLabel: Ref<string>
}) {
  const { pending, pingInfo, providerLabel } = opts
  const modelStatProvider = computed(() => {
    if (pending.value > 0) return providerLabel.value
    // ping 回的是 provider id（deepseek），卡片标题要与预设同一个人读名
    return agentProviderLabel(pingInfo.value?.provider) || providerLabel.value
  })
  const modelStatReadyLabel = computed(() => {
    if (pending.value > 0) return '待保存'
    if (!pingInfo.value) return '—'
    return pingInfo.value.ready ? '就绪' : '未就绪'
  })
  const modelStatReadyClass = computed(() => {
    if (pending.value > 0) return 'agent-stat--amber'
    if (!pingInfo.value) return 'agent-stat--sky'
    return pingInfo.value.ready ? 'agent-stat--emerald' : 'agent-stat--amber'
  })
  const modelStatReadyValClass = computed(() => {
    if (pending.value > 0) return 'agent-stat-val--amber'
    if (!pingInfo.value) return 'agent-stat-val--sky'
    return pingInfo.value.ready ? 'agent-stat-val--emerald' : 'agent-stat-val--amber'
  })

  // : 计价来源文案：区分「provider 默认价」与「未知 provider 回退 DeepSeek 估算」
  const PRICING_SOURCE_LABELS: Record<string, string> = {
    'provider-default': '官方价',
    'fallback-deepseek': '按 DeepSeek 估算',
    env: '环境变量指定',
  }

  /** 当前模型 + 计价口径（设置页用于避免「显示 deepseek 却在用豆包」的误判） */
  const modelStatDetail = computed(() => {
    const info = pingInfo.value
    if (!info) return ''
    const model = (info.model || '').trim()
    const pricing = info.pricing
    const parts: string[] = []
    if (model) parts.push(`模型 ${model}`)
    if (pricing) {
      const source = PRICING_SOURCE_LABELS[pricing.source] || pricing.source
      // 官方价带上 provider 名：用户切到豆包后，这里必须能看出单价来自哪一家
      const scope = pricing.source === 'provider-default' && info.provider ? `${info.provider} ` : ''
      parts.push(`计价 ${scope}${source}（入 ¥${pricing.inputMissCNY}/百万 · 出 ¥${pricing.outputCNY}/百万）`)
    }
    return parts.join(' · ')
  })

  /** 今日用量（token / 成本 / 预算），无配额配置时只显示已用 */
  const usageTodayLabel = computed(() => {
    const usage = pingInfo.value?.usageToday
    if (!usage) return ''
    const parts = [`今日 ${usage.totalTokens.toLocaleString()} token`, `¥${usage.costCNY.toFixed(4)}`]
    if (usage.dailyTokenBudget > 0) {
      parts.push(`额度 ${Math.round((usage.totalTokens / usage.dailyTokenBudget) * 100)}%`)
    }
    if (usage.dailyCostBudgetCNY > 0) {
      parts.push(`预算 ¥${usage.dailyCostBudgetCNY.toFixed(2)}`)
    }
    return parts.join(' · ')
  })

  /** 今日 token 预算使用率（0-100；未配置预算时为 null，用于侧栏进度条） */
  const modelUsagePercent = computed(() => usagePercentOf(pingInfo.value?.usageToday))

  return {
    modelStatProvider,
    modelStatReadyLabel,
    modelStatReadyClass,
    modelStatReadyValClass,
    modelStatDetail,
    usageTodayLabel,
    modelUsagePercent,
  }
}

/** 智能管家设置面板组合式函数（AgentPanel.vue 逻辑抽取）。 */

export type ChannelDraft = {
  email: NonNullable<ChannelConfig['email']>
  webpush: NonNullable<ChannelConfig['webpush']>
  wecom: NonNullable<ChannelConfig['wecom']>
}

/** 意图门模式白名单：非法值一律回落 shadow（与后端 normalize_mode 同义）。 */
export type IntentGateMode = 'off' | 'shadow' | 'enforce'

export function normalizeIntentGateMode(value: unknown): IntentGateMode {
  const mode = String(value ?? '')
  return mode === 'off' || mode === 'enforce' ? mode : 'shadow'
}

/** 数字兜底：空值 / 非法值回退默认；0 是合法值，不能用 `||` 代替。 */
export function numberOr(value: unknown, fallback: number): number {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

/** 整数夹紧到 `[minimum, maximum]`（布局 / 表单 / 请求体共用一套口径）。 */
export function clampInt(value: unknown, fallback: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, Math.round(numberOr(value, fallback))))
}

/** 小数夹紧（下限 + 上限）。 */
export function clampNumber(value: unknown, fallback: number, minimum: number, maximum: number): number {
  return clamp(numberOr(value, fallback), minimum, maximum)
}

/** 看门狗字段兜底（区间与后端 AgentConfigService 的夹紧保持一致） */ export function readWatchdog(
  raw: Partial<AgentProactiveConfig>,
  defaults: AgentProactiveConfig,
): Pick<
  AgentProactiveConfig,
  | 'watchdogEnabled'
  | 'motionIdleMinutes'
  | 'idleDeviceMinutes'
  | 'idleSwitchMinutes'
  | 'autoCloseEnabled'
  | 'maxAutoCloseDevices'
> {
  return {
    watchdogEnabled: raw.watchdogEnabled === true,
    motionIdleMinutes: clampInt(raw.motionIdleMinutes, defaults.motionIdleMinutes, 1, 1440),
    idleDeviceMinutes: clampInt(raw.idleDeviceMinutes, defaults.idleDeviceMinutes, 1, 1440),
    idleSwitchMinutes: clampInt(raw.idleSwitchMinutes, defaults.idleSwitchMinutes, 1, 1440),
    autoCloseEnabled: raw.autoCloseEnabled === true,
    maxAutoCloseDevices: clampInt(raw.maxAutoCloseDevices, defaults.maxAutoCloseDevices, 1, 20),
  }
}
