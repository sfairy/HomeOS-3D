/** 仪表盘闲置屏保运行时。移植自上游 1.0.2 `screensaver.js`。 */

import { resolvePhase } from '@/studio/shared/day-night/phase'
import { SAVER_DEFAULTS, SAVER_MINUTES, SAVER_STYLES, createSaverFace } from './faces'

export type ScreensaverConfig = {
  schemaVersion?: number
  enabled?: boolean
  idleMinutes?: number
  style?: string
  palette?: string
  motion?: boolean
  scene?: string
}

export type ScreensaverHost = {
  container: Element
  /** 屏保对话框挂载点（展示页为 #display-shell，编辑器实时预览为 body）。 */
  mount?: Element
  dayNight?: { desired?: () => string | null; config?: () => any; sun?: () => string | null } | null
  states?: Map<string, any>
  log?: (...args: any[]) => void
}

export type ScreensaverHandle = {
  destroy(): void
}

const ACTIVITY_EVENTS = [
  'pointerdown',
  'pointermove',
  'pointerup',
  'pointercancel',
  'wheel',
  'keydown',
  'keyup',
  'click',
  'dblclick',
  'contextmenu',
] as const

const LISTEN_OPTIONS = { capture: true, passive: false } as const
const DATA_KEY = 'hbScreensaver'
const ALARM_SELECTOR = '.i3d-alarm-overlay.is-alarming'
const SPLASH_SELECTOR = '#display-splash:not([hidden]):not(.is-hidden)'

type Face = {
  update(date: Date, phase: string, temperature: string | null): void
  exit(progress: number): boolean
  dispose(): void
}

