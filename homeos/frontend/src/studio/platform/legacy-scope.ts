/**
 * 一次性引导脚本的「全局副作用」适配层。
 *
 * ## 为什么还需要它
 *
 * 3D 编辑器 / 户型图绘制 / 展示页的引导模块是从原项目整包搬过来的命令式单体，写法是
 * 「直接 `window.addEventListener(...)` / `setInterval(...)` / `new ResizeObserver(...)`」。
 * `studio/**` 里这样的直接注册有 1500+ 处，逐个改成显式持有句柄并不现实。因此引导期间
 * 临时接管这几类全局注册入口，把登记到的资源在卸载时统一释放。
 *
 * ## 与 `editor-resources` 的分工（本次重构的要点）
 *
 * 释放逻辑**只有一份**：本模块不再自己维护 disposers / timerIds / observers 三套数组，
 * 而是把每一个「已完成注册的释放函数」交给 `EditorResources.track(release, category)`。
 * 于是：
 * - 释放顺序、幂等、失败分类计数与聚合告警都在 `editor-resources.ts` 一处实现；
 * - 两份行为各有一份 bun 自检（`legacy-scope.selftest.ts` / `editor-resources.selftest.ts`）；
 * - `resourceCounts()` 直接读 `resources.counts()`，不再是本模块的第二套账。
 *
 * 这样「改写全局宿主」这个不得已的手段被限制在一个薄适配层里，而它依赖的机制是可测的。
 *
 * ## 窗口语义（刻意保留）
 *
 * 只接管**同步执行窗口**：`executeInLegacyScope(body)` 期间是单线程独占的，此刻注册的
 * 一定是引导模块自己的副作用；`body()` 返回后立即还原原生方法。之后异步回调里注册的监听
 * 不会被误记 —— 也就不会在卸载时被误删：外壳（MainLayout / Vue 运行时）在视图并存期间
 * 新挂的监听必须存活。这条性质由 `legacy-scope.selftest.ts` 钉住。
 *
 * 例外是挂到 `document.body` 的节点：引导模块会把面板 / 对话框 `body.append(...)` 出去，
 * 这些节点的监听闭包持有整个引导作用域，留在 body 上就会让每次进出路由都泄漏一整套
 * DOM 与 WebGL 画布。因此从引导开始到 dispose 为止，`body.append` / `body.appendChild`
 * 挂上的节点都会被登记并在卸载时摘除。外壳（Vue Teleport）走 `insertBefore`，不受影响。
 */
import { createEditorResources, type ResourceRelease } from './editor-resources'

/** 作用域内当前存活的资源计数（诊断与自检用；不参与回收逻辑）。 */
export interface LegacyScopeResourceCounts {
  /** 已登记、尚未释放的事件监听。 */
  listeners: number
  /** 已登记、尚未清除的定时器。 */
  timers: number
  /** 已登记、尚未 disconnect 的观察器。 */
  observers: number
  /** 已登记、尚未摘除的 `document.body` 节点。 */
  bodyNodes: number
}

interface LegacyScope {
  /**
   * 在受管窗口内执行引导体，返回引导体的返回值（通常是一段显式回收逻辑），
   * 期间注册的全局监听 / 定时器 / 观察器会被登记以便回收。
   */
  executeInLegacyScope<T>(body: () => T): T
  /** 释放引导期间登记的全部监听、定时器与观察器（可重复调用）。 */
  dispose(): void
  /**
   * 当前存活资源计数。
   *
   * 存在的理由：`dispose()` 之后计数必须回到全零，否则就是泄漏 —— 而这条性质以前
   * 无法被自动验证（那套全局改写在静态扫描里是不可见的）。自检用它做回归断言。
   */
  resourceCounts(): LegacyScopeResourceCounts
}

/** 存活中的作用域各自的 body 节点登记表；新挂的节点记到最近引导的那一个。 */
const bodyNodeOwners: Array<Set<Node>> = []

function recordBodyNodes(nodes: Array<Node | string>): void {
  const owner = bodyNodeOwners[bodyNodeOwners.length - 1]
  if (!owner) return
  for (const node of nodes) if (typeof node !== 'string') owner.add(node)
}

function trackBodyNodes(owner: Set<Node>): () => void {
  const body: HTMLElement | null = document.body
  if (!bodyNodeOwners.length && body) {
    const originalAppend = body.append
    const originalAppendChild = body.appendChild
    body.append = function trackedAppend(this: HTMLElement, ...nodes: Array<Node | string>) {
      recordBodyNodes(nodes)
      return originalAppend.apply(this, nodes)
    }
    body.appendChild = function trackedAppendChild<T extends Node>(this: HTMLElement, node: T): T {
      recordBodyNodes([node])
      return originalAppendChild.call(this, node) as T
    }
  }
  bodyNodeOwners.push(owner)
  return () => {
    const ownerIndex = bodyNodeOwners.indexOf(owner)
    if (ownerIndex >= 0) bodyNodeOwners.splice(ownerIndex, 1)
    if (!bodyNodeOwners.length && body) {
      Reflect.deleteProperty(body, 'append')
      Reflect.deleteProperty(body, 'appendChild')
    }
    for (const node of owner) if (node.parentNode === body) body.removeChild(node)
    owner.clear()
  }
}

