/** 3D 弹窗在页面中的直接拖动：编辑预览态按住弹窗顶部把手或标题区域拖动，
 *  把位移换算成 `popupLayout` 的 x / y 百分比并回传给编辑器。 */

export interface PopupDragPlacement {
  custom: true
  x: number
  y: number
}

/** 舞台每次布局同步后写回的弹窗几何（逻辑坐标，未乘展示缩放）。 */
export interface PopupDragGeometry {
  focusedItemId: string
  documentId: string
  keys: string[]
  preset: 'general' | 'camera'
  width: number
  height: number
  margin: number
  scaledWidth: number
  scaledHeight: number
  left: number
  top: number
  scale: number
}

export interface PopupDragState {
  geometry: PopupDragGeometry | null
  override: { focusedItemId: string; keys: string[]; placement: PopupDragPlacement } | null
}

export function createPopupDragState(): PopupDragState {
  return { geometry: null, override: null }
}

interface PopupDragDeps {
  panelElement: HTMLElement
  handleElement?: HTMLElement | null
  presentationLayerElement: HTMLElement
  dragState: PopupDragState
  isEditing: () => boolean
  onPlacementChange: (placement: PopupDragPlacement, final: boolean, geometry: PopupDragGeometry) => void
}

/** 弹窗内除交互控件外都可以起拖（顶部把手 / 标题 / 空白背景 / 文本标签）。 */
const INTERACTIVE_SELECTOR = [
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
  '[role="radio"]',
  '[role="tab"]',
  '[role="combobox"]',
  '[role="listbox"]',
  '[role="option"]',
  '[role="menu"]',
  '[role="menuitem"]',
  '[role="menuitemradio"]',
  '[role="menuitemcheckbox"]',
  '[role="textbox"]',
  '[role="spinbutton"]',
  '[data-no-popup-drag]',
  '.i3d-light-controls',
  '.i3d-popup-extras',
].join(', ')

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
const clampPercent = (value: number) => clamp(Math.round(value), 0, 100)

/** 由弹窗左上角逻辑坐标反算 `x / y` 百分比（与 `popupPlacement` 的映射互逆）。 */
export function popupPercentFromPosition(
  geometry: PopupDragGeometry,
  left: number,
  top: number,
): { x: number; y: number } {
  const availableWidth = Math.max(0, geometry.width - geometry.margin * 2 - geometry.scaledWidth)
  const availableHeight = Math.max(0, geometry.height - geometry.margin * 2 - geometry.scaledHeight)
  return {
    x: availableWidth > 0 ? clampPercent(((left - geometry.margin) / availableWidth) * 100) : 0,
    y: availableHeight > 0 ? clampPercent(((top - geometry.margin) / availableHeight) * 100) : 0,
  }
}

