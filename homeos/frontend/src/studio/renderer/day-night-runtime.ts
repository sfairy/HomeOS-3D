/** 仪表盘日夜运行时：相位切换、备用背景预载与晨昏氛围层。对齐 1.0.0 `day-night-runtime.js`。 */

import { desktopBackgrounds, desktopColors } from '@/studio/shared/day-night/colors'
import { appearanceKey, paintedAppearance, resolvePhase } from '@/studio/shared/day-night/appearance-runtime'
import { enabledDayNight } from '@/studio/shared/day-night/schema'
import { renderRegisteredComponent } from './registry/index'
import { displaySuspended, observeDisplayVisibility } from './display-visibility'

function report(message: string, context: Record<string, unknown> = {}) {
  try {
    ;(window as any).HomeOSLog?.warning?.(message, { phase: 'day-night', ...context })
  } catch {
    /* 日志不可用时静默 */
  }
}

class DayNightRuntime {
  renderer: any
  config: any
  sun: string | null
  painted = new Map<string, any>()
  failedBackgrounds = new Set<string>()
  surfaces = new Map<string, string>()
  serial = 0
  manual: boolean
  phase: string | null
  target: string | null
  pointers = new Set<number>()
  events = new AbortController()
  clock: ReturnType<typeof setTimeout> | 0 = 0
  pending: AbortController | null = null
  loading: AbortController | null = null
  atmosphere: any = null
  sunFallback = false

  constructor(renderer: any, sun: string | null = null) {
    this.renderer = renderer
    this.config = renderer.document?.dayNight
    this.sun = sun
    this.manual = renderer.options?.editorWorkspace === true
    this.phase = this.target = this.desired()
    const on = (target: EventTarget, type: string, listener: EventListener) =>
      target.addEventListener(type, listener, { capture: true, signal: this.events.signal })
    on(renderer.container, 'pointerdown', (event) => this.pointers.add((event as PointerEvent).pointerId))
    for (const type of ['pointerup', 'pointercancel'])
      on(window, type, (event) => this.pointers.delete((event as PointerEvent).pointerId))
    on(window, 'blur', () => this.pointers.clear())
    if (!this.manual) {
      const tick = () => {
        clearTimeout(this.clock)
        if (displaySuspended(document)) return
        this.request(this.desired())
        this.clock = setTimeout(tick, 60_000 - (Date.now() % 60_000))
      }
      observeDisplayVisibility(document, tick)
      window.addEventListener('pageshow', tick, { signal: this.events.signal })
      tick()
    }
  }

  component(record: any) {
    const painted = paintedAppearance(record, this.config, this.phase, this.painted)
    return desktopColors(painted, this.surfaces.get(record.id))
  }

  mountPage(records: any[]) {
    this.clearAtmosphere()
    this.loading?.abort()
    this.painted.clear()
    const pending: any[] = []
    for (const record of records) {
      if (record.type !== 'page-background') continue
      const next = paintedAppearance(record, this.config, this.phase)
      if (next === record || next.properties?.backgroundSource !== 'image') continue
      this.painted.set(record.id, record)
      pending.push(next)
    }
    this.recalculate(false)
    if (!pending.length) return records
    const loading = (this.loading = new AbortController())
    const { signal } = loading
    const renderer = this.renderer
    queueMicrotask(async () => {
      if (signal.aborted) return
      try {
        const jobs = pending.map((next) =>
          preloadBackground(renderer, { next, host: renderer.componentHosts.get(next.id) }, signal),
        )
        await waitFor(Promise.all(jobs.map((job) => job.ready)), signal, 12_000)
        this.commitImages(jobs, 'day-night-background-mount')
        this.recalculate()
      } catch (error) {
        signal.aborted || renderer.options.onError?.(error)
      } finally {
        loading.abort()
      }
    })
    return records
  }

  commitImages(jobs: Array<ReturnType<typeof preloadBackground>>, phase: string) {
    for (const job of jobs) {
      if (job.commit()) {
        this.painted.delete(job.id)
        this.failedBackgrounds.delete(job.id)
      } else {
        if (job.before) this.painted.set(job.id, job.before)
        if (this.phase === this.config.basePhase || !job.failedUpload || this.failedBackgrounds.has(job.id)) continue
        this.failedBackgrounds.add(job.id)
        report('备用背景图加载失败，已暂时保留当前背景', { componentName: '页面背景', phase })
      }
    }
  }

