/** 单指拖动超过这个距离才算旋转（否则仍按点击处理）。 */
const VIEW_GESTURE_DRAG_SLOP = 8

/** 双指间距变化超过这个距离才开始缩放（避免两指轻触就缩放）。 */
const VIEW_GESTURE_PINCH_SLOP = 4

/** 旋转灵敏度：像素 → 弧度。0.0045 约等于「拖 140px 转 36°」。 */
const VIEW_GESTURE_ROTATE_SPEED = 0.0045

/** 平移灵敏度：像素 → 世界单位（正交视角下由宿主再乘缩放系数）。 */
const VIEW_GESTURE_PAN_SPEED = 0.18

/** 滚轮一格的缩放系数（指数缩放，保证连续滚动不突变）。 */
const VIEW_GESTURE_WHEEL_ZOOM = 0.0012

/** 触控板捏合（``wheel + ctrlKey``）的放大系数。 */
const VIEW_GESTURE_PINCH_WHEEL_ZOOM = 0.006

/** 单次手势事件的最小间隔（毫秒）：同一帧内的重复 ``pointermove`` 合并。 */
const VIEW_GESTURE_MIN_INTERVAL_MS = 16

type ViewGestureKind = 'rotate' | 'pan' | 'zoom'

/** 一次手势增量。宿主按 ``kind`` 决定改哪个相机参数。 */
type ViewGestureIntent = {
  kind: ViewGestureKind
  /** 水平位移（像素，已乘灵敏度）。 */
  dx: number
  /** 垂直位移（像素，已乘灵敏度）。 */
  dy: number
  /** 缩放比例（``1`` 表示不变；>1 拉近，<1 推远）。仅 ``zoom`` 有意义。 */
  scale: number
}

type PointerLike = {
  pointerId: number
  clientX: number
  clientY: number
  timeStamp?: number
  button?: number
  isPrimary?: boolean
  ctrlKey?: boolean
  deltaY?: number
  deltaMode?: number
  preventDefault?: () => void
  stopPropagation?: () => void
  target?: unknown
}

type InstallViewGesturesOptions = {
  /** 手势监听的元素（通常是 3D 画布）。 */
  surface: Element
  /** 这次指针事件是否允许开始手势（例如编辑态、范围编辑中返回 false）。 */
  canStart: (event: PointerLike) => boolean
  /** 是否允许平移（单层锁定视角时可只允许缩放）。 */
  canPan?: (event: PointerLike) => boolean
  /** 事件是否发生在本 surface 上（跨 iframe / 弹窗时由宿主判定）。 */
  isSurface?: (event: PointerLike) => boolean
  /** 认领这次手势：调用后点击路径应当放弃（返回 false 表示拒绝认领）。 */
  claim: (kind: ViewGestureKind) => boolean
  /** 消费手势增量。 */
  begin: (intent: ViewGestureIntent) => void
  /** 手势结束（用于结束惯性 / 释放 pointer capture）。 */
  end?: (kind: ViewGestureKind) => void
  /** 同一帧内合并重复事件的间隔（毫秒）。单测里传 0 可关闭合并。 */
  minIntervalMs?: number
}

/** 手势引擎的可变状态。处理器都是顶层函数，靠它共享上下文。 */
type GestureState = {
  options: InstallViewGesturesOptions
  minInterval: number
  points: Map<number, PointerLike>
  kind: ViewGestureKind | null
  claimed: boolean
  disposed: boolean
  lastEmitAt: number
  originX: number
  originY: number
  originSpan: number
  pinchAccumulated: number
}

/** 两指中点与间距。 */
function pointerPair(points: Map<number, PointerLike>): { x: number; y: number; span: number } | null {
  const [first, second] = [...points.values()]
  if (!first || !second) return null
  return {
    x: (first.clientX + second.clientX) / 2,
    y: (first.clientY + second.clientY) / 2,
    span: Math.max(1, Math.hypot(second.clientX - first.clientX, second.clientY - first.clientY)),
  }
}

