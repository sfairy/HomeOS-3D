import { formatHANumber } from '@/studio/shared/util/ha-number'
import { batteryLevelTone } from '@/studio/shared/util/battery-level'
import { wallPlanPoints } from '@/studio/shared/scene/arc'

/** 精度映射推导（舞台所需）。由 runtime 统一发布 `number-formats`，这里只做再导出。 */
export { entityNumberFormats } from '@/studio/shared/util/ha-number'

/** 环境标签的默认信息框宽度与文字大小。 */
export const DEFAULT_LABEL_SIZE = 360
export const DEFAULT_LABEL_ICON_SIZE = 21
/** 编辑器与运行时共用的尺寸上下限。 */
export const MAX_LABEL_SIZE = 800
export const MAX_LABEL_ICON_SIZE = 32
/** 下限沿用历史值，避免出现无法阅读的卡片。 */
export const MIN_LABEL_SIZE = 100
export const MIN_LABEL_ICON_SIZE = 9
export const ENVIRONMENT_METRICS = [
    {
      key: 'temperature',
      label: '温度',
      icon: 'thermometer',
      classes: ['temperature'],
      names: /(?:^|[_. ])(?:temperature|temp)(?:_|$)|温度/i,
    },
    {
      key: 'humidity',
      label: '湿度',
      icon: 'water-percent',
      classes: ['humidity'],
      names: /(?:^|[_. ])(?:humidity|relative_humidity)(?:_|$)|湿度/i,
    },
    {
      key: 'formaldehyde',
      label: '甲醛',
      icon: 'molecule',
      classes: ['formaldehyde'],
      names: /(?:^|[_. ])(?:formaldehyde|hcho)(?:_|$)|甲醛/i,
    },
    {
      key: 'pm25',
      label: 'PM2.5',
      icon: 'blur',
      classes: ['pm25'],
      names: /(?:^|[_. ])pm_?2[._]?5(?:_|$| )/i,
    },
    {
      key: 'pm10',
      label: 'PM10',
      icon: 'grain',
      classes: ['pm10'],
      names: /(?:^|[_. ])pm_?10(?:_|$| )/i,
    },
    {
      key: 'co2',
      label: 'CO₂',
      icon: 'molecule-co2',
      classes: ['carbon_dioxide'],
      names: /(?:^|[_. ])(?:co2|co₂|carbon_dioxide)(?:_|$)|二氧化碳/i,
    },
    {
      key: 'tvoc',
      label: 'TVOC',
      icon: 'flask-outline',
      classes: ['volatile_organic_compounds', 'volatile_organic_compounds_parts'],
      names: /(?:^|[_. ])(?:tvoc|voc|volatile_organic_compounds)(?:_|$)|挥发性有机物/i,
    },
    {
      key: 'aqi',
      label: 'AQI',
      icon: 'air-filter',
      classes: ['aqi'],
      names: /(?:^|[_. ])aqi(?:_|$)|空气质量指数/i,
    },
    {
      key: 'illuminance',
      label: '光照',
      icon: 'white-balance-sunny',
      classes: ['illuminance'],
      names: /(?:^|[_. ])(?:illuminance|illumi|lux)(?:_|$)|光照|照度/i,
    },
  ],
  ENVIRONMENT_BATTERY = {
    key: 'battery',
    label: '电量',
    icon: 'battery',
    classes: ['battery'],
    names: /(?:^|[_. ])(?:battery|battery_level)(?:_|$)|电量|电池/i,
  },
  ENVIRONMENT_SENSORS = [...ENVIRONMENT_METRICS, ENVIRONMENT_BATTERY]
const layoutSignatureByElement = new WeakMap<any, string>()
const layoutStateByElement = new WeakMap<
  any,
  {
    requestedColumnCount: number
    observer?: any
    lastWidth?: number
    lastSignature?: string
    fontPromise?: Promise<unknown>
  }
>()
/** 读取最近一次布局签名（不触碰 DOM，供标记同步阶段拼测量键）。 */
export function environmentLayoutSignature(hostElement: any): string {
  return layoutStateByElement.get(hostElement)?.lastSignature || hostElement?.dataset?.meterLayout || ''
}
/**
 * 环境卡片读数布局：测量图标/标签/读数/单位自然宽度，计算列数、窄列与堆叠态，并同步网格。
 * 不再写 `hostElement.style.minWidth` 副作用；返回卡片实际所需外边宽度供 marker 同步命中与锚点几何。
 */
