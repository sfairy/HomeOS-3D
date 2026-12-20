import { type StudioAppRuntime } from '../app-runtime/contract'
import { baseLightingForCurrentStyle } from '../lights/lighting'
import { normalizeSceneStyle, sceneStyleLabel, type SceneStyleId } from '@/studio/shared/scene-styles'
import * as THREE from '/static/vendor/three/0.187.0/three.module.min.js'
import { type StudioAppContext } from '../app-context'
import { createNaturalWoodMaterials, type NaturalWoodMaterialLibrary } from '../materials/natural-wood/materials'
import { createNaturalWoodEnvironment } from '../materials/natural-wood/environment'
import { reportDegradation } from '../../shared/degradation'
import { setActiveNaturalWoodLibrary } from '../materials/natural-wood/model-theme'
import { readLocalStorage, writeLocalStorage } from '@/kernel/core/local-storage'
import { beginViewportTransition } from '@/studio/shared/viewport-transition'
import { materialThemeController } from '../materials/material-theme'
import {
  cachedMaterialThemes,
  getCachedMaterialTheme,
  syncMaterialThemeOptionGroups,
} from '../materials/material-theme-entries'
import { normalizeMaterialThemeId } from '../materials/material-theme-source'

/** 预览风格（`#editor-scene-style`）的读写与应用。 */

const PREVIEW_STYLE_STORAGE_KEY = 'ha-bridge:studio:preview-style'

/** 读取预览风格；未设置或不可用时返回 `null`（调用方决定回落到草稿还是默认）。 */
function readPreviewStyle(): SceneStyleId | null {
  const raw = readLocalStorage(PREVIEW_STYLE_STORAGE_KEY)
  if (!raw) return null
  return normalizeSceneStyle(raw.replace(/^"|"$/g, ''))
}

function persistPreviewStyle(style: SceneStyleId): void {
  writeLocalStorage(PREVIEW_STYLE_STORAGE_KEY, style)
}

/** 供主题应用 / 保存回调同步本机有效基底偏好（对齐上游 `dh()`）。 */
export function persistSceneStylePreference(style: unknown): SceneStyleId {
  const normalized = normalizeSceneStyle(style)
  persistPreviewStyle(normalized)
  return normalized
}

/** 编辑器预览用的风格：本机偏好优先，其次草稿，最后默认。 */
export function previewStyleOrDefault(draftStyle: unknown): SceneStyleId {
  return readPreviewStyle() ?? normalizeSceneStyle(draftStyle)
}

/** 切换风格时要保持不动的相机状态（重建楼层会把机位重置成「适配视图」）。 */
interface CameraHold {
  position: { x: number; y: number; z: number; clone: () => unknown; copy: (v: unknown) => void }
  target: { clone: () => unknown; copy: (v: unknown) => void }
  upClone: unknown
  zoom: number
  near: number
  far: number
}

function holdCamera(runtime: StudioAppRuntime): CameraHold | null {
  const camera = runtime.appCtx.threeCamera
  const controls = runtime.appCtx.orbitControls
  if (!camera || !controls?.target) return null
  return {
    position: {
      x: camera.position.x,
      y: camera.position.y,
      z: camera.position.z,
      clone: () => camera.position.clone(),
      copy: (value) => camera.position.copy(value),
    },
    target: { clone: () => controls.target.clone(), copy: (value) => controls.target.copy(value) },
    upClone: camera.up.clone(),
    zoom: camera.zoom,
    near: camera.near,
    far: camera.far,
  }
}

function restoreCamera(runtime: StudioAppRuntime, held: CameraHold | null): void {
  const camera = runtime.appCtx.threeCamera
  const controls = runtime.appCtx.orbitControls
  if (!held || !camera || !controls?.target) return
  camera.position.copy(held.position.clone())
  camera.up.copy(held.upClone as never)
  camera.zoom = held.zoom
  camera.near = held.near
  camera.far = held.far
  controls.target.copy(held.target.clone())
  camera.lookAt(controls.target)
  camera.updateProjectionMatrix()
  controls.update()
}

export interface ApplyPreviewStyleOptions {
  /** 是否写入本机偏好与草稿文档（预览会话里必须为 `false`，不落盘、不标脏）。 */
  persist?: boolean
  /** 是否播放视口过渡遮罩与 280ms 可见时长。 */
  transition?: boolean
  /** 过渡文案；缺省为「正在切换到<风格名>…」。 */
  transitionLabel?: string
  /** 即使基底未变也强制重建（预览会话关闭恢复时用）。 */
  force?: boolean
}

/**
 * 应用场景基底风格。所有风格切换（编辑器下拉、主题工作台预览 / 保存、导出预设恢复）都走这里，
 * 区别只在 `persist` / `transition`：预览会话传 `{ persist: false }` 保证不破坏用户当前文档与视图。
 */
