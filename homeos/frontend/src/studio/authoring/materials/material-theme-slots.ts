/**
 * 材质主题的槽位表（上游 `material-theme-slots.js` 的本仓库口径）。
 *
 * 一个「材质主题」= 在某个内置基底风格（`default` / `warm-wood` / `natural-wood`）
 * 之上，覆盖若干**材质槽位**。槽位是把「墙 / 地面 / 家具 / 设备外壳 / 庭院」这些
 * 用户能理解的部件，映射到 3D 里真正的一份材质参数上。
 *
 * 三件事刻意保持一致：
 * 1. 槽位名与后端 `domains/studio3d/material_themes.py` 的 20 个名字逐字相同；
 * 2. 基色先取场景调色板（`backgroundSettings()`），取不到才用本文件里的兜底常量 ——
 *    这样新主题不会把「暖阳原木 / 自然木语」的配色基线打回冷色；
 * 3. 只有 `texture: true` 的槽允许贴图，其余槽即使主题里写了 `textureId` 也忽略
 *    （后端已拒绝，前端再兜一层，避免旧主题文件把 PBR 打乱）。
 *
 * 与上游的差异：上游把主题做成 `onBeforeCompile` 注入的多角色 palette（一次 draw call
 * 里按顶点属性选槽）。本仓库的模型材质是**逐材质**创建的，直接写材质参数更简单、
 * 也更容易在「切换主题后重建场景」时整体生效 —— 观感一致，实现少一大截。
 */

/** 20 个材质槽位（顺序即工作台里的展示顺序）。 */
export const MATERIAL_THEME_SLOT_IDS = Object.freeze([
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
  'appliance',
  'courtyardGrass',
  'courtyardStone',
  'courtyardWood',
] as const)

export type MaterialThemeSlotId = (typeof MATERIAL_THEME_SLOT_IDS)[number]

export interface MaterialThemeSlot {
  id: MaterialThemeSlotId
  /** 工作台里的展示名。 */
  name: string
  /** 分组（室内建筑 / 室内木石 / 室内软装 / 门窗与设备 / 室外环境）。 */
  group: string
  /** 是否允许贴图。 */
  texture: boolean
  /** 贴图是否允许旋转（地面/木纹）。 */
  rotate: boolean
  /** 贴图是否允许镜像拼接（木纹/瓷砖）。 */
  mirror: boolean
  /** 是否暴露金属度滑块。 */
  metalness: boolean
  /** 是否暴露明暗（±20）滑块。 */
  tone: boolean
  /** 场景调色板里对应的键（取不到时依次尝试 `fallbackPaletteKeys`，再退回 `fallbackColor`）。 */
  paletteKey: string
  /**
   * 调色板键的备选键。
   *
   * 有的槽在调色板里根本没有同名键（`curtain` / `entryDoorLeaf`），
   * 只写 `paletteKey` 会永远吃兜底常量 —— 换了风格主题的窗帘 / 入户门也不会跟着变。
   */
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
  paletteKey: string,
  fallbackColor: number,
  flags: Partial<Pick<MaterialThemeSlot, 'texture' | 'rotate' | 'mirror' | 'metalness' | 'tone'>> = {},
  fallbackPaletteKeys: readonly string[] = [],
): MaterialThemeSlot {
  return Object.freeze({
    id,
    name,
    group,
    texture: flags.texture ?? false,
    rotate: flags.rotate ?? false,
    mirror: flags.mirror ?? false,
    metalness: flags.metalness ?? false,
    tone: flags.tone ?? true,
    paletteKey,
    fallbackPaletteKeys: Object.freeze([...fallbackPaletteKeys]),
    fallbackColor,
  })
}

/** 木纹/石纹类槽位：允许贴图 + 旋转 + 镜像。 */
const WOOD_STONE = { texture: true, rotate: true, mirror: true } as const

