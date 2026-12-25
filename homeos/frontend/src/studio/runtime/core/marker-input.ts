export function mountMarkerHeightControls(
  binding: any,
  options: {
    model: boolean
    anchor: number
    container: any
    grid: any
    createElement: (tag: string, className?: string, text?: string) => any
    createNumber: (
      grid: any,
      title: string,
      value: number,
      min: number,
      max: number,
      onChange: (value: number) => void,
    ) => void
    refresh: () => void
    min?: number
    max?: number
    label?: string
  },
) {
  markerHeightControls(binding, {
    model: options.model,
    anchor: options.anchor,
    min: options.min,
    max: options.max,
    label: options.label,
    choose: (title, choices, value, onChange) => {
      const row = options.createElement('label', 'i3d-select-row')
      row.append(title)
      const select = options.createElement('select')
      for (const [optionValue, optionLabel] of choices) {
        const option = options.createElement('option', '', optionLabel)
        option.value = optionValue
        select.append(option)
      }
      select.value = value
      select.addEventListener('change', () => onChange(select.value))
      row.append(select)
      options.container.append(row)
    },
    number: (title, value, min, max, onChange) => options.createNumber(options.grid, title, value, min, max, onChange),
    refresh: options.refresh,
  })
}

export function markerHeightControls(
  binding: any,
  {
    model,
    anchor,
    choose,
    number,
    refresh,
    min = -6,
    max = 20,
    label = '高度（米）',
  }: {
    model: boolean
    anchor: number
    choose: (title: string, options: Array<[string, string]>, value: string, onChange: (value: string) => void) => void
    number: (title: string, value: number, min: number, max: number, onChange: (value: number) => void) => void
    refresh: () => void
    min?: number
    max?: number
    label?: string
  },
) {
  const followModel = model && !Number.isFinite(binding.height)
  model
    ? choose(
        '高度基准',
        [
          ['model', '跟随模型'],
          ['manual', '指定高度'],
        ],
        followModel ? 'model' : 'manual',
        (value) => {
          value === 'model'
            ? delete binding.height
            : (binding.height = Math.min(max, Math.max(min, Number((anchor + (binding.heightOffset ?? 0)).toFixed(2)))))
          delete binding.heightOffset
          refresh()
        },
      )
    : choose(
        '高度基准',
        [
          ['floor', '跟随地面'],
          ['fixed', '楼层零点'],
        ],
        binding.followFloor ? 'floor' : 'fixed',
        (value) => {
          binding.followFloor = value === 'floor'
          refresh()
        },
      )
  const field = followModel ? 'heightOffset' : 'height'
  number(followModel ? '高度偏移（米）' : label, binding[field] ?? (followModel ? 0 : anchor), min, max, (value) => {
    binding[field] = value
  })
}

export function nearestMarkerTarget(markers: any, pointerX: any, pointerY: any) {
  let nearestId: any = null,
    bestDistance = Infinity,
    bestTieBreak = Infinity
  for (const { id: markerId, rect: rect, width: width, height: height } of markers) {
    if (pointerX < rect.left || pointerX > rect.right || pointerY < rect.top || pointerY > rect.bottom) continue
    const offsetX = Math.abs(pointerX - (rect.left + rect.right) / 2),
      offsetY = Math.abs(pointerY - (rect.top + rect.bottom) / 2),
      edgeDistance = Math.max(0, offsetX - width / 2) ** 2 + Math.max(0, offsetY - height / 2) ** 2,
      centerDistance = offsetX * offsetX + offsetY * offsetY
    ;(edgeDistance < bestDistance || (edgeDistance === bestDistance && centerDistance < bestTieBreak)) &&
      ((nearestId = markerId), (bestDistance = edgeDistance), (bestTieBreak = centerDistance))
  }
  return nearestId
}
export function createMarkerTouch(resolveId: any) {
  let activeTouch: any = null
  return {
    down(downEvent: any) {
      if (downEvent.pointerType !== 'touch') {
        activeTouch = null
        return
      }
      if ((activeTouch && !activeTouch.ended) || downEvent.isPrimary === false) {
        activeTouch && (activeTouch.cancelled = true)
        return
      }
      activeTouch = {
        pointerId: downEvent.pointerId,
        x: downEvent.clientX,
        y: downEvent.clientY,
        id: resolveId(downEvent),
      }
    },
    move(moveEvent: any) {
      activeTouch?.pointerId === moveEvent.pointerId &&
        Math.hypot(moveEvent.clientX - activeTouch.x, moveEvent.clientY - activeTouch.y) >= 8 &&
        (activeTouch.cancelled = true)
    },
    up(upEvent: any) {
      activeTouch?.pointerId === upEvent.pointerId &&
        (Math.hypot(upEvent.clientX - activeTouch.x, upEvent.clientY - activeTouch.y) >= 8 &&
          (activeTouch.cancelled = true),
        (activeTouch.ended = true))
    },
    cancel() {
      activeTouch && ((activeTouch.cancelled = true), (activeTouch.ended = true))
    },
    target(targetEvent: any, fallbackTarget: any) {
      if (targetEvent.detail === 0 || !activeTouch) return fallbackTarget
      const touchedId = activeTouch.cancelled ? null : activeTouch.id
      return ((activeTouch = null), touchedId)
    },
  }
}

