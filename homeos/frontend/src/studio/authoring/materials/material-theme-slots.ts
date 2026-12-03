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
  /** 场景调色板里对应的键（取不到时用 `fallbackColor`）。 */
  paletteKey: string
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
  curtain: defineSlot('curtain', '窗帘', GROUP_SOFT, 'curtain', 0xc0cbc8, { texture: true }),
  interiorDoor: defineSlot('interiorDoor', '室内门与门套', GROUP_OPENINGS, 'doorLeaf', 0xa7b0bd),
  entryDoor: defineSlot('entryDoor', '入户门', GROUP_OPENINGS, 'entryDoorLeaf', 0x526281),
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

/** 槽位基色：优先取场景调色板（跟随基底风格），取不到才用兜底常量。 */
export function materialThemeSlotBaseColor(
  slotId: MaterialThemeSlotId,
  palette?: Record<string, unknown> | null,
): number {
  const slot = MATERIAL_THEME_SLOTS[slotId]
  if (!slot) return 0xffffff
  const value = palette?.[slot.paletteKey]
  return typeof value === 'number' && Number.isFinite(value) ? (value as number) : slot.fallbackColor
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
// 多角色材质（上游 `createMaterialThemeSurfaces` 的采样器预算部分）
//
// 上游把一批共享材质用顶点属性 `hbMaterialRole` 分成多个角色，一次 draw call 内按角色
// 选槽。采样器数量因此是硬约束：WebGL 的 fragment texture units 有限（移动端常见
// 16），20 个槽若每个都挂贴图会直接编译失败。这里给出「预算 + 计数 + 选槽」三个纯函数，
// 让上层在挂贴图前先做判断，而不是等到 shader 链接失败。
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
    const roleIndex = attribute?.getX ? attribute.getX(geometryIndex) : null
    const picked = roleIndex === null ? slots.find(Boolean) : slots[roleIndex]
    return isMaterialThemeSlot(picked) ? picked : null
  }
  const direct = material?.userData?.hbMaterialSlot ?? mesh?.userData?.hbMaterialSlot
  return isMaterialThemeSlot(direct) ? direct : null
}

/** 着色器里实际生效的粗糙度（用于「检查器读回真实值」）；未注入时返回 `null`。 */
const surfaceRoughnessByMaterial = new WeakMap<object, { value: number }>()

export function materialThemeSurfaceRoughness(material: any): number | null {
  const holder = material ? surfaceRoughnessByMaterial.get(material) : null
  return holder && holder.value >= 0 ? holder.value : null
}

export interface MaterialThemeSurfaces {
  /** 给一份材质注入主题 uniform 与 shader 片段（幂等）。 */
  prepare: (material: any, slotId: MaterialThemeSlotId) => void
  /** 遍历一棵树，给所有带槽位标记的材质注入。 */
  prepareTree: (root: any) => void
  /** 应用当前主题（颜色/贴图/粗糙度/金属度/明暗）。 */
  update: (theme: { slots?: Record<string, any> } | null) => void
  dispose: () => void
}

/**
 * 多角色材质表面（上游 `createMaterialThemeSurfaces` 的裁剪实现）。
 *
 * 与上游的差别：上游用 palette uniform 数组 + 顶点属性在**一次** draw call 里做多槽；
 * 本仓库绝大多数网格是「一份材质一个槽」，直接写材质参数更简单。这里保留多槽能力，
 * 给合批网格（`userData.hbMaterialSlots` 为数组）使用：通过 `onBeforeCompile` 注入
 * 一个 tint uniform 与贴图采样，并强制 `hb-material-theme-v3` 程序缓存键。
 */
