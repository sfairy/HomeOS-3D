const WEATHER_VISUALS_BY_CONDITION = {
  sunny: ['clear-day', '晴'],
  'clear-night': ['clear-night', '晴'],
  partlycloudy: ['partly-cloudy-day', '多云'],
  cloudy: ['overcast', '阴'],
  rainy: ['rain', '小雨'],
  pouring: ['extreme-rain', '大雨'],
  lightning: ['thunderstorms', '雷电'],
  'lightning-rainy': ['thunderstorms-rain', '雷雨'],
  snowy: ['snow', '下雪'],
  'snowy-rainy': ['sleet', '雨夹雪'],
  fog: ['fog', '雾'],
  windy: ['wind', '大风'],
  'windy-variant': ['wind', '有风'],
  hail: ['hail', '冰雹'],
  exceptional: ['code-red', '异常天气'],
}
export function weatherVisual(condition: any, sunPosition = '') {
  let normalizedCondition = String(condition || '')
    .trim()
    .toLowerCase()
  const isBelowHorizon = sunPosition === 'below_horizon'
  return (
    isBelowHorizon && normalizedCondition === 'sunny' && (normalizedCondition = 'clear-night'),
    isBelowHorizon && normalizedCondition === 'partlycloudy'
      ? ['partly-cloudy-night', '多云']
      : (WEATHER_VISUALS_BY_CONDITION as any)[normalizedCondition] || [
          'code-red',
          normalizedCondition && !['unknown', 'unavailable'].includes(normalizedCondition)
            ? normalizedCondition
            : '天气不可用',
        ]
  )
}
export function meteoconUrl(iconName: any) {
  const normalizedIconName = String(iconName || '').trim()
  return /^[a-z0-9-]+$/.test(normalizedIconName)
    ? '/static/vendor/meteocons/fill/' + normalizedIconName + '.svg'
    : '/static/vendor/meteocons/fill/code-red.svg'
}
function resolveColor(colorCandidate: any, fallbackColor: any) {
  const trimmedColor = String(colorCandidate || '').trim()
  return /^(#[\da-f]{3,8}|rgba?\([\d\s.,%]+\)|hsla?\([\d\s.,%]+\))$/i.test(trimmedColor) ? trimmedColor : fallbackColor
}
const CHART_THRESHOLD_FALLBACK_COLORS = [
  '#ddffc2',
  'var(--wk-success, #5fd69a)',
  '#ff8e52',
  'var(--wk-danger, #ff6b72)',
]
function sampleArrayAtRatio(values: any, ratio: any) {
  if (!values.length) return NaN
  const scaledIndex = (values.length - 1) * ratio,
    lowerIndex = Math.floor(scaledIndex),
    upperIndex = Math.ceil(scaledIndex)
  return lowerIndex === upperIndex
    ? values[lowerIndex]
    : values[lowerIndex] + (values[upperIndex] - values[lowerIndex]) * (scaledIndex - lowerIndex)
}
function normalizedThresholds(thresholds: any) {
  return (Array.isArray(thresholds) ? thresholds : [])
    .filter((entry) => Number.isFinite(Number(entry?.value)))
    .map((threshold) => ({
      value: Number(threshold.value),
      color: resolveColor(threshold.color, '#5fd69a'),
    }))
    .sort((leftEntry, rightEntry) => leftEntry.value - rightEntry.value)
}
function automaticThresholds(series: any) {
  const sortedValues = (Array.isArray(series) ? series : [])
    .map((seriesValue) => Number(seriesValue?.value ?? seriesValue))
    .filter((numericSeriesValue) => Number.isFinite(numericSeriesValue))
    .sort((leftValue, rightValue) => leftValue - rightValue)
  if (!sortedValues.length) return []
  let minimumValue = sampleArrayAtRatio(sortedValues, sortedValues.length >= 5 ? 0.05 : 0),
    maximumValue = sampleArrayAtRatio(sortedValues, sortedValues.length >= 5 ? 0.95 : 1)
  if (!Number.isFinite(minimumValue) || !Number.isFinite(maximumValue)) return []
  maximumValue < minimumValue && ([minimumValue, maximumValue] = [maximumValue, minimumValue])
  const valueSpan = maximumValue - minimumValue,
    spanEpsilon = Math.max(Math.abs(minimumValue), Math.abs(maximumValue), 1) * 1e-9
  if (valueSpan <= spanEpsilon) {
    const padding = Math.max(Math.abs(minimumValue) * 0.01, 0.01)
    return [
      {
        value: minimumValue - padding,
        color: CHART_THRESHOLD_FALLBACK_COLORS[0],
      },
      {
        value: minimumValue,
        color: CHART_THRESHOLD_FALLBACK_COLORS[1],
      },
      {
        value: minimumValue + padding,
        color: CHART_THRESHOLD_FALLBACK_COLORS[2],
      },
      {
        value: minimumValue + padding * 2,
        color: CHART_THRESHOLD_FALLBACK_COLORS[3],
      },
    ]
  }
  const step = valueSpan / (CHART_THRESHOLD_FALLBACK_COLORS.length - 1)
  return CHART_THRESHOLD_FALLBACK_COLORS.map((colorScaleColor, colorIndex) => ({
    value: minimumValue + step * colorIndex,
    color: colorScaleColor,
  }))
}
export function resolvedThresholds(manualThresholds: any, seriesValues: any, thresholdMode = '') {
  const normalizedManualThresholds = normalizedThresholds(manualThresholds)
  return thresholdMode === 'auto'
    ? automaticThresholds(seriesValues)
    : thresholdMode === 'manual' || normalizedManualThresholds.length
      ? normalizedManualThresholds
      : automaticThresholds(seriesValues)
}
export function thresholdColor(sortedThresholds: any, value: any) {
  const orderedThresholds = (Array.isArray(sortedThresholds) ? sortedThresholds : [])
    .filter((candidate: any) => Number.isFinite(Number(candidate?.value)))
    .sort((leftEntry: any, rightEntry: any) => Number(leftEntry.value) - Number(rightEntry.value))
  return (
    orderedThresholds.filter((candidate: any) => value >= Number(candidate.value)).at(-1)?.color ||
    orderedThresholds[0]?.color ||
    'var(--wk-success, #5fd69a)'
  )
}
export function smoothChartPath(points: any) {
  if (!points.length) return ''
  if (points.length === 1) return 'M' + Number(points[0].x || 0).toFixed(3) + ' ' + Number(points[0].y || 0).toFixed(3)
  let path = 'M' + points[0].x.toFixed(3) + ' ' + points[0].y.toFixed(3)
  for (let index = 0; index < points.length - 1; index += 1) {
    const currentPoint = points[index],
      nextPoint = points[index + 1],
      previousPoint = points[index - 1] || currentPoint,
      afterNextPoint = points[index + 2] || nextPoint,
      control1X = currentPoint.x + (nextPoint.x - previousPoint.x) / 6,
      control1Y = currentPoint.y + (nextPoint.y - previousPoint.y) / 6,
      control2X = nextPoint.x - (afterNextPoint.x - currentPoint.x) / 6,
      control2Y = nextPoint.y - (afterNextPoint.y - currentPoint.y) / 6
    path +=
      ' C' +
      control1X.toFixed(3) +
      ' ' +
      control1Y.toFixed(3) +
      ' ' +
      control2X.toFixed(3) +
      ' ' +
      control2Y.toFixed(3) +
      ' ' +
      nextPoint.x.toFixed(3) +
      ' ' +
      nextPoint.y.toFixed(3)
  }
  return path
}
