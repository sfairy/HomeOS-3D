import { ref } from 'vue'
import type { NotifyType } from '@/core/ui/notify-types'
import { createNotifyCoalescer } from '@/core/ui/notify-coalesce'
import { defineStore } from 'pinia'

/** 单条 Toast 通知的数据结构 */
interface UiNotification {
  /** 通知唯一 ID，用于后续移除 */
  id: string
  /** 通知正文 */
  message: string
  /** 通知类型（info / success / warning / error） */
  type: NotifyType
  /** 自动关闭时长（毫秒），<=0 表示不自动关闭 */
  duration: number
  /** 同一提示被合并的次数（1 表示只推了一次）；渲染为 ×N 徽标 */
  count?: number
  /** 「重试」回调：存在时 toast 内渲染重试按钮 */
  retry?: () => void | Promise<void>
}

/**
 * 同时可见的 Toast 上限。
 *
 * 批量操作会让「一条手势 → N 条提示」同时在场（如一次关 12 盏灯全部失败）。合并器处理
 * 同文案，这里兜住「文案各不相同」的情形（如 12 个不同设备名），超限按最旧优先回收，
 * 否则右侧竖列能把整屏遮住、也挡住用户要继续点的控件。
 */
const NOTIFY_MAX_VISIBLE = 3

/** 确认对话框状态；resolve 由调用方 await 持有，关闭时回填布尔结果 */
interface ConfirmState {
  /** 标题 */
  title: string
  /** 正文 */
  message: string
  /** 确认按钮文案 */
  confirmText: string
  /** 取消按钮文案 */
  cancelText: string
  /** 视觉类型（primary / warning / danger 等），用于按钮样式 */
  type: string
  /** Promise 的 resolve 回调，传入用户是否确认 */
  resolve: (value: boolean) => void
}

/** 确认框关闭原因：取消按钮与关闭/Esc/遮罩要能区分，避免「关掉」被当成破坏性取消。 */
type ConfirmCloseReason = 'confirm' | 'cancel' | 'dismiss' | 'replaced'

/** 输入对话框状态；resolve 在关闭时回填用户输入或 null（取消） */
interface PromptState {
  /** 标题 */
  title: string
  /** 正文 */
  message: string
  /** 输入框标签 */
  label: string
  /** 输入框 placeholder */
  placeholder: string
  /** 默认值 */
  defaultValue: string
  /** 确认按钮文案 */
  confirmText: string
  /** 取消按钮文案 */
  cancelText: string
  /** 是否必填 */
  required: boolean
  /** 必填校验失败时的提示文案 */
  requiredMessage: string
  /** 是否为密码输入（掩码显示、禁用浏览器自动填充回填明文） */
  password: boolean
  /** Promise 的 resolve 回调，传入用户输入字符串或 null（取消） */
  resolve: (value: string | null) => void
}

/**
 * UI chrome 层工厂：Toast、确认框、弹窗开关。无副作用、纯 ref。
 * @returns 包含编辑模式标志、选中部件 ID、各类弹窗开关、通知与确认/输入框控制函数的状态切片
 */
