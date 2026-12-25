/** 面板总装切片共用的纯工具：弹窗位置分区装配、实体状态读取、媒体/实体选择器文案。 */

import { mediaDeviceProfile } from '@/studio/bridge/presets'
import { createPopupPositionSection } from './popup-position-section'
import type { DevicePopupPreset } from '@/studio/shared/popup-placement'
import type { PanelAssemblyDeps } from './panel-assembly-context'

/** 取元素所属 document（面板可能在 iframe 里渲染）。 */
export function hostDocumentOf(element: HTMLElement): Document {
  return element.ownerDocument || document
}

/** 为当前 3D 条目追加「弹窗位置」分区（所有设备配置共用）。 */
export function appendPopupPositionSection(
  deps: PanelAssemblyDeps,
  itemId: string | undefined,
  preset: DevicePopupPreset = 'general',
  previewItemId = itemId,
): void {
  if (!itemId) return
  createPopupPositionSection({
    host: {
      createElement: deps.editorHost.createElement,
      createButton: deps.editorHost.createButton,
      errorMessageElement: deps.editorHost.errorMessageElement,
      isDisposed: () => deps.editorHost.isDisposed,
    },
    draftProperties: deps.editorHost.draftProperties,
    createSection: deps.createConfigSection,
    itemId,
    preset,
    onChange: () => deps.refreshEditorPreview(),
    onSetPopupEditing: (active: boolean) => {
      const editorRuntime = deps.editorHost.editorRuntime
      if (!editorRuntime?.setPopupEditing) throw new Error('3D 画面还未就绪，请稍候再调整弹窗位置。')
      return editorRuntime.setPopupEditing(active, previewItemId)
    },
    getPopupEditing: () => deps.editorHost.editorRuntime?.popupEditing === true,
  })
}

/** 把刚追加的「弹窗位置」分区挪到「聚焦 / 跟随视角」分区上方（组合类段落先建好了视角分区）。 */
export function placePopupPositionSectionAboveFocus(panelElement: HTMLElement): void {
  const popupSectionElement = panelElement.querySelector<HTMLElement>('.i3d-popup-device-section')
  const focusSectionElement = panelElement.querySelector<HTMLElement>('.i3d-focus-settings')
  if (!popupSectionElement || !focusSectionElement) return
  const sharedParent = focusSectionElement.parentElement
  if (!sharedParent || sharedParent !== popupSectionElement.parentElement) return
  // 视角分区已经排在弹窗位置前面时才需要挪动。
  if (!(focusSectionElement.compareDocumentPosition(popupSectionElement) & Node.DOCUMENT_POSITION_FOLLOWING)) return
  sharedParent.insertBefore(popupSectionElement, focusSectionElement)
}

type EntityStateSource = { get?: (entityId: string) => unknown } & Record<string, unknown>

/** 读绑定实体的状态：优先状态中枢的 get，退化为普通对象下标。 */
export function readBoundEntityState(store: unknown, entityId: string) {
  const stateStore = store as EntityStateSource | null | undefined
  const read = stateStore?.get
  return typeof read === 'function' ? read.call(stateStore, entityId) : stateStore?.[entityId]
}

/** 实体目录里的对应条目；目录还没加载时给一个只有 entityId 的占位。 */
export function effectsCatalogEntry(entities: readonly { entityId?: string }[], entityId: string) {
  return entities.find((entry) => entry.entityId === entityId) || { entityId }
}

/** 媒体设备在面板文案里的名字：电视 / 投影仪。 */
export function mediaDeviceLabel(deviceKind: string, fallback = '媒体设备') {
  return mediaDeviceProfile(deviceKind)?.label || fallback
}

/** 媒体设备的点击行为：电视与投影仪共用一套，比普通设备多三项「开机时…」。 */
export function mediaClickActionOptions(deviceKind: string) {
  const label = mediaDeviceLabel(deviceKind, '电视')
  return [
    ['focus-panel', '聚焦并显示控制'],
    ['panel', '仅显示控制'],
    ['focus', '仅聚焦'],
    ['turn-on-focus', '开关' + label + '（开机时聚焦）'],
    ['turn-on', '仅开关' + label],
    ['turn-on-panel', '开关' + label + '（开机时显示控制）'],
  ]
}

/** 实体选择器的 `deviceKind`：电源类用专属文案，浴霸走 climate 域。 */
export function itemPickerDeviceKind(
  targetField: string,
  deviceKind: string,
  isMediaDevice: boolean,
  isBathHeater: boolean,
) {
  if (targetField !== 'powerEntity') return isBathHeater ? 'bath-heater' : deviceKind
  if (deviceKind === 'computer') return 'computer-power'
  return isMediaDevice ? deviceKind + '-power' : 'television-power'
}

/** 实体选择器的「当前值」：不同目标字段各读条目上的一个字段。 */
export function itemPickerCurrentValue(
  targetField: string,
  context: {
    vector: Record<string, any>
    bindingContainer: boolean
    temperatureHumidityKinds: () => string
  },
): any {
  const { vector } = context
  if (targetField === 'device') return context.bindingContainer ? context.temperatureHumidityKinds() : vector.deviceId
  if (targetField === 'vacuum') return vector.deviceId
  if (targetField === 'powerEntity') return vector.powerEntityId
  if (targetField === 'nas') return vector.statusSource?.deviceId
  if (targetField === 'icon') return vector.icon
  return vector.entityId
}
