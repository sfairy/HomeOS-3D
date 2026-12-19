import type { DevicePopupPreset } from '@/studio/shared/popup-placement'
import { devicePopupOverride } from '@/studio/shared/popup-placement'

type PopupPositionHost = {
  createElement: (tag: string, className?: string, text?: string) => any
  createButton: (label: string, onClick: () => unknown) => HTMLButtonElement
  errorMessageElement?: { textContent: string }
  isDisposed?: () => boolean
}

type PopupPositionSectionOptions = {
  host: PopupPositionHost
  draftProperties: Record<string, any>
  createSection: (title: string) => HTMLElement
  itemId: string
  preset?: DevicePopupPreset
  onChange: () => void
  /** 进入/退出「在画布上拖拽调整」：由宿主把按钮状态接到运行时弹窗拖拽开关，返回 Promise 以便显示失败原因。 */
  onSetPopupEditing?: (active: boolean) => Promise<unknown> | unknown
  /** 当前运行时是否正处于弹窗拖拽调整态（切换设备后据此还原按钮文案）。 */
  getPopupEditing?: () => boolean
}

const CLAMP_PERCENT = (value: number) => Math.max(0, Math.min(100, value))
const finiteNumber = (value: unknown): value is number => typeof value == 'number' && Number.isFinite(value)

/** 分区节点 → 拖动/输入后的同步函数。重绘后旧节点被替换，按节点找回当前那一份即可。 */
const popupSectionSyncHandlers = new WeakMap<
  Element,
  (state: { x?: number; y?: number; custom?: boolean; editing?: boolean }) => void
>()

function inheritedAxes(draftProperties: Record<string, any>, preset: DevicePopupPreset): { x: number; y: number } {
  const popupLayout = draftProperties.popupLayout || {}
  const globalSettings = popupLayout[preset] || {}
  return {
    x: Number.isFinite(globalSettings.x) ? Number(globalSettings.x) : 100,
    y: Number.isFinite(globalSettings.y) ? Number(globalSettings.y) : 0,
  }
}

function writeOverride(draftProperties: Record<string, any>, itemId: string, xValue: number, yValue: number): void {
  const popupLayout = (draftProperties.popupLayout = {
    ...(draftProperties.popupLayout || {}),
  })
  const existingOverride = popupLayout.devices?.[itemId] || {}
  popupLayout.devices = {
    ...(popupLayout.devices || {}),
    [itemId]: {
      ...existingOverride,
      x: xValue,
      y: yValue,
      custom: true,
    },
  }
}

function clearOverride(draftProperties: Record<string, any>, itemId: string): void {
  if (!draftProperties.popupLayout) return
  const popupLayout = (draftProperties.popupLayout = {
    ...draftProperties.popupLayout,
  })
  if (!popupLayout.devices) return
  const nextDevices = { ...popupLayout.devices }
  delete nextDevices[itemId]
  if (Object.keys(nextDevices).length) popupLayout.devices = nextDevices
  else delete popupLayout.devices
}

/**
 * 单设备弹窗位置分区：与仪表盘检查器「导航位置」同一套调整步骤——
 * 1.「在画布上拖拽调整」开关按钮（聚焦并打开该设备弹窗，在画布上直接拖）；
 * 2. 说明文字：松手后写入下面的横向 / 纵向百分比，再点一次结束；
 * 3. 横向（%） / 纵向（%）两个直接数字输入；
 * 4.「恢复默认位置」：清掉该设备的位置覆盖，回到公共弹窗摆放。
 */
