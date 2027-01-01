/** 灯光组合面板 v2（上游 `light-combination-panel.js` 移植）：整组开关/亮度/色温统一调节、长按进入单灯卡片、2/3 列成员网格、并发队列与失败计数。 */

import { createStageLightCard, lampColor, lightHeading, lightSlider, paintLamp } from './light-card'
export { createStageLightCard }

/** 成员按钮里的灯泡图标（上游 `Fd`）。 */
export const lightCombinationBulbIcon =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><path d="M8 15c0-2-3-3-3-7a7 7 0 0 1 14 0c0 4-3 5-3 7l-1 3H9l-1-3Z"/><path d="M9 21h6M9 15h6"/></svg>'

interface QueuedLightControl {
  item: any
  power?: boolean
  values?: Record<string, number>
}

interface CombinationSlider {
  root: HTMLElement
  input: HTMLInputElement
  value: HTMLOutputElement
  syncProgress?: () => void
  paint: (entries: MemberEntry[]) => boolean
}

interface MemberEntry {
  item: any
  state: any
}

interface CombinationRangeInfo {
  min: number
  max: number
  suffix: string
  targets: MemberEntry[]
  value: number
  text: string
  field: 'kelvin' | 'brightness'
  convert: (value: number, state: any) => number
}

interface CombinationPanelOptions {
  panel: HTMLElement
  element: (tag: string, className?: string, text?: string) => HTMLElement
  root?: HTMLElement
  makeCard: (slotElement: HTMLElement, getItem: () => any, onControl: (service: string, value: unknown) => void) => any
  lightPanelState: (item: any) => any
  /** 第四个参数 `queued`：批量队列下发时跳过逐条 3D 预览刷新。 */
  control: (service: string, value: any, item: any, queued?: boolean) => void
  pending: Map<string, { entityId?: string; next?: any }>
  enabled: () => boolean
  markerHold: {
    start: (event: PointerEvent, seconds: number, fire: () => void) => void
    cancelPointer: (event: Event) => void
    cancel: () => void
  }
  bulb: string
  refresh: () => void
  preview: () => void
  discardQueuedLightControl: (pendingEntry: any, field?: string) => void
}

function combinationRange(
  field: 'temperature' | 'brightness',
  entries: MemberEntry[],
  adjustTurnsOn?: boolean,
): CombinationRangeInfo | null {
  const isTemperature = field === 'temperature',
    supported = entries.filter(({ state }) => (isTemperature ? state.temperatureSupported : state.brightnessSupported))
  if (!supported.length) return null
  const first = supported[0].state,
    sharedBounds =
      isTemperature &&
      supported.every(({ state }) => state.minimum === first.minimum && state.maximum === first.maximum),
    activeTargets = supported.filter(({ state }) => state.available && (state.on || adjustTurnsOn)),
    values: number[] = []
  for (const { state } of activeTargets)
    if (state.on) {
      if (!isTemperature && Number.isFinite(state.brightness)) values.push(state.brightness)
      if (isTemperature && Number.isFinite(state.kelvin) && (!state.colorMode || state.colorMode === 'color_temp'))
        values.push(
          sharedBounds
            ? state.kelvin
            : Math.max(
                0,
                Math.min(
                  100,
                  Math.round(((state.kelvin - state.minimum) * 100) / Math.max(1, state.maximum - state.minimum)),
                ),
              ),
        )
    }
  const min = sharedBounds ? first.minimum : isTemperature ? 0 : 1,
    max = sharedBounds ? first.maximum : 100,
    suffix = sharedBounds ? ' K' : '%',
    lowest = Math.min(...values),
    highest = Math.max(...values)
  return {
    min,
    max,
    suffix,
    targets: activeTargets,
    value: values.length ? Math.round((lowest + highest) / 2) : min,
    text: values.length ? (lowest === highest ? lowest : `${lowest}～${highest}`) + suffix : '—',
    field: isTemperature ? 'kelvin' : 'brightness',
    convert: (value, state) =>
      isTemperature && !sharedBounds
        ? Math.round(state.minimum + ((state.maximum - state.minimum) * value) / 100)
        : value,
  }
}