/** 安全缩放因子：非有限值或非正数时退回 1（宁可不缩，也不要 NaN 进相机）。 */
function safeScale(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 1
}

function resetGesture(state: GestureState): void {
  if (state.kind && state.claimed) state.options.end?.(state.kind)
  state.points.clear()
  state.kind = null
  state.claimed = false
  state.originSpan = 0
  state.pinchAccumulated = 0
}

function emitIntent(state: GestureState, intent: ViewGestureIntent): void {
  if (!state.claimed || state.disposed) return
  const now = Date.now()
  // 同帧内的重复事件合并：拖动时 ``pointermove`` 可以一秒上百次。
  if (state.minInterval > 0 && now - state.lastEmitAt < state.minInterval) return
  state.lastEmitAt = now
  state.options.begin(intent)
}

function beginSingleGesture(state: GestureState, event: PointerLike): boolean {
  if (!state.options.canStart(event)) return false
  if (!state.options.claim('rotate')) return false
  state.kind = 'rotate'
  state.claimed = true
  state.originX = event.clientX
  state.originY = event.clientY
  return true
}

function beginPairGesture(state: GestureState): boolean {
  const pair = pointerPair(state.points)
  if (!pair) return false
  // 从单指升级：已经 claim 过就不重复认领（否则上层会收到两次「放弃点击」）。
  if (!state.claimed && !state.options.claim('pan')) return false
  state.kind = 'pan'
  state.claimed = true
  state.originX = pair.x
  state.originY = pair.y
  state.originSpan = pair.span
  state.pinchAccumulated = 0
  return true
}

function onPointerDown(state: GestureState, event: PointerLike): void {
  if (state.disposed) return
  const { isSurface } = state.options
  if (isSurface && !isSurface(event)) return
  if (state.points.size === 0 && !beginSingleGesture(state, event)) return
  state.points.set(event.pointerId, event)
  if (state.points.size >= 2) beginPairGesture(state)
}

/** 单指旋转的一段增量：超过 slop 才发，发完把原点推到当前位置。 */
function moveRotate(state: GestureState, event: PointerLike): void {
  const dx = event.clientX - state.originX
  const dy = event.clientY - state.originY
  if (Math.hypot(dx, dy) < VIEW_GESTURE_DRAG_SLOP) return
  state.originX = event.clientX
  state.originY = event.clientY
  emitIntent(state, {
    kind: 'rotate',
    dx: dx * VIEW_GESTURE_ROTATE_SPEED,
    dy: dy * VIEW_GESTURE_ROTATE_SPEED,
    scale: 1,
  })
}

/** 双指：间距变化优先当缩放，否则按中点位移当平移。 */
function movePair(state: GestureState, event: PointerLike): void {
  const pair = pointerPair(state.points)
  if (!pair) return
  const panX = pair.x - state.originX
  const panY = pair.y - state.originY
  const spanDelta = pair.span - state.originSpan
  state.originX = pair.x
  state.originY = pair.y
  state.originSpan = pair.span
  // 缩放与平移互斥判定：间距变化超过阈值就按缩放处理，避免「捏合同时画面乱跑」。
  state.pinchAccumulated += spanDelta
  if (Math.abs(state.pinchAccumulated) >= VIEW_GESTURE_PINCH_SLOP) {
    emitIntent(state, {
      kind: 'zoom',
      dx: 0,
      dy: 0,
      scale: safeScale(pair.span / Math.max(1, pair.span - spanDelta)),
    })
    return
  }
  if (state.options.canPan && !state.options.canPan(event)) return
  emitIntent(state, {
    kind: 'pan',
    dx: panX * VIEW_GESTURE_PAN_SPEED,
    dy: panY * VIEW_GESTURE_PAN_SPEED,
    scale: 1,
  })
}

