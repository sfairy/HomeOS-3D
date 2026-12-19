/** 舞台 iframe 与宿主的显式 dispose 握手：主动回收 WebGL / 场景资源，避免仅移除节点导致上下文滞留。 */

export const STAGE_MESSAGE_CHANNEL = 'hb-i3d-v1'

export interface StageDisposeEnvironment {
  windowRef?: any
  locationRef?: { origin?: string }
  frameWindow?: any
  setTimeoutRef?: (handler: () => void, timeout?: number) => any
  clearTimeoutRef?: (timer: any) => void
}

/** 宿主侧：向舞台 iframe 发送 dispose，等待 stage-disposed ACK（超时兜底）。 */
export function disposeStageFrameElement(
  frameElement: any,
  timeoutMs = 140,
  environment: StageDisposeEnvironment = {},
): Promise<void> {
  let frameWindow = environment.frameWindow
  if (!frameWindow) {
    try {
      frameWindow = frameElement?.contentWindow
    } catch {
      frameWindow = null
    }
  }
  if (!frameWindow) return Promise.resolve()

  const windowRef = environment.windowRef ?? (typeof window === 'undefined' ? null : window),
    origin = environment.locationRef?.origin ?? (typeof location === 'undefined' ? '' : location.origin),
    scheduleTimeout = environment.setTimeoutRef ?? setTimeout,
    cancelTimeout = environment.clearTimeoutRef ?? clearTimeout

  return new Promise((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      windowRef?.removeEventListener?.('message', onDisposeMessage)
      cancelTimeout(fallbackTimer)
      resolve()
    }
    const onDisposeMessage = (event: any) => {
      if (event.origin !== origin || event.source !== frameWindow) return
      if (event.data?.channel === STAGE_MESSAGE_CHANNEL && event.data?.type === 'stage-disposed') finish()
    }
    windowRef?.addEventListener?.('message', onDisposeMessage)
    const fallbackTimer = scheduleTimeout(finish, timeoutMs)
    try {
      frameWindow.postMessage(
        {
          channel: STAGE_MESSAGE_CHANNEL,
          type: 'dispose',
        },
        origin,
      )
    } catch {
      finish()
    }
  })
}

/** 舞台侧：先执行完整 dispose（含 WebGL forceContextLoss），再回 stage-disposed ACK。 */
export function respondToStageDispose(
  host: { disposeStageResources?: () => void },
  environment: { parentWindow?: any; origin?: string } = {},
): void {
  try {
    host.disposeStageResources?.()
  } catch {
    /* 单步清理失败仍要回 ACK，否则宿主只能等超时 */
  }
  const origin = environment.origin ?? (typeof location === 'undefined' ? '' : location.origin),
    parentWindow =
      'parentWindow' in environment ? environment.parentWindow : typeof window === 'undefined' ? null : window.parent
  try {
    parentWindow?.postMessage(
      {
        channel: STAGE_MESSAGE_CHANNEL,
        type: 'stage-disposed',
      },
      origin,
    )
  } catch {
    /* 跨源 / 已销毁文档：ACK 失败不阻断本地清理 */
  }
}
