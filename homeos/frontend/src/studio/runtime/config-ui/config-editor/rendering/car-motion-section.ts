/**
 * 车辆「在家 / 离家」与「四门两舱」的配置段。
 *
 * ## 为什么要有「状态值」这一层
 *
 * `person` / `device_tracker` 回报的是 `home` / `not_home`，`input_select`
 * 更是任意文案；用户只能枚举「哪些算在家」。留空时按内置词表自动识别
 * （`在家` / `at home` / `home` …），这是绝大多数用户的用法；只有填了才逐值精确匹配。
 *
 * ## DOM 结构（实测）
 *
 * 「车辆状态」「车辆开合」两个 `section` 里，每个可折叠项都是一条
 * `<details class="i3d-vehicle-state" data-vehicle-state="…">`：
 *
 * ```html
 * <details class="i3d-vehicle-state" data-vehicle-state="presence">
 * <summary>车辆在家 / 离家（可选）</summary>
 * <div class="i3d-vehicle-state-body">
 * <label><span>在家 / 离家实体</span>…</label>
 * <div class="i3d-vehicle-state-fields">
 * <div class="i3d-vehicle-state-field"><label>在家的状态值</label><textarea/><button class="i3d-vehicle-state-use-current">…</button></div>
 * </div>
 * <dl class="i3d-vehicle-state-reading"><div><dt>当前识别</dt><dd>…</dd></div></dl>
 * </div>
 * </details>
 * ```
 *
 * 这些类名不是装饰： 22 条 `.i3d-vehicle-state*` 样式全部挂在它们上面，
 * 少了任何一个都会退回默认排版（行距、折叠标题、读数框全都不一样）。
 */

import { carOpeningMappingError, carPresenceMappingError } from '../../../vehicle/vehicle'

/** 在家/离家的状态组键。 */
export const CAR_PRESENCE_KEYS = ['home', 'away'] as const

/** 每组最多 16 个状态值（后端同值）。 */
const CAR_STATE_MAX_PER_GROUP = 16

/** 六个开合件的展示名（顺序即面板顺序）。 */
export const CAR_OPENING_PART_LABELS: ReadonlyArray<readonly [CarOpeningPart, string]> = Object.freeze([
  ['leftFront', '左前门'],
  ['leftRear', '左后门'],
  ['rightFront', '右前门'],
  ['rightRear', '右后门'],
  ['hood', '前备箱'],
  ['tail', '后备箱'],
] as const)

type CarOpeningPart = 'leftFront' | 'leftRear' | 'rightFront' | 'rightRear' | 'hood' | 'tail'

/** 把多行文本切成状态数组：逐行 trim、丢空行、去重、截到上限。 */
export function parseCarStateLines(rawText: string): string[] {
  const seen = new Set<string>(),
    parsedStates: string[] = []
  for (const lineText of String(rawText || '').split(/\r?\n/)) {
    const trimmedState = lineText.trim()
    if (!trimmedState || seen.has(trimmedState)) continue
    seen.add(trimmedState)
    parsedStates.push(trimmedState)
    if (parsedStates.length >= CAR_STATE_MAX_PER_GROUP) break
  }
  return parsedStates
}

/** 状态数组 → 多行文本（供输入框回填）。 */
export function formatCarStateLines(stateList: ReadonlyArray<string> | undefined): string {
  return (stateList || []).join('\n')
}

/** 该组是否「填了东西」（用于提示「留空自动识别」）。 */
function hasCarStateValues(stateList: ReadonlyArray<string> | undefined): boolean {
  return !!stateList?.length
}

/**
 * 两组状态值的提示文案。
 *
 * 必须写清三件事：留空的含义、当前识别到什么、以及自动识别的词表是什么 ——
 * 只说「留空自动识别」时，用户不知道 `not_home` 到底算不算离家。
 */
