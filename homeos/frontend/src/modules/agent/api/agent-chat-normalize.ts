import type {
  AgentChatAttachment,
  AgentChatConfirmation,
  AgentChatResult,
  AgentOutcome,
  AgentToolCallTrace,
} from './agent-chat-types'

/** 对话结果归一（agent-chat / agent-chat-stream 共用的叶子层，避免两文件互指成环）。 */

export function emptyResult(partial: Partial<AgentChatResult> = {}): AgentChatResult {
  return {
    reply: '',
    speak: false,
    outcome: 'answer',
    earcon: null,
    provider: '',
    rounds: 0,
    toolCalls: [],
    timing: { llmMs: 0, toolMs: 0, totalMs: 0 },
    usage: { promptTokens: 0, completionTokens: 0, cachedTokens: 0, estimatedCostCNY: 0 },
    ...partial,
  }
}

/** 服务端返回的 ``ttsUrl``：空串 / 非字符串一律当「没有」 */
function pickTtsUrl(value: unknown): string | undefined {
  return typeof value === 'string' && value ? value : undefined
}

/** 计时字段归一：缺字段 / 非数字一律按 0，避免气泡角标出现 NaN */
function normalizeTiming(raw: unknown): AgentChatResult['timing'] {
  const data = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return {
    llmMs: Number(data.llmMs) || 0,
    toolMs: Number(data.toolMs) || 0,
    totalMs: Number(data.totalMs) || 0,
  }
}

/** 用量字段归一：缺字段 / 非数字一律按 0 */
function normalizeUsage(raw: unknown): AgentChatResult['usage'] {
  const data = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return {
    promptTokens: Number(data.promptTokens) || 0,
    completionTokens: Number(data.completionTokens) || 0,
    cachedTokens: Number(data.cachedTokens) || 0,
    estimatedCostCNY: Number(data.estimatedCostCNY) || 0,
  }
}

/** 附件归一：只接受 image + 同源相对路径 / http(s)，丢掉畸形项 */
function normalizeAttachments(raw: unknown): AgentChatAttachment[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const items: AgentChatAttachment[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue
    const data = item as Record<string, unknown>
    const url = typeof data.url === 'string' ? data.url : ''
    if (!url) continue
    items.push({
      kind: 'image',
      url,
      entityId: typeof data.entityId === 'string' ? data.entityId : undefined,
      name: typeof data.name === 'string' ? data.name : undefined,
    })
  }
  return items.length ? items : undefined
}

/** 确认信息归一：字段缺一即视为没有（宁可只显示文本，也不渲染坏按钮） */
function normalizeConfirmation(raw: unknown): AgentChatConfirmation | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const data = raw as Record<string, unknown>
  const confirmText = typeof data.confirmText === 'string' ? data.confirmText : ''
  const cancelText = typeof data.cancelText === 'string' ? data.cancelText : ''
  if (!confirmText || !cancelText) return undefined
  return {
    kind: typeof data.kind === 'string' ? data.kind : 'batch',
    summary: typeof data.summary === 'string' ? data.summary : '',
    confirmText,
    cancelText,
    expiresInSeconds: typeof data.expiresInSeconds === 'number' ? data.expiresInSeconds : undefined,
  }
}

export function normalizeResult(raw: unknown): AgentChatResult {
  if (!raw || typeof raw !== 'object') return emptyResult()
  const data = raw as Record<string, unknown>
  return emptyResult({
    reply: typeof data.reply === 'string' ? data.reply : '',
    speak: data.speak === true,
    ttsUrl: pickTtsUrl(data.ttsUrl),
    outcome: (['answer', 'success', 'failed', 'blocked'] as const).includes(data.outcome as AgentOutcome)
      ? (data.outcome as AgentOutcome)
      : 'answer',
    earcon: data.earcon === 'success' || data.earcon === 'error' || data.earcon === 'confirm' ? data.earcon : null,
    provider: typeof data.provider === 'string' ? data.provider : '',
    model: typeof data.model === 'string' ? data.model : undefined,
    rounds: typeof data.rounds === 'number' ? data.rounds : 0,
    toolCalls: Array.isArray(data.toolCalls)
      ? (data.toolCalls as AgentToolCallTrace[]).filter(
          (item) => item && typeof item === 'object' && typeof item.name === 'string',
        )
      : [],
    attachments: normalizeAttachments(data.attachments),
    confirmation: normalizeConfirmation(data.confirmation),
    timing: normalizeTiming(data.timing),
    usage: normalizeUsage(data.usage),
  })
}
