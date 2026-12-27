/**
 * 电量阈值单一来源：3D 运行/渲染器与 2D 实体模块都从这里取口径。
 *
 * ≤ 20% 危险、≤ 40% 警告、其余正常；无法解析时为 unknown。
 * 放在根 `core/base` 是为了同时满足根模块（modules/entities）与 studio 的依赖边界。
 */
export type BatteryLevelTone = 'danger' | 'warn' | 'good' | 'unknown'

export const BATTERY_DANGER_THRESHOLD = 20
export const BATTERY_WARNING_THRESHOLD = 40
/** 兼容旧命名：低电量告警阈值与危险阈值保持一致。 */
export const BATTERY_LOW_THRESHOLD = BATTERY_DANGER_THRESHOLD

export function batteryLevelTone(value: number | string | null | undefined): BatteryLevelTone {
  const numericValue = typeof value === 'number' ? value : Number.parseFloat(String(value ?? ''))
  if (!Number.isFinite(numericValue)) return 'unknown'
  if (numericValue <= BATTERY_DANGER_THRESHOLD) return 'danger'
  if (numericValue <= BATTERY_WARNING_THRESHOLD) return 'warn'
  return 'good'
}

export function batteryToneToValueTone(tone: BatteryLevelTone): 'danger' | 'warning' | 'neutral' {
  return tone === 'danger' ? 'danger' : tone === 'warn' ? 'warning' : 'neutral'
}
