/** 材质主题的槽位表（对齐上游 `material-theme-slots.js`）。21 个槽位按分组展示；每组字段能力（贴图 / 旋转 / 镜像 / 金属度 / 明暗）与后端 `SLOT_FIELDS` 逐项一致，前端工作台只渲染允许的能力，后端入口也拒绝不支持的字段。 */

import { WARM_WOOD_STYLE } from '../scene/studio-scene-style'
import { NATURAL_WOOD_STYLE } from '../scene/natural-wood-style'

/** 21 个材质槽位（顺序即工作台里的展示顺序）。 */
const MATERIAL_THEME_SLOT_IDS = Object.freeze([
  'floorWood',
  'floorTile',
  'wall',
  'wallTop',
  'cabinetWood',
  'furnitureWood',
  'woodDark',
  'countertop',
  'sofaFabric',
  'bedding',
  'softAccent',
  'rug',
  'curtain',
  'interiorDoor',
  'entryDoor',
  'metalFrame',
  'buildingGlass',
  'appliance',
  'courtyardGrass',
  'courtyardStone',
  'courtyardWood',
] as const)

export type MaterialThemeSlotId = (typeof MATERIAL_THEME_SLOT_IDS)[number]

/** 槽位允许的贴图尺寸档：地面类槽可用 1024 贴图，其余只允许 ≤512；`null` 表示不支持贴图。 */
export type MaterialThemeSlotTarget = 'floor' | 'standard'

export interface MaterialThemeSlot {
  id: MaterialThemeSlotId
  /** 工作台里的展示名。 */
  name: string
  /** 分组（室内建筑 / 室内木石 / 室内软装 / 门窗与设备 / 室外环境）。 */
  group: string
  /** 贴图目标档（`floor` / `standard` / `null` 不支持贴图）；同时决定 `texture` 能力。 */
  target: MaterialThemeSlotTarget | null
  /** 是否允许贴图（等价于 `target !== null`）。 */
  texture: boolean
  /** 贴图是否允许旋转（0/90/180/270）。 */
  rotate: boolean
  /** 贴图是否允许镜像拼接。 */
  mirror: boolean
  /** 是否只允许纯色（对齐上游 `colorOnly`：不暴露贴图 / 粗糙度 / 金属度 / 明暗，只保留颜色）。 */
  colorOnly: boolean
  /** 是否暴露金属度滑块。 */
  metalness: boolean
  /** 是否暴露明暗（±20）滑块。 */
  tone: boolean
  /** 场景调色板里对应的键（取不到时依次尝试 `fallbackPaletteKeys`，再退回 `fallbackColor`）。 */
  paletteKey: string
  /** 调色板键的备选键。有的槽在调色板里根本没有同名键（`curtain` / `entryDoor`），只写 `paletteKey` 会永远吃兜底常量 —— 换了风格主题的窗帘 / 入户门也不会跟着变。 */
  fallbackPaletteKeys: readonly string[]
  /** 兜底颜色（上游默认风格的基色）。 */
  fallbackColor: number
}

const GROUP_BUILDING = '室内建筑'
const GROUP_WOOD_STONE = '室内木石'
const GROUP_SOFT = '室内软装'
const GROUP_OPENINGS = '门窗与设备'
const GROUP_OUTDOOR = '室外环境'

function defineSlot(
  id: MaterialThemeSlotId,
  name: string,
  group: string,
  target: MaterialThemeSlotTarget | null,
  paletteKey: string,
  fallbackColor: number,
  flags: Partial<Pick<MaterialThemeSlot, 'rotate' | 'mirror' | 'metalness' | 'tone' | 'colorOnly'>> = {},
  fallbackPaletteKeys: readonly string[] = [],
): MaterialThemeSlot {
  return Object.freeze({
    id,
    name,
    group,
    target,
    texture: target !== null,
    rotate: flags.rotate ?? false,
    mirror: flags.mirror ?? false,
    colorOnly: flags.colorOnly ?? false,
    metalness: flags.metalness ?? false,
    tone: flags.tone ?? false,
    paletteKey,
    fallbackPaletteKeys: Object.freeze([...fallbackPaletteKeys]),
    fallbackColor,
  })
}

