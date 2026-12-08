import {
  appendEstimateMotionRow,
  appendMotionSourceSelect,
  appendTravelAndOpenPercent,
  buildOpenerPreviewControls,
  contactPresenceNote,
  type OpenerSectionChrome,
} from './opener-section-shared'

/** 一条安防窗磁记录（只声明本段读到的字段）。 */
type WindowContactRecord = {
  floorId?: string
  label?: string
  contactEntityId?: string
}

/** 本段真正用到的宿主能力（窄接口，避免把整个编辑器上下文传进来）。 */
type WindowOpenerEditorHost = OpenerSectionChrome['editorHost'] & {
  structuredClone2: { environment?: { security?: { windows?: WindowContactRecord[] } } & Record<string, unknown> }
  /** 舞台下发的「预览开窗 / 关窗」动作；没有就禁用预览按钮。 */
  previewWindowMotion?: (itemId: string, opening: boolean) => unknown
}

/** 开窗器条目（只声明本段读写的字段）。 */
export type WindowOpenerItem = {
  id?: string
  floorId?: string
  motionSource?: string
  estimateMotion?: boolean
  travelSeconds?: number
  openPercent?: number
}

export type WindowOpenerSectionDeps = OpenerSectionChrome & {
  editorHost: WindowOpenerEditorHost
  createConfigSection: (sectionTitle: string) => HTMLElement
}

/** 本层已配置窗磁的窗扇（按楼层过滤；上游同口径）。 */
export function floorWindowContacts(
  environment: { security?: { windows?: WindowContactRecord[] } } | null | undefined,
  floorId: string,
): WindowContactRecord[] {
  return (environment?.security?.windows || []).filter(
    (contact) => contact.contactEntityId && (contact.floorId || '') === (floorId || ''),
  )
}

/** 首行说明：已有窗磁时列出名字，否则说明可以单用开窗器。 */
export function windowContactNote(contacts: ReadonlyArray<WindowContactRecord>): string {
  return contactPresenceNote(contacts, {
    empty: '可单独使用开窗器；需要独立确认开关时，可在安防中为此窗扇配置窗磁。',
    namedPrefix: '已在安防配置窗磁：',
    unnamed: '已在安防配置窗磁（窗扇未命名）。',
    suffix: '开窗器负责控制，窗磁保留监测，同一窗扇只使用一个动画来源。',
  })
}

/** 渲染「开窗器」分区，返回分区元素（总装用它继续挂后续内容）。 */
export function renderWindowOpenerSection(deps: WindowOpenerSectionDeps, item: WindowOpenerItem): HTMLElement {
  const { editorHost, createConfigSection, createConfigRow } = deps,
    sectionElement = createConfigSection('开窗器'),
    settingsRow = createConfigRow(sectionElement),
    floorContacts = floorWindowContacts(editorHost.structuredClone2.environment, String(item.floorId || ''))
  sectionElement.append(editorHost.createElement('p', 'i3d-note', windowContactNote(floorContacts)))
  appendMotionSourceSelect(deps, settingsRow, item, [
    ['auto', '自动：有位置用开窗器，无位置用窗磁'],
    ['opener', '开窗器'],
    ['contact', '安防窗磁'],
  ])
  appendEstimateMotionRow(deps, sectionElement, item, {
    hasContactOnFloor: floorContacts.length > 0,
    missingContactNote: '尚未配置窗磁，动画会保留当前姿态。',
  })
  appendTravelAndOpenPercent(deps, settingsRow, item)
  sectionElement.append(
    editorHost.createElement(
      'p',
      'i3d-note',
      '位置回报优先。行程时间只用于无回报时的动画估算；动画到位不代表窗户已关好。最大显示开度只调整模型，不改变发给设备的目标。',
    ),
  )
  sectionElement.append(
    ...buildOpenerPreviewControls(deps, item, {
      openLabel: '预览开窗',
      closeLabel: '预览关窗',
      preview: editorHost.previewWindowMotion,
    }),
  )
  return sectionElement
}
