/**
 * 「本层地暖」配置段：为取暖壁挂炉与热水器提供 `floorHeating` 动画跟随来源。
 *
 * 与上游 0.9.8 同口径：`false` 关闭；主实体为 `climate.*` 时可选择默认跟随主实体；
 * 其余来源只能从已添加的 `extraControls` 中选择，且受 `floorHeatingSourceAllowed`
 * 实体域约束。选择 `sensor.*` 时额外展示「制热时的状态值」输入。
 */
import { catalogEntityLabel } from './catalog-entity-label'
import { floorHeatingSourceAllowed, floorHeatingState } from '../../../climate/underfloor-heating-state'

type FloorHeatingEditorHost = {
  deviceKind?: string
  entities?: ReadonlyArray<any>
  latestStates?: any
  states?: any
  isDisposed?: boolean
  isAccessAllowed?: boolean
  createElement: <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
  ) => HTMLElementTagNameMap[K]
}

type FloorHeatingSectionDeps = {
  editorHost: FloorHeatingEditorHost
  item: Record<string, any>
  refreshEditorPreview: (markChanged?: boolean) => unknown
  createConfigSection: (sectionTitle: string, options?: Record<string, unknown>) => HTMLElement
  createSettingRow: (rowContainer: HTMLElement, rowLabel: string, rowControl: HTMLElement) => HTMLElement
  createSelectRow: (...args: unknown[]) => unknown
}

/** 附加功能里移除/替换了地暖来源时，自动关闭 `floorHeating`，避免保存 422。 */
export function pruneFloorHeating(item: Record<string, any> | null | undefined): void {
  const rule = item?.floorHeating
  if (!item || !rule || typeof rule !== 'object') return
  const source = typeof rule.entityId === 'string' ? rule.entityId : ''
  if (!source || !(item.extraControls || []).some((control: any) => control?.entityId === source))
    item.floorHeating = false
}

/** 保存前校验：sensor 来源必须填写有效的 `active` 状态值。 */
export function floorHeatingSensorError(item: Record<string, any> | null | undefined): string | null {
  const rule = item?.floorHeating
  if (!rule || typeof rule !== 'object' || typeof rule.entityId !== 'string' || !rule.entityId.startsWith('sensor.'))
    return null
  const active = typeof rule.active === 'string' ? rule.active.trim() : ''
  if (!active || /^(unknown|unavailable)$/i.test(active)) return `${item?.label || '地暖'}，请填写有效的制热状态值。`
  return null
}

function isBoilerKind(host: FloorHeatingEditorHost, item: Record<string, any>): boolean {
  return (
    host.deviceKind === 'heating-boiler' ||
    item.heatingBoiler === true ||
    item.climateType === 'heating-boiler' ||
    item.climateKind === 'boiler'
  )
}

export function appendFloorHeatingSection(deps: FloorHeatingSectionDeps): HTMLElement {
  const { editorHost, item, refreshEditorPreview, createConfigSection, createSettingRow, createSelectRow } = deps
  const sectionElement = createConfigSection('本层地暖')
  const container = editorHost.createElement('div')
  sectionElement.append(container)

  const redraw = () => {
    container.replaceChildren()
    const sourceEntityId = typeof item.entityId === 'string' ? item.entityId : ''
    const hasClimateDefault = isBoilerKind(editorHost, item) && sourceEntityId.startsWith('climate.')
    const currentSelection =
      item.floorHeating?.entityId || (hasClimateDefault && item.floorHeating === undefined ? 'auto' : 'off')
    const options: Array<[string, string]> = [['off', '不启用']]
    if (hasClimateDefault) options.push(['auto', '主实体（实际制热）'])
    for (const control of item.extraControls || []) {
      if (!floorHeatingSourceAllowed(control?.entityId)) continue
      const label =
        String(control.label || '').trim() || catalogEntityLabel(editorHost, control.entityId) || control.entityId
      options.push([
        control.entityId,
        label && label !== control.entityId ? `${label} · ${control.entityId}` : control.entityId,
      ])
    }
    createSelectRow(container, '地暖动画跟随', options, currentSelection, (nextValue: string) => {
      if (nextValue === 'auto') delete item.floorHeating
      else if (nextValue === 'off') item.floorHeating = false
      else if (nextValue.startsWith('sensor.')) item.floorHeating = { entityId: nextValue, active: '' }
      else item.floorHeating = { entityId: nextValue }
      refreshEditorPreview()
      redraw()
    })
    let refreshStatus: () => void = () => {}
    if (currentSelection.startsWith('sensor.')) {
      const input = editorHost.createElement('input')
      input.type = 'text'
      input.maxLength = 120
      input.value = typeof item.floorHeating?.active === 'string' ? item.floorHeating.active : ''
      input.placeholder = '填写 HA 原始值，如 heating'
      input.addEventListener('input', () => {
        if (item.floorHeating && typeof item.floorHeating === 'object') item.floorHeating.active = input.value.trim()
        refreshEditorPreview()
        refreshStatus()
      })
      createSettingRow(container, '制热时的状态值', input)
    }
    const hint =
      currentSelection === 'off'
        ? '先在附加功能中添加地暖开关、传感器或温控实体，再选择动画来源。'
        : currentSelection === 'auto' || currentSelection.startsWith('climate.')
          ? '仅在温控实体回报正在制热时显示。'
          : currentSelection.startsWith('sensor.')
            ? '状态值完全匹配时显示，离线时停止。'
            : '开关开启时显示。若开关只表示允许采暖，动画也会在待机时显示。'
    container.append(editorHost.createElement('p', 'i3d-note', hint))
    const statusElement = editorHost.createElement('p', 'i3d-note')
    container.append(statusElement)
    refreshStatus = () => {
      const state = floorHeatingState(item, editorHost.latestStates || editorHost.states || {})
      statusElement.hidden = currentSelection === 'off'
      statusElement.textContent = state.available
        ? '当前值 ' + state.state + (state.running ? ' · 正在显示地暖' : ' · 动画已停止')
        : '状态不可用，动画已停止'
    }
    refreshStatus()
  }
  redraw()
  return sectionElement
}