export function layoutEnvironmentReadings(hostElement: any, requestedColumnCount = 0): number {
  if (!hostElement?.querySelector || !hostElement.isConnected) return 0
  const selector = hostElement.querySelector('.i3d-temperature-humidity-values')
  if (!selector?.children) return 0
  const ownerDocument = hostElement.ownerDocument,
    defaultView = ownerDocument?.defaultView,
    num =
      Number.isInteger(requestedColumnCount) && requestedColumnCount >= 1 && requestedColumnCount <= 4
        ? requestedColumnCount
        : 0
  let layoutState = layoutStateByElement.get(hostElement)
  if (!layoutState) {
    layoutState = { requestedColumnCount: num }
    layoutStateByElement.set(hostElement, layoutState)
  }
  layoutState.requestedColumnCount = num
  if (!layoutState.observer && defaultView?.ResizeObserver) {
    try {
      const observer = new defaultView.ResizeObserver(() => {
        if (!hostElement.isConnected) {
          layoutState?.observer?.disconnect?.()
          layoutState && (layoutState.observer = null)
          layoutStateByElement.delete(hostElement)
          layoutSignatureByElement.delete(hostElement)
          return
        }
        layoutSignatureByElement.delete(hostElement)
        layoutEnvironmentReadings(hostElement, layoutState?.requestedColumnCount || 0)
      })
      observer.observe(selector)
      layoutState.observer = observer
    } catch {
      layoutState.observer = undefined
    }
  }
  const fonts = ownerDocument?.fonts
  if (!layoutState.fontPromise && fonts?.ready?.then) {
    layoutState.fontPromise = Promise.resolve(fonts.ready)
      .then(() => {
        if (!hostElement.isConnected) return
        layoutSignatureByElement.delete(hostElement)
        layoutEnvironmentReadings(hostElement, layoutState?.requestedColumnCount || 0)
      })
      .catch(() => undefined)
  }
  const filter = [...selector.children].filter((visibleCellElement: any) => !visibleCellElement.hidden),
    contains = hostElement.classList.contains('is-metric-names-hidden'),
    computedHostStyle = defaultView?.getComputedStyle?.(hostElement),
    computedSelectorStyle = defaultView?.getComputedStyle?.(selector),
    themeScope = hostElement.closest?.('[data-scene-style]'),
    theme = themeScope?.getAttribute?.('data-scene-style') || '',
    fontStatus = String(fonts?.status || ''),
    measuredClientWidth = selector.clientWidth,
    cellsSignature = filter
      .map((signatureCellElement: any) =>
        [
          signatureCellElement.textContent || '',
          [...(signatureCellElement.children || [])]
            .map((cellChildElement: any) => (cellChildElement.hidden ? 'h' : 'v'))
            .join(','),
        ].join(':'),
      )
      .join('|'),
    join = [
      hostElement.style.width,
      hostElement.style.fontSize,
      computedHostStyle?.fontSize || '',
      computedHostStyle?.fontFamily || '',
      computedHostStyle?.fontWeight || '',
      computedHostStyle?.zoom || String(defaultView?.devicePixelRatio || ''),
      theme,
      fontStatus,
      measuredClientWidth,
      selector.clientWidth,
      contains,
      num,
      cellsSignature,
    ].join('|')
  if (layoutSignatureByElement.get(hostElement) === join && layoutState.lastWidth) return layoutState.lastWidth
  selector.classList.remove('is-meter-narrow')
  selector.classList.remove('is-meter-stacked')
  selector.classList.add('is-meter-measuring')
  const gridColumnGapPx = parseFloat(computedSelectorStyle?.columnGap) || 0,
    gridRowGapPx = parseFloat(computedSelectorStyle?.rowGap) || 0,
    list = [0, 0, 0, 0]
  let maxCellColumnGapPx = 0
  filter.forEach((metricCellElement: any) => {
    maxCellColumnGapPx = Math.max(
      maxCellColumnGapPx,
      parseFloat(defaultView?.getComputedStyle?.(metricCellElement)?.columnGap) || 0,
    )
    let cellChildIndex = 0
    ;[...(metricCellElement.children || [])].forEach((cellChildElement: any) => {
      const childColumnIndex = cellChildIndex
      cellChildIndex += 1
      cellChildElement.hidden ||
        (list[childColumnIndex] = Math.max(list[childColumnIndex] || 0, Number(cellChildElement.offsetWidth) || 0))
    })
  })
  const [iconWidth, labelWidth, numberWidth, unitWidth] = list,
    max = Math.max(
      1,
      list.reduce((accumulatedWidth, columnWidth) => accumulatedWidth + columnWidth, 0) +
        (contains ? 2 : 3) * maxCellColumnGapPx,
    ),
    horizontalInsetPx =
      (parseFloat(computedHostStyle?.paddingLeft) || 0) +
      (parseFloat(computedHostStyle?.paddingRight) || 0) +
      (parseFloat(computedHostStyle?.borderLeftWidth) || 0) +
      (parseFloat(computedHostStyle?.borderRightWidth) || 0),
    styleWidthPx = parseFloat(hostElement.style.width) || 0,
    clientWidth = measuredClientWidth > 0 ? measuredClientWidth : Math.max(0, styleWidthPx - horizontalInsetPx),
    fittingColumnCount =
      max > 0 && clientWidth > 0
        ? Math.max(1, Math.floor((clientWidth + gridColumnGapPx) / (max + gridColumnGapPx)))
        : 1,
    columnCount = Math.max(1, Math.min(Math.max(1, filter.length), num || fittingColumnCount)),
    cellWidthPx = Math.max(1, (clientWidth - (columnCount - 1) * gridColumnGapPx) / columnCount),
    valueNeedWidth = numberWidth + (unitWidth > 0 ? maxCellColumnGapPx + unitWidth : 0),
    inlineNeedWidth = Math.max(
      iconWidth + (contains ? 0 : labelWidth) + maxCellColumnGapPx,
      valueNeedWidth,
      contains ? 0 : labelWidth,
    ),
    stackedThreshold = inlineNeedWidth + Math.max(maxCellColumnGapPx, 1) * 2,
    isNarrow = max > cellWidthPx + 0.5,
    isStacked = isNarrow && cellWidthPx + 0.5 < stackedThreshold,
    meterRowGapPx = Math.max(1, Math.min(4, gridRowGapPx || 4))
  // 先把本轮所有布局读取做完，再统一写入样式/class/dataset，避免写完宽度后立刻再读 offsetWidth 造成强制回流。
  const renderedWidth = Math.max(
      Number(hostElement.offsetWidth) || 0,
      Number(hostElement.scrollWidth) || 0,
      styleWidthPx,
      Math.ceil(clientWidth + horizontalInsetPx),
    ),
    requiredWidth = Math.max(1, renderedWidth)
  selector.style.setProperty('--meter-unit-width', list[3] + 'px')
  selector.style.setProperty('--meter-cell-width', cellWidthPx + 'px')
  selector.style.setProperty('--meter-row-gap', meterRowGapPx + 'px')
  selector.style.gridTemplateColumns = 'repeat(' + columnCount + ', minmax(0, 1fr))'
  selector.classList.remove('is-meter-measuring')
  selector.classList.toggle('is-meter-narrow', isNarrow)
  selector.classList.toggle('is-meter-stacked', isStacked)
  hostElement.dataset.meterLayout = join
  layoutState.lastWidth = requiredWidth
  layoutState.lastSignature = join
  if (measuredClientWidth > 0) layoutSignatureByElement.set(hostElement, join)
  return requiredWidth
}
export function normalizeTemperatureHumidity(rawConfig: any) {
  const allowedFieldNames = [
    'id',
    'floorId',
    'label',
    ...ENVIRONMENT_SENSORS.map(({ key: metricKey }) => metricKey + 'EntityId'),
    'x',
    'y',
    'height',
    'heightOffset',
    'followFloor',
    'size',
    'iconSize',
    'hitSize',
    'visible',
    'opacity',
    'showMetricNames',
    'columns',
  ]
  return Object.fromEntries(
    allowedFieldNames
      .filter((fieldName) => Object.hasOwn(rawConfig, fieldName))
      .map((retainedFieldName) => [retainedFieldName, rawConfig[retainedFieldName]]),
  )
}
export function temperatureHumidityFloorCenter(floor: any) {
  const options = floor?.plan || floor?.scene || {}
  let floorPlanPoints = (options.walls || [])
    .flatMap((wall: any) => wallPlanPoints(wall))
    .filter((point: any) => Number.isFinite(point?.x) && Number.isFinite(point?.y))
  floorPlanPoints.length ||
    (floorPlanPoints = (options.items || []).filter(
      (floorItem: any) => Number.isFinite(floorItem.x) && Number.isFinite(floorItem.y),
    ))
  const resolveAxisCenter = (axisName: any) =>
    floorPlanPoints.length
      ? Math.round(
          (Math.min(...floorPlanPoints.map((minCandidatePoint: any) => minCandidatePoint[axisName])) +
            Math.max(...floorPlanPoints.map((maxCandidatePoint: any) => maxCandidatePoint[axisName]))) *
            50,
        ) / 100
      : 0
  return {
    x: resolveAxisCenter('x'),
    y: resolveAxisCenter('y'),
  }
}
type EnvironmentMetricTone = 'good' | 'warn' | 'bad' | 'cold' | 'unknown'

