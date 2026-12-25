import { ref, computed, watch, shallowRef, onMounted, onUnmounted, onActivated, onDeactivated } from 'vue'
import { fetchSecurityPanelStatus } from '@/modules/security/api/security'
import { useAuthStore } from '../../auth/model/store'
import {
  registerSecurityPanelRefreshHandler,
  registerSecurityPanelModeHandler,
  registerSecurityEntryHandlers,
  registerAuthResetHandler,
  type SecurityModeSocketPayload,
  type SecurityEntrySocketPayload,
} from '@/core/bridge/store-bridge'
import { sharedFetch, schedulePoll, invalidateSharedFetch } from '@/core/base/poll-scheduler'

/* 原 useSecurityPanelStatus.ts 的实现 */

/** 安防面板区域结构 */
type SecurityPanelZone = {
  /** 区域 ID */
  id: string
  /** 区域名称 */
  name: string
  /** 区域传感器 ID 列表 */
  sensors?: string[]
  /** 是否已布防 */
  armed?: boolean
  /** 区域类型（all/perimeter/room 等） */
  zoneType?: string
  /** 关联房间 ID */
  roomId?: string
}

// 模块级共享状态：跨组件复用同一份轮询结果
const currentMode = ref('disarmed')
// 使用 shallowRef 避免 zones 数组深层响应式带来的性能开销
const zones = shallowRef<SecurityPanelZone[]>([])
/**
 * 进入延时待触发状态（后端 `security.entryPending` / `/security-panel/status`）。
 *
 * 布防后开门进屋，用户只有 N 秒撤防窗口；没有这份状态时界面什么都不显示，
 * 用户只会听到告警突然响起。`null` 表示当前没有待触发的进门事件。
 */
const entryPending = ref<EntryPendingState | null>(null)
/** 倒计时刷新节拍：每 500ms 重算一次剩余秒数（只在本模块有 pending 时启用） */
const entryTickAt = ref(0)
let entryTickTimer: ReturnType<typeof setInterval> | null = null

/** 进入延时视图模型（字段与后端 `EntryDelayController.status()` 对齐） */
interface EntryPendingState {
  /** 触发进门的实体 ID（窗口内合并后可能多个） */
  entityIds: string[]
  /** 实体展示名，与 entityIds 一一对应 */
  friendlyNames: string[]
  /** 命中并待告警的防区 ID */
  zoneIds: string[]
  /** 防区展示名，与 zoneIds 一一对应 */
  zoneNames: string[]
  /** 窗口开始时刻（毫秒） */
  startedAt: number
  /** 撤防截止时刻（毫秒）；到 0 即失去撤防窗口 */
  deadlineAt: number
}

/** 把后端 / Socket 负载归一成视图模型；缺截止时刻或已结束返回 null。 */
function normalizeEntryPending(raw: unknown): EntryPendingState | null {
  if (!raw || typeof raw !== 'object') return null
  const data = raw as SecurityEntrySocketPayload
  if (data.pending === false) return null
  const deadlineAt = Number(data.deadlineAt ?? 0)
  if (!deadlineAt || !Number.isFinite(deadlineAt)) return null
  const entityIds = Array.isArray(data.entityIds)
    ? data.entityIds.map((id) => String(id))
    : data.entityId
      ? [String(data.entityId)]
      : []
  const friendlyNames = Array.isArray(data.friendlyNames)
    ? data.friendlyNames.map((name) => String(name))
    : data.friendlyName
      ? [String(data.friendlyName)]
      : []
  const zoneIds = Array.isArray(data.zoneIds) ? data.zoneIds.map((id) => String(id)) : []
  const zoneNames = Array.isArray(data.zoneNames) ? data.zoneNames.map((name) => String(name)) : []
  return {
    entityIds,
    friendlyNames,
    zoneIds,
    zoneNames,
    startedAt: Number(data.startedAt ?? 0),
    deadlineAt,
  }
}

/** 停掉倒计时节拍（没有 pending 时不留常驻定时器）。 */
function stopEntryTicker() {
  if (entryTickTimer === null) return
  clearInterval(entryTickTimer)
  entryTickTimer = null
}

/** 启动倒计时节拍；只有存在订阅者且页面可见时才运行，零订阅时停止。 */
function ensureEntryTicker() {
  if (entryTickTimer !== null) return
  if (subscriberCount <= 0) return
  if (typeof document !== 'undefined' && document.hidden) return
  entryTickTimer = setInterval(() => {
    entryTickAt.value = Date.now()
    const pending = entryPending.value
    if (pending && Date.now() >= pending.deadlineAt) {
      // 正常路径后端会补一条 resolved；这里只是客户端兜底（网络抖动 / 页面休眠）。
      clearEntryPending()
    }
  }, 500)
}

/** 清空进入延时状态并停止节拍。 */
function clearEntryPending() {
  entryPending.value = null
  stopEntryTicker()
}

