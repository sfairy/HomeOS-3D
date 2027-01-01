import {
  computed,
  getCurrentScope,
  nextTick,
  onScopeDispose,
  ref,
  watch,
  type Ref,
  type ComponentPublicInstance,
} from 'vue'
import { useAgentSpeech } from '@/modules/voice/index'
import { useSpeechToText } from '@/modules/voice/index'
import { clipAgentChatMessage, AGENT_CHAT_MAX_LENGTH } from '../../model/chat'
import {
  agentChatStream,
  clearAgentSession,
  type AgentChatAttachment,
  type AgentChatConfirmation,
  type AgentStreamHandle,
  type AgentPingResult,
} from '@/modules/agent/api/agent'
import { getApiErrorMessage } from '@/core/base/error-message'
import { chatOutcomeLabel, chatOutcomeTone } from '../../model/panels/agent-panel-model'

/** 智能管家设置面板：对话 / 语音输入 */

export type ChatLogEntry = {
  role: 'user' | 'assistant'
  text: string
  meta?: string
  outcome?: string
  provider?: string
  totalMs?: number
  /** 流式生成中：文本持续追加 */
  streaming?: boolean
  /** 摄像头快照等附件 */
  attachments?: AgentChatAttachment[]
  /** 需要用户点按钮确认的批量控制 */
  confirmation?: AgentChatConfirmation
  /** 已点过确认/取消或已开始新一轮，按钮不再可点 */
  confirmationAnswered?: boolean
}

