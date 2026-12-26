/** 灯光同层组合（上游 `light-combinations.js` 与 `light-card.js` 组合面板部分）。面板：`createCombinationPanel` 提供整组开关、单灯分页/滑动/滚轮/键盘、失败计数与最多 4 个并发请求的批量队列。 */

import type { LightCombinationConfig, LightCombinationEntry } from './interaction3d-contracts'

export interface LightEntryLike {
  id: string
  floorId?: string
  entityId?: string
  label?: string
  icon?: string
  x?: number
  y?: number
  height?: number
  size?: number
  iconSize?: number
  hitSize?: number
  clickAction?: string
  [key: string]: unknown
}

/** 校验后的组合：成员同层、互不重复且只归属一个组合。 */
export function lightEntries<Item extends LightEntryLike>({
  lights = [],
  lightCombinations = [],
}: {
  lights?: Item[]
  lightCombinations?: LightCombinationConfig[]
}): Array<Item | LightCombinationEntry<Item>> {
  if (!lightCombinations.length) return lights
  const byId = new Map(lights.map((light) => [light.id, light]))
  const claimedMemberIds = new Set<string>()
  const result = new Map<string, LightCombinationEntry<Item>>()
  for (const combination of lightCombinations) {
    const memberIds = combination?.memberIds
    if (
      !combination?.id ||
      byId.has(combination.id) ||
      result.has(combination.id) ||
      !Array.isArray(memberIds) ||
      memberIds.length < 2 ||
      new Set(memberIds).size !== memberIds.length ||
      memberIds.some(
        (memberId) =>
          claimedMemberIds.has(memberId) || !byId.has(memberId) || byId.get(memberId)!.floorId !== combination.floorId,
      )
    )
      continue
    memberIds.forEach((memberId) => claimedMemberIds.add(memberId))
    result.set(combination.id, {
      ...combination,
      isLightCombination: true,
      memberItems: memberIds.map((memberId) => byId.get(memberId)!),
    })
  }
  return [...result.values(), ...lights.filter((light) => !claimedMemberIds.has(light.id))]
}

/** 灯光组合 id 前缀 + 唯一后缀。 */
export function lightCombinationId(suffix: string): string {
  return `light-combo:${suffix}`
}

/** 以第一盏灯的位置/外观为台账，创建同层灯光组合配置。 */
export function createLightCombination(
  light: LightEntryLike,
  otherMemberIds: string[],
  idSuffix: string,
): LightCombinationConfig {
  const { floorId, x, y, height, size = 44, iconSize = 26 } = light
  return {
    id: lightCombinationId(idSuffix),
    label: '灯光组合',
    floorId,
    memberIds: [light.id, ...otherMemberIds],
    x,
    y,
    height,
    size,
    iconSize,
    hitSize: light.hitSize ?? Math.max(44, size),
    icon: light.icon || 'mdi:lightbulb',
    clickAction: 'focus',
  }
}

/** 解散时移除某成员（或直接解散）；成员剩余 >=2 则保留组合，否则删除整个组合并返回首个剩余灯 id。 */
export function ungroupLight(
  properties: { lightCombinations?: LightCombinationConfig[] },
  combination: LightCombinationConfig,
  removedLightId?: string,
): string {
  const remaining = combination.memberIds.filter((memberId) => memberId !== removedLightId)
  if (removedLightId && remaining.length >= 2) {
    combination.memberIds = remaining
    return combination.id
  }
  properties.lightCombinations = (properties.lightCombinations || []).filter((candidate) => candidate !== combination)
  if (!properties.lightCombinations.length) delete properties.lightCombinations
  return remaining[0] || ''
}

