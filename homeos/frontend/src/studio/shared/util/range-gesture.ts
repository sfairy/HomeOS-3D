/**
 * 数值滑杆拖拽手势（上游 `range-gesture.js`）。
 *
 * 区分「拖拽预览」与「松手提交」：指针拖动过程中只回调 `preview()` 让调用方渲染草稿值，
 * 松手时若值没变则还原，若资源边界（min/max/step）或外部状态在拖拽期间变化则取消并还原，
 * 否则调用 `commit(Number(input.value))`。键盘输入仍走原生 input/change。
 */
export type RangeGestureOptions = {
  capture: () => () => boolean
  enabled: () => boolean
  preview: () => void
  commit: (value: number) => any
  restore: () => void
}

type ActiveRangeGesture = {
  pointerId: number | null
  initial: string
  current: () => boolean
  bounds: string
  changed?: boolean
  released?: boolean
  expiry?: ReturnType<typeof setTimeout>
}

export function bindRangeGesture(rangeInput: any, { capture, enabled, preview, commit, restore }: RangeGestureOptions) {
  let activeGesture: ActiveRangeGesture | null = null
  let suppressInput = false
  const readBounds = () => JSON.stringify([rangeInput.min, rangeInput.max, rangeInput.step])
  const clear = () => {
    if (activeGesture?.expiry != null) clearTimeout(activeGesture.expiry)
    activeGesture = null
  }
  const cancelGesture = () => {
    if (!activeGesture) return
    clear()
    suppressInput = true
  }
  const restoreAndCancel = () => {
    if (!activeGesture) return
    cancelGesture()
    restore()
  }
  const begin = (pointerId: number | null) => {
    clear()
    suppressInput = false
    activeGesture = {
      pointerId,
      initial: rangeInput.value,
      current: capture(),
      bounds: readBounds(),
    }
  }
  const checkActive = () => {
    if (activeGesture && (!enabled() || !activeGesture.current() || activeGesture.bounds !== readBounds()))
      cancelGesture()
    return !!activeGesture
  }
  const commitGesture = () => {
    const nextValue = Number(rangeInput.value)
    clear()
    return commit(nextValue)
  }

  rangeInput.addEventListener('pointerdown', (event: any) => {
    if (event.button === 0 && event.isPrimary !== false && enabled()) begin(event.pointerId)
  })
  rangeInput.addEventListener('pointerup', (event: any) => {
    if (!checkActive() || activeGesture!.pointerId !== event.pointerId) return
    if (rangeInput.value === activeGesture!.initial) return restoreAndCancel()
    if (activeGesture!.changed) return commitGesture()
    activeGesture!.released = true
    activeGesture!.expiry = setTimeout(restoreAndCancel, 0)
  })
  rangeInput.addEventListener('pointercancel', (event: any) => {
    if (activeGesture && (activeGesture.pointerId == null || activeGesture.pointerId === event.pointerId))
      restoreAndCancel()
  })
  rangeInput.addEventListener('lostpointercapture', (event: any) => {
    if (activeGesture && !activeGesture.released && activeGesture.pointerId === event.pointerId) restoreAndCancel()
  })
  rangeInput.addEventListener('blur', restoreAndCancel)
  rangeInput.addEventListener('keydown', () => {
    if (!activeGesture) suppressInput = false
  })
  rangeInput.addEventListener('input', () => {
    if (!enabled()) return
    if (suppressInput) return restore()
    if (!activeGesture) begin(null)
    checkActive() ? preview() : restore()
  })
  rangeInput.addEventListener('change', () => {
    if (suppressInput || !enabled() || (activeGesture && !checkActive())) return
    if (activeGesture?.pointerId != null && !activeGesture.released) {
      activeGesture.changed = true
      return
    }
    return commitGesture()
  })
  return { active: checkActive, cancel: cancelGesture }
}
