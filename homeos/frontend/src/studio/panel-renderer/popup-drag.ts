/** 渲染器聚焦弹窗（摄像头 / 扫地机）在配置预览态下的直接拖动：把指针位移换算成 popupLayout 的 x / y 百分比。 */

export interface PopupLayoutDragMetrics {
  /** 容器逻辑宽高（popupPlacement 的 width / height）。 */
  width: number
  height: number
  margin: number
  scaledWidth: number
  scaledHeight: number
  left: number
  top: number
  /** 容器内 CSS 像素 / 逻辑单位（用于写回 top / right 样式）。 */
  cssScaleX: number
  cssScaleY: number
  /** 浏览器 clientX / clientY 像素 / 逻辑单位（含外层 CSS 缩放）。 */
  clientScaleX: number
  clientScaleY: number
}

export interface PopupLayoutDragOptions {
  surfaces: Array<HTMLElement | null | undefined>
  isEnabled: () => boolean
  getMetrics: () => PopupLayoutDragMetrics | null
  applyPosition: (left: number, top: number, metrics: PopupLayoutDragMetrics) => void
  /** 每个 pointermove 立即回调（用来更新拖动态本地覆盖）。 */
  onPreview: (x: number, y: number) => void
  /** rAF 节流后通知宿主写回；拖动结束时 final = true。 */
  onChange: (x: number, y: number, final: boolean) => void
  canStartOn?: (target: Element) => boolean
  onDraggingChange?: (dragging: boolean, moved: boolean) => void
}

const BLOCKED_DRAG_SELECTOR = [
  'button',
  'input',
  'select',
  'textarea',
  'a',
  'label',
  'canvas',
  'video',
  'audio',
  'details',
  'summary',
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="slider"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="tab"]',
  '[role="menuitem"]',
  '[data-no-popup-drag]',
  '.i3d-popup-extras',
].join(', ')

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
const clampPercent = (value: number) => clamp(Math.round(value), 0, 100)

export function popupPercentFromMetrics(metrics: PopupLayoutDragMetrics, left: number, top: number) {
  const availableWidth = Math.max(0, metrics.width - metrics.margin * 2 - metrics.scaledWidth)
  const availableHeight = Math.max(0, metrics.height - metrics.margin * 2 - metrics.scaledHeight)
  return {
    x: availableWidth > 0 ? clampPercent(((left - metrics.margin) / availableWidth) * 100) : 0,
    y: availableHeight > 0 ? clampPercent(((top - metrics.margin) / availableHeight) * 100) : 0,
  }
}

export function targetAllowsPopupDrag(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return !target.closest(BLOCKED_DRAG_SELECTOR)
}

export function attachPopupLayoutDrag(options: PopupLayoutDragOptions) {
  const surfaces = options.surfaces.filter(Boolean) as HTMLElement[]
  if (!surfaces.length) return () => {}
  const ownerDocument = surfaces[0].ownerDocument || document
  const ownerWindow = ownerDocument.defaultView || window
  let activeDrag: {
    pointerId: number | undefined
    startClientX: number
    startClientY: number
    startLeft: number
    startTop: number
    metrics: PopupLayoutDragMetrics
    lastChange: { x: number; y: number } | null
    moved: boolean
  } | null = null
  let pendingChange: { x: number; y: number } | null = null
  let animationFrameId = 0

  const flushChange = () => {
    animationFrameId = 0
    if (!pendingChange) return
    const { x, y } = pendingChange
    pendingChange = null
    options.onChange(x, y, false)
  }

  const stopListening = () => {
    ownerDocument.removeEventListener('pointermove', handlePointerMove, true)
    ownerDocument.removeEventListener('pointerup', handlePointerUp, true)
    ownerDocument.removeEventListener('pointercancel', handlePointerCancel, true)
  }

  const finishDrag = (cancelled: boolean) => {
    const drag = activeDrag
    if (!drag) return
    activeDrag = null
    stopListening()
    const lastChange = pendingChange || drag.lastChange
    pendingChange = null
    animationFrameId && ownerWindow.cancelAnimationFrame?.(animationFrameId)
    animationFrameId = 0
    if (drag.moved && !cancelled && lastChange) {
      options.onChange(lastChange.x, lastChange.y, true)
    }
    options.onDraggingChange?.(false, drag.moved && !cancelled)
  }

  function handlePointerMove(event: PointerEvent) {
    const drag = activeDrag
    if (!drag || (drag.pointerId !== undefined && event.pointerId !== drag.pointerId)) return
    const deltaX = (event.clientX - drag.startClientX) / drag.metrics.clientScaleX,
      deltaY = (event.clientY - drag.startClientY) / drag.metrics.clientScaleY
    if (!drag.moved && Math.abs(deltaX) < 1.5 && Math.abs(deltaY) < 1.5) return
    event.preventDefault()
    drag.moved = true
    const metrics = drag.metrics,
      maxLeft = Math.max(metrics.margin, metrics.width - metrics.margin - metrics.scaledWidth),
      maxTop = Math.max(metrics.margin, metrics.height - metrics.margin - metrics.scaledHeight),
      left = clamp(drag.startLeft + deltaX, metrics.margin, maxLeft),
      top = clamp(drag.startTop + deltaY, metrics.margin, maxTop)
    options.applyPosition(left, top, metrics)
    const { x, y } = popupPercentFromMetrics(metrics, left, top)
    drag.lastChange = { x, y }
    options.onPreview(x, y)
    pendingChange = { x, y }
    if (!animationFrameId) animationFrameId = ownerWindow.requestAnimationFrame(flushChange)
  }

  function handlePointerUp(event: PointerEvent) {
    const drag = activeDrag
    if (!drag || (drag.pointerId !== undefined && event.pointerId !== drag.pointerId)) return
    finishDrag(false)
  }

  function handlePointerCancel(event: PointerEvent) {
    const drag = activeDrag
    if (!drag || (drag.pointerId !== undefined && event.pointerId !== drag.pointerId)) return
    finishDrag(true)
  }

  const onPointerDown = (event: PointerEvent) => {
    if (!options.isEnabled()) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    if (!targetAllowsPopupDrag(event.target)) return
    if (options.canStartOn && !options.canStartOn(event.target as Element)) return
    const metrics = options.getMetrics()
    if (!metrics || !(metrics.clientScaleX > 0 && metrics.clientScaleY > 0)) return
    if (!(metrics.width > 0 && metrics.height > 0)) return
    event.preventDefault()
    event.stopPropagation()
    activeDrag = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startLeft: metrics.left,
      startTop: metrics.top,
      metrics,
      lastChange: null,
      moved: false,
    }
    options.onDraggingChange?.(true, false)
    ownerDocument.addEventListener('pointermove', handlePointerMove, true)
    ownerDocument.addEventListener('pointerup', handlePointerUp, true)
    ownerDocument.addEventListener('pointercancel', handlePointerCancel, true)
  }

  for (const surface of surfaces) surface.addEventListener('pointerdown', onPointerDown)
  return () => {
    finishDrag(true)
    for (const surface of surfaces) surface.removeEventListener('pointerdown', onPointerDown)
  }
}