/** 为组合列表绑定纵向滑动 / 滚轮 / 键盘翻页。返回手势重置函数（带 dispose）。 */
export function attachCombinationPagerGesture(
  listElement: HTMLElement,
  onTurnPage: (direction: number) => void,
): (() => void) & { dispose: () => void } {
  type PointerState = { id: number; x?: number; y?: number; control?: boolean; captured?: boolean } | null
  let pointerState: PointerState = null
  let lastWheelTimestamp = -Infinity
  let wheelDelta = 0
  let wheelConsumed = false
  const reset = () => {
    pointerState = null
    lastWheelTimestamp = -Infinity
    wheelDelta = 0
    wheelConsumed = false
  }

  const onPointerDown = (event: PointerEvent) => {
    if (event.isPrimary === false || event.button !== 0) {
      pointerState = null
      return
    }
    if ((event.target as Element | null)?.closest?.('input, .i3d-color-picker, .i3d-light-mode')) {
      pointerState = { id: event.pointerId, control: true }
      return
    }
    pointerState = { id: event.pointerId, x: event.clientX, y: event.clientY }
  }
  const onPointerMove = (event: PointerEvent) => {
    if (!pointerState || pointerState.id !== event.pointerId || pointerState.control || pointerState.captured) return
    if (event.buttons === 0) {
      pointerState = null
      return
    }
    const deltaY = Math.abs(event.clientY - (pointerState.y || 0))
    if (deltaY > 9 && deltaY > Math.abs(event.clientX - (pointerState.x || 0))) {
      listElement.setPointerCapture(event.pointerId)
      pointerState.captured = true
    }
  }
  const onPointerUp = (event: PointerEvent) => {
    if (!pointerState || pointerState.id !== event.pointerId) return
    if (pointerState.control) {
      pointerState = null
      return
    }
    const deltaX = event.clientX - (pointerState.x || 0)
    const deltaY = event.clientY - (pointerState.y || 0)
    pointerState = null
    if (Math.abs(deltaY) >= 28 && Math.abs(deltaY) > Math.abs(deltaX) * 1.2) {
      event.preventDefault()
      onTurnPage(deltaY < 0 ? 1 : -1)
    }
  }
  const cancelPointer = (event: PointerEvent) => {
    if (pointerState?.id === event.pointerId) pointerState = null
  }
  const onLostCapture = (event: PointerEvent) => {
    if (event.target === listElement) cancelPointer(event)
  }
  const onWheel = (event: WheelEvent) => {
    if (event.ctrlKey || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return
    event.preventDefault()
    if (event.timeStamp - lastWheelTimestamp > 180) {
      wheelDelta = 0
      wheelConsumed = false
    }
    lastWheelTimestamp = event.timeStamp
    if (wheelConsumed || pointerState) return
    wheelDelta += event.deltaY * (event.deltaMode ? 24 : 1)
    if (Math.abs(wheelDelta) >= 18) {
      wheelConsumed = true
      onTurnPage(Math.sign(wheelDelta))
    }
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.target !== listElement) return
    if (!['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'].includes(event.key)) return
    event.preventDefault()
    if (!event.repeat) onTurnPage(event.key.endsWith('Down') ? 1 : -1)
  }

  listElement.addEventListener('pointerdown', onPointerDown)
  listElement.addEventListener('pointermove', onPointerMove)
  listElement.addEventListener('pointerup', onPointerUp)
  listElement.addEventListener('pointercancel', cancelPointer)
  listElement.addEventListener('lostpointercapture', onLostCapture)
  listElement.addEventListener('wheel', onWheel, { passive: false })
  listElement.addEventListener('keydown', onKeyDown)
  const resetGesture = reset as (() => void) & { dispose: () => void }
  resetGesture.dispose = () => {
    reset()
    listElement.removeEventListener('pointerdown', onPointerDown)
    listElement.removeEventListener('pointermove', onPointerMove)
    listElement.removeEventListener('pointerup', onPointerUp)
    listElement.removeEventListener('pointercancel', cancelPointer)
    listElement.removeEventListener('lostpointercapture', onLostCapture)
    listElement.removeEventListener('wheel', onWheel)
    listElement.removeEventListener('keydown', onKeyDown)
  }
  return resetGesture
}

export interface CombinationLightCard {
  heading: HTMLElement
  controls: HTMLElement
  error: HTMLElement
  update: () => number
  lightMode: { close: () => void }
  colorPicker: { cancel: () => void; refreshPosition: () => void }
  dispose: () => void
}

export interface CombinationPanelOptions<Item extends LightEntryLike> {
  makeElement: (tag: string, className?: string, text?: string) => HTMLElement
  makeCard: (
    slotElement: HTMLElement,
    getItem: () => Item | undefined,
    onControl: (serviceName: string, serviceValue: unknown) => void,
  ) => CombinationLightCard
  lightPanelState: (item: Item) => any
  control: (serviceName: string, serviceValue: unknown, item: Item) => void
  pending: Map<string, { entityId?: string }>
  enabled: () => boolean
}

