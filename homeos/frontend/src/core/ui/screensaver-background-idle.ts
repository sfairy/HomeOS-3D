/** 屏保可见性与后台展示层 idle 状态。 */
import { ref } from 'vue'
import { pauseFpsScheduler, resumeFpsScheduler } from '@/core/perf/fps-scheduler'

const screensaverVisible = ref(false)
/** screensaverBackgroundIdle：响应式常量（ref / computed），取值语义见定义。 */
export const screensaverBackgroundIdle = ref(false)

const idleListeners = new Set<(idle: boolean) => void>()

let idleRaf1 = 0
let idleRaf2 = 0

function notifyIdle(idle: boolean) {
  if (screensaverBackgroundIdle.value === idle) return
  screensaverBackgroundIdle.value = idle
  if (typeof document !== 'undefined') {
    document.documentElement.toggleAttribute('data-screensaver-idle', idle)
  }
  if (idle) pauseFpsScheduler()
  else resumeFpsScheduler()
  idleListeners.forEach((fn) => {
    try {
      fn(idle)
    } catch {
      /* 忽略 */
    }
  })
}

export function onScreensaverBackgroundIdle(cb: (idle: boolean) => void): () => void {
  idleListeners.add(cb)
  cb(screensaverBackgroundIdle.value)
  return () => idleListeners.delete(cb)
}

function syncDocumentScreensaverFlag(visible: boolean) {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  if (!root) return
  if (visible) root.dataset.hbScreensaver = 'true'
  else delete root.dataset.hbScreensaver
  root.dispatchEvent(new Event('hb-screensaver-change', { bubbles: true }))
}

export function setScreensaverVisible(visible: boolean): void {
  if (screensaverVisible.value === visible) return
  screensaverVisible.value = visible
  syncDocumentScreensaverFlag(visible)

  if (idleRaf1) cancelAnimationFrame(idleRaf1)
  if (idleRaf2) cancelAnimationFrame(idleRaf2)
  idleRaf1 = 0
  idleRaf2 = 0

  if (visible) {
    notifyIdle(false)
    if (typeof requestAnimationFrame !== 'function') {
      notifyIdle(true)
      return
    }
    idleRaf1 = requestAnimationFrame(() => {
      idleRaf2 = requestAnimationFrame(() => {
        idleRaf1 = 0
        idleRaf2 = 0
        if (screensaverVisible.value) notifyIdle(true)
      })
    })
    return
  }

  notifyIdle(false)
  if (typeof document !== 'undefined') {
    document.documentElement?.dispatchEvent(new Event('hb-screensaver-reveal', { bubbles: true }))
  }
  if (typeof window !== 'undefined' && typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => {
      window.dispatchEvent(new Event('resize'))
    })
  }
}