export function carPresenceHint(
  homeStates: ReadonlyArray<string> | undefined,
  awayStates: ReadonlyArray<string> | undefined,
  rawState: string,
  matchedHome: boolean | null,
): string {
  if (!hasCarStateValues(homeStates) && !hasCarStateValues(awayStates))
    return (
      '两项都留空 = 自动识别：在家匹配「在家 / 在家里 / Home / at home」，' +
      '离家匹配「离家 / Away / not home」，跟踪器按 home / not_home。' +
      (rawState ? '当前识别：' + (matchedHome === null ? '未匹配' : matchedHome ? '在家' : '离家') + '。' : '')
    )
  return rawState
    ? '按填写的原始值完整匹配，每行一个。未列出的状态显示未知。当前原始状态：' +
        rawState +
        '，识别为' +
        (matchedHome === null ? '未匹配' : matchedHome ? '在家' : '离家') +
        '。'
    : '按填写的原始值完整匹配，每行一个。当前原始状态：尚未取得。'
}

/** 开合件的提示文案（未匹配时明确说「不动作」）。 */
export function carOpeningHint(rawState: string, isOpen: boolean | null): string {
  if (!rawState) return '留空 = 自动识别门 / 车库门 / 窗口类传感器的开合。'
  return (
    '当前原始状态：' +
    rawState +
    '，识别为' +
    (isOpen === null ? '未匹配（不会动作）' : isOpen ? '打开' : '关闭') +
    '。'
  )
}

/** 更换 / 解绑车辆设备时的清空提示（原文）。 */
export const CAR_REBIND_WARNING =
  '更换或解绑设备将清空车辆状态、在家 / 离家、胎压和原设备附加功能绑定，胎压样式保留。关联设备和独立实体的弹窗功能保留。取消保留原配置，保存后生效。'

/** 开合件未配置时的说明。 */
export const CAR_OPENING_EMPTY_NOTE = '未配置的开合件不动作。只有轿车与 SUV 有可开合的四门两舱；电瓶车不支持。'

export type VehicleStateReading = {
  raw: string
  available: boolean
  display?: string
  matched: boolean | null
  automatic?: boolean
}

export type VehicleStateMappingGroup = readonly [key: string, valueLabel: string, fieldLabel: string]

type VehicleEntityPickerOptions = {
  trigger: HTMLElement
  title: string
  entityId?: string
  onSelect: (entityId: string, catalogEntity?: any) => void
}

/** 本段真正用到的宿主能力（窄接口）。 */
type CarMotionSectionDeps = {
  createElement: <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className?: string,
    text?: string,
  ) => HTMLElementTagNameMap[K]
  createConfigSection: (sectionTitle: string) => HTMLElement
  createConfigRow: (parentSectionElement: HTMLElement) => HTMLElement
  createSelectRow: (...args: unknown[]) => HTMLSelectElement
  createSettingRow: (rowContainer: any, rowLabel: any, rowControl: any) => any
  /** 该设备目录下的实体（已按 deviceId 过滤）。 */
  entityCatalog: ReadonlyArray<{ entityId: string; name?: string; enabled?: boolean; status?: string }>
  /** 当前车辆配置（就地修改，与同文件其它段一致）。 */
  item: Record<string, any>
  /** 打开车辆状态实体选择器（`device-status` 过滤后的实体列表）。 */
  openVehicleEntityPicker?: (options: VehicleEntityPickerOptions) => void
  /** 当前「在家 / 离家」读数。 */
  readPresence?: () => VehicleStateReading & { home: boolean | null }
  /** 某一开合件的读数。 */
  readOpening?: (part: string) => VehicleStateReading & { open: boolean | null }
  /** 是否允许编辑（权限被撤销时禁用「用当前值」按钮）。 */
  isEditable?: () => boolean
  /** 注册实时状态刷新器，供 `onStates` 时刷新读数与去重按钮。 */
  registerRefresh?: (refresh: () => void) => void
  /** 舞台下发的「预览开 / 关」；没有就禁用预览按钮（只动模型、不发指令）。 */
  previewCarOpening?: (part: string, opening: boolean) => unknown
  refreshEditorPreview: (markChanged?: boolean) => unknown
  renderPanel: () => unknown
}

/** 折叠状态跨面板重绘保留（key = 楼层 + 设备项 + 状态键）。 */
const vehicleStateOpenMap = new Map<string, boolean>()
let vehicleFieldSequence = 0

