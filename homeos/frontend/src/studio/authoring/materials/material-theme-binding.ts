/** 材质主题与编辑器 / 项目文档的接线（工作台预览会话、写回、入口与全局刷新）。 */

import type { StudioAppRuntime } from '../app-runtime/contract'
import * as threeNamespace from '/static/vendor/three/0.187.0/three.module.min.js'
import { beginViewportTransition } from '@/studio/shared/viewport-transition'
import { normalizeNaturalPhase, normalizeSceneStyle, sceneStyleLabel } from '@/studio/shared/scene-styles'
import { materialThemeController } from './material-theme'
import {
  cacheMaterialTheme,
  getCachedMaterialTheme,
  refreshMaterialThemeLibrary,
  removeCachedMaterialTheme,
  syncMaterialThemeOptionGroups,
} from './material-theme-entries'
import {
  fetchMaterialTheme,
  MATERIAL_THEMES_CHANGED_KEY,
  materialErrorMessage,
  materialThemeIdentity,
  normalizeMaterialThemeDocument,
  normalizeMaterialThemeId,
  notifyMaterialThemesChanged,
  readDrawingMaterialThemeId,
  writeDrawingMaterialThemeId,
  type MaterialThemeDocument,
  type MaterialThemeSlotValue,
} from './material-theme-source'
import {
  applyNaturalPhase,
  applyPreviewStyle,
  persistSceneStylePreference,
  syncExportSceneStyleLabel,
  syncPreviewStyleSelect,
} from '../editor-ui/preview-style-state'
import { pickMaterialThemeSurface } from './material-theme-slots'
import {
  openMaterialThemeStudio,
  type MaterialThemeLibraryChange,
  type MaterialThemePreviewMountContext,
  type MaterialThemePreviewSession,
  type MaterialThemePreviewTheme,
} from './material-theme-studio'

const PREVIEW_UNAVAILABLE_MESSAGE = '当前 3D 预览不可用，请稍后再打开。'
const ENTRY_BUSY_MIN_MS = 180

const activePreviewSessions = new WeakMap<StudioAppRuntime, MaterialThemePreviewSession>()
const deletedCurrentThemeDuringPreview = new WeakSet<StudioAppRuntime>()
let studioOpenInFlight = false
let styleSwitchToken = 0

function clonePlain<T>(value: T): T {
  if (value === null || typeof value !== 'object') return value
  try {
    return JSON.parse(JSON.stringify(value)) as T
  } catch {
    return value
  }
}

function cloneMaybeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.slice()
  if (value instanceof Map) return new Map(value)
  if (value instanceof Set) return new Set(value)
  return value
}

function previewTone(baseStyle: unknown): 'light' | 'dark' {
  const style = normalizeSceneStyle(baseStyle)
  return style === 'warm-wood' || style === 'natural-wood' ? 'light' : 'dark'
}

/** 文档里是否带 `materialThemeId`（3D 组件属性或户型图草稿字段）。 */
function documentMaterialThemeId(runtime: StudioAppRuntime): string | null {
  const appCtx = runtime.appCtx as unknown as Record<string, unknown>
  const fromContext = normalizeMaterialThemeId(appCtx.materialThemeId)
  if (fromContext) return fromContext
  const project = appCtx.studioProject as Record<string, unknown> | null
  return normalizeMaterialThemeId(project?.materialThemeId)
}

export interface WriteDocumentMaterialThemeOptions {
  /** 是否 document 标脏；默认 `true`。 */
  markDirty?: boolean
  /** 是否同步本机主题 id 偏好；默认 `true`。 */
  writeLocal?: boolean
  /** 若提供，同时写回 `studioProject.sceneStyle` 并同步基底偏好。 */
  sceneStyle?: string
}

/** 把主题引用写回运行上下文 / 文档 / 本机偏好（不触发场景重建）。 */
export function writeDocumentMaterialThemeReference(
  runtime: StudioAppRuntime,
  themeId: unknown,
  options: WriteDocumentMaterialThemeOptions = {},
): string | null {
  const id = normalizeMaterialThemeId(themeId)
  const appCtx = runtime.appCtx as unknown as Record<string, any>
  appCtx.materialThemeId = id
  const project = appCtx.studioProject as Record<string, any> | null
  if (project && typeof project === 'object') {
    if (id) project.materialThemeId = id
    else delete project.materialThemeId
    if (options.sceneStyle !== undefined) {
      const style = normalizeSceneStyle(options.sceneStyle)
      project.sceneStyle = style
      if (options.markDirty !== false) runtime.markDocumentDirty?.()
      persistSceneStylePreference(style)
    } else if (options.markDirty !== false) {
      runtime.markDocumentDirty?.()
    }
  }
  if (options.writeLocal !== false) writeDrawingMaterialThemeId(id)
  return id
}

export interface ApplyEditorMaterialThemeOptions {
  /** 是否把主题 id 写回文档并标脏；默认 `false`（仅应用观感）。 */
  writeDocument?: boolean
  /** 是否同步本机主题 id 偏好；默认跟随 `writeDocument`。 */
  writeLocal?: boolean
  /** 写文档时是否标脏；默认 `true`。 */
  markDirty?: boolean
  /** 是否播放切换过渡；默认 `true`。 */
  transition?: boolean
  /** 重建并刷新渲染 / UI；默认 `true`。 */
  rebuild?: boolean
}

/**
 * 套用一份主题（`null` = 只用基底风格）。
 *
 * 修复早退：即使内容签名未变也同步 `appCtx.materialThemeId`；主题非空时把有效基底切到
 * `theme.baseStyle`（渲染 + data-studio-style + 风格偏好），主题为空保留当前基底。
 * 预览会话期间不直接调用本函数（草稿由预览会话自己写入控制器）。
 */
