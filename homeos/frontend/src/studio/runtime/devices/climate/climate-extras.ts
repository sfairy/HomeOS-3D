/** 弹窗附加卡片与原生扩展面板（纯状态/绘制逻辑，不反向依赖 climate 面板）。 */
import {
  haNumber,
  attributesOf,
  stringOptions,
  fanCapabilities,
  deviceStatusChoices,
  brightnessModes,
} from '../device/device-primitives'
import { domElement } from '@/studio/shared/util/dom'
import { syncHtmlRangeProgress } from '@/studio/shared/util/range-progress'
import { bindRangeGesture } from '@/studio/shared/util/range-gesture'
import { formatEntityNumber, formatHANumber } from '@/studio/shared/util/ha-number'
import { createNativeExtraPanel } from '../../contracts/panel-registry'
import { nativeExtraKind, nativeExtraMinimumWidth } from '../../contracts/native-extra'
import { interaction3dControlTimeout } from '@/studio/shared/util/control-timeout'

/** 附加卡片等待 HA 回执的文案；超时后仍保留期望值，迟到回报可清掉这句提示。 */
const EXTRA_NO_FEEDBACK_MESSAGE = '设备未响应，请重试'

/** 实体可用性判定：离线/未知态不可用，但 button/input_button 的 unknown 态视为可执行。 */
function entityUsable(entityId: any, state: any) {
  return !!(
    state &&
    state.available !== false &&
    typeof state.state == 'string' &&
    !['', 'unavailable'].includes(state.state) &&
    (!String(entityId).startsWith('fan.') || ['on', 'off'].includes(state.state)) &&
    (state.state !== 'unknown' || /^(button|input_button|scene)\./.test(entityId))
  )
}
/** 弹窗目录上下文：兼容直接平铺字段和 `catalogContext` 聚合字段两种形状（上游 `popupCatalogContext`）。 */
export function popupCatalogContext(source: any) {
  if (source?.catalogContext) return source.catalogContext
  const { haSource, popupCatalogSource, popupDeviceNames, linkedDeviceNames, numberFormats } = source || {}
  return Object.freeze({
    haSource: haSource,
    popupCatalogSource: popupCatalogSource,
    popupDeviceNames: popupDeviceNames,
    linkedDeviceNames: linkedDeviceNames,
    numberFormats: numberFormats,
  })
}
/** 附加卡片标题去噪（上游 `purifier-extras.js` 的 `le`）：去掉域名后缀 `(switch)`，再去掉设备名前缀；保留负数与编号前缀。 */
function formatExtraEntityTitle(entityId: any, friendlyName: string, deviceNames: any[]) {
  const domain = String(entityId).split('.')[0],
    stripDomainSuffix = (label: string) => {
      if (!/^[a-z_]+$/.test(domain)) return label
      const stripped = label.replace(new RegExp(`\\s*(?:\\(${domain}\\)|（${domain}）)\\s*$`), '')
      return stripped === label ? label : stripped.trim() || label
    },
    candidates = deviceNames
      .filter((candidateName: any) => typeof candidateName == 'string' && candidateName.trim())
      .map((candidateName: string) => candidateName.trim())
  for (const deviceName of candidates) {
    if (!friendlyName.startsWith(deviceName)) continue
    const remainder = friendlyName.slice(deviceName.length)
    if (!/^[\s·•:：_—–-]/u.test(remainder)) continue
    const cleanedRemainder = remainder
      .replace(/^(?:[\s·•:：_]|[—–-](?!\s*(?:\d|\.\d)))+/u, '')
      .replace(/^[—–-]\s*(?=\d+(?:号|区|路|组))/u, '')
    if (cleanedRemainder.trim()) return stripDomainSuffix(cleanedRemainder)
  }
  return stripDomainSuffix(friendlyName)
}
function extraStateLabel(entityId: any, state: any, displayPrecision: number | null = null) {
  const liveState = state?.newState || state
  return liveState?.state === 'unknown' && !/^(button|input_button|scene)\./.test(entityId)
    ? '状态未知'
    : entityUsable(entityId, liveState)
      ? String(entityId).startsWith('scene.')
        ? liveState.state === 'unknown'
          ? '尚未运行'
          : '可运行'
        : liveState.state === 'unknown'
          ? '可执行'
          : String(entityId).startsWith('binary_sensor.')
            ? liveState.attributes?.device_class === 'running' && ['on', 'off'].includes(liveState.state)
              ? liveState.state === 'on'
                ? '正在运行'
                : '未在运行'
              : deviceStatusChoices(
                  {
                    entityId: entityId,
                  },
                  liveState,
                )?.options.find((choice) => choice.value === liveState.state)?.label || liveState.state
            : (
                {
                  on: '已开启',
                  off: '已关闭',
                } as any
              )[liveState.state] ||
              // 兜底交给精度格式化：传感器数值按 HA 精度显示，非数值原样返回。
              formatEntityNumber(entityId, liveState, displayPrecision)
      : '不可用'
}
export function extraTypes(rawEntityId: any) {
  const domain = String(rawEntityId).split('.')[0]
  if (
    [
      'humidifier',
      'valve',
      'lawn_mower',
      'siren',
      'alarm_control_panel',
      'vacuum',
      'lock',
      'calendar',
      'todo',
      'weather',
      'update',
      'ai_task',
      'assist_satellite',
      'conversation',
      'notify',
      'remote',
      'tts',
      'image_processing',
      'stt',
      'wake_word',
      'infrared',
      'radio_frequency',
    ].includes(domain)
  )
    return ['panel', 'state']
  const mapped = {
    text: 'panel',
    date: 'panel',
    time: 'panel',
    datetime: 'panel',
    scene: 'button',
    camera: 'picture',
    image: 'picture',
    climate: 'panel',
    cover: 'panel',
    water_heater: 'panel',
    media_player: 'panel',
    switch: 'switch',
    input_boolean: 'switch',
    light: 'switch',
    fan: 'switch',
    select: 'select',
    input_select: 'select',
    number: 'number',
    input_number: 'number',
    button: 'button',
    input_button: 'button',
  }[domain]
  return mapped ? [mapped, 'state'] : ['state']
}
export const extraLabels = {
  picture: '画面显示',
  panel: '设备面板',
  switch: '开关',
  select: '选项',
  number: '数值',
  button: '按钮',
  state: '状态显示',
}
export function purifierRelatedEntities(entities: any, targetEntityId: any) {
  const target = entities.find((entity: any) => entity.entityId === targetEntityId),
    deviceId = target?.deviceId || target?.device_id
  return deviceId
    ? entities.filter(
        (relatedEntity: any) =>
          relatedEntity.entityId !== targetEntityId && (relatedEntity.deviceId || relatedEntity.device_id) === deviceId,
      )
    : []
}
export function purifierDeviceChanged(deviceEntities: any, previousEntityId: any, nextEntityId: any) {
  if (previousEntityId === nextEntityId) return false
  const deviceIdOf = (lookupEntityId: any) => {
    const found = deviceEntities.find((candidateEntity: any) => candidateEntity.entityId === lookupEntityId)
    return found?.deviceId || found?.device_id
  }
  return !deviceIdOf(previousEntityId) || deviceIdOf(previousEntityId) !== deviceIdOf(nextEntityId)
}
function extraRanges(rangeEntityId: any, rangeState: any) {
  const attributes = attributesOf(rangeState?.newState || rangeState)
  if (rangeEntityId.startsWith('fan.') && fanCapabilities(attributes).percentageSupported)
    return [
      {
        key: 'percentage',
        label: '风速',
        min: 0,
        max: 100,
        step: 1,
        value: haNumber(attributes.percentage) ?? 0,
      },
    ]
  if (!rangeEntityId.startsWith('light.')) return []
  const colorModes = stringOptions(attributes.supported_color_modes),
    ranges: any[] = []
  colorModes.some((mode) => brightnessModes.has(mode)) &&
    ranges.push({
      key: 'brightness',
      label: '亮度',
      min: 0,
      max: 255,
      step: 1,
      value: (rangeState?.newState || rangeState)?.state === 'off' ? 0 : (haNumber(attributes.brightness) ?? 0),
    })
  const minKelvin = haNumber(attributes.min_color_temp_kelvin),
    maxKelvin = haNumber(attributes.max_color_temp_kelvin)
  return (
    colorModes.includes('color_temp') &&
      minKelvin !== null &&
      minKelvin > 0 &&
      maxKelvin !== null &&
      maxKelvin >= minKelvin &&
      ranges.push({
        key: 'color_temp_kelvin',
        label: '色温 K',
        min: minKelvin,
        max: maxKelvin,
        step: 1,
        value: haNumber(attributes.color_temp_kelvin) ?? minKelvin,
      }),
    ranges
  )
}
function extraRangeCommand(item: any, commandState: any, key: any, rawValue: any) {
  const commandLiveState = commandState?.newState || commandState,
    range = extraRanges(item.entityId, commandLiveState).find((candidate) => candidate.key === key),
    numericValue = haNumber(rawValue)
  if (
    !entityUsable(item.entityId, commandLiveState) ||
    item.type !== 'switch' ||
    !range ||
    numericValue === null ||
    numericValue < range.min ||
    numericValue > range.max
  )
    throw new Error('设备不支持此调节或数值超出范围')
  const entityDomain = item.entityId.split('.')[0]
  return entityDomain === 'light' && key === 'brightness' && numericValue === 0
    ? {
        entityId: item.entityId,
        domain: entityDomain,
        service: 'turn_off',
        data: {},
        deviceKind: 'purifier-extra',
      }
    : {
        entityId: item.entityId,
        domain: entityDomain,
        service: entityDomain === 'fan' ? 'set_percentage' : 'turn_on',
        data: {
          [key]: numericValue,
        },
        deviceKind: 'purifier-extra',
      }
}
/** 命令 data 按控件类型择一携带 option/value，运行时动态挂载，故字段全部可选。 */
type PurifierCommandData = { option?: any; value?: any }
/** 面板视图模型由调用方 update() 注入：字段是运行时状态袋，按实际访问到的键显式列出并全部可选。 */
type PurifierExtrasViewModel = {
  item?: any
  editing?: any
  states?: any
  haSource?: string
  popupCatalogSource?: string
  popupDeviceNames?: Record<string, string>
  linkedDeviceNames?: Record<string, string>
  catalogContext?: Record<string, any>
  /** 实体 → HA 显示精度（`number-formats` 通道）。 */
  numberFormats?: Record<string, number>
}
/** 卡片运行时状态袋：除建卡时的固定字段外，卡片在渲染/交互过程中还会挂上description/submit/menu/choices/confirm/ranges 等成员，故按实际访问到的键显式列出并全部可选。 */
type PurifierCard = {
  item?: any
  section?: any
  title?: any
  status?: any
  error?: any
  control?: any
  pending?: boolean
  description?: any
  submit?: any
  expected?: any
  timer?: any
  menu?: any
  choices?: any
  confirm?: any
  ranges?: any[]
  rangePending?: boolean
  rangeExpected?: any
  rangeTimer?: any
  rangeGeneration?: number
  controlGeneration?: number
  expectedUnit?: any
  awaitingReselect?: boolean
  numberEditing?: boolean
  numberGesture?: any
  cancelNumber?: () => void
  available?: boolean
  releaseFeedback?: () => void
  native?: any
  nativeRoot?: any
  /** 状态类卡片（NAS 指标）的百分比条。 */
  presentationBar?: HTMLElement | null
}
function numberConstraints(state: any) {
  const attributes = attributesOf(state)
  return {
    min: haNumber(attributes.min),
    max: haNumber(attributes.max),
    step: haNumber(Object.hasOwn(attributes, 'step') ? attributes.step : 1),
  }
}
/** 数值是否落在设备 min/max/step 约束内；合法返回空串（上游 `qt`）。 */
function numberRangeError(state: any, rawValue: any) {
  const { min, max, step } = numberConstraints(state),
    numericValue = haNumber(rawValue)
  if (numericValue === null || min === null || max === null || !(step! > 0) || numericValue < min || numericValue > max)
    return '数值超出设备范围'
  if (step === null) return '数值超出设备范围'
  const stepPosition = (numericValue - min) / step
  return !Number.isFinite(stepPosition) || Math.abs(stepPosition - Math.round(stepPosition)) > 1e-5
    ? '数值不符合设备步长'
    : ''
}
/** 乐观确认仍可继续等待：选项仍在设备列表、数值仍合法且单位未变（上游 `oe`）。 */
function pendingSelectionStillValid(card: any, entityState: any) {
  if (card.item.type === 'select') return stringOptions(attributesOf(entityState).options).includes(card.expected)
  if (card.item.type === 'number')
    return (
      haNumber(entityState?.state) !== null &&
      !numberRangeError(entityState, card.expected) &&
      card.expectedUnit === attributesOf(entityState).unit_of_measurement
    )
  return true
}
/** 状态回报与期望一致：数值走容差比较，避免浮点误差让 pending 永不清除（上游 `se`）。 */
function expectedStateMatches(type: any, actual: any, expected: any) {
  if (type !== 'number') return String(actual) === String(expected)
  const left = haNumber(actual),
    right = haNumber(expected)
  return (
    left !== null &&
    right !== null &&
    Math.abs(left - right) <= Number.EPSILON * Math.max(1, Math.abs(left), Math.abs(right)) * 8
  )
}
function extraCommand(controlItem: any, controlState: any, controlValue: any) {
  const controlLiveState = controlState?.newState || controlState
  if (!entityUsable(controlItem.entityId, controlLiveState)) throw new Error('该实体当前不可用')
  if (
    !extraTypes(controlItem.entityId).includes(controlItem.type) ||
    ['state', 'panel', 'picture'].includes(controlItem.type)
  )
    throw new Error('不支持此操作')
  const controlDomain = controlItem.entityId.split('.')[0],
    controlAttributes = attributesOf(controlLiveState),
    data: PurifierCommandData = {}
  let service
  if (
    (controlItem.type === 'switch' && (service = controlLiveState.state === 'on' ? 'turn_off' : 'turn_on'),
    controlItem.type === 'switch' &&
      controlDomain === 'fan' &&
      (!['on', 'off'].includes(controlLiveState.state) ||
        !fanCapabilities(controlAttributes)[service === 'turn_on' ? 'canTurnOn' : 'canTurnOff']))
  )
    throw new Error('设备不支持此开关操作')
  if (
    (controlItem.type === 'button' && (service = controlDomain === 'scene' ? 'turn_on' : 'press'),
    controlItem.type === 'select')
  ) {
    if (!stringOptions(controlAttributes.options).includes(controlValue)) throw new Error('选项已失效')
    ;(service = 'select_option'), (data.option = controlValue)
  }
  if (controlItem.type === 'number') {
    const { min: min, max: max, step: step } = numberConstraints(controlLiveState),
      numeric = haNumber(controlValue)
    if (
      numeric === null ||
      min === null ||
      max === null ||
      step === null ||
      step <= 0 ||
      min > max ||
      numeric < min ||
      numeric > max
    )
      throw new Error('数值超出设备范围')
    if (Math.abs((numeric - min) / step - Math.round((numeric - min) / step)) > 0.00001)
      throw new Error('数值不符合设备步长')
    ;(service = 'set_value'), (data.value = numeric)
  }
  return {
    entityId: controlItem.entityId,
    domain: controlDomain,
    service: service,
    data: data,
    deviceKind: 'purifier-extra',
  }
}
function extraLayout(controls: any) {
  // 配置里的卡片标题必须留下来：NAS 指标、自定义附加卡都靠 label 显示，排序保存也不能把它丢掉。
  return controls.map((control: any) => ({
    ...control,
    type: extraTypes(control.entityId)[0],
    columns: [1, 2, 3, 4].includes(control.columns)
      ? control.columns
      : extraTypes(control.entityId)[0] === 'picture'
        ? 2
        : ['select', 'number'].includes(extraTypes(control.entityId)[0])
          ? 1
          : 3,
    rows: control.rows === 2 ? 2 : 1,
  }))
}
function moveExtra(controlList: any, movedEntityId: any, targetPositionEntityId: any) {
  const currentLayout = extraLayout(controlList),
    fromIndex = currentLayout.findIndex((layoutItem: any) => layoutItem.entityId === movedEntityId),
    toIndex = currentLayout.findIndex((candidateItem: any) => candidateItem.entityId === targetPositionEntityId)
  if (fromIndex < 0 || toIndex < 0) return currentLayout
  const [moved] = currentLayout.splice(fromIndex, 1)
  return (currentLayout.splice(toIndex, 0, moved), currentLayout)
}
const purifierResizeLiveRegions = new WeakMap<Document, HTMLElement>()
/** 每个 document 一个隐藏 live region（播报拖拽缩放边界；复用节点避免重建面板时塞新 `<p>`）。 */
function purifierResizeLiveRegion(doc: Document): HTMLElement {
  const existing = purifierResizeLiveRegions.get(doc)
  if (existing?.isConnected) return existing
  const liveElement = doc.createElement('p')
  ;(liveElement.className = 'i3d-extra-resize-live'),
    liveElement.setAttribute('aria-live', 'polite'),
    liveElement.setAttribute('aria-atomic', 'true')
  ;(doc.body || doc.documentElement).append(liveElement)
  purifierResizeLiveRegions.set(doc, liveElement)
  return liveElement
}
export function createPurifierExtras({
  element: hostElement,
  onControl: onControl,
  // 外部在途动作（主弹窗电源键 / press / scene / popup 宿主）占用时禁用卡片并阻止重复下发。
  actionBusy = (_control: any) => false as boolean,
  // 主弹窗正在控制的实体（电脑电源键）由主面板负责 pending，卡片只透传请求。
  sharedSwitch = undefined as undefined | ((entityId: any) => boolean),
  feedbackSlot = undefined,
  onLayout = (..._args: any[]) => {},
  // NAS 等「状态类」卡片由调用方决定状态文案与进度条（`nasMetricValue`）。
  statePresentation = null as
    | null
    | ((
        item: unknown,
        state: unknown,
        numberFormat: number | null,
      ) => { text: string; available?: boolean; warning?: boolean; percent?: number | null }),
  // 拖拽时的自动滚动容器；缺省回落到弹窗体/灯光面板。
  scrollContainer = null as HTMLElement | null,
}: any) {
  const doc = hostElement.ownerDocument || globalThis.document
  // 拖拽缩放的边界播报（`purifier-extras.js` 的隐藏 live region）：视觉提示由 ghost 承担，屏幕阅读器需要独立节点，不污染 i3d-climate-error
  const resizeLiveElement = purifierResizeLiveRegion(doc)
  let viewModel: PurifierExtrasViewModel = {},
    layoutSignature = '',
    previousLayoutSignature = '',
    // 面板可见性；隐藏期间跳过重排，重新可见时按最新 viewModel 重算。
    isVisible = true,
    cards: any = [],
    generation = 0,
    dragState: any = null,
    resizeLiveTimer: any = null,
    selectedEntityId: any = null,
    /** 最近一次可用状态缓存：状态短暂变 unknown 时布局/范围仍沿用上次读数（上游 `Y`）。 */
    availableStateByEntityId = new Map<string, any>(),
    /** 最近一次原始 `friendly_name` 缓存（上游 `tt`）：状态里暂时缺 `friendly_name` 时仍沿用上次名称，不退回实体 ID / 正在读取。 */
    extraTitleByEntityId = new Map<string, string>(),
    /** 当前已跟踪的 HA 来源（上游 `Z`）；切换来源时清空缓存并重建卡片，避免旧来源状态/标题串台。 */
    trackedHaSource: string | undefined
  const createEl = (tag: any, text = '') => domElement(doc, tag, '', text)
  let openSelect: any = null,
    rafId: any = null
  function closeSelect(restoreFocus = false) {
    if (!openSelect) return
    const current = openSelect
    ;(openSelect = null),
      rafId != null && doc.defaultView?.cancelAnimationFrame?.(rafId),
      (rafId = null),
      current.menu.hidePopover?.(),
      (current.menu.hidden = true),
      current.portal && (current.section.append(current.menu), (current.portal = false)),
      current.control.setAttribute('aria-expanded', 'false'),
      restoreFocus &&
        current.control.focus?.({
          preventScroll: true,
        })
  }
  const onDocumentPointerDown = (event: any) => {
      openSelect &&
        !openSelect.section.contains?.(event.target) &&
        !openSelect.menu.contains?.(event.target) &&
        closeSelect()
    },
    onDocumentScroll = (scrollEvent: any) => {
      openSelect && !openSelect.menu.contains?.(scrollEvent.target) && closeSelect()
    }
  doc.addEventListener?.('pointerdown', onDocumentPointerDown), doc.addEventListener?.('scroll', onDocumentScroll, true)
  function measureElement(element: any) {
    const nodeRect = element.getBoundingClientRect(),
      nodeStyle = doc.defaultView?.getComputedStyle?.(element),
      resolveBoxSize = (prop: any, fallback: any) => {
        let size = parseFloat(nodeStyle?.[prop])
        if (size > 0 && nodeStyle.boxSizing === 'content-box') {
          const sides = prop === 'width' ? ['Left', 'Right'] : ['Top', 'Bottom']
          for (const side of sides)
            size +=
              (parseFloat(nodeStyle['padding' + side]) || 0) + (parseFloat(nodeStyle['border' + side + 'Width']) || 0)
        }
        return size > 0 ? size : fallback
      },
      measuredWidth = resolveBoxSize('width', element.offsetWidth || nodeRect.width || 1),
      measuredHeight = resolveBoxSize('height', element.offsetHeight || nodeRect.height || 1)
    return {
      rect: nodeRect,
      width: measuredWidth,
      height: measuredHeight,
      sx: nodeRect.width / measuredWidth || 1,
      sy: nodeRect.height / measuredHeight || 1,
    }
  }
  function positionSelectMenu() {
    if (!openSelect) return
    const { rect: controlRect, width: controlWidth, sx: scaleX, sy: scaleY } = measureElement(openSelect.control),
      menu = openSelect.menu,
      win = doc.defaultView,
      stageRect = hostElement.closest?.('.interaction3d-stage')?.getBoundingClientRect(),
      viewportLeft = Math.max(0, stageRect?.left || 0) + 8,
      viewportTop = Math.max(0, stageRect?.top || 0) + 8,
      viewportRight = Math.min(win?.innerWidth || 1024, stageRect?.right ?? Infinity) - 8,
      viewportBottom = Math.min(win?.innerHeight || 768, stageRect?.bottom ?? Infinity) - 8,
      menuWidth = Math.min(controlWidth, Math.max(0, viewportRight - viewportLeft) / scaleX)
    Object.assign(menu.style, {
      width: menuWidth + 'px',
      bottom: 'auto',
      transformOrigin: '0 0',
      transform: 'scale(' + scaleX + ',' + scaleY + ')',
    })
    const menuStyle = win?.getComputedStyle?.(menu),
      borderHeight = (parseFloat(menuStyle?.borderTopWidth) || 0) + (parseFloat(menuStyle?.borderBottomWidth) || 0),
      menuHeight = Math.min(260, (menu.scrollHeight || openSelect.choices.length * 42 + 12) + borderHeight) * scaleY,
      spaceBelow = Math.max(0, viewportBottom - controlRect.bottom - 4 * scaleY),
      spaceAbove = Math.max(0, controlRect.top - viewportTop - 4 * scaleY),
      preferAbove = spaceBelow < menuHeight && spaceAbove > spaceBelow,
      availableHeight = Math.min(Math.max(0, viewportBottom - viewportTop), preferAbove ? spaceAbove : spaceBelow),
      maxHeight = Math.min(menuHeight, availableHeight)
    ;(menu.style.maxHeight = Math.min(260, availableHeight / scaleY) + 'px'),
      (menu.style.left = Math.max(viewportLeft, Math.min(controlRect.left, viewportRight - menuWidth * scaleX)) + 'px'),
      (menu.style.top =
        Math.max(
          viewportTop,
          Math.min(
            preferAbove ? controlRect.top - 4 * scaleY - maxHeight : controlRect.bottom + 4 * scaleY,
            viewportBottom - maxHeight,
          ),
        ) + 'px')
  }
  function tickPosition() {
    if (((rafId = null), !!openSelect)) {
      if (doc.hidden) {
        closeSelect()
        return
      }
      positionSelectMenu(), (rafId = doc.defaultView?.requestAnimationFrame?.(tickPosition) ?? null)
    }
  }
  const defaultView = doc.defaultView
  defaultView?.addEventListener?.('resize', positionSelectMenu)
  function openSelectMenu(record: any) {
    if (record.control.disabled) return
    if (openSelect === record) {
      closeSelect(true)
      return
    }
    closeSelect(),
      (openSelect = record),
      !record.menu.showPopover &&
        doc.body &&
        ((record.menu.dataset.theme =
          hostElement.closest?.('[data-scene-style], [data-runtime-dialog-theme]')?.dataset.sceneStyle ||
          hostElement.closest?.('[data-scene-style], [data-runtime-dialog-theme]')?.dataset.runtimeDialogTheme ||
          ''),
        doc.body.append(record.menu),
        (record.portal = true)),
      (record.menu.hidden = false),
      record.control.setAttribute('aria-expanded', 'true'),
      positionSelectMenu(),
      record.menu.showPopover?.(),
      tickPosition(),
      (
        record.choices.find((choiceOption: any) => choiceOption.value === record.control.value) || record.choices[0]
      )?.focus?.({
        preventScroll: true,
      })
  }
  const COLUMN_SPAN = {
      3: 2,
      4: 4,
      1: 3,
      2: 6,
    },
    COLUMN_ORDER = [3, 1, 4, 2]
  function fitLayout(cardParams: any, entry = cardParams.item) {
    const gridWidth = hostElement.clientWidth,
      minRows = cardParams.ranges?.length
        ? 1 + cardParams.ranges.length
        : ['select', 'number'].includes(entry.type)
          ? 2
          : 1
    if (!gridWidth)
      return {
        ...entry,
        rows: Math.max(entry.rows, minRows),
      }
    const nativeKind = nativeExtraKind(entry.entityId, readState(entry.entityId)),
      cardMinWidth =
        entry.type === 'picture'
          ? 96
          : nativeKind
            ? nativeExtraMinimumWidth(entry.entityId, readState(entry.entityId))
            : 64
    // 展示态不沿用编辑器里混搭的列宽：窄弹窗统一两列，避免开关/下拉被单独拉宽后留下空洞。
    if (!viewModel.editing) {
      const threeColWidth = ((gridWidth + 8) * 2) / 6 - 8,
        halfWidth = ((gridWidth + 8) * 3) / 6 - 8,
        uniformSpan = entry.type === 'picture' || cardMinWidth > halfWidth ? 6 : threeColWidth < 120 ? 3 : 2,
        span =
          [2, 3, 4, 6].find(
            (spanCandidate) =>
              spanCandidate >= uniformSpan &&
              ((gridWidth + 8) * spanCandidate) / 6 - 8 >= Math.min(cardMinWidth, gridWidth),
          ) || 6
      return {
        ...entry,
        columns: COLUMN_ORDER.find((columnCandidate) => (COLUMN_SPAN as any)[columnCandidate] === span),
        rows: Math.max(entry.rows, minRows, cardMinWidth > gridWidth ? 2 : 1),
      }
    }
    const neededSpan = (COLUMN_SPAN as any)[entry.columns],
      rangeMinSpan = cardParams.ranges?.length || nativeKind === 'light' ? 3 : 2,
      span =
        [2, 3, 4, 6].find(
          (spanCandidate) =>
            spanCandidate >= neededSpan &&
            spanCandidate >= rangeMinSpan &&
            ((gridWidth + 8) * spanCandidate) / 6 - 8 >= cardMinWidth,
        ) || 6
    return {
      ...entry,
      columns: COLUMN_ORDER.find((columnCandidate) => (COLUMN_SPAN as any)[columnCandidate] === span),
      rows: Math.max(entry.rows, minRows, cardMinWidth > gridWidth ? 2 : 1),
    }
  }
  function measureRows(measureRecord: any, rowCount: any) {
    const rowStyle = doc.defaultView?.getComputedStyle?.(measureRecord.section)
    if (!rowStyle) return rowCount
    const toPx = (cssValue: any) => Number.parseFloat(cssValue) || 0,
      measured = (fieldNode: any) =>
        fieldNode && !fieldNode.hidden ? Math.max(fieldNode.offsetHeight || 0, fieldNode.scrollHeight || 0) : 0,
      gap = toPx(rowStyle.rowGap),
      descriptionHeight = measured(measureRecord.description),
      titleHeight = measured(measureRecord.title),
      controlHeight = measured(measureRecord.control),
      nativeHeight = measured(measureRecord.nativeRoot)
    let content = nativeHeight
      ? descriptionHeight + nativeHeight + (descriptionHeight && nativeHeight ? gap : 0)
      : ['select', 'number'].includes(measureRecord.item.type)
        ? descriptionHeight + controlHeight + (descriptionHeight && controlHeight ? gap : 0)
        : Math.max(descriptionHeight, titleHeight, controlHeight)
    for (const extraRange of measureRecord.ranges || []) content += measured(extraRange.label) + gap
    for (const field of [measureRecord.confirm, measureRecord.error]) {
      const fieldHeight = measured(field)
      fieldHeight && (content += gap + fieldHeight)
    }
    content +=
      toPx(rowStyle.paddingTop) +
      toPx(rowStyle.paddingBottom) +
      toPx(rowStyle.borderTopWidth) +
      toPx(rowStyle.borderBottomWidth)
    let rows = Math.max(rowCount, Math.ceil((content + 8) / 44))
    const cardSection = measureRecord.section as HTMLElement | undefined
    // 标题换行后 1 行卡会被 36px 行高裁切，scrollHeight 才能反映真实内容高度。
    if (cardSection && cardSection.clientHeight > 0 && cardSection.scrollHeight > cardSection.clientHeight + 1)
      rows = Math.max(rows, Math.ceil((cardSection.scrollHeight + 8) / 44))
    if (measureRecord.item?.type === 'switch' && titleHeight > 16) rows = Math.max(rows, 2)
    return Math.min(8, rows)
  }
  function syncCardMetrics(metricsRecord: any) {
    if (dragState) return
    const fitted = fitLayout(metricsRecord),
      nextColumns = String((COLUMN_SPAN as any)[fitted.columns]),
      nextRows = String(measureRows(metricsRecord, fitted.rows))
    // ResizeObserver 会因自身写入再次触发；值没变就别碰 DOM，避免无限抖动
    metricsRecord.section.style.getPropertyValue('--extra-columns') !== nextColumns &&
      metricsRecord.section.style.setProperty('--extra-columns', nextColumns)
    metricsRecord.section.style.getPropertyValue('--extra-rows') !== nextRows &&
      metricsRecord.section.style.setProperty('--extra-rows', nextRows)
  }
  function equalizePackedRows() {
    if (viewModel.editing || dragState) return
    let used = 0,
      rowCards: any[] = [],
      rowMax = 1
    const flushRow = () => {
      const nextRows = String(rowMax)
      rowCards.forEach((rowCard) => {
        rowCard.section.style.getPropertyValue('--extra-rows') !== nextRows &&
          rowCard.section.style.setProperty('--extra-rows', nextRows)
      })
      used = 0
      rowCards = []
      rowMax = 1
    }
    for (const packedCard of cards as any[]) {
      const cardSpan = Number(packedCard.section.style.getPropertyValue('--extra-columns')) || 2,
        cardRows = Number(packedCard.section.style.getPropertyValue('--extra-rows')) || 1
      used && used + cardSpan > 6 && flushRow()
      rowCards.push(packedCard)
      used += cardSpan
      rowMax = Math.max(rowMax, cardRows)
      used >= 6 && flushRow()
    }
    flushRow()
  }
  function syncPackedGrid() {
    if (dragState) return
    cards.forEach(syncCardMetrics)
    equalizePackedRows()
  }
  const resizeObserver =
    typeof ResizeObserver == 'function'
      ? new ResizeObserver(() => {
          syncPackedGrid(), positionSelectMenu()
        })
      : null
  resizeObserver?.observe(hostElement)
  function applyLayout(layoutItems: any) {
    layoutItems.forEach((itemEntry: any, index: any) => {
      const matchingRecord = cards.find((matchingCard: any) => matchingCard.item.entityId === itemEntry.entityId)
      if (!matchingRecord) return
      const itemFitted = fitLayout(matchingRecord, itemEntry)
      ;(matchingRecord.section.style.order = index),
        matchingRecord.section.style.setProperty('--extra-columns', (COLUMN_SPAN as any)[itemFitted.columns]),
        matchingRecord.section.style.setProperty('--extra-rows', measureRows(matchingRecord, itemFitted.rows))
    })
    equalizePackedRows()
  }
  /** 屏幕阅读器播报：拖拽缩放走到边界（与键盘缩放同一套文案）。 */
  function clearResizeLive() {
    clearTimeout(resizeLiveTimer), (resizeLiveTimer = null), (resizeLiveElement.textContent = '')
  }
  function announceResizeLimit(message: string) {
    clearTimeout(resizeLiveTimer),
      (resizeLiveTimer = null),
      resizeLiveElement.textContent !== message && (resizeLiveElement.textContent = message),
      (resizeLiveTimer = setTimeout(clearResizeLive, 2000)),
      resizeLiveTimer?.unref?.()
  }
  /** 拖拽自动滚动容器：显式传入优先，其次弹窗体 / 扫地机弹窗 / 整卡滚动 / 灯光面板（上游 `Mt`）。 */
  const resolveScrollContainer = () =>
    scrollContainer ||
    hostElement.closest?.('.i3d-popup-body, .i3d-vacuum-popup-body, .scroll-whole-card') ||
    hostElement.closest?.('.i3d-attached-cards') ||
    hostElement.closest?.('.i3d-light-panel')
  function finishDrag(cancelled = false) {
    if (!dragState) return
    const drag = dragState
    drag.resize && clearResizeLive(),
      (dragState = null),
      clearTimeout(drag.timer),
      drag.ghost?.remove?.(),
      drag.section.classList.toggle('is-dragging', false),
      // 排序时被拖动的那张卡是「占位」（透明），拖拽结束要还原。
      drag.section.classList.toggle('is-sort-placeholder', false),
      cards.forEach((otherCard: any) => otherCard.section.classList.toggle('is-drop-target', false))
    const freshLayout = extraLayout(viewModel.item.extraControls),
      appliedLayout =
        !cancelled && drag.active && !drag.resize && drag.lastTarget
          ? moveExtra(drag.layout, drag.item.entityId, drag.lastTarget)
          : drag.layout
    applyLayout(cancelled ? freshLayout : appliedLayout),
      (cancelled || !drag.active) && syncPackedGrid(),
      drag.handle.hasPointerCapture?.(drag.pointerId) && drag.handle.releasePointerCapture(drag.pointerId),
      !cancelled &&
        drag.active &&
        viewModel.editing &&
        JSON.stringify(appliedLayout) !== JSON.stringify(freshLayout) &&
        onLayout(appliedLayout)
  }
  const onEscapeKeydown = (escapeEvent: any) => {
    if (escapeEvent.key !== 'Escape') return
    if (dragState) {
      escapeEvent.preventDefault()
      escapeEvent.stopPropagation()
      finishDrag(true)
      return
    }
    if (cards.some((card: any) => card.numberGesture?.active?.() || card.numberEditing)) {
      escapeEvent.preventDefault()
      escapeEvent.stopPropagation()
      cards.forEach((card: any) => card.cancelNumber?.())
    }
  }
  /** 窗口失焦 / 页面隐藏：结束拖拽并取消正在编辑的数值滑杆（上游 `It` / `Gt`）。 */
  const cancelActiveGestures = () => {
    finishDrag(true)
    cards.forEach((card: any) => card.cancelNumber?.())
  }
  const onWindowBlur = () => cancelActiveGestures()
  const onVisibilityChange = () => {
    doc.hidden && cancelActiveGestures()
  }
  doc.addEventListener?.('keydown', onEscapeKeydown, true)
  defaultView?.addEventListener?.('blur', onWindowBlur)
  doc.addEventListener?.('visibilitychange', onVisibilityChange)
  function bindDrag(handle: any, section: any, dragItem: any, resize: any) {
    handle.addEventListener('pointerdown', (pointerEvent: any) => {
      if (!viewModel.editing || (pointerEvent.button != null && pointerEvent.button !== 0)) return
      ;(pointerEvent.pointerType !== 'touch' || resize) && pointerEvent.preventDefault(),
        pointerEvent.stopPropagation(),
        finishDrag(true),
        (selectedEntityId = dragItem.entityId),
        cards.forEach((selectionCard: any) =>
          selectionCard.section.classList.toggle('is-selected', selectionCard.item.entityId === dragItem.entityId),
        ),
        handle.focus?.({
          preventScroll: true,
        }),
        (pointerEvent.pointerType !== 'touch' || resize) && handle.setPointerCapture(pointerEvent.pointerId)
      const metrics = measureElement(section),
        sectionRect = metrics.rect,
        gridRect = measureElement(hostElement),
        scroller = resolveScrollContainer()
      ;(dragState = {
        handle: handle,
        section: section,
        item: dragItem,
        resize: resize,
        pointerId: pointerEvent.pointerId,
        x: pointerEvent.clientX,
        y: pointerEvent.clientY,
        rect: sectionRect,
        grid: gridRect,
        metrics: metrics,
        scroller: scroller,
        scrollTop: scroller?.scrollTop || 0,
        active: false,
        layout: extraLayout(viewModel.item.extraControls),
        touchReady: resize || pointerEvent.pointerType !== 'touch',
        targets: cards.map((targetCard: any) => ({
          row: targetCard,
          rect: targetCard.section.getBoundingClientRect(),
        })),
      }),
        dragState.touchReady ||
          (dragState.timer = setTimeout(() => {
            dragState?.handle === handle && ((dragState.touchReady = true), section.classList.add('is-dragging'))
          }, 300))
    }),
      handle.addEventListener(
        'touchmove',
        (touchEvent: any) => {
          dragState?.handle === handle && dragState.touchReady && touchEvent.preventDefault()
        },
        {
          passive: false,
        },
      ),
      handle.addEventListener('pointermove', (moveEvent: any) => {
        const gesture = dragState
        if (!gesture || gesture.handle !== handle || moveEvent.pointerId !== gesture.pointerId) return
        const deltaX = moveEvent.clientX - gesture.x,
          deltaY = moveEvent.clientY - gesture.y
        if (!gesture.touchReady) {
          Math.hypot(deltaX, deltaY) > 6 && finishDrag(true)
          return
        }
        if (
          (gesture.handle.hasPointerCapture?.(moveEvent.pointerId) ||
            gesture.handle.setPointerCapture?.(moveEvent.pointerId),
          !gesture.active && Math.hypot(deltaX, deltaY) < 6)
        )
          return
        moveEvent.preventDefault(), (gesture.active = true), section.classList.toggle('is-dragging', true)
        const dragScrollContainer = resolveScrollContainer()
        if (dragScrollContainer) {
          const scrollBounds = dragScrollContainer.getBoundingClientRect()
          moveEvent.clientY > scrollBounds.bottom - 32
            ? (dragScrollContainer.scrollTop += 12)
            : moveEvent.clientY < scrollBounds.top + 32 && (dragScrollContainer.scrollTop -= 12)
        }
        gesture.ghost ||
          ((gesture.ghost = createEl('div')),
          (gesture.ghost.className = resize ? 'i3d-extra-gesture-hint' : 'i3d-extra-sort-ghost'),
          (doc.body || hostElement).append(gesture.ghost))
        const { sx: dragScaleX, sy: dragScaleY } = gesture.metrics
        if (
          (Object.assign(gesture.ghost.style, {
            left: moveEvent.clientX + 12 * dragScaleX + 'px',
            top: moveEvent.clientY + 12 * dragScaleY + 'px',
            transformOrigin: '0 0',
            transform: 'scale(' + dragScaleX + ',' + dragScaleY + ')',
          }),
          resize)
        ) {
          const targetWidth = gesture.metrics.width + deltaX / dragScaleX,
            snappedColumns = COLUMN_ORDER.reduce(
              (best, orderCandidate) =>
                Math.abs(((gesture.grid.width + 8) * (COLUMN_SPAN as any)[orderCandidate]) / 6 - 8 - targetWidth) <
                Math.abs(((gesture.grid.width + 8) * (COLUMN_SPAN as any)[best]) / 6 - 8 - targetWidth)
                  ? orderCandidate
                  : best,
              gesture.item.columns,
            ),
            snappedRows = ['select', 'number'].includes(dragItem.type)
              ? 2
              : Math.abs(deltaY / dragScaleY) < 12
                ? gesture.item.rows
                : gesture.metrics.height + deltaY / dragScaleY >= 58
                  ? 2
                  : 1,
            dragRecord = cards.find((draggedCard: any) => draggedCard.section === section),
            snappedItem = fitLayout(dragRecord, {
              ...dragItem,
              columns: snappedColumns,
              rows: snappedRows,
            })
          ;(gesture.layout = extraLayout(viewModel.item.extraControls).map((layoutCandidate: any) =>
            layoutCandidate.entityId === dragItem.entityId ? snappedItem : layoutCandidate,
          )),
            (gesture.ghost.textContent =
              (
                {
                  3: '1/3 行',
                  4: '2/3 行',
                  1: '半行',
                  2: '整行',
                } as any
              )[snappedItem.columns] +
              ' · ' +
              (snappedItem.rows === 1 ? '36' : '80') +
              'px' +
              (snappedItem.columns !== snappedColumns ? '（内容最小宽度）' : '')),
            gesture.ghost.classList.add('is-size-outline'),
            (gesture.ghost.style.left = gesture.rect.left + 'px'),
            (gesture.ghost.style.top = gesture.rect.top + 'px'),
            (gesture.ghost.style.width =
              ((gesture.grid.width + 8) * (COLUMN_SPAN as any)[snappedItem.columns]) / 6 - 8 + 'px'),
            (gesture.ghost.style.height = 44 * snappedItem.rows - 8 + 'px')
          // 拖拽缩放边界播报：宽度/高度贴边时把命中项合并成一条播报。
          const columnWidth = (columns: any) => ((gesture.grid.width + 8) * (COLUMN_SPAN as any)[columns]) / 6 - 8,
            minimumItem = fitLayout(dragRecord, {
              ...dragItem,
              columns: COLUMN_ORDER[0],
              rows: 1,
            }),
            currentWidth = columnWidth(snappedItem.columns),
            currentHeight = gesture.metrics.height + deltaY / dragScaleY,
            maximumHeight = 44 * measureRows(dragRecord, 2) - 8,
            minimumHeight = 44 * measureRows(dragRecord, 1) - 8,
            hitLimits: string[] = []
          currentWidth > gesture.grid.width + 6 && hitLimits.push('已到最大宽度'),
            currentWidth < columnWidth(minimumItem.columns) - 6 &&
              hitLimits.push(snappedItem.columns !== dragItem.columns ? '已到内容最小宽度' : '已到最小宽度'),
            currentHeight > maximumHeight + 6 && hitLimits.push('已到最大高度'),
            currentHeight < minimumHeight - 6 &&
              hitLimits.push(minimumHeight > 36 ? '已到内容最小高度' : '已到最小高度'),
            hitLimits.length
              ? announceResizeLimit((dragRecord?.title?.textContent || '') + '：' + hitLimits.join('，'))
              : clearResizeLive()
        } else {
          const scrollDeltaY = ((gesture.scroller?.scrollTop || 0) - gesture.scrollTop) * dragScaleY,
            nearestTarget = gesture.targets.reduce((closestTarget: any, candidateTarget: any) => {
              const targetRect = candidateTarget.rect,
                distance = Math.hypot(
                  targetRect.left + targetRect.width / 2 - moveEvent.clientX,
                  targetRect.top - scrollDeltaY + targetRect.height / 2 - moveEvent.clientY,
                )
              return !closestTarget || distance < closestTarget.distance
                ? {
                    ...candidateTarget,
                    distance: distance,
                  }
                : closestTarget
            }, null)
          ;(gesture.lastTarget = nearestTarget?.row.item.entityId),
            cards.forEach((dropCard: any) =>
              dropCard.section.classList.toggle(
                'is-drop-target',
                dropCard === nearestTarget?.row && dropCard.section !== section,
              ),
            )
          const sourceRecord = cards.find((sourceCard: any) => sourceCard.section === section)
          section.classList.toggle('is-sort-placeholder', true)
          // 影子按卡片形状显示：边框 + 卡片宽度，与落点位置视觉对齐（不是一句小标签）。
          Object.assign(gesture.ghost.style, {
            left: gesture.rect.left + 'px',
            top: gesture.rect.top - ((gesture.scroller?.scrollTop || 0) - gesture.scrollTop) * dragScaleY + 'px',
            width: gesture.rect.width + 'px',
          })
          gesture.ghost.textContent =
            (sourceRecord?.title.textContent || '附加功能') + ' → ' + (nearestTarget?.row.title.textContent || '原位置')
        }
      }),
      handle.addEventListener('pointerup', () => finishDrag(false)),
      handle.addEventListener('pointercancel', () => finishDrag(true)),
      handle.addEventListener('lostpointercapture', () => finishDrag(true))
  }
  function stateMatchesHaSource(stateEntry: any) {
    const entryHaSource = stateEntry?.newState?.haSource ?? stateEntry?.haSource
    return typeof trackedHaSource != 'string' || typeof entryHaSource != 'string' || entryHaSource === trackedHaSource
  }
  function filterStatesByHaSource(stateMap: any) {
    if (typeof trackedHaSource != 'string' || !stateMap || typeof stateMap != 'object') return stateMap
    let filteredMap = stateMap
    for (const stateEntityId of Object.keys(stateMap))
      stateMatchesHaSource(stateMap[stateEntityId]) ||
        (filteredMap === stateMap && (filteredMap = { ...stateMap }), delete filteredMap[stateEntityId])
    return filteredMap
  }
  function readState(trackedEntityId: any) {
    const stateEntry = viewModel.states?.[trackedEntityId]
    return stateMatchesHaSource(stateEntry) ? stateEntry?.newState || stateEntry : undefined
  }
  /** 优先使用当前可用状态，否则回落到最近一次可用读数或当前原始状态（上游 `lt`）。 */
  function latestAvailableState(trackedEntityId: any) {
    const entityState = readState(trackedEntityId)
    return entityState && entityState.available !== false && !['unknown', 'unavailable'].includes(entityState.state)
      ? entityState
      : availableStateByEntityId.get(String(trackedEntityId)) || entityState
  }
  function refreshRows() {
    let filteredStates: any
    const catalogCtx = popupCatalogContext(viewModel),
      numberFormats = catalogCtx.numberFormats || viewModel.numberFormats || {},
      catalogMismatch =
        typeof trackedHaSource == 'string' &&
        typeof catalogCtx.popupCatalogSource == 'string' &&
        catalogCtx.popupCatalogSource !== trackedHaSource,
      primaryTitleDeviceNames = [viewModel.item?.label, attributesOf(readState(viewModel.item?.entityId)).friendly_name]
        .filter((candidateName: any) => typeof candidateName == 'string')
        .sort((leftName: string, rightName: string) => rightName.length - leftName.length),
      extraDeviceNameById = new Map<string, any>(
        (viewModel.item?.extraDevices || []).map((extraDeviceEntry: any) => [
          extraDeviceEntry.deviceId,
          extraDeviceEntry.deviceName,
        ]),
      )
    for (const row of cards) {
      const entityState = readState(row.item.entityId),
        stateAttributes = attributesOf(entityState),
        numberFormat = numberFormats[row.item.entityId],
        available = viewModel.item?.modelAvailable !== false && entityUsable(row.item.entityId, entityState)
      // 可用性变化（离线/恢复）时丢弃所有在途请求与草稿，避免旧响应落到新状态上。
      if (row.available !== available) {
        const wasPending = !!(row.pending || row.rangePending)
        row.controlGeneration = (row.controlGeneration || 0) + 1
        row.rangeGeneration = (row.rangeGeneration || 0) + 1
        clearTimeout(row.timer)
        clearTimeout(row.rangeTimer)
        ;(row.pending = false),
          (row.rangePending = false),
          (row.expected = null),
          (row.rangeExpected = null),
          (row.numberEditing = false)
        for (const rangeEntry of row.ranges || []) rangeEntry.draft = null
        row.error.textContent = !available && wasPending ? '设备已离线' : ''
        row.available = available
      }
      // 乐观确认：选项失效/数值超范围或单位变化立即结束等待；状态回报命中期望值才确认完成。
      if (
        row.pending &&
        row.expected != null &&
        (!pendingSelectionStillValid(row, entityState) ||
          (!row.awaitingReselect && expectedStateMatches(row.item.type, entityState?.state, row.expected)))
      ) {
        row.controlGeneration = (row.controlGeneration || 0) + 1
        clearTimeout(row.timer)
        ;(row.pending = false), (row.expected = null), (row.error.textContent = '')
      }
      // 超时后 pending 已结束，但设备可能晚几秒才回报；命中期望值时清掉过期的未响应提示。
      if (
        !row.pending &&
        row.expected != null &&
        row.error.textContent === EXTRA_NO_FEEDBACK_MESSAGE &&
        !row.awaitingReselect &&
        expectedStateMatches(row.item.type, entityState?.state, row.expected)
      ) {
        ;(row.expected = null), (row.error.textContent = '')
      }
      const rawFriendlyName = stateAttributes.friendly_name
      if (typeof rawFriendlyName == 'string' && rawFriendlyName.trim())
        extraTitleByEntityId.set(row.item.entityId, rawFriendlyName)
      const cachedFriendlyName = extraTitleByEntityId.get(row.item.entityId),
        popupDeviceName =
          catalogCtx.popupDeviceNames?.[row.item.entityId]?.trim() || viewModel.item?.deviceName?.trim(),
        titleDeviceNames = [
          ...(row.item.independent || catalogMismatch
            ? []
            : row.item.sourceDeviceId
              ? [
                  catalogCtx.linkedDeviceNames?.[row.item.sourceDeviceId]?.trim() ||
                    extraDeviceNameById.get(row.item.sourceDeviceId),
                ]
              : popupDeviceName
                ? [popupDeviceName]
                : primaryTitleDeviceNames),
          // 弹窗标题已经写了设备名，卡片上再重复一遍会把窄卡挤成多行。
          viewModel.item?.deviceName,
          viewModel.item?.label,
        ].filter((candidateName: any) => typeof candidateName == 'string' && candidateName.trim()),
        configuredLabel = typeof row.item.label == 'string' && row.item.label.trim() ? row.item.label : null
      // 标题只印名字：实体 ID 对用户没有语义，缺名字时才回退到实体 ID。
      if (
        ((row.title.textContent =
          configuredLabel ||
          (cachedFriendlyName && formatExtraEntityTitle(row.item.entityId, cachedFriendlyName, titleDeviceNames)) ||
          (entityState ? row.item.entityId : '正在读取…')),
        (row.title.title = (rawFriendlyName || row.title.textContent) + '\n' + row.item.entityId),
        row.presentationBar
          ? // 状态类卡片（NAS 指标）由调用方给出文案、告警与百分比条。
            (() => {
              const presentation = statePresentation(row.item, entityState, numberFormat ?? null)
              ;(row.status.textContent = presentation.text),
                row.section.classList.toggle('is-warning', !!presentation.warning),
                row.section.classList.toggle('is-unavailable', presentation.available === false),
                (row.presentationBar.hidden = presentation.percent == null),
                (row.presentationBar.style.width = (presentation.percent ?? 0) + '%')
            })()
          : (row.status.textContent =
              extraStateLabel(row.item.entityId, entityState, numberFormat) +
              (available && stateAttributes.unit_of_measurement ? ' ' + stateAttributes.unit_of_measurement : '')),
        (row.status.title = row.status.textContent),
        (row.status.hidden = ['select', 'button'].includes(row.item.type)),
        row.native &&
          ((row.status.hidden = true),
          row.native.update({
            item: {
              id: viewModel.item?.id,
              entityId: row.item.entityId,
              label: row.title.textContent,
              modelAvailable: viewModel.item?.modelAvailable,
            },
            state: entityState,
            states: (filteredStates ??= filterStatesByHaSource(viewModel.states || {})) || {},
            editing: !!viewModel.editing,
            numberFormats: numberFormats,
          }),
          syncCardMetrics(row)),
        row.native || !row.control)
      ) {
        syncCardMetrics(row)
        continue
      }
      ;(row.control.disabled = !!(viewModel.editing || row.pending || !available || actionBusy(row.item))),
        row.item.type === 'button' &&
          (row.control.textContent = available
            ? row.item.entityId.startsWith('scene.')
              ? '运行场景'
              : '执行'
            : '不可用'),
        row.item.type === 'switch' &&
          ((row.control.textContent = ''),
          row.control.setAttribute('role', 'switch'),
          row.control.setAttribute(
            'aria-label',
            (row.title.textContent || row.item.entityId) +
              '，' +
              extraStateLabel(row.item.entityId, entityState, numberFormat),
          ),
          row.control.setAttribute('aria-checked', String(entityState?.state === 'on')),
          row.control.setAttribute('aria-pressed', String(entityState?.state === 'on'))),
        row.item.type === 'switch' &&
          row.item.entityId.startsWith('fan.') &&
          (row.control.disabled ||=
            !fanCapabilities(stateAttributes)[entityState?.state === 'on' ? 'canTurnOff' : 'canTurnOn'])
      if (row.item.type === 'select') {
        const options = stringOptions(stateAttributes.options)
        row.options !== JSON.stringify(options) &&
          (openSelect === row && closeSelect(),
          (row.options = JSON.stringify(options)),
          (row.choices = options.map((optionText) => {
            const button = createEl('button', optionText)
            return (
              (button.type = 'button'),
              (button.value = optionText),
              button.setAttribute('role', 'option'),
              button.addEventListener('click', () => {
                row.control.disabled || (closeSelect(true), (row.control.value = optionText), row.submit())
              }),
              button
            )
          })),
          row.menu.replaceChildren(...row.choices))
        ;(row.control.value = row.pending && row.expected != null ? row.expected : available ? entityState.state : ''),
          (row.control.disabled ||= !options.length),
          (row.control.textContent =
            row.pending && row.expected != null
              ? String(row.expected)
              : available
                ? entityState.state
                : extraStateLabel(row.item.entityId, entityState, numberFormat))
        for (const choiceButton of row.choices)
          choiceButton.setAttribute('aria-selected', String(choiceButton.value === row.control.value))
        row.control.disabled && openSelect === row && closeSelect()
      }
      if (row.item.type === 'number') {
        const { min: min, max: max, step: step } = numberConstraints(entityState),
          numericState = haNumber(entityState?.state)
        ;(row.control.min = min ?? ''),
          (row.control.max = max ?? ''),
          (row.control.step = step ?? ''),
          (row.control.disabled ||= min === null || max === null || min > max || !(step! > 0) || numericState === null)
        row.numberGesture?.active?.() || (row.numberEditing = false)
        if (!row.numberEditing)
          row.control.value =
            row.pending && row.expected != null
              ? row.expected
              : available && numericState !== null
                ? numericState
                : (min ?? 0)
        const displayedValue = row.numberEditing ? row.control.value : row.pending ? row.expected : numericState
        ;(row.status.textContent =
          available && numericState !== null
            ? formatHANumber(displayedValue, numberFormat) +
              (stateAttributes.unit_of_measurement ? ' ' + stateAttributes.unit_of_measurement : '')
            : extraStateLabel(row.item.entityId, entityState, numberFormat)),
          row.control.setAttribute('aria-valuetext', row.status.textContent)
      }
      for (const rangeEntry of row.ranges || []) {
        const rangeInfo = extraRanges(row.item.entityId, entityState).find(
          (rangeCandidate) => rangeCandidate.key === rangeEntry.key,
        )
        if (
          row.rangeExpected?.key === rangeEntry.key &&
          (Math.abs((rangeInfo?.value ?? Infinity) - row.rangeExpected.value) < 1 || !available)
        ) {
          row.rangeGeneration = (row.rangeGeneration || 0) + 1
          clearTimeout(row.rangeTimer)
          ;(row.rangePending = false),
            (row.rangeExpected = null),
            (row.error.textContent = available ? '' : '设备已离线')
        }
        rangeEntry.input.disabled = !!(viewModel.editing || row.rangePending || !available || !rangeInfo)
        const displayedRange =
          rangeEntry.draft ??
          (row.rangePending && row.rangeExpected?.key === rangeEntry.key ? row.rangeExpected.value : rangeInfo?.value)
        if (rangeInfo) {
          rangeEntry.input.value = String(displayedRange ?? rangeInfo.min)
          syncHtmlRangeProgress(rangeEntry.input)
        }
        rangeEntry.output.textContent = rangeInfo
          ? rangeEntry.labelText + ' ' + (displayedRange ?? '暂无读数')
          : rangeEntry.labelText + ' —'
      }
      syncCardMetrics(row)
    }
    equalizePackedRows()
    // 首轮测量时卡片宽度可能尚未稳定，标题换行后再按最终尺寸补一次行数。
    doc.defaultView?.requestAnimationFrame?.(() => {
      if (dragState) return
      syncPackedGrid()
    })
  }
  /** 清空所有卡片与在途交互（上游 `yt`）：切换来源设备 / 隐藏弹窗 / 配置变更时调用。 */
  function resetActions() {
    if (rafId !== null) {
      defaultView?.cancelAnimationFrame?.(rafId)
      rafId = null
    }
    closeSelect()
    finishDrag(true)
    clearResizeLive()
    resizeObserver?.disconnect()
    for (const cleanupCard of cards as any[]) {
      cleanupCard.numberGesture?.cancel?.()
      clearTimeout(cleanupCard.timer)
      clearTimeout(cleanupCard.rangeTimer)
      cleanupCard.native?.dispose?.()
      cleanupCard.releaseFeedback?.()
    }
    layoutSignature = ''
    generation++
    cards = []
    hostElement.replaceChildren()
  }
  function update(nextViewModel: any) {
    const contextSignature = (candidate: any) =>
      JSON.stringify([
        candidate?.item?.id,
        candidate?.item?.deviceId,
        candidate?.item?.floorId,
        candidate?.item?.modelId,
      ])
    const nextHaSource = (nextViewModel.catalogContext ?? nextViewModel).haSource
    if (typeof nextHaSource == 'string' && nextHaSource !== trackedHaSource) {
      if (trackedHaSource !== undefined || extraTitleByEntityId.size || availableStateByEntityId.size) {
        resetActions()
        extraTitleByEntityId.clear()
        availableStateByEntityId.clear()
        trackedHaSource = undefined
      }
      trackedHaSource = nextHaSource
    }
    if (contextSignature(viewModel) !== contextSignature(nextViewModel)) {
      extraTitleByEntityId.clear()
      availableStateByEntityId.clear()
    }
    viewModel = nextViewModel
    // 面板不可见时不重排卡片，避免隐藏状态下的无谓布局与测量
    if (!isVisible) return
    const layout = extraLayout(nextViewModel.item?.extraControls || []),
      activeEntityIds = new Set(layout.map((layoutEntry: any) => layoutEntry.entityId))
    for (const cachedEntityId of [...availableStateByEntityId.keys()])
      activeEntityIds.has(cachedEntityId) || availableStateByEntityId.delete(cachedEntityId)
    for (const layoutEntry of layout) {
      const entityState = readState(layoutEntry.entityId)
      if (
        entityState &&
        (entityState.available !== false || entityState.availabilityReason === 'unknown') &&
        entityState.state !== 'unavailable' &&
        (entityState.state !== 'unknown' || !availableStateByEntityId.has(String(layoutEntry.entityId)))
      )
        availableStateByEntityId.set(String(layoutEntry.entityId), {
          ...entityState,
          attributes: { ...attributesOf(entityState) },
        })
    }
    const signature = JSON.stringify([
        contextSignature(nextViewModel),
        layout
          .map((layoutEntry: any) => {
            const { columns: _columns, rows: _rows, ...restEntry } = layoutEntry
            return [
              restEntry,
              nativeExtraKind(restEntry.entityId, latestAvailableState(restEntry.entityId)),
              extraRanges(restEntry.entityId, latestAvailableState(restEntry.entityId)).map(
                ({ value: optionValue, ...restEntryRange }: any) => restEntryRange,
              ),
            ]
          })
          .sort((leftEntry: any, rightEntry: any) => leftEntry[0].entityId.localeCompare(rightEntry[0].entityId)),
        !!nextViewModel.editing,
      ]),
      controlSignature = JSON.stringify(layout),
      layoutChanged = controlSignature !== previousLayoutSignature
    if (dragState && layoutChanged) finishDrag(true)
    const scroller = resolveScrollContainer(),
      scrollTopSnapshot = layoutChanged ? scroller?.scrollTop : null
    hostElement.hidden = !layout.length
    if (signature !== layoutSignature) {
      resetActions()
      layoutSignature = signature
      resizeObserver?.observe(hostElement)
      for (const control of layout) {
        const cardSection = createEl('section')
        if (
          ((cardSection.className = 'i3d-climate-option-group i3d-extra-card i3d-extra-' + control.type),
          cardSection.style.setProperty('--extra-columns', (COLUMN_SPAN as any)[control.columns]),
          cardSection.style.setProperty('--extra-rows', control.rows),
          nextViewModel.editing)
        ) {
          const dragHandle = createEl('button', '⠿')
          ;(dragHandle.type = 'button'),
            (dragHandle.className = 'i3d-extra-drag'),
            dragHandle.setAttribute('aria-label', '调整顺序 ' + control.entityId),
            (dragHandle.title = '拖动排序，方向键移动，Esc取消'),
            cardSection.classList.toggle('is-selected', selectedEntityId === control.entityId),
            cardSection.addEventListener('click', () => {
              ;(selectedEntityId = control.entityId),
                cards.forEach((listCard: any) =>
                  listCard.section.classList.toggle('is-selected', listCard.section === cardSection),
                )
            }),
            bindDrag(dragHandle, cardSection, control, false),
            bindDrag(cardSection, cardSection, control, false),
            dragHandle.addEventListener('keydown', (dragKeyEvent: any) => {
              if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(dragKeyEvent.key)) return
              dragKeyEvent.preventDefault()
              const controlIndex = layout.findIndex((controlEntry: any) => controlEntry.entityId === control.entityId),
                neighbour = layout[controlIndex + (['ArrowLeft', 'ArrowUp'].includes(dragKeyEvent.key) ? -1 : 1)]
              neighbour && onLayout(moveExtra(layout, control.entityId, neighbour.entityId))
            })
          const resizeHandle = createEl('button', '↘')
          ;(resizeHandle.type = 'button'),
            (resizeHandle.className = 'i3d-extra-resize'),
            resizeHandle.setAttribute('aria-label', '调整大小 ' + control.entityId),
            resizeHandle.setAttribute('aria-description', '拖动实时调整大小，松手保存，Esc取消，方向键调整'),
            (resizeHandle.title = '拖动调整：1/3行、2/3行、半行、整行；36/80px；Esc取消，方向键调整')
          const emitResize = (nextColumns: any, nextRows: any) => {
            viewModel.editing &&
              onLayout(
                extraLayout(
                  extraLayout(viewModel.item.extraControls).map((layoutControl: any) =>
                    layoutControl.entityId === control.entityId
                      ? {
                          ...layoutControl,
                          columns: nextColumns,
                          rows: nextRows,
                        }
                      : layoutControl,
                  ),
                ),
              )
          }
          bindDrag(resizeHandle, cardSection, control, true),
            resizeHandle.addEventListener('keydown', (resizeKeyEvent: any) => {
              if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(resizeKeyEvent.key)) return
              resizeKeyEvent.preventDefault()
              const resizeRecord = cards.find((resizeCard: any) => resizeCard.section === cardSection)
              if (!resizeRecord) return
              const currentItem = resizeRecord.item,
                columnIndex = COLUMN_ORDER.indexOf(currentItem.columns),
                requestedColumns =
                  resizeKeyEvent.key === 'ArrowLeft'
                    ? COLUMN_ORDER[Math.max(0, columnIndex - 1)]
                    : resizeKeyEvent.key === 'ArrowRight'
                      ? COLUMN_ORDER[Math.min(COLUMN_ORDER.length - 1, columnIndex + 1)]
                      : currentItem.columns,
                requestedRows =
                  resizeKeyEvent.key === 'ArrowUp' ? 1 : resizeKeyEvent.key === 'ArrowDown' ? 2 : currentItem.rows,
                // 方向键同样要过 `fitLayout`：内容装不下时自动放大并提示已到边界（`purifier-extras.js` 的键盘缩放分支）。
                fittedNext = fitLayout(resizeRecord, {
                  ...currentItem,
                  columns: requestedColumns,
                  rows: requestedRows,
                }),
                fittedCurrent = fitLayout(resizeRecord, currentItem),
                fittedMinimum = fitLayout(resizeRecord, {
                  ...currentItem,
                  columns: COLUMN_ORDER[0],
                  rows: 1,
                }),
                currentHeight = measureRows(resizeRecord, fittedCurrent.rows),
                nextHeight = measureRows(resizeRecord, fittedNext.rows),
                limitMessage =
                  resizeKeyEvent.key === 'ArrowLeft' &&
                  fittedCurrent.columns === fittedNext.columns &&
                  fittedNext.columns === fittedMinimum.columns
                    ? '已到内容最小宽度'
                    : resizeKeyEvent.key === 'ArrowRight' && fittedCurrent.columns === 2
                      ? '已到最大宽度'
                      : resizeKeyEvent.key === 'ArrowUp' && currentHeight === nextHeight
                        ? '已到内容最小高度'
                        : resizeKeyEvent.key === 'ArrowDown' && currentHeight === nextHeight
                          ? '已到最大高度'
                          : ''
              emitResize(fittedNext.columns, requestedRows)
              limitMessage
                ? announceResizeLimit((resizeRecord.title.textContent || '') + '：' + limitMessage)
                : clearResizeLive()
            }),
            cardSection.append(dragHandle, resizeHandle),
            cardSection.classList.add('is-layout-editing')
        }
        const titleElement = createEl('h4'),
          statusElement = createEl('p'),
          errorElement = createEl('p')
        errorElement.setAttribute('role', 'status'), (errorElement.className = 'i3d-climate-error')
        const configuredType = extraTypes(control.entityId).includes(control.type) ? control.type : 'state',
          nativeKind = nativeExtraKind(control.entityId, latestAvailableState(control.entityId)),
          controlType = nativeKind ? 'panel' : configuredType,
          controlElement =
            nativeKind || controlType === 'state'
              ? null
              : createEl(
                  controlType === 'number' ? 'input' : 'button',
                  // 场景实体不是"执行"，用户心智里是"运行场景"（`purifier-extras.js`）。
                  String(control.entityId).startsWith('scene.') ? '运行场景' : '执行',
                ),
          cardState: PurifierCard = {
            item: {
              ...control,
              type: controlType,
            },
            section: cardSection,
            title: titleElement,
            status: statusElement,
            error: errorElement,
            control: controlElement,
            pending: false,
            controlGeneration: 0,
            rangeGeneration: 0,
            numberEditing: false,
          }
        cards.push(cardState)
        const descriptionElement = createEl('div')
        ;(cardState.description = descriptionElement),
          (descriptionElement.className = 'i3d-extra-description'),
          descriptionElement.append(titleElement, statusElement),
          cardSection.append(descriptionElement)
        // 状态类卡片追加百分比条（NAS 用量/温度等），由 `statePresentation` 提供。
        if (statePresentation && controlType === 'state') {
          const presentationBarElement = createEl('i')
          ;(cardState.presentationBar = presentationBarElement),
            (presentationBarElement.className = 'i3d-extra-state-bar'),
            cardSection.append(presentationBarElement)
        }
        if (nativeKind) {
          cardSection.classList.add('i3d-extra-native')
          const headerControlsElement = createEl('div')
          headerControlsElement.className = 'i3d-extra-header-controls'
          descriptionElement.append(headerControlsElement)
          const nativeRootElement = createEl('div')
          nativeRootElement.className = 'i3d-extra-native-root'
          cardSection.append(nativeRootElement)
          cardState.nativeRoot = nativeRootElement
          cardState.native = createNativeExtraPanel({
            element: nativeRootElement,
            headerControls: headerControlsElement,
            feedbackSlot,
            kind: nativeKind,
            onControl: onControl,
            onResize: () => syncCardMetrics(cardState),
          })
        }
        if (controlElement) {
          const cardGeneration = generation
          controlElement.setAttribute('aria-label', control.label || control.entityId)
          if (controlType === 'number') {
            controlElement.type = 'range'
            controlElement.classList.add('i3d-aligned-range')
          } else {
            controlElement.className = 'i3d-climate-choice'
            controlElement.type = 'button'
          }
          cardState.submit = async () => {
            if (
              cardGeneration !== generation ||
              controlElement.disabled ||
              actionBusy(cardState.item) ||
              !isVisible ||
              viewModel.editing ||
              viewModel.item?.modelAvailable === false ||
              cardState.pending
            )
              return
            cardState.numberEditing = false
            const generationAtSend = generation,
              requestGeneration = (cardState.controlGeneration = (cardState.controlGeneration || 0) + 1)
            try {
              const liveState = readState(control.entityId),
                command = extraCommand(cardState.item, liveState, controlElement.value)
              // 共享开关（主弹窗电源键）由主面板维护 pending；卡片只透传并等待结果。
              if (controlType === 'switch' && sharedSwitch?.(control.entityId)) {
                errorElement.textContent = ''
                await onControl(command)
                return
              }
              ;(cardState.expected =
                controlType === 'switch'
                  ? command.service === 'turn_on'
                    ? 'on'
                    : 'off'
                  : controlType === 'select'
                    ? command.data.option
                    : controlType === 'number'
                      ? command.data.value
                      : null),
                controlType === 'number' &&
                  ((cardState.expectedUnit = attributesOf(liveState).unit_of_measurement), undefined),
                (cardState.awaitingReselect = controlType === 'select' && cardState.expected === liveState?.state),
                (cardState.pending = true),
                (errorElement.textContent = ''),
                refreshRows(),
                await onControl(command)
              if (generationAtSend !== generation || requestGeneration !== cardState.controlGeneration) return
              cardState.awaitingReselect = false
              if (controlType === 'button') {
                cardState.pending = false
                errorElement.textContent = ''
              } else if (cardState.pending) {
                errorElement.textContent = ''
                cardState.timer = setTimeout(() => {
                  if (generationAtSend !== generation || requestGeneration !== cardState.controlGeneration) return
                  // 超时只结束转圈，期望值留给迟到回执核对。
                  ;(cardState.pending = false),
                    (errorElement.textContent = EXTRA_NO_FEEDBACK_MESSAGE),
                    refreshRows()
                }, interaction3dControlTimeout())
                cardState.timer.unref?.()
              }
            } catch (error: any) {
              generationAtSend === generation &&
                requestGeneration === cardState.controlGeneration &&
                ((cardState.pending = false),
                (cardState.expected = null),
                (errorElement.textContent = error.message || '操作失败'))
            } finally {
              generationAtSend === generation && requestGeneration === cardState.controlGeneration && refreshRows()
            }
          }
          if (controlType === 'select') {
            controlElement.classList.add('i3d-extra-select-trigger')
            controlElement.setAttribute('aria-haspopup', 'listbox')
            controlElement.setAttribute('aria-expanded', 'false')
            const menuElement = createEl('div')
            ;(cardState.menu = menuElement),
              (cardState.choices = []),
              (menuElement.className = 'i3d-extra-select-menu'),
              menuElement.setAttribute('popover', 'auto'),
              menuElement.setAttribute('role', 'listbox'),
              menuElement.setAttribute('aria-label', (control.label || control.entityId) + ' 选项'),
              (menuElement.hidden = true),
              cardSection.append(controlElement, menuElement),
              controlElement.addEventListener('click', () => openSelectMenu(cardState)),
              controlElement.addEventListener('keydown', (triggerKeyEvent: any) => {
                ;['ArrowDown', 'ArrowUp'].includes(triggerKeyEvent.key) &&
                  (triggerKeyEvent.preventDefault(), openSelectMenu(cardState))
              }),
              menuElement.addEventListener('toggle', (toggleEvent: any) => {
                toggleEvent.newState === 'closed' && openSelect === cardState && closeSelect()
              }),
              menuElement.addEventListener('keydown', (menuKeyEvent: any) => {
                if (menuKeyEvent.key === 'Escape') {
                  menuKeyEvent.preventDefault(), menuKeyEvent.stopPropagation(), closeSelect(true)
                  return
                }
                if (menuKeyEvent.key === 'Tab') {
                  closeSelect(true)
                  return
                }
                if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(menuKeyEvent.key)) return
                menuKeyEvent.preventDefault()
                const activeIndex = cardState.choices.indexOf(doc.activeElement),
                  choiceCount = cardState.choices.length,
                  nextIndex =
                    menuKeyEvent.key === 'Home'
                      ? 0
                      : menuKeyEvent.key === 'End'
                        ? choiceCount - 1
                        : (activeIndex + (menuKeyEvent.key === 'ArrowDown' ? 1 : -1) + choiceCount) % choiceCount
                cardState.choices[nextIndex]?.focus?.()
              })
          } else if (controlType === 'button') {
            const confirmElement = createEl('div')
            ;(confirmElement.className = 'i3d-extra-confirm'), (confirmElement.hidden = true)
            const confirmText = createEl('span', '确认执行此操作？'),
              confirmButton = createEl('button', '确认'),
              cancelButton = createEl('button', '取消')
            ;(confirmButton.type = cancelButton.type = 'button'),
              confirmButton.addEventListener('click', () => {
                ;(confirmElement.hidden = true), cardState.submit()
              }),
              cancelButton.addEventListener('click', () => {
                ;(confirmElement.hidden = true), syncCardMetrics(cardState), controlElement.focus?.()
              }),
              confirmElement.append(confirmText, confirmButton, cancelButton),
              (cardState.confirm = confirmElement),
              controlElement.addEventListener('click', () => {
                !viewModel.editing &&
                  !controlElement.disabled &&
                  ((confirmElement.hidden = false), syncCardMetrics(cardState))
              })
            cardSection.append(controlElement, cardState.confirm)
          } else if (controlType === 'number') {
            const captureNumberSignature = () => {
                const liveState = readState(control.entityId)
                return JSON.stringify([
                  control.entityId,
                  numberConstraints(liveState),
                  attributesOf(liveState).unit_of_measurement,
                ])
              },
              restoreNumber = () => {
                cardState.numberEditing = false
                refreshRows()
              }
            cardState.numberGesture = bindRangeGesture(controlElement, {
              enabled: () => isVisible && cardGeneration === generation && !controlElement.disabled,
              capture: () => {
                const signature = captureNumberSignature()
                return () => signature === captureNumberSignature()
              },
              preview: () => {
                cardState.numberEditing = true
                refreshRows()
              },
              restore: restoreNumber,
              commit: cardState.submit,
            })
            cardState.cancelNumber = () => {
              if (!cardState.numberGesture?.active?.() && !cardState.numberEditing) return
              cardState.numberGesture?.cancel?.()
              restoreNumber()
            }
            const rangeRailElement = createEl('span')
            ;(rangeRailElement.className = 'i3d-aligned-range hb-rail-shell i3d-compact-rail'),
              rangeRailElement.append(controlElement),
              cardSection.append(rangeRailElement)
          } else {
            // 开关卡片此前只渲染拨钮，没有绑定 click，点下去不会下发 turn_on / turn_off。
            controlElement.addEventListener('click', () => {
              void cardState.submit()
            })
            cardSection.append(controlElement)
          }
        }
        if (((cardState.ranges = []), controlType === 'switch'))
          for (const rangeSpec of extraRanges(control.entityId, latestAvailableState(control.entityId))) {
            const rangeLabel = createEl('label'),
              rangeOutput = createEl('span'),
              rangeInput = createEl('input'),
              rangeEntry: any = {
                key: rangeSpec.key,
                labelText: rangeSpec.label,
                label: rangeLabel,
                output: rangeOutput,
                input: rangeInput,
                draft: null,
              }
            ;(rangeLabel.className = 'i3d-extra-range i3d-aligned-range i3d-compact-rail'),
              (rangeInput.type = 'range'),
              rangeInput.classList.add('i3d-aligned-range'),
              (rangeInput.min = rangeSpec.min),
              (rangeInput.max = rangeSpec.max),
              (rangeInput.step = rangeSpec.step),
              (rangeInput.value = rangeSpec.value),
              syncHtmlRangeProgress(rangeInput),
              rangeInput.setAttribute('aria-label', control.entityId + ' ' + rangeSpec.label),
              rangeInput.addEventListener('input', () => {
                if (rangeInput.disabled) return
                rangeEntry.draft = Number(rangeInput.value)
                syncHtmlRangeProgress(rangeInput)
                rangeOutput.textContent = rangeSpec.label + ' ' + rangeInput.value
              })
            for (const resetEvent of ['blur', 'pointercancel'])
              rangeInput.addEventListener(resetEvent, () => {
                rangeEntry.draft = null
                refreshRows()
              })
            rangeInput.addEventListener('change', async () => {
              if (!isVisible || viewModel.editing || viewModel.item?.modelAvailable === false || cardState.rangePending)
                return
              const rangeGenerationAtSend = generation,
                rangeRequestGeneration = (cardState.rangeGeneration = (cardState.rangeGeneration || 0) + 1)
              try {
                const rangeCommand = extraRangeCommand(
                  cardState.item,
                  readState(control.entityId),
                  rangeSpec.key,
                  rangeInput.value,
                )
                ;(cardState.rangePending = true),
                  (cardState.rangeExpected = {
                    key: rangeSpec.key,
                    value: Number(rangeInput.value),
                  }),
                  (rangeEntry.draft = null),
                  (errorElement.textContent = ''),
                  refreshRows(),
                  await onControl(rangeCommand)
                rangeGenerationAtSend === generation &&
                  rangeRequestGeneration === cardState.rangeGeneration &&
                  cardState.rangePending &&
                  ((errorElement.textContent = ''),
                  (cardState.rangeTimer = setTimeout(() => {
                    rangeGenerationAtSend === generation &&
                      rangeRequestGeneration === cardState.rangeGeneration &&
                      ((cardState.rangePending = false),
                      (errorElement.textContent = EXTRA_NO_FEEDBACK_MESSAGE),
                      refreshRows())
                  }, interaction3dControlTimeout())),
                  cardState.rangeTimer.unref?.())
              } catch (rangeError: any) {
                rangeGenerationAtSend === generation &&
                  rangeRequestGeneration === cardState.rangeGeneration &&
                  ((rangeEntry.draft = null),
                  (cardState.rangePending = false),
                  (cardState.rangeExpected = null),
                  (errorElement.textContent = rangeError.message || '调节失败'))
              } finally {
                rangeGenerationAtSend === generation &&
                  rangeRequestGeneration === cardState.rangeGeneration &&
                  refreshRows()
              }
            }),
              rangeLabel.append(rangeOutput, rangeInput),
              cardSection.append(rangeLabel),
              cardState.ranges.push(rangeEntry)
          }
        cardSection.append(errorElement), hostElement.append(cardSection)
        for (const observedNode of [
          descriptionElement,
          controlElement,
          cardState.nativeRoot,
          errorElement,
          cardState.confirm,
        ])
          observedNode && resizeObserver?.observe(observedNode)
      }
    } else if (layoutChanged) {
      // 仅顺序 / 列宽 / 行数变化时复用既有卡片，保留在途 pending 与输入焦点（上游 Kt 的复用分支）。
      const cardsByEntityId = new Map<string, any>(
          cards.map((existingCard: any): [string, any] => [String(existingCard.item.entityId), existingCard]),
        ),
        activeElement = doc.activeElement
      cards = layout
        .map((control: any, index: number) => {
          const existingCard: any = cardsByEntityId.get(String(control.entityId))
          if (!existingCard) return null
          existingCard.item = control
          hostElement.children[index] !== existingCard.section &&
            hostElement.insertBefore(existingCard.section, hostElement.children[index] || null)
          existingCard.section.style.order = index
          return existingCard
        })
        .filter(Boolean) as any[]
      activeElement &&
        doc.activeElement !== activeElement &&
        hostElement.contains?.(activeElement) &&
        activeElement.focus?.({ preventScroll: true })
    }
    previousLayoutSignature = controlSignature
    refreshRows()
    if (layoutChanged && scrollTopSnapshot != null && scroller) scroller.scrollTop = scrollTopSnapshot
  }
  return {
    update: update,
    refreshActions: refreshRows,
    resetActions: resetActions,
    /** 弹窗隐藏时暂停卡片重排；重新可见时立即按最新状态重算。 */
    setVisible(nextVisible: boolean) {
      if (isVisible === nextVisible) return
      isVisible = nextVisible
      if (isVisible) update(viewModel)
      else closeSelect(), cancelActiveGestures()
    },
    dispose() {
      defaultView?.removeEventListener?.('resize', positionSelectMenu)
      defaultView?.removeEventListener?.('blur', onWindowBlur)
      doc.removeEventListener?.('visibilitychange', onVisibilityChange)
      doc.removeEventListener?.('pointerdown', onDocumentPointerDown)
      doc.removeEventListener?.('scroll', onDocumentScroll, true)
      doc.removeEventListener?.('keydown', onEscapeKeydown, true)
      isVisible = false
      availableStateByEntityId.clear()
      extraTitleByEntityId.clear()
      trackedHaSource = undefined
      resetActions()
    },
  }
}