function createVehicleStateBlock(
  deps: CarMotionSectionDeps,
  stateKey: string,
  summaryText: string,
  isBound = false,
  defaultOpen = false,
): HTMLElement {
  const detailsElement = deps.createElement('details', 'i3d-vehicle-state'),
    openKey = JSON.stringify([deps.item.floorId, deps.item.id, stateKey]),
    summaryElement = deps.createElement('summary', '', summaryText),
    bodyElement = deps.createElement('div', 'i3d-vehicle-state-body')
  detailsElement.setAttribute('data-vehicle-state', stateKey)
  detailsElement.open = vehicleStateOpenMap.get(openKey) ?? defaultOpen
  detailsElement.addEventListener('toggle', () => {
    detailsElement.isConnected && vehicleStateOpenMap.set(openKey, detailsElement.open)
  })
  isBound && summaryElement.append(deps.createElement('span', 'i3d-vehicle-state-bound', ' · 已绑定'))
  detailsElement.append(summaryElement, bodyElement)
  return bodyElement
}

function renderVehicleEntityField(
  container: HTMLElement,
  deps: CarMotionSectionDeps,
  options: {
    title: string
    entityLabel: string
    entityId?: string
    onChange: (entityId: string) => void
  },
): void {
  const currentEntityId = String(options.entityId || ''),
    catalogEntry = deps.entityCatalog.find((probe) => probe.entityId === currentEntityId),
    pickerButton = deps.createElement('button', 'i3d-picker-button', catalogEntry?.name || currentEntityId || '未绑定')
  pickerButton.type = 'button'
  pickerButton.addEventListener('click', () => {
    deps.openVehicleEntityPicker?.({
      trigger: pickerButton,
      title: options.title,
      entityId: currentEntityId,
      onSelect: options.onChange,
    })
  })
  deps.createSettingRow(deps.createConfigRow(container), options.entityLabel, pickerButton)
}

