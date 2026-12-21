import '@/styles/bundled/studio/shared/viewport-transition.css'

/** 等一帧（带超时兜底，页签不可见时 rAF 不触发也不会永久挂起）。 */
export function nextAnimationFrame(timeoutMs = 80): Promise<void> {
  if (typeof requestAnimationFrame !== 'function') return Promise.resolve()
  return new Promise((resolve) => {
    let settled = false
    let frameId = 0
    let timeoutId: ReturnType<typeof setTimeout> | null = null
    const finish = () => {
      if (settled) return
      settled = true
      if (frameId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frameId)
      if (timeoutId !== null) clearTimeout(timeoutId)
      resolve()
    }
    frameId = requestAnimationFrame(finish)
    if (timeoutMs > 0) timeoutId = setTimeout(finish, timeoutMs)
  })
}

export type ViewportTransitionTone = 'dark' | 'light' | 'transparent'

export interface ViewportTransitionBeginOptions {
  host?: HTMLElement | null
  paintSnapshot?: ((canvas: HTMLCanvasElement) => boolean | void) | null
  snapshot?: HTMLElement | null
  indicator?: boolean
  label?: string
  tone?: ViewportTransitionTone
  durationMs?: number
  minVisibleMs?: number
}

export interface ViewportTransitionHandle {
  readonly active: boolean
  begin(options?: ViewportTransitionBeginOptions): (options?: { immediate?: boolean }) => void
  cancel(): void
  dispose(): void
}