export function applyEditorMaterialTheme(
  runtime: StudioAppRuntime,
  theme: MaterialThemeDocument | null,
  options: ApplyEditorMaterialThemeOptions = {},
): void {
  const appCtx = runtime.appCtx as unknown as Record<string, any>
  const controller = materialThemeController()
  const normalized = theme ? normalizeMaterialThemeDocument(theme) : null
  controller.setTheme(normalized)
  appCtx.materialThemeId = normalized?.id ?? null
  if (normalized) cacheMaterialTheme(normalized)
  const previewing = appCtx.materialThemePreviewing === true
  const shouldRebuild = options.rebuild !== false && !previewing
  const targetStyle = normalized ? normalizeSceneStyle(normalized.baseStyle) : normalizeSceneStyle(appCtx.sceneStyle)
  const baseChanged = Boolean(normalized) && targetStyle !== normalizeSceneStyle(appCtx.sceneStyle)
  const transition = options.transition !== false && !previewing
  if (baseChanged) {
    applyPreviewStyle(runtime, targetStyle, {
      persist: false,
      transition,
      transitionLabel: `正在切换到${normalized?.name || sceneStyleLabel(targetStyle)}…`,
    })
  }
  if (normalized && !previewing) {
    persistSceneStylePreference(targetStyle)
    void controller.preload(threeNamespace, normalized).catch(() => {
      /* 预取失败不影响渲染：真实材质会各自重试并上报 3D-M01 */
    })
  }
  if (shouldRebuild) {
    runtime.rebuildFloorLayers()
    runtime.refreshSceneRender?.({ scene: true, shadows: false })
  }
  if (options.writeDocument) {
    writeDocumentMaterialThemeReference(runtime, normalized?.id ?? null, {
      markDirty: options.markDirty !== false,
      writeLocal: options.writeLocal !== false,
      sceneStyle: normalized ? targetStyle : normalizeSceneStyle(appCtx.sceneStyle),
    })
  }
  if (shouldRebuild) {
    runtime.refreshStudioUi?.()
    runtime.refreshStudioView?.()
    syncPreviewStyleSelect(runtime as never)
    syncExportSceneStyleLabel(runtime)
  }
}

/** 跨标签页 / 同页广播的「主题库变了」监听。 */
function bindMaterialThemeChangeListener(runtime: StudioAppRuntime): void {
  const appCtx = runtime.appCtx as unknown as Record<string, unknown>
  if (appCtx.materialThemeChangeBound === true) return
  appCtx.materialThemeChangeBound = true
  const refresh = () => {
    void syncThemeLibraryFromExternal(runtime)
  }
  globalThis.addEventListener?.('hb-material-themes-changed', refresh)
  globalThis.addEventListener?.('storage', (storageEvent) => {
    if (storageEvent.key === MATERIAL_THEMES_CHANGED_KEY) refresh()
  })
}

/** 外部主题库变化（跨标签页 / 同页通知）：刷新选项与当前主题；主题已删则清引用回退基底。 */
async function syncThemeLibraryFromExternal(runtime: StudioAppRuntime): Promise<void> {
  const appCtx = runtime.appCtx as unknown as Record<string, any>
  if (appCtx.materialThemePreviewing) return
  await refreshMaterialThemeLibrary().catch(() => null)
  if (appCtx.materialThemePreviewing) return
  const currentId = normalizeMaterialThemeId(materialThemeController().current()?.id ?? appCtx.materialThemeId)
  if (!currentId) {
    syncPreviewStyleSelect(runtime as never)
    syncExportSceneStyleLabel(runtime)
    return
  }
  try {
    const theme = await fetchMaterialTheme(currentId)
    if (appCtx.materialThemePreviewing) return
    if (!theme) {
      // 主题已删除 / 无权：不能静默保持旧主题，清引用并回退基底。
      removeCachedMaterialTheme(currentId)
      writeDocumentMaterialThemeReference(runtime, null, { markDirty: true, writeLocal: true })
      applyEditorMaterialTheme(runtime, null, { writeDocument: false, transition: false })
      syncPreviewStyleSelect(runtime as never)
      syncExportSceneStyleLabel(runtime)
      runtime.refreshSceneRender?.({ scene: true, shadows: false })
      return
    }
    cacheMaterialTheme(theme)
    const currentTheme = materialThemeController().current()
    if (JSON.stringify(materialThemeIdentity(currentTheme)) !== JSON.stringify(materialThemeIdentity(theme))) {
      applyEditorMaterialTheme(runtime, theme, { writeDocument: false, transition: false })
      runtime.refreshSceneRender?.({ scene: true, shadows: false })
    }
    syncPreviewStyleSelect(runtime as never)
    syncExportSceneStyleLabel(runtime)
  } catch {
    if (appCtx.materialThemePreviewing) return
    runtime.showToast?.('材质主题更新失败，暂时显示上次的主题', 'error')
  }
}

/** 从文档 / 本机偏好 / 预览查询串恢复主题；失败静默（主题是增强项，不能阻断打开户型图）。 */
export async function restoreEditorMaterialTheme(runtime: StudioAppRuntime): Promise<void> {
  bindMaterialThemeChangeListener(runtime)
  // 自动导图预览：父页面把主题放进查询串（首屏就选中，不必等一条消息）。
  const queryThemeId = normalizeMaterialThemeId(
    new URLSearchParams(globalThis.location?.search || '').get('material-theme'),
  )
  const themeId = queryThemeId || documentMaterialThemeId(runtime) || readDrawingMaterialThemeId()
  const libraryRefresh = refreshMaterialThemeLibrary()
    .then(() => {
      if ((runtime.appCtx as any).materialThemePreviewing !== true) {
        syncPreviewStyleSelect(runtime as never)
        syncExportSceneStyleLabel(runtime)
      }
    })
    .catch(() => null)
  if (!themeId) {
    await libraryRefresh
    return
  }
  let theme: MaterialThemeDocument | null = null
  let missing = false
  try {
    theme = await fetchMaterialTheme(themeId)
    missing = !theme
  } catch {
    // 网络 / 授权问题：保持基底风格。下一次保存或手动选主题时会重试。
  }
  if ((runtime.appCtx as unknown as Record<string, any>).materialThemePreviewing === true) {
    await libraryRefresh
    return
  }
  if (theme) {
    cacheMaterialTheme(theme)
    applyEditorMaterialTheme(runtime, theme, { writeDocument: false, transition: false })
    const appCtxNow = runtime.appCtx as unknown as Record<string, any>
    if (appCtxNow.materialThemePreviewing !== true) writeDrawingMaterialThemeId(theme.id)
    syncPreviewStyleSelect(runtime as never)
    syncExportSceneStyleLabel(runtime)
    runtime.refreshSceneRender?.({ scene: true, shadows: false })
  } else if (missing) {
    // 文档引用了一个已删除的主题：静默清引用，不标脏。
    removeCachedMaterialTheme(themeId)
    writeDocumentMaterialThemeReference(runtime, null, { markDirty: false, writeLocal: true })
    applyEditorMaterialTheme(runtime, null, { writeDocument: false, transition: false })
    syncPreviewStyleSelect(runtime as never)
    syncExportSceneStyleLabel(runtime)
  }
  await libraryRefresh
}

