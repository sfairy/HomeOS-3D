/**
 * 可见性感知定时器：页面隐藏时暂停纯 UI 轮询 / 刷新 / 诊断采样，
 * 重新可见后按需立即补跑一次再恢复周期。媒体播放 / 上传 / 录屏等后台需持续工作的定时器不要使用本工具。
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

function isDocumentHidden(doc: Document | undefined): boolean {
  return !!doc && (doc.hidden || doc.visibilityState === 'hidden')
}

/** 创建一个页面隐藏自动暂停的周期定时器。 */
export function createVisibilityInterval(
  handler: () => void,
  intervalMs: number,
  options: VisibilityIntervalOptions = {},
): VisibilityTimerHandle {
  const doc = options.documentRef ?? (typeof document === 'undefined' ? undefined : document)
  const runOnVisible = options.runOnVisible !== false
  const delay = Math.max(16, Number(intervalMs) || 1000)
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
    runOnVisible && wasStopped && !disposed && handler()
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

/** 便捷函数：启动并返回释放函数，便于在 Vue watch / onBeforeUnmount 中直接保存。 */
export function startVisibilityInterval(
  handler: () => void,
  intervalMs: number,
  options?: VisibilityIntervalOptions,
): () => void {
  const handle = createVisibilityInterval(handler, intervalMs, options)
  return () => handle.dispose()
}