  recalculate(refresh = true) {
    const renderer = this.renderer
    const previous = this.surfaces
    this.surfaces = desktopBackgrounds(renderer.document, renderer.page, this.phase, this.painted)
    renderer.updateDashboardColor()
    if (!refresh) return
    for (const id of new Set([...previous.keys(), ...this.surfaces.keys()]))
      previous.get(id) !== this.surfaces.get(id) &&
        (renderer.refreshRuntimeComponent(id),
        renderer.componentAirflowLayers?.has(id) && renderer.updateOptimisticToggleVisuals('', new Set([id])))
  }

  desired() {
    if (this.manual) return this.renderer.options.previewPhase?.() || this.config.basePhase
    const phase = resolvePhase(this.config, this.sun)
    if (phase && this.config.mode === 'sun') {
      const fallback = this.sun !== 'above_horizon' && this.sun !== 'below_horizon'
      fallback && !this.sunFallback && report('日出日落状态不可用，已改按本地时间兜底切换', { phase: 'day-night-sun' })
      this.sunFallback = fallback
    }
    return phase
  }

  updateSun(state: any) {
    this.sun = state?.available === false ? null : (state?.newState?.state ?? state?.state ?? null)
    this.manual || this.request(this.desired())
  }

  busy() {
    const renderer = this.renderer
    if (
      document.hidden ||
      renderer.detailsDialog ||
      renderer.activePopupId ||
      renderer.activeEditorGestures?.size ||
      this.pointers.size ||
      document.querySelector('dialog[open]:not(.hb-interaction3d-runtime), dialog.i3d-editor[open]')
    )
      return true
    for (const host of renderer.canvas.querySelectorAll('.hb-interaction3d-host'))
      if (!renderer.retainedInteraction3d?.host.contains(host) && host.isDashboardAppearanceBusy?.()) return true
    return false
  }

  clearAtmosphere() {
    const current = this.atmosphere
    if (!current) return
    this.atmosphere = null
    clearTimeout(current.timer)
    current.dialogs.disconnect()
    current.events.abort()
    current.layer?.remove()
  }

  watchFrame(phase: string, stillCurrent: () => boolean) {
    const current = (this.atmosphere = {
      events: new AbortController(),
      dialogs: undefined as unknown as MutationObserver,
      timer: 0 as any,
      layer: null as HTMLElement | null,
      minimumElapsed: false,
      ready: false,
    })
    const stop = () => {
      ;(!stillCurrent() || this.busy() || displaySuspended(document)) && this.clearAtmosphere()
    }
    current.dialogs = new MutationObserver(stop)
    current.dialogs.observe(document, { subtree: true, attributes: true, attributeFilter: ['open'] })
    const { signal } = current.events
    observeDisplayVisibility(document, stop)
    window.addEventListener(
      'message',
      (event) => {
        ;(event.data?.type === 'appearance-busy' || event.data?.type === 'focus-state') && stop()
      },
      { signal },
    )
    current.timer = setTimeout(() => {
      if (!stillCurrent() || this.busy()) return this.clearAtmosphere()
      current.layer = atmosphereLayer(phase)
      this.renderer.viewport.append(current.layer)
      current.timer = setTimeout(() => {
        current.minimumElapsed = true
        current.ready && this.finishAtmosphere()
      }, 480)
    }, 351)
  }

  finishAtmosphere() {
    const current = this.atmosphere
    if (!current?.layer) return this.clearAtmosphere()
    current.ready = true
    current.minimumElapsed &&
      (current.layer.classList.add('is-leaving'), (current.timer = setTimeout(() => this.clearAtmosphere(), 280)))
  }

  cancel() {
    this.clearAtmosphere()
    this.serial += 1
    this.pending?.abort()
    this.pending = null
    this.renderer.viewport?.classList.remove('hb-dashboard-fading')
  }

  destroy() {
    this.events.abort()
    this.loading?.abort()
    this.cancel()
    clearTimeout(this.clock)
  }