export function createPopupPositionSection(options: PopupPositionSectionOptions): HTMLElement {
  const { host, draftProperties, createSection, itemId, onChange } = options
  const preset: DevicePopupPreset = options.preset || 'general'
  const sectionElement = createSection('弹窗位置')
  sectionElement.classList.add('i3d-popup-device-section')
  sectionElement.dataset.popupItemId = itemId
  sectionElement.dataset.popupPreset = preset

  const existingOverride = devicePopupOverride(draftProperties.popupLayout, itemId)
  const inherited = inheritedAxes(draftProperties, preset)
  let xValue = existingOverride && finiteNumber(existingOverride.x) ? CLAMP_PERCENT(existingOverride.x) : inherited.x
  let yValue = existingOverride && finiteNumber(existingOverride.y) ? CLAMP_PERCENT(existingOverride.y) : inherited.y
  let isDragEditing = options.getPopupEditing?.() === true
  let transientMessage = ''

  const dragRowElement = host.createElement('div', 'i3d-popup-device-drag-row')
  const dragButton = host.createButton(isDragEditing ? '完成调整' : '在画布上拖拽调整', () => {
    void toggleDragEditing()
  })
  dragButton.className = isDragEditing ? 'primary i3d-popup-drag-button' : 'i3d-popup-drag-button'
  dragButton.setAttribute('aria-pressed', String(isDragEditing))
  dragRowElement.append(dragButton)

  const noteElement = host.createElement('p', 'i3d-note i3d-popup-device-note')
  const positionRowElement = host.createElement('div', 'i3d-popup-device-position-row')
  const axisInputs: Record<'x' | 'y', HTMLInputElement> = {} as any
  for (const [axisKey, axisLabel, initialValue] of [
    ['x', '横向', xValue],
    ['y', '纵向', yValue],
  ] as const) {
    const input = host.createElement('input') as HTMLInputElement
    Object.assign(input, {
      name: 'i3d-popup-device-' + itemId + '-' + axisKey,
      type: 'number',
      min: '0',
      max: '100',
      step: '1',
      value: String(initialValue),
    })
    input.setAttribute('aria-label', '弹窗' + axisLabel + '（%）')
    input.addEventListener('change', () => {
      if (host.isDisposed?.()) return
      if (!Number.isFinite(input.valueAsNumber)) {
        input.value = String(axisKey === 'x' ? xValue : yValue)
        return
      }
      const nextValue = CLAMP_PERCENT(input.valueAsNumber)
      if (axisKey === 'x') xValue = nextValue
      else yValue = nextValue
      input.value = String(nextValue)
      transientMessage = ''
      writeOverride(draftProperties, itemId, xValue, yValue)
      syncControls()
      onChange()
    })
    axisInputs[axisKey] = input
    const labelElement = host.createElement('label')
    labelElement.append(host.createElement('span', '', axisLabel + '（%）'), input)
    positionRowElement.append(labelElement)
  }

  const resetButton = host.createButton('恢复默认位置', () => {
    if (host.isDisposed?.()) return
    const inheritedNow = inheritedAxes(draftProperties, preset)
    xValue = inheritedNow.x
    yValue = inheritedNow.y
    transientMessage = ''
    clearOverride(draftProperties, itemId)
    syncControls()
    onChange()
  })
  resetButton.classList.add('i3d-popup-device-reset')

  sectionElement.append(dragRowElement, noteElement, positionRowElement, resetButton)

  function syncControls(): void {
    const dragActive = isDragEditing
    dragButton.textContent = dragActive ? '完成调整' : '在画布上拖拽调整'
    dragButton.className = dragActive ? 'primary i3d-popup-drag-button' : 'i3d-popup-drag-button'
    dragButton.setAttribute('aria-pressed', String(dragActive))
    dragButton.disabled = !options.onSetPopupEditing
    axisInputs.x.value = String(xValue)
    axisInputs.y.value = String(yValue)
    axisInputs.x.disabled = false
    axisInputs.y.disabled = false
    noteElement.hidden = !dragActive && !transientMessage
    noteElement.textContent = transientMessage
      ? transientMessage
      : dragActive
        ? '在画布上拖动弹窗即可调整位置，松手后会写进下面的横向 / 纵向百分比；再点一次上方按钮结束调整。'
        : ''
  }

  async function toggleDragEditing(): Promise<void> {
    if (host.isDisposed?.() || dragButton.disabled || !options.onSetPopupEditing) return
    dragButton.disabled = true
    transientMessage = ''
    const nextActive = !isDragEditing
    try {
      await options.onSetPopupEditing(nextActive)
      if (host.isDisposed?.()) return
      isDragEditing = nextActive
    } catch (error: any) {
      transientMessage = error?.message || '弹窗位置调整暂时不可用，请稍后再试。'
    } finally {
      if (!host.isDisposed?.()) {
        dragButton.disabled = false
        syncControls()
      }
    }
  }

  popupSectionSyncHandlers.set(sectionElement, (state) => {
    if (host.isDisposed?.()) return
    if (finiteNumber(state.x)) xValue = CLAMP_PERCENT(state.x)
    if (finiteNumber(state.y)) yValue = CLAMP_PERCENT(state.y)
    if (typeof state.editing === 'boolean') isDragEditing = state.editing
    syncControls()
  })
  syncControls()
  return sectionElement
}

/** 画布上直接拖动弹窗后，把新位置写回当前设备的弹窗位置覆盖配置。 */
export function applyPopupPositionEdit(
  draftProperties: Record<string, any>,
  editEvent: any,
  popupHost: HTMLElement | null,
): { x: number; y: number; custom: boolean } | null {
  if (!editEvent || editEvent.action !== 'popup-position') return null
  const placement = editEvent.placement && typeof editEvent.placement === 'object' ? editEvent.placement : editEvent
  const rawX = Number(placement?.x)
  const rawY = Number(placement?.y)
  if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) return null
  const sectionElement = popupHost?.querySelector<HTMLElement>('.i3d-popup-device-section[data-popup-item-id]')
  const itemId =
    typeof editEvent.itemId === 'string' && editEvent.itemId ? editEvent.itemId : sectionElement?.dataset.popupItemId
  if (!itemId) return null
  const x = CLAMP_PERCENT(Math.round(rawX))
  const y = CLAMP_PERCENT(Math.round(rawY))
  writeOverride(draftProperties, itemId, x, y)
  return { x, y, custom: true }
}

/** 把拖动得到的新位置同步到当前可见的位置输入框（按节点找，重绘后自动失效）。 */
export function syncPopupPositionSections(
  popupHost: HTMLElement | null,
  position: { x: number; y: number; custom?: boolean },
): void {
  popupHost?.querySelectorAll?.('.i3d-popup-device-section[data-popup-item-id]').forEach((sectionElement) => {
    popupSectionSyncHandlers.get(sectionElement)?.(position)
  })
}

/** 外部结束（Esc / 切换设备 / 关闭配置）时把「在画布上拖拽调整」按钮同步回未激活态。 */
export function syncPopupPositionEditing(popupHost: HTMLElement | null, active: boolean): void {
  popupHost?.querySelectorAll?.('.i3d-popup-device-section[data-popup-item-id]').forEach((sectionElement) => {
    popupSectionSyncHandlers.get(sectionElement)?.({ editing: active === true })
  })
}