/** 木纹/石纹/布艺类槽位：允许贴图 + 旋转 + 镜像（对齐上游 `x = { rotate: true, mirror: true }`）。 */
const TEXTURED = { rotate: true, mirror: true } as const
/** 地面类贴图槽：在 TEXTURED 之上多一个明暗滑块（上游 `B = { ...x, tone: true }`）。 */
const FLOOR = { ...TEXTURED, tone: true } as const

export const MATERIAL_THEME_SLOTS: Readonly<Record<MaterialThemeSlotId, MaterialThemeSlot>> = Object.freeze({
  floorWood: defineSlot('floorWood', '室内木地板', GROUP_BUILDING, 'floor', 'floor', 0x586174, FLOOR),
  floorTile: defineSlot('floorTile', '室内瓷砖／石材地面', GROUP_BUILDING, 'floor', 'floor', 0x586174, FLOOR),
  wall: defineSlot('wall', '室内墙面／横梁／立柱', GROUP_BUILDING, 'standard', 'wall', 0x9099aa),
  wallTop: defineSlot('wallTop', '墙顶切面与地台边', GROUP_BUILDING, null, 'wallTop', 0xc7d0de),
  cabinetWood: defineSlot(
    'cabinetWood',
    '定制柜体木作',
    GROUP_WOOD_STONE,
    'standard',
    'cabinetWood',
    0x7d8799,
    TEXTURED,
  ),
  furnitureWood: defineSlot('furnitureWood', '家具主木色', GROUP_WOOD_STONE, 'standard', 'wood', 0x7d8799, TEXTURED),
  woodDark: defineSlot('woodDark', '深色木作与支脚', GROUP_WOOD_STONE, 'standard', 'furnitureDark', 0x525d71, TEXTURED),
  countertop: defineSlot('countertop', '石材与台面', GROUP_WOOD_STONE, 'standard', 'countertop', 0xc0cad7, TEXTURED),
  sofaFabric: defineSlot('sofaFabric', '沙发布料', GROUP_SOFT, 'standard', 'sofaFabric', 0x9da8ba, TEXTURED),
  bedding: defineSlot('bedding', '床品主布艺', GROUP_SOFT, 'standard', 'furnitureLight', 0xc0cad7, TEXTURED),
  softAccent: defineSlot('softAccent', '餐椅与软装点缀', GROUP_SOFT, 'standard', 'furnitureSoft', 0x9da8ba, TEXTURED),
  rug: defineSlot('rug', '地毯', GROUP_SOFT, 'standard', 'furnitureSoft', 0xc8bba4, TEXTURED),
  curtain: defineSlot('curtain', '窗帘', GROUP_SOFT, 'standard', 'rollerCurtain', 0xc0cad7, {}, [
    // 三套调色板都没有 `curtain` 键：退到卷帘色 → 软装浅色，否则换风格窗帘永远不变。
    'rollerCurtain',
    'furnitureSoft',
  ]),
  interiorDoor: defineSlot('interiorDoor', '室内门与门套', GROUP_OPENINGS, null, 'doorLeaf', 0xa7acb5),
  entryDoor: defineSlot('entryDoor', '入户门', GROUP_OPENINGS, null, 'entryDoorLeaf', 0x525d71, {}, [
    // 调色板里入户门叫 `entryDoorFrame`（深色门框）；`entryDoorLeaf` 并不存在。
    'entryDoorFrame',
    'furnitureDark',
  ]),
  metalFrame: defineSlot('metalFrame', '窗框与金属五金', GROUP_OPENINGS, null, 'windowFrame', 0x7d8799, {
    metalness: true,
  }),
  buildingGlass: defineSlot('buildingGlass', '建筑玻璃', GROUP_OPENINGS, null, 'glass', 0xa9c5d3, { colorOnly: true }),
  appliance: defineSlot('appliance', '家电主色', GROUP_OPENINGS, null, 'appliance', 0x9aa5b7, {
    metalness: true,
  }),
  courtyardGrass: defineSlot('courtyardGrass', '庭院草坪', GROUP_OUTDOOR, 'standard', 'leafColor', 0x6b8653),
  courtyardStone: defineSlot(
    'courtyardStone',
    '庭院铺装与小路',
    GROUP_OUTDOOR,
    'floor',
    'countertop',
    0x9c927e,
    TEXTURED,
  ),
  courtyardWood: defineSlot(
    'courtyardWood',
    '庭院防腐木与构筑',
    GROUP_OUTDOOR,
    'standard',
    'woodLight',
    0x9b7550,
    TEXTURED,
  ),
})

