/**
 * 庭院门的共享模型标识。
 *
 * 庭院门是 `scene.items` 里的可摆放物品，但在门锁 / 门磁 / 开门器里要与
 * 墙体门（`door:<id>`）共用同一套「门模型」身份空间，因此统一加
 * `courtyard-gate:` 前缀，避免与同名物品 id 或墙体门 id 冲突。
 */
export const COURTYARD_GATE_MODEL_PREFIX = 'courtyard-gate:'

export const COURTYARD_GATES = Object.freeze({
  'garden-gate': Object.freeze({ label: '庭院门', doorType: 'double' }),
  'garden-gate-solid': Object.freeze({ label: '双扇实木院门', doorType: 'double' }),
  'garden-gate-arch': Object.freeze({ label: '拱形铁艺院门', doorType: 'solid' }),
})

export function isCourtyardGate(item: any) {
  return Object.hasOwn(COURTYARD_GATES, item?.type)
}

export function courtyardGateModelId(id: any) {
  return COURTYARD_GATE_MODEL_PREFIX + id
}
