/**
 * 显式资源回收器：登记与释放的**唯一实现**。
 *
 * 为什么需要它：`legacy-scope` 靠改写全局宿主（`addEventListener`、`setTimeout`/`setInterval`、
 * 三个观察器构造器、`document.body.append`）登记副作用。那套机制本身无法验证「卸载后
 * 是否真的回收干净」，而 `studio/**` 里有 1500+ 处直接 `addEventListener` 分散在各模块，
 * 逐个改成显式持有句柄并不现实。所以本模块承担两件事：
 *
 * 1. **新代码**直接用它 —— 不接管任何全局对象，可同时存在多个实例（编辑器 / 户型绘制器 /
 *    展示页各持一个）互不干扰；
 * 2. **`legacy-scope`** 作为它的适配层：引导窗口内的全局改写把「已完成注册的释放函数」
 *    交给 `track()`，由此复用同一套释放路径、同一份失败计数与同一处告警。
 *
 * 这样释放逻辑只有一份，且两份行为都有 `ops/checks/frontend/*.selftest.ts` 覆盖。
 */

/** 一次登记的释放函数。 */
export type ResourceRelease = () => void

/** 资源类别；`dispose()` 的失败告警与 `counts()` 都按此分桶。 */
export type ResourceCategory = 'listeners' | 'timers' | 'observers' | 'nodes'

export interface EditorResources {
  /**
   * 注册事件监听；返回的释放函数可提前解除（幂等）。
   *
   * 三个重载让 `document` / `window` 上的监听拿到精确的事件类型：`on(document, 'keydown', e)`
   * 里 `e` 是 `KeyboardEvent`，不需要调用方再写一次 `as KeyboardEvent`。第四参数同时接受
   * `useCapture` 布尔（历史写法）与 `AddEventListenerOptions`。
   */
  on<K extends keyof WindowEventMap>(
    target: Window,
    type: K,
    listener: (event: WindowEventMap[K]) => void,
    options?: boolean | AddEventListenerOptions,
  ): ResourceRelease
  on<K extends keyof DocumentEventMap>(
    target: Document,
    type: K,
    listener: (event: DocumentEventMap[K]) => void,
    options?: boolean | AddEventListenerOptions,
  ): ResourceRelease
  on(
    target: EventTarget,
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): ResourceRelease
  /** 注册一次性定时器；卸载时自动清除。 */
  timeout(handler: () => void, delayMs: number): ResourceRelease
  /** 注册周期定时器；卸载时自动清除。 */
  interval(handler: () => void, delayMs: number): ResourceRelease
  /** 注册 requestAnimationFrame 回调；卸载时自动 cancel。 */
  raf(handler: FrameRequestCallback): ResourceRelease
  /** 接管一个观察器（`ResizeObserver` / `IntersectionObserver` / `MutationObserver`）；卸载时 disconnect。 */
  observe(observer: { disconnect(): void }): ResourceRelease
  /** 接管一个已挂到 DOM 的节点；卸载时摘除。 */
  ownNode(node: Node): ResourceRelease
  /**
   * 托管一个**已完成注册**的释放函数。
   *
   * 给 `legacy-scope` 这类适配层用：它必须在原始方法上完成注册（不能经本模块再注册一遍，
   * 否则会重复登记），但又需要与本模块共享释放路径。
   */
  track(release: ResourceRelease, category?: ResourceCategory): ResourceRelease
  /** 按类别统计当前存活数（诊断与自检用，不参与释放逻辑）。 */
  counts(): Record<ResourceCategory, number>
  /** 释放全部已登记资源（幂等，可重复调用）。 */
  dispose(): void
}

const emptyCounts = (): Record<ResourceCategory, number> => ({
  listeners: 0,
  timers: 0,
  observers: 0,
  nodes: 0,
})

/**
 * 创建一个资源回收器。
 *
 * 与 `legacy-scope` 的差别：不接管任何全局对象，因此**可以同时存在多个实例**。
 */
export function createEditorResources(scopeName = 'editor'): EditorResources {
  const entries = new Map<ResourceRelease, ResourceCategory>()
  let disposed = false

  const track: EditorResources['track'] = (release, category = 'nodes') => {
    if (disposed) {
      // 卸载后再登记：立刻释放，避免「释放后仍有资源存活」的静默泄漏。
      release()
      return () => {}
    }
    let active = true
    const guarded = () => {
      if (!active) return
      active = false
      entries.delete(guarded)
      release()
    }
    entries.set(guarded, category)
    return guarded
  }

  const on = (
    target: EventTarget,
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ): ResourceRelease => {
    target.addEventListener(type, listener, options)
    return track(() => target.removeEventListener(type, listener, options), 'listeners')
  }

  const timeout: EditorResources['timeout'] = (handler, delayMs) => {
    const id = globalThis.setTimeout(handler, delayMs)
    return track(() => globalThis.clearTimeout(id), 'timers')
  }

  const interval: EditorResources['interval'] = (handler, delayMs) => {
    const id = globalThis.setInterval(handler, delayMs)
    return track(() => globalThis.clearInterval(id), 'timers')
  }

  const raf: EditorResources['raf'] = (handler) => {
    const id = globalThis.requestAnimationFrame(handler)
    return track(() => globalThis.cancelAnimationFrame(id), 'nodes')
  }

  const observe: EditorResources['observe'] = (observer) => track(() => observer.disconnect(), 'observers')

  const ownNode: EditorResources['ownNode'] = (node) =>
    track(() => {
      node.parentNode?.removeChild(node)
    }, 'nodes')

  const counts: EditorResources['counts'] = () => {
    const result = emptyCounts()
    for (const category of entries.values()) result[category] += 1
    return result
  }

  const dispose = () => {
    if (disposed) return
    disposed = true
    const failed = emptyCounts()
    for (const [release, category] of [...entries].reverse()) {
      try {
        release()
      } catch {
        // 卸载期不中断其余回收，但按类别计数（聚合告警见下）。
        failed[category] += 1
      }
    }
    entries.clear()
    const parts = (Object.entries(failed) as Array<[ResourceCategory, number]>)
      .filter(([, count]) => count > 0)
      .map(([category, count]) => `${category} ${count}`)
    if (parts.length) {
      console.warn(`[editor-resources] ${scopeName} 卸载时有资源释放失败：${parts.join('、')}。`)
    }
  }

  return { on, timeout, interval, raf, observe, ownNode, track, counts, dispose }
}