/** 工作台的分组顺序（由槽位表首次出现顺序推导，避免两处手工维护漂移）。 */
export const MATERIAL_THEME_SLOT_GROUPS = Object.freeze([
  GROUP_BUILDING,
  GROUP_WOOD_STONE,
  GROUP_SOFT,
  GROUP_OPENINGS,
  GROUP_OUTDOOR,
])

export function isMaterialThemeSlot(value: unknown): value is MaterialThemeSlotId {
  return typeof value === 'string' && Object.hasOwn(MATERIAL_THEME_SLOTS, value)
}

/** 该槽位能否使用某条材质（对齐上游 `sn`）：允许贴图且（材质最长边 ≤512 或槽位是地面档）。 */
export function materialThemeSlotAcceptsMaterial(
  slotId: MaterialThemeSlotId,
  material: { width?: unknown; height?: unknown; target?: unknown } | null | undefined,
): boolean {
  const slot = MATERIAL_THEME_SLOTS[slotId]
  if (!slot?.texture) return false
  const width = typeof material?.width === 'number' ? material.width : 0
  const height = typeof material?.height === 'number' ? material.height : 0
  return Math.max(width, height) <= 512 || slot.target === 'floor'
}

/** `0xrrggbb` → `#rrggbb`（工作台取色器与 2D 导图都用这个）。 */
export function colorToHex(value: number): string {
  return `#${(value & 0xffffff).toString(16).padStart(6, '0')}`
}

/** `#rrggbb` → `0xrrggbb`；非法值返回 `null`。 */
export function hexToColor(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const match = /^#([0-9a-f]{6})$/i.exec(value.trim())
  return match ? Number.parseInt(match[1], 16) : null
}

/** 默认基底调色板（上游 `material-theme-slots.js` 的 `W`）。 */
const DEFAULT_STYLE_PALETTE: Readonly<Record<string, number>> = Object.freeze({
  glass: 0xa9c5d3,
  floor: 0x586174,
  floorEdge: 0xf6a14a,
  wall: 0x9099aa,
  wallTop: 0xc7d0de,
  furniture: 0x7d8799,
  furnitureSoft: 0x9da8ba,
  furnitureLight: 0xc0cad7,
  furnitureDark: 0x525d71,
  doorLeaf: 0xa7acb5,
  appliance: 0x9aa5b7,
})
const STYLE_PALETTES: Readonly<Record<string, Readonly<Record<string, unknown>>>> = Object.freeze({
  default: DEFAULT_STYLE_PALETTE,
  'warm-wood': { ...DEFAULT_STYLE_PALETTE, ...WARM_WOOD_STYLE },
  'natural-wood': { ...DEFAULT_STYLE_PALETTE, ...NATURAL_WOOD_STYLE },
})

/** 槽位 → 调色板键（上游 `H`）。 */
const SLOT_PALETTE_KEY: Readonly<Record<MaterialThemeSlotId, string>> = Object.freeze({
  floorWood: 'floor',
  floorTile: 'floor',
  wall: 'wall',
  wallTop: 'wallTop',
  cabinetWood: 'cabinetWood',
  furnitureWood: 'wood',
  woodDark: 'furnitureDark',
  countertop: 'countertop',
  sofaFabric: 'sofaFabric',
  bedding: 'furnitureLight',
  softAccent: 'furnitureSoft',
  rug: 'furnitureSoft',
  curtain: 'rollerCurtain',
  interiorDoor: 'doorLeaf',
  entryDoor: 'entryDoorLeaf',
  metalFrame: 'windowFrame',
  buildingGlass: 'glass',
  appliance: 'appliance',
  courtyardGrass: 'leafColor',
  courtyardStone: 'countertop',
  courtyardWood: 'woodLight',
})

/** 槽位兜底色（上游 `N`）：调色板里没有对应键时使用。 */
const SLOT_FALLBACK_BASE: Readonly<Partial<Record<MaterialThemeSlotId, number>>> = Object.freeze({
  cabinetWood: 0x7d8799,
  countertop: 0xc0cad7,
  sofaFabric: 0x9da8ba,
  curtain: 0xc0cad7,
  entryDoor: 0x525d71,
  metalFrame: 0x7d8799,
  buildingGlass: 0xa9c5d3,
  courtyardGrass: 0x6b8653,
  courtyardStone: 0x9c927e,
  courtyardWood: 0x9b7550,
})

