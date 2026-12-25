/** 性能生命周期回归自检：可见性定时器、共享时钟、client-log 防抖落盘、舞台 dispose 握手与 WebGL 上下文释放。 */
import { readFileSync } from 'node:fs'
import { createVisibilityInterval } from '../../../../homeos/frontend/src/core/base/visibility-timer'
import { createToggleableVisibilityInterval } from '../../../../packages/shared/src/utils/visibility-timer'
import {
  disposeStageFrameElement,
  respondToStageDispose,
} from '../../../../homeos/frontend/src/studio/runtime/core/stage/stage-dispose'
import { forceWebGLContextLoss } from '../../../../homeos/frontend/src/studio/shared/util/webgl-dispose'
import { GPU_INCIDENTS_KEY } from '../../../../homeos/frontend/src/studio/bridge/scene/gpu-compat-state'
import {
  isStudioCompatMode,
  recordStudioGpuIncident,
} from '../../../../homeos/frontend/src/studio/authoring/render/gpu-compat'

const globals = globalThis as unknown as Record<string, unknown>
const failures: string[] = []
let checkCount = 0
function check(name: string, condition: boolean, detail = '') {
  checkCount += 1
  if (!condition) failures.push(`${name}${detail ? `：${detail}` : ''}`)
}

type EventListener = (event: unknown) => void

function createEventTarget() {
  const listeners = new Map<string, Set<EventListener>>()
  return {
    addEventListener(type: string, listener: EventListener) {
      let bucket = listeners.get(type)
      if (!bucket) {
        bucket = new Set()
        listeners.set(type, bucket)
      }
      bucket.add(listener)
    },
    removeEventListener(type: string, listener: EventListener) {
      listeners.get(type)?.delete(listener)
    },
    dispatch(type: string, event: unknown = { type }) {
      for (const listener of [...(listeners.get(type) || [])]) listener(event)
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0
    },
  }
}

function createFakeDocument() {
  const target = createEventTarget()
  const doc = {
    ...target,
    hidden: false,
    visibilityState: 'visible',
    readyState: 'complete',
    cookie: '',
    currentScript: null,
    setVisibility(hidden: boolean) {
      doc.hidden = hidden
      doc.visibilityState = hidden ? 'hidden' : 'visible'
      target.dispatch('visibilitychange', { type: 'visibilitychange' })
    },
  }
  return doc
}

function createFakeTimers() {
  let nextId = 1
  const timeouts = new Map<number, { fn: () => void; delay: number }>()
  const intervals = new Map<number, { fn: () => void; delay: number }>()
  return {
    timeouts,
    intervals,
    api: {
      setTimeout(fn: () => void, delay = 0) {
        const id = nextId++
        timeouts.set(id, { fn, delay })
        return id
      },
      clearTimeout(id: number) {
        // 浏览器里 timeout / interval 共用 id 池，clearTimeout 也能取消 interval id。
        timeouts.delete(id)
        intervals.delete(id)
      },
      setInterval(fn: () => void, delay = 0) {
        const id = nextId++
        intervals.set(id, { fn, delay })
        return id
      },
      clearInterval(id: number) {
        timeouts.delete(id)
        intervals.delete(id)
      },
    },
    runTimeouts(delay?: number) {
      const entries = [...timeouts.entries()].filter(([, timer]) => delay === undefined || timer.delay === delay)
      for (const [id, timer] of entries) {
        timeouts.delete(id)
        timer.fn()
      }
    },
    tickIntervals(delay?: number) {
      for (const timer of [...intervals.values()]) {
        if (delay === undefined || timer.delay === delay) timer.fn()
      }
    },
  }
}

