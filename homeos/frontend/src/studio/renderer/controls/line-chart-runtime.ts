import { formatHANumber } from '@/studio/shared/util/ha-number'

/** 把实体状态/历史值解析为有限数值；`unknown` / `unavailable` / 空串返回 NaN（避免 Number(null) === 0 的假零值）。 */
export function parseChartNumeric(value: any): number {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN
  if (typeof value !== 'string') return NaN
  const trimmed = value.trim()
  if (!trimmed) return NaN
  const normalized = trimmed.toLowerCase()
  if (normalized === 'unknown' || normalized === 'unavailable' || normalized === 'none' || normalized === 'null') {
    return NaN
  }
  const numeric = Number(trimmed)
  if (Number.isFinite(numeric)) return numeric
  const leadingNumber = trimmed.match(/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/i)
  if (!leadingNumber) return NaN
  const parsedLeading = Number(leadingNumber[0])
  return Number.isFinite(parsedLeading) ? parsedLeading : NaN
}

export function lineChartGeometry(samples: any, originX = 0, originY = 5, chartWidth = 100, chartHeight = 59) {
  const validSamples = (Array.isArray(samples) ? samples : []).filter(
    (sample: any) => Number.isFinite(Number(sample?.timestamp)) && Number.isFinite(Number(sample?.value)),
  )
  if (!validSamples.length) {
    return {
      dataMin: NaN,
      dataMax: NaN,
      minimum: 0,
      maximum: 1,
      span: 1,
      firstTime: 0,
      lastTime: 1,
      points: [],
    }
  }
  const minValue = Math.min(...validSamples.map((minSample: any) => Number(minSample.value))),
    maxValue = Math.max(...validSamples.map((maxSample: any) => Number(maxSample.value))),
    valueRange = maxValue - minValue,
    maxAbsValue = Math.max(Math.abs(minValue), Math.abs(maxValue), 0.001),
    padding = Math.max(0.0001, valueRange * 0.12, maxAbsValue * 0.02),
    axisMin = minValue - padding,
    axisMax = maxValue + padding,
    axisSpan = Math.max(0.000001, axisMax - axisMin),
    firstTimestamp = Number(validSamples[0].timestamp),
    lastTimestamp = Math.max(firstTimestamp + 1, Number(validSamples.at(-1)!.timestamp)),
    chartPoints = validSamples.map((sample: any) => ({
      ...sample,
      x: originX + ((Number(sample.timestamp) - firstTimestamp) / (lastTimestamp - firstTimestamp)) * chartWidth,
      y: originY + ((axisMax - Number(sample.value)) / axisSpan) * chartHeight,
    }))
  return {
    dataMin: minValue,
    dataMax: maxValue,
    minimum: axisMin,
    maximum: axisMax,
    span: axisSpan,
    firstTime: firstTimestamp,
    lastTime: lastTimestamp,
    points: chartPoints,
  }
}
function normalizedStatePrecision(precisionSetting: any) {
  if (precisionSetting == null || precisionSetting === '' || precisionSetting === 'auto') return 'auto'
  const precisionNumber = Number(precisionSetting)
  return Number.isInteger(precisionNumber) && precisionNumber >= 0 && precisionNumber <= 4 ? precisionNumber : 'auto'
}
function automaticNumericPrecision(magnitudeInput: any) {
  const magnitude = Math.abs(Number(magnitudeInput))
  return !Number.isFinite(magnitude) || magnitude === 0 || magnitude >= 100
    ? 0
    : magnitude >= 10
      ? 1
      : magnitude >= 1
        ? 2
        : magnitude >= 0.01
          ? 3
          : 4
}
export function formatNumericValue(numericValue: any, precisionRequest = 'auto') {
  const rawValue = typeof numericValue === 'number' ? numericValue : parseChartNumeric(numericValue)
  if (!Number.isFinite(rawValue)) return '--'
  const normalizedPrecision = normalizedStatePrecision(precisionRequest)
  if (normalizedPrecision !== 'auto') return formatHANumber(rawValue, normalizedPrecision)
  const formattedNumber = rawValue.toFixed(automaticNumericPrecision(rawValue))
  return String(Number(formattedNumber))
}
export function formatLineChartValue(sampleValue: any, precisionOption = 'auto') {
  return formatNumericValue(sampleValue, precisionOption)
}
/** 当前值未知时返回主题中性色，而不是误用「正常」绿色。 */
export function chartCurrentColor(sortedThresholds: any, value: any) {
  if (!Number.isFinite(typeof value === 'number' ? value : parseChartNumeric(value))) {
    return 'var(--wk-muted, #8794a1)'
  }
  const numericValue = typeof value === 'number' ? value : parseChartNumeric(value)
  const candidates = (Array.isArray(sortedThresholds) ? sortedThresholds : [])
    .filter((candidate: any) => Number.isFinite(Number(candidate?.value)))
    .sort((left: any, right: any) => Number(left.value) - Number(right.value))
  return (
    candidates.filter((candidate: any) => numericValue >= Number(candidate.value)).at(-1)?.color ||
    candidates[0]?.color ||
    'var(--wk-success, #5fd69a)'
  )
}
/** 当前状态不可用时隐藏单位，避免出现「-- °C」的误导文案。 */
export function chartStateUnit(value: any, unit: any) {
  return Number.isFinite(typeof value === 'number' ? value : parseChartNumeric(value)) ? String(unit || '') : ''
}