/** 编辑器风格选择器 / 导出风格选择器的统一变更入口（含竞态令牌与过渡）。 */
export async function changeEditorSceneStyleEntry(
  runtime: StudioAppRuntime,
  requested: unknown,
  options: { naturalPhase?: unknown } = {},
): Promise<void> {
  const appCtx = runtime.appCtx as unknown as Record<string, any>
  if (runtime.isEmbeddedStage || appCtx.materialThemePreviewing) {
    syncPreviewStyleSelect(runtime as never)
    return
  }
  const requestedPhase =
    options.naturalPhase === undefined ? undefined : normalizeNaturalPhase(options.naturalPhase)
  if (requestedPhase && requestedPhase !== normalizeNaturalPhase(appCtx.naturalPhase)) {
    applyNaturalPhase(runtime, requestedPhase, { persist: true, transition: false })
  }
  const token = ++styleSwitchToken
  const themeId = normalizeMaterialThemeId(requested)
  const host = (runtime.selectElement?.('#preview-3d') as HTMLElement | null) ?? null
  if (themeId) {
    const transitionEnd = beginViewportTransition(host, '正在切换材质主题', {
      tone: previewTone(getCachedMaterialTheme(themeId)?.baseStyle ?? appCtx.sceneStyle),
      durationMs: 320,
      minVisibleMs: 300,
    })
    try {
      let theme: MaterialThemeDocument | null = null
      try {
        theme = await fetchMaterialTheme(themeId)
      } catch (error) {
        if (token === styleSwitchToken) {
          runtime.showToast?.(materialErrorMessage(error, '无法载入自定义材质主题。'), 'error')
          syncPreviewStyleSelect(runtime as never)
          syncExportSceneStyleLabel(runtime)
        }
        return
      }
      if (token !== styleSwitchToken) return
      if (runtime.isEmbeddedStage || appCtx.materialThemePreviewing) {
        syncPreviewStyleSelect(runtime as never)
        syncExportSceneStyleLabel(runtime)
        return
      }
      if (!theme) {
        removeCachedMaterialTheme(themeId)
        syncMaterialThemeOptionGroups()
        syncPreviewStyleSelect(runtime as never)
        syncExportSceneStyleLabel(runtime)
        return
      }
      cacheMaterialTheme(theme)
      applyEditorMaterialTheme(runtime, theme, {
        writeDocument: true,
        writeLocal: true,
        markDirty: true,
        transition: false,
      })
      syncPreviewStyleSelect(runtime as never)
      syncExportSceneStyleLabel(runtime)
      runtime.refreshSceneRender?.({ scene: true, shadows: false })
    } finally {
      transitionEnd()
    }
    return
  }
  const style = normalizeSceneStyle(requested)
  const controller = materialThemeController()
  const previousTheme = controller.current()
  const styleChanged = style !== normalizeSceneStyle(appCtx.sceneStyle)
  if (!previousTheme && !styleChanged) {
    syncPreviewStyleSelect(runtime as never)
    syncExportSceneStyleLabel(runtime)
    return
  }
  controller.setTheme(null)
  const force = Boolean(previousTheme) || styleChanged
  applyPreviewStyle(runtime, style, {
    persist: true,
    transition: true,
    force,
    ...(requestedPhase ? { naturalPhase: requestedPhase } : {}),
    transitionLabel: styleChanged ? `正在切换到${sceneStyleLabel(style)}…` : '正在更新场景外观',
  })
  // 清掉文档与本地主题引用；`applyPreviewStyle` 已在 persist=true 时处理基底写回与偏好。
  writeDocumentMaterialThemeReference(runtime, null, { markDirty: false, writeLocal: true })
  cacheMaterialThemeOptionsSync()
  syncPreviewStyleSelect(runtime as never)
  syncExportSceneStyleLabel(runtime)
  runtime.refreshSceneRender?.({ scene: true, shadows: false })
}

function cacheMaterialThemeOptionsSync(): void {
  syncMaterialThemeOptionGroups()
}

/** 工作台主题库/材质库变更回调：预览期间只更新缓存与选项，不打断草稿；返回 Promise 供工作台 await。 */
async function handleMaterialThemeLibraryChange(
  runtime: StudioAppRuntime,
  change: MaterialThemeLibraryChange,
): Promise<void> {
  const appCtx = runtime.appCtx as unknown as Record<string, any>
  const previewing = appCtx.materialThemePreviewing === true
  if (change.kind === 'material') {
    if (!previewing) runtime.refreshStudioUi?.()
    notifyMaterialThemesChanged()
    return
  }
  if (change.kind !== 'theme') {
    notifyMaterialThemesChanged()
    return
  }
  const id = normalizeMaterialThemeId(change.id)
  if (change.action === 'upsert') {
    let theme = normalizeMaterialThemeDocument(change.entry)
    if (!theme && id) {
      try {
        theme = await fetchMaterialTheme(id)
      } catch {
        theme = null
      }
    }
    if (theme) {
      cacheMaterialTheme(theme)
      const currentId = normalizeMaterialThemeId(materialThemeController().current()?.id ?? appCtx.materialThemeId)
      if (!previewing && currentId === theme.id) {
        applyEditorMaterialTheme(runtime, theme, { writeDocument: false, transition: false })
        syncPreviewStyleSelect(runtime as never)
        syncExportSceneStyleLabel(runtime)
        runtime.refreshSceneRender?.({ scene: true, shadows: false })
      }
    }
    syncMaterialThemeOptionGroups()
    notifyMaterialThemesChanged()
    return
  }
  if (change.action === 'delete') {
    if (id) removeCachedMaterialTheme(id)
    syncMaterialThemeOptionGroups()
    const currentId = normalizeMaterialThemeId(materialThemeController().current()?.id ?? appCtx.materialThemeId)
    if (id && currentId === id) {
      // 删除当前主题：立即清除文档与偏好里的引用并标脏；预览期间只改文档/偏好与选项。
      if (previewing) deletedCurrentThemeDuringPreview.add(runtime)
      writeDocumentMaterialThemeReference(runtime, null, { markDirty: true, writeLocal: true })
      if (!previewing) {
        applyEditorMaterialTheme(runtime, null, { writeDocument: false, transition: false })
        syncPreviewStyleSelect(runtime as never)
        syncExportSceneStyleLabel(runtime)
        runtime.refreshSceneRender?.({ scene: true, shadows: false })
      }
    }
  }
  notifyMaterialThemesChanged()
}