export const MATERIAL_THEME_SLOTS: Readonly<Record<MaterialThemeSlotId, MaterialThemeSlot>> = Object.freeze({
  floorWood: defineSlot('floorWood', '室内木地板', GROUP_BUILDING, 'floor', 0x586174, { ...WOOD_STONE, texture: true }),
  floorTile: defineSlot('floorTile', '室内瓷砖／石材地面', GROUP_BUILDING, 'floor', 0x586174, {
    ...WOOD_STONE,
    texture: true,
  }),
  wall: defineSlot('wall', '室内墙面／横梁／立柱', GROUP_BUILDING, 'wall', 0x90916a, { texture: true }),
  wallTop: defineSlot('wallTop', '墙顶切面与地台边', GROUP_BUILDING, 'wallTop', 0xc7d0d7),
  cabinetWood: defineSlot('cabinetWood', '定制柜体木作', GROUP_WOOD_STONE, 'cabinetWood', 0x7d8799, WOOD_STONE),
  furnitureWood: defineSlot('furnitureWood', '家具主木色', GROUP_WOOD_STONE, 'furniture', 0x7d8799, WOOD_STONE),
  woodDark: defineSlot('woodDark', '深色木作与支脚', GROUP_WOOD_STONE, 'furnitureDark', 0x526281, WOOD_STONE),
  countertop: defineSlot('countertop', '石材与台面', GROUP_WOOD_STONE, 'countertop', 0xc0c8c7, WOOD_STONE),
  sofaFabric: defineSlot('sofaFabric', '沙发布料', GROUP_SOFT, 'sofaFabric', 0x9db0b8, { texture: true }),
  bedding: defineSlot('bedding', '床品主布艺', GROUP_SOFT, 'furnitureLight', 0xc0cbc8, { texture: true }),
  softAccent: defineSlot('softAccent', '餐椅与软装点缀', GROUP_SOFT, 'furnitureSoft', 0x9db0b8, { texture: true }),
  rug: defineSlot('rug', '地毯', GROUP_SOFT, 'furnitureSoft', 0xc8c2b4, { texture: true, rotate: true }),
  curtain: defineSlot('curtain', '窗帘', GROUP_SOFT, 'curtain', 0xc0cbc8, { texture: true }, [
    // 三套调色板都没有 `curtain` 键：退到卷帘色 → 软装浅色，否则换风格窗帘永远不变。
    'rollerCurtain',
    'furnitureSoft',
  ]),
  interiorDoor: defineSlot('interiorDoor', '室内门与门套', GROUP_OPENINGS, 'doorLeaf', 0xa7b0bd),
  entryDoor: defineSlot('entryDoor', '入户门', GROUP_OPENINGS, 'entryDoorLeaf', 0x526281, {}, [
    // 调色板里入户门叫 `entryDoorFrame`（深色门框）；`entryDoorLeaf` 并不存在。
    'entryDoorFrame',
    'furnitureDark',
  ]),
  metalFrame: defineSlot('metalFrame', '窗框与金属五金', GROUP_OPENINGS, 'windowFrame', 0x7d8799, {
    metalness: true,
    tone: false,
  }),
  appliance: defineSlot('appliance', '家电主色', GROUP_OPENINGS, 'appliance', 0x9aa9b7, {
    metalness: true,
    tone: false,
  }),
  courtyardGrass: defineSlot('courtyardGrass', '庭院草坪', GROUP_OUTDOOR, 'leafColor', 0x6b8a5a, { texture: true }),
  courtyardStone: defineSlot('courtyardStone', '庭院铺装与小路', GROUP_OUTDOOR, 'countertop', 0x9c8f7a, WOOD_STONE),
  courtyardWood: defineSlot('courtyardWood', '庭院防腐木与构筑', GROUP_OUTDOOR, 'woodLight', 0x9b7f5f, WOOD_STONE),
})

/** 工作台的分组顺序。 */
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

