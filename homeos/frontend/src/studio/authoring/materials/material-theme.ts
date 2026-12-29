/** 材质主题的运行时应用（对应上游 `material-theme-surface.js` 的职责）。顺序契约：调用点必须在「样式预设 → 单件覆盖 → 自然木语」之后：主题是**用户显式选择**的，优先级高于内置预设、低于单件手动覆盖（上游同）。 */

import { clampOr } from '@homeos/shared/math/clamp'
import {
  MATERIAL_THEME_SLOTS,
  MATERIAL_THEME_SURFACE_SAMPLER_BUDGET,
  colorToHex,
  hexToColor,
  materialThemeSlotBaseColor,
  nativeMaterialSamplerCount,
  type MaterialThemeSlotId,
} from './material-theme-slots'
import { createMaterialTexturePool, type MaterialTexturePool } from './material-texture-pool'
import type { MaterialThemeDocument, MaterialThemeSlotValue } from './material-theme-source'

/** 主题解析后的一槽：最终颜色 + 可选 PBR 覆盖 + 可选贴图。 */
interface ResolvedMaterialThemeSlot {
  slotId: MaterialThemeSlotId
  color: string
  /** 同时给了贴图与颜色时的染色（`map * tint`）；无染色为 `null`。 */
  tintColor: string | null
  textureId: string | null
  scaleMeters: number
  rotation: number
  mirror: boolean
  arcRotation: number
  arcMirror: boolean
  roughness: number | null
  metalness: number | null
  tone: number
}

export interface MaterialThemeController {
  /** 当前生效的主题（`null` = 只用基底风格）。 */
  current(): MaterialThemeDocument | null
  /** 当前主题的**内容签名**（`""` = 未启用）。供外部缓存（外部模型的材质变体缓存、材质签名缓存）把它并入缓存键：主题是模块级单例，`addOptions` 里没有它，不并入就会出现「换主题后重建仍然命中旧材质」——现场表现为只有墙/地板变色，家具与设备完全不动。 */
  contentSignature(): string
  /** 切换主题；`null` 清除。返回「是否真的变了」。 */
  setTheme(theme: MaterialThemeDocument | null): boolean
  /** 某槽位在当前主题下的最终取值；主题没覆盖该槽时返回基底色。 */
  resolveSlot(slotId: MaterialThemeSlotId, palette?: Record<string, unknown> | null): ResolvedMaterialThemeSlot
  /** 某槽位在当前主题下是否被写过（区分「继承基底」）。 */
  hasSlotOverride(slotId: MaterialThemeSlotId): boolean
  /** 把主题应用到一份已解析材质上；返回是否改写了材质。 */
  applyToMaterial(
    three: any,
    material: any,
    slotId: MaterialThemeSlotId | null,
    palette?: Record<string, unknown> | null,
  ): boolean
  /** 2D 导图取色（读同一份槽位）。 */
  planColor(slotId: MaterialThemeSlotId, palette?: Record<string, unknown> | null): string
  /** 当前主题的贴图预取（进入工作台 / 应用主题时按槽位预热，避免首帧空白）。 */
  preload(three: any, theme?: MaterialThemeDocument | null): Promise<unknown>
  dispose(): void
}

/** 贴图缩放的默认值（米/贴图重复）。 */
const DEFAULT_SCALE_METERS = 1

