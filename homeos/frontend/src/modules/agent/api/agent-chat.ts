import { apiGet, apiPost } from '../../../core/http/index'
import { normalizeResult } from './agent-chat-normalize'
import type { AgentChatResult } from './agent-chat-types'

export type {
  AgentChatAttachment,
  AgentChatConfirmation,
  AgentChatResult,
  AgentEarcon,
  AgentOutcome,
  AgentToolCallTrace,
} from './agent-chat-types'

/** 智能代理与消息通道 REST API 封装 */

/** 代理心跳检测结果 */
export interface AgentPingResult {
  /** 后端是否可达 */
  ok: boolean
  /** 实际使用的 LLM 供应商标识 */
  provider: string
  /** 实际使用的模型名（mock / 未配置时为空） */
  model?: string
  /** 代理是否就绪可对话 */
  ready: boolean
  /** 计费口径（元 / 百万 token），source 说明来源 */
  pricing?: {
    inputMissCNY: number
    inputHitCNY: number
    outputCNY: number
    /** provider-default / fallback-deepseek / env */
    source: string
  }
  /** 每日预算配置 */
  budget?: {
    dailyTokenBudget: number
    dailyCostBudgetCNY: number
    source: string
  } | null
  /** 当前登录用户今日用量 */
  usageToday?: {
    day: string
    promptTokens: number
    completionTokens: number
    totalTokens: number
    costCNY: number
    llmRuns: number
    dailyTokenBudget: number
    dailyCostBudgetCNY: number
    budgetSource: string
  } | null
}

/** 消息通道状态结果 */
export interface ChannelsStatusResult {
  email: {
    enabled: boolean
    configured: boolean
    error?: string
  }
  webpush: {
    enabled: boolean
    configured: boolean
    subscriptionCount?: number
    vapidPublicKey?: string
    error?: string
  }
  wecom?: {
    enabled: boolean
    configured: boolean
    corpId?: string
    agentId?: number
    error?: string
  }
}

/** 探测代理服务心跳。 */
export async function agentPing() {
  const pingResponse = await apiGet<AgentPingResult>('/agent/ping')
  return pingResponse.data
}

/** 服务端 TTS 试听参数（省略字段表示沿用当前语音配置） */
interface AgentTtsPreviewOptions {
  text?: string
  engine?: 'edge' | 'openai' | 'aliyun'
  voice?: string
  rate?: number
  pitch?: number
  /** OpenAI 兼容接入点（草稿值：不必先保存就能试听） */
  apiBase?: string
  /** OpenAI 兼容密钥（草稿值；后端只用于本次合成，不落库） */
  apiKey?: string
  /** OpenAI 兼容模型名（草稿值） */
  model?: string
  /** 百炼业务空间 ID（草稿值） */
  workspaceId?: string
}

/** 服务端 TTS 试听结果 */
interface AgentTtsPreviewResult {
  ok: boolean
  /** 可直接喂给 `<audio src>` 的签名 URL */
  ttsUrl: string
  cacheKey: string
  exp: number
}

/** 签发一段试听音频（设置页「试听」用）。 */
export async function previewAgentTts(options: AgentTtsPreviewOptions = {}) {
  const response = await apiPost<AgentTtsPreviewResult>('/agent/tts/preview', {
    ...(options.text ? { text: options.text } : {}),
    ...(options.engine ? { engine: options.engine } : {}),
    ...(options.voice ? { voice: options.voice } : {}),
    ...(typeof options.rate === 'number' ? { rate: options.rate } : {}),
    ...(typeof options.pitch === 'number' ? { pitch: options.pitch } : {}),
    ...(options.apiBase ? { apiBase: options.apiBase } : {}),
    ...(options.apiKey ? { apiKey: options.apiKey } : {}),
    ...(options.model ? { model: options.model } : {}),
    ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}),
  })
  return response.data
}

/** 发送对话消息给 AI 代理。 */
export async function agentChat(
  message: string,
  history?: Array<{ role: 'user' | 'assistant'; content: string }>,
  sessionId?: string,
) {
  const chatResponse = await apiPost<AgentChatResult>('/agent/chat', {
    message,
    ...(history?.length ? { history } : {}),
    ...(sessionId ? { sessionId } : {}),
  })
  return normalizeResult(chatResponse.data)
}

/** 查询消息通道状态。 */
export async function channelsStatus() {
  const channelsResponse = await apiGet<ChannelsStatusResult>('/channels/status')
  return channelsResponse.data
}

/** 清空服务端会话上下文：前端「清空记录 / 删除对话」必须同步，否则下一句仍带上文。 */
export async function clearAgentSession(sessionId: string) {
  const response = await apiPost<{ ok: boolean }>('/agent/session/clear', { sessionId })
  return response.data
}

/** 发送一条通道测试消息；`state` 为 ok / failed / skipped（区分「没配好」与「发不出去」）。 */
export async function testMessageChannel(channel: 'email' | 'webpush' | 'wecom', message?: string) {
  const response = await apiPost<{ ok: boolean; state: string; results: Record<string, string> }>('/channels/test', {
    channel,
    ...(message ? { message } : {}),
  })
  return response.data
}

/** 模型连接自检的状态词（与后端 `DeepseekLlmProvider.test_connection` 一一对应）。 */
export type AgentModelTestStatus =
  | 'success'
  | 'invalidInput'
  | 'missingKey'
  | 'authentication'
  | 'modelUnavailable'
  | 'timeout'
  | 'rateLimited'
  | 'providerError'
  | 'invalidResponse'
  | 'endpoint'

/**
 * 模型连接自检（先测后存）。
 *
 * 只带草稿里的 base/model/key，**不落库**；`apiKey` 传掩码占位符时后端只在
 * base 与已保存一致时才用已存密钥。
 */
export async function testAgentModel(input: { apiBase: string; model: string; apiKey?: string; provider?: string }) {
  const response = await apiPost<{ status: AgentModelTestStatus }>('/agent/model/test', input)
  return response.data.status
}
