import { bathHeaterState } from '../bath-heater/bath-heater'
import { purifierState } from '../purifier/purifier-state'
import { fanSpeedColumns, resolveFanBindingState } from '../fan/fan'
import { domElement } from '@/studio/shared/util/dom'
import { syncHtmlRangeProgress } from '@/studio/shared/util/range-progress'
import { createRangeFeedback } from '@/studio/shared/util/control-timeout'
import { createPopupPickers } from '@/studio/shared/util/select-picker'
import { createPopupFeedback } from '@/studio/shared/util/popup-feedback'
import { createStageDeviceVisual, resolveClimateVisualKind } from '../../core/stage-device-visual'
import { haNumber, attributesOf, featureFlags, stringOptions, fanCapabilities } from '../device/device-primitives'
import * as climateRendererModule from '@/studio/shared/device'
import * as waterHeaterRendererModule from '@/studio/shared/device'
import { createPurifierExtras, popupCatalogContext } from './climate-extras'
import { setValueTone, type ValueTone } from '../device/semantic-resolver'
import { exhaustFanState } from '../../contracts/fan-state'
export {
  floorHeatingSourceAllowed,
  floorHeatingState,
  heatingBoilerIsHeating,
} from './underfloor-heating-state'

/** 取暖壁挂炉的用户文案（climate-panel.js + config-editor.js 采暖段）。 */

export const BOILER_COPY = Object.freeze({
  /** 设备类型名（目录卡片 / 图例 / 面板标题）。 */
  label: '取暖壁挂炉',
  /** 面板 aria 标签（与「空调/浴霸」同构）。 */
  panelLabel: '取暖壁挂炉控制',
  /** 制热态。 */
  heating: '正在制热',

  /** 配置段。 */
  pickPrimaryEntity: '选择采暖主实体',
  primaryEntityHint: '采暖主实体控制本层地暖。盘管按室内地面自动排列，庭院和楼板洞口留空。',
  underfloorToggle: '制热时显示本层地暖盘管',
  heatingPanelStyleThermostat: '温控卡',
  heatingPanelStyleClimate: '空调卡',

  /** 浴霸联动的前置条件（与壁挂炉同属「本层采暖设备」提示）。 */
  needBathHeaterModel: '请先在本层添加浴霸模型',
  bathHeaterMountHint: '浴霸顶部安装面距本层地面的高度，灯面和出风格栅朝下。',
})

/** 是否是采暖壁挂炉。两条判据都要认：`climateType` 是配置里的显式声明，而旧数据里壁挂炉只被分到`boiler` kind（没有 `climateType`），只看一个会漏掉一半设备。 */
function isHeatingBoiler(
  item: { climateType?: string; climateKind?: string; type?: string; heatingBoiler?: boolean } | null,
): boolean {
  if (!item) return false
  return (
    item.heatingBoiler === true ||
    item.climateType === 'heating-boiler' ||
    item.climateKind === 'boiler' ||
    item.type === 'heating-boiler'
  )
}

/** 壁挂炉是否在制热。 */
function isBoilerHeating(
  deviceState: {
    hvacAction?: string
    action?: string
    mode?: string
    state?: string
  } | null,
): boolean {
  const action = String(deviceState?.hvacAction ?? deviceState?.action ?? '').toLowerCase()
  if (action) return action === 'heating' || action === 'heat'
  const mode = String(deviceState?.mode ?? deviceState?.state ?? '').toLowerCase()
  return mode === 'heat' || mode === 'heating'
}

/** 面板标题：壁挂炉用专属 aria，其余沿用调用方给的名字。 */

/** 壁挂炉面板形态：只有显式 'climate' 才按空调卡处理（缺省/脏值/旧枚举都按温控卡）。 */
export function heatingPanelStyleOf(
  item: { heatingPanelStyle?: unknown } | null | undefined,
): 'climate' | 'thermostat' {
  return item?.heatingPanelStyle === 'climate' ? 'climate' : 'thermostat'
}

/** 温控卡形态：壁挂炉要隐藏「风速 / 摆风 / 左右摆风」三组。 */

/** 温控卡形态下不显示的选项组：风速与摆风是空调专属，壁挂炉露出来只会误操作。 */
const THERMOSTAT_HIDDEN_FIELDS: ReadonlyArray<string> = ['fanMode', 'swingMode', 'horizontalSwingMode']

/** 把面板形态落到 DOM `dataset.heatingPanelStyle`（面板 DOM 在设备间复用，非壁挂炉要清掉）。 */
function syncHeatingPanelStyle(
  rootElement: HTMLElement,
  item: Parameters<typeof isHeatingBoiler>[0] & { heatingPanelStyle?: unknown },
): void {
  const style = isHeatingBoiler(item) ? heatingPanelStyleOf(item) : ''
  if (style) rootElement.dataset.heatingPanelStyle = style
  else delete rootElement.dataset.heatingPanelStyle
}
const formatSwingModeLabel = (swingModeKey: any, swingDirection: any = undefined) =>
    (
      ({
        on: '开启',
        off: '关闭',
        middle: '居中',
      }) as Record<string, string>
    )[swingModeKey] || climateSwingModeLabel(swingModeKey, swingDirection),
  fanModeLabels = {
    auto: '自动',
    low: '低风',
    medium: '中风',
    high: '高风',
    middle: '中风',
    quiet: '静音',
    silent: '静音',
    turbo: '强劲',
    diffuse: '柔风',
    focus: '集中',
  },
  purifierPresetLabels = {
    auto: '自动',
    silent: '静音',
    quiet: '静音',
    low: '低',
    medium: '中',
    middle: '中',
    high: '高',
    turbo: '强劲',
    sleep: '睡眠',
    favorite: '最爱',
    favorite_level: '最爱',
    strong: '强劲',
    normal: '标准',
    natural: '自然风',
  }
/** 面板的宿主元素与回调； */
type ClimatePanelOptions = {
  element?: any
  onControl?: (...args: any[]) => any
  onLayout?: (...args: any[]) => any
  modeHistory?: any
  /** 宿主已经装好的反馈聚合区（`createPopupFeedback` 实例）；缺省时面板自建。 */
  feedbackSlot?: any
}
/** 面板视图模型由 stage 的 update() 注入：字段是运行时状态袋，按实际访问到的键显式列出并全部可选。 */
type ClimatePanelViewModel = {
  item?: any
  states?: any
  editing?: any
  busy?: any
  state?: any
  error?: any
  /** 实体 → HA 显示精度（`number-formats` 通道）。 */
  numberFormats?: Record<string, number>
  /** 弹窗目录上下文（设备目录名 + HA 来源 + 精度），由舞台随状态/目录消息下发。 */
  catalogContext?: Record<string, any>
}
type ClimateStateBranch = ReturnType<typeof climateState>
/** 三分支键的并集。 */
type ClimateStateKeys<Branch> = Branch extends unknown ? keyof Branch : never
/** 某个键在各分支中出现的类型的并集。 */
type ClimateStateValue<Key extends PropertyKey, Branch> = Branch extends unknown
  ? Key extends keyof Branch
    ? Branch[Key]
    : never
  : never
