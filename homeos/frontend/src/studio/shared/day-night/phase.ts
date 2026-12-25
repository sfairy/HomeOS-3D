/** 日夜相位判定：日出日落优先，日照不可用时回退本地时间。 */

import {
  DEFAULT_TIMES,
  enabledDayNight,
  followsSun,
  validTimes,
  type DayNightConfig,
  type DayNightPhase,
} from './schema'

export function resolvePhase(
  config: unknown,
  sunState: string | null | undefined,
  now: Date = new Date(),
): DayNightPhase | null {
  if (!enabledDayNight(config)) return null
  const dayNight = config as DayNightConfig
  if (followsSun(dayNight)) {
    if (sunState === 'above_horizon') return 'day'
    if (sunState === 'below_horizon') return 'night'
  }
  const { dayStart, nightStart } = validTimes(dayNight) ? dayNight : DEFAULT_TIMES
  const clock = [now.getHours(), now.getMinutes()].map((part) => String(part).padStart(2, '0')).join(':')
  return (dayStart < nightStart ? clock >= dayStart && clock < nightStart : clock >= dayStart || clock < nightStart)
    ? 'day'
    : 'night'
}

export function includeSun(entityIds: Set<string>, config: unknown, limit = 4096) {
  if (!followsSun(config)) return false
  if (entityIds.size < limit) entityIds.add('sun.sun')
  return entityIds.size <= limit && entityIds.has('sun.sun')
}
