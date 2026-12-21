/** 能源统计类别 ID（轻量常量模块：入口默认布局只依赖这里，不拉整张字段表 attr-maps）。 */
export const ENERGY_CATEGORIES = ['grid', 'gas', 'water', 'ct', 'cu'] as const
/** 能源统计类别（与 ENERGY_CATEGORIES 元组元素对齐） */
export type EnergyCategory = (typeof ENERGY_CATEGORIES)[number]