export function renderVehicleStateMapping(
  container: HTMLElement,
  deps: CarMotionSectionDeps,
  {
    mapping,
    groups,
    read,
    validate,
    changeMapping,
    singleValue = false,
  }: {
    mapping: any
    groups: ReadonlyArray<VehicleStateMappingGroup>
    read: () => VehicleStateReading
    validate: () => string
    changeMapping: (nextMapping: any) => void
    singleValue?: boolean
  },
): { refresh: () => void } {
  const readingList = deps.createElement('dl', 'i3d-vehicle-state-reading')
  readingList.setAttribute('role', 'status')
  const addReadingRow = (labelText: string) => {
    const rowElement = deps.createElement('div'),
      valueElement = deps.createElement('dd')
    rowElement.append(deps.createElement('dt', '', labelText), valueElement)
    readingList.append(rowElement)
    return valueElement
  }
  const recognitionElement = addReadingRow('当前识别'),
    rawElement = addReadingRow('HA 原始值'),
    displayElement = addReadingRow('HA 显示文字'),
    fieldsElement = deps.createElement('div', 'i3d-vehicle-state-fields'),
    errorElement = deps.createElement('p', 'i3d-error')
  errorElement.setAttribute('role', 'status')
  container.append(
    readingList,
    deps.createElement(
      'p',
      'i3d-note',
      singleValue
        ? '两项留空自动识别。自定义时请填写两个原始值。'
        : '留空自动识别。手动设置时，每行填一个 HA 显示文字或原始值。',
    ),
    fieldsElement,
    errorElement,
  )
  const inputsByGroup: Record<string, HTMLInputElement | HTMLTextAreaElement> = {},
    inputButtons: Array<{ button: HTMLButtonElement; input: HTMLInputElement | HTMLTextAreaElement }> = [],
    parseLines = (value: string) =>
      value
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean),
    canUseValue = (reading: VehicleStateReading, input: HTMLInputElement | HTMLTextAreaElement) =>
      reading.available &&
      !!reading.raw &&
      !/[\r\n]/.test(reading.raw) &&
      (singleValue
        ? reading.raw.length <= (input.maxLength || 120) && input.value.trim() !== reading.raw
        : !parseLines(input.value).includes(reading.raw))
  const updateValidation = () => {
    const errorMessage = validate()
    errorElement.textContent = errorMessage
    if (singleValue)
      for (const inputElement of Object.values(inputsByGroup)) inputElement.setCustomValidity?.(errorMessage)
  }
  const commitMapping = () => {
    const nextMapping = Object.fromEntries(
      groups.map(([groupKey]) => [
        groupKey,
        singleValue ? inputsByGroup[groupKey].value.trim() : parseLines(inputsByGroup[groupKey].value),
      ]),
    )
    changeMapping(Object.values(nextMapping).some((groupValue: any) => groupValue.length) ? nextMapping : undefined)
    updateValidation()
    deps.refreshEditorPreview()
    refreshReading()
  }
  for (const [groupKey, , fieldLabel] of groups) {
    const fieldElement = deps.createElement('div', 'i3d-vehicle-state-field'),
      labelElement = deps.createElement('label', '', fieldLabel)
    let inputElement: HTMLInputElement | HTMLTextAreaElement
    if (singleValue) {
      const singleInputElement = deps.createElement('input')
      singleInputElement.type = 'text'
      singleInputElement.maxLength = 120
      singleInputElement.value = typeof mapping?.[groupKey] === 'string' ? mapping[groupKey] : ''
      inputElement = singleInputElement
    } else {
      const multiInputElement = deps.createElement('textarea')
      multiInputElement.rows = 2
      multiInputElement.value = (mapping?.[groupKey] || []).join('\n')
      inputElement = multiInputElement
    }
    const inputId = 'i3d-vehicle-state-' + ++vehicleFieldSequence
    inputElement.id = inputId
    inputElement.name = 'i3d-' + deps.item.deviceKind + '-' + (deps.item.id || 'scene') + '-' + fieldLabel
    labelElement.htmlFor = inputId
    inputElement.addEventListener('input', commitMapping)
    inputsByGroup[groupKey] = inputElement
    const useCurrentButton = deps.createElement('button', 'i3d-vehicle-state-use-current', '用当前值')
    useCurrentButton.type = 'button'
    useCurrentButton.setAttribute(
      'aria-label',
      singleValue ? '将当前值填入' + fieldLabel : '把当前值加入' + groupKey,
    )
    useCurrentButton.addEventListener('click', () => {
      const reading = read()
      if (!canUseValue(reading, inputElement)) return
      inputElement.value = singleValue ? reading.raw : [...parseLines(inputElement.value), reading.raw].join('\n')
      commitMapping()
    })
    fieldElement.append(labelElement, inputElement, useCurrentButton)
    fieldsElement.append(fieldElement)
    inputButtons.push({ button: useCurrentButton, input: inputElement })
  }
  const canEdit = () => deps.isEditable?.() ?? true
  function refreshReading() {
    const reading = read(),
      { raw, available, matched, display, automatic } = reading,
      recognitionText =
        matched === null
          ? available
            ? '未识别'
            : '状态不可用'
          : (automatic ? '自动识别为' : '') + (matched ? groups[0][1] : groups[1][1])
    const setText = (target: HTMLElement, nextText: string) => {
      target.textContent !== nextText && (target.textContent = nextText)
    }
    setText(recognitionElement, recognitionText)
    setText(rawElement, raw || '暂无')
    setText(displayElement, display || '')
    ;(displayElement.parentElement as HTMLElement).hidden = !display
    const editable = canEdit()
    for (const { button, input } of inputButtons) button.disabled = !editable || !canUseValue(reading, input)
  }
  updateValidation()
  refreshReading()
  const refresh = () => {
    updateValidation()
    refreshReading()
  }
  deps.registerRefresh?.(refresh)
  return { refresh }
}

/**
 * 「车辆在家 / 离家」块（`data-vehicle-state="presence"`）。
 *
 * 由 `panel-assembly` 追加进「车辆状态」分区（与「车辆充电」同级），
 * 不单独成一个分区 —— 实测就是这么排的。
 */