  request(phase: string | null) {
    if (
      !['day', 'night'].includes(phase || '') ||
      (this.target === phase && (this.pending || this.phase === phase)) ||
      (this.cancel(), (this.target = phase), phase === this.phase)
    )
      return
    const pending = (this.pending = new AbortController())
    const serial = this.serial
    this.change(phase!, pending.signal)
      .catch((error: unknown) => {
        pending.signal.aborted || (this.clearAtmosphere(), this.renderer.options.onError?.(error))
      })
      .finally(() => {
        serial === this.serial &&
          ((this.pending = null), this.renderer.viewport.classList.remove('hb-dashboard-fading'), pending.abort())
      })
  }

  async change(phase: string, signal: AbortSignal): Promise<void> {
    const renderer = this.renderer
    while (this.busy()) await wait(120, signal)
    this.loading?.abort()
    const page = renderer.page
    const changes: any[] = []
    for (const [id, record] of renderer.componentRecords) {
      if (!['interaction3d', 'page-background'].includes(record.type)) continue
      const before = paintedAppearance(record, this.config, this.phase, this.painted)
      const next = paintedAppearance(record, this.config, phase)
      const host = renderer.componentHosts.get(id)
      host && appearanceKey(before) !== appearanceKey(next) && changes.push({ host, before, next })
    }
    const stages = changes.filter((item) => item.next.type === 'interaction3d')
    const stillCurrent = () =>
      page === renderer.page && changes.every(({ host, next }) => host === renderer.componentHosts.get(next.id))
    const images = changes
      .filter((item) => item.next.type === 'page-background')
      .map((item) => preloadBackground(renderer, item, signal))
    if (images.length) await waitFor(Promise.all(images.map((job) => job.ready)), signal, 12_000)
    while (this.busy()) await wait(120, signal)
    !stages.length &&
      images.some((job) => job.loaded) &&
      !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches &&
      (renderer.viewport.classList.add('hb-dashboard-fading'), await wait(200, signal))
    signal.throwIfAborted()
    let timedOut = false
    if (stages.length && stillCurrent()) {
      const updates = stages.map(({ host, before, next }) => ({
        stage: host.querySelector('.hb-interaction3d-host'),
        before,
        next,
      }))
      const restore = () => {
        if (!(this.events.signal.aborted || !stillCurrent()))
          for (const { stage, before } of updates) stage?.updateDashboardAppearance?.(before, this.events.signal)
      }
      signal.addEventListener('abort', restore, { once: true })
      try {
        this.watchFrame(phase, stillCurrent)
        timedOut = await waitFor(
          Promise.allSettled(updates.map(({ stage, next }) => stage?.updateDashboardAppearance?.(next, signal))),
          signal,
          6_000,
        )
        signal.throwIfAborted()
      } finally {
        signal.removeEventListener('abort', restore)
      }
    }
    if (!stillCurrent() || (!stages.length && this.busy())) {
      renderer.viewport.classList.remove('hb-dashboard-fading')
      this.clearAtmosphere()
      for (const job of images) job.dispose()
      await wait(120, signal)
      return this.change(phase, signal)
    }
    this.phase = phase
    this.commitImages(images, 'day-night-background-switch')
    this.recalculate()
    this.finishAtmosphere()
    timedOut && report('3D 场景切换等待超时，已按兜底完成界面切换', { phase: 'day-night-frame-timeout' })
  }
}

