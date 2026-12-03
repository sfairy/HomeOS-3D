/**
 * 材质主题的运行时应用（对应上游 `material-theme-surface.js` 的职责）。
 *
 * ## 与上游的实现差异（有意，不是简化）
 *
 * 上游用 `onBeforeCompile` 把「20 槽 palette + 8 个采样器」注入**每个** GLB 材质，
 * 靠顶点属性在同一次 draw call 里选槽。本仓库的模型材质本来就是**逐材质**克隆的
 * （`resolveSharedMaterial` 里一槽一材质），再叠一层多角色 palette 只会把
 * 着色器程序数推高一截，收益却为零。
 *
 * 所以这里直接写材质参数：颜色、粗糙度、金属度、贴图。代价是「改主题要重建场景」——
 * 而这正是本仓库切换场景风格（`setSceneStyle`）已有的做法，观感与维护成本都更可控。
 *
 * ## 顺序契约
 *
 * 调用点必须在「样式预设 → 单件覆盖 → 自然木语」之后：
 * 主题是**用户显式选择**的，优先级高于内置预设、低于单件手动覆盖（上游同）。
 * 但自然木语是「整套材质库」的替换，主题只覆盖它认识的槽位，所以最后一步仍然交给
 * `applyNaturalWoodThemeIfActive` —— 具体见 `studio-external-models.ts` 的调用顺序。
 */

import {
  MATERIAL_THEME_SLOTS,
  MATERIAL_THEME_SURFACE_SAMPLER_BUDGET,
  colorToHex,
  createMaterialThemeSurfaces,
  hexToColor,
  materialThemeSlotBaseColor,
  nativeMaterialSamplerCount,
  type MaterialThemeSlotId,
  type MaterialThemeSurfaces,
} from './material-theme-slots'
import { createMaterialTexturePool, type MaterialTexturePool } from './material-texture-pool'
import type { MaterialThemeDocument, MaterialThemeSlotValue } from './material-theme-source'

/** 主题解析后的一槽：最终颜色 + 可选 PBR 覆盖 + 可选贴图。 */
export interface ResolvedMaterialThemeSlot {
  slotId: MaterialThemeSlotId
  color: string
  textureId: string | null
  scaleMeters: number
  rotation: number
  mirror: boolean
  roughness: number | null
  metalness: number | null
  tone: number
}

export interface MaterialThemeController {
  /** 当前生效的主题（`null` = 只用基底风格）。 */
  current(): MaterialThemeDocument | null
  /** 切换主题；`null` 清除。返回「是否真的变了」。 */
  setTheme(theme: MaterialThemeDocument | null): boolean
  /** 某槽位在当前主题下的最终取值；主题没覆盖该槽时返回基底色。 */
  resolveSlot(slotId: MaterialThemeSlotId, palette?: Record<string, unknown> | null): ResolvedMaterialThemeSlot
  /** 把主题应用到一份已解析材质上；返回是否改写了材质。 */
  applyToMaterial(
    three: any,
    material: any,
    slotId: MaterialThemeSlotId | null,
    palette?: Record<string, unknown> | null,
  ): boolean
  /** 2D 导图取色（读同一份槽位）。 */
  planColor(slotId: MaterialThemeSlotId, palette?: Record<string, unknown> | null): string
  dispose(): void
}

/** 贴图缩放的默认值（米/贴图重复）。 */
const DEFAULT_SCALE_METERS = 1