// ── 1. visibility-timer：隐藏暂停、恢复补跑、dispose 解绑 ──
{
  const realSetInterval = globalThis.setInterval
  const realClearInterval = globalThis.clearInterval
  let nextIntervalId = 1
  const activeIntervals = new Map<number, () => void>()
  globals.setInterval = (fn: () => void) => {
    const id = nextIntervalId++
    activeIntervals.set(id, fn)
    return id
  }
  globals.clearInterval = (id: number) => {
    activeIntervals.delete(id)
  }
  try {
    let ticks = 0
    const doc = createFakeDocument()
    doc.hidden = true
    doc.visibilityState = 'hidden'
    const handle = createVisibilityInterval(() => (ticks += 1), 100, { documentRef: doc as unknown as Document })
    check('隐藏页面启动时不创建定时器', !handle.active && activeIntervals.size === 0)
    doc.setVisibility(false)
    check('恢复可见立即补跑并启动定时器', handle.active && activeIntervals.size === 1 && ticks === 1)
    for (const intervalHandler of activeIntervals.values()) intervalHandler()
    check('恢复后周期回调正常触发', ticks === 2)
    doc.setVisibility(true)
    check('页面隐藏时暂停定时器', !handle.active && activeIntervals.size === 0 && ticks === 2)
    doc.setVisibility(false)
    check('再次可见立即补跑', ticks === 3 && activeIntervals.size === 1)
    handle.dispose()
    check(
      'dispose 清理定时器与监听',
      !handle.active && activeIntervals.size === 0 && doc.listenerCount('visibilitychange') === 0,
    )
    handle.dispose()
    doc.setVisibility(true)
    doc.setVisibility(false)
    check('dispose 幂等且解绑后不再响应可见性', ticks === 3 && activeIntervals.size === 0)

    let quietTicks = 0
    const quietDoc = createFakeDocument()
    const quietHandle = createVisibilityInterval(() => (quietTicks += 1), 100, {
      documentRef: quietDoc as unknown as Document,
      runOnVisible: false,
    })
    quietDoc.setVisibility(true)
    quietDoc.setVisibility(false)
    check('runOnVisible=false 时恢复不补跑', quietTicks === 0 && quietHandle.active)
    quietHandle.dispose()
  } finally {
    globals.setInterval = realSetInterval
    globals.clearInterval = realClearInterval
  }
}

// ── 1b. 共享可启停适配（商店 start/stop/running）：显式启动、隐藏暂停、恢复补跑、幂等 ──
{
  const realSetInterval = globalThis.setInterval
  const realClearInterval = globalThis.clearInterval
  let nextIntervalId = 1
  const activeIntervals = new Map<number, () => void>()
  globals.setInterval = (fn: () => void) => {
    const id = nextIntervalId++
    activeIntervals.set(id, fn)
    return id
  }
  globals.clearInterval = (id: number) => {
    activeIntervals.delete(id)
  }
  try {
    let ticks = 0
    const doc = createFakeDocument()
    const timer = createToggleableVisibilityInterval(() => (ticks += 1), 100, {
      documentRef: doc as unknown as Document,
    })
    check(
      '可启停定时器初始不运行、不创建 interval 与监听',
      !timer.running && ticks === 0 && activeIntervals.size === 0 && doc.listenerCount('visibilitychange') === 0,
    )
    timer.start()
    check(
      'start 立即补跑并创建定时器与监听',
      timer.running && ticks === 1 && activeIntervals.size === 1 && doc.listenerCount('visibilitychange') === 1,
    )
    timer.start()
    check('重复 start 不重复补跑或加监听', ticks === 1 && doc.listenerCount('visibilitychange') === 1)
    doc.setVisibility(true)
    check('隐藏暂停定时器但保持 running 状态', timer.running && activeIntervals.size === 0)
    doc.setVisibility(false)
    check('恢复可见立即补跑并重建定时器', ticks === 2 && activeIntervals.size === 1)
    for (const intervalHandler of activeIntervals.values()) intervalHandler()
    check('周期回调正常触发', ticks === 3)
    timer.stop()
    check(
      'stop 清理定时器与监听',
      !timer.running && ticks === 3 && activeIntervals.size === 0 && doc.listenerCount('visibilitychange') === 0,
    )
    timer.stop()
    doc.setVisibility(true)
    doc.setVisibility(false)
    check('stop 幂等且不再响应可见性', ticks === 3 && activeIntervals.size === 0)

    let quietTicks = 0
    const quietDoc = createFakeDocument()
    const quietTimer = createToggleableVisibilityInterval(() => (quietTicks += 1), 100, {
      documentRef: quietDoc as unknown as Document,
      runOnResume: false,
    })
    quietTimer.start()
    check('runOnResume=false 时启动不补跑', quietTicks === 0 && quietTimer.running)
    quietTimer.stop()
  } finally {
    globals.setInterval = realSetInterval
    globals.clearInterval = realClearInterval
  }
}