/**
 * 环境卡片阈值单一来源：按实际居住/气象场景与国标取值，避免线性拍脑袋。
 * - 温度（°C）：GB/T 18883 冬季 16–24℃、夏季 22–28℃，取 18–26℃ 为舒适；<18 偏冷（冰蓝，不报红），26–30 偏热，>30 过热告警。
 * - 湿度（%）：40–60% 最佳；≥65% 会触发后端霉菌风险（默认 moldHumidityThreshold=65），>80% 易结露长霉；<35% 偏干，<25% 过干。
 * - PM2.5（μg/m³）：GB 3095 一类 35 / 二类 75；>75 已属轻度污染，且后端 IAQ 默认 ≥75 提醒。
 * - PM10（μg/m³）：GB 3095 24h 一类 50 / 二类 150。
 * - CO₂（ppm）：GB/T 18883 限值 1000；1200 以上开始影响注意力，>1500 明显闷浊。
 * - 甲醛：GB/T 18883 1h 限值 0.08 mg/m³（80 μg/m³）；0.08–0.10 过渡告警，>0.10 超标。
 * - TVOC：GB/T 18883 8h 限值 0.60 mg/m³（600 μg/m³）；1.0 mg/m³ 以上超标。
 * - AQI：HJ 633 优 ≤50、良 51–100、轻度 101–150、中度 ≥151；卡片三档与天气卡片一致（≤50 绿、≤150 琥珀、>150 红）。
 * - 光照（lx）：<20 过暗，<100 偏暗，>5000 强光炫光；100–5000 属正常室内/窗边照度。
 * - 电量（%）：沿用 batteryLevelTone（≤20 告警、≤40 提醒）。
 */
