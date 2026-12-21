/** 「门扇动画」配置段（环境 → 开门器）。开关型门（`switch.*`）只配置开关动作与开度；其余绑定走位置估算结构。 */

import {
  appendEstimateMotionRow,
  appendMotionSourceSelect,
  appendOpenPercentRow,
  appendTravelAndOpenPercent,
  buildOpenerPreviewControls,
  contactPresenceNote,
  findOpenerModelEntry,
  openerModelIdSet,
  type OpenerSectionChrome,
} from './opener-section-shared'

/** 一条安防门磁记录（只声明本段读到的字段）。 */
type DoorContactRecord = {
  floorId?: string
  modelId?: string
  label?: string
  doorEntityId?: string
  doorOpenEntityId?: string
  doorEventEntityId?: string
}

/** 本段真正用到的宿主能力（窄接口，避免把整个编辑器上下文传进来）。 */
type DoorOpenerEditorHost = OpenerSectionChrome['editorHost'] & {
  draftProperties: { environment?: { security?: { locks?: DoorContactRecord[] } } & Record<string, unknown> }
  sceneMetadata?: { floors?: ReadonlyArray<Record<string, any>> } | null
  editorRuntime?: {
    previewLockMotion?: (itemId: string, opening: boolean) => unknown
  } | null
  /** 兼容旧宿主注入的舞台动作；新宿主统一走 `editorRuntime.previewLockMotion`。 */
  previewDoorMotion?: (itemId: string, opening: boolean) => unknown
}

/** 开门器条目（只声明本段读写的字段）。 */
type DoorOpenerItem = {
  id?: string
  floorId?: string
  modelId?: string
  entityId?: string
  switchMode?: string
  switchOpenState?: string
  travelSeconds?: number
  openPercent?: number
  motionSource?: string
  estimateMotion?: boolean
}

type DoorOpenerSectionDeps = OpenerSectionChrome & {
  editorHost: DoorOpenerEditorHost
  createConfigSection: (sectionTitle: string) => HTMLElement
}

/** 本层已配置门磁的门（按楼层 + 本模型/旧模型 id 过滤；与安防 `security.locks` 同口径）。 */
export function floorDoorContacts(
  environment: { security?: { locks?: DoorContactRecord[] } } | null | undefined,
  floorId: string,
  modelIdSet?: ReadonlySet<string> | ReadonlyArray<string>,
): DoorContactRecord[] {
  const modelIds = modelIdSet ? new Set(modelIdSet) : null
  return (environment?.security?.locks || []).filter(
    (contact) =>
      (contact.doorEntityId || contact.doorOpenEntityId || contact.doorEventEntityId) &&
      (contact.floorId || '') === (floorId || '') &&
      (!modelIds || modelIds.has(String(contact.modelId || ''))),
  )
}

/** 门磁显示名：优先备注名，其次实体 id（与 0.9.8 一致）。 */
function doorContactLabel(contact: DoorContactRecord): string {
  return (
    String(contact.label || '').trim() ||
    String(contact.doorEntityId || contact.doorEventEntityId || contact.doorOpenEntityId || '').trim()
  )
}

/** 首行说明：已有门磁时列出名字，否则说明可以单用开门器。 */
export function doorContactNote(contacts: ReadonlyArray<DoorContactRecord>): string {
  const named = contacts.map((contact) => ({ label: doorContactLabel(contact) })).filter((contact) => contact.label)
  return contactPresenceNote(named, {
    empty: '可单独使用开门器。需要独立确认开关时，可在安防中为此门配置门磁。',
    namedPrefix: '已在安防配置门磁：',
    unnamed: '已在安防配置门磁（门未命名）。',
    suffix: '开门器负责控制，同一模型使用一路动画反馈。',
  })
}

/** 归一化开关方式（未知值按保持型，与后端默认一致）。 */
export function normalizeDoorSwitchMode(switchMode: unknown): 'maintained' | 'momentary' {
  return switchMode === 'momentary' ? 'momentary' : 'maintained'
}

