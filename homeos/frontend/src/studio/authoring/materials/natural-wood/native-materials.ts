/**
 * 程序化原生设备模型的「自然木语」饰面与材质主题槽位（上游 `natural-wood-native-materials.js` 的对应实现）。
 *
 * 这 7 类设备不走 GLB 材质流水线，材质完全由构建器现场创建：
 * - `naturalWood` 风格开启时，用固定饰面表创建 `MeshPhysicalMaterial`（保留调用方传入的发光等 PBR 参数）；
 * - `materialThemeRoles` 开启时，把设备主体部件标注为 `appliance` 槽位，供材质主题批量套用。
 */

import { tagMaterialThemeSlot } from '../material-theme-batches'

/** 自然木语原生设备模型集合；用于外部模型/样式范围判定与测试对齐。 */
export const NATURAL_NATIVE_MODEL_TYPES = new Set([
  'airer',
  'fan',
  'speaker',
  'camera',
  'presence',
  'heating-boiler',
  'bath-heater',
])

type NativeNaturalFinishKind = 'wood' | 'stone' | 'linen' | 'lacquer' | 'plain' | 'metal' | 'ceramic' | 'glass'

interface NativeNaturalFinish {
  kind: NativeNaturalFinishKind
  color: number
  roughness?: number
  metalness?: number
  opacity?: number
  detailScale?: number
  verticalGrain?: boolean
}

/** 与上游 `CABINET_FINISHES` + `NATURAL_HOME_FINISHES` 中本文件用到的饰面同值。 */
const NATURAL_NATIVE_FINISHES: Readonly<Record<string, NativeNaturalFinish>> = Object.freeze({
  oak: Object.freeze({ kind: 'wood', color: 12557421, detailScale: 0.55, verticalGrain: true }),
  front: Object.freeze({ kind: 'lacquer', color: 15262164, roughness: 0.72 }),
  stone: Object.freeze({ kind: 'stone', color: 14801613, detailScale: 0.55 }),
  lining: Object.freeze({ kind: 'plain', color: 12562586, roughness: 0.82 }),
  recess: Object.freeze({ kind: 'plain', color: 8417629, roughness: 0.86 }),
  metal: Object.freeze({ kind: 'metal', color: 10586981, roughness: 0.3, metalness: 0.68 }),
  sage: Object.freeze({ kind: 'lacquer', color: 10989202, roughness: 0.76 }),
  clay: Object.freeze({ kind: 'ceramic', color: 11964019, roughness: 0.46 }),
  ceramic: Object.freeze({ kind: 'ceramic', color: 15261906, roughness: 0.34 }),
  glass: Object.freeze({ kind: 'glass', color: 14082007, opacity: 0.16 }),
  linen: Object.freeze({ kind: 'linen', color: 13878185 }),
  charcoal: Object.freeze({ kind: 'lacquer', color: 3685175, roughness: 0.76 }),
  screen: Object.freeze({ kind: 'lacquer', color: 2370860, roughness: 0.21 }),
  steel: Object.freeze({ kind: 'metal', color: 11053987, roughness: 0.34, metalness: 0.82 }),
  ivory: Object.freeze({ kind: 'lacquer', color: 15525594, roughness: 0.58 }),
  paper: Object.freeze({ kind: 'plain', color: 15788767, roughness: 0.93 }),
})