function atmosphereLayer(phase: string) {
  const layer = document.createElement('div')
  layer.className = 'hb-dashboard-atmosphere'
  layer.dataset.target = phase
  layer.setAttribute('role', 'status')
  layer.innerHTML =
    phase === 'day'
      ? `<svg aria-hidden="true" viewBox="0 0 144 96" fill="none">
      <svg width="144" height="68" overflow="hidden">
        <g class="hb-dawn-sun">
          <g class="hb-dawn-halo" fill="#ffb638">
            <circle cx="72" cy="49" r="43" opacity=".14"/>
            <circle cx="72" cy="49" r="32" opacity=".23"/>
          </g>
          <circle cx="72" cy="49" r="21" fill="#ffc457" stroke="#fff7d9" stroke-width="2"/>
          <path d="M72 14v6M47 24l4 4M97 24l-4 4M37 49h6M101 49h6" stroke="#d98929" stroke-width="2" stroke-linecap="round"/>
        </g>
      </svg>
      <path d="M14 68h116M44 76h56M60 84h24" stroke="#bc7431" stroke-width="2" stroke-linecap="round"/>
    </svg>
    <span>晨光初醒 · 切换白天外观</span>`
      : `<svg aria-hidden="true" viewBox="0 0 144 96" fill="#fff4cf">
      <path class="hb-dusk-moon" d="M77 15a32 32 0 1 0 27 47A34 34 0 0 1 77 15Z"/>
      <g class="hb-dusk-stars">
        <path d="M102 15q1 9 9 10-8 1-9 10-1-9-9-10 8-1 9-10Z"/>
        <circle cx="26" cy="54" r="2"/><circle cx="116" cy="73" r="1.5"/>
      </g>
      <g class="hb-dusk-stars" fill="#c4e5ff">
        <path d="M38 16q1 6 6 7-5 1-6 7-1-6-6-7 5-1 6-7Z"/>
        <circle cx="121" cy="44" r="2"/><circle cx="87" cy="37" r="1.5"/>
      </g>
    </svg>
    <span>夜色渐深 · 切换夜间外观</span>`
  return layer
}

function wait(ms: number, signal: AbortSignal, token?: unknown) {
  return new Promise<unknown>((resolve, reject) => {
    signal.throwIfAborted()
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve(token)
    }, ms)
    function onAbort() {
      clearTimeout(timer)
      reject(signal.reason)
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function waitFor(task: Promise<unknown>, signal: AbortSignal, ms: number) {
  const timeout = Symbol('timeout')
  const result = await Promise.race([task, wait(ms, signal, timeout)])
  signal.throwIfAborted()
  return result === timeout
}

function preloadBackground(renderer: any, { next, host, before }: any, signal: AbortSignal) {
  const content = renderer.runtimeComponentContent(host)
  const cleanups: Array<() => void> = []
  let loaded = false
  let committed = false
  let resolveReady: (value?: unknown) => void = () => {}
  const ready = new Promise((resolve) => {
    resolveReady = resolve
  })
  const layer = renderRegisteredComponent(next, {
    document: renderer.document,
    displayImageSizing: renderer.displayImageSizing,
    backgroundReady(ok: boolean) {
      loaded = ok
      resolveReady()
    },
    cleanup(dispose: () => void) {
      cleanups.push(dispose)
    },
  })
  renderer.displayImageSizing &&
    next.properties?.backgroundSource === 'image' &&
    (layer.classList.add('hb-dashboard-preload'), host?.append(layer))
  // 1.0.0 只在 displayImageSizing 时把预载层挂上宿主；当前渲染器没有该尺寸器，隐藏预载仍要进 DOM 才能等到图片就绪。
  if (!renderer.displayImageSizing && host && next.properties?.backgroundSource === 'image') {
    layer.classList.add('hb-dashboard-preload')
    host.append(layer)
  }
  const dispose = () => {
    committed || layer.remove()
    signal.removeEventListener('abort', dispose)
    for (const cleanup of cleanups.splice(0)) cleanup()
  }
  signal.addEventListener('abort', dispose, { once: true })
  const commit = () => {
    if (!loaded || committed || !content?.isConnected) return false
    committed = true
    signal.removeEventListener('abort', dispose)
    renderer.cleanupRenderedComponent(next.id)
    renderer.registerComponentCleanup(next.id, dispose)
    for (const key of ['width', 'height', 'transform', 'transformOrigin'] as const)
      layer.style[key] = content.style[key]
    layer.classList.remove('hb-dashboard-preload')
    content.replaceWith(layer)
    return true
  }
  return {
    id: next.id,
    before,
    ready,
    commit,
    dispose,
    get loaded() {
      return loaded
    },
    get failedUpload() {
      return !loaded && !signal.aborted && content?.isConnected && next.properties?.backgroundSource === 'image'
    },
  }
}

export function attachDayNightRuntime(renderer: any, sun: string | null = null) {
  renderer.dayNightRuntime?.destroy?.()
  renderer.dayNightRuntime = enabledDayNight(renderer.document?.dayNight) ? new DayNightRuntime(renderer, sun) : null
  return renderer.dayNightRuntime
}

export { renderRegisteredComponent }