function onPointerMove(state: GestureState, event: PointerLike): void {
  if (state.disposed || !state.points.has(event.pointerId)) return
  state.points.set(event.pointerId, event)
  if (state.kind === 'rotate') moveRotate(state, event)
  else if (state.kind === 'pan') movePair(state, event)
}

/** 双指退回单指：重设原点，避免用旧中点算出一段跳变。 */
function downgradeToSinglePointer(state: GestureState): void {
  const [remaining] = [...state.points.values()]
  if (remaining) {
    state.kind = 'rotate'
    state.originX = remaining.clientX
    state.originY = remaining.clientY
  }
  state.originSpan = 0
  state.pinchAccumulated = 0
}

function onPointerEnd(state: GestureState, event: PointerLike): void {
  if (state.disposed) return
  state.points.delete(event.pointerId)
  if (state.points.size === 0) resetGesture(state)
  else if (state.points.size === 1) downgradeToSinglePointer(state)
}

function onWheel(state: GestureState, event: PointerLike): void {
  if (state.disposed) return
  const { isSurface, canStart, claim, begin, end } = state.options
  if (isSurface && !isSurface(event)) return
  if (!canStart(event)) return
  const rawDelta = Number(event.deltaY)
  if (!Number.isFinite(rawDelta) || rawDelta === 0) return
  if (!claim('zoom')) return
  // 触控板捏合会带 ctrlKey，且 delta 更细：给更大的系数，手感才与双指捏合接近。
  const factor = event.ctrlKey ? VIEW_GESTURE_PINCH_WHEEL_ZOOM : VIEW_GESTURE_WHEEL_ZOOM
  event.preventDefault?.()
  // 指数缩放：连续滚动是等比累积，不会在两端突变。
  begin({ kind: 'zoom', dx: 0, dy: 0, scale: safeScale(Math.exp(-rawDelta * factor)) })
  state.lastEmitAt = Date.now()
  end?.('zoom')
}

type SessionGestureEvent = {
  pointerId?: number
  pointerType?: string
  clientX?: number
  clientY?: number
  timeStamp?: number
  button?: number
  deltaY?: number
  deltaMode?: number
  ctrlKey?: boolean
  target?: any
  type?: string
  preventDefault?: () => void
  stopPropagation?: () => void
  stopImmediatePropagation?: () => void
}

type SessionGesturePoint = {
  x: number
  y: number
  time?: number
}

type SessionGestureInput = {
  apply: (point: SessionGesturePoint, factor: number) => unknown
  end: (event?: unknown, swipe?: boolean) => void
}

type InstallViewGesturesSessionOptions = {
  surface: Element
  canStart: () => boolean
  canPan?: () => boolean
  isSurface?: (target: any) => boolean
  claim: (targets: any[]) => void
  begin: (point: SessionGesturePoint) => SessionGestureInput | null
  captureElementBlur?: boolean
}

function sessionPointerPair(points: Map<number, SessionGestureEvent>) {
  const [firstPointer, secondPointer] = points.values()
  if (!firstPointer || !secondPointer) return null
  return {
    x: (Number(firstPointer.clientX) + Number(secondPointer.clientX)) / 2,
    y: (Number(firstPointer.clientY) + Number(secondPointer.clientY)) / 2,
    span: Math.max(
      8,
      Math.hypot(
        Number(secondPointer.clientX) - Number(firstPointer.clientX),
        Number(secondPointer.clientY) - Number(firstPointer.clientY),
      ),
    ),
    time: Math.max(Number(firstPointer.timeStamp) || 0, Number(secondPointer.timeStamp) || 0),
  }
}

/**
 * 视口手势引擎：双指平移/缩放、右键拖拽平移与滚轮缩放。
 * 与上面的意图版不同，这里把连续手势映射到宿主的 `begin(point)` 会话上
 * （`apply(point, zoom)` 直接改相机），供范围编辑器和 3D 舞台共用。
 */