export function createCombinationPanel({
  panel,
  element: create,
  root: rootElement,
  makeCard,
  lightPanelState,
  control,
  pending,
  enabled,
  markerHold,
  bulb,
  refresh,
  preview,
  discardQueuedLightControl,
}: CombinationPanelOptions) {
  const root = rootElement || create('div', 'i3d-combination'),
    queued = new Map<string, QueuedLightControl>(),
    failures = new Map<string, string>()
  let activeCombination: any = null,
    mainState: any = null,
    detailCard: any = null,
    rangeDraft: {
      row: CombinationSlider
      range: CombinationRangeInfo
      draft: Map<string, Record<string, number>>
    } | null = null,
    naturalHeight = 0,
    availableHeight = 400
  root.hidden = true

  const ready = () => activeCombination && enabled()

  const memberEntries = (): MemberEntry[] =>
    activeCombination.memberItems.map((item: any) => {
      const state = lightPanelState(item),
        pendingValue = queued.get(item.entityId)
      return {
        item,
        state:
          pendingValue && state.available
            ? Object.assign(state, pendingValue.values, { on: pendingValue.power !== false })
            : state,
      }
    })

  /** 队列泵：最多 4 条并发；同实体已在途时保留到下一次 resume。 */
  function flushQueue() {
    if (!ready()) {
      queued.clear()
      return
    }
    const pendingEntities = new Set([...pending.values()].map((entry) => entry.entityId))
    for (const [entityId, pendingControl] of queued) {
      if (pending.size >= 4) break
      if (pendingEntities.has(entityId)) continue
      queued.delete(entityId)
      const { item, values } = pendingControl,
        currentState = lightPanelState(item)
      if (!currentState.available) continue
      if (
        values &&
        (currentState.on || activeCombination.adjustTurnsOn || pendingControl.power) &&
        (currentState.brightnessSupported || delete values.brightness,
        currentState.temperatureSupported || delete values.kelvin,
        Object.keys(values).length)
      ) {
        control('adjustment', values, item, true)
        continue
      }
      if (pendingControl.power !== undefined) control('power', pendingControl.power, item, true)
    }
  }

  function discardQueued(entityId: string, field?: string) {
    const pendingCommand = [...pending.values()].find((entry) => entry.entityId === entityId)
    if (pendingCommand?.next) discardQueuedLightControl(pendingCommand, field)
  }

  function toggleGroup(forceOn?: boolean) {
    cancelInput()
    const availableEntries = memberEntries().filter((entry) => entry.state.available),
      turnOn = forceOn || !availableEntries.some((entry) => entry.state.on)
    for (const { item, state } of availableEntries) {
      if (turnOn && state.on) continue
      discardQueued(item.entityId)
      queued.set(item.entityId, { item, power: turnOn })
    }
    flushQueue()
    refresh()
  }

  function bindHoldActivation(button: HTMLElement, onClick: () => void, onHold: () => void) {
    const canStart = () =>
      ready() && !detailCard && !(button as HTMLButtonElement).disabled && mainState.main.contains(button)
    button.addEventListener('pointerdown', (event) => {
      if (canStart())
        markerHold.start(event, 0.5, () => {
          if (canStart()) onHold()
        })
    })
    button.addEventListener('pointerleave', markerHold.cancelPointer)
    button.addEventListener('click', () => {
      if (canStart()) onClick()
    })
    button.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && event.shiftKey && canStart()) {
        event.preventDefault()
        if (!event.repeat) onHold()
      }
    })
    button.setAttribute('aria-keyshortcuts', 'Shift+Enter')
  }

  function controlMember(item: any, service: string, value: unknown) {
    if (!ready() || !lightPanelState(item).available) return
    cancelInput()
    queued.delete(item.entityId)
    control(service, value, item)
  }

  function openMemberCard(index: number) {
    cancelInput()
    const host = create('div', 'i3d-combination-card'),
      backButton = create('button', 'i3d-combination-back', '‹') as HTMLButtonElement
    backButton.type = 'button'
    backButton.setAttribute('aria-label', '返回灯组')
    backButton.title = '返回灯组'
    const getItem = () => (detailCard?.host === host ? activeCombination.memberItems[index] : undefined),
      card = makeCard(host, getItem, (service: string, value: unknown) => {
        const item = getItem()
        if (item) controlMember(item, service, value)
      })
    detailCard = { host, card, index }
    card.heading.insertBefore(backButton, card.heading.children[0])
    host.append(card.heading, card.controls, card.error)
    mainState.main.hidden = true
    root.append(host)
    backButton.addEventListener('click', () => {
      if (!getItem()) return
      closeMemberCard()
      update(activeCombination)
      mainState.buttons[index].button.focus({ preventScroll: true })
    })
    update(activeCombination)
    backButton.focus({ preventScroll: true })
  }

  function closeMemberCard() {
    if (!detailCard) return
    const { card, host } = detailCard,
      hadInput = card.cancelInput()
    detailCard = null
    card.dispose()
    host.remove()
    mainState.main.hidden = false
    if (hadInput) preview()
  }

  function buildMain(combination: any) {
    cancelBatchState()
    activeCombination = combination
    const main = create('div', 'i3d-combination-main'),
      { heading, title, status, power } = lightHeading(create),
      controls = create('div', 'i3d-light-controls'),
      grid = create('div', 'i3d-light-presets i3d-combination-grid')
    grid.setAttribute('role', 'group')
    grid.setAttribute('aria-label', '点按开关，长按单独调节')
    bindHoldActivation(
      power,
      () => toggleGroup(false),
      () => toggleGroup(true),
    )
    power.title = '点击开关整组，长按全部开启'
    const sliders: CombinationSlider[] = [
      buildCombinationSlider(controls, '色温', 'temperature'),
      buildCombinationSlider(controls, '亮度', 'brightness'),
    ]
    controls.append(grid)
    main.append(heading, controls)
    root.append(main)
    root.hidden = false
    grid.style.setProperty(
      '--i3d-columns',
      combination.memberItems.length === 2 || combination.memberItems.length === 4 ? '2' : '3',
    )
    grid.classList.toggle('two-rows', combination.memberItems.length > 3)
    const buttons = combination.memberItems.map((_: any, index: number) => {
      const button = create('button', 'i3d-light-preset i3d-combination-member') as HTMLButtonElement
      button.type = 'button'
      const icon = create('span'),
        label = create('strong')
      icon.innerHTML = bulb
      button.append(icon, label)
      grid.append(button)
      bindHoldActivation(
        button,
        () => {
          const memberItem = activeCombination.memberItems[index]
          controlMember(memberItem, 'power', !memberEntries()[index].state.on)
        },
        () => openMemberCard(index),
      )
      return { button, icon, label }
    })
    mainState = { main, title, status, power, controls, sliders, buttons }
  }

  function cancelInput() {
    const detailInput = detailCard?.card.cancelInput()
    if (!detailInput && !rangeDraft) return
    rangeDraft = null
    preview()
    if (activeCombination) update(activeCombination)
  }

  function buildCombinationSlider(
    container: HTMLElement,
    label: string,
    field: 'temperature' | 'brightness',
  ): CombinationSlider {
    const slider = lightSlider(create, label, field, '0', '100'),
      { input } = slider
    input.step = '1'
    input.addEventListener('input', () => {
      if (!ready() || mainState.controls !== container || detailCard || input.disabled) return
      if (rangeDraft && rangeDraft.row !== currentSlider) return
      if (!rangeDraft) {
        const range = combinationRange(field, memberEntries(), activeCombination.adjustTurnsOn)
        if (!range?.targets.length) return
        rangeDraft = { row: currentSlider, range, draft: new Map() }
      }
      const { range, draft } = rangeDraft,
        nextValue = Number(input.value)
      for (const { item, state } of range.targets) {
        const converted = range.convert(nextValue, state)
        draft.set(item.entityId, { [range.field]: converted })
      }
      slider.value.value = nextValue + range.suffix
      slider.syncProgress?.()
      preview()
    })
    const commitSlider = () => {
      if (rangeDraft?.row !== currentSlider || !ready() || detailCard) return
      const { range, draft } = rangeDraft
      rangeDraft = null
      for (const { item } of range.targets) {
        const pendingValue = queued.get(item.entityId),
          state = lightPanelState(item)
        if (
          !state.available ||
          (!state.on && !activeCombination.adjustTurnsOn && !pendingValue?.power) ||
          (field === 'temperature' ? !state.temperatureSupported : !state.brightnessSupported)
        )
          continue
        discardQueued(item.entityId, range.field)
        const values = { ...pendingValue?.values, ...draft.get(item.entityId) }
        queued.set(item.entityId, {
          item,
          power: pendingValue?.power === true ? true : undefined,
          values,
        })
      }
      flushQueue()
      refresh()
    }
    input.addEventListener('change', commitSlider)
    input.addEventListener('pointerup', commitSlider)
    input.addEventListener('pointercancel', () => {
      if (rangeDraft?.row === currentSlider) cancelInput()
    })
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && rangeDraft?.row === currentSlider) cancelInput()
    })
    const currentSlider = {
      ...slider,
      paint(entries: MemberEntry[]) {
        if (rangeDraft?.row === currentSlider) return true
        const range = combinationRange(field, entries, activeCombination.adjustTurnsOn)
        slider.root.hidden = !range
        input.disabled = !ready() || !range?.targets.length
        if (!range) return false
        input.min = String(range.min)
        input.max = String(range.max)
        if (Number(input.value) !== range.value) input.value = String(range.value)
        slider.value.value = range.text
        slider.root.classList.toggle('is-wide-value', range.text.length > 8)
        slider.syncProgress?.()
        return true
      },
    }
    container.append(slider.root)
    return currentSlider
  }

  function updateMain() {
    const { title, status, power, controls, sliders, buttons } = mainState,
      entries = memberEntries(),
      availableEntries = entries.filter((entry) => entry.state.available),
      onEntries = availableEntries.filter((entry) => entry.state.on)
    title.textContent = activeCombination.label || '灯光组合'
    title.title = title.textContent
    const unavailableCount = entries.length - availableEntries.length
    status.textContent =
      `${onEntries.length}/${entries.length}` +
      (unavailableCount || failures.size ? '亮' : ' 盏开启') +
      (unavailableCount ? ` · ${unavailableCount}不可用` : '') +
      (failures.size ? ` · ${failures.size}失败` : '')
    status.title = [...failures.values()].join('、')
    status.classList.toggle('is-on', !!onEntries.length)
    power.disabled = !enabled() || !availableEntries.length
    paintLamp(
      power,
      { ...availableEntries[0]?.state, on: !!onEntries.length, available: !!availableEntries.length },
      title.textContent,
    )
    for (const [index, { item, state }] of entries.entries()) {
      const { icon, button, label } = buttons[index],
        failure = failures.get(item.entityId),
        memberName = item.label || state.name || '灯光'
      label.textContent = memberName
      button.title = memberName + ' · ' + (failure || (state.available ? '长按单独调节' : '不可用'))
      button.disabled = !state.available || !enabled()
      button.classList.toggle('is-active', state.available && state.on)
      button.classList.toggle('has-failure', !!failure)
      button.setAttribute('aria-label', memberName + (state.available ? '，长按单独调节' : '不可用'))
      button.setAttribute('aria-pressed', String(state.on))
      icon.style.color =
        state.on && state.colorSupported && state.colorHs && !['color_temp', 'white'].includes(state.colorMode)
          ? lampColor(state)
          : ''
    }
    const visibleSliderCount = sliders.filter((slider: CombinationSlider) => slider.paint(entries)).length
    controls.style.setProperty('--i3d-light-control-rows', 'minmax(0,1fr) '.repeat(visibleSliderCount) + 'auto')
    naturalHeight = 240 + visibleSliderCount * 80 + (visibleSliderCount < 2 && entries.length > 3 ? 20 : 0)
  }

  function measure(nextAvailableHeight = availableHeight) {
    availableHeight = nextAvailableHeight
    if (!activeCombination) return
    const compact = availableHeight < naturalHeight,
      short = compact && availableHeight < 300
    root.classList.toggle('is-compact', compact)
    root.classList.toggle('is-short', short)
    const innerScale = Math.min(
      1,
      availableHeight / (short ? (detailCard ? 262 : 206) : compact ? 300 : Math.max(1, naturalHeight)),
    )
    root.style.setProperty('--i3d-inner-scale', String(innerScale))
    panel.style.setProperty('--i3d-combination-height', Math.min(naturalHeight, availableHeight) + 'px')
  }

  function update(combination: any) {
    if (activeCombination !== combination) {
      const sameIdentity =
        activeCombination?.id === combination.id &&
        activeCombination.memberItems.length === combination.memberItems.length &&
        activeCombination.memberItems.every(
          (member: any, index: number) =>
            member.id === combination.memberItems[index].id &&
            member.entityId === combination.memberItems[index].entityId,
        )
      if (sameIdentity) activeCombination = combination
      else buildMain(combination)
    }
    if (!ready()) cancelBatchState()
    if (detailCard) {
      const { card, index } = detailCard
      card.error.textContent = failures.get(activeCombination.memberItems[index].entityId) || ''
      naturalHeight = card.update() + (card.error.textContent ? 40 : 0)
    } else updateMain()
    measure()
  }

  function cancelBatchState() {
    if (!activeCombination) return
    markerHold.cancel()
    queued.clear()
    cancelInput()
    detailCard?.card.colorPicker?.cancel()
  }

  function clear() {
    if (!activeCombination) return
    markerHold.cancel()
    const hadDraft = !!rangeDraft
    activeCombination = rangeDraft = null
    queued.clear()
    failures.clear()
    closeMemberCard()
    mainState?.main.remove()
    mainState = null
    root.hidden = true
    if (hadDraft) preview()
  }

  return {
    root,
    clear,
    resume: flushQueue,
    measure,
    update,
    cancelBatch: cancelBatchState,
    cancelInput,
    restore() {
      if (activeCombination && ready()) update(activeCombination)
    },
    draft(entityId: string) {
      return rangeDraft?.draft.get(entityId)
    },
    feedback(entityId: string, errorText: string, clearQueued = false) {
      if (!activeCombination?.memberItems.some((item: any) => item.entityId === entityId)) return false
      if (clearQueued) queued.delete(entityId)
      if (errorText) failures.set(entityId, errorText)
      else failures.delete(entityId)
      return true
    },
    dispose() {
      clear()
      root.remove()
    },
  }
}
