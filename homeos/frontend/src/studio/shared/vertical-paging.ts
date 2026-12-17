/**
 * 垂直分页手势绑定：上下滑动 / 滚轮累计 / 方向键与 PageUp/PageDown 切换页面。
 *
 * 与上游 0.9.8 行为保持一致：
 * - 指针按下若落在控制元素（如圆点按钮）上不参与滑动；
 * - 纵向位移超过 9px 且优于横向才捕获指针；松手纵向 ≥ 28px 且纵向分量明显占优才翻页；
 * - 滚轮一次手势只触发一次翻页（180ms 内累计，按 24px/行 归一）；
 * - 键盘只在事件目标就是容器本身时响应，避免输入控件里的方向键被吞掉。
 */
export function bindVerticalPaging(
  element: HTMLElement,
  onStep: (delta: number) => void,
  controlSelector: string,
): () => void {
  type PointerState = {
    id: number
    x: number
    y: number
    control: boolean
    captured: boolean
  }
  let pointer: PointerState | null = null
  let lastWheelTimestamp = -Infinity
  let wheelAccumulated = 0
  let wheelConsumed = false

  const reset = () => {
    pointer = null
    lastWheelTimestamp = -Infinity
    wheelAccumulated = 0
    wheelConsumed = false
  }

  const handlePointerDown = (event: PointerEvent) => {
    if (event.isPrimary === false || event.button !== 0) {
      pointer = null
      return
    }
    const target = event.target instanceof Element ? event.target : null
    if (target?.closest(controlSelector)) {
      pointer = { id: event.pointerId, x: 0, y: 0, control: true, captured: false }
      return
    }
    pointer = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      control: false,
      captured: false,
    }
  }

  const handlePointerMove = (event: PointerEvent) => {
    if (!pointer || pointer.id !== event.pointerId || pointer.control || pointer.captured) return
    if (event.buttons === 0) {
      pointer = null
      return
    }
    const verticalDistance = Math.abs(event.clientY - pointer.y)
    if (verticalDistance > 9 && verticalDistance > Math.abs(event.clientX - pointer.x)) {
      try {
        element.setPointerCapture(event.pointerId)
      } catch {
        /* 指针已释放 */
      }
      pointer.captured = true
    }
  }

  const handlePointerUp = (event: PointerEvent) => {
    if (!pointer || pointer.id !== event.pointerId) return
    if (pointer.control) {
      pointer = null
      return
    }
    const horizontalDistance = event.clientX - pointer.x
    const verticalDistance = event.clientY - pointer.y
    pointer = null
    if (Math.abs(verticalDistance) >= 28 && Math.abs(verticalDistance) > Math.abs(horizontalDistance) * 1.2) {
      event.preventDefault()
      onStep(verticalDistance < 0 ? 1 : -1)
    }
  }

  const cancelPointer = (event: PointerEvent) => {
    if (pointer?.id === event.pointerId) pointer = null
  }

  const handleLostCapture = (event: PointerEvent) => {
    if (event.target === element) cancelPointer(event)
  }

  const handleWheel = (event: WheelEvent) => {
    if (event.ctrlKey || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
    event.preventDefault()
    if (event.timeStamp - lastWheelTimestamp > 180) {
      wheelAccumulated = 0
      wheelConsumed = false
    }
    lastWheelTimestamp = event.timeStamp
    if (wheelConsumed || pointer) return
    wheelAccumulated += event.deltaY * (event.deltaMode ? 24 : 1)
    if (Math.abs(wheelAccumulated) >= 18) {
      wheelConsumed = true
      onStep(Math.sign(wheelAccumulated))
    }
  }

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.target !== element) return
    if (!['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'].includes(event.key)) return
    event.preventDefault()
    if (event.repeat) return
    onStep(event.key.endsWith('Down') ? 1 : -1)
  }

  element.addEventListener('pointerdown', handlePointerDown)
  element.addEventListener('pointermove', handlePointerMove)
  element.addEventListener('pointerup', handlePointerUp)
  element.addEventListener('pointercancel', cancelPointer)
  element.addEventListener('lostpointercapture', handleLostCapture)
  element.addEventListener('wheel', handleWheel, { passive: false })
  element.addEventListener('keydown', handleKeyDown)

  return () => {
    reset()
    element.removeEventListener('pointerdown', handlePointerDown)
    element.removeEventListener('pointermove', handlePointerMove)
    element.removeEventListener('pointerup', handlePointerUp)
    element.removeEventListener('pointercancel', cancelPointer)
    element.removeEventListener('lostpointercapture', handleLostCapture)
    element.removeEventListener('wheel', handleWheel)
    element.removeEventListener('keydown', handleKeyDown)
  }
}
