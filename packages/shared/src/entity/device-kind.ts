/** 设备类型（kind）唯一词汇表 —— 前端侧。两边「kind 集合」与「kind → 渲染形态」必须逐条相等，任一单侧改动都要同步另一侧。 */

/** 与后端 `CLIMATE_KINDS` 逐条对应（顺序也保持一致，便于人工比对）。 */
export const CLIMATE_KINDS = [
  'ac_split',
  'ac_central',
  'boiler',
  'floor_heating',
  'water_heater',
  'bath_heater',
  'unknown',
] as const

export type ClimateDeviceKind = (typeof CLIMATE_KINDS)[number]

/** 3D 面板 / 控制弹窗只有三种渲染形态；新增形态必须同时改后端映射与门禁口径。 */
export const CLIMATE_RENDER_TYPES = ['air-conditioner', 'bath-heater', 'water-heater'] as const

export type ClimateRenderType = (typeof CLIMATE_RENDER_TYPES)[number]

/** kind → 渲染形态。`boiler` / `floor_heating` 是供暖设备，温度与模式的交互和空调同构，因此复用空调面板而不单开第四套 UI；`unknown`（后端尚未确认）与历史默认值一致，落到空调。 */
export const CLIMATE_RENDER_TYPE_BY_KIND: Readonly<Record<ClimateDeviceKind, ClimateRenderType>> = Object.freeze({
  ac_split: 'air-conditioner',
  ac_central: 'air-conditioner',
  boiler: 'air-conditioner',
  floor_heating: 'air-conditioner',
  water_heater: 'water-heater',
  bath_heater: 'bath-heater',
  unknown: 'air-conditioner',
})

/** 是否为合法 climate kind。注意这里包含 `unknown`：它是**权威结论**（后端判不出来、等用户确认），与「调用方传了个表外值」不是一回事。 */
export function isClimateDeviceKind(value: unknown): value is ClimateDeviceKind {
  return typeof value === 'string' && (CLIMATE_KINDS as readonly string[]).includes(value)
}

/** kind → 渲染形态；表外取值返回 `''`。`unknown` 也返回 `''`：它没有「形态」可言，兜底由调用方决定（通常是空调面板，但那属于 UI 默认值，不是分类结论）。 */
export function climateRenderTypeFromKind(value: unknown): ClimateRenderType | '' {
  return isClimateDeviceKind(value) && value !== 'unknown' ? CLIMATE_RENDER_TYPE_BY_KIND[value] : ''
}