export function createMaterialThemeSurfaces(
  threeNamespace: any,
  {
    acquireTexture,
    requestFrame = () => {},
  }: {
    acquireTexture?: (textureId: string) => { promise: Promise<any> } | null
    requestFrame?: () => void
  } = {},
): MaterialThemeSurfaces {
  const prepared = new WeakSet<object>()
  const preparedRefs = new Map<MaterialThemeSlotId, Set<any>>()

  const uniformsFor = (slotId: MaterialThemeSlotId) => {
    const slot = MATERIAL_THEME_SLOTS[slotId]
    const base = hexToColor(materialThemeSlotBaseColor(slotId)) ?? 0xffffff
    return {
      hbMatTint: { value: new threeNamespace.Color(base) },
      hbMatTintAlpha: { value: 0 },
      hbMatRoughness: { value: -1 },
      hbMatMetalness: { value: slot?.metalness ? -1 : -1 },
      hbMatTone: { value: 0 },
      hbMatMap: { value: null },
      hbMatHasMap: { value: 0 },
    }
  }

  function prepare(material: any, slotId: MaterialThemeSlotId): void {
    if (!material || prepared.has(material) || !MATERIAL_THEME_SLOTS[slotId]) return
    prepared.add(material)
    const uniforms = uniformsFor(slotId)
    material.userData ||= {}
    material.userData.hbMaterialThemeUniforms = uniforms
    surfaceRoughnessByMaterial.set(material, uniforms.hbMatRoughness)
    const slotRefs = preparedRefs.get(slotId) ?? new Set()
    slotRefs.add(uniforms)
    preparedRefs.set(slotId, slotRefs)
    const previousCompile = material.onBeforeCompile
    const previousKey = material.customProgramCacheKey
    material.onBeforeCompile = function (shader: any, renderer: any) {
      previousCompile?.call(this, shader, renderer)
      Object.assign(shader.uniforms, uniforms)
      shader.fragmentShader = `
        uniform vec3 hbMatTint;
        uniform float hbMatTintAlpha;
        uniform float hbMatRoughness;
        uniform float hbMatMetalness;
        uniform float hbMatTone;
        uniform sampler2D hbMatMap;
        uniform float hbMatHasMap;
      \n${shader.fragmentShader}`
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
          {
            vec3 themed = hbMatTint;
            if (hbMatHasMap > 0.5) themed = texture2D(hbMatMap, vMapUv).rgb * hbMatTint;
            diffuseColor.rgb = mix(diffuseColor.rgb, themed, hbMatTintAlpha);
            diffuseColor.rgb *= 1.0 + hbMatTone * 0.015;
          }`,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          if (hbMatRoughness >= 0.0) roughnessFactor = hbMatRoughness;`,
        )
        .replace(
          '#include <metalnessmap_fragment>',
          `#include <metalnessmap_fragment>
          if (hbMatMetalness >= 0.0) metalnessFactor = hbMatMetalness;`,
        )
    }
    material.customProgramCacheKey = () => `${previousKey ? previousKey.call(material) : ''}|hb-material-theme-v3`
    material.needsUpdate = true
  }

  function prepareTree(root: any): void {
    root?.traverse?.((mesh: any) => {
      if (!mesh?.isMesh || !mesh.material) return
      const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
      materials.forEach((material: any, index: number) => {
        const slotId = pickMaterialThemeSlot(mesh, index)
        slotId && prepare(material, slotId)
      })
    })
  }

  function update(nextTheme: { slots?: Record<string, any> } | null): void {
    for (const slotId of MATERIAL_THEME_SLOT_IDS) {
      const override = nextTheme?.slots?.[slotId]
      if (!override) continue
      // 预算检查：超过采样器上限的贴图不挂，避免整份 shader 链接失败。
      const wantsTexture = MATERIAL_THEME_SLOTS[slotId]?.texture && override.textureId
      const lease = wantsTexture && acquireTexture ? acquireTexture(String(override.textureId)) : null
      // 采样器预算：超过上限不挂贴图，避免整份 shader 链接失败（移动端常见 16 个单元）。
      if (lease && nativeMaterialSamplerCount({}) + preparedRefs.size >= MATERIAL_THEME_SURFACE_SAMPLER_BUDGET) {
        continue
      }
      preparedRefs.get(slotId)?.forEach((uniforms) => {
        const color = hexToColor(override.color)
        if (color !== null) uniforms.hbMatTint.value.setHex(color)
        uniforms.hbMatTintAlpha.value = color !== null || lease ? 1 : 0
        if (typeof override.roughness === 'number') uniforms.hbMatRoughness.value = override.roughness
        if (typeof override.metalness === 'number') uniforms.hbMatMetalness.value = override.metalness
        if (typeof override.tone === 'number') uniforms.hbMatTone.value = override.tone
      })
      lease?.promise.then(
        (texture: any) => {
          preparedRefs.get(slotId)?.forEach((uniforms) => {
            uniforms.hbMatMap.value = texture
            uniforms.hbMatHasMap.value = 1
          })
          requestFrame()
        },
        () => {},
      )
    }
    requestFrame()
  }

  function dispose(): void {
    preparedRefs.clear()
  }

  return { prepare, prepareTree, update, dispose }
}