/** 自然木语专属覆盖（上游 `K`）：仅 `natural-wood` 生效。 */
const NATURAL_SLOT_OVERRIDES: Readonly<Partial<Record<MaterialThemeSlotId, number>>> = Object.freeze({
  floorTile: 0xbda786,
  bedding: 0xf0e7d8,
  rug: 0xc8bba4,
})

/** 当前场景调色板的读取口（由 3D 编辑器 / 展示端注册）。运行时（非预览工作台）读当前场景调色板，保证门窗 / 2D 导图与真实场景一致。 */
let scenePaletteProvider: (() => Record<string, unknown> | null) | null = null

export function setMaterialThemeScenePaletteProvider(provider: (() => Record<string, unknown> | null) | null): void {
  scenePaletteProvider = provider
}

function resolveSlotBaseColorHex(
  style: string,
  slotId: MaterialThemeSlotId,
  paletteOverride?: Record<string, unknown> | null,
): string {
  const stylePalette = STYLE_PALETTES[style] ?? DEFAULT_STYLE_PALETTE
  const palette = paletteOverride ?? stylePalette
  const naturalOverride = style === 'natural-wood' ? NATURAL_SLOT_OVERRIDES[slotId] : undefined
  const fromPalette = palette?.[SLOT_PALETTE_KEY[slotId]]
  const numeric =
    naturalOverride ??
    (typeof fromPalette === 'number' && Number.isFinite(fromPalette) ? fromPalette : undefined) ??
    SLOT_FALLBACK_BASE[slotId] ??
    (typeof palette?.furniture === 'number' ? (palette.furniture as number) : DEFAULT_STYLE_PALETTE.furniture)
  return colorToHex(numeric)
}

/**
 * 槽位基色。
 *
 * - 上游口径（工作台用）：`materialThemeSlotBaseColor(baseStyle, slotId)` → `#rrggbb`；
 *   按 `default / warm-wood / natural-wood` 三套基底调色板取色，含自然木语专属覆盖。
 * - 兼容旧调用：`materialThemeSlotBaseColor(slotId, palette?)` → `0xrrggbb`（运行时按当前场景调色板）。
 */
export function materialThemeSlotBaseColor(baseStyle: string, slotId: MaterialThemeSlotId): string
export function materialThemeSlotBaseColor(
  slotId: MaterialThemeSlotId,
  palette?: Record<string, unknown> | null,
): number
export function materialThemeSlotBaseColor(first: string, second?: unknown): string | number {
  if (isMaterialThemeSlot(first)) {
    const slotId = first
    const palette = (second as Record<string, unknown> | null | undefined) ?? scenePaletteProvider?.() ?? null
    const style = palette?.naturalWood === true ? 'natural-wood' : palette?.warmWood === true ? 'warm-wood' : 'default'
    return hexToColor(resolveSlotBaseColorHex(style, slotId, palette)) ?? 0xffffff
  }
  const style = Object.hasOwn(STYLE_PALETTES, first) ? first : 'default'
  const slotId = second as MaterialThemeSlotId
  if (!isMaterialThemeSlot(slotId)) return '#ffffff'
  return resolveSlotBaseColorHex(style, slotId)
}

// 采样器预算。WebGL 的 fragment texture units 有限（移动端常见 16）：一份材质已经挂了几张贴图时再追加主题贴图会让整份 shader 链接失败。

/** 单个着色器最多同时用几个贴图采样器（上游同值）。 */
export const MATERIAL_THEME_SURFACE_SAMPLER_BUDGET = 8

/** 一份材质当前占用的采样器数：自带贴图 + 自然木采样单元 + 透射贴图。 */
export function nativeMaterialSamplerCount(material: any): number {
  if (!material) return 0
  let count = 0
  for (const value of Object.values(material)) {
    if ((value as { isTexture?: boolean } | null)?.isTexture) count += 1
  }
  count += Number(material.userData?.naturalWoodSamplerUnits) || 0
  if ((Number(material.transmission) || 0) > 0) count += 1
  return count
}