export function installViewGestures({
  surface,
  canStart,
  canPan,
  isSurface,
  claim,
  begin,
  captureElementBlur = true,
}: InstallViewGesturesSessionOptions) {
  const controller = new AbortController()
  const captureOptions: AddEventListenerOptions = {
    capture: true,
    passive: false,
    signal: controller.signal,
  }
  const touchPointers = new Map<number, SessionGestureEvent>()
  const spanHistory: Array<{ span: number; time: number }> = []
  let touchGestureActive = false
  let rightPanState: { id: number; point: SessionGesturePoint; input: SessionGestureInput } | null = null
  let touchInput: SessionGestureInput | null = null
  let touchOriginSpan = 0
  let touchCurrentSpan = 0
  let pendingFrame = 0
  let wheelSession: SessionGestureInput | null = null
  let wheelPoint: SessionGesturePoint | null = null
  let wheelTimer: ReturnType<typeof setTimeout> | undefined
  let suppressedClick = false

  function preventEvent(event: SessionGestureEvent) {
    event.preventDefault?.()
    event.stopPropagation?.()
  }

  function clearWheelTimer() {
    clearTimeout(wheelTimer)
  }

  function endWheelSession(dispatchEvent?: unknown) {
    clearWheelTimer()
    const activeSession = wheelSession
    wheelSession = null
    wheelPoint = null
    activeSession?.end(dispatchEvent)
  }

  function recordSpan(span: number, time: number) {
    if (!Number.isFinite(time)) return
    const lastEntry = spanHistory.at(-1)
    if (lastEntry && (time <= lastEntry.time || Math.abs(span - lastEntry.span) < 1)) return
    if (lastEntry && span > lastEntry.span) spanHistory.length = 0
    while (spanHistory.length && time - spanHistory[0]!.time > 140) spanHistory.shift()
    spanHistory.push({ span, time })
  }

  function isSwipeDismiss(time: number) {
    const firstEntry = spanHistory[0]
    const lastEntry = spanHistory.at(-1)
    if (
      !firstEntry ||
      !lastEntry ||
      firstEntry === lastEntry ||
      !(time >= lastEntry.time && time - lastEntry.time <= 90)
    )
      return false
    const spanDelta = firstEntry.span - lastEntry.span
    return (
      spanDelta >= 28 && spanDelta >= firstEntry.span * 0.18 && spanDelta / (lastEntry.time - firstEntry.time) >= 0.45
    )
  }

  function runFrame() {
    pendingFrame = 0
    if (!canStart()) return
    if (rightPanState) {
      canPan?.() && rightPanState.input.apply(rightPanState.point, 1)
      return
    }
    if (!touchInput || touchPointers.size !== 2) return
    const pair = sessionPointerPair(touchPointers)
    if (!pair) return
    const spanDelta = pair.span - touchOriginSpan
    const nextSpan = touchOriginSpan + Math.sign(spanDelta) * Math.max(0, Math.abs(spanDelta) - 4)
    recordSpan(pair.span, pair.time)
    touchInput.apply(pair, nextSpan / touchCurrentSpan)
    touchCurrentSpan = nextSpan
  }

  function endTouchGesture(dispatchEvent?: unknown, swipeDismiss = false) {
    if (pendingFrame !== 0) cancelAnimationFrame(pendingFrame)
    pendingFrame = 0
    const activeInput = touchInput
    touchInput = null
    spanHistory.length = 0
    activeInput?.end(dispatchEvent, swipeDismiss)
  }

  function endRightPan(dispatchEvent?: unknown) {
    if (!rightPanState) return
    if (pendingFrame !== 0) cancelAnimationFrame(pendingFrame)
    pendingFrame = 0
    const { id, input } = rightPanState
    rightPanState = null
    input.end(dispatchEvent)
    if (surface.hasPointerCapture?.(id)) surface.releasePointerCapture(id)
  }

  function cancelAll(dispatchEvent = false) {
    endRightPan(dispatchEvent)
    endTouchGesture(dispatchEvent)
    endWheelSession(dispatchEvent)
    const capturedPointerIds = touchGestureActive ? [...touchPointers.keys()] : []
    touchPointers.clear()
    touchGestureActive = false
    for (const pointerId of capturedPointerIds)
      if (surface.hasPointerCapture?.(pointerId)) surface.releasePointerCapture(pointerId)
  }

  window.addEventListener(
    'pointerdown',
    ((rawEvent: Event) => {
      const event = rawEvent as unknown as SessionGestureEvent
      if (rightPanState) {
        isSurface?.(event.target) && preventEvent(event)
        return
      }
      if (touchGestureActive) {
        if (event.pointerType !== 'touch') return
      } else {
        suppressedClick = false
        if (wheelSession) endWheelSession(true)
        if (!canStart() || !isSurface?.(event.target)) return
        if (event.pointerType === 'mouse' && event.button === 2 && canPan?.()) {
          const point = { x: Number(event.clientX), y: Number(event.clientY) }
          const input = begin(point)
          if (!input) return
          rightPanState = { id: Number(event.pointerId), point, input }
          claim([event.target])
          surface.setPointerCapture?.(Number(event.pointerId))
          preventEvent(event)
          return
        }
        if (event.pointerType !== 'touch') return
      }
      touchPointers.set(Number(event.pointerId), event)
      if (touchPointers.size < 2 && !touchGestureActive) return
      preventEvent(event)
      if (touchGestureActive) {
        surface.setPointerCapture?.(Number(event.pointerId))
        endTouchGesture(true)
      } else {
        touchGestureActive = true
        suppressedClick = true
        claim([...touchPointers.values()].map((pointer) => pointer.target))
        for (const pointerId of touchPointers.keys()) surface.setPointerCapture?.(pointerId)
        const pair = sessionPointerPair(touchPointers)
        if (!pair) return
        touchOriginSpan = touchCurrentSpan = pair.span
        spanHistory.length = 0
        recordSpan(pair.span, pair.time)
        touchInput = begin(pair)
      }
    }) as EventListener,
    captureOptions,
  )

  window.addEventListener(
    'pointermove',
    ((rawEvent: Event) => {
      const event = rawEvent as unknown as SessionGestureEvent
      const pointerId = Number(event.pointerId)
      if (rightPanState && rightPanState.id === pointerId) {
        preventEvent(event)
        rightPanState.point = { x: Number(event.clientX), y: Number(event.clientY) }
        pendingFrame === 0 && (pendingFrame = requestAnimationFrame(runFrame))
        return
      }
      if (touchPointers.has(pointerId)) {
        touchPointers.set(pointerId, event)
        if (touchGestureActive) {
          preventEvent(event)
          touchInput && pendingFrame === 0 && (pendingFrame = requestAnimationFrame(runFrame))
        }
      }
    }) as EventListener,
    captureOptions,
  )

  function handlePointerEnd(rawEvent: Event) {
    const event = rawEvent as unknown as SessionGestureEvent
    const pointerId = Number(event.pointerId)
    if (rightPanState && rightPanState.id === pointerId) {
      preventEvent(event)
      if (event.type === 'pointerup' && pendingFrame !== 0) {
        cancelAnimationFrame(pendingFrame)
        pendingFrame = 0
        runFrame()
      }
      endRightPan(true)
      return
    }
    if (touchPointers.has(pointerId)) {
      if (touchGestureActive) {
        preventEvent(event)
        if (event.type === 'pointerup' && pendingFrame !== 0) {
          cancelAnimationFrame(pendingFrame)
          pendingFrame = 0
          runFrame()
        }
        const swipeDismiss =
          event.type === 'pointerup' &&
          touchInput !== null &&
          touchPointers.size === 2 &&
          canStart() &&
          isSwipeDismiss(Number(event.timeStamp) || 0)
        endTouchGesture(true, swipeDismiss)
      }
      touchPointers.delete(pointerId)
      if (!touchPointers.size) touchGestureActive = false
    }
  }
  for (const pointerEndType of ['pointerup', 'pointercancel'])
    window.addEventListener(pointerEndType, handlePointerEnd, captureOptions)
  surface.addEventListener(
    'lostpointercapture',
    (lostCaptureEvent: Event) => {
      if (lostCaptureEvent.target === surface) handlePointerEnd(lostCaptureEvent)
    },
    captureOptions,
  )
  surface.addEventListener(
    'contextmenu',
    (contextMenuEvent: Event) => {
      const event = contextMenuEvent as unknown as SessionGestureEvent
      if (event.button === 2 && (rightPanState || (canStart() && canPan?.() && isSurface?.(event.target))))
        preventEvent(event)
    },
    captureOptions,
  )
  window.addEventListener(
    'click',
    ((rawEvent: Event) => {
      const event = rawEvent as unknown as SessionGestureEvent
      if (suppressedClick && (event.pointerType === 'touch' || Number((event as any).detail) > 0)) {
        event.preventDefault?.()
        event.stopImmediatePropagation?.()
      }
    }) as EventListener,
    captureOptions,
  )
  window.addEventListener(
    'wheel',
    ((rawEvent: Event) => {
      const event = rawEvent as unknown as SessionGestureEvent
      if (
        rightPanState ||
        touchGestureActive ||
        !canStart() ||
        !isSurface?.(event.target) ||
        event.ctrlKey ||
        !event.deltaY
      )
        return
      preventEvent(event)
      const point = { x: Number(event.clientX), y: Number(event.clientY) }
      if (!wheelSession || !wheelPoint || wheelPoint.x !== point.x || wheelPoint.y !== point.y) {
        endWheelSession(false)
        wheelSession = begin(point)
        wheelPoint = point
      }
      if (!wheelSession) return
      const deltaUnit =
        event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? Number((surface as any).clientHeight) || 1 : 1
      const clampedDelta = Math.max(-240, Math.min(240, Number(event.deltaY) * deltaUnit))
      wheelSession.apply(point, Math.exp(-clampedDelta * 0.0018))
      clearTimeout(wheelTimer)
      wheelTimer = setTimeout(() => endWheelSession(true), 160)
    }) as EventListener,
    captureOptions,
  )
  window.addEventListener('blur', () => cancelAll(true), { ...captureOptions, capture: captureElementBlur })
  window.addEventListener('resize', () => cancelAll(true), captureOptions)

  return {
    cancel: cancelAll,
    dispose() {
      cancelAll()
      controller.abort()
    },
  }
}