/** 写入进入延时状态（开始或窗口内合并）。 */
function writeEntryPending(raw: unknown) {
  const next = normalizeEntryPending(raw)
  if (!next) {
    clearEntryPending()
    return
  }
  entryPending.value = next
  entryTickAt.value = Date.now()
  ensureEntryTicker()
}

/** 剩余撤防秒数（节拍驱动，页面内实时递减）。 */
const entryRemainingSeconds = computed(() => {
  entryTickAt.value // 依赖节拍：500ms 重算一次
  const pending = entryPending.value
  if (!pending) return 0
  return Math.max(0, Math.ceil((pending.deadlineAt - Date.now()) / 1000))
})
const loading = ref(true)
const ready = ref(false)
const error = ref<string>('')
let subscriberCount = 0
// 轮询任务取消函数（注册到全局调度器，页面隐藏时由调度器统一暂停）
let pollCancel: (() => void) | null = null
const POLL_MS = 10000
/** 状态代际：布防/WS patch 后递增，丢弃在途 poll 写回的旧 mode */
let statusGeneration = 0

/** 有订阅者（浮动图层 / 安防页）、已认证且页面可见时轮询 */
function shouldPoll() {
  if (subscriberCount <= 0) return false
  if (typeof document !== 'undefined' && document.hidden) return false
  if (!useAuthStore().isAuthenticated) return false
  return true
}

/**
 * 拉取最新面板状态（带去重与认证校验）
 * @sideEffects 更新 currentMode/zones/ready/error/loading
 * @exceptions 404 时静默清空 error；其他错误写入 error 文案
 */
async function refresh(force = false) {
  const authStore = useAuthStore()
  if (!authStore.isAuthenticated) {
    loading.value = false
    return
  }
  if (!force && !shouldPoll()) return
  if (force) {
    // force 的语义是「务必读到最新状态」：不清共享缓存会拿到 10s 内的旧快照，
    // 布防/撤防后手动刷新仍显示旧模式。
    invalidateSharedFetch('security:panel-status')
  }
  const generation = statusGeneration
  try {
    // sharedFetch 在 POLL_MS 窗口内合并重复请求
    await sharedFetch(
      'security:panel-status',
      async () => {
        const { data } = await fetchSecurityPanelStatus()
        // 在途 poll 不得盖掉布防/WS 刚写入的更新 mode
        if (generation !== statusGeneration) return data
        currentMode.value = data.mode || 'disarmed'
        zones.value = data.zones || []
        // 页面刷新 / 重进时从这里恢复倒计时（WS 只保证在线期间的状态）。
        writeEntryPending(data.entryPending)
        ready.value = true
        error.value = ''
        return data
      },
      POLL_MS,
    )
  } catch (e) {
    const status = (e as { response?: { status?: number } })?.response?.status
    if (status === 404) {
      // 404 表示后端未启用安防面板，静默处理。
      if (!ready.value) ready.value = false
      error.value = ''
    } else {
      // 注意：**不要**把已就绪的 ready 打回 false。ready 的语义是「已完成首次加载、
      // 后端区域列表已经是权威数据源」，区域配置页据此决定是否还能回退布局。
      // 一次轮询抖动就打回未就绪，会让页面重新拿（可能已过期的）布局做 bootstrap，
      // 用户随后保存就把已删除的区域又「复活」了。
      error.value = '安防面板状态不可用，请稍后重试'
    }
  } finally {
    loading.value = false
  }
}

/**
 * 应用 WebSocket 推送的安防模式变更
 * @param data 模式变更 payload
 * @sideEffects 更新 currentMode/zones；zones 为空时触发 refresh
 */
function applyModeFromSocket(data: SecurityModeSocketPayload) {
  statusGeneration++
  invalidateSharedFetch('security:panel-status')
  if (data?.mode) currentMode.value = data.mode
  const list = zones.value
  if (!list.length) {
    void refresh(true)
    return
  }
  if (data.mode === 'disarmed') {
    zones.value = list.map((z) => ({ ...z, armed: false }))
    return
  }
  if (Array.isArray(data.zones)) {
    const armedSet = new Set(data.zones)
    zones.value = list.map((z) => ({ ...z, armed: armedSet.has(z.id) }))
    return
  }
  void refresh(true)
}

/**
 * 应用 WebSocket 推送的进入延时开始 / 窗口内合并。
 * @param data 进入延时负载（含截止时刻与合并后的实体 / 防区）
 */
function applyEntryPendingFromSocket(data: SecurityEntrySocketPayload) {
  // 与模式变更共用代际：在途 poll 不得用旧快照把刚收到的 pending 清掉。
  statusGeneration++
  invalidateSharedFetch('security:panel-status')
  writeEntryPending(data)
}

/**
 * 应用 WebSocket 推送的进入延时结束（撤防取消 / 到点派发）。
 * 必须无条件清态：漏这一条会让倒计时永久停在界面上。
 */
