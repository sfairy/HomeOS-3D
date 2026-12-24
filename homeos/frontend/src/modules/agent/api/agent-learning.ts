import { apiDelete, apiGet, apiPost } from '../../../core/http/index'

/** 智能管家「学习与观测」REST 封装：已学配置、习惯候选、意图门影子回放。 */

/** 已学习的配置（别名 / 房间默认）；`isActive=false` 表示暂停参与解析。 */
export interface AgentLearningConfig {
  id: string
  scope: string
  kind: string
  key: string
  entityId: string
  value: unknown
  isActive: boolean
  revision: number
  updatedAt: string | null
}

/** 习惯候选（基于重复操作序列）。 */
export interface AgentHabitCandidate {
  id: string
  scope: string
  candidateType: string
  contextKey: string
  entityId: string
  evidenceCount: number
  status: string
  lastPromptAt: string | null
  lastSeenAt: string | null
}

/** 意图门影子回放统计。 */
export interface AgentIntentReplay {
  total: number
  verdicts: Record<string, number>
  reasons: Record<string, number>
  blockedSamples: Array<{ utterance?: string; verdict?: string; reason?: string; mode?: string }>
}

/** 列出已学习配置。 */
export async function listAgentLearning(scope = '') {
  const response = await apiGet<{ items: AgentLearningConfig[] }>('/agent/learning', { params: { scope } })
  return response.data?.items ?? []
}

/** 回滚一条学习配置（revision 用于防止覆盖后续修改）。 */
export async function revertAgentLearning(configId: string, revision?: number) {
  const response = await apiPost<Record<string, unknown>>('/agent/learning/revert', {
    configId,
    ...(typeof revision === 'number' ? { revision } : {}),
  })
  return response.data
}

/** 单条学习配置的变更审计（回滚前查看历史修订）。 */
export type AgentLearningAuditItem = {
  id: string
  action?: string
  fromRevision?: number | null
  toRevision?: number | null
  fromEntityId?: string | null
  toEntityId?: string | null
  executionId?: string | null
  actor?: string | null
  createdAt?: string | null
}

export async function listAgentLearningAudit(configId: string, limit = 50) {
  const response = await apiGet<{ items: AgentLearningAuditItem[] }>('/agent/learning/audit', {
    params: { configId, limit },
  })
  return response.data?.items ?? []
}

/** 暂停 / 恢复一条学习配置。 */
export async function setAgentLearningActive(configId: string, active: boolean) {
  const response = await apiPost<Record<string, unknown>>('/agent/learning/active', { configId, active })
  return response.data
}

/** 删除一条学习配置。 */
export async function deleteAgentLearning(configId: string) {
  const response = await apiDelete<Record<string, unknown>>(`/agent/learning/${encodeURIComponent(configId)}`)
  return response.data
}

/** 列出习惯候选（可按状态过滤）。 */
export async function listAgentHabits(status = '') {
  const response = await apiGet<{ items: AgentHabitCandidate[] }>('/agent/habits', { params: { status } })
  return response.data?.items ?? []
}

/** 处理习惯候选：dismiss / accept / reset。 */
export async function actOnAgentHabit(candidateId: string, action: 'dismiss' | 'accept' | 'reset') {
  const response = await apiPost<Record<string, unknown>>(`/agent/habits/${encodeURIComponent(candidateId)}/${action}`)
  return response.data
}

/** 意图门影子回放：切 enforce 前确认没有正常口令被误判为规则。 */
export async function getAgentIntentReplay(limit = 100) {
  const response = await apiGet<AgentIntentReplay>('/agent/intent/replay', { params: { limit } })
  return response.data
}

/** 命令缓存运行指标（命中率 / LLM 调用 / 纠正次数）。 */
export interface AgentCommandMetrics {
  totalRequests: number
  fastPathHits: number
  cacheHits: number
  llmCalls: number
  success: number
  failed: number
  partial: number
  corrections: number
  correctionsAfterSuccess: number
  correctionsAfterFailure: number
}

/** 已学会的「原话 → 工具」映射。 */
export interface AgentCommandCacheEntry {
  key: string
  toolName: string
  toolArgs: Record<string, unknown>
  hitCount: number
  confirmed: boolean
}

/** 读取命令缓存指标。 */
export async function getAgentCommandMetrics() {
  const response = await apiGet<{ metrics: AgentCommandMetrics }>('/agent/metrics')
  return response.data?.metrics ?? null
}

/** 列出当前账号已学会的指令映射。 */
export async function listAgentCommandCache(limit = 100) {
  const response = await apiGet<{ items: AgentCommandCacheEntry[] }>('/agent/command-cache', { params: { limit } })
  return response.data?.items ?? []
}

/** 删除一条学错的指令映射。 */
export async function deleteAgentCommandCache(key: string) {
  const response = await apiDelete<{ ok: boolean }>('/agent/command-cache', { params: { key } })
  return response.data?.ok === true
}

/** 智能管家长期记忆 REST API 封装 */

/** 长期记忆条目：别名（alias）或长期偏好（preference） */
export interface AgentMemoryItem {
  kind: 'alias' | 'preference'
  key: string
  value: string
}

/** 新增 / 覆盖一条长期记忆 */
interface AgentMemoryPayload {
  kind: 'alias' | 'preference'
  /** 偏好可省略：后端按内容前 40 字生成稳定 key */
  alias?: string
  value: string
}

/** 列出当前用户的长期记忆（别名 + 偏好）。 */
export async function listAgentMemories() {
  const response = await apiGet<{ items: AgentMemoryItem[] }>('/agent/memories')
  return response.data?.items ?? []
}

/** 新增 / 覆盖一条长期记忆；返回更新后的完整列表。 */
export async function saveAgentMemory(payload: AgentMemoryPayload) {
  const response = await apiPost<{ ok: boolean; items: AgentMemoryItem[] }>('/agent/memories', payload)
  return response.data?.items ?? []
}

/** 删除一条长期记忆。 */
export async function forgetAgentMemory(kind: AgentMemoryItem['kind'], key: string) {
  const response = await apiDelete<{ ok: boolean }>(`/agent/memories/${encodeURIComponent(key)}`, {
    params: { kind },
  })
  return response.data?.ok === true
}

/** 清空当前用户的全部长期记忆。 */
export async function clearAgentMemories() {
  const response = await apiDelete<{ ok: boolean }>('/agent/memories')
  return response.data?.ok === true
}