export function useAgentPanelChat(opts: {
  isMockProvider: Ref<boolean>
  pending: Ref<number>
  pingInfo: Ref<AgentPingResult | null>
}) {
  const { isMockProvider, pending, pingInfo } = opts
  // 对话页与仪表板面板同一口径：回复回来就播报（受 `voice.ttsEnabled` 总开关约束）
  const { speakReply, stop: stopSpeech } = useAgentSpeech()

  /** 会话 id + 气泡记录一起存在 sessionStorage：刷新设置页不会换一条会话，后端保存的上文与用户眼前看到的记录才对得上（服务端按 id 取历史，10 分钟 TTL）。 */
  const CHAT_SESSION_KEY = 'homeos.agent.settingsChatSession'
  function newSettingsSessionId(): string {
    return `settings-agent-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
  }
  function readStoredChat(): { id: string; log: ChatLogEntry[] } | null {
    try {
      const raw = window.sessionStorage.getItem(CHAT_SESSION_KEY)
      const parsed = raw ? (JSON.parse(raw) as { id?: unknown; log?: unknown }) : null
      if (!parsed || typeof parsed.id !== 'string' || !parsed.id) return null
      return { id: parsed.id, log: Array.isArray(parsed.log) ? (parsed.log as ChatLogEntry[]) : [] }
    } catch {
      return null
    }
  }
  const storedChat = readStoredChat()
  const chatSessionId = ref(storedChat?.id || newSettingsSessionId())

  /** 气泡最多存 40 条，避免把长对话整段塞进 sessionStorage。 */
  function persistChatState(): void {
    try {
      const log = chatLog.value
        .filter((entry) => !entry.streaming && (entry.text.trim() || entry.attachments?.length))
        .slice(-40)
      window.sessionStorage.setItem(CHAT_SESSION_KEY, JSON.stringify({ id: chatSessionId.value, log }))
    } catch {
      // 隐私模式禁用存储时按每次进入新建会话处理，不影响对话
    }
  }
  const chatInput = ref('')
  const chatting = ref(false)
  const chatLog = ref<ChatLogEntry[]>(
    // 恢复时清掉流式标记与确认按钮：确认计划只有 60 秒有效，刷新后按钮早已过期，保留下来只会让用户点了没反应（或被当成新指令「确认」发出去）。
    (storedChat?.log ?? []).map((entry) => ({ ...entry, streaming: false, confirmation: undefined })),
  )
  const chatLogEl = ref<HTMLElement | null>(null)
  /** 函数式模板 ref。 */
  const bindChatLog = (el: Element | ComponentPublicInstance | null) => {
    chatLogEl.value = el instanceof HTMLElement ? el : null
  }
  /** 当前进行中的流式请求句柄：停止 / 重新发送前取消 */
  let streamHandle: AgentStreamHandle | null = null
  /** 流式请求代际：取消/卸载后旧流的回调与收尾不再生效 */
  let streamGeneration = 0
  let disposed = false

  function scrollChatToBottom() {
    void nextTick(() => {
      const el = chatLogEl.value
      if (el) el.scrollTop = el.scrollHeight
    })
  }

  const chatUserRounds = computed(() => chatLog.value.filter((m) => m.role === 'user').length)

  const lastAssistantMessage = computed(() => [...chatLog.value].reverse().find((m) => m.role === 'assistant'))

  const chatStatReadyLabel = computed(() => {
    if (pending.value > 0) return '待保存'
    if (!pingInfo.value) return '—'
    return pingInfo.value.ready ? '就绪' : '未就绪'
  })

  const chatStatReadyClass = computed(() => {
    if (pending.value > 0) return 'agent-stat--amber'
    if (!pingInfo.value) return 'agent-stat--sky'
    return pingInfo.value.ready ? 'agent-stat--emerald' : 'agent-stat--amber'
  })

  const chatStatReadyValClass = computed(() => {
    if (pending.value > 0) return 'agent-stat-val--amber'
    if (!pingInfo.value) return 'agent-stat-val--sky'
    return pingInfo.value.ready ? 'agent-stat-val--emerald' : 'agent-stat-val--amber'
  })

  const chatStatRoundLabel = computed(() => (chatUserRounds.value ? `${chatUserRounds.value} 轮` : '—'))

  const chatStatLastMsLabel = computed(() => {
    const ms = lastAssistantMessage.value?.totalMs
    return ms != null ? `${ms}ms` : '—'
  })

  const chatStatOutcomeLabel = computed(() => {
    const outcome = lastAssistantMessage.value?.outcome
    if (!outcome) return '—'
    return chatOutcomeLabel(outcome)
  })

  const chatStatOutcomeClass = computed(() => {
    const tone = chatOutcomeTone(lastAssistantMessage.value?.outcome)
    if (tone === 'emerald') return 'agent-stat--emerald'
    if (tone === 'amber') return 'agent-stat--amber'
    if (tone === 'rose') return 'agent-stat--rose'
    return 'agent-stat--sky'
  })

  const chatStatOutcomeValClass = computed(() => {
    const tone = chatOutcomeTone(lastAssistantMessage.value?.outcome)
    if (tone === 'emerald') return 'agent-stat-val--emerald'
    if (tone === 'amber') return 'agent-stat-val--amber'
    if (tone === 'rose') return 'agent-stat-val--rose'
    return 'agent-stat-val--sky'
  })

  function fallbackReplyOf(outcome?: string): string {
    if (outcome === 'success') return '（已执行，静默成功）'
    if (outcome === 'blocked') return '（已拦截）'
    return '（无回复）'
  }

  /** 回复播报：后端只对「需要朗读」的回合置 `speak=true`（缓存/快路径命中时是静默的） */
  function speakIfNeeded(speak: boolean, text: string, ttsUrl?: string) {
    if (disposed || !speak || !text) return
    void speakReply(ttsUrl, text)
  }

  type ChatFinal = {
    provider: string
    outcome?: string
    totalMs?: number
    reply: string
    ttsUrl?: string
    speak: boolean
    attachments?: AgentChatAttachment[]
    confirmation?: AgentChatConfirmation
  }

  /** 发给模型的历史：只保留有正文、非流式的消息，限最近 16 条 */
  function buildChatHistory(log: ChatLogEntry[]) {
    return log
      .filter((entry) => entry.text.trim() && !entry.streaming)
      .map((entry) => ({ role: entry.role, content: entry.text }))
      .slice(-16)
  }

  /** 新一轮开始：旧确认按钮失效，避免重复点「确认」把旧批次执行两次 */
  function expireChatConfirmations(log: ChatLogEntry[]) {
    for (const entry of log) {
      if (entry.confirmation && !entry.confirmationAnswered) entry.confirmationAnswered = true
    }
  }

  /** 用最终结果里的工具轨迹覆盖流式阶段收集的顺序（同一批以服务端为准） */
  function mergeToolNames(target: string[], calls?: Array<{ name: string }>) {
    target.length = 0
    for (const call of calls ?? []) {
      if (!target.includes(call.name)) target.push(call.name)
    }
  }

  /** 收尾：正文 / 附件 / 确认信息 / 角标一次写进气泡 */
  function finalizeChatBubble(bubble: ChatLogEntry, final: ChatFinal, toolNames: string[]) {
    bubble.outcome = final.outcome
    bubble.provider = final.provider
    bubble.totalMs = final.totalMs
    bubble.text = final.reply || bubble.text || fallbackReplyOf(final.outcome)
    bubble.attachments = final.attachments
    bubble.confirmation = final.confirmation
    bubble.meta = [final.provider, final.outcome, `${final.totalMs ?? '?'}ms`, toolNames.join(' → ')]
      .filter(Boolean)
      .join(' · ')
  }

  /** 主动停止生成：保留已收到的文本，只取消后续请求并释放语音播报 */
  function stopChat() {
    streamGeneration += 1
    streamHandle?.abort()
    streamHandle = null
    stopSpeech()
    chatting.value = false
    for (const entry of chatLog.value) {
      if (entry.streaming) entry.streaming = false
    }
    persistChatState()
  }

  async function sendChat() {
    const message = clipAgentChatMessage(chatInput.value)
    if (!message || chatting.value || isMockProvider.value) return
    chatting.value = true
    const history = buildChatHistory(chatLog.value)
    chatLog.value.push({ role: 'user', text: message })
    chatInput.value = ''
    scrollChatToBottom()

    // 先插入流式气泡：token 到达即逐字渲染，工具轨迹实时累积
    const bubble: ChatLogEntry = { role: 'assistant', text: '', streaming: true }
    chatLog.value.push(bubble)
    const toolNames: string[] = []
    const final: ChatFinal = { provider: '', reply: '', speak: false }
    expireChatConfirmations(chatLog.value)

    const requestGeneration = ++streamGeneration
    let activeHandle: AgentStreamHandle | null = null
    try {
      activeHandle = agentChatStream(message, history, chatSessionId.value, {
        onToken: (text) => {
          if (disposed || requestGeneration !== streamGeneration) return
          bubble.text += text
          scrollChatToBottom()
        },
        onTool: (call) => {
          if (disposed || requestGeneration !== streamGeneration) return
          if (!toolNames.includes(call.name)) toolNames.push(call.name)
        },
        onDone: (res) => {
          if (disposed || requestGeneration !== streamGeneration) return
          final.provider = res.provider
          final.outcome = res.outcome
          final.totalMs = res.timing?.totalMs
          final.reply = res.reply
          final.ttsUrl = res.ttsUrl
          final.speak = res.speak
          final.attachments = res.attachments
          final.confirmation = res.confirmation
          mergeToolNames(toolNames, res.toolCalls)
        },
      })
      streamHandle = activeHandle
      await activeHandle.done
      if (disposed || requestGeneration !== streamGeneration) return

      finalizeChatBubble(bubble, final, toolNames)
      // 播报放在气泡收尾之后：异步出声，不拖慢下一轮输入
      speakIfNeeded(final.speak, bubble.text, final.ttsUrl)
    } catch (e: unknown) {
      if (disposed || requestGeneration !== streamGeneration) return
      const fail = getApiErrorMessage(e, '请求失败')
      bubble.text = bubble.text.trim() ? `${bubble.text}\n（${fail}）` : fail
      bubble.meta = 'error'
      bubble.outcome = 'error'
    } finally {
      bubble.streaming = false
      if (streamHandle === activeHandle) streamHandle = null
      const isCurrent = requestGeneration === streamGeneration
      if (isCurrent) chatting.value = false
      // 取消后完全没有内容的气泡直接移除
      if (!bubble.text.trim()) {
        chatLog.value = chatLog.value.filter((entry) => entry !== bubble)
      }
      if (!disposed && isCurrent) {
        persistChatState()
        scrollChatToBottom()
      }
    }
  }

  function sendQuickPrompt(prompt: string) {
    if (chatting.value || isMockProvider.value) return
    chatInput.value = prompt
    void sendChat()
  }

  /** 复制气泡正文：失败静默，不打断对话 */
  function copyChat(entry: ChatLogEntry) {
    const content = String(entry.text || '').trim()
    if (!content) return
    try {
      void navigator.clipboard?.writeText(content)
    } catch {
      /* 无剪贴板权限时忽略 */
    }
  }

  /** 清空对话：UI 记录清空的同时删掉服务端会话，并换一条新 sessionId。只清前端数组是不够的：服务端按 sessionId 保存了最近 16 条历史与短时记忆，下一句仍会带着「已经清掉」的上文回答，看起来像清空没生效。 */
  async function clearChatLog() {
    stopChat()
    const previous = chatSessionId.value
    chatLog.value = []
    chatSessionId.value = newSettingsSessionId()
    persistChatState()
    try {
      await clearAgentSession(previous)
    } catch {
      // 服务端清理失败不阻塞本地清空：会话最多 10 分钟后自然过期
    }
  }

  /** 重新生成：删掉最后一轮助手回复与用户提问，用同一句原话重发 */
  function regenerateChat() {
    if (chatting.value || isMockProvider.value) return
    const log = chatLog.value
    let userIndex = -1
    for (let i = log.length - 1; i >= 0; i -= 1) {
      if (log[i].role === 'user' && log[i].text.trim()) {
        userIndex = i
        break
      }
    }
    if (userIndex < 0) return
    const prompt = log[userIndex].text
    chatLog.value = log.slice(0, userIndex)
    chatInput.value = prompt
    void sendChat()
  }

  /** 点击确认 / 取消按钮：等价于用户输入对应口令，走同一条批量确认链路 */
  function answerChatConfirmation(entry: ChatLogEntry, accepted: boolean) {
    const confirmation = entry.confirmation
    if (!confirmation || chatting.value || isMockProvider.value) return
    entry.confirmationAnswered = true
    chatInput.value = clipAgentChatMessage(accepted ? confirmation.confirmText : confirmation.cancelText)
    void sendChat()
  }

  const {
    listening: voiceListening,
    transcribing: voiceTranscribing,
    error: voiceError,
    status: voiceStatus,
    toggleListen: toggleVoiceListen,
    stopListen: stopVoiceListen,
  } = useSpeechToText({
    preferHa: true,
    onInterim: (text) => {
      chatInput.value = clipAgentChatMessage(text)
    },
    onFinal: (text) => {
      if (isMockProvider.value || chatting.value) return
      chatInput.value = clipAgentChatMessage(text)
      void sendChat()
    },
  })

  if (getCurrentScope()) {
    onScopeDispose(() => {
      disposed = true
      streamGeneration += 1
      streamHandle?.abort()
      streamHandle = null
      stopSpeech()
      stopVoiceListen()
    })
  }

  const chatPlaceholder = computed(() => {
    if (isMockProvider.value) return '演示模式已禁用发送，请先配置接口密钥…'
    if (voiceStatus.value) return voiceStatus.value
    return '输入自然语言指令，或点麦克风说话…'
  })

  watch([isMockProvider, chatting], ([mock, busy]) => {
    if (mock || busy) stopVoiceListen()
    if (mock && busy) stopChat()
  })

  watch(
    () => chatLog.value.length,
    () => scrollChatToBottom(),
  )

  watch(chatting, (active) => {
    if (active) scrollChatToBottom()
  })

  return {
    chatInput,
    chatting,
    AGENT_CHAT_MAX_LENGTH,
    chatLog,
    bindChatLog,
    chatStatReadyLabel,
    chatStatReadyClass,
    chatStatReadyValClass,
    chatStatRoundLabel,
    chatStatLastMsLabel,
    chatStatOutcomeLabel,
    chatStatOutcomeClass,
    chatStatOutcomeValClass,
    chatOutcomeLabel,
    chatOutcomeTone,
    sendQuickPrompt,
    sendChat,
    stopChat,
    clearChatLog,
    copyChat,
    regenerateChat,
    answerChatConfirmation,
    voiceListening,
    voiceTranscribing,
    voiceError,
    toggleVoiceListen,
    chatPlaceholder,
  }
}
