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
  // 「优良」是良，不是优；先判良再判优，避免 `/优/` 宽匹配把「优良」误判为 excellent。
  if (/good|优良|良/.test(lowerCaseText)) return 'good'
  if (/excellent|优/.test(lowerCaseText)) return 'excellent'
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

/** 仪表进度百分比（无 PM2.5 数值时的等级兜底值）。 */
export const AIR_QUALITY_GAUGE_PROGRESS: Record<AirQualityLevel, number> = {
  excellent: 72,
  good: 58,
  warning: 42,
  poor: 26,
  unknown: 0,
}

/**
 * 按真实 PM2.5 数值计算仪表进度：数值越低弧段越满（0 μg/m³ → 100%），
 * 超出警告阈值后按比例收窄到最低 8%。数值缺失时回退到等级静态值。
 */
export function resolveAirQualityGaugeProgress(level: AirQualityLevel, pm25Value?: unknown): number {
  const value = parseParticulateValue(pm25Value)
  if (value === null) return AIR_QUALITY_GAUGE_PROGRESS[level]
  const excellent = AIR_PURIFIER_PM25_THRESHOLDS.excellent
  const good = AIR_PURIFIER_PM25_THRESHOLDS.good
  const warning = AIR_PURIFIER_PM25_THRESHOLDS.warning
  if (value <= excellent) return Math.round(100 - (value / excellent) * 28)
  if (value <= good) return Math.round(72 - ((value - excellent) / (good - excellent)) * 30)
  if (value <= warning) return Math.round(42 - ((value - good) / (warning - good)) * 16)
  const over = Math.min(1, (value - warning) / warning)
  return Math.max(8, Math.round(26 - over * 18))
}

/** 仪表强调色与其半透明底（全部走语义令牌，暗色 / 暖木主题自动适配）。 */
export const AIR_QUALITY_ACCENTS: Record<AirQualityLevel, { accent: string; soft: string }> = {
  excellent: {
    accent: 'var(--wk-vis-air-excellent, var(--wk-success, #5fd69a))',
    soft: 'var(--wk-success-soft, rgba(95, 214, 154, 0.12))',
  },
  good: {
    accent: 'var(--wk-vis-air-good, #9fd58a)',
    soft: 'rgba(159, 213, 138, 0.14)',
  },
  warning: {
    accent: 'var(--wk-vis-air-moderate, var(--wk-warning, #ffb020))',
    soft: 'var(--wk-warning-soft, rgba(255, 176, 32, 0.12))',
  },
  poor: {
    accent: 'var(--wk-vis-air-poor, var(--wk-danger, #ff6b72))',
    soft: 'var(--wk-danger-soft, rgba(255, 107, 114, 0.12))',
  },
  unknown: {
    accent: 'var(--wk-vis-air-unknown, var(--wk-muted, #8794a1))',
    soft: 'var(--wk-sensor-offline-soft, rgba(135, 148, 161, 0.12))',
  },
}