function applyEntryResolvedFromSocket(_data: SecurityEntrySocketPayload) {
  statusGeneration++
  invalidateSharedFetch('security:panel-status')
  clearEntryPending()
}

// 注册刷新与模式变更处理器（模块级一次性注册）；零订阅时忽略 socket 推送，等重新订阅后由 refresh 同步。
registerSecurityPanelRefreshHandler(() => {
  if (subscriberCount > 0) void refresh()
})
registerSecurityPanelModeHandler((data) => {
  if (subscriberCount > 0) applyModeFromSocket(data)
})
registerSecurityEntryHandlers(
  (data) => {
    if (subscriberCount > 0) applyEntryPendingFromSocket(data)
  },
  (data) => {
    if (subscriberCount > 0) applyEntryResolvedFromSocket(data)
  },
)

/** 重置安防面板的会话级共享状态（登录 / 登出 / 401 时调用，避免跨会话残留上一账号的数据）。 */
export function resetSecurityPanelState(): void {
  stopPolling()
  clearEntryPending()
  entryTickAt.value = 0
  currentMode.value = 'disarmed'
  zones.value = []
  loading.value = true
  ready.value = false
  error.value = ''
  statusGeneration++
  invalidateSharedFetch('security:panel-status')
}
registerAuthResetHandler(resetSecurityPanelState)

/** 启动轮询：已注册时跳过 */
function startPolling() {
  if (!shouldPoll()) return
  // 避免重复注册轮询任务
  if (pollCancel) return
  void refresh()
  // 经全局调度器轮询：页面隐藏时自动暂停，恢复可见时立即刷新
  pollCancel = schedulePoll(
    'security:panel-status-poll',
    () => {
      void refresh()
    },
    POLL_MS,
  )
}

/** 停止轮询并取消调度任务 */
function stopPolling() {
  if (pollCancel) {
    pollCancel()
    pollCancel = null
  }
}

/** 根据订阅者数量与页面可见性同步轮询与倒计时节拍状态 */
function syncPollingForSubscribers() {
  if (subscriberCount <= 0) {
    stopPolling()
    stopEntryTicker()
    return
  }
  // hidden 时停表（visibilitychange 经 onVisibilityChange 汇入这里）；恢复可见且有 pending 时再启动。
  if (entryPending.value && (typeof document === 'undefined' || !document.hidden)) ensureEntryTicker()
  else stopEntryTicker()
  if (shouldPoll()) startPolling()
  else stopPolling()
}

/** 页面可见性变化回调 */
function onVisibilityChange() {
  syncPollingForSubscribers()
}

/**
 * 安防面板状态 composable
 * @returns 共享状态与方法
 *   - currentMode/zones/loading/ready/error: 响应式状态
 *   - refresh: 手动刷新
 *   - patchModeFromSocket: 应用 WebSocket 模式变更
 */
export function useSecurityPanelStatus() {
  const authStore = useAuthStore()
  /**
   * 订阅/退订必须幂等：`onMounted` 与 `onActivated` 在首次进入会**都触发**，
   * 而 `<KeepAlive>` 切走时只触发 `deactivated`、不触发 `unmounted`。
   * 只挂 mounted/unmounted 时，用户切到别的 Tab 后 `subscriberCount` 永远 > 0，
   * 安防状态列每 10s 仍在后台请求（回到设置的其它页面也一样）。幂等的
   * subscribe/unsubscribe 让四条生命周期钩子可以安全地都挂上。
   */
  let isSubscribed = false
  const subscribe = () => {
    if (isSubscribed) return
    isSubscribed = true
    subscriberCount++
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVisibilityChange)
    }
    syncPollingForSubscribers()
    if (entryPending.value) ensureEntryTicker()
    // 已有缓存时立即结束 loading，避免闪烁
    if (ready.value) {
      loading.value = false
    }
  }
  const unsubscribe = () => {
    if (!isSubscribed) return
    isSubscribed = false
    subscriberCount--
    if (subscriberCount === 0 && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
    syncPollingForSubscribers()
  }
  onMounted(subscribe)
  onActivated(subscribe)
  onUnmounted(unsubscribe)
  onDeactivated(unsubscribe)
  watch(
    () => [authStore.user, authStore.isAuthenticated] as const,
    ([user, ok]: readonly [string | null, boolean], previous: readonly [string | null, boolean]) => {
      // 会话切换（登出 / 换账号）立即清空共享状态，不把上一会话的布防模式与倒计时留给下一个用户。
      if (!ok || (previous[1] && ok && previous[0] !== user)) {
        resetSecurityPanelState()
      }
      if (ok && subscriberCount > 0 && shouldPoll()) refresh()
    },
  )
  return {
    currentMode,
    zones,
    loading,
    ready,
    error,
    entryPending,
    entryRemainingSeconds,
    refresh,
    patchModeFromSocket: applyModeFromSocket,
  }
}