// ── 2. 共享时钟 ticker：多订阅复用、按秒/250ms 分流、页面隐藏暂停恢复 ──
{
  const timers = createFakeTimers()
  const fakeDocument = createFakeDocument()
  const fakeWindow = { ...timers.api }
  const realWindow = globals.window
  const realDocument = globals.document
  globals.window = fakeWindow
  globals.document = fakeDocument
  try {
    const { subscribeSharedClock, mountVisibleClock } = await import(
      '../../../../homeos/frontend/src/studio/renderer/controls/date-time-runtime'
    )
    let secondTicks = 0
    let fastTicks = 0
    const offSecondA = subscribeSharedClock(() => (secondTicks += 1), false)
    const offSecondB = subscribeSharedClock(() => (secondTicks += 1), false)
    const offFast = subscribeSharedClock(() => (fastTicks += 1), true)
    check(
      '共享时钟按档位只创建一条对齐链',
      timers.timeouts.size === 2 && [...timers.timeouts.values()].some((timer) => timer.delay <= 1000),
    )
    timers.runTimeouts()
    check(
      '共享时钟对齐后按秒/250ms 分流启动',
      timers.intervals.size === 2 &&
        [...timers.intervals.values()].filter((interval) => interval.delay === 1000).length === 1 &&
        [...timers.intervals.values()].filter((interval) => interval.delay === 250).length === 1,
    )
    check('对齐链首次触发即刷新全部订阅', secondTicks === 2 && fastTicks === 1)
    timers.tickIntervals(1000)
    check('同一秒内多个订阅共享一次 tick', secondTicks === 4)
    timers.tickIntervals(250)
    check('含秒订阅走 250ms 定时器', fastTicks === 2 && secondTicks === 4)
    fakeDocument.setVisibility(true)
    check('页面隐藏时暂停共享时钟', timers.intervals.size === 0)
    fakeDocument.setVisibility(false)
    check('页面恢复时共享时钟立即补跑', secondTicks === 6 && fastTicks === 3 && timers.timeouts.size === 2)
    offSecondA()
    offSecondB()
    offFast()
    check('取消全部订阅后清空定时器', timers.timeouts.size === 0 && timers.intervals.size === 0)

    let visibleTicks = 0
    const mountedDoc = createFakeDocument()
    const mountedWindow = createFakeTimers()
    const disposeClock = mountVisibleClock(() => (visibleTicks += 1), 500, mountedDoc, mountedWindow.api)
    check('mountVisibleClock 可见时立即刷新并启动', visibleTicks === 1 && mountedWindow.intervals.size === 1)
    mountedDoc.setVisibility(true)
    check('mountVisibleClock 隐藏暂停', mountedWindow.intervals.size === 0)
    mountedDoc.setVisibility(false)
    check('mountVisibleClock 恢复立即刷新', visibleTicks === 2 && mountedWindow.intervals.size === 1)
    disposeClock()
    check('mountVisibleClock 释放清理', mountedWindow.intervals.size === 0)
  } finally {
    if (realWindow === undefined) delete globals.window
    else globals.window = realWindow
    if (realDocument === undefined) delete globals.document
    else globals.document = realDocument
  }
}