function createMaterialThemeController({
  requestFrame,
  onTextureError,
}: {
  requestFrame?: () => void
  onTextureError?: (error: unknown, textureId: string) => void
} = {}): MaterialThemeController {
  let active: MaterialThemeDocument | null = null
  // 内容签名：草稿没有稳定 revision（工作台里每次编辑都是同一份「未保存」文档），只比 id+revision 会把第一次之后的每一次编辑都判成「没变化」，于是改了颜色不生效。
  let activeSignature = ''
  // 用 Map 而不是 WeakMap：控制器必须能在渲染器销毁时**主动** dispose 每个贴图池，WeakMap 不可遍历，池里的纹理与引用计数会一直留到刷新页面。
  const pools = new Map<object, MaterialTexturePool>()

  function poolFor(three: any): MaterialTexturePool {
    let pool = pools.get(three)
    if (!pool) {
      pool = createMaterialTexturePool({ requestFrame, onError: onTextureError })
      pools.set(three, pool)
    }
    return pool
  }

  /** 多槽（合批）材质的上游 surface 控制器已删除：本仓库不存在「一个网格多槽」的形态，`userData.hbMaterialSlots` 也没有生产者。见 `material-theme-slots` 底部说明。 */

  function resolveSlot(
    slotId: MaterialThemeSlotId,
    palette?: Record<string, unknown> | null,
  ): ResolvedMaterialThemeSlot {
    const slot = MATERIAL_THEME_SLOTS[slotId]
    const base = materialThemeSlotBaseColor(slotId, palette)
    const override: MaterialThemeSlotValue | undefined = active?.slots?.[slotId]
    const hasTexture = Boolean(slot?.texture && override?.textureId)
    // 颜色与贴图可以同时存在：颜色作为贴图染色（`map * tint`），只给颜色时就是纯色。
    const colorValue = hexToColor(override?.color)
    return {
      slotId,
      color: colorToHex(colorValue ?? base),
      tintColor: hasTexture && colorValue !== null ? colorToHex(colorValue) : null,
      textureId: hasTexture ? (override!.textureId as string) : null,
      scaleMeters: clampNumber(override?.scaleMeters, 0.15, 6, DEFAULT_SCALE_METERS),
      rotation: normalizeScaleRotation(override?.rotation),
      mirror: slot?.mirror === true && override?.mirror === true,
      arcRotation: normalizeScaleRotation(override?.arcRotation),
      arcMirror: override?.arcMirror === true,
      roughness:
        !slot?.colorOnly && typeof override?.roughness === 'number'
          ? clampNumber(override.roughness, 0.08, 1, 0.8)
          : null,
      metalness:
        slot?.metalness === true && typeof override?.metalness === 'number'
          ? clampNumber(override.metalness, 0, 1, 0)
          : null,
      tone: slot?.tone === true && !slot?.colorOnly ? clampNumber(override?.tone, -20, 20, 0) : 0,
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
    // 只覆盖「主题里真的写过」的槽：没写过的槽必须完全不动 —— 否则家具/玻璃/发光体的专属配色会被统一压成基底色（观感整体变平）。
    if (!override) return false

    const resolved = resolveSlot(slotId, palette)
    let changed = false
    const userData = (material.userData ||= {})

    /** 已烘焙贴图（车漆 UV 图集 / 石材整图）不能被主题贴图替换：`map` 一换，图集里的车漆、玻璃、尾灯就一起消失。这类材质只允许主题改表面参数。 */
    const hasBakedMap = material.map?.isTexture === true && !userData.__materialThemeLease && !userData.homeosStoneSlab
    // 自定义 `ShaderMaterial`（专用墙面）不采 `map`：给它挂主题贴图不会有任何画面变化，还会把「贴图槽走白色基色」的分支带进来（墙变白）。这类材质只走颜色 / 明暗。
    const canApplyThemeTexture = !hasBakedMap && material.isShaderMaterial !== true

    /** 写颜色（并同步跟随颜色的自发光）。`tone` 只在真正写色时生效。 */
    const applyColor = (hexColor: string, tone: number) => {
      // 墙体走自定义 `ShaderMaterial`：颜色在 `uniforms.diffuse` 里，写 `material.color` 无效。
      const shaderDiffuse = material.uniforms?.diffuse?.value
      if (shaderDiffuse?.set) {
        shaderDiffuse.set(hexColor)
        if (tone !== 0 && shaderDiffuse.multiplyScalar) shaderDiffuse.multiplyScalar(1 + tone * 0.01)
        changed = true
        return
      }
      if (!material.color?.set) return
      const previousHex = material.color.getHex?.()
      // 暖木场景里 `emissive` 是 `color` 的副本（`emissiveIntensity` 负责亮度）。只改 color 不改 emissive 会留下「颜色变了、自发光还是旧色」的脏影。
      const emissiveFollowsColor =
        material.emissive?.isColor === true && previousHex !== undefined && material.emissive.getHex?.() === previousHex
      material.color.set(hexColor)
      if (emissiveFollowsColor) material.emissive.set(hexColor)
      if (tone !== 0) material.color.multiplyScalar(1 + tone * 0.01)
      changed = true
    }

    if (resolved.textureId && canApplyThemeTexture && three?.TextureLoader) {
      // 采样器预算：一份材质已经占满上限时再挂贴图会让整份 shader 链接失败（移动端 fragment texture units 常见 16）。超预算时不挂贴图、保留基色。
      if (nativeMaterialSamplerCount(material) >= MATERIAL_THEME_SURFACE_SAMPLER_BUDGET) {
        onTextureError?.(new Error('材质采样器预算已满，跳过贴图'), resolved.textureId)
      } else {
        // 第一次挂主题贴图时记住原图 / 原石材板标记，切回纯色或清主题要能还原。
        if (userData.__materialThemeOriginalMap === undefined) {
          userData.__materialThemeOriginalMap = material.map?.isTexture ? material.map : null
        }
        if (userData.__materialThemeOriginalSlab === undefined) {
          userData.__materialThemeOriginalSlab = userData.homeosStoneSlab
        }
        // 主题贴图接管这一槽：石材板徽标（「大理石整图」）必须跟着撤掉，否则面板在说谎。
        delete userData.homeosStoneSlab
        const lease = poolFor(three).acquire(three, resolved.textureId)
        userData.__materialThemeLease?.release()
        userData.__materialThemeLease = lease
        // 材质被销毁时归还租约：`disposeObjectTree` 只会调 `material.dispose()`，不挂这个钩子的话池里的引用计数永远不归零，反复重建 / 切主题会一直堆积纹理。
        if (!userData.__materialThemeDisposeHooked) {
          const originalDispose = material.dispose
          material.dispose = function (this: any, ...disposeArgs: any[]) {
            try {
              this.userData?.__materialThemeLease?.release?.()
              this.userData.__materialThemeLease = null
              this.userData?.__materialThemeMap?.dispose?.()
              this.userData.__materialThemeMap = null
            } catch {
              /* 归还失败不阻断释放流程 */
            }
            return typeof originalDispose === 'function' ? originalDispose.apply(this, disposeArgs) : undefined
          }
          userData.__materialThemeDisposeHooked = true
        }
        // 换到另一张贴图：上一张独占副本先释放。
        userData.__materialThemeMap?.dispose?.()
        userData.__materialThemeMap = null
        lease.promise.then(
          (loaded: any) => {
            if (userData.__materialThemeLease !== lease) return
            // 每份材质一份**独立副本**：共享图的 repeat / rotation 是纹理级属性，直接改会让「同一个木纹铺在柜门与地板上」互相覆盖。
            const materialTexture = typeof loaded?.clone === 'function' ? loaded.clone() : loaded
            userData.__materialThemeMap = materialTexture
            material.map = materialTexture
            applyTextureTransform(three, materialTexture, resolved, material)
            // 贴图承担颜色：没给颜色时基色必须是白；同时给了颜色则作为贴图染色（`map * tint`）。
            applyColor(resolved.tintColor ?? '#ffffff', resolved.tone)
            material.needsUpdate = true
            requestFrame?.()
          },
          () => {
            // 贴图没挂上：退回主题基色，而不是继续沿用旧色（用户看到的是「颜色不对」）。
            if (userData.__materialThemeLease !== lease) return
            applyColor(resolved.color, resolved.tone)
            material.needsUpdate = true
            requestFrame?.()
          },
        )
        changed = true
      }
    } else if (!resolved.textureId && userData.__materialThemeLease) {
      // 切回纯色：释放租约并**还原原图**（不是置空）。
      userData.__materialThemeLease.release()
      userData.__materialThemeLease = null
      const originalMap = userData.__materialThemeOriginalMap
      material.map = originalMap?.isTexture ? originalMap : null
      userData.__materialThemeOriginalMap = undefined
      // 主题贴图是这份材质独占的副本：换 / 清主题时必须释放，否则反复切换会堆积纹理。
      if (userData.__materialThemeMap) {
        userData.__materialThemeMap.dispose?.()
        userData.__materialThemeMap = null
      }
      if (userData.__materialThemeOriginalSlab !== undefined) {
        // 石材板原本就该贴整图：把标记还给 `applyStoneSlabFinish`（它靠这个标记决定是否重贴）。
        if (userData.__materialThemeOriginalSlab) userData.homeosStoneSlab = userData.__materialThemeOriginalSlab
        userData.__materialThemeOriginalSlab = undefined
      }
      material.needsUpdate = true
      changed = true
    }

    /** 颜色只在「主题真的写了颜色」或「主题给这个槽挂了贴图」时写。早期实现无条件写 `resolved.color`：后端允许只写 `roughness` / `tone`，于是「只调粗糙度」的槽会把档位 / 角色算出来的颜色重置成基底色。 */
    const themeWritesTexture = Boolean(resolved.textureId && canApplyThemeTexture)
    if (!themeWritesTexture && typeof override.color === 'string') {
      applyColor(resolved.color, resolved.tone)
    } else if (themeWritesTexture && !material.map) {
      // 贴图还在加载 / 被预算拦下：先落染色（或基色），避免停在上一阶段的颜色上。
      applyColor(resolved.tintColor ?? resolved.color, resolved.tone)
    }

    if (resolved.roughness !== null && resolved.roughness >= 0) {
      material.roughness = resolved.roughness
      changed = true
    }
    if (resolved.metalness !== null && resolved.metalness >= 0) {
      material.metalness = resolved.metalness
      changed = true
    }
    if (material.defines?.HB_ARC_SURFACE) {
      applyArcSurfaceUniforms(material, resolved)
      changed = true
    }
    return changed
  }

  return {
    current: () => active,
    contentSignature: () => activeSignature,
    setTheme(next) {
      const signature = themeContentSignature(next)
      if (signature === activeSignature) return false
      active = next
      activeSignature = signature
      return true
    },
    resolveSlot,
    hasSlotOverride: (slotId) => Boolean(active?.slots?.[slotId]),
    applyToMaterial,
    planColor: (slotId, palette) => resolveSlot(slotId, palette).color,
    preload(three, theme = active) {
      // 只预取「允许贴图」的槽：不允许贴图的槽存了 textureId 也会被忽略。
      const textureIds = Object.entries(theme?.slots || {})
        .filter(([slotId, value]) => MATERIAL_THEME_SLOTS[slotId as MaterialThemeSlotId]?.texture && value?.textureId)
        .map(([, value]) => String((value as MaterialThemeSlotValue).textureId))
      if (!textureIds.length) return Promise.resolve([])
      return poolFor(three).preload(three, textureIds)
    },
    dispose() {
      active = null
      activeSignature = ''
      for (const pool of pools.values()) pool.dispose()
      pools.clear()
    },
  }
}

/** 当前场景调色板的读取口（实现见 `material-theme-slots`）。保留这个转发是为了让 app-boot / 展示端只从 `material-theme` 取控制器相关 API。 */
export { setMaterialThemeScenePaletteProvider } from './material-theme-slots'

/** 取某槽位在**当前主题**下的颜色；主题没写过该槽时返回 `fallbackColor`。供程序化构件使用（窗框、门、庭院构件…）：它们的几何不在 GLB 材质流水线里，`applyMaterialThemeToTree` 碰不到，只能在建材质之前主动取一次主题色。 */
export function materialThemeSlotColorOr(
  slotId: MaterialThemeSlotId,
  fallbackColor: number,
  palette?: Record<string, unknown> | null,
): number {
  const controller = materialThemeController()
  if (!controller.hasSlotOverride(slotId)) return fallbackColor
  return hexToColor(controller.resolveSlot(slotId, palette).color) ?? fallbackColor
}

/** 主题内容签名：比「会影响观感的全部内容」+ **主题身份**。为什么要带 `id` / `revision`：两份内容恰好相同的主题互相切换时，只比内容会让`setTheme` 返回 `false`，控制器留着**旧主题对象**——工作台里看起来「切了但没变」，导出档位记录的还是旧 id（`export.ts` 读 `current()?.id`），旧主题删掉后恢复档位失败。 */
function themeContentSignature(theme: MaterialThemeDocument | null): string {
  if (!theme) return ''
  return JSON.stringify([theme.id, theme.revision, theme.baseStyle, theme.slots])
}

function clampNumber(value: unknown, low: number, high: number, fallback: number): number {
  if (typeof value !== 'number') return fallback
  return clampOr(value, low, high, fallback)
}

/** 贴图旋转只接受 0 / 90 / 180 / 270（与工作台和后端校验同口径），其它值回落到 0。 */
function normalizeScaleRotation(value: unknown): number {
  return value === 90 || value === 180 || value === 270 ? value : 0
}

/** 把主题的平铺参数写进**这份材质自己的**贴图副本。不能直接改贴图池里的共享 `Texture`：同一张木纹可能被多个槽以不同 `scaleMeters` / 旋转角度引用，后写的槽会覆盖前面的槽（现场表现为「改一个槽的平铺，另一个槽跟着变」）。 */
function applyTextureTransform(three: any, texture: any, resolved: ResolvedMaterialThemeSlot, material?: any): void {
  if (!texture) return
  const repeat = 1 / Math.max(0.15, resolved.scaleMeters)
  texture.repeat?.set?.(repeat, repeat)
  texture.center?.set?.(0.5, 0.5)
  const arcSurface = Boolean(material?.defines?.HB_ARC_SURFACE)
  // 归零也要写：上一轮的 90°/270° 不清掉的话，切回 0° 看起来「旋转没生效」。
  texture.rotation = arcSurface ? 0 : ((resolved.rotation || 0) * Math.PI) / 180
  const wrapMode = (arcSurface ? resolved.arcMirror : resolved.mirror)
    ? (three?.MirroredRepeatWrapping ?? texture.wrapS)
    : (three?.RepeatWrapping ?? texture.wrapS)
  texture.wrapS = wrapMode
  texture.wrapT = wrapMode
  texture.needsUpdate = true
  if (material && arcSurface) applyArcSurfaceUniforms(material, resolved)
}

function applyArcSurfaceUniforms(material: any, resolved: ResolvedMaterialThemeSlot): void {
  const radians = ((resolved.arcRotation || 0) * Math.PI) / 180
  const rotation = { x: Math.cos(radians), y: Math.sin(radians) }
  material.userData.hbArcRotation = rotation
  material.userData.hbArcMirror = resolved.arcMirror === true
  material.userData.hbArcScale = resolved.scaleMeters
  const uniforms = material.userData.hbArcProgram?.uniforms
  if (!uniforms) return
  uniforms.hbArcRotation && (uniforms.hbArcRotation.value = rotation)
  uniforms.hbArcMirror && (uniforms.hbArcMirror.value = resolved.arcMirror === true ? 1 : 0)
  uniforms.hbArcScale && (uniforms.hbArcScale.value = resolved.scaleMeters)
}

/** 进程级单例：3D 场景与 2D 导图读同一份主题，避免两套口径。 */
let sharedController: MaterialThemeController | null = null
/** 材质贴图失败的旁路上报（上游 `material-warning` → 短码 `3D-M01`）。 */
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

/** 渲染器销毁时释放共享贴图池。 */
export function releaseMaterialThemeTextures(): void {
  sharedController?.dispose()
  sharedController = null
}