const ENVIRONMENT_METRIC_THRESHOLDS = {
  temperature: { coldCelsius: 18, warnCelsius: 26, badCelsius: 30 },
  humidity: { badDry: 25, warnDry: 35, warnHumid: 65, badHumid: 80 },
  pm25: { good: 35, warn: 75 },
  pm10: { good: 50, warn: 150 },
  co2: { good: 1000, warn: 1500 },
  formaldehyde: { goodUg: 80, warnUg: 100 },
  tvoc: { goodUg: 600, warnUg: 1000 },
  aqi: { good: 50, warn: 150 },
  illuminance: { dark: 20, dim: 100, glare: 5000 },
} as const

/** 单位归一化：统一小写，并把 micro sign（µ）与希腊字母 μ 都折叠成 u，避免漏判 μg/m³。 */
function normalizeUnitKey(unit: string) {
  return String(unit || '')
    .trim()
    .toLowerCase()
    .replace(/[µμ]/g, 'u')
}

function temperatureCelsius(value: number, unitKey: string) {
  if (unitKey.includes('k')) return value - 273.15
  if (unitKey.includes('°f') || unitKey.includes('℉') || unitKey === 'f' || unitKey.includes('fahrenheit')) {
    return ((value - 32) * 5) / 9
  }
  return value
}

