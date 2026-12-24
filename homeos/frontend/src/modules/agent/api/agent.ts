/**
 * 智能代理 API 门面。
 *
 * 按职责分布在四个模块：
 * - ``agent-chat``：代理与消息通道 REST（含 ``clearAgentSession`` / 模型自检）；
 *   ``agent-chat-stream``：SSE 流式对话与对话结果归一；
 * - ``agent-automation``：家规 / 计划任务 / 巡检 / 诊断；
 * - ``agent-learning``：学习配置、习惯候选、意图回放、命令缓存与长期记忆。
 *
 * 既有 import 方全部走本门面，保持零改动。
 */

export type {
  AgentPingResult,
  AgentEarcon,
  AgentChatAttachment,
  AgentChatConfirmation,
  AgentChatResult,
  ChannelsStatusResult,
  AgentModelTestStatus,
} from './agent-chat'
export {
  agentChat,
  agentPing,
  channelsStatus,
  clearAgentSession,
  previewAgentTts,
  testAgentModel,
  testMessageChannel,
} from './agent-chat'
export type { AgentStreamHandle } from './agent-chat-stream'
export { normalizeResult } from './agent-chat-normalize'
export { agentChatStream } from './agent-chat-stream'

export type {
  AgentActorSnapshot,
  AgentPolicyRule,
  AgentPolicyConflict,
  AgentPolicyPayload,
  AgentPolicyWriteResult,
  AgentScheduledTask,
  AgentScheduleLog,
  AgentSchedulePayload,
  AgentScheduleWriteResult,
  AgentDiagnosticEvent,
} from './agent-automation'
export {
  createAgentPolicy,
  createAgentSchedule,
  deleteAgentPolicy,
  deleteAgentSchedule,
  listAgentDiagnostics,
  listAgentPolicies,
  listAgentScheduleLogs,
  listAgentSchedules,
  runAgentPatrol,
  runAgentProactive,
  runAgentScheduleNow,
  toggleAgentPolicy,
  toggleAgentSchedule,
  updateAgentPolicy,
  updateAgentSchedule,
} from './agent-automation'

export type {
  AgentLearningConfig,
  AgentHabitCandidate,
  AgentIntentReplay,
  AgentCommandMetrics,
  AgentCommandCacheEntry,
  AgentMemoryItem,
  AgentLearningAuditItem,
} from './agent-learning'
export {
  actOnAgentHabit,
  clearAgentMemories,
  deleteAgentCommandCache,
  deleteAgentLearning,
  forgetAgentMemory,
  getAgentCommandMetrics,
  getAgentIntentReplay,
  listAgentCommandCache,
  listAgentHabits,
  listAgentLearning,
  listAgentLearningAudit,
  listAgentMemories,
  revertAgentLearning,
  saveAgentMemory,
  setAgentLearningActive,
} from './agent-learning'