// ── 3. client-log：日志上报不再同步序列化写 sessionStorage，隐藏/卸载时立即落盘 ──
{
  const timers = createFakeTimers()
  const fakeDocument = createFakeDocument()
  const storedValues = new Map<string, string>()
  let storageWrites = 0
  const queueStorageKey = 'homeos-client-log-v1:/'
  const fakeWindow = {
    ...timers.api,
    ...createEventTarget(),
    fetch: async () => ({ ok: true, status: 200 }),
    location: { pathname: '/', search: '', href: 'http://localhost/' },
    navigator: { onLine: true, userAgent: 'selftest' },
    crypto: { randomUUID: () => 'selftest-page-session' },
    console: { error() {}, log() {}, warn() {}, info() {}, debug() {} },
    document: fakeDocument,
    sessionStorage: {
      getItem(key: string) {
        return storedValues.has(key) ? storedValues.get(key)! : null
      },
      setItem(key: string, value: string) {
        storageWrites += 1
        storedValues.set(key, value)
      },
      removeItem(key: string) {
        storageWrites += 1
        storedValues.delete(key)
      },
    },
  }
  Object.defineProperty(fakeWindow, 'top', { value: fakeWindow })
  const storedValue = () => storedValues.get(queueStorageKey) ?? null
  const realWindow = globals.window
  globals.window = fakeWindow
  try {
    await import('../../../../homeos/frontend/src/studio/logging/client-log')
    const logApi = (fakeWindow as Record<string, unknown>).HomeOSLog as
      | { report(level: string, category: string, message: string): void; warn(message: string): void }
      | undefined
    check('client-log 暴露日志 API', typeof logApi?.report === 'function' && typeof logApi?.warn === 'function')
    const baselineWrites = storageWrites
    logApi.report('info', 'selftest', 'first event')
    logApi.warn('second event')
    check('连续上报不逐条同步写 sessionStorage', storageWrites === baselineWrites)
    check(
      '上报后创建 400ms 防抖落盘定时器',
      [...timers.timeouts.values()].some((timer) => timer.delay === 400),
    )
    timers.runTimeouts(400)
    check('防抖到期批量落盘', storageWrites === baselineWrites + 1)
    const storedAfterDebounce = JSON.parse(storedValue() || '[]')
    check('落盘内容包含两条事件', Array.isArray(storedAfterDebounce) && storedAfterDebounce.length === 2)
    const writesBeforeHide = storageWrites
    logApi.warn('hidden event')
    check('隐藏前仍保持防抖', storageWrites === writesBeforeHide)
    fakeDocument.setVisibility(true)
    check(
      'visibilitychange hidden 立即落盘',
      storageWrites === writesBeforeHide + 1 && JSON.parse(storedValue() || '[]').length === 3,
    )
    logApi.warn('pagehide event')
    fakeWindow.dispatch('pagehide', { type: 'pagehide' })
    check('pagehide 立即落盘', JSON.parse(storedValue() || '[]').length === 4)
    const source = readFileSync('homeos/frontend/src/studio/logging/client-log.ts', 'utf8')
    check(
      'client-log 的 persistQueue 已改为防抖调度入口',
      source.includes('function schedulePersistQueue') && source.includes('400)'),
    )
    check(
      'client-log 队列按页面路径分桶，避免同源 iframe 共用 sessionStorage',
      source.includes(
        "LOG_STORAGE_KEY = `${LEGACY_LOG_STORAGE_KEY}:${String(bridgeWindow.location?.pathname || '/')}`",
      ),
    )
    check(
      'client-log 在服务端 429 前按共享预算退避',
      source.includes('function reserveClientLogSlot') && source.includes('function retryAfterDelayMs'),
    )
  } finally {
    if (realWindow === undefined) delete globals.window
    else globals.window = realWindow
  }
}