/** 组合灯光面板：整组全开/全关 + 单灯分页。单灯卡片复用 `makeCard`（舞台侧传入普通灯光卡工厂），只渲染当前页与相邻页两张，滑动/滚轮/键盘翻页时释放非相邻页。 */
export function createCombinationPanel<Item extends LightEntryLike>({
  makeElement: create,
  makeCard,
  lightPanelState,
  control,
  pending,
  enabled,
}: CombinationPanelOptions<Item>) {
  const root = create('div', 'i3d-combination')
  const bar = create('div', 'i3d-combination-bar')
  const title = create('strong')
  const summary = create('small')
  summary.classList.add('i3d-value')
  summary.dataset.kind = 'state'
  const titleWrap = create('div')
  const listElement = create('div', 'i3d-combination-list')
  const cards = new Map<number, { card: CombinationLightCard; item: Item; slot: HTMLElement; height: number }>()
  const errorsByEntity = new Map<string, string>()
  const pendingBatch = new Map<string, { item: Item; value: boolean }>()
  let activeCombination: LightCombinationEntry<Item> | null = null
  let resetGesture: (() => void) | null = null
  let resizeObserver: ResizeObserver | null = null
  let batching = false
  let pageIndex = 0
  let availableHeight = 506
  let measuredPageHeight = 0
  let measuredScale = 1

  const layout = create('div', 'i3d-combination-layout')
  const pager = create('div', 'i3d-combination-pager')
  const pagerLabel = create('span')
  pagerLabel.setAttribute('aria-live', 'polite')
  const pageButton = (label: string, direction: number) => {
    const button = create('button', '', label) as HTMLButtonElement
    button.type = 'button'
    button.addEventListener('click', () => turnPage(direction))
    return button
  }
  const previousButton = pageButton('上一盏', -1)
  const nextButton = pageButton('下一盏', 1)
  pager.append(previousButton, pagerLabel, nextButton)
  titleWrap.append(title, summary)
  bar.append(titleWrap)
  layout.append(bar, listElement, pager)
  root.append(layout)
  root.hidden = true
  listElement.setAttribute('role', 'group')
  listElement.setAttribute('aria-label', '上下滑动切换灯光')
  listElement.tabIndex = 0
  resetGesture = attachCombinationPagerGesture(listElement, turnPage)

  const batchButtons = [true, false].map((value) => {
    const button = create('button', '', value ? '全部开启' : '全部关闭') as HTMLButtonElement
    button.type = 'button'
    button.addEventListener('click', () => {
      if (!activeCombination || !enabled()) return
      pendingBatch.clear()
      for (const member of activeCombination.memberItems) {
        if (member.entityId && lightPanelState(member).available)
          pendingBatch.set(member.entityId, { item: member, value })
      }
      resumeBatch()
    })
    bar.append(button)
    return button
  })

  function resumeBatch() {
    if (batching || !pendingBatch.size) return
    if (!activeCombination || !enabled()) {
      pendingBatch.clear()
      return
    }
    batching = true
    try {
      for (const [entityId, { item, value }] of pendingBatch) {
        if (pending.size >= 4) break
        if ([...pending.values()].some((pendingCommand) => pendingCommand.entityId === entityId)) continue
        pendingBatch.delete(entityId)
        if (lightPanelState(item).available) control('power', value, item)
      }
    } finally {
      batching = false
    }
  }

  function setFeedback(entityId: string | undefined, errorText?: string): boolean {
    if (!activeCombination?.memberItems.some((member) => member.entityId === entityId)) return false
    if (!entityId) return false
    if (errorText) errorsByEntity.set(entityId, errorText)
    else errorsByEntity.delete(entityId)
    return true
  }

  function clear() {
    if (!activeCombination) return
    activeCombination = null
    measuredPageHeight = 0
    resetGesture?.()
    resizeObserver?.disconnect()
    resizeObserver = null
    pendingBatch.clear()
    errorsByEntity.clear()
    const renderedCards = [...cards.values()]
    cards.clear()
    listElement.replaceChildren()
    root.hidden = true
    for (const { card } of renderedCards) card.dispose()
  }

  function refreshCard(entry: { item: Item; card: CombinationLightCard; height: number }) {
    const errorText = errorsByEntity.get(entry.item.entityId || '') || ''
    if (entry.card.error.textContent !== errorText) entry.card.error.textContent = errorText
    entry.height = entry.card.update()
  }

  function ensureCard(index: number) {
    if (!activeCombination || cards.has(index)) return
    const memberItem = activeCombination.memberItems[index]
    const slot = create('section', 'i3d-combination-card') as HTMLElement
    slot.dataset.index = String(index)
    slot.hidden = index !== pageIndex
    slot.setAttribute('aria-label', memberItem.label || memberItem.entityId || '灯光')
    const isCurrentItem = () => cards.get(index)?.item === memberItem
    const lightCard = makeCard(
      slot,
      () => (isCurrentItem() ? memberItem : undefined),
      (serviceName, serviceValue) => {
        if (!isCurrentItem() || index !== pageIndex || !enabled() || !lightPanelState(memberItem).available) return
        pendingBatch.delete(memberItem.entityId || '')
        control(serviceName, serviceValue, memberItem)
      },
    )
    const record = { card: lightCard, item: memberItem, slot, height: 0 }
    cards.set(index, record)
    slot.append(lightCard.heading, lightCard.controls, lightCard.error)
    listElement.append(slot)
    refreshCard(record)
  }

  function updatePage() {
    if (!activeCombination) return
    const total = activeCombination.memberItems.length
    for (const [index, { slot, card }] of [...cards]) {
      slot.hidden = index !== pageIndex
      if (Math.abs(index - pageIndex) > 1) {
        cards.delete(index)
        card.dispose()
        slot.remove()
      }
    }
    for (let index = Math.max(0, pageIndex - 1); index <= Math.min(total - 1, pageIndex + 1); index++) ensureCard(index)
    previousButton.disabled = pageIndex === 0
    nextButton.disabled = pageIndex === total - 1
    pagerLabel.textContent = `${pageIndex + 1} / ${total}`
  }

  function turnPage(direction: number) {
    if (!activeCombination || !activeCombination.memberItems[pageIndex + direction]) return
    const currentEntry = cards.get(pageIndex)
    if (currentEntry) {
      currentEntry.slot.contains(document.activeElement) && listElement.focus({ preventScroll: true })
      currentEntry.card.lightMode.close()
      currentEntry.card.colorPicker.cancel()
    }
    listElement.dataset.direction = direction === 1 ? 'next' : 'previous'
    pageIndex += direction
    updatePage()
    measure()
    cards.get(pageIndex)?.card.colorPicker.refreshPosition()
  }

  function measure(nextAvailableHeight = availableHeight) {
    const previousAvailableHeight = availableHeight
    availableHeight = nextAvailableHeight
    if (!activeCombination) return
    const currentEntry = cards.get(pageIndex)
    if (!currentEntry) return
    const errorOffset = currentEntry.card.error.textContent ? 40 : 0,
      headerHeight = 26,
      contentSpace = availableHeight - headerHeight,
      isShort = contentSpace < 264,
      standardHeight = isShort ? 324 : 480,
      activeHeight =
        currentEntry.height >= 384
          ? standardHeight
          : isShort && currentEntry.height > 160
            ? 296
            : currentEntry.height + 74,
      scale = Math.min(1, contentSpace / Math.max(standardHeight, activeHeight + errorOffset)),
      pageHeight = headerHeight + (activeHeight + errorOffset) * scale
    if (pageHeight === measuredPageHeight && nextAvailableHeight === previousAvailableHeight && scale === measuredScale)
      return
    measuredScale = scale
    measuredPageHeight = pageHeight
    root.style.setProperty('--i3d-combination-page-height', `${pageHeight}px`)
    root.classList.toggle('is-short', isShort)
    root.style.setProperty('--i3d-page-scale', String(scale))
  }

  function activate(combination: LightCombinationEntry<Item>) {
    const previousMemberId =
      activeCombination?.id === combination.id ? activeCombination.memberItems[pageIndex]?.id : null
    clear()
    activeCombination = combination
    pageIndex = Math.max(0, combination.memberIds.indexOf(previousMemberId || ''))
    root.hidden = false
    delete listElement.dataset.direction
    updatePage()
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => measure())
      resizeObserver.observe(root)
    }
  }

  function update(combination: LightCombinationEntry<Item>) {
    const changed = activeCombination !== combination
    if (changed) activate(combination)
    let availableCount = 0
    let onCount = 0
    for (const member of combination.memberItems) {
      const state = lightPanelState(member)
      if (state.available) availableCount++
      if (state.on) onCount++
    }
    if (!enabled()) pendingBatch.clear()
    const total = combination.memberItems.length
    title.textContent = combination.label || '灯光组合'
    title.title = title.textContent
    summary.textContent =
      `${onCount} / ${total} 盏开启` +
      (availableCount < total ? ` · ${total - availableCount} 不可用` : '') +
      (errorsByEntity.size ? ` · ${errorsByEntity.size} 失败` : '')
    if (pendingBatch.size) summary.textContent += ` · 待发送 ${pendingBatch.size}`
    summary.dataset.tone = errorsByEntity.size
      ? 'danger'
      : availableCount < total
        ? 'warning'
        : onCount > 0
          ? 'active'
          : 'muted'
    for (const button of batchButtons) button.disabled = !availableCount || !enabled()
    if (!changed) for (const entry of cards.values()) refreshCard(entry)
    measure()
    if (changed) cards.get(pageIndex)?.card.colorPicker.refreshPosition()
  }

  return {
    root,
    clear,
    feedback: setFeedback,
    update,
    resume: resumeBatch,
    measure,
    cancelBatch() {
      pendingBatch.clear()
      resetGesture?.()
    },
    dispose() {
      clear()
      resetGesture = null
    },
  }
}