/** climateState() 按实体类型返回三个分支（热水器/净化器/空调），每个分支只带本分支的能力字段； */
type ClimateDeviceState = {
  [Key in ClimateStateKeys<ClimateStateBranch>]?: ClimateStateValue<Key, ClimateStateBranch>
}
export function createClimatePanel({
  element: hostElement,
  feedbackSlot: hostFeedbackSlot,
  onControl: onControl = async () => {},
  onLayout: onLayout = () => {},
  modeHistory: modeHistory = createClimateModeHistory(),
}: ClimatePanelOptions = {}) {
  const document = hostElement?.ownerDocument || globalThis.document,
    createElement = (tagName: any, className: any, textContent = '') =>
      domElement(document, tagName, className, textContent),
    replaceChildren = (containerElement: any, ...children: any[]) => {
      if (typeof containerElement.replaceChildren == 'function') containerElement.replaceChildren(...children)
      else {
        for (const childNode of [...(containerElement.children || [])]) childNode.remove?.()
        containerElement.append(...children)
      }
    },
    rootElement = hostElement || createElement('section', '')
  rootElement.classList.add('i3d-climate-panel')
  const popupPickers = createPopupPickers(rootElement, createElement),
    headingElement = createElement('div', 'i3d-climate-heading i3d-popup-heading'),
    titleElement = createElement('h3', '', '空调'),
    statusElement = createElement('p', '', '尚未绑定设备'),
    powerButton = createElement('button', 'i3d-climate-power is-visual-replaced')
  powerButton.type = 'button'
  const headingTextElement = createElement('div', 'i3d-climate-heading-text i3d-popup-heading-text')
  const deviceVisual = createStageDeviceVisual({
    kind: 'climate',
    document,
    onActivate: () => togglePower(),
  })
  let lastVisualState: any = null
  const syncDeviceVisual = (patch: Record<string, any> = {}) => {
    if (!lastVisualState) return
    lastVisualState = { ...lastVisualState, ...patch }
    deviceVisual.sync(lastVisualState)
  }
  headingTextElement.append(titleElement, statusElement)
  headingElement.append(headingTextElement, powerButton, deviceVisual.root)
  const thermostatSlotElement = createElement('div', 'i3d-climate-thermostat-slot'),
    thermostatElement = createElement('section', 'hb-climate-thermostat'),
    decreaseButton = createElement('button', 'hb-climate-temperature-step', '−'),
    increaseButton = createElement('button', 'hb-climate-temperature-step', '+')
  decreaseButton.type = increaseButton.type = 'button'
  decreaseButton.setAttribute('aria-label', '降低设定温度')
  increaseButton.setAttribute('aria-label', '提高设定温度')
  const temperatureContentElement = createElement('div', 'i3d-climate-temperature-content'),
    targetOutputElement = createElement('output', 'i3d-climate-target'),
    currentTemperatureElement = createElement('span', '', '当前温度 --')
  targetOutputElement.setAttribute('aria-label', '设定温度')
  temperatureContentElement.append(
    createElement('small', '', '设定温度'),
    targetOutputElement,
    currentTemperatureElement,
  )
  thermostatElement.append(decreaseButton, temperatureContentElement, increaseButton)
  thermostatSlotElement.append(thermostatElement)
  const awayModeButton = createElement('button', 'i3d-climate-choice')
  awayModeButton.type = 'button'
  awayModeButton.setAttribute('aria-label', '离家模式')
  awayModeButton.addEventListener('click', () => requestControl('set_away_mode', !deviceState.away))
  const feedbackElement = createElement('p', 'i3d-climate-feedback')
  feedbackElement.setAttribute('role', 'status')
  feedbackElement.hidden = true
  const createFeedback = () =>
    createWaterHeaterFeedback({
      onChange(feedbackText) {
        feedbackElement.textContent = feedbackText
        feedbackElement.hidden = !feedbackText
      },
    })
  let feedbackTracker = createFeedback()
  /** 风速滑条：拖动时本地预览，松手提交，10 秒没回显提示「设备未响应」。 */
  const speedFeedback = createRangeFeedback({
    onChange: () => render(),
    onTimeout: () => {
      errorText = '设备未响应，请重试。'
    },
  })
  const temperatureIntervalElement = createElement('p', 'i3d-climate-temperature-interval'),
    mainGroupsElement = createElement('div', 'i3d-climate-groups i3d-climate-main-groups'),
    emptyStateElement = createElement('p', 'i3d-climate-empty'),
    errorElement = createElement('p', 'i3d-climate-error'),
    fanSpeedGroupElement = createElement('section', 'i3d-climate-option-group'),
    fanSpeedLabelElement = createElement('span', '', '风速'),
    fanSpeedRangeElement = createElement('input', 'hos-range-ui')
  fanSpeedRangeElement.type = 'range'
  fanSpeedRangeElement.min = '0'
  fanSpeedRangeElement.max = '100'
  fanSpeedRangeElement.setAttribute('aria-label', '净化器风速')
  fanSpeedRangeElement.addEventListener('input', () => {
    const previewSpeed = Math.max(0, Math.min(100, Number(fanSpeedRangeElement.value) || 0))
    speedFeedback.preview('speed', previewSpeed),
      syncHtmlRangeProgress(fanSpeedRangeElement),
      (fanSpeedLabelElement.textContent = '风速 ' + fanSpeedRangeElement.value + '%')
    const previewLevel = previewSpeed / 100
    syncDeviceVisual({
      level: previewLevel,
      intensity: Math.max(0.35, previewLevel),
    })
  })
  fanSpeedRangeElement.addEventListener('change', () => {
    const requestedPercentage = Number(fanSpeedRangeElement.value)
    speedFeedback.commit('speed', requestedPercentage), requestControl('set_percentage', requestedPercentage)
  })
  const speedLevelsElement = createElement('div', 'i3d-climate-choices i3d-climate-speed-levels')
  speedLevelsElement.setAttribute('role', 'group')
  speedLevelsElement.setAttribute('aria-label', '净化器风速档位')
  fanSpeedGroupElement.append(fanSpeedLabelElement, fanSpeedRangeElement, speedLevelsElement)
  let lastSpeedSignature = '',
    list: any = []
  emptyStateElement.setAttribute('role', 'status')
  errorElement.setAttribute('role', 'status')
  const temperatureRangeElement = createElement('section', 'i3d-climate-range'),
    rangeRows: any = []
  for (const [rangeField, rangeLabel] of [
    ['target_temp_low', '温区下限'],
    ['target_temp_high', '温区上限'],
  ]) {
    const rangeRowElement = createElement('div', 'hb-climate-thermostat'),
      rangeDecreaseButton = createElement('button', 'hb-climate-temperature-step', '−'),
      rangeIncreaseButton = createElement('button', 'hb-climate-temperature-step', '+')
    rangeDecreaseButton.type = rangeIncreaseButton.type = 'button'
    rangeDecreaseButton.setAttribute('aria-label', '降低' + rangeLabel)
    rangeIncreaseButton.setAttribute('aria-label', '提高' + rangeLabel)
    const rangeContentElement = createElement('div', 'i3d-climate-temperature-content'),
      rangeOutputElement = createElement('output', 'i3d-climate-range-value')
    rangeOutputElement.setAttribute('aria-label', rangeLabel)
    rangeContentElement.append(createElement('small', '', rangeLabel), rangeOutputElement)
    rangeRowElement.append(rangeDecreaseButton, rangeContentElement, rangeIncreaseButton)
    temperatureRangeElement.append(rangeRowElement)
    rangeDecreaseButton.addEventListener('click', () => stepRangeValue(rangeField, -1))
    rangeIncreaseButton.addEventListener('click', () => stepRangeValue(rangeField, 1))
    rangeRows.push({
      field: rangeField,
      output: rangeOutputElement,
      decrease: rangeDecreaseButton,
      increase: rangeIncreaseButton,
    })
  }
  const popupBodyElement = createElement('div', 'i3d-popup-body')
  popupBodyElement.append(
    awayModeButton,
    feedbackElement,
    thermostatSlotElement,
    temperatureRangeElement,
    temperatureIntervalElement,
    fanSpeedGroupElement,
    mainGroupsElement,
    emptyStateElement,
    errorElement,
  )
  replaceChildren(rootElement, headingElement, popupBodyElement)
  const extrasGridElement = createElement('div', 'i3d-climate-groups i3d-extra-grid')
  popupBodyElement.append(extrasGridElement)
  // 宿主没有提供反馈聚合区时自建一个（四个原生面板各自兜底）。
  const ownFeedbackSlot = hostFeedbackSlot ? null : createPopupFeedback({ element: rootElement }),
    feedbackSlot = hostFeedbackSlot || ownFeedbackSlot
  const purifierExtrasController = createPurifierExtras({
    element: extrasGridElement,
    feedbackSlot,
    onControl: (extraControl: any) =>
      onControl(
        viewModel.item?.climateType === 'bath-heater'
          ? {
              ...extraControl,
              deviceKind: 'climate-extra',
            }
          : viewModel.item?.exhaustFan
            ? {
                ...extraControl,
                deviceKind: 'exhaust-fan-extra',
              }
            : viewModel.item?.pedestalFan
              ? {
                  ...extraControl,
                  deviceKind: 'fan-extra',
                }
              : deviceState.waterHeater
                ? {
                    ...extraControl,
                    deviceKind: 'water-heater-extra',
                  }
                : isHeatingBoiler(viewModel.item)
                  ? {
                      ...extraControl,
                      deviceKind: 'heating-boiler-extra',
                    }
                  : !viewModel.item?.airPurifier && !deviceState.purifier
                    ? {
                        ...extraControl,
                        deviceKind: 'climate-extra',
                      }
                    : extraControl,
        viewModel.item,
      ),
    onLayout: onLayout,
  })
  let viewModel: ClimatePanelViewModel = {},
    deviceState: ClimateDeviceState = climateState('', null),
    isDisposed = false,
    isSending = false,
    errorText = '',
    instanceId = 0,
    pendingRangeValues: any = null,
    draftTemperature: any = null,
    draftPowerOn: boolean | null = null,
    draftMode: string | null = null,
    draftPresetMode: string | null = null,
    temperatureTimeoutId: any = null,
    renderedGroupsSignature = '',
    choiceButtons: any = [],
    pendingControlPromise = Promise.resolve(),
    pendingControlCount = 0,
    controlSubmissionSequence = 0
  // 错误与进度提示都挂到聚合区：同源重复只留一条，并把 HA 原始报错译成人话。
  const feedbackSource = () => viewModel.item?.entityId || '',
    feedbackLabel = () => titleElement.textContent || '',
    releaseErrorFeedback = feedbackSlot.attach(errorElement, {
      source: feedbackSource,
      label: feedbackLabel,
    }),
    releaseStatusFeedback = feedbackSlot.attach(feedbackElement, {
      source: feedbackSource,
      label: feedbackLabel,
    })
  const canControl = () => !isDisposed && !viewModel.editing && !viewModel.busy && deviceState.available,
    clearTemperatureDraft = () => {
      draftTemperature = null
      pendingRangeValues = null
    },
    clearModeDraft = () => {
      draftPowerOn = null
      draftMode = null
      draftPresetMode = null
    },
    clearPendingState = () => {
      temperatureTimeoutId !== null && clearTimeout(temperatureTimeoutId)
      temperatureTimeoutId = null
      clearTemperatureDraft()
      clearModeDraft()
    },
    armPendingTimeout = (timeoutInstanceId = instanceId, timeoutSubmission = controlSubmissionSequence) => {
      temperatureTimeoutId !== null && clearTimeout(temperatureTimeoutId)
      temperatureTimeoutId = setTimeout(() => {
        if (isDisposed || timeoutInstanceId !== instanceId || timeoutSubmission !== controlSubmissionSequence) return
        temperatureTimeoutId = null
        clearTemperatureDraft()
        clearModeDraft()
        render()
      }, 8000)
    },
    resolvePresetLabel = (presetValue: any) => {
      const key = String(presetValue || '').trim()
      if (!key) return ''
      return (purifierPresetLabels as any)[key.toLowerCase()] || key
    },
    resolveDisplayPowerOn = () => {
      if (draftPowerOn !== null) return !!draftPowerOn
      if (viewModel?.item?.airPurifier) return !!purifierState(viewModel.item, viewModel.states || {}).on
      if (viewModel?.item?.pedestalFan) {
        const fanSnap = resolveFanBindingState(viewModel.item, {
          ...(viewModel.states || {}),
          ...(deviceState.entityId && deviceState.raw ? { [deviceState.entityId]: deviceState.raw } : {}),
        })
        return !!fanSnap?.on
      }
      return !!deviceState.on
    },
    resolveClimateVisualMode = (modeValue: any, isPoweredOn: any) =>
      !isPoweredOn || modeValue === 'off'
        ? 'off'
        : modeValue === 'cool' || modeValue === 'cooling'
          ? 'cool'
          : modeValue === 'heat' || modeValue === 'heating'
            ? 'heat'
            : modeValue === 'dry' || modeValue === 'drying' || modeValue === '除湿' || modeValue === '抽湿'
              ? 'dry'
              : modeValue === 'fan' || modeValue === 'fan_only' || modeValue === '送风' || modeValue === '通风'
                ? 'fan'
                : 'other',
    resolveClimateAccent = (visualModeValue: any) =>
      visualModeValue === 'cool'
        ? 'var(--wk-vis-climate-cool, #73c8ff)'
        : visualModeValue === 'heat'
          ? 'var(--wk-vis-climate-heat, #ff8a65)'
          : visualModeValue === 'dry'
            ? 'var(--wk-vis-climate-dry, #63d2c3)'
            : visualModeValue === 'fan'
              ? 'var(--wk-vis-climate-fan, #dfeaf2)'
              : visualModeValue === 'off'
                ? 'var(--wk-vis-climate-off, #65717a)'
                : 'var(--wk-vis-climate-other, #c9a26d)'
  function resolveTemperature() {
    return draftTemperature ?? deviceState.temperature
  }
  function applyOptimisticCommand(command: any, submissionContext = { instance: instanceId, sequence: 0 }) {
    if (!command?.service) return
    const armOptimisticTimeout = () => armPendingTimeout(submissionContext.instance, submissionContext.sequence)
    if (command.service === 'set_temperature') {
      'temperature' in (command.data || {})
        ? (draftTemperature = command.data.temperature)
        : (pendingRangeValues = {
            ...command.data,
          })
      armOptimisticTimeout()
      return
    }
    if (command.service === 'set_hvac_mode' || command.service === 'set_operation_mode') {
      const nextMode = String(command.data?.hvac_mode || command.data?.operation_mode || '').trim()
      if (nextMode) {
        draftMode = nextMode
        draftPowerOn = nextMode !== 'off'
        armOptimisticTimeout()
      }
      return
    }
    if (command.service === 'set_preset_mode') {
      const nextPreset = String(command.data?.preset_mode || '').trim()
      if (nextPreset) {
        // 净化器/新风：选运行模式即表示要开机；切模式会覆盖尚未回显的手动档位草稿
        speedFeedback.cancel('speed')
        draftPresetMode = nextPreset
        draftPowerOn = true
        armOptimisticTimeout()
      }
      return
    }
    if (command.service === 'set_percentage') {
      // 手动选档位：立即取消运行模式的高亮，避免「由模式控制」与档位同时被选中
      draftPresetMode = ''
      draftPowerOn = true
      armOptimisticTimeout()
      return
    }
    if (command.service === 'turn_off') {
      draftPowerOn = false
      draftMode = 'off'
      armOptimisticTimeout()
      return
    }
    if (command.service === 'turn_on') {
      const restoreMode =
        (deviceState.entityId && modeHistory.get(deviceState.entityId)) ||
        (deviceState.mode && deviceState.mode !== 'off' ? deviceState.mode : '') ||
        'cool'
      draftPowerOn = true
      draftMode = restoreMode
      armOptimisticTimeout()
    }
  }
  function syncTemperature(temperature = resolveTemperature()) {
    targetOutputElement.value = temperature === null ? '' : String(temperature)
    targetOutputElement.textContent =
      temperature === null ? '--' : '' + temperature + (deviceState.temperatureUnit || '°')
    setValueTone(targetOutputElement, temperature === null || !deviceState.available ? 'muted' : 'active', 'number')
    currentTemperatureElement.textContent =
      deviceState.currentTemperature === null
        ? '当前温度 --'
        : '当前温度 ' + deviceState.currentTemperature + (deviceState.temperatureUnit || '°')
    setValueTone(
      currentTemperatureElement,
      deviceState.currentTemperature === null || !deviceState.available ? 'muted' : 'info',
      'number',
    )
    decreaseButton.disabled = !canControl() || (temperature !== null && temperature <= deviceState.minimum!)
    increaseButton.disabled = !canControl() || (temperature !== null && temperature >= deviceState.maximum!)
  }
  function resolveRangeValues() {
    return (
      pendingRangeValues || {
        target_temp_low: deviceState.targetLow,
        target_temp_high: deviceState.targetHigh,
      }
    )
  }
  function stepRangeValue(rangeFieldKey: any, delta: any) {
    if (!canControl()) return
    const step = deviceState.step ?? 1,
      minimum = deviceState.minimum ?? 16,
      maximum = deviceState.maximum ?? 30,
      baseRangeValues = resolveRangeValues(),
      baseLow = baseRangeValues.target_temp_low,
      baseHigh = baseRangeValues.target_temp_high,
      currentLow = baseLow ?? minimum,
      currentHigh = baseHigh ?? maximum
    let nextLow = currentLow,
      nextHigh = currentHigh
    // null 边界：未设置的一侧按边界值起步；朝边界外继续调整时保持原地，不发无效指令。
    if (rangeFieldKey === 'target_temp_low') {
      const raisedFromNull = baseLow === null ? (delta > 0 ? minimum + step : minimum) : currentLow + delta * step
      nextLow = Math.min(Math.max(raisedFromNull, minimum), currentHigh)
      if (nextLow === currentLow && baseLow === null && delta <= 0) return
    } else {
      const loweredFromNull = baseHigh === null ? (delta < 0 ? maximum - step : maximum) : currentHigh + delta * step
      nextHigh = Math.min(Math.max(loweredFromNull, currentLow), maximum)
      if (nextHigh === currentHigh && baseHigh === null && delta >= 0) return
    }
    requestControl('set_temperature', {
      target_temp_low: nextLow,
      target_temp_high: nextHigh,
    })
  }
  async function sendControl(command: any) {
    if (!canControl()) return
    const instanceAtSend = instanceId,
      submissionAtSend = ++controlSubmissionSequence,
      previousControlPromise = pendingControlCount ? pendingControlPromise : null
    let resolvePendingControl
    pendingControlPromise = new Promise((resolvePromise) => {
      resolvePendingControl = resolvePromise
    })
    pendingControlCount++
    isSending = true
    errorText = ''
    applyOptimisticCommand(command, { instance: instanceAtSend, sequence: submissionAtSend })
    render()
    let feedbackSession: any = null
    try {
      if (previousControlPromise) await previousControlPromise
      if (isDisposed || instanceAtSend !== instanceId) return
      if (!canControl()) {
        // 排队期间实体变为不可控（不可用 / 忙 / 实例切换）：清掉乐观草稿与定时器，避免残留在 UI 上。
        clearPendingState()
        render()
        return
      }
      deviceState.waterHeater && (feedbackSession = feedbackTracker.begin(command))
      await onControl(
        // 顺序有意义：排气扇在舞台侧的 deviceKind 是 `exhaust-fan`（与后端`_environment_device_flags.is_exhaust` 对应），而 `pedestalFan` 只是风扇能力位：先判排气扇，否则会发成 `fan` 被舞台本地拒绝
        viewModel.item?.exhaustFan
          ? {
              ...command,
              deviceKind: 'exhaust-fan',
            }
          : viewModel.item?.pedestalFan
            ? {
                ...command,
                deviceKind: 'fan',
              }
            : isHeatingBoiler(viewModel.item)
              ? {
                  ...command,
                  deviceKind: 'heating-boiler',
                }
              : command,
        viewModel.item,
      )
      feedbackSession && (feedbackTracker.sent(feedbackSession), feedbackTracker.sync(deviceState.raw))
    } catch (controlError: any) {
      feedbackSession && feedbackTracker.fail(feedbackSession, controlError?.message)
      !isDisposed &&
        instanceAtSend === instanceId &&
        ((errorText = controlError?.message || '设备控制失败，请重试。'),
        // 任一排队指令失败都清除草稿态并重渲染，避免多条指令排队时草稿永久停留在失败值。
        clearPendingState())
    } finally {
      resolvePendingControl!()
      !isDisposed &&
        instanceAtSend === instanceId &&
        (pendingControlCount--, (isSending = pendingControlCount > 0), render())
    }
  }
  function requestControl(requestedService: any, controlValue: any) {
    if (canControl())
      try {
        return sendControl(climateControl(deviceState, requestedService, controlValue))
      } catch (controlBuildError: any) {
        errorText = controlBuildError.message
        render()
      }
  }
  function togglePower({ toggle: shouldToggle = true } = {}) {
    // 与角标/状态同一套电源判定，避免连点发重复指令
    const currentOn = resolveDisplayPowerOn()
    if (!canControl() || (!shouldToggle && currentOn)) return Promise.resolve(false)
    try {
      return sendControl(
        climatePowerControl(deviceState, shouldToggle ? !currentOn : true, modeHistory.get(deviceState.entityId)),
      )
    } catch (powerError: any) {
      return ((errorText = powerError.message), render(), Promise.resolve(false))
    }
  }
  function requestPresetOrMode(serviceName: any, optionValue: any) {
    const needStart = deviceState.purifier && serviceName === 'set_preset_mode' && !resolveDisplayPowerOn()
    // 停机时点运行模式：先发开机指令再设预设（队列按发送顺序串行，不能反过来让 set_preset_mode 先于 turn_on）。
    if (needStart && canControl()) {
      try {
        const startQueued = sendControl(climatePowerControl(deviceState, true, modeHistory.get(deviceState.entityId)))
        const presetQueued = requestControl(serviceName, optionValue)
        return Promise.allSettled([startQueued, presetQueued])
      } catch (powerError: any) {
        return ((errorText = powerError.message), render(), Promise.resolve([]))
      }
    }
    return requestControl(serviceName, optionValue)
  }
  powerButton.addEventListener('click', () => togglePower())
  decreaseButton.addEventListener('click', () => {
    const step = deviceState.step ?? 1,
      minimum = deviceState.minimum ?? 16,
      current = resolveTemperature()
    requestControl('set_temperature', current === null ? minimum : Math.max(minimum, current - step))
  })
  increaseButton.addEventListener('click', () => {
    const step = deviceState.step ?? 1,
      minimum = deviceState.minimum ?? 16,
      maximum = deviceState.maximum ?? 30,
      current = resolveTemperature()
    requestControl('set_temperature', current === null ? minimum : Math.min(maximum, current + step))
  })
  function buildChoiceGroups() {
    popupPickers.close()
    replaceChildren(mainGroupsElement)
    choiceButtons = []
    // 温控卡形态：壁挂炉只保留「运行模式 / 预设 / 方向」，风速与摆风交给空调卡。render 之外，不能用 activeItem，只能直接读 viewModel.item
    const boilerItem = viewModel.item || null
    const thermostatOnly = isHeatingBoiler(boilerItem) && heatingPanelStyleOf(boilerItem) === 'thermostat'
    const primaryGroupsElement = createElement('div', 'i3d-climate-primary-groups')
    primaryGroupsElement.hidden = true
    mainGroupsElement.append(primaryGroupsElement)
    for (const [groupLabel, optionValues, field, service, optionLabels] of [
      [
        '运行模式',
        deviceState.purifier
          ? deviceState.presetModes
          : deviceState.waterHeater && !deviceState.nativePower
            ? deviceState.modes
            : deviceState.modes!.filter((mode) => mode !== 'off'),
        deviceState.purifier ? 'presetMode' : 'mode',
        deviceState.purifier ? 'set_preset_mode' : deviceState.waterHeater ? 'set_operation_mode' : 'set_hvac_mode',
        Object.fromEntries(
          (deviceState.purifier ? deviceState.presetModes : deviceState.modes)!.map((modeValue) => [
            modeValue,
            deviceState.purifier
              ? (purifierPresetLabels as any)[String(modeValue).trim().toLowerCase()] || modeValue
              : climateModeLabel(modeValue, deviceState.waterHeater ? 'water-heater' : 'air-conditioner'),
          ]),
        ),
      ],
      ['风速', deviceState.fanModes, 'fanMode', 'set_fan_mode', fanModeLabels],
      [
        deviceState.horizontalSwingModes?.length ? '上下摆风' : '摆风',
        deviceState.swingModes,
        'swingMode',
        'set_swing_mode',
        Object.fromEntries(deviceState.swingModes!.map((swingMode) => [swingMode, formatSwingModeLabel(swingMode)])),
      ],
      [
        '左右摆风',
        deviceState.horizontalSwingModes || [],
        'horizontalSwingMode',
        'set_swing_horizontal_mode',
        Object.fromEntries(
          (deviceState.horizontalSwingModes || []).map((horizontalSwingValue) => [
            horizontalSwingValue,
            formatSwingModeLabel(horizontalSwingValue, 'horizontal'),
          ]),
        ),
      ],
      [
        '预设模式',
        !deviceState.purifier && !deviceState.waterHeater ? deviceState.presetModes : [],
        'presetMode',
        'set_preset_mode',
        Object.fromEntries(
          (deviceState.presetModes || []).map((presetModeValue) => [
            presetModeValue,
            climateModeLabel(presetModeValue),
          ]),
        ),
      ],
      [
        '方向',
        deviceState.purifier && deviceState.directionSupported ? ['forward', 'reverse'] : [],
        'direction',
        'set_direction',
        {
          forward: '正向',
          reverse: '反向',
        },
      ],
    ]) {
      if (!optionValues.length) continue
      if (thermostatOnly && THERMOSTAT_HIDDEN_FIELDS.includes(field)) continue
      const groupElement = createElement('section', 'i3d-climate-option-group'),
        groupHeadingElement = createElement('h4', '', groupLabel)
      groupElement.append(groupHeadingElement)
      const includes =
          !deviceState.purifier && !deviceState.waterHeater && ['mode', 'fanMode', 'presetMode'].includes(field),
        groupContainer = includes ? primaryGroupsElement : mainGroupsElement
      if (
        (includes && (primaryGroupsElement.hidden = false),
        includes ||
          (!deviceState.purifier &&
            !deviceState.waterHeater &&
            (optionValues.length > 4 ||
              optionValues.some((listedOption: any) => [...(optionLabels[listedOption] || listedOption)].length > 8))))
      ) {
        const groupPicker = popupPickers.create(groupLabel, optionValues, optionLabels, (pickedValue: any) =>
          deviceState.purifier && service === 'set_preset_mode'
            ? requestPresetOrMode(service, pickedValue)
            : requestControl(service, pickedValue),
        )
        choiceButtons.push(
          Object.assign(groupPicker, {
            field: field,
            select: true,
          }),
        )
        groupElement.append(groupPicker.picker)
        groupContainer.append(groupElement)
        continue
      }
      const choicesElement = createElement('div', 'i3d-climate-choices')
      choicesElement.setAttribute('role', 'group')
      choicesElement.setAttribute('aria-label', groupLabel)
      viewModel.item?.pedestalFan && field === 'presetMode' && choicesElement.classList.add('i3d-fan-modes')
      for (const optionValue of optionValues) {
        const optionButton = createElement('button', 'i3d-climate-choice', optionLabels[optionValue] || optionValue)
        optionButton.type = 'button'
        optionButton.addEventListener('click', () =>
          deviceState.purifier && service === 'set_preset_mode'
            ? requestPresetOrMode(service, optionValue)
            : requestControl(service, optionValue),
        )
        choiceButtons.push({
          element: optionButton,
          field: field,
          value: optionValue,
        })
        choicesElement.append(optionButton)
      }
      groupElement.append(choicesElement)
      groupContainer.append(groupElement)
    }
    if (deviceState.purifier && deviceState.oscillatingSupported) {
      const oscillatingGroupElement = createElement('section', 'i3d-climate-option-group'),
        oscillatingTitleElement = createElement('h4', '', viewModel.item?.pedestalFan ? '摇头' : '摆动'),
        oscillatingButton = createElement('button', 'i3d-climate-choice', deviceState.oscillating ? '已开启' : '已关闭')
      oscillatingButton.type = 'button'
      oscillatingButton.addEventListener('click', () => requestControl('oscillate', !deviceState.oscillating))
      choiceButtons.push({
        element: oscillatingButton,
        field: 'oscillating',
        value: true,
      })
      oscillatingGroupElement.append(oscillatingTitleElement, oscillatingButton)
      mainGroupsElement.append(oscillatingGroupElement)
    }
  }
  function render() {
    if (isDisposed) return
    const activeItem = viewModel.item || {},
      hasEntity = !!activeItem.entityId,
      isControllable = canControl()
    rootElement.setAttribute(
      'aria-label',
      isHeatingBoiler(activeItem)
        ? BOILER_COPY.panelLabel
        : activeItem.climateType === 'bath-heater'
          ? '浴霸控制'
          : deviceState.waterHeater
            ? '热水器控制'
            : activeItem.airPurifier
              ? '空气净化器控制'
              : activeItem.exhaustFan
                ? '排气扇控制'
                : activeItem.pedestalFan
                  ? activeItem.ceilingFan
                    ? '吊扇控制'
                    : '风扇控制'
                  : deviceState.purifier
                    ? '风扇控制'
                    : '空调控制',
    )
    titleElement.textContent = climateDialogTitle(activeItem.label, deviceState.name, activeItem.climateType)
    titleElement.title = titleElement.textContent
    statusElement.textContent = viewModel.editing
      ? '控制预览'
      : hasEntity
        ? deviceState.available
          ? (draftPowerOn ?? deviceState.on)
            ? climateModeLabel(draftMode ?? deviceState.mode)
            : '已关闭'
          : '设备不可用'
        : '尚未绑定设备'
    deviceState.purifier &&
      deviceState.available &&
      !viewModel.editing &&
      !activeItem.airPurifier &&
      (statusElement.textContent =
        (draftPowerOn ?? deviceState.on)
          ? activeItem.pedestalFan
            ? '运行中'
            : resolvePresetLabel(draftPresetMode ?? deviceState.presetMode) || '净化中'
          : '已关闭')
    deviceState.waterHeater &&
      deviceState.available &&
      !viewModel.editing &&
      (statusElement.textContent = waterHeaterCapabilityStatusLabel(deviceState.raw))
    activeItem.waterHeater &&
      !hasEntity &&
      !viewModel.editing &&
      (activeItem.deviceId || activeItem.extraControls?.length) &&
      (statusElement.textContent = '各功能独立控制')
    activeItem.pedestalFan &&
      !hasEntity &&
      !viewModel.editing &&
      (activeItem.deviceId || activeItem.extraControls?.length) &&
      (statusElement.textContent = '各功能独立控制')
    activeItem.climateType === 'bath-heater' &&
      !viewModel.editing &&
      (statusElement.textContent = bathHeaterState(activeItem, viewModel.states).label)
    // 取暖壁挂炉：制热时明确写「正在制热」—— 壁挂炉的主实体是 climate，只显示「制热」会和空调混在一起看不出是地暖在烧。
    isHeatingBoiler(activeItem) &&
      !hasEntity &&
      !viewModel.editing &&
      (activeItem.deviceId || activeItem.extraControls?.length) &&
      (statusElement.textContent = '各功能独立控制')
    isHeatingBoiler(activeItem) &&
      !viewModel.editing &&
      isBoilerHeating(deviceState) &&
      (statusElement.textContent = BOILER_COPY.heating)
    const fanStatus = activeItem.pedestalFan
      ? resolveFanBindingState(activeItem, {
          ...(viewModel.states || {}),
          ...(activeItem.entityId && deviceState.raw ? { [activeItem.entityId]: deviceState.raw } : {}),
        })
      : null
    const purifierStatus = activeItem.airPurifier ? purifierState(activeItem, viewModel.states) : null
    const effectivePresetMode = String(draftPresetMode ?? deviceState.presetMode ?? '').trim()
    fanStatus && !viewModel.editing && (statusElement.textContent = fanStatus.label || statusElement.textContent)
    // 新风/净化器：状态跟草稿电源，开机时优先显示运行模式名
    purifierStatus &&
      !viewModel.editing &&
      (statusElement.textContent = !hasEntity
        ? '各功能独立控制'
        : !purifierStatus.available
          ? '状态未知'
          : (draftPowerOn ?? purifierStatus.on)
            ? resolvePresetLabel(effectivePresetMode) || (purifierStatus.running || draftPowerOn ? '运行中' : '已开启')
            : '已停止')
    rootElement.classList.toggle('is-air-conditioner-panel', !deviceState.purifier && !deviceState.waterHeater)
    rootElement.classList.toggle('is-fan-panel', !!activeItem.pedestalFan)
    // 面板形态落成 DOM 属性（与上游 `dataset.heatingPanelStyle` 同名）。抽成函数：render 圈复杂度已贴着棘轮上限，只能加"一次调用"
    syncHeatingPanelStyle(rootElement, activeItem)
    fanSpeedRangeElement.className = 'i3d-control-range'
    fanSpeedRangeElement.setAttribute(
      'aria-label',
      activeItem.exhaustFan
        ? '排气扇风速'
        : activeItem.pedestalFan
          ? activeItem.ceilingFan
            ? '吊扇风速'
            : '电风扇风速'
          : '净化器风速',
    )
    speedLevelsElement.setAttribute(
      'aria-label',
      activeItem.exhaustFan
        ? '排气扇风速档位'
        : activeItem.pedestalFan
          ? activeItem.ceilingFan
            ? '吊扇风速档位'
            : '电风扇风速档位'
          : '净化器风速档位',
    )
    const displayState = fanStatus || purifierStatus || deviceState,
      effectiveOn = !!(displayState.available && resolveDisplayPowerOn()),
      effectiveMode = String(draftMode ?? deviceState.mode ?? 'off'),
      effectiveVisualMode = fanStatus
        ? effectiveOn && (fanStatus.running || draftPowerOn === true)
          ? 'fan'
          : 'off'
        : purifierStatus
          ? effectiveOn
            ? 'other'
            : 'off'
          : resolveClimateVisualMode(effectiveMode, effectiveOn),
      effectiveAccent = resolveClimateAccent(effectiveVisualMode),
      effectiveTemperature = resolveTemperature(),
      effectiveRunning = !!(
        displayState.available &&
        effectiveOn &&
        (displayState.running || draftPowerOn === true || draftMode !== null || draftPresetMode !== null)
      )
    const climateStatusText = statusElement.textContent || '',
      climateStatusTone: ValueTone = viewModel.editing
        ? 'muted'
        : !hasEntity
          ? 'muted'
          : !displayState.available
            ? 'muted'
            : /离线|不可用|错误|故障|异常|失败/.test(climateStatusText)
              ? 'danger'
              : effectiveOn
                ? 'positive'
                : 'muted'
    setValueTone(statusElement, climateStatusTone, 'state')
    rootElement.dataset.climateMode = displayState.available ? effectiveVisualMode : 'off'
    rootElement.classList.toggle('is-preview', !!viewModel.editing)
    rootElement.classList.toggle('is-on', effectiveOn)
    rootElement.classList.toggle('is-running', effectiveRunning)
    awayModeButton.hidden = !deviceState.waterHeater || !deviceState.awaySupported
    awayModeButton.disabled = !isControllable || isSending
    awayModeButton.textContent = deviceState.away ? '离家模式 · 已开启' : '离家模式 · 已关闭'
    awayModeButton.setAttribute('aria-pressed', String(!!deviceState.away))
    powerButton.hidden =
      !!(
        (activeItem.climateType === 'bath-heater' || activeItem.airPurifier || activeItem.pedestalFan) &&
        !activeItem.entityId
      ) || !!(deviceState.waterHeater && !deviceState.canTurnOn && !deviceState.canTurnOff)
    powerButton.textContent = effectiveOn ? '关闭' : '开启'
    rootElement.setAttribute('aria-busy', String(isSending || !!viewModel.busy))
    powerButton.disabled =
      !isControllable ||
      (!deviceState.turnOnSupported && !deviceState.modes!.some((modeId) => modeId !== 'off')) ||
      (effectiveOn && !deviceState.waterHeater && !deviceState.modes!.includes('off'))
    deviceState.waterHeater ||
      (powerButton.disabled = !isControllable || (effectiveOn ? !deviceState.canTurnOff : !deviceState.canTurnOn))
    deviceState.waterHeater &&
      (powerButton.disabled =
        !isControllable || isSending || (effectiveOn ? !deviceState.canTurnOff : !deviceState.canTurnOn))
    powerButton.setAttribute('aria-pressed', String(effectiveOn))
    powerButton.setAttribute(
      'aria-label',
      titleElement.textContent +
        '，' +
        (effectiveOn ? '关闭' : '开启') +
        (isHeatingBoiler(activeItem)
          ? BOILER_COPY.label
          : activeItem.climateType === 'bath-heater'
            ? '浴霸主实体'
            : deviceState.waterHeater
              ? '热水器'
              : activeItem.pedestalFan
                ? activeItem.ceilingFan
                  ? '吊扇'
                  : '电风扇'
                : deviceState.purifier
                  ? '空气净化器'
                  : '空调'),
    )
    const reportedSpeed = speedFeedback.read('speed', fanStatus?.percentage ?? deviceState.percentage ?? null),
      reportedSpeedPercent =
        reportedSpeed !== null && reportedSpeed !== undefined && Number.isFinite(Number(reportedSpeed))
          ? Math.max(0, Math.min(100, Number(reportedSpeed)))
          : null,
      visualSpeedPercent = reportedSpeedPercent !== null ? reportedSpeedPercent : effectiveRunning ? 60 : 0
    const visualSpeedLevel = visualSpeedPercent / 100,
      visualIntensity = effectiveOn ? (effectiveRunning ? 0.55 + visualSpeedLevel * 0.45 : 0.5) : 0
    lastVisualState = {
      kind: resolveClimateVisualKind(activeItem, deviceState),
      on: effectiveOn,
      running: effectiveRunning,
      available: !!displayState.available,
      disabled: !!powerButton.disabled || isSending || !!viewModel.busy,
      interactive: !powerButton.hidden && !powerButton.disabled && !isSending && !viewModel.busy,
      hidden: !!powerButton.hidden,
      busy: isSending || !!viewModel.busy,
      label: titleElement.textContent || '设备',
      accent: effectiveAccent,
      mode: effectiveMode,
      visualMode: effectiveVisualMode,
      targetTemperature: typeof effectiveTemperature === 'number' ? effectiveTemperature : null,
      temperature: typeof effectiveTemperature === 'number' ? effectiveTemperature : null,
      level: visualSpeedLevel,
      intensity: visualIntensity,
      displayText: statusElement.textContent || '',
    }
    deviceVisual.sync(lastVisualState)
    thermostatSlotElement.hidden = targetOutputElement.hidden =
      !deviceState.temperatureSupported || deviceState.useTemperatureRange
    temperatureRangeElement.hidden = !deviceState.useTemperatureRange
    fanSpeedGroupElement.hidden = !deviceState.purifier || !deviceState.percentageSupported
    fanSpeedRangeElement.disabled = !isControllable
    fanSpeedRangeElement.step = String(deviceState.percentageStep || 1)
    fanSpeedRangeElement.value = String(speedFeedback.read('speed', deviceState.percentage ?? 0))
    syncHtmlRangeProgress(fanSpeedRangeElement)
    fanSpeedLabelElement.textContent = '风速 ' + (deviceState.percentage ?? '--') + '%'
    const speedLevels = deviceState.speedLevels || [],
      stringify = JSON.stringify([deviceState.entityId, speedLevels])
    fanSpeedRangeElement.hidden = speedLevels.length > 0
    speedLevelsElement.hidden = !speedLevels.length
    lastSpeedSignature !== stringify &&
      ((lastSpeedSignature = stringify),
      replaceChildren(speedLevelsElement),
      speedLevelsElement.style.setProperty('--i3d-speed-columns', fanSpeedColumns(speedLevels.length)),
      (list = speedLevels.map((speedLevel) => {
        const speedChoiceButton = createElement('button', 'i3d-climate-choice', speedLevel.label)
        return (
          (speedChoiceButton.type = 'button'),
          speedChoiceButton.addEventListener('click', () => {
            speedFeedback.commit('speed', speedLevel.percentage)
            requestControl('set_percentage', speedLevel.percentage)
          }),
          speedLevelsElement.append(speedChoiceButton),
          {
            button: speedChoiceButton,
            ...speedLevel,
          }
        )
      })))
    let activeSpeedIndex = -1
    resolveDisplayPowerOn() &&
      reportedSpeedPercent !== null &&
      reportedSpeedPercent > 0 &&
      (activeSpeedIndex = speedLevels.findIndex(
        (speedEntry) => Math.abs(speedEntry.percentage - reportedSpeedPercent) <= 1,
      ))
    speedLevels.length &&
      (fanSpeedLabelElement.textContent =
        activeSpeedIndex >= 0
          ? '风速 · ' + speedLevels[activeSpeedIndex].label
          : effectivePresetMode
            ? '风速 · 由模式控制'
            : resolveDisplayPowerOn()
              ? '风速 ' + (reportedSpeedPercent ?? '--') + '%'
              : '风速 · 已关闭')
    setValueTone(
      fanSpeedLabelElement,
      !deviceState.available || !effectiveOn ? 'muted' : 'active',
      /%/.test(fanSpeedLabelElement.textContent || '') ? 'number' : 'state',
    )
    list.forEach(({ button: speedButton }: any, speedIndex: any) => {
      ;(speedButton.disabled = !isControllable),
        speedButton.setAttribute('aria-pressed', String(speedIndex === activeSpeedIndex))
    })
    syncTemperature()
    const rangeValues = resolveRangeValues()
    for (const rangeRow of rangeRows) {
      const rowValue = rangeValues[rangeRow.field],
        isLowerBound = rangeRow.field === 'target_temp_low'
      rangeRow.output.textContent = rowValue == null ? '--' : '' + rowValue + (deviceState.temperatureUnit || '°')
      setValueTone(rangeRow.output, rowValue == null || !deviceState.available ? 'muted' : 'active', 'number')
      rangeRow.decrease.disabled =
        !isControllable ||
        (rowValue !== null &&
          rowValue <= (isLowerBound ? deviceState.minimum : (rangeValues.target_temp_low ?? deviceState.minimum)))
      rangeRow.increase.disabled =
        !isControllable ||
        (rowValue !== null &&
          rowValue >= (isLowerBound ? (rangeValues.target_temp_high ?? deviceState.maximum) : deviceState.maximum))
    }
    temperatureIntervalElement.hidden = deviceState.waterHeater
      ? deviceState.temperatureSupported ||
        (deviceState.currentTemperature === null && deviceState.temperature === null)
      : !deviceState.useTemperatureRange &&
        (deviceState.temperatureSupported || deviceState.currentTemperature === null || deviceState.purifier)
    temperatureIntervalElement.textContent = deviceState.waterHeater
      ? '当前水温 ' +
        (deviceState.currentTemperature ?? '--') +
        deviceState.temperatureUnit +
        ' · 目标 ' +
        (deviceState.temperature ?? '--') +
        deviceState.temperatureUnit +
        '（只读）'
      : '当前温度 ' + (deviceState.currentTemperature ?? '--') + (deviceState.temperatureUnit || '°')
    setValueTone(temperatureIntervalElement, deviceState.available ? 'info' : 'muted', 'number')
    const optionsSignature = JSON.stringify([
      deviceState.entityId,
      !!activeItem.pedestalFan,
      deviceState.modes,
      deviceState.fanModes,
      deviceState.swingModes,
      deviceState.horizontalSwingModes,
      deviceState.presetModes,
      deviceState.directionSupported,
      deviceState.oscillatingSupported,
      deviceState.nativePower,
    ])
    renderedGroupsSignature !== optionsSignature && ((renderedGroupsSignature = optionsSignature), buildChoiceGroups())
    for (const controlEntry of choiceButtons)
      if (
        (controlEntry.field === 'oscillating' &&
          (controlEntry.element.textContent = deviceState.oscillating ? '已开启' : '已关闭'),
        (controlEntry.element.disabled = !isControllable),
        controlEntry.select)
      ) {
        const entryValue =
            controlEntry.field === 'mode' ? effectiveMode : (deviceState as any)[controlEntry.field] || '',
          entryLabel =
            controlEntry.labels[entryValue] ||
            (controlEntry.field === 'mode' ? climateModeLabel(entryValue) : entryValue)
        popupPickers.sync(controlEntry, entryValue, entryLabel, !isControllable)
      } else
        controlEntry.element.setAttribute(
          'aria-pressed',
          String(
            (controlEntry.field === 'mode'
              ? effectiveMode
              : controlEntry.field === 'presetMode'
                ? effectivePresetMode
                : (deviceState as any)[controlEntry.field]) === controlEntry.value,
          ),
        )
    emptyStateElement.hidden =
      deviceState.available &&
      (deviceState.purifier ||
        deviceState.temperatureSupported ||
        deviceState.rangeSupported ||
        deviceState.canTurnOn ||
        deviceState.canTurnOff ||
        choiceButtons.length > 0 ||
        (deviceState.waterHeater && (deviceState.canTurnOn || deviceState.canTurnOff || deviceState.awaySupported)))
    ;(activeItem.climateType === 'bath-heater' ||
      activeItem.airPurifier ||
      activeItem.waterHeater ||
      activeItem.exhaustFan ||
      activeItem.pedestalFan ||
      isHeatingBoiler(activeItem)) &&
      activeItem.extraControls?.length &&
      (emptyStateElement.hidden = true)
    emptyStateElement.textContent =
      (activeItem.waterHeater || activeItem.pedestalFan || activeItem.exhaustFan || isHeatingBoiler(activeItem)) &&
      !hasEntity &&
      (activeItem.deviceId || activeItem.extraControls?.length)
        ? '请在附加功能中选择要显示的功能'
        : hasEntity
          ? deviceState.raw?.state === 'unavailable'
            ? '设备离线'
            : ''
          : '尚未绑定设备'
    emptyStateElement.hidden ||= !emptyStateElement.textContent
    errorElement.textContent = viewModel.error || errorText
    errorElement.hidden = !errorElement.textContent
  }
  function update(nextViewModel: ClimatePanelViewModel = {}) {
    if (isDisposed) return
    const nextEntityId = nextViewModel.item?.entityId || ''
    nextEntityId !== deviceState.entityId &&
      (instanceId++,
      (controlSubmissionSequence = 0),
      (pendingControlCount = 0),
      (pendingControlPromise = Promise.resolve()),
      (isSending = false),
      (errorText = ''),
      clearPendingState(),
      feedbackTracker.dispose(),
      (feedbackTracker = createFeedback()),
      (feedbackElement.textContent = ''),
      (feedbackElement.hidden = true))
    const useTemperatureRange = deviceState.useTemperatureRange
    const previousRawState = deviceState.raw
    viewModel = nextViewModel
    purifierExtrasController.update({
      item: nextViewModel.item,
      states: nextViewModel.states || {},
      editing: nextViewModel.editing || nextViewModel.busy,
      numberFormats: nextViewModel.numberFormats || {},
      catalogContext: popupCatalogContext(nextViewModel),
    })
    deviceState =
      nextViewModel.state?.entityId === nextEntityId && Array.isArray(nextViewModel.state?.modes)
        ? nextViewModel.state
        : nextViewModel.item?.exhaustFan
          ? nextEntityId.startsWith('switch.')
            ? exhaustSwitchState(nextEntityId, nextViewModel.state)
            : exhaustFanState(nextViewModel.item, nextViewModel.states || {})
          : climateState(nextEntityId, nextViewModel.state)
    nextViewModel.item?.pedestalFan &&
      !nextEntityId &&
      (deviceState = {
        ...deviceState,
        purifier: true,
        name: nextViewModel.item?.exhaustFan ? '排气扇' : nextViewModel.item?.ceilingFan ? '吊扇' : '风扇',
      })
    nextViewModel.item?.airPurifier &&
      !nextEntityId &&
      (deviceState = {
        ...deviceState,
        purifier: true,
        name: '空气净化器',
      })
    nextViewModel.item?.waterHeater &&
      !nextEntityId &&
      (deviceState = {
        ...deviceState,
        waterHeater: true,
        name: '热水器',
      })
    useTemperatureRange !== deviceState.useTemperatureRange && clearPendingState()
    deviceState.waterHeater && feedbackTracker.sync(deviceState.raw)
    nextViewModel.editing || modeHistory.observe(nextEntityId, deviceState.raw)
    draftTemperature !== null &&
      deviceState.temperature !== null &&
      Math.abs(deviceState.temperature - draftTemperature) < Math.max(0.001, deviceState.step! / 100) &&
      clearTemperatureDraft()
    pendingRangeValues &&
      ['target_temp_low', 'target_temp_high'].every(
        (rangeFieldName, rangeIndex) =>
          [deviceState.targetLow, deviceState.targetHigh][rangeIndex] !== null &&
          Math.abs([deviceState.targetLow, deviceState.targetHigh][rangeIndex]! - pendingRangeValues![rangeFieldName]) <
            Math.max(0.001, deviceState.step! / 100),
      ) &&
      clearTemperatureDraft()
    draftMode !== null &&
      ((!deviceState.on && draftMode === 'off') || (deviceState.on && deviceState.mode === draftMode)) &&
      (draftMode = null)
    draftPresetMode === '' && deviceState.raw !== previousRawState && (draftPresetMode = null)
    draftPresetMode !== null && deviceState.presetMode === draftPresetMode && (draftPresetMode = null)
    draftPowerOn !== null &&
      deviceState.on === draftPowerOn &&
      (!viewModel.item?.airPurifier || purifierState(viewModel.item, viewModel.states || {}).on === draftPowerOn) &&
      (draftPowerOn = null)
    draftMode === null &&
      draftPresetMode === null &&
      draftPowerOn === null &&
      draftTemperature === null &&
      !pendingRangeValues &&
      temperatureTimeoutId !== null &&
      (clearTimeout(temperatureTimeoutId), (temperatureTimeoutId = null))
    render()
  }
  function dispose() {
    isDisposed ||
      ((isDisposed = true),
      instanceId++,
      popupPickers.close(),
      clearPendingState(),
      speedFeedback.reset(),
      feedbackTracker.dispose(),
      releaseErrorFeedback(),
      releaseStatusFeedback(),
      ownFeedbackSlot?.dispose?.(),
      purifierExtrasController.dispose(),
      deviceVisual.dispose(),
      replaceChildren(rootElement))
  }
  return (
    render(),
    {
      root: rootElement,
      update: update,
      power: togglePower,
      dispose: dispose,
      cancelPending() {
        instanceId++
        controlSubmissionSequence = 0
        popupPickers.close()
        pendingControlCount = 0
        pendingControlPromise = Promise.resolve()
        isSending = false
        // 取消/关闭时同时清掉残留错误文案与成功态定时器，重开弹窗不显示上次失败信息。
        errorText = ''
        clearPendingState()
        feedbackTracker.dispose()
        feedbackTracker = createFeedback()
        feedbackElement.textContent = ''
        feedbackElement.hidden = true
        !isDisposed && render()
      },
    }
  )
}

