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
  { requestedColumnCount: number; observer?: any; lastWidth?: number; fontPromise?: Promise<unknown> }
>()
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
            .map(
              (cellChildElement: any) =>
                (cellChildElement.hidden ? 'h' : 'v') +
                (cellChildElement.classList?.contains('i3d-meter-sparkline') ? 's' : ''),
            )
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
      if (cellChildElement.classList?.contains('i3d-meter-sparkline')) return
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
  selector.style.setProperty('--meter-unit-width', list[3] + 'px')
  selector.style.setProperty('--meter-cell-width', cellWidthPx + 'px')
  selector.style.setProperty('--meter-row-gap', meterRowGapPx + 'px')
  selector.style.gridTemplateColumns = 'repeat(' + columnCount + ', minmax(0, 1fr))'
  selector.classList.remove('is-meter-measuring')
  selector.classList.toggle('is-meter-narrow', isNarrow)
  selector.classList.toggle('is-meter-stacked', isStacked)
  hostElement.dataset.meterLayout = join
  const renderedWidth = Math.max(
      Number(hostElement.offsetWidth) || 0,
      Number(hostElement.scrollWidth) || 0,
      styleWidthPx,
      Math.ceil(clientWidth + horizontalInsetPx),
    ),
    requiredWidth = Math.max(1, renderedWidth)
  layoutState.lastWidth = requiredWidth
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
export type EnvironmentMetricTone = 'good' | 'warn' | 'bad' | 'unknown'

/** 环境标签各指标的阈值着色（温度/湿度/PM2.5/PM10/CO₂/甲醛/TVOC/AQI/光照/电量）。 */
export function environmentMetricTone(metricKey: string, value: unknown, unit = ''): EnvironmentMetricTone {
  const numericValue = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''))
  if (!Number.isFinite(numericValue)) return 'unknown'
  const normalizedUnit = String(unit || '').toLowerCase()
  switch (metricKey) {
    case 'temperature': {
      const celsius =
        normalizedUnit.includes('°f') || normalizedUnit.includes('℉') ? ((numericValue - 32) * 5) / 9 : numericValue
      if (celsius < 16 || celsius > 30) return 'bad'
      if (celsius < 18 || celsius > 26) return 'warn'
      return 'good'
    }
    case 'humidity':
      if (numericValue < 25 || numericValue > 75) return 'bad'
      if (numericValue < 35 || numericValue > 65) return 'warn'
      return 'good'
    case 'pm25':
      return numericValue <= 35 ? 'good' : numericValue <= 75 ? 'warn' : 'bad'
    case 'pm10':
      return numericValue <= 50 ? 'good' : numericValue <= 150 ? 'warn' : 'bad'
    case 'co2':
      return numericValue <= 1000 ? 'good' : numericValue <= 1500 ? 'warn' : 'bad'
    case 'formaldehyde': {
      const microgramUnit = normalizedUnit.includes('µg') || normalizedUnit.includes('ug')
      const goodLimit = microgramUnit ? 80 : 0.08,
        warnLimit = microgramUnit ? 100 : 0.1
      return numericValue <= goodLimit ? 'good' : numericValue <= warnLimit ? 'warn' : 'bad'
    }
    case 'tvoc': {
      const microgramUnit = normalizedUnit.includes('µg') || normalizedUnit.includes('ug') || numericValue > 10
      const goodLimit = microgramUnit ? 600 : 0.6,
        warnLimit = microgramUnit ? 1000 : 1
      return numericValue <= goodLimit ? 'good' : numericValue <= warnLimit ? 'warn' : 'bad'
    }
    case 'aqi':
      return numericValue <= 50 ? 'good' : numericValue <= 100 ? 'warn' : 'bad'
    case 'illuminance':
      if (numericValue < 20) return 'bad'
      if (numericValue < 100 || numericValue > 2000) return 'warn'
      return 'good'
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