/** 指针事件里真正用到的字段（`PointerEvent` 结构上满足）。 */
type PointerLike = {
  pointerId: number
  clientX: number
  clientY: number
  pointerType?: string
  isPrimary?: boolean
  button?: number
}
/** `click` 里用到的字段：`PointerEvent` 有 `pointerId`，`MouseEvent` 没有。 */
type ClickLike = {
  detail?: number
  pointerId?: number
  preventDefault: () => void
  stopImmediatePropagation: () => void
}
type HoldState = {
  pointerId: number
  x: number
  y: number
  slop: number
  consumeClick: boolean
  timer: ReturnType<typeof setTimeout> | null
}
/** 按住状态机：只管「何时开始计、何时算取消」，不碰 DOM 监听。 */
function createHoldCore() {
  let current: HoldState | null = null
  const clear = () => {
    current?.timer && clearTimeout(current.timer)
    current = null
  }
  /** 取消计时但**保留** `consumeClick`：后面那次 click 仍要被吞掉。 */
  const consume = () => {
    if (!current) return
    if (current.timer) clearTimeout(current.timer)
    current.consumeClick = true
  }
  return {
    get current() {
      return current
    },
    clear,
    consume,
    consumePointer(event: Event) {
      const pointerEvent = event as unknown as PointerLike
      if (current?.pointerId === pointerEvent.pointerId) consume()
    },
    trackMove(pointerEvent: PointerLike) {
      if (!current || current.pointerId !== pointerEvent.pointerId) return
      if (Math.hypot(pointerEvent.clientX - current.x, pointerEvent.clientY - current.y) < current.slop) return
      consume()
    },
    /** 起一次计时；`fire` 在按住 `seconds` 秒后触发一次。 */
    begin(startEvent: PointerLike, seconds: number, fire: () => void) {
      if (startEvent.button !== 0 || startEvent.isPrimary === false) return
      clear()
      const hold: HoldState = {
        pointerId: startEvent.pointerId,
        x: startEvent.clientX,
        y: startEvent.clientY,
        slop: startEvent.pointerType === 'touch' ? 8 : 5,
        consumeClick: false,
        timer: null,
      }
      hold.timer = setTimeout(
        () => {
          hold.consumeClick = true
          fire()
        },
        Math.round(seconds * 1000),
      )
      current = hold
    },
  }
}
/** 监听挂在宿主捕获阶段：先于标记自己的 `click`，才能在长按命中时把那一下点击吞掉。 */
function bindHoldListeners(
  host: EventTarget,
  core: ReturnType<typeof createHoldCore>,
  options: AddEventListenerOptions,
) {
  host.addEventListener(
    'pointerdown',
    (event: Event) => {
      const downEvent = event as unknown as PointerLike
      if (downEvent.isPrimary === false) core.consume()
      else core.clear()
    },
    options,
  )
  host.addEventListener('pointermove', (event: Event) => core.trackMove(event as unknown as PointerLike), options)
  host.addEventListener(
    'pointerup',
    (event: Event) => {
      const upEvent = event as unknown as PointerLike
      if (!core.current || core.current.pointerId !== upEvent.pointerId) return
      core.trackMove(upEvent)
      // 已经吞过点击就保留状态，等 `click` 把它收掉；否则这次只是一次短按。
      if (!core.current.consumeClick) core.clear()
    },
    options,
  )
  host.addEventListener('pointercancel', (event: Event) => core.consumePointer(event), options)
  host.addEventListener(
    'click',
    (event: Event) => {
      const clickEvent = event as unknown as ClickLike
      if (!core.current?.consumeClick || !clickEvent.detail) return
      if ((clickEvent.pointerId ?? 0) > 0 && clickEvent.pointerId !== core.current.pointerId) return
      core.clear()
      clickEvent.preventDefault()
      clickEvent.stopImmediatePropagation()
    },
    options,
  )
}

/** 标记「按住不放」计时（`createMarkerHold`）。 */
export function createMarkerHold(holdHost: EventTarget) {
  const controller = new AbortController()
  const core = createHoldCore()
  bindHoldListeners(holdHost, core, { capture: true, signal: controller.signal })
  return {
    start: core.begin,
    cancel: core.consume,
    cancelPointer: core.consumePointer,
    dispose() {
      core.clear()
      controller.abort()
    },
  }
}
