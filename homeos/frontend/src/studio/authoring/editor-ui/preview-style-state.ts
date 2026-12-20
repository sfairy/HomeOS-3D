/** 预览风格状态与应用（叶子模块：不依赖材质主题绑定，避免与 material-theme-binding 形成静态环）。 */
import { type StudioAppRuntime } from '../app-runtime/contract'
import { baseLightingForCurrentStyle } from '../lights/lighting'
import {
  normalizeNaturalPhase,
  normalizeSceneStyle,
  sceneStyleLabel,
  type NaturalPhaseId,
  type SceneStyleId,
} from '@/studio/shared/scene-styles'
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
const PREVIEW_NATURAL_PHASE_STORAGE_KEY = 'ha-bridge:studio:natural-phase'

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

/** 读取本机记住的自然木语光影相位；未设置返回 `null`（对齐上游 `e5()`）。 */
export function readPreviewNaturalPhase(): NaturalPhaseId | null {
  const raw = readLocalStorage(PREVIEW_NATURAL_PHASE_STORAGE_KEY)
  if (!raw) return null
  return normalizeNaturalPhase(raw.replace(/^"|"$/g, ''))
}

function persistNaturalPhasePreference(phase: NaturalPhaseId): void {
  writeLocalStorage(PREVIEW_NATURAL_PHASE_STORAGE_KEY, phase)
}

/** 编辑器预览用的自然木语相位：本机偏好优先，其次当前值，最后默认。 */
export function previewNaturalPhaseOrDefault(fallback?: unknown): NaturalPhaseId {
  return readPreviewNaturalPhase() ?? normalizeNaturalPhase(fallback)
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
  /** 自定义自然木语光影相位（自动导图嵌入预览用；缺省沿用当前 appCtx.naturalPhase）。 */
  naturalPhase?: string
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
  const phase = normalizeNaturalPhase(options.naturalPhase ?? appCtx.naturalPhase)
  if (
    !options.force &&
    style === normalizeSceneStyle(appCtx.sceneStyle) &&
    phase === normalizeNaturalPhase(appCtx.naturalPhase)
  ) {
    syncNaturalPhaseControls(runtime as never)
    return
  }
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
  appCtx.naturalPhase = phase
  if (persist) {
    // 回写草稿：之前风格只存在本机 localStorage，导出的文档里 `sceneStyle` 永远是旧值，换设备 / 重新载入后观感会「自己变回去」。这里与草稿字段对齐并标记脏，让「当前风格」成为文档的一部分（设备偏好仍然存在，作为首屏兜底）。
    if (appCtx.studioProject && typeof appCtx.studioProject === 'object') {
      appCtx.studioProject.sceneStyle = style
      runtime.markDocumentDirty()
    }
    if (options.naturalPhase !== undefined) persistNaturalPhasePreference(phase)
  }
  // 暴露给 CSS / 诊断：画布外的壳层文字与提示会按风格微调配色，也便于在控制台确认当前档位。
  globalThis.document.documentElement.dataset.studioStyle = style
  appCtx.regionLightController?.setSceneStyle?.(style, phase)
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
  runtime.naturalWoodSync?.(
    style,
    options.naturalPhase ? phase : runtime.backgroundSettings?.()?.warmBackgroundTheme,
  )
  syncNaturalPhaseControls(runtime as never)
  transitionEnd?.()
}

export interface ApplyNaturalPhaseOptions {
  /** 是否写入本机自然木语相位偏好（预览会话里不落盘）。 */
  persist?: boolean
  /** 是否播放视口过渡提示。 */
  transition?: boolean
  /** 过渡文案；缺省为「正在更新场景外观」。 */
  transitionLabel?: string
}

/** 仅更新自然木语光影相位（对齐上游 `#drawing-natural-phase` 的 change 处理）。 */
export function applyNaturalPhase(
  runtime: StudioAppRuntime,
  requested: unknown,
  options: ApplyNaturalPhaseOptions = {},
): void {
  const appCtx = runtime.appCtx
  const style = normalizeSceneStyle(appCtx.sceneStyle)
  const phase = normalizeNaturalPhase(requested)
  if (phase === normalizeNaturalPhase(appCtx.naturalPhase)) {
    syncNaturalPhaseControls(runtime as never)
    return
  }
  const transitionEnd =
    options.transition === false
      ? null
      : beginViewportTransition(
          runtime.selectElement?.('#preview-3d') as HTMLElement | null,
          options.transitionLabel ?? '正在更新场景外观',
          {
            tone: style === 'default' ? 'dark' : 'light',
            minVisibleMs: 280,
          },
        )
  appCtx.naturalPhase = phase
  if (options.persist !== false) persistNaturalPhasePreference(phase)
  appCtx.regionLightController?.setSceneStyle?.(style, phase)
  runtime.naturalWoodSync?.(style, phase)
  runtime.refreshSceneRender?.({ scene: true, shadows: true })
  syncNaturalPhaseControls(runtime as never)
  runtime.refreshStudioUi?.()
  syncExportSceneStyleLabel(runtime)
  transitionEnd?.()
}

/** 同步绘制页与导出面板的「自然木语光影相位」选择器（对齐上游 `uh()` / `L0()` 的显隐与取值规则）。 */
export function syncNaturalPhaseControls(runtime: PreviewStyleState & Record<string, any>): void {
  if (typeof document === 'undefined') return
  const appCtx = runtime?.appCtx
  if (!appCtx) return
  const style = normalizeSceneStyle(appCtx.sceneStyle)
  const phase = normalizeNaturalPhase(appCtx.naturalPhase)
  const embedded = Boolean(
    runtime.isEmbedStageMode ||
      runtime.isEmbeddedStage ||
      runtime.isAutoDiagramEmbed ||
      appCtx.materialThemePreviewing,
  )
  const regionActive =
    (appCtx as any).previewLightingMode === 'region' || Boolean(appCtx.regionLightController)
  const editorControl = document.getElementById('drawing-natural-phase-control')
  const editorChoice = document.getElementById('drawing-natural-phase') as (HTMLElement & { value?: string }) | null
  const modeRow = document.getElementById('drawing-lighting-row')
  if (editorControl) {
    const rowHidden = embedded || modeRow?.hidden === true
    editorControl.hidden = rowHidden || !regionActive || style !== 'natural-wood'
  }
  if (editorChoice) editorChoice.value = phase
  const exportControl = document.getElementById('export-natural-phase-control')
  const exportChoice = document.getElementById('export-natural-phase') as (HTMLElement & { value?: string }) | null
  if (exportControl) exportControl.hidden = style !== 'natural-wood' || !regionActive
  if (exportChoice) exportChoice.value = phase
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
  syncNaturalPhaseControls(runtime as never)
}

/** 绑定 `#editor-scene-style`：进入时同步选中值，变更时应用并持久化。选择器是每次 boot 重新渲染的 DOM，所以每次都要重新绑定。 */
/** 只需读取风格与只读标志：草稿加载完也要用它把选择器拉回当前实际值。 */
export type PreviewStyleState = {
  appCtx: {
    sceneStyle: string
    naturalPhase?: string
    materialThemeId?: string | null
    materialThemePreviewing?: boolean
    regionLightController?: { setSceneStyle?: (sceneStyle: string, naturalPhase?: string) => void } | null
  }
  isEmbeddedStage?: boolean
  isEmbedStageMode?: boolean
  isAutoDiagramEmbed?: boolean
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
  syncNaturalPhaseControls(runtime as never)
}

function themesContain(themeId: string): boolean {
  return cachedMaterialThemes().some((theme) => theme.id === themeId)
}