export const { createWaterHeaterFeedback, waterHeaterCapabilities } = waterHeaterRendererModule
export function waterHeaterCapabilityStatusLabel(entityState: any) {
  const capabilities = waterHeaterRendererModule.waterHeaterCapabilities(entityState)
  if (!capabilities.available)
    return entityState?.state === 'unavailable' || entityState?.available === false ? '设备不可用' : '状态未知'
  if (capabilities.away) return '离家模式'
  if (entityState.state === 'off') return '已关闭'
  const presentationMode = climateRendererModule.climatePresentationMode(entityState, 'water-heater')
  return presentationMode === 'on'
    ? '已开启'
    : '当前模式 · ' +
        (presentationMode === 'high_demand'
          ? '高需求'
          : climateRendererModule.climateModeLabel(presentationMode, 'water-heater'))
}
const { climateIsPoweredOn, climateIsRunning, climatePowerCommand } = climateRendererModule
export const {
  climateModeLabel,
  climateModeIcon,
  climateSwingModeLabel,
  climateOptionPresentation,
  climateDialogTitle,
} = climateRendererModule
function purifierSpeedLevels(percentageStep: any) {
  const step = haNumber(percentageStep)
  if (step === null || step <= 0 || step > 100) return []
  const levelCount = Math.round(100 / step)
  return levelCount < 1 || levelCount > 10 || Math.abs(step - 100 / levelCount) > 0.02
    ? []
    : Array.from(
        {
          length: levelCount,
        },
        (_levelUnused, levelIndex) => ({
          label: levelCount === 3 ? ['低档', '中档', '高档'][levelIndex] : levelIndex + 1 + ' 档',
          percentage: Math.floor((100 * (levelIndex + 1)) / levelCount),
        }),
      )
}
export function climateState(entityId: any, receivedState: any) {
  const stateObject = receivedState?.newState || receivedState || {},
    attributes = attributesOf(stateObject)
  if (/^water_heater\.[a-z0-9_]+$/.test(entityId)) {
    const heaterCapabilities = waterHeaterRendererModule.waterHeaterCapabilities(stateObject),
      isWaterHeaterOn = heaterCapabilities.available && climateIsPoweredOn(stateObject, 'water-heater')
    return {
      entityId: entityId,
      raw: stateObject,
      waterHeater: true,
      ...heaterCapabilities,
      available: heaterCapabilities.available,
      on: isWaterHeaterOn,
      running: false,
      name: attributes.friendly_name || '热水器',
      mode: climateRendererModule.climatePresentationMode(stateObject, 'water-heater'),
      visualMode: isWaterHeaterOn ? 'heat' : 'off',
      temperatureUnit: heaterCapabilities.unit,
      rangeSupported: false,
      fanModes: [] as any[],
      swingModes: [] as any[],
      presetModes: [] as any[],
      turnOnSupported: heaterCapabilities.nativePower,
    }
  }
  if (/^fan\.[a-z0-9_]+$/.test(entityId)) {
    const isPurifierAvailable = stateObject.available !== false && ['on', 'off'].includes(stateObject.state),
      percentage = haNumber(attributes.percentage),
      purifierCapabilities = fanCapabilities(attributes)
    return {
      entityId: entityId,
      raw: stateObject,
      purifier: true,
      available: isPurifierAvailable,
      on: isPurifierAvailable && stateObject.state === 'on',
      running: isPurifierAvailable && stateObject.state === 'on',
      name: attributes.friendly_name || '空气净化器',
      mode: stateObject.state,
      visualMode: stateObject.state === 'on' ? 'other' : 'off',
      temperature: null as any,
      currentTemperature: null as any,
      temperatureSupported: false,
      rangeSupported: false,
      percentage: percentage,
      ...purifierCapabilities,
      percentageStep: haNumber(attributes.percentage_step) || 1,
      speedLevels: purifierCapabilities.percentageSupported ? purifierSpeedLevels(attributes.percentage_step) : [],
      modes: ['off', 'on'],
      fanModes: [] as any[],
      swingModes: [] as any[],
      presetMode: attributes.preset_mode || '',
      oscillating: attributes.oscillating === true,
      direction: attributes.direction || '',
      turnOnSupported: purifierCapabilities.canTurnOn,
      turnOffSupported: purifierCapabilities.canTurnOff,
    }
  }
  const modeOptionsByName = Object.fromEntries(
      Object.entries({
        hvacModes: 'hvac_modes',
        fanModes: 'fan_modes',
        swingModes: 'swing_modes',
        horizontalSwingModes: 'swing_horizontal_modes',
        presetModes: 'preset_modes',
      }).map(([optionGroupName, optionAttributeName]) => [
        optionGroupName,
        stringOptions(attributes[optionAttributeName]),
      ]),
    ),
    stateValue = typeof stateObject.state == 'string' ? stateObject.state : '',
    minimum = haNumber(attributes.min_temp),
    maximum = haNumber(attributes.max_temp),
    temperature = haNumber(attributes.temperature),
    supportedFeatures = featureFlags(attributes),
    targetLow = haNumber(attributes.target_temp_low),
    targetHigh = haNumber(attributes.target_temp_high),
    hasSupportedFeaturesAttribute = Object.hasOwn(attributes, 'supported_features'),
    resolveFeatureSupport = (featureBit: any, fallbackResult: any) =>
      hasSupportedFeaturesAttribute ? !!(supportedFeatures! & featureBit) : fallbackResult,
    hasTemperatureRange = minimum !== null && maximum !== null && maximum > minimum,
    temperatureUnit = ['°C', '°F', 'K'].includes(attributes.temperature_unit) ? attributes.temperature_unit : '°',
    parsedTargetStep = haNumber(attributes.target_temp_step),
    temperatureStep = parsedTargetStep! > 0 ? parsedTargetStep : temperatureUnit === '°F' ? 1 : 0.5,
    hasValidTargetStep = attributes.target_temp_step == null || parsedTargetStep! > 0,
    temperatureSupported = hasTemperatureRange && hasValidTargetStep && resolveFeatureSupport(1, temperature !== null),
    rangeSupported =
      hasTemperatureRange && hasValidTargetStep && resolveFeatureSupport(2, targetLow !== null && targetHigh !== null),
    available =
      /^(climate|water_heater)\.[a-z0-9_]+$/.test(entityId) &&
      stateObject.available !== false &&
      !!stateValue &&
      !['unknown', 'unavailable'].includes(stateValue)
  return {
    entityId: entityId,
    raw: stateObject,
    available: available,
    on: available && climateIsPoweredOn(stateObject, 'air-conditioner'),
    running:
      available &&
      !['unknown', 'unavailable'].includes(
        String(attributes.hvac_action || '')
          .trim()
          .toLowerCase(),
      ) &&
      climateIsRunning(stateObject, 'air-conditioner'),
    // 展示名只印名字：`climate.xxx` 这类实体 ID 对用户没有语义。
    name: String(attributes.friendly_name || '空调'),
    mode: stateValue,
    visualMode:
      !available || !climateIsPoweredOn(stateObject, 'air-conditioner')
        ? 'off'
        : stateValue === 'cool'
          ? 'cool'
          : stateValue === 'heat'
            ? 'heat'
            : 'other',
    temperature: temperature,
    currentTemperature: haNumber(attributes.current_temperature),
    targetLow: targetLow,
    targetHigh: targetHigh,
    minimum: minimum,
    maximum: maximum,
    step: temperatureStep,
    temperatureUnit: temperatureUnit,
    temperatureSupported: temperatureSupported,
    rangeSupported: rangeSupported,
    useTemperatureRange: rangeSupported && (stateValue === 'heat_cool' || !temperatureSupported),
    modes: modeOptionsByName.hvacModes,
    fanModes: resolveFeatureSupport(8, true) ? modeOptionsByName.fanModes : [],
    turnOnSupported: !!(supportedFeatures! & 256),
    turnOffSupported: !!(supportedFeatures! & 128),
    canTurnOn:
      !!(supportedFeatures! & 256) || modeOptionsByName.hvacModes.some((hvacModeName) => hvacModeName !== 'off'),
    canTurnOff: !!(supportedFeatures! & 128) || modeOptionsByName.hvacModes.includes('off'),
    swingModes: resolveFeatureSupport(32, true) ? modeOptionsByName.swingModes : [],
    horizontalSwingModes: resolveFeatureSupport(512, true) ? modeOptionsByName.horizontalSwingModes : [],
    presetModes: resolveFeatureSupport(16, true) ? modeOptionsByName.presetModes : [],
    fanMode: attributes.fan_mode || '',
    swingMode: attributes.swing_mode || '',
    horizontalSwingMode: attributes.swing_horizontal_mode || '',
    presetMode: attributes.preset_mode || '',
  }
}
/** 排气扇的 `switch.*` 主实体：底子是**没有风速能力**的净化器面板 —— 因此`percentageSupported` / `speedLevels` 都不存在，风速滑杆与档位按钮自然隐藏；开关命令由 `climatePowerControl` 特判成 `switch.turn_on/off`。 */
export function exhaustSwitchState(entityId: any, receivedState: any) {
  const stateObject = receivedState?.newState || receivedState || {},
    available = stateObject.available !== false && ['on', 'off'].includes(stateObject.state)
  return {
    ...climateState('', null),
    entityId,
    raw: stateObject,
    available,
    purifier: true,
    exhaustSwitch: true,
    name: attributesOf(stateObject).friendly_name || '排气扇',
    mode: stateObject.state,
    modes: ['off', 'on'] as string[],
    on: available && stateObject.state === 'on',
    running: available && stateObject.state === 'on',
    canTurnOn: true,
    canTurnOff: true,
    turnOnSupported: true,
    turnOffSupported: true,
  }
}

