/**
 * @file page-cache-lifecycle.ts
 * @module homeos/frontend/src/core/page-cache-lifecycle
 */

type PageCacheListener = () => void

const suspendListeners = new Set<PageCacheListener>()
const resumeListeners = new Set<PageCacheListener>()
let listenersInstalled = false
/** 当前是否「已挂起、尚未恢复」：pagehide(persisted) 与 freeze 先后到达时只通知一次。 */
let suspended = false

function notify(listeners: Set<PageCacheListener>): void {
  // 逐个 try：一个通道的恢复失败不能拦住其它通道，否则整个页面会停在「半连接」状态。
  for (const listener of [...listeners]) {
    try {
      listener()
    } catch (listenerError) {
      // 挂起 / 恢复属于清理路径，异常绝不能抛回浏览器的事件派发里。
      console.warn('[page-cache] 实时通道切换失败', listenerError)
    }
  }
}

function installListeners(): void {
  if (listenersInstalled || typeof window === 'undefined') return
  listenersInstalled = true
  /**
   * 挂起 / 恢复共用同一个开关：`pagehide(persisted)` 与 `freeze` 会先后到达，
   * 只在状态真正翻转时通知，保证一轮冻结里只挂起一次、只恢复一次。
   */
  const toggle = (isFrozen: boolean) => {
    if (suspended === isFrozen) return
    suspended = isFrozen
    notify(isFrozen ? suspendListeners : resumeListeners)
  }
  window.addEventListener('pagehide', (pageHideEvent) => pageHideEvent.persisted === true && toggle(true))
  window.addEventListener('pageshow', (pageShowEvent) => pageShowEvent.persisted === true && toggle(false))
  // `freeze` / `resume` 不在 lib.dom 的 DocumentEventMap 里，走 EventTarget 的字符串重载。
  const lifecycleTarget = document as EventTarget
  lifecycleTarget.addEventListener('freeze', () => toggle(true))
  lifecycleTarget.addEventListener('resume', () => toggle(false))
}

/**
 * 页面即将进入 bfcache：立刻断开实时通道（此时主动关不会产生控制台错误）。
 *
 * @returns 取消订阅函数，供组件 dispose 时调用。
 */
export function onPageCacheSuspend(listener: PageCacheListener): () => void {
  installListeners()
  suspendListeners.add(listener)
  return () => suspendListeners.delete(listener)
}

/**
 * 页面刚从 bfcache 恢复：立刻重建实时通道。
 *
 * @returns 取消订阅函数，供组件 dispose 时调用。
 */
export function onPageCacheResume(listener: PageCacheListener): () => void {
  installListeners()
  resumeListeners.add(listener)
  return () => resumeListeners.delete(listener)
}
