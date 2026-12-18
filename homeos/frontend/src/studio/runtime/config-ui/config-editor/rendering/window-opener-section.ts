import {
  appendEstimateMotionRow,
  appendMotionSourceSelect,
  appendTravelAndOpenPercent,
  buildOpenerPreviewControls,
  contactPresenceNote,
  findOpenerModelEntry,
  openerModelIdSet,
  type OpenerSectionChrome,
} from './opener-section-shared'

/** 一条安防窗磁记录（只声明本段读到的字段）。 */
type WindowContactRecord = {
  floorId?: string
  modelId?: string
  label?: string
  /** 安防窗磁的检测实体字段（与安防 `security.windows[].doorEntityId` 同口径）。 */
  doorEntityId?: string
  /** 兼容旧草稿里曾用过的字段名。 */
  contactEntityId?: string
}

/** 本段真正用到的宿主能力（窄接口，避免把整个编辑器上下文传进来）。 */
type WindowOpenerEditorHost = OpenerSectionChrome['editorHost'] & {
  draftProperties: { environment?: { security?: { windows?: WindowContactRecord[] } } & Record<string, unknown> }
  sceneMetadata?: { floors?: ReadonlyArray<Record<string, any>> } | null
  editorRuntime?: {
    previewWindowMotion?: (itemId: string, opening: boolean) => unknown
  } | null
  /** 兼容旧宿主注入的舞台动作；新宿主统一走 `editorRuntime.previewWindowMotion`。 */
  previewWindowMotion?: (itemId: string, opening: boolean) => unknown
}

/** 开窗器条目（只声明本段读写的字段）。 */
type WindowOpenerItem = {
  id?: string
  floorId?: string
  modelId?: string
  motionSource?: string
  estimateMotion?: boolean
  travelSeconds?: number
  openPercent?: number
}

type WindowOpenerSectionDeps = OpenerSectionChrome & {
  editorHost: WindowOpenerEditorHost
  createConfigSection: (sectionTitle: string) => HTMLElement
}

/** 本层已配置窗磁的窗扇（按楼层 + 本模型/旧模型 id 过滤；上游同口径）。 */
export function floorWindowContacts(
  environment: { security?: { windows?: WindowContactRecord[] } } | null | undefined,
  floorId: string,
  modelIdSet?: ReadonlySet<string> | ReadonlyArray<string>,
): WindowContactRecord[] {
  const modelIds = modelIdSet ? new Set(modelIdSet) : null
  return (environment?.security?.windows || []).filter(
    (contact) =>
      (contact.doorEntityId || contact.contactEntityId) &&
      (contact.floorId || '') === (floorId || '') &&
      (!modelIds || modelIds.has(String(contact.modelId || ''))),
  )
}

/** 窗磁显示名：优先备注名，其次实体 id（与 0.9.8 一致）。 */
function windowContactLabel(contact: WindowContactRecord): string {
  return String(contact.label || '').trim() || String(contact.doorEntityId || contact.contactEntityId || '').trim()
}

/** 首行说明：已有窗磁时列出名字，否则说明可以单用开窗器。 */
export function windowContactNote(contacts: ReadonlyArray<WindowContactRecord>): string {
  const named = contacts.map((contact) => ({ label: windowContactLabel(contact) })).filter((contact) => contact.label)
  return contactPresenceNote(named, {
    empty: '可单独使用开窗器。需要独立确认开关时，可在安防中为此窗户配置窗磁。',
    namedPrefix: '已在安防配置窗磁：',
    unnamed: '已在安防配置窗磁（窗户未命名）。',
    suffix: '开窗器负责控制，同一模型使用一路动画反馈。',
  })
}

/** 渲染「窗户动画」分区，返回分区元素（总装用它继续挂后续内容）。 */
export function renderWindowOpenerSection(deps: WindowOpenerSectionDeps, item: WindowOpenerItem): HTMLElement {
  const { editorHost, createConfigSection, createConfigRow } = deps,
    sectionElement = createConfigSection('窗户动画'),
    modelEntry = findOpenerModelEntry(editorHost, item.floorId, item.modelId, 'window'),
    floorContacts = floorWindowContacts(
      editorHost.draftProperties.environment,
      String(item.floorId || ''),
      openerModelIdSet(item.modelId, modelEntry),
    ),
    settingsRow = createConfigRow(sectionElement)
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
  sectionElement.append(editorHost.createElement('p', 'i3d-note', '全行程时间用于估算动画。设备回报用于确认实际位置。'))
  sectionElement.append(
    ...buildOpenerPreviewControls(deps, item, {
      openLabel: '预览开窗',
      closeLabel: '预览关窗',
      preview: (itemId: string, opening: boolean) =>
        editorHost.editorRuntime?.previewWindowMotion?.(itemId, opening) ??
        editorHost.previewWindowMotion?.(itemId, opening),
      modelAvailable: !!modelEntry,
    }),
  )
  return sectionElement
}