export function createPopupDragController(deps: PopupDragDeps) {
  const ownerDocument = deps.panelElement.ownerDocument || document
  const ownerWindow = ownerDocument.defaultView || window
  let activeDrag: {
    pointerId: number | undefined
    startClientX: number
    startClientY: number
    startLeft: number
    startTop: number
    dragScale: number
    geometry: PopupDragGeometry
    captureElement: Element | null
    lastPlacement: PopupDragPlacement | null
    moved: boolean
  } | null = null
  let pendingRequest: { placement: PopupDragPlacement; geometry: PopupDragGeometry } | null = null
  let animationFrameId = 0

  const applyPanelPosition = (geometry: PopupDragGeometry, left: number, top: number) => {
    const right = geometry.width - left - geometry.scaledWidth
    deps.panelElement.style.setProperty('--i3d-control-top', top + 'px')
    deps.panelElement.style.right = right + 'px'
    const handleElement = deps.handleElement
    if (handleElement && !handleElement.hidden) {
      handleElement.style.left = left + geometry.scaledWidth / 2 - 19 * geometry.scale + 'px'
      handleElement.style.top = top + 5 * geometry.scale + 'px'
    }
  }

  const flushPending = () => {
    animationFrameId = 0
    if (!pendingRequest) return
    const { placement, geometry } = pendingRequest
    pendingRequest = null
    deps.onPlacementChange(placement, false, geometry)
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
    deps.panelElement.classList.remove('is-popup-dragging')
    deps.handleElement?.classList.remove('is-dragging')
    if (drag.captureElement?.releasePointerCapture && drag.pointerId !== undefined) {
      try {
        drag.captureElement.releasePointerCapture(drag.pointerId)
      } catch {
        // 指针捕获可能已由浏览器自动释放。
      }
    }
    if (drag.moved && !cancelled) {
      const lastPlacement: PopupDragPlacement =
        pendingRequest?.placement ||
        drag.lastPlacement ||
        deps.dragState.override?.placement ||
        ({ custom: true, ...popupPercentFromPosition(drag.geometry, drag.startLeft, drag.startTop) } as const)
      if (pendingRequest) {
        pendingRequest = null
        animationFrameId && ownerWindow.cancelAnimationFrame?.(animationFrameId)
        animationFrameId = 0
      }
      deps.onPlacementChange(lastPlacement, true, drag.geometry)
      return
    }
    if (pendingRequest) {
      pendingRequest = null
      animationFrameId && ownerWindow.cancelAnimationFrame?.(animationFrameId)
      animationFrameId = 0
    }
    if (cancelled && drag.moved) applyPanelPosition(drag.geometry, drag.startLeft, drag.startTop)
    if (
      deps.dragState.override &&
      deps.dragState.override.focusedItemId === (deps.dragState.geometry?.focusedItemId || drag.geometry.focusedItemId)
    ) {
      deps.dragState.override = null
    }
  }

  function handlePointerMove(event: PointerEvent) {
    const drag = activeDrag
    if (!drag || (drag.pointerId !== undefined && event.pointerId !== drag.pointerId)) return
    const deltaX = (event.clientX - drag.startClientX) / drag.dragScale,
      deltaY = (event.clientY - drag.startClientY) / drag.dragScale
    if (!drag.moved && Math.abs(deltaX) < 1.5 && Math.abs(deltaY) < 1.5) return
    event.preventDefault()
    drag.moved = true
    const geometry = drag.geometry,
      maxLeft = Math.max(geometry.margin, geometry.width - geometry.margin - geometry.scaledWidth),
      maxTop = Math.max(geometry.margin, geometry.height - geometry.margin - geometry.scaledHeight),
      left = clamp(drag.startLeft + deltaX, geometry.margin, maxLeft),
      top = clamp(drag.startTop + deltaY, geometry.margin, maxTop)
    applyPanelPosition(geometry, left, top)
    const placement: PopupDragPlacement = { custom: true, ...popupPercentFromPosition(geometry, left, top) }
    drag.lastPlacement = placement
    deps.dragState.override = {
      focusedItemId: geometry.focusedItemId,
      keys: geometry.keys,
      placement: placement,
    }
    pendingRequest = { placement: placement, geometry: geometry }
    if (!animationFrameId) animationFrameId = ownerWindow.requestAnimationFrame(flushPending)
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

  const startDrag = (event: PointerEvent, fromHandle: boolean) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return
    if (!deps.isEditing()) return
    const geometry = deps.dragState.geometry
    if (!geometry || !geometry.keys.length) return
    const target = event.target as Element | null
    if (!fromHandle) {
      if (!target || typeof target.closest !== 'function') return
      if (target.closest(INTERACTIVE_SELECTOR)) return
    }
    event.preventDefault()
    event.stopPropagation()
    const presentationRect = deps.presentationLayerElement.getBoundingClientRect(),
      dragScale = presentationRect.width > 0 && geometry.width > 0 ? presentationRect.width / geometry.width : 1
    activeDrag = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startLeft: geometry.left,
      startTop: geometry.top,
      dragScale: dragScale > 0 ? dragScale : 1,
      geometry: geometry,
      captureElement: fromHandle ? deps.handleElement || null : deps.panelElement,
      lastPlacement: null,
      moved: false,
    }
    deps.panelElement.classList.add('is-popup-dragging')
    deps.handleElement?.classList.add('is-dragging')
    if (activeDrag.captureElement?.setPointerCapture && event.pointerId !== undefined) {
      try {
        activeDrag.captureElement.setPointerCapture(event.pointerId)
      } catch {
        // 某些环境不支持指针捕获；document 上的捕获监听仍能收到移动。
      }
    }
    ownerDocument.addEventListener('pointermove', handlePointerMove, true)
    ownerDocument.addEventListener('pointerup', handlePointerUp, true)
    ownerDocument.addEventListener('pointercancel', handlePointerCancel, true)
  }

  const onPanelPointerDown = (event: PointerEvent) => startDrag(event, false)
  const onHandlePointerDown = (event: PointerEvent) => startDrag(event, true)
  deps.panelElement.addEventListener('pointerdown', onPanelPointerDown)
  deps.handleElement?.addEventListener('pointerdown', onHandlePointerDown)

  return {
    dispose() {
      finishDrag(true)
      deps.panelElement.removeEventListener('pointerdown', onPanelPointerDown)
      deps.handleElement?.removeEventListener('pointerdown', onHandlePointerDown)
    },
  }
}