export function climatePowerControl(state: any, desiredOn = !state.on, lastMode = '') {
  if (!state.available) throw new Error('设备当前不可用。')
  /** 排气扇 switch.* 主实体（走 switch.turn_on/off，不是 fan.* 或 climate.*）；必须放在 purifier 分支之前。 */
  if (state.exhaustSwitch)
    return {
      entityId: state.entityId,
      domain: 'switch',
      service: desiredOn ? 'turn_on' : 'turn_off',
      data: {} as Record<string, any>,
    }
  if (state.waterHeater)
    return {
      entityId: state.entityId,
      ...waterHeaterRendererModule.waterHeaterPowerCommand(state.raw, desiredOn, lastMode),
    }
  if (state.purifier) {
    if (desiredOn ? !state.canTurnOn : !state.canTurnOff) throw new Error('设备不支持此开关操作。')
    return {
      entityId: state.entityId,
      domain: 'fan',
      service: desiredOn ? 'turn_on' : 'turn_off',
      data: {} as Record<string, any>,
    }
  }
  if (desiredOn ? !state.canTurnOn : !state.canTurnOff) throw new Error('设备尚未提供可用的开关模式。')
  if (!desiredOn && state.turnOffSupported)
    return {
      entityId: state.entityId,
      domain: 'climate',
      service: 'turn_off',
      data: {} as Record<string, any>,
    }
  if (desiredOn) {
    const restoreMode = lastMode || (state.on ? state.mode : '')
    if (restoreMode && restoreMode !== 'off' && state.modes.includes(restoreMode))
      return {
        entityId: state.entityId,
        domain: 'climate',
        service: 'set_hvac_mode',
        data: {
          hvac_mode: restoreMode,
        },
      }
    if (state.turnOnSupported)
      return {
        entityId: state.entityId,
        domain: 'climate',
        service: 'turn_on',
        data: {} as Record<string, any>,
      }
  }
  const command = climatePowerCommand(
    state.entityId,
    {
      ...state.raw,
      attributes: {
        ...attributesOf(state.raw),
        hvac_modes: state.modes,
      },
    },
    desiredOn,
    'air-conditioner',
    lastMode,
  )
  if (command.domain !== 'climate' || command.service !== 'set_hvac_mode')
    throw new Error('设备尚未提供可用的开关模式。')
  return {
    entityId: state.entityId,
    domain: 'climate',
    service: command.service,
    data: command.data,
  }
}
export function climateReportSource(receivedState: any) {
  const rawState = receivedState?.raw || receivedState
  return rawState?.newState?.haSource ?? rawState?.haSource
}
export function createClimateModeHistory({
  storage: initialStorage,
  scope: initialScope = '',
  source: initialSource,
}: {
  storage?: Storage
  scope?: string
  source?: string
} = {}) {
  const modesByEntityId = new Map()
  let storage = initialStorage,
    scope = initialScope,
    source = initialSource,
    isStorageUsable = true
  const isUsableMode = (candidateMode: any) =>
      typeof candidateMode == 'string' &&
      !!candidateMode.trim() &&
      candidateMode.length <= 120 &&
      // biome-ignore lint/suspicious/noControlCharactersInRegex: 模式名清洗：控制字符与括号属于非法输入
      !/[{}\[\]\x00-\x1f]/.test(candidateMode) &&
      !['off', 'unknown', 'unavailable'].includes(candidateMode),
    storageKeyFor = (historyEntityId: any) =>
      scope && /^(climate|water_heater)\.[a-z0-9_]+$/.test(historyEntityId)
        ? 'homeos:i3d-climate-mode:v1:' + scope + ':' + historyEntityId
        : ''
  function getStoredMode(lookupEntityId: any) {
    const storageKey = storageKeyFor(lookupEntityId)
    try {
      const storedMode = isStorageUsable && storageKey && storage?.getItem(storageKey)
      if (isUsableMode(storedMode)) return (modesByEntityId.set(lookupEntityId, storedMode), storedMode)
    } catch {
      isStorageUsable = false
    }
    return modesByEntityId.get(lookupEntityId) || ''
  }
  function writeStoredMode(historyEntityId: any, historyMode: any) {
    try {
      const observedStorageKey = storageKeyFor(historyEntityId)
      isStorageUsable && observedStorageKey && storage?.setItem(observedStorageKey, historyMode)
    } catch {
      isStorageUsable = false
    }
  }
  function observeClimateState(observedEntityId: any, observedReceivedState: any) {
    const reportedSource = climateReportSource(observedReceivedState)
    if (typeof source == 'string' && typeof reportedSource == 'string' && source !== reportedSource) return
    const observedState = climateState(observedEntityId, observedReceivedState)
    if (
      !(
        !observedState.available ||
        !observedState.on ||
        !isUsableMode(observedState.mode) ||
        !observedState.modes.includes(observedState.mode)
      ) &&
      getStoredMode(observedEntityId) !== observedState.mode
    ) {
      modesByEntityId.set(observedEntityId, observedState.mode)
      writeStoredMode(observedEntityId, observedState.mode)
    }
  }
  function clearModeHistory() {
    modesByEntityId.clear()
  }
  function switchSource(nextSource: any) {
    if (typeof nextSource != 'string' || nextSource === source) return
    source = nextSource
    modesByEntityId.clear()
    storage = undefined
    scope = ''
    isStorageUsable = true
  }
  function attachStorage(nextStorage: Storage | undefined, nextScope: any) {
    if (scope || !nextStorage || typeof nextScope != 'string' || !nextScope) return
    storage = nextStorage
    scope = nextScope
    for (const [historyEntityId, historyMode] of modesByEntityId) writeStoredMode(historyEntityId, historyMode)
  }
  return {
    get: getStoredMode,
    observe: observeClimateState,
    switchSource,
    attachStorage,
    clear: clearModeHistory,
  }
}
export function climateControl(deviceState: any, service: any, value: any) {
  if (deviceState.purifier) {
    if (!deviceState.available) throw new Error('设备当前不可用。')
    if (
      service === 'set_percentage' &&
      deviceState.percentageSupported &&
      haNumber(value) !== null &&
      haNumber!(value)! >= 0 &&
      haNumber!(value)! <= 100
    )
      return {
        entityId: deviceState.entityId,
        domain: 'fan',
        service: service,
        data: {
          percentage: haNumber(value),
        },
      }
    if (service === 'set_preset_mode' && deviceState.presetModes.includes(value))
      return {
        entityId: deviceState.entityId,
        domain: 'fan',
        service: service,
        data: {
          preset_mode: value,
        },
      }
    if (service === 'oscillate' && deviceState.oscillatingSupported && typeof value == 'boolean')
      return {
        entityId: deviceState.entityId,
        domain: 'fan',
        service: service,
        data: {
          oscillating: value,
        },
      }
    if (service === 'set_direction' && deviceState.directionSupported && ['forward', 'reverse'].includes(value))
      return {
        entityId: deviceState.entityId,
        domain: 'fan',
        service: service,
        data: {
          direction: value,
        },
      }
    throw new Error('空气净化器不支持此操作。')
  }
  if (!deviceState.available) throw new Error('设备当前不可用。')
  let serviceData
  if (deviceState.waterHeater && service === 'set_away_mode') {
    if (!deviceState.awaySupported || typeof value != 'boolean') throw new Error('设备不支持离家模式。')
    return {
      entityId: deviceState.entityId,
      domain: 'water_heater',
      service: service,
      data: {
        away_mode: value,
      },
    }
  }
  if (service === 'set_temperature') {
    const isRangeRequest = value !== null && typeof value == 'object'
    if (
      isRangeRequest
        ? !deviceState.rangeSupported || Object.keys(value).sort().join(',') !== 'target_temp_high,target_temp_low'
        : !deviceState.temperatureSupported
    )
      throw new Error('设备尚未提供可用的温度控制。')
    const fractionDigits = Math.min(
        8,
        Math.max(
          String(deviceState.step).split('.')[1]?.length || 0,
          String(deviceState.minimum).split('.')[1]?.length || 0,
        ),
      ),
      alignTemperature = (requestedTemperature: any) => {
        const parsedTemperature = haNumber(requestedTemperature)
        if (parsedTemperature === null) throw new Error('设备尚未提供可用的温度控制。')
        const maxSteps = Math.floor((deviceState.maximum - deviceState.minimum) / deviceState.step + 1e-8),
          stepIndex = Math.max(
            0,
            Math.min(maxSteps, Math.round((parsedTemperature - deviceState.minimum) / deviceState.step)),
          )
        return Number((deviceState.minimum + stepIndex * deviceState.step).toFixed(fractionDigits))
      }
    if (
      ((serviceData = isRangeRequest
        ? {
            target_temp_low: alignTemperature(value.target_temp_low),
            target_temp_high: alignTemperature(value.target_temp_high),
          }
        : {
            temperature: alignTemperature(value),
          }),
      isRangeRequest && serviceData.target_temp_low! > serviceData.target_temp_high!)
    )
      throw new Error('温区下限不能高于上限。')
  } else {
    const serviceSpec = (
      (deviceState.waterHeater
        ? {
            set_operation_mode: ['modes', 'operation_mode'],
          }
        : {
            set_hvac_mode: ['modes', 'hvac_mode'],
            set_fan_mode: ['fanModes', 'fan_mode'],
            set_swing_mode: ['swingModes', 'swing_mode'],
            set_swing_horizontal_mode: ['horizontalSwingModes', 'swing_horizontal_mode'],
            set_preset_mode: ['presetModes', 'preset_mode'],
          }) as Record<string, string[] | undefined>
    )[service]
    if (!serviceSpec || !deviceState[serviceSpec[0]].includes(value)) throw new Error('设备不支持此控制选项。')
    serviceData = {
      [serviceSpec[1]]: value,
    }
  }
  return {
    entityId: deviceState.entityId,
    domain: deviceState.waterHeater ? 'water_heater' : 'climate',
    service: service,
    data: serviceData,
  }
}