/** 打开全屏材质工作台（工具栏按钮的入口，带单飞锁与打开中忙碌态）。 */
export function openEditorMaterialThemeStudio(runtime: StudioAppRuntime): void {
  const doc = globalThis.document
  const appCtx = runtime.appCtx as unknown as Record<string, any>
  if (studioOpenInFlight || doc.querySelector('.material-theme-studio[open]')) return
  if (
    appCtx.materialThemePreviewing ||
    appCtx.isInteractionLocked ||
    appCtx.isDisposed ||
    appCtx.isLeavingStudio ||
    appCtx.isSceneStillLoading ||
    appCtx.isExporting
  ) {
    runtime.showToast?.('请等待 3D 预览准备好后再打开。', 'warning')
    return
  }
  if (!appCtx.threeRenderer || !appCtx.threeCamera) {
    runtime.showToast?.('请等待 3D 预览准备好后再打开。', 'warning')
    return
  }
  const button = doc.getElementById('open-material-theme-studio') as HTMLButtonElement | null
  const wasDisabled = button ? button.disabled : false
  const previousAriaBusy = button?.getAttribute('aria-busy') ?? null
  const hadBusyClass = button?.classList.contains('is-busy') === true
  const startedAt =
    typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()
  studioOpenInFlight = true
  if (button) {
    button.disabled = true
    button.setAttribute('aria-busy', 'true')
    button.classList.add('is-busy')
  }
  const openController = new AbortController()
  const abortOnPageHide = () => openController.abort()
  globalThis.addEventListener?.('pagehide', abortOnPageHide, { once: true })
  void (async () => {
    try {
      const saved = await openMaterialThemeStudio({
        sceneStyle: String(runtime.appCtx.sceneStyle || 'default'),
        materialThemeId: documentMaterialThemeId(runtime) || readDrawingMaterialThemeId(),
        mountPreview: (context: MaterialThemePreviewMountContext) => mountEditorPreviewSession(runtime, context),
        onLibraryChange: (change) => handleMaterialThemeLibraryChange(runtime, change),
        signal: openController.signal,
      })
      deletedCurrentThemeDuringPreview.delete(runtime)
      if (saved) {
        const transitionEnd = beginViewportTransition(
          runtime.selectElement?.('#preview-3d') as HTMLElement | null,
          '正在应用材质主题',
          {
            tone: previewTone(saved.baseStyle),
            minVisibleMs: 320,
          },
        )
        try {
          cacheMaterialTheme(saved)
          applyEditorMaterialTheme(runtime, saved, {
            writeDocument: true,
            writeLocal: true,
            markDirty: true,
            transition: false,
          })
          persistSceneStylePreference(saved.baseStyle)
          syncPreviewStyleSelect(runtime as never)
          syncExportSceneStyleLabel(runtime)
          runtime.refreshStudioUi?.()
          runtime.refreshStudioView?.()
          runtime.refreshSceneRender?.({ scene: true, shadows: false })
        } finally {
          transitionEnd()
        }
      } else {
        // 预览会话关闭时已恢复快照（含预览期间删除当前主题后的空主题），这里只同步 UI。
        syncPreviewStyleSelect(runtime as never)
        syncExportSceneStyleLabel(runtime)
        runtime.refreshStudioUi?.()
        runtime.refreshStudioView?.()
        runtime.refreshSceneRender?.({ scene: true, shadows: false })
      }
    } catch (error) {
      deletedCurrentThemeDuringPreview.delete(runtime)
      const message = materialErrorMessage(error, '无法打开材质工作台。')
      runtime.showToast?.(message || '无法打开材质工作台。', 'error')
    } finally {
      globalThis.removeEventListener?.('pagehide', abortOnPageHide)
      const now =
        typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now()
      const remaining = ENTRY_BUSY_MIN_MS - (now - startedAt)
      if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining))
      studioOpenInFlight = false
      if (button?.isConnected) {
        button.disabled = wasDisabled
        if (previousAriaBusy === null) button.removeAttribute('aria-busy')
        else button.setAttribute('aria-busy', previousAriaBusy)
        button.classList.toggle('is-busy', hadBusyClass)
      }
    }
  })()
}

/** 把编辑器画布临时挂进 `host`，返回「放回原处」的清理函数。 */
function mountEditorCanvas(runtime: StudioAppRuntime, host: HTMLElement): (() => void) | null {
  const renderer = runtime.appCtx.threeRenderer
  const canvas = renderer?.domElement as HTMLElement | null
  if (!canvas) return null
  const parent = canvas.parentElement
  const nextSibling = canvas.nextSibling
  const observer = runtime.appCtx.resizeObserverInstance
  const viewport =
    (runtime.selectElement?.('#preview-3d') as HTMLElement | null) ?? document.getElementById('preview-3d')
  try {
    observer?.disconnect?.()
  } catch {
    /* 旧浏览器没有 disconnect：下面 resizePreview 会覆盖尺寸 */
  }
  host.append(canvas)
  canvas.style.width = '100%'
  canvas.style.height = '100%'
  return () => {
    canvas.style.width = ''
    canvas.style.height = ''
    if (parent) {
      if (nextSibling && nextSibling.parentNode === parent) parent.insertBefore(canvas, nextSibling)
      else parent.append(canvas)
    }
    try {
      if (viewport && observer) observer.observe(viewport)
    } catch {
      /* 观察恢复失败不致命：下一次窗口 resize 会补上 */
    }
    const redraw = () => {
      requestAnimationFrame(() => {
        runtime.resizeStudioRenderer?.()
        requestAnimationFrame(() => {
          runtime.resizeStudioRenderer?.()
          runtime.refreshSceneRender?.({ scene: true, shadows: false })
        })
      })
    }
    redraw()
  }
}

/** 按预览容器的尺寸重算渲染器 / 像素比 / 相机投影并刷新一次渲染。 */
function resizePreviewHost(runtime: StudioAppRuntime, host: HTMLElement): void {
  const renderer = runtime.appCtx.threeRenderer
  const camera = runtime.appCtx.threeCamera
  if (!renderer || !camera) return
  const width = Math.round(host.clientWidth)
  const height = Math.round(host.clientHeight)
  if (width <= 0 || height <= 0) return
  const pixelRatio = Math.min(globalThis.devicePixelRatio || 1, 2)
  renderer.setPixelRatio?.(pixelRatio)
  renderer.setSize(width, height, false)
  const aspect = width / height
  camera.userData = camera.userData || {}
  camera.userData.viewportAspect = aspect
  if (camera.isOrthographicCamera) {
    const frameSize = Number(camera.userData.frameSize) || 10
    const rt = runtime as any
    if (typeof rt.applyOrthoFrame === 'function') rt.applyOrthoFrame(frameSize, aspect)
    else {
      camera.left = (-frameSize * aspect) / 2
      camera.right = (frameSize * aspect) / 2
      camera.top = frameSize / 2
      camera.bottom = -frameSize / 2
      camera.updateProjectionMatrix?.()
    }
  } else {
    camera.aspect = aspect
    const rt = runtime as any
    if (typeof rt.applyCameraFocalLength === 'function') rt.applyCameraFocalLength()
    else camera.updateProjectionMatrix?.()
  }
  runtime.appCtx.orbitControls?.update?.()
  runtime.refreshSceneRender?.({ scene: true, shadows: false })
}