/** 给网格 / 材质标一个材质主题槽位（上游 `tagMaterialThemeSlot(e, n)`）。 */
export function tagMaterialThemeSlot<T>(object: T, slotId: MaterialThemeSlotId | null): T {
  const target = object as { userData?: Record<string, unknown> } | null
  if (target?.userData && slotId) target.userData.hbMaterialSlot = slotId
  return object
}

/** 取网格（或某个材质组 / 某个顶点）对应的槽位（对齐上游 `pickMaterialThemeSlot(e, n, o)`：`n` 是材质组下标，`o` 是顶点下标，为空时取第一个非空槽）。 */
export function pickMaterialThemeSlot(
  mesh: any,
  geometryIndex = 0,
  vertexIndex: number | null | undefined = null,
): MaterialThemeSlotId | null {
  const material = Array.isArray(mesh?.material) ? mesh.material[geometryIndex ?? 0] : mesh?.material
  const slots = material?.userData?.hbMaterialSlots as MaterialThemeSlotId[] | undefined
  if (Array.isArray(slots)) {
    if (vertexIndex === null || vertexIndex === undefined) {
      const picked = slots.find(Boolean)
      return isMaterialThemeSlot(picked) ? picked : null
    }
    const attribute = mesh?.geometry?.getAttribute?.('hbMaterialRole')
    const roleIndex = attribute?.getX ? attribute.getX(vertexIndex) : null
    const picked = roleIndex === null ? slots.find(Boolean) : slots[roleIndex]
    return isMaterialThemeSlot(picked) ? picked : null
  }
  const direct = material?.userData?.hbMaterialSlot ?? mesh?.userData?.hbMaterialSlot
  return isMaterialThemeSlot(direct) ? direct : null
}

/** 点选定位时忽略的辅助对象角色（地面背景 / 网格 / 轮廓 / 标注 / 光源预览 / 接触阴影）。 */
const PICK_IGNORED_EXPORT_ROLES = new Set([
  'background',
  'grid',
  'outline',
  'label',
  'light-source-preview',
  'contact-shadow',
])

/** 从场景树里挑出可用于点选定位的网格（对齐上游 `pickMaterialThemeSurface` 的收集阶段）。 */
export function collectMaterialThemePickSurfaces(root: any): any[] {
  const surfaces: any[] = []
  const visit = (object: any) => {
    if (!object || object.visible === false) return
    const data = object.userData || {}
    if (
      data.environmentEffect ||
      data.effectControllerOwned ||
      data.interactionRenderProxy ||
      data.floorPlanGroundShadow ||
      data.batchedWallContactShadowCount != null ||
      PICK_IGNORED_EXPORT_ROLES.has(data.exportRole)
    ) {
      return
    }
    if (object.isMesh) surfaces.push(object)
    for (const child of object.children || []) visit(child)
  }
  visit(root)
  return surfaces
}

/**
 * 射线点选材质槽位（对齐上游 `pickMaterialThemeSurface(e, n)`）。
 *
 * 返回命中的槽位；命中不透明且未标槽位的表面时返回 `null` 阻挡穿透；
 * 命中玻璃 / 透射材质时继续检查后方命中。
 */
export function pickMaterialThemeSurface(root: any, raycaster: any): MaterialThemeSlotId | null {
  const surfaces = collectMaterialThemePickSurfaces(root)
  if (!surfaces.length || !raycaster?.intersectObjects) return null
  for (const hit of raycaster.intersectObjects(surfaces, false) || []) {
    const object = hit?.object
    const face = hit?.face
    const material = Array.isArray(object?.material) ? object.material[face?.materialIndex ?? 0] : object?.material
    if (!material || material.visible === false || material.colorWrite === false || material.opacity <= 0) continue
    if (raycaster.camera && hit?.point?.project) {
      const depth = hit.point.project(raycaster.camera).z
      if (depth < -1 || depth > 1) continue
    }
    const slot = pickMaterialThemeSlot(object, face?.materialIndex, face?.a)
    if (slot) return slot
    const penetrable =
      (Number(material.transmission) || 0) > 0 ||
      (material.transparent === true && (material.opacity < 1 || material.depthWrite === false))
    if (!penetrable) return null
  }
  return null
}