/** 创建某个引导模块的回收器。`scopeName` 仅用于诊断日志。 */
export function createLegacyScope(scopeName: string): LegacyScope {
  // 释放逻辑的唯一实现；本模块只是「把全局注册转交给它」的适配层。
  const resources = createEditorResources(scopeName)
  /** 定时器 id → 释放句柄：模块自己 clear 时要同步注销，避免 id 复用后误清别人的定时器。 */
  const timerReleases = new Map<number, ResourceRelease>()
  let releaseBodyNodes: (() => void) | null = null
  let bodyNodeOwner: Set<Node> | null = null
  let hasRun = false

  function executeInLegacyScope<T>(body: () => T): T {
    if (hasRun) {
      // 同一模块重复引导会让上一次的监听/定时器失去登记入口，等于泄漏。
      console.warn(`[legacy-scope] ${scopeName} 已引导过，请先 dispose 再 run。`)
      return body()
    }
    hasRun = true
    bodyNodeOwner = new Set()
    releaseBodyNodes = trackBodyNodes(bodyNodeOwner)

    const globalObject = globalThis as any
    const listenerTargets: any[] = [globalObject, document as any]
    const restorers: Array<() => void> = []

    for (const target of listenerTargets) {
      const originalAdd = target.addEventListener
      const originalRemove = target.removeEventListener
      if (typeof originalAdd !== 'function') continue
      target.addEventListener = function patchedAdd(type: string, listener: any, options: any): void {
        originalAdd.call(this, type, listener, options)
        resources.track(() => originalRemove.call(this, type, listener, options), 'listeners')
      }
      restorers.push(() => {
        target.addEventListener = originalAdd
      })
    }

    const originalSetTimeout = globalObject.setTimeout
    const originalSetInterval = globalObject.setInterval
    const originalClearTimeout = globalObject.clearTimeout
    const originalClearInterval = globalObject.clearInterval

    const trackTimer = (timerId: any, clear: () => void): any => {
      if (typeof timerId === 'number') {
        timerReleases.set(timerId, resources.track(clear, 'timers'))
      }
      return timerId
    }
    globalObject.setTimeout = function patchedSetTimeout(this: any, handler: any, delay?: any, ...rest: any[]) {
      const timerId = originalSetTimeout.call(this, handler, delay, ...rest)
      return trackTimer(timerId, () => originalClearTimeout.call(this, timerId))
    }
    globalObject.setInterval = function patchedSetInterval(this: any, handler: any, delay?: any, ...rest: any[]) {
      const timerId = originalSetInterval.call(this, handler, delay, ...rest)
      return trackTimer(timerId, () => originalClearInterval.call(this, timerId))
    }
    // 模块自己清掉的定时器要从登记表移除：定时器 id 会被平台复用，
    // 残留条目会让卸载时误清一个已经属于别人的同名 id。
    globalObject.clearTimeout = function patchedClearTimeout(this: any, timerId: any) {
      if (typeof timerId === 'number') {
        timerReleases.get(timerId)?.()
        timerReleases.delete(timerId)
      }
      return originalClearTimeout.call(this, timerId)
    }
    globalObject.clearInterval = function patchedClearInterval(this: any, timerId: any) {
      if (typeof timerId === 'number') {
        timerReleases.get(timerId)?.()
        timerReleases.delete(timerId)
      }
      return originalClearInterval.call(this, timerId)
    }
    restorers.push(() => {
      globalObject.setTimeout = originalSetTimeout
      globalObject.setInterval = originalSetInterval
      globalObject.clearTimeout = originalClearTimeout
      globalObject.clearInterval = originalClearInterval
    })

    // 观察器：`new ResizeObserver(cb).observe(el)` 这种写法会让实例无处可寻，
    // 引导期接管构造入口即可在卸载时统一 disconnect。
    // 用「普通函数返回原生实例」而非 class 继承：MutationObserver / IntersectionObserver
    // 在部分浏览器下直接继承会抛 Illegal constructor。
    for (const observerName of ['ResizeObserver', 'IntersectionObserver', 'MutationObserver'] as const) {
      const OriginalObserver = globalObject[observerName]
      if (typeof OriginalObserver !== 'function') continue
      const patchedObserver = function patchedObserver(...args: any[]) {
        const instance = new OriginalObserver(...args)
        if (instance && typeof instance.disconnect === 'function') resources.observe(instance)
        return instance
      }
      patchedObserver.prototype = OriginalObserver.prototype
      globalObject[observerName] = patchedObserver
      restorers.push(() => {
        globalObject[observerName] = OriginalObserver
      })
    }

    try {
      return body()
    } finally {
      for (const restore of restorers.reverse()) restore()
    }
  }

  function dispose(): void {
    hasRun = false
    timerReleases.clear()
    // 监听 / 定时器 / 观察器统一交给 EditorResources：释放顺序、幂等、失败分类计数与
    // 聚合告警都在那一处实现（源码里不再有第二套数组与第二段 catch）。
    resources.dispose()
    const release = releaseBodyNodes
    releaseBodyNodes = null
    bodyNodeOwner = null
    release?.()
  }

  function resourceCounts(): LegacyScopeResourceCounts {
    const counts = resources.counts()
    return {
      listeners: counts.listeners,
      timers: counts.timers,
      observers: counts.observers,
      bodyNodes: bodyNodeOwner?.size ?? 0,
    }
  }

  return { executeInLegacyScope, dispose, resourceCounts }
}