// ── 4. 舞台 iframe dispose 握手与 ACK ──
{
  const origin = 'http://localhost'
  const fakeWindow = createEventTarget()
  type PostedMessage = { channel?: string; type?: string } | null
  const posted: Array<{ data: PostedMessage; origin: string }> = []
  const frameWindow = {
    postMessage(data: PostedMessage, targetOrigin: string) {
      posted.push({ data, origin: targetOrigin })
    },
  }
  const fallbackTimers = createFakeTimers()
  const pending = disposeStageFrameElement({ contentWindow: frameWindow }, 140, {
    windowRef: fakeWindow,
    locationRef: { origin },
    setTimeoutRef: fallbackTimers.api.setTimeout,
    clearTimeoutRef: fallbackTimers.api.clearTimeout,
  })
  check(
    '宿主 dispose 发送正确握手消息',
    posted.length === 1 && posted[0].data?.channel === 'hb-i3d-v1' && posted[0].data.type === 'dispose',
  )
  let resolved = false
  void pending.then(() => (resolved = true))
  fakeWindow.dispatch('message', {
    origin: 'http://other',
    source: frameWindow,
    data: { channel: 'hb-i3d-v1', type: 'stage-disposed' },
  })
  fakeWindow.dispatch('message', {
    origin,
    source: frameWindow,
    data: { channel: 'hb-i3d-v1', type: 'stage-disposed' },
  })
  await Promise.resolve()
  await Promise.resolve()
  check('仅同源同 source 的 stage-disposed ACK 可结束等待', resolved && fallbackTimers.timeouts.size === 0)
  check('ACK 后解绑 message 监听', fakeWindow.listenerCount('message') === 0)

  let timeoutResolved = false
  const timeoutTimers = createFakeTimers()
  const timeoutPending = disposeStageFrameElement({ contentWindow: { postMessage() {} } }, 140, {
    windowRef: createEventTarget(),
    locationRef: { origin },
    setTimeoutRef: timeoutTimers.api.setTimeout,
    clearTimeoutRef: timeoutTimers.api.clearTimeout,
  })
  void timeoutPending.then(() => (timeoutResolved = true))
  timeoutTimers.runTimeouts(140)
  await Promise.resolve()
  await Promise.resolve()
  check('无 ACK 时超时兜底结束等待', timeoutResolved)

  let throwResolved = false
  const throwPending = disposeStageFrameElement(
    {
      contentWindow: {
        postMessage() {
          throw new Error('detached')
        },
      },
    },
    140,
    {
      windowRef: createEventTarget(),
      locationRef: { origin },
      setTimeoutRef: () => 1,
      clearTimeoutRef: () => {},
    },
  )
  throwPending.then(() => (throwResolved = true))
  await Promise.resolve()
  await Promise.resolve()
  check('postMessage 抛错时立即结束等待', throwResolved)
  let emptyResolved = false
  disposeStageFrameElement(null).then(() => (emptyResolved = true))
  await Promise.resolve()
  check('无 contentWindow 时安全返回', emptyResolved)

  const sequence: string[] = []
  let ackMessage: PostedMessage = null
  respondToStageDispose(
    {
      disposeStageResources() {
        sequence.push('dispose')
      },
    },
    {
      origin,
      parentWindow: {
        postMessage(data: PostedMessage) {
          sequence.push('ack')
          ackMessage = data
        },
      },
    },
  )
  check(
    '舞台侧先 dispose 再回 ACK',
    sequence.join(',') === 'dispose,ack' &&
      ackMessage?.channel === 'hb-i3d-v1' &&
      ackMessage?.type === 'stage-disposed',
  )
  let throwSafe = true
  try {
    respondToStageDispose(
      {},
      {
        origin,
        parentWindow: {
          postMessage() {
            throw new Error('parent gone')
          },
        },
      },
    )
  } catch {
    throwSafe = false
  }
  check('宿主缺失 / ACK 失败不阻断清理', throwSafe)
}

// ── 5. WebGL 上下文显式释放 ──
{
  let lossCalls = 0
  const renderer = {
    forceContextLoss() {
      lossCalls += 1
    },
  }
  check('forceWebGLContextLoss 调用渲染器释放上下文', forceWebGLContextLoss(renderer) && lossCalls === 1)
  check(
    'forceWebGLContextLoss 吞掉已丢失上下文的异常',
    !forceWebGLContextLoss({
      forceContextLoss() {
        throw new Error('context lost')
      },
    }),
  )
  check('forceWebGLContextLoss 对空渲染器安全返回', forceWebGLContextLoss(null) === false)
}