/** 模型类型 / 部件角色 → 自然木语饰面（上游同名常量）。 */
const NATIVE_DEVICE_FINISHES: Readonly<Record<string, Readonly<Record<string, NativeNaturalFinish>>>> = Object.freeze({
  airer: {
    body: NATURAL_NATIVE_FINISHES.ivory,
    soft: NATURAL_NATIVE_FINISHES.steel,
    dark: NATURAL_NATIVE_FINISHES.charcoal,
    trim: NATURAL_NATIVE_FINISHES.metal,
    metal: NATURAL_NATIVE_FINISHES.steel,
    cable: NATURAL_NATIVE_FINISHES.charcoal,
  },
  fan: {
    body: NATURAL_NATIVE_FINISHES.ivory,
    soft: NATURAL_NATIVE_FINISHES.sage,
    dark: NATURAL_NATIVE_FINISHES.charcoal,
    accent: NATURAL_NATIVE_FINISHES.metal,
    stem: NATURAL_NATIVE_FINISHES.steel,
    base: NATURAL_NATIVE_FINISHES.ivory,
    blade: NATURAL_NATIVE_FINISHES.sage,
  },
  speaker: {
    fabric: NATURAL_NATIVE_FINISHES.linen,
    trim: NATURAL_NATIVE_FINISHES.front,
    top: NATURAL_NATIVE_FINISHES.ivory,
    seam: NATURAL_NATIVE_FINISHES.lining,
    icons: NATURAL_NATIVE_FINISHES.metal,
  },
  camera: {
    shell: NATURAL_NATIVE_FINISHES.ivory,
    trim: NATURAL_NATIVE_FINISHES.metal,
    dark: NATURAL_NATIVE_FINISHES.charcoal,
    lens: { ...NATURAL_NATIVE_FINISHES.screen, roughness: 0.13, metalness: 0.22 },
  },
  presence: {
    shell: NATURAL_NATIVE_FINISHES.ivory,
    trim: NATURAL_NATIVE_FINISHES.sage,
    dark: NATURAL_NATIVE_FINISHES.charcoal,
    lens: NATURAL_NATIVE_FINISHES.screen,
    window: { ...NATURAL_NATIVE_FINISHES.ivory, roughness: 0.82 },
  },
  'heating-boiler': {
    body: NATURAL_NATIVE_FINISHES.ivory,
    front: NATURAL_NATIVE_FINISHES.front,
    panel: NATURAL_NATIVE_FINISHES.charcoal,
    display: NATURAL_NATIVE_FINISHES.screen,
    trim: NATURAL_NATIVE_FINISHES.steel,
    supply: { ...NATURAL_NATIVE_FINISHES.steel, color: 11566164 },
    return: { ...NATURAL_NATIVE_FINISHES.steel, color: 7902365 },
  },
  'bath-heater': {
    casing: NATURAL_NATIVE_FINISHES.front,
    bezel: NATURAL_NATIVE_FINISHES.ivory,
    seam: NATURAL_NATIVE_FINISHES.lining,
    diffuser: NATURAL_NATIVE_FINISHES.paper,
    recess: NATURAL_NATIVE_FINISHES.charcoal,
    louver: { ...NATURAL_NATIVE_FINISHES.steel, metalness: 0.46 },
  },
})

/** 会跟随 `appliance` 材质主题槽位的设备角色（上游 `tagNativeApplianceMaterial` 白名单）。 */
const NATIVE_APPLIANCE_SLOT_ROLES: Readonly<Record<string, readonly string[]>> = Object.freeze({
  airer: ['body'],
  fan: ['body', 'base'],
  camera: ['shell'],
  presence: ['shell'],
  'heating-boiler': ['body', 'front'],
  'bath-heater': ['casing', 'bezel'],
})

export interface NativeDeviceMaterialSettings {
  naturalWood?: boolean
  materialThemeRoles?: boolean
}

/**
 * 创建自然木语原生设备材质（上游 `createNaturalNativeMaterial`）。
 *
 * 额外参数（如 `emissive` / `emissiveIntensity`）先展开，再由饰面表覆盖颜色、粗糙度、金属度与光泽。
 */
export function createNaturalNativeMaterial(
  three: any,
  modelType: string,
  role: string,
  params: Record<string, unknown> = {},
): any {
  const finish = NATIVE_DEVICE_FINISHES[modelType]?.[role]
  if (!finish) throw new Error(`Unknown natural device finish: ${modelType}/${role}`)
  const isLinen = finish.kind === 'linen',
    material = new three.MeshPhysicalMaterial({
      ...params,
      color: finish.color,
      roughness: finish.roughness ?? (isLinen ? 0.96 : 0.58),
      metalness: finish.metalness ?? (finish.kind === 'metal' ? 0.72 : 0),
      sheen: isLinen ? 0.24 : 0,
      sheenRoughness: 0.95,
      sheenColor: finish.color,
      forceSinglePass: true,
    })
  material.name = `自然木语 / ${modelType} / ${role}`
  material.userData = {
    ...(material.userData || {}),
    naturalWoodKind: finish.kind,
    naturalWoodSourceRole: role,
  }
  return material
}

/** 按 `materialThemeRoles` 给设备主体部件标注 `appliance` 槽位（上游 `tagNativeApplianceMaterial`）。 */
export function tagNativeApplianceMaterial<T>(
  material: T,
  modelType: string,
  role: string,
  materialThemeRoles: boolean | undefined,
): T {
  return materialThemeRoles && NATIVE_APPLIANCE_SLOT_ROLES[modelType]?.includes(role)
    ? tagMaterialThemeSlot(material, 'appliance')
    : material
}

/**
 * 原生设备材质统一入口（上游 `createNativeDeviceMaterial`）：
 * 自然木语开启时走饰面表，否则按调用方参数创建标准 PBR 材质；两者都按需标注 `appliance` 槽位。
 */
export function createNativeDeviceMaterial(
  three: any,
  modelType: string,
  role: string,
  settings: NativeDeviceMaterialSettings = {},
  params: Record<string, unknown> = {},
): any {
  const material = settings.naturalWood
    ? createNaturalNativeMaterial(three, modelType, role, params)
    : new three.MeshStandardMaterial(params)
  return tagNativeApplianceMaterial(material, modelType, role, settings.materialThemeRoles)
}
