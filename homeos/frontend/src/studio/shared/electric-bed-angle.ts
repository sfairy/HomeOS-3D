/**
 * 电动床角度计算（自定义组合弹窗与电动床详情弹窗共用）。
 *
 * 实体状态值先按 min/max 归一化成 0–100 的百分比，再乘各自的旋转系数，
 * 避免不同量程的角度实体在视觉上转出相同幅度；读数统一处理单位属性。
 */

export type ElectricBedAngleRole = 'backrest' | 'leg' | 'waist'

/** 归一化百分比对应的旋转角度系数（负值表示 CSS 坐标下的旋转方向）。 */
export const ELECTRIC_BED_ANGLE_ROTATION_COEFFICIENTS: Record<ElectricBedAngleRole, number> = {
  backrest: -0.42,
  leg: -0.28,
  waist: -0.1,
}

/** 读取角度实体状态数值；无效或不可用时返回 null。 */
export function electricBedAngleValue(angleEntityState: any): number | null {
  const rawValue = Number(angleEntityState?.state)
  return Number.isFinite(rawValue) ? rawValue : null
}

/** 归一化为 0–100 的百分比；min/max 缺失或非法时按原始角度截断。 */
export function electricBedAnglePercent(angleEntityState: any): number {
  const rawValue = Number(angleEntityState?.state)
  if (!Number.isFinite(rawValue)) return 0
  const minimum = Number(angleEntityState?.attributes?.min),
    maximum = Number(angleEntityState?.attributes?.max)
  if (!Number.isFinite(minimum) || !Number.isFinite(maximum) || maximum <= minimum) {
    return Math.max(0, Math.min(100, rawValue))
  }
  return Math.max(0, Math.min(100, ((rawValue - minimum) / (maximum - minimum)) * 100))
}

/** 生成 CSS 角度值；实体角度不可用时返回 null，调用方可保留默认值。 */
export function electricBedAngleCssValue(role: ElectricBedAngleRole, angleEntityState: any): string | null {
  if (electricBedAngleValue(angleEntityState) === null) return null
  const rotationDegrees = electricBedAnglePercent(angleEntityState) * ELECTRIC_BED_ANGLE_ROTATION_COEFFICIENTS[role]
  return `${Math.round(rotationDegrees * 100) / 100}deg`
}

/** 格式化角度读数：遵循实体单位属性，缺省为度。 */
export function formatElectricBedAngle(angleEntityState: any): string {
  const rawValue = electricBedAngleValue(angleEntityState)
  if (rawValue === null) return '--'
  const rawUnit = String(angleEntityState?.attributes?.unit_of_measurement || '°').trim() || '°'
  const roundedValue = Math.round(rawValue * 10) / 10
  return `${roundedValue}${rawUnit}`
}