/** 安装手势。 */
export function installIntentViewGestures(options: InstallViewGesturesOptions) {
  const controller = new AbortController()
  const state: GestureState = {
    options,
    minInterval: options.minIntervalMs ?? VIEW_GESTURE_MIN_INTERVAL_MS,
    points: new Map(),
    kind: null,
    claimed: false,
    disposed: false,
    lastEmitAt: 0,
    originX: 0,
    originY: 0,
    originSpan: 0,
    pinchAccumulated: 0,
  }
  const listenerOptions = { capture: true, passive: false, signal: controller.signal } as AddEventListenerOptions

  const bind = (type: string, handler: (state: GestureState, event: PointerLike) => void) => {
    options.surface.addEventListener(
      type,
      ((event: PointerLike) => handler(state, event)) as unknown as EventListener,
      listenerOptions,
    )
  }
  bind('pointerdown', onPointerDown)
  bind('pointermove', onPointerMove)
  bind('pointerup', onPointerEnd)
  bind('pointercancel', onPointerEnd)
  bind('wheel', onWheel)

  return {
    /** 是否正在手势中（宿主据此暂停点击路径 / 惯性旋转）。 */
    active: () => state.claimed,
    /** 当前手势类型（无手势时为 ``null``）。 */
    kind: () => state.kind,
    /** 解绑全部监听（换楼层 / 关闭舞台时调用）。 */
    dispose: () => {
      state.disposed = true
      resetGesture(state)
      controller.abort()
    },
  }
}