// ── 6. GPU 崩溃循环熔断（上下文丢失→自动恢复仍要累计） ──
{
  const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const store = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, String(value)),
      removeItem: (key: string) => store.delete(key),
      clear: () => store.clear(),
    },
  })
  try {
    recordStudioGpuIncident('context-lost')
    check('单次上下文丢失不触发兼容模式', !isStudioCompatMode())
    const incidents = JSON.parse(store.get(GPU_INCIDENTS_KEY) || '[]')
    incidents[0].at = Date.now() - 60_000
    store.set(GPU_INCIDENTS_KEY, JSON.stringify(incidents))
    recordStudioGpuIncident('context-lost')
    check('窗口内第二次上下文丢失累计触发兼容模式', isStudioCompatMode())
    check('丢失事件保留在存储中供宿主侧复算', JSON.parse(store.get(GPU_INCIDENTS_KEY) || '[]').length === 2)
  } finally {
    if (originalLocalStorage) Object.defineProperty(globalThis, 'localStorage', originalLocalStorage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
}

// ── 7. 3D 慢加载提示：45s 只在可见时累计，隐藏暂停、取消解绑 ──
{
  const { scheduleSlowLoadHint } = await import(
    '../../../../homeos/frontend/src/studio/runtime/core/stage-frame-lazy-mount'
  )
  let clockMs = 0
  let nextTimeoutId = 1
  const timeouts = new Map<number, { at: number; fn: () => void }>()
  const realSetTimeout = globalThis.setTimeout
  const realClearTimeout = globalThis.clearTimeout
  globals.setTimeout = ((fn: () => void, delay = 0) => {
    const id = nextTimeoutId++
    timeouts.set(id, { at: clockMs + delay, fn })
    return id
  }) as typeof setTimeout
  globals.clearTimeout = ((id: number) => {
    timeouts.delete(id)
  }) as typeof clearTimeout
  const advance = (ms: number) => {
    const end = clockMs + ms
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | null = null
      for (const entry of timeouts) if (entry[1].at <= end && (!next || entry[1].at < next[1].at)) next = entry
      if (!next) break
      const [id, timer] = next
      timeouts.delete(id)
      clockMs = timer.at
      timer.fn()
    }
    clockMs = end
  }
  const doc = createFakeDocument() as ReturnType<typeof createFakeDocument> & {
    defaultView?: { performance: { now: () => number }; addEventListener: unknown; removeEventListener: unknown }
  }
  doc.defaultView = {
    performance: { now: () => clockMs },
    addEventListener: doc.addEventListener,
    removeEventListener: doc.removeEventListener,
  }
  const loadingElement = { ownerDocument: doc, textContent: '' }
  try {
    let slowCount = 0
    scheduleSlowLoadHint(
      loadingElement as unknown as HTMLElement,
      () => false,
      () => (slowCount += 1),
    )
    advance(30_000)
    doc.setVisibility(true)
    advance(120_000)
    check('隐藏期间不计入慢加载阈值且不弹提示', slowCount === 0)
    doc.setVisibility(false)
    advance(14_999)
    check('恢复可见后未满剩余 15s 不弹提示', slowCount === 0)
    advance(1)
    check('可见累计满 45s 才触发慢加载提示', slowCount === 1)

    let canceledCount = 0
    const cancel = scheduleSlowLoadHint(
      loadingElement as unknown as HTMLElement,
      () => false,
      () => (canceledCount += 1),
    )
    advance(30_000)
    cancel()
    advance(60_000)
    check('取消后不再触发慢加载提示', canceledCount === 0)
  } finally {
    globals.setTimeout = realSetTimeout
    globals.clearTimeout = realClearTimeout
  }
}

if (failures.length) {
  console.error(`perf-lifecycle 自检失败 ${failures.length} 项：`)
  for (const failure of failures) console.error(`  - ${failure}`)
  process.exit(1)
}
console.log(
  `perf-lifecycle 自检通过：${checkCount} 项（可见性定时器 / 共享时钟 / client-log 防抖落盘 / 舞台 dispose / WebGL 释放）。`,
)
