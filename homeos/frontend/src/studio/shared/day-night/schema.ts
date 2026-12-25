/** 仪表盘日夜文档：默认值、校验与规范化。移植自 1.0.0 `day-night.js`。 */

export const DEFAULT_TIMES = { dayStart: '07:00', nightStart: '19:00' } as const
export const DAY_NIGHT_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/

export type DayNightPhase = 'day' | 'night'
export type DayNightMode = 'sun' | 'schedule'

export type DayNightConfig = {
  schemaVersion: 1
  enabled: boolean
  mode: DayNightMode
  basePhase: DayNightPhase
  dayStart: string
  nightStart: string
}

export const otherPhase = (phase: DayNightPhase): DayNightPhase => (phase === 'day' ? 'night' : 'day')

export function validTimes(config: { dayStart?: unknown; nightStart?: unknown }) {
  const dayStart = String(config.dayStart || '')
  const nightStart = String(config.nightStart || '')
  return DAY_NIGHT_TIME.test(dayStart) && DAY_NIGHT_TIME.test(nightStart) && dayStart !== nightStart
}

export function normalizeDayNight(raw: unknown): DayNightConfig | null {
  if (!raw || typeof raw !== 'object') return null
  const source = raw as Record<string, unknown>
  const mode: DayNightMode = source.mode === 'schedule' ? 'schedule' : 'sun'
  const basePhase: DayNightPhase = source.basePhase === 'day' ? 'day' : 'night'
  const times = validTimes(source)
    ? { dayStart: String(source.dayStart), nightStart: String(source.nightStart) }
    : { ...DEFAULT_TIMES }
  return {
    schemaVersion: 1,
    enabled: source.enabled === true,
    mode,
    basePhase,
    ...times,
  }
}

export const enabledDayNight = (config: unknown): config is DayNightConfig => {
  const source = config as DayNightConfig | null
  return source?.schemaVersion === 1 && source.enabled === true
}

export const followsSun = (config: unknown) =>
  enabledDayNight(config) && ((config as DayNightConfig).mode ?? 'sun') === 'sun'