export function renderCarPresenceBlock(deps: CarMotionSectionDeps): HTMLElement {
  const { item } = deps,
    bodyElement = createVehicleStateBlock(
      deps,
      'presence',
      '车辆在家 / 离家（可选）',
      !!item.presenceEntityId,
      !!item.presenceEntityId,
    )
  renderVehicleEntityField(bodyElement, deps, {
    title: '选择车辆在家 / 离家实体',
    entityLabel: '在家 / 离家实体',
    entityId: item.presenceEntityId,
    onChange: (nextEntityId) => {
      nextEntityId ? (item.presenceEntityId = nextEntityId) : delete item.presenceEntityId
      delete item.presenceStates
      deps.refreshEditorPreview()
      deps.renderPanel()
    },
  })
  if (item.presenceEntityId) {
    renderVehicleStateMapping(bodyElement, deps, {
      mapping: item.presenceStates,
      groups: [
        ['home', '在家', '在家的状态值'],
        ['away', '离家', '离家的状态值'],
      ],
      read: () => {
        const reading = deps.readPresence?.() || { raw: '', available: false, matched: null, home: null }
        return { ...reading, matched: reading.home }
      },
      validate: () => carPresenceMappingError(item),
      changeMapping: (nextMapping) => {
        nextMapping ? (item.presenceStates = nextMapping) : delete item.presenceStates
      },
    })
  }
  return bodyElement.parentElement as HTMLElement
}

/**
 * 「车辆开合」分区：六条 `details.i3d-vehicle-state`（`data-vehicle-state` = 件名）。
 *
 * 每条的 body 是「状态实体 + 预览打开 / 预览关闭」；预览只动模型、不发指令。
 */
export function renderCarOpeningSection(deps: CarMotionSectionDeps): HTMLElement {
  const sectionElement = deps.createConfigSection('车辆开合')
  sectionElement.append(deps.createElement('p', 'i3d-note', CAR_OPENING_EMPTY_NOTE))
  for (const [openingPartKey, openingPartLabel] of CAR_OPENING_PART_LABELS) {
    const partConfig = deps.item.openings?.[openingPartKey],
      partEntityId = String(partConfig?.openingEntityId || ''),
      bodyElement = createVehicleStateBlock(deps, openingPartKey, openingPartLabel, !!partEntityId, false)
    renderVehicleEntityField(bodyElement, deps, {
      title: '选择' + openingPartLabel + '状态实体',
      entityLabel: openingPartLabel + '状态实体',
      entityId: partEntityId,
      onChange: (nextEntityId) => {
        if (nextEntityId) (deps.item.openings ||= {})[openingPartKey] = { openingEntityId: nextEntityId }
        else if (deps.item.openings) {
          delete deps.item.openings[openingPartKey]
          Object.keys(deps.item.openings).length || delete deps.item.openings
        }
        deps.refreshEditorPreview()
        deps.renderPanel()
      },
    })
    if (partEntityId && partConfig) {
      renderVehicleStateMapping(bodyElement, deps, {
        mapping: partConfig.states,
        groups: [
          ['open', '打开', '打开的状态值'],
          ['closed', '关闭', '关闭的状态值'],
        ],
        read: () => {
          const reading = deps.readOpening?.(openingPartKey) || {
            raw: '',
            available: false,
            matched: null,
            open: null,
          }
          return { ...reading, matched: reading.open }
        },
        validate: () => carOpeningMappingError(deps.item.openings?.[openingPartKey]),
        changeMapping: (nextMapping) => {
          const currentPartConfig = deps.item.openings?.[openingPartKey]
          if (!currentPartConfig) return
          nextMapping ? (currentPartConfig.states = nextMapping) : delete currentPartConfig.states
        },
      })
    }
    const previewRow = deps.createConfigRow(bodyElement)
    for (const [previewLabel, previewOpening] of [
      ['预览打开', true],
      ['预览关闭', false],
    ] as [string, boolean][]) {
      const previewButton = deps.createElement('button', '', previewLabel)
      previewButton.type = 'button'
      previewButton.disabled = !deps.previewCarOpening || !partEntityId
      previewButton.addEventListener('click', () => deps.previewCarOpening?.(openingPartKey, previewOpening))
      previewRow.append(previewButton)
    }
    sectionElement.append(bodyElement.parentElement as HTMLElement)
  }
  return sectionElement
}

/**
 * 兼容入口：返回 `[在家 / 离家块, 车辆开合分区]`。
 *
 * 调用方要么按顺序把块塞进「车辆状态」分区（推荐，`panel-assembly` 就是
 * 这么做的），要么整体 append；两种都不会漏样式。
 */
export function renderCarMotionSections(deps: CarMotionSectionDeps): HTMLElement[] {
  return [renderCarPresenceBlock(deps), renderCarOpeningSection(deps)]
}