export function applyPreviewStyle(
  runtime: StudioAppRuntime,
  requested: unknown,
  options: ApplyPreviewStyleOptions = {},
): void {
  const style = normalizeSceneStyle(requested)
  const appCtx = runtime.appCtx
  if (!options.force && style === normalizeSceneStyle(appCtx.sceneStyle)) return
  const persist = options.persist !== false
  const transitionEnd =
    options.transition === false
      ? null
      : beginViewportTransition(
          runtime.selectElement?.('#preview-3d') as HTMLElement | null,
          options.transitionLabel ?? `正在切换到${sceneStyleLabel(style)}…`,
          {
            tone: style === 'default' ? 'dark' : 'light',
            minVisibleMs: 280,
          },
        )
  const heldCamera = holdCamera(runtime)
  appCtx.sceneStyle = style
  if (persist) {
    // 回写草稿：之前风格只存在本机 localStorage，导出的文档里 `sceneStyle` 永远是旧值，换设备 / 重新载入后观感会「自己变回去」。这里与草稿字段对齐并标记脏，让「当前风格」成为文档的一部分（设备偏好仍然存在，作为首屏兜底）。
    if (appCtx.studioProject && typeof appCtx.studioProject === 'object') {
      appCtx.studioProject.sceneStyle = style
      runtime.markDocumentDirty()
    }
  }
  // 暴露给 CSS / 诊断：画布外的壳层文字与提示会按风格微调配色，也便于在控制台确认当前档位。
  globalThis.document.documentElement.dataset.studioStyle = style
  appCtx.regionLightController?.setSceneStyle?.(style)
  runtime.applyBaseLighting(baseLightingForCurrentStyle(runtime))
  runtime.rebuildFloorLayers()
  restoreCamera(runtime, heldCamera)
  runtime.refreshSceneRender({ scene: true, shadows: true })
  if (persist) {
    persistPreviewStyle(style)
    runtime.refreshStudioUi()
    runtime.refreshStudioView()
    syncExportSceneStyleLabel(runtime)
  }
  // 自然木语：预载贴图并开关 PMREM 环境（背景主题决定白天/傍晚档）。
  runtime.naturalWoodSync?.(style, runtime.backgroundSettings?.()?.warmBackgroundTheme)
  transitionEnd?.()
}

/** 导出面板标题里的「当前风格」。 */
export function syncExportSceneStyleLabel(runtime: StudioAppRuntime, requested?: unknown): void {
  syncMaterialThemeOptionGroups()
  const select = globalThis.document.getElementById('export-scene-style-select') as HTMLSelectElement | null
  const themeId = normalizeMaterialThemeId(materialThemeController().current()?.id ?? runtime.appCtx.materialThemeId)
  const selectedTheme = requested === undefined && themeId ? getCachedMaterialTheme(themeId) : null
  const labelText = selectedTheme ? selectedTheme.name : sceneStyleLabel(requested ?? runtime.appCtx.sceneStyle)
  if (select) {
    const desired = selectedTheme ? selectedTheme.id : normalizeSceneStyle(requested ?? runtime.appCtx.sceneStyle)
    select.value = desired
    if (select.value !== desired) select.value = normalizeSceneStyle(runtime.appCtx.sceneStyle)
  }
  const label = globalThis.document.getElementById('export-scene-style')
  if (label) label.textContent = labelText
}

/** 绑定 `#editor-scene-style`：进入时同步选中值，变更时应用并持久化。选择器是每次 boot 重新渲染的 DOM，所以每次都要重新绑定。 */
/** 只需读取风格与只读标志：草稿加载完也要用它把选择器拉回当前实际值。 */
type PreviewStyleState = {
  appCtx: { sceneStyle: string; materialThemeId?: string | null; materialThemePreviewing?: boolean }
  isEmbeddedStage?: boolean
}

/** 把选择器与 `<html data-studio-style>` 同步到当前 `appCtx.sceneStyle`（自定义主题存在时优先选中主题项）。草稿是异步读回来的：boot 阶段绑定选择器时还是默认值，加载完成后必须再同步一次，否则会出现「上次选了自然木语、打开后选择器却显示默认」。 */
export function syncPreviewStyleSelect(runtime: PreviewStyleState): void {
  syncMaterialThemeOptionGroups()
  const select = globalThis.document.getElementById('editor-scene-style') as HTMLSelectElement | null
  if (!select) return
  const baseStyle = normalizeSceneStyle(runtime.appCtx.sceneStyle)
  const themeId = normalizeMaterialThemeId(runtime.appCtx.materialThemeId)
  const value = themeId && themesContain(themeId) ? themeId : baseStyle
  select.value = value
  if (select.value !== value) select.value = baseStyle
  globalThis.document.documentElement.dataset.studioStyle = baseStyle
  // `isEmbeddedStage` 下不允许改：嵌入舞台的风格由宿主组件决定；预览会话期间也禁用入口避免叠加切换。
  select.disabled = Boolean(runtime.isEmbeddedStage || runtime.appCtx.materialThemePreviewing)
  syncExportSceneStyleLabel(runtime as StudioAppRuntime)
}

function themesContain(themeId: string): boolean {
  return cachedMaterialThemes().some((theme) => theme.id === themeId)
}

