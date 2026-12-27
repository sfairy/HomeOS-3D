/** 0.9.7 交互 3D / 日志诊断共享契约类型。对应上游 `modules/interaction3d/extra-sources.js`、`light-combinations.js`、`solar-binding.js` 与 `static/global-log.js` 新增字段；供配置编辑器、舞台、日志弹窗和后端校验共用，避免各模块重复声明后再漂移。 */

/** 灯光同层组合（`config.lightCombinations`）。 */
export interface LightCombinationConfig {
  id: string
  label?: string
  floorId?: string
  memberIds: string[]
  x?: number
  y?: number
  height?: number
  size?: number
  iconSize?: number
  hitSize?: number
  icon?: string
  clickAction?: string
  [key: string]: unknown
}

/** 舞台中的组合灯光条目：组合展开后的虚拟条目。 */
export interface LightCombinationEntry<Item extends { id: string } = { id: string }> extends LightCombinationConfig {
  isLightCombination: true
  memberItems: Item[]
}