/** 该绑定是否为 `switch.*` 开关型门（0.9.8：只有这类门显示「开关动作」并跳过位置估算项）。 */
function isSwitchDoorOpener(entityId: unknown): boolean {
  return typeof entityId === 'string' && entityId.startsWith('switch.')
}

/** 渲染「门扇动画」分区，返回主分区元素（开关型门的「开关动作」作为紧邻分区追加）。 */
export function renderDoorOpenerSection(deps: DoorOpenerSectionDeps, item: DoorOpenerItem): HTMLElement {
  const { editorHost, createConfigSection, createConfigRow, createSelectRow } = deps,
    sectionElement = createConfigSection('门扇动画'),
    modelEntry = findOpenerModelEntry(editorHost, item.floorId, item.modelId, 'door'),
    floorContacts = floorDoorContacts(
      editorHost.draftProperties.environment,
      String(item.floorId || ''),
      openerModelIdSet(item.modelId, modelEntry),
    ),
    switchMode = normalizeDoorSwitchMode(item.switchMode),
    isSwitchDoor = isSwitchDoorOpener(item.entityId)
  sectionElement.append(editorHost.createElement('p', 'i3d-note', doorContactNote(floorContacts)))
  if (isSwitchDoor) {
    // 开关型门：开关动作单独一段（开关方式 + 开门对应状态），不显示位置估算项。
    const switchActionSection = createConfigSection('开关动作')
    createSelectRow(
      createConfigRow(switchActionSection),
      '开关方式',
      [
        ['maintained', '保持型：开和关分别控制门'],
        ['momentary', '点动型：开关自动复位'],
      ],
      switchMode,
      (pickedSwitchMode: unknown) => {
        const nextMode = normalizeDoorSwitchMode(pickedSwitchMode)
        item.switchMode = nextMode
        // 切到点动型要清掉极性字段：留着会让后端校验直接 422。
        nextMode === 'momentary' && delete item.switchOpenState
        deps.refreshEditorPreview()
        deps.renderPanel()
      },
    )
    if (switchMode === 'momentary')
      switchActionSection.append(editorHost.createElement('p', 'i3d-note', '触发门机后，由设备自动复位开关。'))
    else
      createSelectRow(
        createConfigRow(switchActionSection),
        '开门对应状态',
        [
          ['on', '开启（on）'],
          ['off', '关闭（off）'],
        ],
        item.switchOpenState === 'off' ? 'off' : 'on',
        (pickedOpenState: unknown) => {
          item.switchOpenState = pickedOpenState === 'off' ? 'off' : 'on'
          deps.refreshEditorPreview()
        },
      )
    sectionElement.append(
      editorHost.createElement('p', 'i3d-note', '门扇跟随安防门磁回报。配置门磁后可以确认门是否已关上。'),
    )
    appendOpenPercentRow(deps, createConfigRow(sectionElement), item)
  } else {
    const settingsRow = createConfigRow(sectionElement)
    appendMotionSourceSelect(deps, settingsRow, item, [
      ['auto', '自动：有位置用开门器，无位置用门磁'],
      ['opener', '开门器'],
      ['contact', '安防门磁'],
    ])
    appendEstimateMotionRow(deps, sectionElement, item, {
      hasContactOnFloor: floorContacts.length > 0,
      missingContactNote: '尚未配置门磁，动画会保留当前姿态。',
    })
    appendTravelAndOpenPercent(deps, settingsRow, item)
    sectionElement.append(
      editorHost.createElement('p', 'i3d-note', '全行程时间用于估算动画。设备回报用于确认实际位置。'),
    )
  }
  sectionElement.append(
    ...buildOpenerPreviewControls(deps, item, {
      openLabel: '预览开门',
      closeLabel: '预览关门',
      preview: (itemId: string, opening: boolean) =>
        editorHost.editorRuntime?.previewLockMotion?.(itemId, opening) ??
        editorHost.previewDoorMotion?.(itemId, opening),
      modelAvailable: !!modelEntry,
    }),
  )
  return sectionElement
}