function createUIChromeState() {
  // 编辑模式总开关：true 表示当前处于布局编辑态
  const isEditMode = ref(false)
  // 当前选中的部件 ID（编辑模式高亮使用）
  const selectedWidgetId = ref<string | null>(null)
  // 当前待"放置"的实体指针（点击地图/楼层后落到该实体），id 为 entity_id
  const placementEntity = ref<{ id: string; type?: string } | null>(null)
  // 退出编辑模式确认弹窗开关（脏数据时拦截直接退出）
  const showExitEditConfirm = ref(false)

  // 媒体播放器弹窗状态
  const isMediaPlayerOpen = ref(false)
  const activeMediaEntityId = ref<string>('')
  // 实体控制弹窗（灯光/窗帘等详细控制面板）
  const isEntityControlOpen = ref(false)
  const entityControlEntityId = ref<string>('')
  // 同域分组弹窗（如所有灯光/所有传感器聚合）
  const isGroupModalOpen = ref(false)
  // 当前分组弹窗的 domain（light / sensor 等）
  const groupModalDomain = ref<string>('')
  // 当前分组弹窗的传感器列表（可选透传数据）
  const groupModalSensors = ref<unknown>(null)
  // 门铃弹窗（接收到门铃事件时弹出实时画面）
  const isDoorbellModalOpen = ref(false)
  // 智能管家对话弹层（首页卡片 / 悬浮按钮均可唤起）
  const isAgentChatOpen = ref(false)
  /**
   * 待发送给智能管家的消息（悬浮伴侣长按说话后写入）。
   * 对话面板消费一次即清空 —— 用「一次性队列」而不是给面板加 props，
   * 面板在别处被打开时也不会残留上一条语音。
   */
  const pendingAgentPrompt = ref('')
  // 设置页解锁标志（需通过 PIN 或手势解锁后才能进入设置）
  const isSettingsUnlocked = ref(false)
  // 升级提示弹窗开关
  const isUpgradeModalOpen = ref(false)
  // 缺失脚本提示弹窗开关
  const isScriptMissing = ref(false)

  // Toast 通知队列
  const notifications = ref<UiNotification[]>([])
  // 同文案重复推送的合并器（批量操作 / 批量失败时避免刷屏）
  const notifyCoalescer = createNotifyCoalescer()
  // 当前激活的确认对话框状态（同时仅允许一个）
  const activeConfirm = ref<ConfirmState | null>(null)
  const lastConfirmReason = ref<ConfirmCloseReason | null>(null)
  // 当前激活的输入对话框状态（同时仅允许一个）
  const activePrompt = ref<PromptState | null>(null)

  /**
   * 打开媒体播放器弹窗。
   * @param entityId 媒体播放器 entity_id
   */
  function openMediaPlayer(entityId: string): void {
    activeMediaEntityId.value = entityId
    isMediaPlayerOpen.value = true
  }
  /** 关闭媒体播放器弹窗（保留 entity_id 以便后续重开） */
  function closeMediaPlayer(): void {
    isMediaPlayerOpen.value = false
  }

  /**
   * 打开实体控制弹窗。
   * @param entityId 实体 entity_id；为空则忽略（避免误开空弹窗）
   */
  function openEntityControl(entityId: string): void {
    if (!entityId) return
    entityControlEntityId.value = entityId
    isEntityControlOpen.value = true
  }
  /** 关闭实体控制弹窗并清空绑定实体 */
  function closeEntityControl(): void {
    isEntityControlOpen.value = false
    entityControlEntityId.value = ''
  }

  /**
   * 打开同域分组弹窗。
   * @param domain HA domain（如 light / sensor）
   * @param sensors 透传的传感器数据，默认 null
   */
  function openGroupModal(domain: string, sensors: unknown = null): void {
    groupModalDomain.value = domain
    groupModalSensors.value = sensors
    isGroupModalOpen.value = true
  }
  /** 关闭分组弹窗（保留 domain/sensors 以便快速重开） */
  function closeGroupModal(): void {
    isGroupModalOpen.value = false
  }

  /** 打开门铃弹窗 */
  function openDoorbellModal(): void {
    isDoorbellModalOpen.value = true
  }
  /** 关闭门铃弹窗 */
  function closeDoorbellModal(): void {
    isDoorbellModalOpen.value = false
  }

  /** 打开智能管家对话弹层（首页卡片与悬浮按钮共用同一状态） */
  function openAgentChat(): void {
    isAgentChatOpen.value = true
  }
  /** 关闭智能管家对话弹层 */
  function closeAgentChat(): void {
    isAgentChatOpen.value = false
  }

  /** 带着一条待发送消息打开管家对话（悬浮伴侣语音松手后调用） */
  function queueAgentPrompt(text: string): void {
    const message = String(text || '').trim()
    if (!message) return
    pendingAgentPrompt.value = message
    isAgentChatOpen.value = true
  }
  /** 对话面板取走消息后清空，避免重复发送 */
  function clearAgentPrompt(): void {
    pendingAgentPrompt.value = ''
  }

  /** 解锁设置页（允许进入设置） */
  function unlockSettings(): void {
    isSettingsUnlocked.value = true
  }
  /** 重新锁定设置页 */
  function lockSettings(): void {
    isSettingsUnlocked.value = false
  }

  /**
   * 控制"缺失脚本"提示弹窗的显隐。
   * @param nextValue 是否显示，默认 true
   */
  function showScriptMissingModal(nextValue = true): void {
    isScriptMissing.value = nextValue
  }
  /** 触发升级提示弹窗 */
  function triggerUpgrade(): void {
    isUpgradeModalOpen.value = true
  }
  /**
   * 推送一条 Toast 通知。
   *
   * 同一条 (type, message) 在合并窗口内重复推送时不再新起卡片，而是累加到已有卡片上的
   * ×N 徽标：批量操作（一次关十几盏灯）与批量失败（HA 断连、乐观更新超时回滚）都是
   * 「一条手势 → N 条相同提示」，逐条 push 会把右侧堆成一堵墙。
   *
   * @param message 通知正文
   * @param type 通知类型，默认 'info'
   * @param duration 自动关闭时长（毫秒），默认 3000；<=0 则常驻直至手动移除
   */
  function notify(
    message: string,
    type: NotifyType = 'info',
    duration = 3000,
    retry?: () => void | Promise<void>,
  ): void {
    const merged = notifyCoalescer.hit(type, message)
    if (merged) {
      const target = notifications.value.find((item) => item.id === merged.id)
      if (target) {
        // 只更新 count（独立徽标、aria-hidden 渲染），不改 message：
        // message 变化会让 assertive live region 重新播报，合并 12 条等于连念 12 次。
        target.count = merged.count
        if (duration > 0) startNotificationTimer(target.id, duration)
        return
      }
      // 卡片已被移除但记录还在：清掉记录，按新建处理，避免合并到不存在的卡片
      notifyCoalescer.forget(merged.id)
    }
    const id = Math.random().toString(36).substring(2, 11)
    notifications.value.push({ id, message, type, duration, retry })
    notifyCoalescer.remember(type, message, id)
    if (duration > 0) startNotificationTimer(id, duration)
    trimNotifications()
  }

  /** 按上限回收最旧的 Toast（最旧优先）。 */
  function trimNotifications(): void {
    while (notifications.value.length > NOTIFY_MAX_VISIBLE) {
      const removed = notifications.value.shift()
      if (!removed) return
      clearNotificationTimer(removed.id)
      notifyCoalescer.forget(removed.id)
    }
  }
  /**
   * 按 ID 移除一条通知。
   * @param id 通知 ID
   */
  function removeNotification(id: string): void {
    clearNotificationTimer(id)
    notifyCoalescer.forget(id)
    notifications.value = notifications.value.filter((n) => n.id !== id)
  }

  // 自动关闭计时器（可暂停）
  // 悬停 / 键盘聚焦时暂停：长文案或需要点开的提示不该在鼠标还停在上面时消失。
  // 每个通知独立计时，剩余时长在暂停时按已过时间扣减，恢复后接着走。
  const notificationTimers = new Map<
    string,
    { handle?: ReturnType<typeof setTimeout>; remaining: number; startedAt: number }
  >()

  /** 启动（或重启）某条通知的自动关闭计时。 */
  function startNotificationTimer(id: string, ms: number): void {
    clearNotificationTimer(id)
    const startedAt = Date.now()
    const handle = setTimeout(() => {
      notificationTimers.delete(id)
      removeNotification(id)
    }, ms)
    notificationTimers.set(id, { handle, remaining: ms, startedAt })
  }

  /** 清掉某条通知的计时器（不移除通知本身）。 */
  function clearNotificationTimer(id: string): void {
    const entry = notificationTimers.get(id)
    if (!entry) return
    if (entry.handle) clearTimeout(entry.handle)
    notificationTimers.delete(id)
  }

  /**
   * 暂停某条通知的自动关闭（鼠标移入 / 键盘聚焦）。
   * 剩余时长至少保留 600ms，避免「一恢复就消失」让用户来不及看清。
   * @param id 通知 ID
   */
  function pauseNotification(id: string): void {
    const entry = notificationTimers.get(id)
    if (!entry) return
    const elapsed = entry.startedAt ? Date.now() - entry.startedAt : 0
    const remaining = Math.max(entry.remaining - elapsed, 600)
    if (entry.handle) clearTimeout(entry.handle)
    // startedAt 置 0 作为「已暂停」标记，resume 时按剩余时长重新起算
    notificationTimers.set(id, { remaining, startedAt: 0 })
  }

  /**
   * 恢复某条通知的自动关闭（鼠标移出 / 焦点离开）。
   * @param id 通知 ID
   */
  function resumeNotification(id: string): void {
    const entry = notificationTimers.get(id)
    if (!entry || entry.startedAt) return
    const item = notifications.value.find((n) => n.id === id)
    if (!item || item.duration <= 0) return
    startNotificationTimer(id, entry.remaining)
  }

  /**
   * 弹出确认对话框，返回 Promise 等待用户选择。
   * @param message 正文
   * @param title 标题，默认空
   * @param opts 额外选项（confirmText / cancelText / type），均为可选
   * @returns 用户是否点击确认
   */
  function confirm(message: string, title = '', opts: Record<string, string> = {}): Promise<boolean> {
    // 新确认弹窗弹出前，先把未关闭的旧弹窗按"取消" resolve，避免旧 Promise 永久悬挂
    if (activeConfirm.value) {
      // 被新确认框顶掉不等于用户点了取消：布局草稿等调用方要能区分，避免误清本地草稿。
      lastConfirmReason.value = 'replaced'
      activeConfirm.value.resolve(false)
      activeConfirm.value = null
    }
    return new Promise((resolve) => {
      activeConfirm.value = {
        title: title || '确认操作',
        message,
        confirmText: opts.confirmText || '确定',
        cancelText: opts.cancelText || '取消',
        type: opts.type || 'primary',
        resolve,
      }
    })
  }
  /**
   * 关闭确认对话框并以给定结果 resolve 调用方 Promise。
   * @param result 用户是否确认
   */
  function resolveConfirm(result: boolean, reason: ConfirmCloseReason = result ? 'confirm' : 'cancel'): void {
    if (activeConfirm.value) {
      lastConfirmReason.value = reason
      activeConfirm.value.resolve(result)
      activeConfirm.value = null
    }
  }

  /**
   * 弹出输入对话框，返回 Promise 等待用户输入。
   * @param message 正文，默认空
   * @param opts 输入框配置（标题/标签/默认值/必填等）
   * @returns 用户输入字符串；取消则返回 null
   */
  function prompt(
    message = '',
    opts: {
      title?: string
      label?: string
      placeholder?: string
      defaultValue?: string
      confirmText?: string
      cancelText?: string
      required?: boolean
      requiredMessage?: string
      /** 密码输入：掩码显示并阻止浏览器自动填充明文回填 */
      password?: boolean
    } = {},
  ): Promise<string | null> {
    // 新输入弹窗弹出前，先把未关闭的旧弹窗按"取消" resolve，避免旧 Promise 永久悬挂
    if (activePrompt.value) {
      activePrompt.value.resolve(null)
      activePrompt.value = null
    }
    return new Promise((resolve) => {
      activePrompt.value = {
        title: String(opts.title || '输入'),
        message,
        label: String(opts.label || ''),
        placeholder: String(opts.placeholder || ''),
        defaultValue: String(opts.defaultValue ?? ''),
        confirmText: String(opts.confirmText || '确定'),
        cancelText: String(opts.cancelText || '取消'),
        required: opts.required !== false,
        requiredMessage: String(opts.requiredMessage || '请输入内容'),
        password: opts.password === true,
        resolve,
      }
    })
  }
  /**
   * 关闭输入对话框并以给定结果 resolve 调用方 Promise。
   * @param result 用户输入字符串，或 null 表示取消
   */
  function resolvePrompt(result: string | null): void {
    if (activePrompt.value) {
      activePrompt.value.resolve(result)
      activePrompt.value = null
    }
  }

  return {
    isEditMode,
    selectedWidgetId,
    placementEntity,
    showExitEditConfirm,
    isMediaPlayerOpen,
    activeMediaEntityId,
    openMediaPlayer,
    closeMediaPlayer,
    isEntityControlOpen,
    entityControlEntityId,
    openEntityControl,
    closeEntityControl,
    isGroupModalOpen,
    groupModalDomain,
    groupModalSensors,
    openGroupModal,
    closeGroupModal,
    isDoorbellModalOpen,
    openDoorbellModal,
    closeDoorbellModal,
    isAgentChatOpen,
    openAgentChat,
    closeAgentChat,
    pendingAgentPrompt,
    queueAgentPrompt,
    clearAgentPrompt,
    isSettingsUnlocked,
    unlockSettings,
    lockSettings,
    isUpgradeModalOpen,
    isScriptMissing,
    showScriptMissingModal,
    triggerUpgrade,
    notifications,
    notify,
    removeNotification,
    pauseNotification,
    resumeNotification,
    activeConfirm,
    lastConfirmReason,
    confirm,
    resolveConfirm,
    activePrompt,
    prompt,
    resolvePrompt,
  }
}

export const useChromeStore = defineStore('chrome', () => createUIChromeState())
