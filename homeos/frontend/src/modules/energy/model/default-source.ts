/** 单个类别的默认 energySources 条目（轻量工厂：入口默认布局直接引用，避免把字段表 attr-maps 拉进首屏）。 */
import { ENERGY_CATEGORIES, type EnergyCategory } from './categories'

export function createDefaultEnergySource() {
  return {
    mode: 'convention',
    account: '',
    accountEntries: [{ number: '', label: '' }],
    accountEntities: [{ entityId: '', label: '' }],
    multiAccounts: [{ label: '', entityId: '', entityMap: {} }],
    primaryAccountIndex: 0,
    entityId: '',
    attrMap: {},
    entityMap: {},
  }
}

/** 全部类别的默认 energySources */
export function createDefaultEnergySources() {
  return Object.fromEntries(ENERGY_CATEGORIES.map((cat) => [cat, createDefaultEnergySource()])) as Record<
    EnergyCategory,
    ReturnType<typeof createDefaultEnergySource>
  >
}
