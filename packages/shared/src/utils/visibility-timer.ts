/**
 * 可见性感知定时器单一核心实现。
 *
 * 页面隐藏时暂停纯 UI 轮询 / 倒计时 / 诊断采样，重新可见后按需立即补跑一次再恢复周期。
 * 媒体播放 / 上传 / 录屏等后台需持续工作的定时器不要使用本工具。
 *
 * 对外提供两套兼容适配：
 * - `createVisibilityInterval`（主人应用）：自动启动，返回 `dispose()` / `active`；
 * - `createToggleableVisibilityInterval`（商店 / 弹窗）：显式 `start()` / `stop()`，返回 `running`。
 *
 * 公共行为：
 * - `documentRef` 可注入，便于无 DOM 单测；
 * - 隐藏期间不创建 interval；
 * - 恢复可见时若原本处于计时状态，立即补跑回调（受 `runOnVisible` / `runOnResume` 控制）；
 * - dispose / stop 均幂等，重复调用不重复清理或重复解绑。
 */
export interface VisibilityTimerHandle {
  /** 停止定时器并解绑 visibilitychange（幂等）。 */
  dispose(): void
  /** 当前是否在计时。 */
  readonly active: boolean
}

export interface VisibilityIntervalOptions {
  /** 重新可见时是否立即补跑一次，默认 true。 */
  runOnVisible?: boolean
  /** 测试注入用 document。 */
  documentRef?: Document
}

export interface VisibilityInterval {
  start(): void
  stop(): void
  readonly running: boolean
}

export interface ToggleableVisibilityIntervalOptions {
  /** 恢复可见时（以及可见状态下 start 时）是否立即补跑一次，默认 true。 */
  runOnResume?: boolean
  /** 测试注入用 document。 */
  documentRef?: Document
}

function resolveDocument(doc: Document | undefined): Document | undefined {
  return doc ?? (typeof document === 'undefined' ? undefined : document)
}

function isDocumentHidden(doc: Document | undefined): boolean {
  return !!doc && (doc.hidden || doc.visibilityState === 'hidden')
}

function normalizeIntervalMs(intervalMs: number): number {
  // 下限 16ms 避免调用方传 0 造成忙等；非法值回落 1s。
  return Math.max(16, Number(intervalMs) || 1000)
}

/** 主人应用适配：创建即启动，页面隐藏自动暂停的周期定时器。 */
export function createVisibilityInterval(
  handler: () => void,
  intervalMs: number,
  options: VisibilityIntervalOptions = {},
): VisibilityTimerHandle {
  const doc = resolveDocument(options.documentRef)
  const runOnVisible = options.runOnVisible !== false
  const delay = normalizeIntervalMs(intervalMs)
  let timerId: ReturnType<typeof setInterval> | null = null
  let disposed = false

  const stopTimer = () => {
    if (timerId !== null) clearInterval(timerId)
    timerId = null
  }
  const startTimer = () => {
    if (disposed || timerId !== null || isDocumentHidden(doc)) return
    timerId = setInterval(handler, delay)
  }
  const handleVisibilityChange = () => {
    if (isDocumentHidden(doc)) {
      stopTimer()
      return
    }
    const wasStopped = timerId === null
    startTimer()
    if (runOnVisible && wasStopped && !disposed) handler()
  }

  doc?.addEventListener?.('visibilitychange', handleVisibilityChange)
  startTimer()

  return {
    dispose() {
      if (disposed) return
      disposed = true
      stopTimer()
      doc?.removeEventListener?.('visibilitychange', handleVisibilityChange)
    },
    get active() {
      return timerId !== null && !disposed
    },
  }
}

/** 商店适配：显式 start / stop，隐藏暂停、可见恢复并补跑的周期定时器。 */
export function createToggleableVisibilityInterval(
  callback: () => void,
  intervalMs = 1000,
  options: ToggleableVisibilityIntervalOptions = {},
): VisibilityInterval {
  const doc = resolveDocument(options.documentRef)
  const runOnResume = options.runOnResume !== false
  const delay = normalizeIntervalMs(intervalMs)
  let handle: ReturnType<typeof setInterval> | undefined
  let active = false

  const clear = () => {
    if (handle === undefined) return
    clearInterval(handle)
    handle = undefined
  }

  const sync = () => {
    if (!active) return
    if (isDocumentHidden(doc)) {
      clear()
      return
    }
    if (handle === undefined) handle = setInterval(callback, delay)
  }

  const handleVisibilityChange = () => {
    if (!active) return
    if (!isDocumentHidden(doc)) {
      sync()
      if (runOnResume) callback()
    } else {
      clear()
    }
  }

  return {
    start() {
      if (active) return
      active = true
      doc?.addEventListener?.('visibilitychange', handleVisibilityChange)
      sync()
      if (!isDocumentHidden(doc) && runOnResume) callback()
    },
    stop() {
      if (!active) return
      active = false
      doc?.removeEventListener?.('visibilitychange', handleVisibilityChange)
      clear()
    },
    get running() {
      return active
    },
  }
}
