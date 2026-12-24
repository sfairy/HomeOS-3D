/** 代理对话的共享类型契约（agent-chat 与 agent-chat-normalize 的唯一公共依赖，杜绝互指成环）。 */

/** 单次工具调用轨迹 */
export interface AgentToolCallTrace {
  name: string
  arguments: Record<string, unknown>
  resultPreview: string
}

/** 代理对话结局 */
export type AgentOutcome = 'answer' | 'success' | 'failed' | 'blocked'

/** 操作音效类型（后端 `earcon` 字段；confirm 表示「正在等用户确认」） */
export type AgentEarcon = 'success' | 'error' | 'confirm' | null

/** 对话附件（目前只有摄像头快照） */
export interface AgentChatAttachment {
  kind: 'image'
  /** 可直接喂给 `<img src>` 的同源地址（不含 token） */
  url: string
  entityId?: string
  name?: string
}

/** 结构化确认信息：前端据此渲染「确认 / 取消」按钮 */
export interface AgentChatConfirmation {
  kind: string
  summary: string
  confirmText: string
  cancelText: string
  expiresInSeconds?: number
}

/** 代理对话返回结果 */
export interface AgentChatResult {
  /** 回复正文 */
  reply: string
  /** 是否需要语音播报 */
  speak: boolean
  /** 服务端合成的音频 URL（签名 + 10 分钟有效）；为空表示走本机 / HA 播报 */
  ttsUrl?: string
  /** 对话结局：answer(直接回答) / success(任务成功) / failed(失败) / blocked(被拦截) */
  outcome: AgentOutcome
  /** 提示音类型：success / error / confirm / null */
  earcon: AgentEarcon
  /** 实际使用的 LLM 供应商标识 */
  provider: string
  /** 实际使用的模型名（后端可能不返回） */
  model?: string
  /** 对话总轮数 */
  rounds: number
  /** 本轮工具调用明细 */
  toolCalls: AgentToolCallTrace[]
  /** 附件（摄像头快照等）；为空表示纯文本回复 */
  attachments?: AgentChatAttachment[]
  /** 需要用户确认时的结构化信息；前端渲染确认 / 取消按钮 */
  confirmation?: AgentChatConfirmation
  /** 耗时分布（毫秒） */
  timing: { llmMs: number; toolMs: number; totalMs: number }
  /** Token 用量与预估成本 */
  usage: {
    promptTokens: number
    completionTokens: number
    cachedTokens: number
    estimatedCostCNY: number
    /** 计价口径来源：provider-default / fallback-deepseek / env */
    pricingSource?: string
  }
}