/** 环境标签各指标的阈值着色（温度/湿度/PM2.5/PM10/CO₂/甲醛/TVOC/AQI/光照/电量）。 */
export function environmentMetricTone(metricKey: string, value: unknown, unit = ''): EnvironmentMetricTone {
  const numericValue = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''))
  if (!Number.isFinite(numericValue)) return 'unknown'
  const normalizedUnit = normalizeUnitKey(unit)
  switch (metricKey) {
    case 'temperature': {
      const celsius = temperatureCelsius(numericValue, normalizedUnit)
      const { coldCelsius, warnCelsius, badCelsius } = ENVIRONMENT_METRIC_THRESHOLDS.temperature
      // 偏冷用冰蓝色 cold 而非告警红：低温属于舒适度提示，红色只留给过热与空气污染。
      if (celsius < coldCelsius) return 'cold'
      if (celsius > badCelsius) return 'bad'
      if (celsius > warnCelsius) return 'warn'
      return 'good'
    }
    case 'humidity': {
      const { badDry, warnDry, warnHumid, badHumid } = ENVIRONMENT_METRIC_THRESHOLDS.humidity
      if (numericValue < badDry || numericValue > badHumid) return 'bad'
      if (numericValue < warnDry || numericValue >= warnHumid) return 'warn'
      return 'good'
    }
    case 'pm25': {
      // 个别传感器以 mg/m³ 上报，先折算成 μg/m³ 再套 35 / 75 国标。
      const microgramValue = normalizedUnit.includes('mg') ? numericValue * 1000 : numericValue
      const { good, warn } = ENVIRONMENT_METRIC_THRESHOLDS.pm25
      return microgramValue <= good ? 'good' : microgramValue <= warn ? 'warn' : 'bad'
    }
    case 'pm10': {
      const microgramValue = normalizedUnit.includes('mg') ? numericValue * 1000 : numericValue
      const { good, warn } = ENVIRONMENT_METRIC_THRESHOLDS.pm10
      return microgramValue <= good ? 'good' : microgramValue <= warn ? 'warn' : 'bad'
    }
    case 'co2': {
      // 少数传感器以 % 上报（0.08% = 800 ppm），统一折算为 ppm。
      const ppmValue = normalizedUnit.includes('%') ? numericValue * 10000 : numericValue
      const { good, warn } = ENVIRONMENT_METRIC_THRESHOLDS.co2
      return ppmValue <= good ? 'good' : ppmValue <= warn ? 'warn' : 'bad'
    }
    case 'formaldehyde': {
      // 甲醛统一折算为 μg/m³：ppb ≈ 1.23 μg/m³（25℃、MW 30.03），ppm = 1230 μg/m³，空单位按 mg/m³ 处理。
      const microgramValue = normalizedUnit.includes('ppb')
        ? numericValue * 1.23
        : normalizedUnit.includes('ppm')
          ? numericValue * 1230
          : normalizedUnit.includes('ug')
            ? numericValue
            : numericValue * 1000
      const { goodUg, warnUg } = ENVIRONMENT_METRIC_THRESHOLDS.formaldehyde
      return microgramValue <= goodUg ? 'good' : microgramValue <= warnUg ? 'warn' : 'bad'
    }
    case 'tvoc': {
      // TVOC 统一折算为 μg/m³：ppb 按甲苯当量 ≈ 3.8 μg/m³（600 μg/m³ ≈ 158 ppb），ppm = 3800 μg/m³；
      // 空单位保留历史启发式（>10 视为 μg，否则视为 mg）。
      const microgramValue = normalizedUnit.includes('ppb')
        ? numericValue * 3.8
        : normalizedUnit.includes('ppm')
          ? numericValue * 3800
          : normalizedUnit.includes('ug')
            ? numericValue
            : normalizedUnit.includes('mg') || numericValue <= 10
              ? numericValue * 1000
              : numericValue
      const { goodUg, warnUg } = ENVIRONMENT_METRIC_THRESHOLDS.tvoc
      return microgramValue <= goodUg ? 'good' : microgramValue <= warnUg ? 'warn' : 'bad'
    }
    case 'aqi': {
      const { good, warn } = ENVIRONMENT_METRIC_THRESHOLDS.aqi
      return numericValue <= good ? 'good' : numericValue <= warn ? 'warn' : 'bad'
    }
    case 'illuminance': {
      const { dark, dim, glare } = ENVIRONMENT_METRIC_THRESHOLDS.illuminance
      if (numericValue < dark) return 'bad'
      if (numericValue < dim || numericValue > glare) return 'warn'
      return 'good'
    }
    case 'battery': {
      const tone = batteryLevelTone(numericValue)
      return tone === 'good' ? 'good' : tone === 'warn' ? 'warn' : tone === 'danger' ? 'bad' : 'unknown'
    }
    default:
      return 'unknown'
  }
}

