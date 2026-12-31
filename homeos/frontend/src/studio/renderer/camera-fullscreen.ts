/** 摄像头弹窗全屏观看与焦点恢复。移植自上游 1.0.2 `camera-fullscreen.js`。 */

const FULLSCREEN_CLASS = 'is-camera-fullscreen'

const ICON_PATHS = {
  enter: 'M4 9V5a1 1 0 0 1 1-1h4 M15 4h4a1 1 0 0 1 1 1v4 M20 15v4a1 1 0 0 1-1 1h-4 M9 20H5a1 1 0 0 1-1-1v-4',
  exit: 'M9 4v4a1 1 0 0 1-1 1H4 M20 9h-4a1 1 0 0 1-1-1V4 M15 20v-4a1 1 0 0 1 1-1h4 M4 15h4a1 1 0 0 1 1 1v4',
} as const

/**
 * 在摄像头预览舞台挂载全屏切换按钮。
 *
 * @param stage 摄像头预览舞台（原生 Fullscreen API 的目标元素，按钮也是它的子节点）
 * @param dialogLayer 承载预览 dialog 的弹窗层（负责切换 `.is-camera-fullscreen` 与 popover/body 回退）
 */
export function mountCameraFullscreen(stage: HTMLElement, dialogLayer: HTMLElement) {
  const ownerDocument = stage.ownerDocument
  const button = ownerDocument.createElement('button')
  button.type = 'button'
  button.className = 'hb-camera-fullscreen-toggle'
  const svg = ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'svg')
  const path = ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'path')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.append(path)
  button.append(svg)
  stage.append(button)

  let active = false
  let fullscreenActive = false
  let toggling = false
  let disposed = false
  let restoreFallback: (() => void) | null = null

  const restorePopover = (fallback: () => void) => {
    try {
      fallback()
    } catch {
      /* 已关闭或元素已移除 */
    }
  }

  const enterFallback = () => {
    if (dialogLayer.isConnected && dialogLayer.showPopover) {
      dialogLayer.setAttribute('popover', 'manual')
      try {
        dialogLayer.showPopover()
        restoreFallback = () => {
          if (dialogLayer.matches(':popover-open')) dialogLayer.hidePopover()
          dialogLayer.removeAttribute('popover')
        }
      } catch {
        dialogLayer.removeAttribute('popover')
      }
    }
    if (!restoreFallback && dialogLayer.isConnected) {
      const originalParent = dialogLayer.parentNode
      const originalNext = dialogLayer.nextSibling
      ownerDocument.body.append(dialogLayer)
      restoreFallback = () => {
        if (!disposed && originalParent?.isConnected && dialogLayer.isConnected)
          originalParent.insertBefore(dialogLayer, originalNext?.parentNode === originalParent ? originalNext : null)
      }
    }
    setFullscreenState(true)
  }

  function setFullscreenState(fullscreen: boolean) {
    if (!fullscreen && restoreFallback) {
      const fallback = restoreFallback
      restoreFallback = null
      restorePopover(fallback)
    }
    const wasActive = active
    active = fullscreen
    dialogLayer.classList.toggle(FULLSCREEN_CLASS, fullscreen)
    const label = fullscreen ? '退出全屏' : '全屏观看'
    button.title = label
    button.setAttribute('aria-label', label)
    path.setAttribute('d', fullscreen ? ICON_PATHS.exit : ICON_PATHS.enter)
    const justExited = wasActive && !fullscreen
    if (
      justExited &&
      !disposed &&
      !ownerDocument.fullscreenElement &&
      ownerDocument.activeElement === ownerDocument.body &&
      button.isConnected &&
      button.closest('dialog[open]')
    )
      button.focus({ preventScroll: true })
  }

  function handleFullscreenChange() {
    if (disposed) return
    if (ownerDocument.fullscreenElement === stage && !fullscreenActive) {
      fullscreenActive = true
      setFullscreenState(true)
    } else if (ownerDocument.fullscreenElement !== stage && fullscreenActive) {
      fullscreenActive = false
      setFullscreenState(false)
    }
  }

  async function toggleFullscreen() {
    if (toggling || disposed) return
    const wasActive = active
    toggling = true
    try {
      if (ownerDocument.fullscreenElement === stage) {
        await ownerDocument.exitFullscreen()
      } else if (wasActive) {
        setFullscreenState(false)
      } else if (ownerDocument.fullscreenEnabled && stage.requestFullscreen) {
        await stage.requestFullscreen()
        if (ownerDocument.fullscreenElement === stage) {
          if (disposed) await ownerDocument.exitFullscreen()
          else handleFullscreenChange()
        }
      } else {
        enterFallback()
      }
    } catch {
      if (!disposed && !wasActive) enterFallback()
    } finally {
      toggling = false
    }
  }

  const onKeydown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !active) return
    event.preventDefault()
    event.stopPropagation()
    void toggleFullscreen()
  }

  setFullscreenState(false)
  button.addEventListener('click', toggleFullscreen)
  ownerDocument.addEventListener('fullscreenchange', handleFullscreenChange)
  ownerDocument.addEventListener('keydown', onKeydown, true)

  return () => {
    if (disposed) return
    disposed = true
    if (restoreFallback) setFullscreenState(false)
    button.removeEventListener('click', toggleFullscreen)
    ownerDocument.removeEventListener('fullscreenchange', handleFullscreenChange)
    ownerDocument.removeEventListener('keydown', onKeydown, true)
    if (ownerDocument.fullscreenElement === stage) ownerDocument.exitFullscreen().catch(() => {})
  }
}