/** 预览里的自由视角复位：重建默认机位并同步视图控件（对齐上游 `resetCamera`）。 */
function resetPreviewCamera(rt: any): void {
  try {
    if (typeof rt.setCameraView === 'function') rt.setCameraView('free', { force: true })
    else if (typeof rt.setCameraMode === 'function') rt.setCameraMode('free', { preserveView: false })
  } catch {
    /* 重置视角失败不阻断预览 */
  }
  try {
    rt.updateCameraView?.({ view: 'free' })
  } catch {
    /* 相机刷新失败不阻断预览 */
  }
  if (typeof rt.syncCameraViewControls === 'function') {
    try {
      rt.syncCameraViewControls('free')
    } catch {
      /* 控件同步失败不阻断预览 */
    }
  }
}

/** 户型里是否有庭院对象（扫描所有楼层的 `courtyard-*` / `garden-*` 对象）。 */
function sceneHasCourtyard(runtime: StudioAppRuntime): boolean {
  const project = runtime.appCtx.studioProject as Record<string, any> | null
  const floors: any[] = Array.isArray(project?.floors) ? project.floors : []
  const itemLists: any[][] = floors.map((floor) => (Array.isArray(floor?.scene?.items) ? floor.scene.items : []))
  if (runtime.appCtx.studioState?.items) itemLists.push(runtime.appCtx.studioState.items)
  for (const items of itemLists) {
    if (
      items.some(
        (item: any) =>
          typeof item?.type === 'string' && (item.type.startsWith('courtyard-') || item.type.startsWith('garden-')),
      )
    ) {
      return true
    }
  }
  return false
}

function previewThemeDocument(theme: MaterialThemePreviewTheme): MaterialThemeDocument {
  return {
    schemaVersion: 1,
    id: typeof theme?.id === 'string' ? theme.id : '',
    revision: typeof theme?.revision === 'number' && Number.isSafeInteger(theme.revision) ? theme.revision : 0,
    name: typeof theme?.name === 'string' && theme.name.trim() ? theme.name : '材质主题预览',
    baseStyle: normalizeSceneStyle(theme?.baseStyle),
    slots: (theme?.slots || {}) as Record<string, MaterialThemeSlotValue>,
  }
}

interface CameraSnapshot {
  mode: string
  cameraView: string
  topRotation: number
  focalLength: number | null
  fov: number
  position: InstanceType<typeof threeNamespace.Vector3>
  up: InstanceType<typeof threeNamespace.Vector3>
  zoom: number
  near: number
  far: number
  frameSize: number | undefined
  viewportAspect: number
  target: InstanceType<typeof threeNamespace.Vector3>
}

interface LightEntrySnapshot {
  intensity: number | undefined
  color: number | undefined
  groundColor: number | undefined
}

interface PreviewSnapshot {
  sceneStyle: string
  hadProjectSceneStyle: boolean
  projectSceneStyle: unknown
  activeFloorId: string
  projectActiveFloorId: unknown
  activeLightGroupId: unknown
  studioState: unknown
  hadPreviewFloorMode: boolean
  previewFloorMode: unknown
  selectedItem: unknown
  selectedItems: unknown[]
  theme: MaterialThemeDocument | null
  appCtxThemeId: string | null
  camera: CameraSnapshot | null
  orbitEnabled: boolean | undefined
  extra: Record<string, { had: boolean; value: unknown }>
  light: Record<string, LightEntrySnapshot>
  baseLightingSettings: unknown
  previewLightingMode: unknown
  isLightOverrideOn: unknown
  overlayVisibility: Array<{ element: HTMLElement; visibility: string }>
  menuHidden: Array<{ element: HTMLElement; hidden: boolean }>
}

const LIGHT_SNAPSHOT_KEYS = [
  'hemisphereLight',
  'ambientLight',
  'mainDirectionalLight',
  'fillDirectionalLight',
  'topDirectionalLight',
] as const
const EXTRA_SNAPSHOT_KEYS = ['roleBatches', 'previewDirty', 'orbitFocus'] as const

function captureCameraSnapshot(runtime: StudioAppRuntime): CameraSnapshot | null {
  const appCtx = runtime.appCtx as unknown as Record<string, any>
  const camera = appCtx.threeCamera
  const controls = appCtx.orbitControls
  if (!camera || !controls?.target) return null
  const rt = runtime as any
  return {
    mode:
      (typeof rt.getCameraMode === 'function' ? rt.getCameraMode() : null) ||
      (camera.isOrthographicCamera ? 'orthographic' : 'perspective'),
    cameraView: camera.userData?.cameraView ?? (typeof rt.getCameraView === 'function' ? rt.getCameraView() : 'free'),
    topRotation:
      camera.userData?.topRotation ?? (typeof rt.getCameraTopRotation === 'function' ? rt.getCameraTopRotation() : 0),
    focalLength: camera.isPerspectiveCamera
      ? typeof rt.getCameraFocalLength === 'function'
        ? rt.getCameraFocalLength()
        : null
      : null,
    fov: Number(camera.fov) || 36,
    position: camera.position.clone(),
    up: camera.up.clone(),
    zoom: Number(camera.zoom) || 1,
    near: Number(camera.near) || 0.02,
    far: Number(camera.far) || 100,
    frameSize: Number(camera.userData?.frameSize) || undefined,
    viewportAspect: Number(camera.userData?.viewportAspect ?? camera.aspect) || 1,
    target: controls.target.clone(),
  }
}

function captureLightState(appCtx: Record<string, any>): {
  light: Record<string, LightEntrySnapshot>
  base: unknown
  mode: unknown
  override: unknown
} {
  const light: Record<string, LightEntrySnapshot> = {}
  for (const key of LIGHT_SNAPSHOT_KEYS) {
    const entry = appCtx[key]
    if (!entry) continue
    light[key] = {
      intensity: typeof entry.intensity === 'number' ? entry.intensity : undefined,
      color: typeof entry.color?.getHex === 'function' ? entry.color.getHex() : undefined,
      groundColor: typeof entry.groundColor?.getHex === 'function' ? entry.groundColor.getHex() : undefined,
    }
  }
  return {
    light,
    base: clonePlain(appCtx.baseLightingSettings),
    mode: appCtx.previewLightingMode,
    override: appCtx.isLightOverrideOn,
  }
}