interface ViewportTransitionFactories {
  doc?: Document | null
  reducedMotion?: () => boolean
  now?: () => number
  scheduleFrame?: (callback: FrameRequestCallback) => number
  cancelFrame?: (handle: number) => void
  setTimer?: (callback: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void
  snapshotClassName?: string
}

export function createViewportTransition(factories: ViewportTransitionFactories = {}): ViewportTransitionHandle {
  const doc = factories.doc ?? (typeof document !== 'undefined' ? document : null)
  const reducedMotion =
    factories.reducedMotion ??
    (() => typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  const now =
    factories.now ??
    (() =>
      typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now())
  const scheduleFrame =
    factories.scheduleFrame ??
    ((callback: FrameRequestCallback) =>
      typeof requestAnimationFrame === 'function' ? requestAnimationFrame(callback) : (callback(0), 0))
  const cancelFrame =
    factories.cancelFrame ??
    ((handle: number) => typeof cancelAnimationFrame === 'function' && handle && cancelAnimationFrame(handle))
  const setTimer = factories.setTimer ?? ((callback: () => void, ms: number) => setTimeout(callback, ms))
  const clearTimer = factories.clearTimer ?? ((handle: ReturnType<typeof setTimeout>) => clearTimeout(handle))
  const snapshotClassName = factories.snapshotClassName ?? 'hb-vp-snapshot preview-crossfade-overlay'

  let generation = 0
  let isActive = false
  let revealTimer: ReturnType<typeof setTimeout> | null = null
  let finishTimer: ReturnType<typeof setTimeout> | null = null
  let firstFrame = 0
  let secondFrame = 0
  let snapshotCanvas: HTMLCanvasElement | null = null
  let indicatorElement: HTMLElement | null = null
  let indicatorLabel: HTMLElement | null = null
  let externalSnapshot: HTMLElement | null = null

  function clearScheduledWork() {
    if (revealTimer !== null) clearTimer(revealTimer)
    revealTimer = null
    if (finishTimer !== null) clearTimer(finishTimer)
    finishTimer = null
    if (firstFrame) cancelFrame(firstFrame)
    firstFrame = 0
    if (secondFrame) cancelFrame(secondFrame)
    secondFrame = 0
  }

  function removeExternalSnapshot() {
    externalSnapshot?.remove?.()
    externalSnapshot = null
  }

  function restoreLayers() {
    removeExternalSnapshot()
    if (snapshotCanvas) {
      snapshotCanvas.hidden = true
      snapshotCanvas.style.transition = 'none'
      snapshotCanvas.style.opacity = '1'
    }
    if (indicatorElement) {
      indicatorElement.hidden = true
      indicatorElement.classList?.remove?.('is-leaving')
      indicatorElement.style.transition = 'none'
      indicatorElement.style.opacity = ''
    }
  }

  function ensureSnapshotCanvas(host: HTMLElement): HTMLCanvasElement | null {
    if (!doc?.createElement) return null
    if (!snapshotCanvas) {
      snapshotCanvas = doc.createElement('canvas')
      snapshotCanvas.className = snapshotClassName
      snapshotCanvas.setAttribute?.('aria-hidden', 'true')
      snapshotCanvas.hidden = true
    }
    if (snapshotCanvas.parentElement !== host) host.append?.(snapshotCanvas)
    return snapshotCanvas
  }

  function ensureIndicator(host: HTMLElement): HTMLElement | null {
    if (!doc?.createElement) return null
    if (!indicatorElement) {
      indicatorElement = doc.createElement('div')
      indicatorElement.className = 'hb-viewport-transition'
      indicatorElement.setAttribute?.('role', 'status')
      indicatorElement.setAttribute?.('aria-live', 'polite')
      indicatorElement.hidden = true
      const card = doc.createElement('div')
      card.className = 'hb-viewport-transition-card'
      const mark = doc.createElement('div')
      mark.className = 'hb-viewport-transition-mark'
      mark.setAttribute?.('aria-hidden', 'true')
      indicatorLabel = doc.createElement('p')
      indicatorLabel.className = 'hb-viewport-transition-label'
      card.append?.(mark, indicatorLabel)
      indicatorElement.append?.(card)
    }
    if (indicatorElement.parentElement !== host) host.append?.(indicatorElement)
    return indicatorElement
  }

  function finishNow() {
    generation++
    isActive = false
    clearScheduledWork()
    restoreLayers()
  }

  function begin(options: ViewportTransitionBeginOptions = {}): (options?: { immediate?: boolean }) => void {
    const {
      host,
      paintSnapshot = null,
      snapshot = null,
      indicator = false,
      label = '',
      tone = 'dark',
      durationMs = 280,
      minVisibleMs = 0,
    } = options
    if (!host) return () => {}
    const prefersReduced = reducedMotion()
    if (prefersReduced && !indicator) return () => {}
    const currentGeneration = ++generation
    clearScheduledWork()
    removeExternalSnapshot()

    let fadingElement: HTMLElement | null = null
    if (snapshot) {
      externalSnapshot = snapshot
      snapshot.classList?.add?.('hb-vp-snapshot')
      snapshot.classList?.remove?.('is-fading')
      snapshot.hidden = false
      snapshot.style?.setProperty('transition', 'none')
      snapshot.style && ((snapshot.style.transition = 'none'), (snapshot.style.opacity = '1'))
      if (snapshot.parentElement !== host) host.append?.(snapshot)
      fadingElement = snapshot
      if (snapshotCanvas) snapshotCanvas.hidden = true
    } else if (typeof paintSnapshot === 'function') {
      const canvas = ensureSnapshotCanvas(host)
      if (canvas) {
        canvas.style.transition = 'none'
        canvas.style.opacity = '1'
        if (paintSnapshot(canvas)) {
          canvas.hidden = false
          fadingElement = canvas
        } else canvas.hidden = true
      }
    } else if (snapshotCanvas) snapshotCanvas.hidden = true

    let activeIndicator: HTMLElement | null = null
    if (indicator) {
      const element = ensureIndicator(host)
      if (element) {
        const resolvedTone = tone === 'light' || tone === 'transparent' ? tone : 'dark'
        element.dataset && (element.dataset.tone = resolvedTone)
        element.setAttribute?.('data-tone', resolvedTone)
        const rect = host.getBoundingClientRect?.()
        const layoutWidth = host.offsetWidth || host.clientWidth || rect?.width || 0
        const scale = rect?.width && layoutWidth > 0 ? rect.width / layoutWidth : 1
        const scaleCompensation = scale > 0.08 && scale < 0.98 ? Math.min(4.5, 1 / scale) : 1
        element.style?.setProperty?.('--hb-vp-scale', scaleCompensation.toFixed(3))
        if (indicatorLabel) indicatorLabel.textContent = label || ''
        element.classList?.remove?.('is-leaving')
        element.style.transition = 'none'
        element.style.opacity = ''
        element.hidden = false
        activeIndicator = element
      }
    } else if (indicatorElement) indicatorElement.hidden = true

    if (!fadingElement && !activeIndicator) {
      isActive = false
      return () => {}
    }
    isActive = true
    const startedAt = now()
    let hasEnded = false
    const startFade = () => {
      if (currentGeneration !== generation) return
      if (prefersReduced || durationMs <= 0) {
        isActive = false
        restoreLayers()
        return
      }
      const transition = `opacity ${durationMs}ms cubic-bezier(0.22, 0.61, 0.36, 1)`
      if (fadingElement && !fadingElement.hidden) {
        fadingElement.getBoundingClientRect?.()
        if (fadingElement.style) {
          fadingElement.style.transition = transition
          fadingElement.style.opacity = '0'
        }
      }
      if (activeIndicator && !activeIndicator.hidden) {
        activeIndicator.getBoundingClientRect?.()
        activeIndicator.style.transition = transition
        activeIndicator.classList?.add?.('is-leaving')
        activeIndicator.style.opacity = '0'
      }
      finishTimer = setTimer(() => {
        finishTimer = null
        if (currentGeneration === generation) {
          isActive = false
          restoreLayers()
        }
      }, durationMs + 40)
    }

    return ({ immediate = false } = {}) => {
      if (hasEnded) return
      hasEnded = true
      if (currentGeneration !== generation) return
      if (immediate || prefersReduced) {
        finishNow()
        return
      }
      let revealed = false
      const reveal = () => {
        if (revealed || currentGeneration !== generation) return
        revealed = true
        if (revealTimer !== null) clearTimer(revealTimer)
        revealTimer = null
        if (firstFrame) cancelFrame(firstFrame)
        firstFrame = 0
        if (secondFrame) cancelFrame(secondFrame)
        secondFrame = 0
        const remaining = activeIndicator && minVisibleMs > 0 ? Math.max(0, minVisibleMs - (now() - startedAt)) : 0
        if (remaining > 8)
          revealTimer = setTimer(() => {
            revealTimer = null
            startFade()
          }, Math.ceil(remaining))
        else startFade()
      }
      revealTimer = setTimer(reveal, 120)
      firstFrame = scheduleFrame(() => {
        firstFrame = 0
        if (revealed || currentGeneration !== generation) return
        secondFrame = scheduleFrame(() => {
          secondFrame = 0
          reveal()
        })
      })
    }
  }

  return {
    get active() {
      return isActive
    },
    begin,
    cancel: finishNow,
    dispose() {
      finishNow()
      snapshotCanvas?.remove?.()
      indicatorElement?.remove?.()
      snapshotCanvas = null
      indicatorElement = null
      indicatorLabel = null
    },
  }
}

/** Studio 共享的视口过渡实例（带加载指示卡与快照淡出）。 */
export const viewportTransition = createViewportTransition()

/** 把一块 canvas 的当前画面复制成静态快照；不可用时返回 null。 */
export function captureCanvasSnapshot(
  source: HTMLCanvasElement | null | undefined,
  doc: Document = document,
): HTMLCanvasElement | null {
  if (!source || !doc?.createElement || !source.width || !source.height) return null
  try {
    const snapshot = doc.createElement('canvas')
    snapshot.className = 'hb-vp-snapshot'
    snapshot.setAttribute('aria-hidden', 'true')
    const width = source.width
    const height = source.height
    snapshot.width = width
    snapshot.height = height
    const context = snapshot.getContext('2d')
    if (!context) return null
    context.drawImage(source, 0, 0, width, height)
    return snapshot
  } catch {
    return null
  }
}

/** 平面画布的交叉淡出快照（对应上游 `plan-crossfade-overlay`）。 */
export function createPlanCrossfade(
  source: HTMLCanvasElement | null | undefined,
  durationMs = 240,
): (options?: { immediate?: boolean }) => void {
  const host = source?.parentElement
  if (!source || !host || !source.width || !source.height) return () => {}
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return () => {}
  let overlay = host.querySelector<HTMLCanvasElement>(':scope > .plan-crossfade-overlay')
  if (!overlay) {
    overlay = document.createElement('canvas')
    overlay.className = 'plan-crossfade-overlay'
    overlay.setAttribute('aria-hidden', 'true')
    overlay.hidden = true
  }
  if (overlay.parentElement !== host) host.append(overlay)
  overlay.style.transition = 'none'
  overlay.style.opacity = '1'
  overlay.width = source.width
  overlay.height = source.height
  const context = overlay.getContext('2d')
  if (!context) return () => {}
  context.clearRect(0, 0, overlay.width, overlay.height)
  context.drawImage(source, 0, 0)
  overlay.hidden = false
  let ended = false
  return ({ immediate = false } = {}) => {
    if (ended) return
    ended = true
    if (immediate) {
      overlay.hidden = true
      overlay.style.transition = 'none'
      overlay.style.opacity = '1'
      return
    }
    requestAnimationFrame(() => {
      if (!overlay || overlay.hidden) return
      overlay.getBoundingClientRect()
      overlay.style.transition = `opacity ${durationMs}ms cubic-bezier(0.22, 0.61, 0.36, 1)`
      overlay.style.opacity = '0'
      window.setTimeout(() => {
        if (!overlay) return
        overlay.hidden = true
        overlay.style.transition = 'none'
        overlay.style.opacity = '1'
      }, durationMs + 40)
    })
  }
}

/** 在指定宿主上显示加载指示卡；调用返回的函数结束过渡。 */
export function beginViewportTransition(
  host: HTMLElement | null | undefined,
  label: string,
  options: { tone?: ViewportTransitionTone; durationMs?: number; minVisibleMs?: number; indicator?: boolean } = {},
): (options?: { immediate?: boolean }) => void {
  if (!host) return () => {}
  return viewportTransition.begin({
    host,
    indicator: options.indicator ?? true,
    label,
    tone: options.tone ?? 'dark',
    durationMs: options.durationMs ?? 240,
    minVisibleMs: options.minVisibleMs ?? 260,
  })
}
