/**
 * 模型 / 庭院 → 材质主题槽位的映射（上游 `model-material-theme-roles.js`）。
 *
 * 上游按「GLB 材质名 + 顶点角色属性」直接选槽；本仓库已经有更细的**语义角色**体系
 * （`resolveModelMaterialRole`：语义槽位表 → 材质名 → 角色表 → 顺序 → 默认），
 * 所以这里只做一层「角色 → 槽位」的收敛，避免再维护第三张表。
 *
 * 收敛原则：
 * - 只映射**用户一眼能认出来**的部件（墙、地面、柜体、台面、软装、金属、家电）；
 * - 玻璃、发光体、屏、水、书本等保持原样 —— 上色会把「透明」变成「实心」；
 * - 映射不到就返回 `null`，调用方原样保留材质（即「主题只覆盖它认识的部件」）。
 */

import { resolveModelFamily, resolveModelMaterialRole } from './model-material-roles'
import type { MaterialThemeSlotId } from './material-theme-slots'

/** 角色 → 槽位。键是 `resolveModelMaterialRole().role`。 */
const ROLE_TO_SLOT: Readonly<Record<string, MaterialThemeSlotId>> = Object.freeze({
  body: 'furnitureWood',
  panel: 'cabinetWood',
  door: 'cabinetWood',
  drawer: 'cabinetWood',
  cabinetDoor: 'cabinetWood',
  wood: 'furnitureWood',
  woodwork: 'cabinetWood',
  joinery: 'cabinetWood',
  furniture: 'furnitureWood',
  furnitureLight: 'furnitureWood',
  furnitureDark: 'woodDark',
  furnitureSoft: 'softAccent',
  top: 'countertop',
  countertop: 'countertop',
  stone: 'countertop',
  marble: 'countertop',
  seat: 'sofaFabric',
  upholstery: 'sofaFabric',
  fabric: 'sofaFabric',
  bedding: 'bedding',
  rug: 'rug',
  curtain: 'curtain',
  base: 'woodDark',
  leg: 'woodDark',
  frame: 'metalFrame',
  metal: 'metalFrame',
  handle: 'metalFrame',
  trim: 'metalFrame',
  appliance: 'appliance',
  applianceDark: 'appliance',
  applianceSoft: 'appliance',
  device: 'appliance',
  paint: 'wall',
  interior: 'wall',
  accent: 'softAccent',
})

/** 不参与主题覆盖的角色：透明/发光/水体/屏幕类，强行上色会改变物理观感。 */
const SKIP_ROLES = new Set([
  'glass',
  'emissive',
  'lit',
  'screen',
  'water',
  'foliage',
  'book',
  'recess',
  'lamp',
  'decor',
  'decorAccent',
  'vehicle',
])

const CABINET_FAMILY = new Set(['cabinet', 'joinery', 'woodwork', 'wardrobe', 'shelf', 'kitchen'])
const DEVICE_FAMILY = new Set(['device', 'appliance', 'kitchenAppliance'])

/** 按 itemType 直接锁定的槽位（优先级高于角色）。 */
const TYPE_TO_SLOT: Readonly<Record<string, MaterialThemeSlotId>> = Object.freeze({
  rug: 'rug',
  curtain: 'curtain',
  bed: 'bedding',
  sofa: 'sofaFabric',
  chair: 'softAccent',
  door: 'interiorDoor',
  entrydoor: 'entryDoor',
  wall: 'wall',
  pillar: 'wall',
  beam: 'wall',
  courtyardArea: 'courtyardStone',
  courtyardPath: 'courtyardStone',
  courtyardFence: 'courtyardWood',
  courtyardGate: 'courtyardWood',
})

export function isApplianceThemeModel(itemType: string): boolean {
  return (
    DEVICE_FAMILY.has(resolveModelFamily(itemType)) || /^(fridge|washer|dryer|oven|microwave|dishwasher)/.test(itemType)
  )
}

/** 庭院对象 → 槽位（草地按 `style` 分，其余按类型）。 */
export function courtyardThemeSlot(itemType: string, style?: string): MaterialThemeSlotId | null {
  if (itemType === 'courtyard-area') {
    return style === 'lawn' || style === 'grass' ? 'courtyardGrass' : 'courtyardStone'
  }
  if (itemType === 'courtyard-path') return 'courtyardStone'
  if (itemType === 'courtyard-fence' || itemType === 'courtyard-gate') return 'courtyardWood'
  return null
}

/**
 * 解析一个模型材质对应的主题槽位；`null` 表示「主题不覆盖这个材质」。
 */
export function modelMaterialThemeSlot(
  itemType: string,
  materialName: string | undefined,
  materialIndex = 0,
): MaterialThemeSlotId | null {
  const exact = TYPE_TO_SLOT[itemType]
  if (exact) return exact

  const resolution = resolveModelMaterialRole(itemType, materialName, materialIndex)
  const role = resolution?.role || ''
  if (SKIP_ROLES.has(role)) return null

  const mapped = ROLE_TO_SLOT[role]
  if (!mapped) return null

  // 角色是「通用」的，按模型族收敛到更精确的槽位。
  const family = resolveModelFamily(itemType)
  if (mapped === 'furnitureWood' || mapped === 'cabinetWood') {
    if (CABINET_FAMILY.has(family) || itemType.startsWith('kitchen')) return 'cabinetWood'
    if (isApplianceThemeModel(itemType)) return 'appliance'
  }
  if (mapped === 'metalFrame' && isApplianceThemeModel(itemType) && role === 'metal') return 'appliance'
  return mapped
}