/**
 * 当前场景调色板的读取口（由 3D 编辑器 / 展示端注册）。
 *
 * 放在槽位表这一层而不是控制器：工作台「继承基底」、程序化门、2D 导图都直接调
 * `materialThemeSlotBaseColor(slotId)`，拿不到 runtime；没有这一层就会退回本文件的
 * 兜底常量（`floor` 深蓝 `0x586174`、`wall` 橄榄 `0x90916a`），
 * 与真实场景的米白墙 / 燕麦地板对不上，「继承基底」显示与 2D 墙色全错。
 */
let scenePaletteProvider: (() => Record<string, unknown> | null) | null = null

export function setMaterialThemeScenePaletteProvider(provider: (() => Record<string, unknown> | null) | null): void {
  scenePaletteProvider = provider
}

/** 槽位基色：优先取调用方给的调色板，其次场景调色板，最后用兜底常量。 */
export function materialThemeSlotBaseColor(
  slotId: MaterialThemeSlotId,
  palette?: Record<string, unknown> | null,
): number {
  const slot = MATERIAL_THEME_SLOTS[slotId]
  if (!slot) return 0xffffff
  const effectivePalette = palette ?? scenePaletteProvider?.() ?? null
  // 主键 → 备选键（`curtain` / `entryDoorLeaf` 在三套调色板里都不存在）→ 兜底常量。
  for (const key of [slot.paletteKey, ...slot.fallbackPaletteKeys]) {
    const value = effectivePalette?.[key]
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  return slot.fallbackColor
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

// ---------------------------------------------------------------------------
// 采样器预算
//
// WebGL 的 fragment texture units 有限（移动端常见 16）：一份材质已经挂了几张贴图时
// 再追加主题贴图会让整份 shader 链接失败。这里给出「预算 + 计数」两个纯函数，
// 让上层在挂贴图前先做判断，而不是等到链接失败。
//
// 注：上游还有一条「一次 draw call 内按顶点属性选多槽」的 `createMaterialThemeSurfaces`
// 路径。本仓库的合批是按**材质键**分组的（合批后的网格恰好只有一份材质），
// 不存在「一个网格多槽」的形态，也没有任何代码写 `userData.hbMaterialSlots`，
// 这条路已于 2026-12 删除（保留 `pickMaterialThemeSlot` 读标记的能力）。
// ---------------------------------------------------------------------------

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

/**
 * 取网格（或某个几何组）对应的槽位。
 *
 * - 单槽：读 `userData.hbMaterialSlot`（网格或材质上都认）；
 * - 多槽（合批网格）：读顶点属性 `hbMaterialRole`，按 `geometryIndex` 取 `hbMaterialSlots` 里的角色。
 */
export function pickMaterialThemeSlot(mesh: any, geometryIndex = 0): MaterialThemeSlotId | null {
  const material = Array.isArray(mesh?.material) ? mesh.material[geometryIndex ?? 0] : mesh?.material
  const slots = material?.userData?.hbMaterialSlots as MaterialThemeSlotId[] | undefined
  if (Array.isArray(slots)) {
    const attribute = mesh?.geometry?.getAttribute?.('hbMaterialRole')
    // `geometryIndex` 是**材质组**下标，不是顶点下标：顶点属性要按该组首个顶点的 `materialIndex`
    // 去取（早期直接 `getX(geometryIndex)`，只要有合批网格就会选到错误的角色）。
    const group = mesh?.geometry?.groups?.[geometryIndex]
    const vertexIndex = group && Number.isFinite(group.start) ? group.start : geometryIndex
    const roleIndex = attribute?.getX ? attribute.getX(vertexIndex) : null
    const picked = roleIndex === null ? slots.find(Boolean) : slots[roleIndex]
    return isMaterialThemeSlot(picked) ? picked : null
  }
  const direct = material?.userData?.hbMaterialSlot ?? mesh?.userData?.hbMaterialSlot
  return isMaterialThemeSlot(direct) ? direct : null
}