export function createMaterialThemeController({
  requestFrame,
  onTextureError,
}: {
  requestFrame?: () => void
  onTextureError?: (error: unknown, textureId: string) => void
} = {}): MaterialThemeController {
  let active: MaterialThemeDocument | null = null
  // 内容签名：草稿没有稳定 revision（工作台里每次编辑都是同一份「未保存」文档），
  // 只比 id+revision 会把第一次之后的每一次编辑都判成「没变化」，于是改了颜色不生效。
  let activeSignature = ''
  const pools = new WeakMap<object, MaterialTexturePool>()

  function poolFor(three: any): MaterialTexturePool {
    let pool = pools.get(three)
    if (!pool) {
      pool = createMaterialTexturePool({ requestFrame, onError: onTextureError })
      pools.set(three, pool)
    }
    return pool
  }

  /**
   * 多槽（合批）材质的 surface 控制器：与逐材质直写共用同一个贴图池，
   * 避免同一张贴图被加载两遍。
   */
  const surfacesByThree = new WeakMap<object, MaterialThemeSurfaces>()
  function surfacesFor(three: any): MaterialThemeSurfaces {
    let surfaces = surfacesByThree.get(three)
    if (!surfaces) {
      surfaces = createMaterialThemeSurfaces(three, {
        acquireTexture: (textureId: string) => poolFor(three).acquire(three, textureId),
        requestFrame,
      })
      surfacesByThree.set(three, surfaces)
    }
    return surfaces
  }

  function resolveSlot(
    slotId: MaterialThemeSlotId,
    palette?: Record<string, unknown> | null,
  ): ResolvedMaterialThemeSlot {
    const slot = MATERIAL_THEME_SLOTS[slotId]
    const base = materialThemeSlotBaseColor(slotId, palette)
    const override: MaterialThemeSlotValue | undefined = active?.slots?.[slotId]
    const hasTexture = Boolean(slot?.texture && override?.textureId)
    const colorValue = !hasTexture ? hexToColor(override?.color) : null
    return {
      slotId,
      color: colorToHex(colorValue ?? base),
      textureId: hasTexture ? (override!.textureId as string) : null,
      scaleMeters: clampNumber(override?.scaleMeters, 0.05, 8, DEFAULT_SCALE_METERS),
      rotation: clampNumber(override?.rotation, -180, 180, 0),
      mirror: slot?.mirror === true && override?.mirror === true,
      roughness: typeof override?.roughness === 'number' ? clampNumber(override.roughness, -1, 1, -1) : null,
      metalness: typeof override?.metalness === 'number' ? clampNumber(override.metalness, -1, 1, -1) : null,
      tone: clampNumber(override?.tone, -20, 20, 0),
    }
  }

  function applyToMaterial(
    three: any,
    material: any,
    slotId: MaterialThemeSlotId | null,
    palette?: Record<string, unknown> | null,
  ): boolean {
    if (!material || !slotId) return false
    const slot = MATERIAL_THEME_SLOTS[slotId]
    if (!slot) return false
    const override = active?.slots?.[slotId]
    // 只覆盖「主题里真的写过」的槽：没写过的槽必须完全不动 ——
    // 否则家具/玻璃/发光体的专属配色会被统一压成基底色（观感整体变平）。
    if (!override) return false

    // 合批/多槽材质走 palette 注入（一次 draw call 内按角色选槽），单槽走逐材质直写。
    if (Array.isArray(material.userData?.hbMaterialSlots)) {
      const surfaces = surfacesFor(three)
      surfaces.prepare(material, slotId)
      surfaces.update(active)
      return true
    }

    const resolved = resolveSlot(slotId, palette)
    let changed = false

    if (resolved.textureId) {
      if (three?.TextureLoader) {
        // 采样器预算：一份材质已经占满上限时再挂贴图会让整份 shader 链接失败
        // （移动端 fragment texture units 常见 16）。超预算时不挂贴图、保留基色。
        if (nativeMaterialSamplerCount(material) >= MATERIAL_THEME_SURFACE_SAMPLER_BUDGET) {
          onTextureError?.(new Error('材质采样器预算已满，跳过贴图'), resolved.textureId)
          return changed
        }
        const lease = poolFor(three).acquire(three, resolved.textureId)
        if (material.userData?.__materialThemeLease) material.userData.__materialThemeLease.release()
        material.userData ||= {}
        material.userData.__materialThemeLease = lease
        lease.promise.then((loaded: any) => {
          if (material.userData.__materialThemeLease !== lease) return
          material.map = loaded
          applyTextureTransform(three, loaded, resolved)
          material.needsUpdate = true
          requestFrame?.()
        })
        changed = true
      }
    } else if (material.userData?.__materialThemeLease) {
      material.userData.__materialThemeLease.release()
      material.userData.__materialThemeLease = null
      material.map = null
      material.needsUpdate = true
      changed = true
    }

    if (!resolved.textureId) {
      // 墙体走的是自定义 `ShaderMaterial`：颜色在 `uniforms.diffuse` 里，
      // 写 `material.color` 不会改到着色器（改了墙色却毫无反应就是这条）。
      const shaderDiffuse = material.uniforms?.diffuse?.value
      if (shaderDiffuse?.set) {
        shaderDiffuse.set(resolved.color)
        if (resolved.tone !== 0 && shaderDiffuse.multiplyScalar) shaderDiffuse.multiplyScalar(1 + resolved.tone * 0.01)
        changed = true
      } else if (material.color?.set) {
        material.color.set(resolved.color)
        changed = true
      }
    }
    if (resolved.roughness !== null && resolved.roughness >= 0) {
      material.roughness = resolved.roughness
      changed = true
    }
    if (resolved.metalness !== null && resolved.metalness >= 0) {
      material.metalness = resolved.metalness
      changed = true
    }
    if (resolved.tone !== 0 && material.color?.getHex) {
      // 明暗 ±20 → 亮度系数 0.8–1.2（与地面色档的 ±20 同口径）。
      material.color.multiplyScalar(1 + resolved.tone * 0.01)
      changed = true
    }
    return changed
  }

  return {
    current: () => active,
    setTheme(next) {
      const signature = themeContentSignature(next)
      if (signature === activeSignature) return false
      active = next
      activeSignature = signature
      return true
    },
    resolveSlot,
    applyToMaterial,
    planColor: (slotId, palette) => resolveSlot(slotId, palette).color,
    dispose() {
      active = null
      activeSignature = ''
    },
  }
}