/** 读取实体状态时间戳（优先 last_reported，再回退 last_updated / last_changed，减少同值上报伪过期）。 */
export function environmentStateTimestampMs(state: unknown): number | null {
  const rawState = (state as any)?.newState || state
  if (!rawState) return null
  for (const timestampKey of ['last_reported', 'last_updated', 'last_changed']) {
    const timestamp = Date.parse(String(rawState?.[timestampKey] ?? rawState?.attributes?.[timestampKey] ?? ''))
    if (Number.isFinite(timestamp)) return timestamp
  }
  return null
}

export function temperatureHumidityReading(readingState: any, displayPrecision: number | null = null) {
  const entityState = readingState?.newState || readingState,
    stateValue = entityState?.state,
    finite =
      entityState?.available !== false &&
      ['string', 'number'].includes(typeof stateValue) &&
      String(stateValue).trim() !== '' &&
      Number.isFinite(Number(stateValue))
  return {
    available: finite,
    // 精度来自 HA 的 `options.sensor`：舞台经 `number-formats` 通道拿到，缺省时原样显示。
    value: finite ? formatHANumber(stateValue, displayPrecision) : '—',
    unit: finite ? String(entityState.attributes?.unit_of_measurement || '') : '',
  }
}
export function temperatureHumidityEntities(widgetConfigs: any[] = []) {
  return widgetConfigs.flatMap((widgetConfig) =>
    ENVIRONMENT_SENSORS.map(({ key: sensorMetricKey }) => widgetConfig[sensorMetricKey + 'EntityId'])
      .filter(Boolean)
      .map((entityId) => ({
        entityId: entityId,
      })),
  )
}
export function matchesTemperatureHumidityEntity(entityConfig: any, targetMetricKey: any, matchState: any) {
  if (
    !/^sensor\.[a-z0-9_]+$/.test(entityConfig.entityId || '') ||
    entityConfig.disabledBy != null ||
    entityConfig.disabled_by != null ||
    entityConfig.enabled === false ||
    ['missing', 'disabled'].includes(entityConfig.status)
  )
    return false
  const stateAttributes = (matchState?.newState || matchState)?.attributes || {},
    deviceClass =
      stateAttributes.device_class ||
      entityConfig.deviceClass ||
      entityConfig.device_class ||
      entityConfig.attributes?.device_class,
    matchedMetric = ENVIRONMENT_SENSORS.find((candidateMetric) => candidateMetric.key === targetMetricKey)
  if (!matchedMetric) return false
  if (deviceClass) return matchedMetric.classes.includes(deviceClass)
  const text =
    stateAttributes.unit_of_measurement ||
    entityConfig.unitOfMeasurement ||
    entityConfig.unit_of_measurement ||
    entityConfig.attributes?.unit_of_measurement ||
    ''
  if (['°C', '°F', '℃', '℉', 'K'].includes(text)) return targetMetricKey === 'temperature'
  if (['lx', 'lux'].includes(text)) return targetMetricKey === 'illuminance'
  const lowerCase = entityConfig.entityId.toLowerCase()
  if (/(?:^|[_.])(?:filter|life|progress)(?:_|$)/.test(lowerCase)) return false
  const nameMatchedMetric = ENVIRONMENT_SENSORS.find((metric) => metric.names.test(lowerCase))
  if (nameMatchedMetric) return nameMatchedMetric.key === targetMetricKey
  const replace = String(entityConfig.name || '').replace(/温湿度(?:计|传感器)?/g, '')
  return matchedMetric.names.test(replace) || matchedMetric.names.test(replace.replace(/[\u4e00-\u9fff]/g, ' '))
}