export function mountScreensaver(
  container: Element,
  host: ScreensaverHost,
  overrides?: ScreensaverConfig,
): ScreensaverHandle | null {
  const config: Required<ScreensaverConfig> = { ...SAVER_DEFAULTS, ...overrides } as Required<ScreensaverConfig>
  if (
    !config.enabled ||
    config.schemaVersion !== 1 ||
    !SAVER_MINUTES.includes(config.idleMinutes as any) ||
    !SAVER_STYLES.has(config.style as string)
  )
    return null
  const idleMs = (config.idleMinutes as number) * 60_000
  const root = document.documentElement
  const dialog = document.createElement('dialog')
  dialog.id = 'hb-screensaver'
  dialog.setAttribute('aria-label', '屏幕保护')
  const mountPoint = host.mount || container
  const states = host.states || new Map<string, any>()

  const abort = new AbortController()
  const { signal } = abort
  const activity = new Map<EventTarget, Set<string>>()
  let lastMouseX: number | undefined
  let lastMouseY: number | undefined
  let lastActivity = performance.now()
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let clockTimer: ReturnType<typeof setTimeout> | null = null
  let animationFrame = 0
  let settleTimer: ReturnType<typeof setTimeout> | null = null
  let alarmObserver: MutationObserver | null = null
  let resizeObserver: ResizeObserver | null = null
  let face: Face | null = null
  let leaving = false
  let hiddenSettled = false
  let pageHidden = document.hidden

  const hasActivity = () => [...activity.values()].some((set) => set.size > 0)

  const clearIdleTimer = () => {
    if (idleTimer !== null) clearTimeout(idleTimer)
    idleTimer = null
  }

  function scheduleIdle() {
    clearIdleTimer()
    if (pageHidden || signal.aborted || face || hasActivity()) return
    idleTimer = setTimeout(checkIdle, Math.max(0, idleMs - (performance.now() - lastActivity)))
  }

  function isSuppressed() {
    if (document.querySelector(ALARM_SELECTOR)) return true
    const splash = document.querySelector(SPLASH_SELECTOR)
    return !!splash && splash.getClientRects().length > 0
  }

  function checkIdle() {
    idleTimer = null
    if (pageHidden || signal.aborted || face) return
    if (performance.now() - lastActivity < idleMs) {
      scheduleIdle()
      return
    }
    if (isSuppressed()) {
      lastActivity = performance.now()
      scheduleIdle()
      return
    }
    show()
  }

  function setActiveFlag(active: boolean) {
    if ((root.dataset[DATA_KEY] === 'true') === active) return
    if (active) root.dataset[DATA_KEY] = 'true'
    else delete root.dataset[DATA_KEY]
    root.dispatchEvent(new Event('hb-screensaver-change', { bubbles: true }))
  }

  function weatherTemperature() {
    for (const [entityId, raw] of states) {
      if (!entityId.startsWith('weather.')) continue
      const state = raw?.new_state ?? raw?.newState ?? raw
      if (
        raw?.available === false ||
        state?.available === false ||
        state?.state === 'unavailable' ||
        state?.state === 'unknown'
      )
        continue
      const temperature = state?.attributes?.temperature
      if (typeof temperature === 'number' && Number.isFinite(temperature)) {
        return Math.round(temperature) + '°' + (state.attributes.temperature_unit === '°F' ? 'F' : '')
      }
    }
    return null
  }

  function refreshClock() {
    if (!face || leaving) return
    clearTimeout(clockTimer as any)
    if (pageHidden) return
    const now = new Date()
    const phase =
      host.dayNight?.desired?.() ||
      resolvePhase(host.dayNight?.config?.() ?? null, host.dayNight?.sun?.() ?? 'below_horizon', now) ||
      (now.getHours() >= 7 && now.getHours() < 19 ? 'day' : 'night')
    const temperature = config.style === 'simple' || config.style === 'silk' ? weatherTemperature() : null
    face.update(now, phase, temperature)
    clockTimer = setTimeout(refreshClock, 60_025 - (Date.now() % 60_000))
  }

  function syncBounds() {
    if (!face || leaving) return
    const rect = container.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return
    Object.assign(dialog.style, {
      left: rect.left + 'px',
      top: rect.top + 'px',
      width: rect.width + 'px',
      height: rect.height + 'px',
    })
    refreshClock()
  }

  function show() {
    try {
      face = createSaverFace(dialog, config)
      mountPoint.append(dialog)
      dialog.showModal()
      syncBounds()
      resizeObserver = new ResizeObserver(syncBounds)
      resizeObserver.observe(container)
      alarmObserver = new MutationObserver(() => {
        if (document.querySelector(ALARM_SELECTOR)) hide()
      })
      const observeTarget = host.container || document.body
      alarmObserver.observe(observeTarget, {
        subtree: true,
        attributes: true,
        attributeFilter: ['class'],
        childList: true,
      })
      setActiveFlag(true)
    } catch (error) {
      hide()
      host.log?.(error)
    }
  }

  function hide() {
    clearTimeout(clockTimer as any)
    clearTimeout(settleTimer as any)
    cancelAnimationFrame(animationFrame)
    alarmObserver?.disconnect()
    alarmObserver = null
    resizeObserver?.disconnect()
    resizeObserver = null
    face?.dispose()
    face = null
    leaving = false
    hiddenSettled = false
    if (dialog.open) dialog.close()
    dialog.remove()
    setActiveFlag(false)
    for (const set of activity.values()) set.clear()
    lastActivity = performance.now()
    scheduleIdle()
  }

  function settleHide() {
    if (!hiddenSettled || hasActivity()) return
    clearTimeout(settleTimer as any)
    settleTimer = setTimeout(hide, 80)
  }

  function dismiss() {
    if (leaving) return
    leaving = true
    clearTimeout(clockTimer as any)
    setActiveFlag(false)
    const started = performance.now()
    const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 0
      : config.style === 'arrival'
        ? 860
        : 160
    let revealed = false
    function step(now: number) {
      if (!face || !leaving) return
      const progress = duration ? Math.min(1, Math.max(0, (now - started) / duration)) : 1
      const animating = face.exit(progress)
      if (!revealed && animating && duration && !document.querySelector(ALARM_SELECTOR)) {
        revealed = true
        root.dispatchEvent(new Event('hb-screensaver-reveal', { bubbles: true }))
      }
      if (progress === 1) {
        hiddenSettled = true
        settleHide()
      } else {
        animationFrame = requestAnimationFrame(step)
      }
    }
    step(started)
  }

  function onActivity(event: Event) {
    if (!event.isTrusted || pageHidden || signal.aborted) return
    const target = event.currentTarget
    if (!(target instanceof EventTarget)) return
    const set = activity.get(target)
    if (!set) return
    const type = event.type
    const pointer = event as PointerEvent
    const key = event as KeyboardEvent
    if (type === 'pointerdown') set.add('p' + pointer.pointerId)
    if (type === 'pointerup' || type === 'pointercancel') set.delete('p' + pointer.pointerId)
    if (type === 'keydown') set.add('k' + (key.code || key.key))
    if (type === 'keyup') set.delete('k' + (key.code || key.key))
    if (type === 'pointermove' && pointer.pointerType === 'mouse') {
      if (!pointer.buttons && pointer.screenX === lastMouseX && pointer.screenY === lastMouseY) return
      lastMouseX = pointer.screenX
      lastMouseY = pointer.screenY
    }
    if (face) {
      if (set.size) clearTimeout(settleTimer as any)
      event.stopImmediatePropagation()
      if (event.cancelable) event.preventDefault()
      dismiss()
      if (type !== 'pointermove' && type !== 'wheel') settleHide()
      return
    }
    lastActivity = performance.now()
    if (set.size) clearIdleTimer()
    else if (idleTimer === null) scheduleIdle()
  }

  function watchTarget(target: EventTarget & { addEventListener: any; removeEventListener: any }) {
    if (activity.has(target)) return
    const set = new Set<string>()
    activity.set(target, set)
    const reset = () => {
      set.clear()
      if (leaving) settleHide()
      else if (!face && idleTimer === null) scheduleIdle()
    }
    for (const type of ACTIVITY_EVENTS) target.addEventListener(type, onActivity, LISTEN_OPTIONS)
    target.addEventListener('blur', reset)
    const dispose = () => {
      for (const type of ACTIVITY_EVENTS) target.removeEventListener(type, onActivity, true)
      target.removeEventListener('blur', reset)
      target.removeEventListener('pagehide', dispose)
      signal.removeEventListener('abort', dispose)
      activity.delete(target)
      reset()
    }
    if (target !== window) target.addEventListener('pagehide', dispose)
    signal.addEventListener('abort', dispose, { once: true })
  }

  function watchIframe(frame: unknown) {
    const element = frame as HTMLIFrameElement | null
    if (!element || element.tagName !== 'IFRAME' || !(host.container || container).contains(element)) return
    try {
      if (element.contentDocument) {
        watchTarget(element.contentWindow as Window & { addEventListener: any; removeEventListener: any })
      }
    } catch {
      /* 跨域 iframe 不可观测，忽略 */
    }
  }

  function setPageHidden(hidden: boolean) {
    pageHidden = hidden
    if (pageHidden) {
      clearIdleTimer()
      clearTimeout(clockTimer as any)
      for (const set of activity.values()) set.clear()
      if (leaving) hide()
      return
    }
    if (face) syncBounds()
    else {
      lastActivity = performance.now()
      scheduleIdle()
    }
  }

  watchTarget(window)
  for (const frame of (host.container || container).querySelectorAll('iframe')) watchIframe(frame)
  document.addEventListener('load', (event) => watchIframe(event.target), { capture: true, signal })
  dialog.addEventListener(
    'cancel',
    (event) => {
      event.preventDefault()
      dismiss()
    },
    { signal },
  )
  dialog.addEventListener(
    'close',
    () => {
      if (!dialog.open && face) hide()
    },
    { signal },
  )
  document.addEventListener('visibilitychange', () => setPageHidden(document.hidden), { signal })
  window.addEventListener('pagehide', () => setPageHidden(true), { signal })
  window.addEventListener('pageshow', () => setPageHidden(document.hidden), { signal })
  window.addEventListener('resize', syncBounds, { signal })
  document.addEventListener('hb-dashboard-sun', refreshClock, { signal })
  scheduleIdle()

  return {
    destroy() {
      abort.abort()
      clearIdleTimer()
      hide()
    },
  }
}
