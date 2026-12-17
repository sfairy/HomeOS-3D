/** 「开门器」配置段（环境 → 开门器）。**点动型**：脉冲触发、开关自动复位 —— 只能开门，且复位前禁止再发。 */

import {
  appendEstimateMotionRow,
  appendMotionSourceSelect,
  appendTravelAndOpenPercent,
  buildOpenerPreviewControls,
  contactPresenceNote,
  type OpenerSectionChrome,
} from './opener-section-shared'

/** 一条安防门磁记录（只声明本段读到的字段）。 */
type DoorContactRecord = {
  floorId?: string
  label?: string
  doorEntityId?: string
  doorOpenEntityId?: string
  doorEventEntityId?: string
}

/** 本段真正用到的宿主能力（窄接口，避免把整个编辑器上下文传进来）。 */
type DoorOpenerEditorHost = OpenerSectionChrome['editorHost'] & {
  draftProperties: { environment?: { security?: { locks?: DoorContactRecord[] } } & Record<string, unknown> }
  /** 舞台下发的「预览开 / 关」动作；没有就禁用预览按钮。 */
  previewDoorMotion?: (itemId: string, opening: boolean) => unknown
}

/** 开门器条目（只声明本段读写的字段）。 */
type DoorOpenerItem = {
  id?: string
  floorId?: string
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

/** 本层已配置门磁的门（按楼层过滤；与安防 `security.locks` 同口径）。 */
export function floorDoorContacts(
  environment: { security?: { locks?: DoorContactRecord[] } } | null | undefined,
  floorId: string,
): DoorContactRecord[] {
  return (environment?.security?.locks || []).filter(
    (contact) =>
      (contact.doorEntityId || contact.doorOpenEntityId || contact.doorEventEntityId) &&
      (contact.floorId || '') === (floorId || ''),
  )
}

/** 首行说明：已有门磁时列出名字，否则说明可以单用开门器。 */
export function doorContactNote(contacts: ReadonlyArray<DoorContactRecord>): string {
  return contactPresenceNote(contacts, {
    empty: '可单独使用开门器；需要独立确认开关时，可在安防中为此门配置门磁。',
    namedPrefix: '已在安防配置门磁：',
    unnamed: '已在安防配置门磁（门未命名）。',
    suffix: '开门器负责控制，同一模型使用一路动画反馈。',
  })
}

/** 开关方式的说明文案（第二行提示，随模式变化）。 */
function doorSwitchModeNote(switchMode: string): string {
  return switchMode === 'momentary'
    ? '触发门机后，由设备自动复位开关。点动型只用于开门，等待复位期间不能再次触发。'
    : '门扇跟随安防门磁回报。配置门磁后可以确认门是否已关上。'
}

/** 该绑定是否 `cover` 域（此时没有「开关方式」可选）。 */
function isCoverDoorOpener(entityId: unknown): boolean {
  return typeof entityId === 'string' && entityId.startsWith('cover.')
}

/** 归一化开关方式（未知值按保持型，与后端默认一致）。 */
export function normalizeDoorSwitchMode(switchMode: unknown): 'maintained' | 'momentary' {
  return switchMode === 'momentary' ? 'momentary' : 'maintained'
}

/** 渲染「开门器」分区，返回分区元素。顺序刻意与开窗器一致（说明 → 动画来源 → 估算 → 行程 → 开度 → 预览），只在「点动型」这一档上分叉：那档不显示「开门对应状态」。 */
export function renderDoorOpenerSection(deps: DoorOpenerSectionDeps, item: DoorOpenerItem): HTMLElement {
  const { editorHost, createConfigSection, createConfigRow, createSelectRow } = deps,
    sectionElement = createConfigSection('开门器'),
    settingsRow = createConfigRow(sectionElement),
    switchMode = normalizeDoorSwitchMode(item.switchMode),
    floorContacts = floorDoorContacts(editorHost.draftProperties.environment, String(item.floorId || ''))
  sectionElement.append(editorHost.createElement('p', 'i3d-note', doorContactNote(floorContacts)))
  // 开关动作：方式 + 极性。
  const switchRow = createConfigRow(sectionElement),
    isCoverDoor = isCoverDoorOpener(item.entityId)
  if (isCoverDoor)
    sectionElement.append(
      editorHost.createElement('p', 'i3d-note', '当前绑定的是 cover 实体：按行程直接开合，不需要设置开关方式。'),
    )
  else {
    createSelectRow(
      switchRow,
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
      sectionElement.append(editorHost.createElement('p', 'i3d-note', doorSwitchModeNote('momentary')))
    else
      createSelectRow(
        switchRow,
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
  }
  appendMotionSourceSelect(deps, settingsRow, item, [
    ['auto', '自动：有位置用开门器，无位置用门磁'],
    ['opener', '开门器'],
    ['contact', '安防门磁'],
  ])
  appendEstimateMotionRow(deps, sectionElement, item, {
    hasContactOnFloor: floorContacts.length > 0,
    missingContactNote: '尚未配置门磁，动画会保留当前姿态。',
    trailingHint: switchMode === 'momentary' ? ' 点动型只发脉冲，关门需等复位后重新触发。' : undefined,
  })
  appendTravelAndOpenPercent(deps, settingsRow, item)
  sectionElement.append(
    editorHost.createElement(
      'p',
      'i3d-note',
      '全行程时间用于估算动画。设备回报用于确认实际位置。最大显示开度只调整模型，不改变发给设备的目标。',
    ),
  )
  sectionElement.append(
    ...buildOpenerPreviewControls(deps, item, {
      openLabel: '预览开门',
      closeLabel: '预览关门',
      preview: editorHost.previewDoorMotion,
    }),
  )
  return sectionElement
}