/** 主题内容签名：只比「会影响观感」的部分，不含 id / revision / 名称。 */
function themeContentSignature(theme: MaterialThemeDocument | null): string {
  if (!theme) return ''
  return JSON.stringify([theme.baseStyle, theme.slots])
}

function clampNumber(value: unknown, low: number, high: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(high, Math.max(low, value))
}

function applyTextureTransform(three: any, texture: any, resolved: ResolvedMaterialThemeSlot): void {
  if (!texture) return
  const repeat = 1 / Math.max(0.05, resolved.scaleMeters)
  texture.repeat?.set?.(repeat, repeat)
  if (resolved.rotation) {
    texture.center?.set?.(0.5, 0.5)
    texture.rotation = (resolved.rotation * Math.PI) / 180
  }
  texture.wrapS = three?.RepeatWrapping ?? texture.wrapS
  texture.wrapT = three?.RepeatWrapping ?? texture.wrapT
  texture.needsUpdate = true
}

/** 进程级单例：3D 场景与 2D 导图读同一份主题，避免两套口径。 */
let sharedController: MaterialThemeController | null = null
/**
 * 材质贴图失败的旁路上报（上游 `material-warning` → 短码 `3D-M01`）。
 *
 * 主题里某张贴图挂不上时，画面会退回基色但**不会**报错 —— 用户看到的是「颜色不对」
 * 而不是「加载失败」。这里留一个注入点，由 3D 舞台把失败汇总成一条诊断。
 */
let sharedTextureErrorReporter: ((textureId: string) => void) | null = null

export function setMaterialThemeTextureErrorReporter(reporter: ((textureId: string) => void) | null): void {
  sharedTextureErrorReporter = reporter
}

export function materialThemeController(): MaterialThemeController {
  if (!sharedController)
    sharedController = createMaterialThemeController({
      onTextureError: (_error, textureId) => sharedTextureErrorReporter?.(textureId),
    })
  return sharedController
}