/**
 * 挂载材质工作台预览会话（对齐上游 `PC()`）：
 * 画布搬进宿主、非破坏性切换基底/主题、点选定位、楼层切换、状态快照与幂等恢复。
 */
async function mountEditorPreviewSession(
  runtime: StudioAppRuntime,
  context: MaterialThemePreviewMountContext,
): Promise<MaterialThemePreviewSession | null> {
  const appCtx = runtime.appCtx as unknown as Record<string, any>
  const rt = runtime as any
  const doc = globalThis.document
  const renderer = appCtx.threeRenderer
  const camera = appCtx.threeCamera
  const scene = appCtx.threeScene
  if (
    !renderer?.domElement ||
    !camera ||
    !scene ||
    appCtx.isDisposed ||
    appCtx.isLeavingStudio ||
    appCtx.materialThemePreviewing ||
    activePreviewSessions.has(runtime) ||
    context.signal?.aborted
  ) {
    throw new Error(PREVIEW_UNAVAILABLE_MESSAGE)
  }

  const controller = materialThemeController()
  const project = appCtx.studioProject as Record<string, any> | null
  const currentTheme = controller.current()
  const clonedTheme = currentTheme ? clonePlain(currentTheme) : null
  const overlays = Array.from(doc.querySelectorAll('.editor-3d-overlay')) as HTMLElement[]
  const overlayVisibility = overlays.map((element) => ({ element, visibility: element.style.visibility }))
  const menuSelectors = '.light-group-context-menu, #component-context-menu, #floor-context-menu, [role="menu"]'
  const menus = Array.from(doc.querySelectorAll(menuSelectors)) as HTMLElement[]
  const menuHidden = menus.map((element) => ({ element, hidden: Boolean(element.hidden) }))
  const extra: Record<string, { had: boolean; value: unknown }> = {}
  for (const key of EXTRA_SNAPSHOT_KEYS) {
    extra[key] = { had: Object.hasOwn(appCtx, key), value: cloneMaybeValue(appCtx[key]) }
  }
  const lighting = captureLightState(appCtx)
  const snapshot: PreviewSnapshot = {
    sceneStyle: normalizeSceneStyle(appCtx.sceneStyle),
    hadProjectSceneStyle: Boolean(project && Object.hasOwn(project, 'sceneStyle')),
    projectSceneStyle: project?.sceneStyle,
    activeFloorId: String(appCtx.activeFloorId ?? ''),
    projectActiveFloorId: project?.activeFloorId,
    activeLightGroupId: appCtx.activeLightGroupId,
    studioState: appCtx.studioState,
    hadPreviewFloorMode: Boolean(project && Object.hasOwn(project, 'previewFloorMode')),
    previewFloorMode: project?.previewFloorMode,
    selectedItem: appCtx.selectedItem,
    selectedItems: Array.isArray(appCtx.selectedItems) ? [...appCtx.selectedItems] : [],
    theme: clonedTheme,
    appCtxThemeId: normalizeMaterialThemeId(appCtx.materialThemeId),
    camera: captureCameraSnapshot(runtime),
    orbitEnabled: appCtx.orbitControls ? Boolean(appCtx.orbitControls.enabled) : undefined,
    extra,
    light: lighting.light,
    baseLightingSettings: lighting.base,
    previewLightingMode: lighting.mode,
    isLightOverrideOn: lighting.override,
    overlayVisibility,
    menuHidden,
  }

  // 关闭菜单/弹层并隐藏选中浮层。
  for (const element of overlays) element.style.visibility = 'hidden'
  for (const element of menus) element.hidden = true
  try {
    rt.closeDrawingToolGroups?.()
    rt.hideLightGroupActionMenu?.()
    if (rt.floorActionMenuElement) rt.floorActionMenuElement.hidden = true
    if (rt.lightGroupActionMenuElement) rt.lightGroupActionMenuElement.hidden = true
  } catch {
    /* 菜单关闭失败不影响预览 */
  }

  appCtx.materialThemePreviewing = true

  let destroyed = false
  let destroyPromise: Promise<void> | null = null
  let cleanupCanvas: (() => void) | null = null
  let previewResizeObserver: ResizeObserver | null = null
  let windowResizeHandler: (() => void) | null = null
  let signalAbortHandler: (() => void) | null = null
  let pickingEnabled = false
  let pointerDown: { id: number; x: number; y: number } | null = null
  let floorTouched = false
  const canvas = renderer.domElement as HTMLElement

  function buildReadyInfo() {
    const floors = Array.isArray(project?.floors)
      ? project!.floors.map((floor: any) => ({ id: String(floor?.id ?? ''), name: String(floor?.name || '楼层') }))
      : []
    const activeFloorId =
      (typeof rt.getPreviewFloorMode === 'function' && rt.getPreviewFloorMode() === 'all'
        ? 'all'
        : String(appCtx.activeFloorId || project?.activeFloorId || floors[0]?.id || '')) || ''
    return { floors, activeFloorId, hasCourtyard: sceneHasCourtyard(runtime) }
  }

  function resize() {
    if (destroyed) return
    resizePreviewHost(runtime, context.container)
  }

  function raycastPickAt(clientX: number, clientY: number): void {
    if (destroyed || !pickingEnabled) return
    const rect = canvas.getBoundingClientRect()
    if (
      rect.width <= 0 ||
      rect.height <= 0 ||
      context.container.clientWidth <= 0 ||
      context.container.clientHeight <= 0
    ) {
      return
    }
    const cameraNow = appCtx.threeCamera
    const root = appCtx.threeScene || appCtx.sceneRootNode
    if (!cameraNow || !root) return
    try {
      const pointer = new threeNamespace.Vector2(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1,
      )
      const raycaster = new threeNamespace.Raycaster()
      raycaster.layers.mask = Number(cameraNow.layers?.mask ?? 1)
      raycaster.setFromCamera(pointer, cameraNow)
      const slot = pickMaterialThemeSurface(root, raycaster)
      if (slot) context.onPick(slot)
    } catch {
      /* 点选失败不打断预览 */
    }
  }

  const onPointerDown = (event: PointerEvent) => {
    if (!pickingEnabled || destroyed) return
    if (event.button !== 0) return
    pointerDown = { id: event.pointerId, x: event.clientX, y: event.clientY }
  }
  const onPointerUp = (event: PointerEvent) => {
    if (!pickingEnabled || destroyed) return
    const down = pointerDown
    pointerDown = null
    if (!down || down.id !== event.pointerId) return
    const distance = Math.hypot(event.clientX - down.x, event.clientY - down.y)
    if (distance > 5) return
    raycastPickAt(event.clientX, event.clientY)
  }
  const onPointerCancel = () => {
    pointerDown = null
  }
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.isComposing || destroyed || !context.onEscape) return
    const target = event.target as Node | null
    if (!target || (target !== canvas && !context.container.contains(target))) return
    event.preventDefault()
    event.stopPropagation()
    context.onEscape()
  }
  const onContextLost = (event: Event) => {
    if (destroyed) return
    event.preventDefault?.()
    context.onError('3D 图形上下文暂时不可用，正在等待恢复。')
  }
  const onContextRestored = () => {
    if (destroyed) return
    resize()
    context.onReady(buildReadyInfo())
  }

  function cleanupListeners(): void {
    signalAbortHandler && context.signal?.removeEventListener('abort', signalAbortHandler)
    signalAbortHandler = null
    previewResizeObserver?.disconnect()
    previewResizeObserver = null
    if (windowResizeHandler) globalThis.removeEventListener?.('resize', windowResizeHandler)
    windowResizeHandler = null
    doc.removeEventListener?.('keydown', onKeyDown)
    canvas.removeEventListener?.('pointerdown', onPointerDown)
    canvas.removeEventListener?.('pointerup', onPointerUp)
    canvas.removeEventListener?.('pointercancel', onPointerCancel)
    canvas.removeEventListener?.('webglcontextlost', onContextLost)
    canvas.removeEventListener?.('webglcontextrestored', onContextRestored)
    context.container.classList.remove('is-material-picking')
  }

  function restoreOverlaysAndMenus(): void {
    for (const item of snapshot.menuHidden) item.element.hidden = item.hidden
    for (const item of snapshot.overlayVisibility) item.element.style.visibility = item.visibility
  }

  function restoreLighting(): void {
    for (const key of LIGHT_SNAPSHOT_KEYS) {
      const saved = snapshot.light[key]
      const target = appCtx[key]
      if (!saved || !target) continue
      if (typeof saved.intensity === 'number') target.intensity = saved.intensity
      if (saved.color !== undefined) target.color?.setHex?.(saved.color)
      if (saved.groundColor !== undefined) target.groundColor?.setHex?.(saved.groundColor)
    }
    if (snapshot.baseLightingSettings !== undefined)
      appCtx.baseLightingSettings = clonePlain(snapshot.baseLightingSettings)
    if (snapshot.previewLightingMode !== undefined) appCtx.previewLightingMode = snapshot.previewLightingMode
    if (snapshot.isLightOverrideOn !== undefined) appCtx.isLightOverrideOn = snapshot.isLightOverrideOn
  }

  async function runDestroy(): Promise<void> {
    if (destroyed) return
    destroyed = true
    pickingEnabled = false
    cleanupListeners()
    activePreviewSessions.delete(runtime)
    cleanupCanvas?.()
    cleanupCanvas = null
    restoreOverlaysAndMenus()

    const disposed = Boolean(
      appCtx.isDisposed || appCtx.isLeavingStudio || rt.isDisposed === true || rt.isLeavingStudio === true,
    )
    appCtx.materialThemePreviewing = false
    if (disposed) return

    // 恢复文档 / 主题 / 楼层快照。
    if (project && typeof project === 'object') {
      if (snapshot.hadProjectSceneStyle) project.sceneStyle = snapshot.projectSceneStyle
      else delete project.sceneStyle
      if (snapshot.hadPreviewFloorMode) project.previewFloorMode = snapshot.previewFloorMode
      else delete project.previewFloorMode
      project.activeFloorId = snapshot.projectActiveFloorId
    }
    appCtx.activeFloorId = snapshot.activeFloorId
    appCtx.activeLightGroupId = snapshot.activeLightGroupId
    appCtx.studioState = snapshot.studioState
    appCtx.selectedItem = snapshot.selectedItem
    appCtx.selectedItems = snapshot.selectedItems
    for (const key of EXTRA_SNAPSHOT_KEYS) {
      const saved = snapshot.extra[key]
      if (!saved) continue
      if (saved.had) appCtx[key] = cloneMaybeValue(saved.value)
      else delete appCtx[key]
    }
    // 预览期间删除当前主题时，onLibraryChange 已清文档与偏好；关闭时直接落回基底而不是恢复已删主题。
    const deletedDuringPreview = deletedCurrentThemeDuringPreview.has(runtime)
    const themeRestoreChanged = controller.setTheme(deletedDuringPreview ? null : snapshot.theme)
    appCtx.materialThemeId = deletedDuringPreview ? null : snapshot.appCtxThemeId

    // 销毁并重建 OrbitControls（画布已搬回原父节点），恢复 enabled 与相机快照。
    try {
      const oldControls = appCtx.orbitControls
      if (typeof rt.createOrbitControls === 'function' && appCtx.threeCamera) {
        oldControls?.dispose?.()
        appCtx.orbitControls = rt.createOrbitControls(appCtx.threeCamera)
      }
    } catch {
      /* 重建失败保留旧 controls */
    }
    if (appCtx.orbitControls && snapshot.orbitEnabled !== undefined)
      appCtx.orbitControls.enabled = snapshot.orbitEnabled

    // 恢复原场景基底 + 控制器主题；内容/光照一致时避免重复重建。
    const styleRestoreChanged = normalizeSceneStyle(appCtx.sceneStyle) !== snapshot.sceneStyle
    if (styleRestoreChanged) {
      try {
        applyPreviewStyle(runtime, snapshot.sceneStyle, { persist: false, transition: false, force: true })
      } catch {
        appCtx.sceneStyle = snapshot.sceneStyle
        runtime.rebuildFloorLayers?.()
        runtime.refreshSceneRender?.({ scene: true, shadows: false })
      }
    } else if (themeRestoreChanged || floorTouched) {
      try {
        runtime.rebuildFloorLayers?.()
        runtime.refreshSceneRender?.({ scene: true, shadows: false })
      } catch {
        /* 楼层重建失败仍继续恢复其余状态 */
      }
    }
    restoreLighting()
    if (appCtx.orbitControls && snapshot.orbitEnabled !== undefined)
      appCtx.orbitControls.enabled = snapshot.orbitEnabled
    if (snapshot.camera) {
      try {
        rt.applyCameraState?.(snapshot.camera, snapshot.camera.viewportAspect)
      } catch {
        /* 相机恢复失败不阻断关闭 */
      }
    }
    // `applyCameraState` 切换投影时可能重建 OrbitControls，最后再同步一次 enabled。
    if (appCtx.orbitControls && snapshot.orbitEnabled !== undefined)
      appCtx.orbitControls.enabled = snapshot.orbitEnabled
    // 恢复旧楼层 UI 与选中态。
    try {
      rt.updateFloorPreviewButtons?.()
      rt.refreshFloorControls?.()
      rt.refreshWorkspaceView?.()
      rt.refreshSelection?.()
      rt.renderFloorList?.()
    } catch {
      /* UI 刷新失败不阻断关闭 */
    }
    for (const name of ['clearLightEffectCache', 'invalidateLightCache', 'clearLightCache']) {
      const fn = rt[name]
      if (typeof fn === 'function') {
        try {
          fn.call(runtime)
        } catch {
          /* 光效缓存清理失败不阻断 */
        }
      }
    }
    runtime.resizeStudioRenderer?.()
    runtime.refreshSceneRender?.({ scene: true, shadows: true })
    runtime.refreshStudioUi?.()
    runtime.refreshStudioView?.()
    syncPreviewStyleSelect(runtime as never)
    syncExportSceneStyleLabel(runtime)
  }

  function destroy(): Promise<void> {
    if (!destroyPromise) destroyPromise = runDestroy()
    return destroyPromise
  }

  const session: MaterialThemePreviewSession = {
    update(theme: MaterialThemePreviewTheme) {
      if (destroyed) return
      try {
        const baseStyle = normalizeSceneStyle(theme?.baseStyle)
        const baseChanged = baseStyle !== normalizeSceneStyle(appCtx.sceneStyle)
        const document = previewThemeDocument(theme)
        if (baseChanged) {
          // 先非持久化切换基底（对齐上游 `y0(...); rc(...)` 顺序），工作台过渡层已遮盖。
          applyPreviewStyle(runtime, baseStyle, { persist: false, transition: false })
        }
        const changed = controller.setTheme(document)
        if (changed || baseChanged) {
          runtime.rebuildFloorLayers?.()
          runtime.refreshSceneRender?.({ scene: true, shadows: false })
        }
        void controller.preload(threeNamespace, document).catch((error) => {
          if (!destroyed) context.onError(materialErrorMessage(error, '材质预览更新失败，请重试。'))
        })
      } catch (error) {
        context.onError(materialErrorMessage(error, '材质预览更新失败，请重试。'))
      }
    },
    async selectFloor(target: string) {
      if (destroyed || !project) return
      if (target === 'all') {
        if ((rt.getPreviewFloorMode?.() ?? 'active') === 'all') return
        floorTouched = true
        project.previewFloorMode = 'all'
        try {
          rt.updateFloorPreviewButtons?.()
          rt.refreshFloorControls?.()
          await Promise.allSettled(rt.preloadDefaultModels?.() || [])
          if (destroyed) return
          runtime.rebuildFloorLayers?.()
          resetPreviewCamera(rt)
          rt.refreshWorkspaceView?.()
          runtime.refreshSceneRender?.({ scene: true, shadows: true })
        } catch (error) {
          context.onError(materialErrorMessage(error, '切换楼层预览失败，请重试。'))
        }
        return
      }
      const floor = (project.floors || []).find((entry: any) => entry?.id === target)
      if (!floor) return
      const isAll = rt.getPreviewFloorMode?.() === 'all'
      if (!isAll && String(appCtx.activeFloorId || '') === String(target)) return
      floorTouched = true
      try {
        project.previewFloorMode = 'active'
        rt.updateFloorPreviewButtons?.()
        rt.refreshFloorControls?.()
        await rt.selectFloor?.(target, { persist: false })
        if (destroyed) return
        if (String(appCtx.activeFloorId || '') !== String(floor.id)) appCtx.activeFloorId = floor.id
        if (project) project.activeFloorId = floor.id
        if (floor.scene && appCtx.studioState !== floor.scene) appCtx.studioState = floor.scene
        resetPreviewCamera(rt)
        runtime.refreshSceneRender?.({ scene: true, shadows: true })
      } catch (error) {
        context.onError(materialErrorMessage(error, '切换楼层预览失败，请重试。'))
      }
    },
    resetCamera() {
      if (destroyed) return
      resetPreviewCamera(rt)
      runtime.refreshSceneRender?.({ scene: true, shadows: false })
    },
    setPicking(enabled: boolean) {
      if (destroyed) return
      pickingEnabled = Boolean(enabled)
      context.container.classList.toggle('is-material-picking', pickingEnabled)
      if (!pickingEnabled) pointerDown = null
    },
    destroy,
  }

  try {
    cleanupCanvas = mountEditorCanvas(runtime, context.container)
    if (!cleanupCanvas) throw new Error(PREVIEW_UNAVAILABLE_MESSAGE)
    activePreviewSessions.set(runtime, session)
    if (context.signal) {
      signalAbortHandler = () => {
        void destroy()
      }
      context.signal.addEventListener('abort', signalAbortHandler, { once: true })
    }
    canvas.addEventListener('pointerdown', onPointerDown)
    canvas.addEventListener('pointerup', onPointerUp)
    canvas.addEventListener('pointercancel', onPointerCancel)
    canvas.addEventListener('webglcontextlost', onContextLost)
    canvas.addEventListener('webglcontextrestored', onContextRestored)
    doc.addEventListener('keydown', onKeyDown)
    if (typeof ResizeObserver === 'function') {
      previewResizeObserver = new ResizeObserver(() => resize())
      previewResizeObserver.observe(context.container)
    } else {
      windowResizeHandler = () => resize()
      globalThis.addEventListener?.('resize', windowResizeHandler)
    }
    resize()
    runtime.refreshSceneRender?.({ scene: true, shadows: false })
    context.onReady(buildReadyInfo())
    requestAnimationFrame(() => {
      if (!destroyed) resize()
    })
    return session
  } catch (error) {
    // 挂载失败：清理已创建资源与预览标记后抛出。
    destroyed = true
    cleanupListeners()
    activePreviewSessions.delete(runtime)
    cleanupCanvas?.()
    cleanupCanvas = null
    restoreOverlaysAndMenus()
    appCtx.materialThemePreviewing = false
    throw error
  }
}