/** 绑定 `#editor-scene-style` 与导出方案下拉的变更事件。 */
export function bindPreviewStyleSelect(runtime: StudioAppRuntime): void {
  const select = globalThis.document.getElementById('editor-scene-style') as HTMLSelectElement | null
  if (select) {
    syncPreviewStyleSelect(runtime)
    select.addEventListener('change', () => {
      if (runtime.isEmbeddedStage || runtime.appCtx.materialThemePreviewing) {
        syncPreviewStyleSelect(runtime)
        return
      }
      const requested = select.value
      void import('../materials/material-theme-binding').then((binding) =>
        binding.changeEditorSceneStyleEntry(runtime, requested),
      )
    })
  }
  const exportSelect = globalThis.document.getElementById('export-scene-style-select') as HTMLSelectElement | null
  if (exportSelect) {
    syncExportSceneStyleLabel(runtime)
    if (exportSelect.dataset.materialThemeStyleBound !== '1') {
      exportSelect.dataset.materialThemeStyleBound = '1'
      exportSelect.addEventListener('change', () => {
        if (exportSelect.disabled || runtime.isEmbeddedStage || runtime.appCtx.materialThemePreviewing) {
          syncExportSceneStyleLabel(runtime)
          return
        }
        void import('../materials/material-theme-binding').then((binding) =>
          binding.changeEditorSceneStyleEntry(runtime, exportSelect.value),
        )
      })
    }
  }
}

/** 自然木语主题的运行时装配（贴图预载 + 材质库 + PMREM 环境）。 */

interface NaturalWoodRuntime {
  /** 材质库；未启用时为 `null`（调用方用可选链）。 */
  readonly library: NaturalWoodMaterialLibrary | null
  /** 按当前风格启停：`natural-wood` 时预载贴图并打开环境反射。 */
  sync: (sceneStyle: string, backgroundTheme?: string) => void
  dispose: () => void
}

function createNaturalWoodRuntime(appCtx: StudioAppContext): NaturalWoodRuntime {
  let library: NaturalWoodMaterialLibrary | null = null
  let environment: ReturnType<typeof createNaturalWoodEnvironment> | null = null
  let activeStyle: string | null = null
  let textureLoading = false

  function ensureLibrary(): NaturalWoodMaterialLibrary {
    library ??= createNaturalWoodMaterials(THREE as never)
    setActiveNaturalWoodLibrary(library)
    return library
  }

  function loadTextures(): void {
    if (textureLoading || !library) return
    textureLoading = true
    const anisotropy = Math.min(8, appCtx.threeRenderer?.capabilities?.getMaxAnisotropy?.() || 4)
    // 贴图加载失败不阻塞场景：程序化分支仍能出细节（见 natural-wood-materials 的 catch）。
    void library.loadTextures({ anisotropy }).catch((loadError: unknown) => {
      reportDegradation(
        {
          code: 'STUDIO_NATURAL_WOOD_TEXTURE_FALLBACK',
          category: '3D 图形',
          phase: 'studio-natural-wood-textures',
          message: '自然木语贴图加载失败，已改用程序化纹理。',
          hint: '木纹与皮革会缺少真实纹理细节；检查静态资源是否可访问后重新打开编辑器。',
          recoveredMessage: '自然木语贴图已就绪。',
        },
        loadError,
      )
    })
  }

  return {
    get library() {
      return library
    },
    sync(sceneStyle, backgroundTheme) {
      const isNatural = sceneStyle === 'natural-wood'
      if (isNatural === (activeStyle === 'natural-wood')) {
        // 同一风格下只更新背景主题（白天 / 傍晚影响环境强度）。
        if (isNatural) environment?.configure(true, { phase: backgroundTheme })
        return
      }
      activeStyle = sceneStyle
      if (!isNatural) {
        environment?.configure(false)
        return
      }
      ensureLibrary()
      loadTextures()
      const scene = appCtx.threeScene
      const renderer = appCtx.threeRenderer
      if (!scene || !renderer) return
      environment ??= createNaturalWoodEnvironment(THREE as never, renderer, scene)
      environment.configure(true, { phase: backgroundTheme })
    },
    dispose() {
      environment?.dispose()
      environment = null
      setActiveNaturalWoodLibrary(null)
      library?.dispose()
      library = null
      activeStyle = null
    },
  }
}

/** 按 `appCtx` 取（或首次创建）自然木语运行时。用 WeakMap 而不是在 boot 里持有 `const`：boot 已贴着行数预算，且「一份运行时对应一个 appCtx」本来就是它的真实语义（SPA 内可能重建舞台）。 */
const runtimesByAppCtx = new WeakMap<object, NaturalWoodRuntime>()

export function naturalWoodRuntimeFor(appCtx: StudioAppContext): NaturalWoodRuntime {
  const existing = runtimesByAppCtx.get(appCtx)
  if (existing) return existing
  const created = createNaturalWoodRuntime(appCtx)
  runtimesByAppCtx.set(appCtx, created)
  return created
}

/** 载入草稿后按当前风格补一次启停（风格在载入时就已经是自然木语的情形）。 */
export function syncNaturalWoodForAppCtx(appCtx: StudioAppContext, sceneStyle: string, backgroundTheme?: string): void {
  naturalWoodRuntimeFor(appCtx).sync(sceneStyle, backgroundTheme)
}
