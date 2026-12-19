/**
 * 空气净化器空气质量判定（渲染层详情弹窗与自定义组合弹窗共用）。
 *
 * 统一优先级：
 * 1. 空气质量实体/文本有可识别状态时，先按文本解析等级并输出统一中文文案；
 * 2. 否则回落到 PM2.5 数值阈值（μg/m³）。
 *
 * 阈值与文案只保留这一份，避免两处弹窗给出不同质量结论。
 */

export type AirQualityLevel = 'excellent' | 'good' | 'warning' | 'poor' | 'unknown'

export interface AirQualityDisplay {
  text: string
  level: AirQualityLevel
}

/** PM2.5（μg/m³）分级阈值。 */
export const AIR_PURIFIER_PM25_THRESHOLDS = Object.freeze({
  excellent: 35,
  good: 75,
  warning: 115,
})

const AIR_QUALITY_STATE_LABELS: Record<string, string> = {
  excellent: '空气优',
  good: '空气良',
  moderate: '一般',
  fair: '一般',
  poor: '较差',
  unhealthy: '较差',
  very_poor: '很差',
  verypoor: '很差',
}

function normalizeAirQualityText(value: unknown): string {
  const text = String(value ?? '').trim()
  return ['', 'unknown', 'unavailable'].includes(text.toLowerCase()) ? '' : text
}

function levelFromStateText(text: string): AirQualityLevel {
  const lowerCaseText = text.toLowerCase()
  if (/very.?poor|severe|很差|较差|重度|严重|poor|unhealthy|中度/.test(lowerCaseText)) return 'poor'
  if (/moderate|fair|一般|轻度|污染/.test(lowerCaseText)) return 'warning'
  if (/excellent|优/.test(lowerCaseText)) return 'excellent'
  if (/good|良/.test(lowerCaseText)) return 'good'
  return 'unknown'
}

function parseParticulateValue(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const numericValue = Number(value)
    return Number.isFinite(numericValue) && numericValue >= 0 ? numericValue : null
  }
  return null
}

/**
 * 解析空气质量展示文案与等级。
 *
 * @param airQualityText 空气质量实体原始状态文本（可缺省）
 * @param pm25Value PM2.5 原始数值（可缺省）
 */
export function resolveAirQualityDisplay({
  airQualityText,
  pm25Value,
}: {
  airQualityText?: unknown
  pm25Value?: unknown
} = {}): AirQualityDisplay {
  const stateText = normalizeAirQualityText(airQualityText)
  if (stateText) {
    const knownLabel = AIR_QUALITY_STATE_LABELS[stateText.toLowerCase()]
    return {
      text: knownLabel || stateText,
      level: levelFromStateText(stateText),
    }
  }

  const particulateValue = parseParticulateValue(pm25Value)
  if (particulateValue === null) return { text: '--', level: 'unknown' }
  if (particulateValue <= AIR_PURIFIER_PM25_THRESHOLDS.excellent) return { text: '空气优', level: 'excellent' }
  if (particulateValue <= AIR_PURIFIER_PM25_THRESHOLDS.good) return { text: '空气良', level: 'good' }
  if (particulateValue <= AIR_PURIFIER_PM25_THRESHOLDS.warning) return { text: '轻度污染', level: 'warning' }
  return { text: '空气较差', level: 'poor' }
}

/** 仪表进度百分比。 */
export const AIR_QUALITY_GAUGE_PROGRESS: Record<AirQualityLevel, number> = {
  excellent: 72,
  good: 58,
  warning: 42,
  poor: 26,
  unknown: 0,
}

/** 仪表强调色与其半透明底。 */
export const AIR_QUALITY_ACCENTS: Record<AirQualityLevel, { accent: string; soft: string }> = {
  excellent: { accent: '#76cfa1', soft: 'rgba(118,207,161,.13)' },
  good: { accent: '#76cfa1', soft: 'rgba(118,207,161,.13)' },
  warning: { accent: '#e4b15f', soft: 'rgba(228,177,95,.15)' },
  poor: { accent: '#db7770', soft: 'rgba(219,119,112,.15)' },
  unknown: { accent: '#7d8990', soft: 'rgba(125,137,144,.13)' },
}
