/**
 * 材质主题与编辑器 / 项目文档的接线。
 *
 * 三件事：
 * 1. **恢复**：启动时按文档里的 `materialThemeId`（$scope 兜底：本机偏好）拉主题并套用；
 * 2. **套用**：设置控制器 → 重建场景（墙 / 地面 / 墙体材质都吃主题）→ 重绘 UI；
 * 3. **入口**：打开全屏工作台，并把预览 / 保存 / 库变更回写到编辑器。
 *
 * 为什么主题 id 存两处：
 * - 文档字段（`materialThemeId`）是**分享口径**：别人打开你的仪表盘应看到同一套材质；
 * - 本机偏好（`ha-bridge:studio:material-theme`）是**绘制页兜底**：户型图编辑器没有
 *   对应组件属性，但用户希望「上次选的主题」还在。两者不一致时文档优先。
 */

import type { StudioAppRuntime } from '../app-runtime/contract'
import * as threeNamespace from '/static/vendor/three/0.187.0/three.module.min.js'
import { materialThemeController } from './material-theme'
import {
  fetchMaterialTheme,
  MATERIAL_THEMES_CHANGED_KEY,
  normalizeMaterialThemeId,
  notifyMaterialThemesChanged,
  readDrawingMaterialThemeId,
  writeDrawingMaterialThemeId,
  type MaterialThemeDocument,
} from './material-theme-source'
import { openMaterialThemeStudio } from './material-theme-studio'

/** 文档里是否带 `materialThemeId`（3D 组件属性或户型图草稿字段）。 */
function documentMaterialThemeId(runtime: StudioAppRuntime): string | null {
  const appCtx = runtime.appCtx as unknown as Record<string, unknown>
  const fromContext = normalizeMaterialThemeId((appCtx as any).materialThemeId)
  if (fromContext) return fromContext
  const project = appCtx.studioProject as Record<string, unknown> | null
  return normalizeMaterialThemeId(project?.materialThemeId)
}

function writeBackMaterialThemeId(runtime: StudioAppRuntime, themeId: string | null): void {
  const appCtx = runtime.appCtx as unknown as Record<string, unknown>
  if (appCtx.studioProject && typeof appCtx.studioProject === 'object') {
    const project = appCtx.studioProject as Record<string, unknown>
    if (themeId) project.materialThemeId = themeId
    else delete project.materialThemeId
    runtime.markDocumentDirty()
  }
  writeDrawingMaterialThemeId(themeId)
}

/** 套用一份主题（`null` = 只用基底风格），并重建场景。 */
export function applyEditorMaterialTheme(runtime: StudioAppRuntime, theme: MaterialThemeDocument | null): void {
  const controller = materialThemeController()
  if (!controller.setTheme(theme))
    return // 把当前主题 id 同步到运行上下文：`documentMaterialThemeId` 的第一分支读它，
    // 工作台重新打开 / 「当前主题」判定才不会各拿一份（组件属性 vs 项目字段）。
  ;(runtime.appCtx as unknown as Record<string, unknown>).materialThemeId = theme?.id ?? null
  // 预取主题贴图：重建期间纹理已在下载，首帧就不会先出现一片基色再突然长出木纹。
  void controller.preload(threeNamespace, theme).catch(() => {
    /* 预取失败不影响渲染：真实材质会各自重试并上报 3D-M01 */
  })
  runtime.rebuildFloorLayers()
  runtime.refreshSceneRender({ scene: true, shadows: false })
  runtime.refreshStudioUi()
  runtime.refreshStudioView()
}

/**
 * 跨标签页 / 同页广播的「主题库变了」监听：主题被别的窗口改过时，当前场景要重取一次。
 *
 * 只在恢复阶段绑定一次（`appCtx` 上打标记），事件里现取当前 id、重新 fetch 再套用；
 * `setTheme` 自带内容签名，内容没变时不会触发重建。
 */
function bindMaterialThemeChangeListener(runtime: StudioAppRuntime): void {
  const appCtx = runtime.appCtx as unknown as Record<string, unknown>
  if (appCtx.materialThemeChangeBound === true) return
  appCtx.materialThemeChangeBound = true
  const refresh = () => {
    const themeId = materialThemeController().current()?.id
    if (!themeId) return
    void fetchMaterialTheme(themeId)
      .then((theme) => {
        if (theme) applyEditorMaterialTheme(runtime, theme)
      })
      .catch(() => {
        /* 主题已删 / 网络问题：保持当前观感，并提示用户上次的主题仍在显示。 */
        runtime.showToast('材质主题更新失败，暂时显示上次的主题', 'error')
      })
  }
  globalThis.addEventListener?.('hb-material-themes-changed', refresh)
  globalThis.addEventListener?.('storage', (storageEvent) => {
    if (storageEvent.key === MATERIAL_THEMES_CHANGED_KEY) refresh()
  })
}

/** 从文档 / 本机偏好 / 预览查询串恢复主题；失败静默（主题是增强项，不能阻断打开户型图）。 */
export async function restoreEditorMaterialTheme(runtime: StudioAppRuntime): Promise<void> {
  bindMaterialThemeChangeListener(runtime)
  // 自动导图预览：父页面把主题放进查询串（首屏就选中，不必等一条消息）。
  const queryThemeId = normalizeMaterialThemeId(
    new URLSearchParams(globalThis.location?.search || '').get('material-theme'),
  )
  const themeId = queryThemeId || documentMaterialThemeId(runtime) || readDrawingMaterialThemeId()
  if (!themeId) return
  try {
    const theme = await fetchMaterialTheme(themeId)
    if (theme) applyEditorMaterialTheme(runtime, theme)
  } catch {
    // 网络/授权问题：保持基底风格。下一次保存或手动选主题时会重试。
  }
}

/** 打开全屏材质工作台（工具栏按钮的入口）。 */
export function openEditorMaterialThemeStudio(runtime: StudioAppRuntime): void {
  void openMaterialThemeStudio({
    sceneStyle: String(runtime.appCtx.sceneStyle || 'default'),
    materialThemeId: documentMaterialThemeId(runtime) || readDrawingMaterialThemeId(),
    // 预览直接挂编辑器自己的画布：所见即所得，不需要第二套渲染管线。
    mountPreview: (host) => mountEditorCanvas(runtime, host),
    resizePreview: (host) => resizePreviewToHost(runtime, host),
    resetCamera: () => resetEditorCamera(runtime),
    hasCourtyard: sceneHasCourtyard(runtime),
    onApply: (theme) => applyEditorMaterialTheme(runtime, theme),
    // 保存成功后把主题 id 写进文档（预览期间不写：取消要能原样恢复且不脏文档）。
    onSaved: (theme) => {
      writeBackMaterialThemeId(runtime, theme?.id ?? null)
      rememberEditorMaterialTheme(runtime, theme)
    },
    // 「清除当前主题」：只把文档里的引用去掉（主题本体留在库里），场景已由 `onApply(null)` 还原。
    onCleared: () => {
      writeBackMaterialThemeId(runtime, null)
    },
    onLibraryChange: () => {
      notifyMaterialThemesChanged()
      runtime.rebuildFloorLayers()
      runtime.refreshStudioUi()
    },
  })
}

/**
 * 把编辑器画布临时挂进 `host`，返回「放回原处」的清理函数。
 *
 * 与导出面板同一条链路（`threeRenderer.domElement`）：搬走前记下原父节点与相邻节点，
 * 关闭时插回原位 —— 只记父节点不够：编辑器视图可能在此期间被重建，
 * 记相邻节点能让顺序也复原。
 */
function mountEditorCanvas(runtime: StudioAppRuntime, host: HTMLElement): (() => void) | null {
  const renderer = runtime.appCtx.threeRenderer
  const canvas = renderer?.domElement as HTMLElement | null
  if (!canvas) return null
  const parent = canvas.parentElement
  const nextSibling = canvas.nextSibling
  // 画布搬走后编辑器视口会短暂变空；那个 ResizeObserver 会用 0 尺寸覆盖渲染器尺寸，
  // 于是预览只剩 1×1。搬走期间先断开，关掉时重新观察并恢复尺寸。
  const observer = runtime.appCtx.resizeObserverInstance
  const viewport = runtime.selectElement?.('#preview-3d') as HTMLElement | null
  try {
    observer?.disconnect?.()
  } catch {
    /* 旧浏览器没有 disconnect：下面 resizePreviewToHost 会覆盖尺寸 */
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
    // 画布刚插回编辑器，布局还没落定：这一帧量到的是旧尺寸（甚至 300×150 的默认值）。
    // 连算两帧再重绘，保证「关掉工作台后编辑器画面立刻恢复」。
    requestAnimationFrame(() => {
      runtime.resizeStudioRenderer?.()
      requestAnimationFrame(() => {
        runtime.resizeStudioRenderer?.()
        runtime.refreshSceneRender?.({ scene: true, shadows: false })
      })
    })
  }
}

/**
 * 按**预览宿主**的尺寸重算渲染器（不能复用 `resizeStudioRenderer`：它读 `#preview-3d`，
 * 画布已经不在那里了）。
 */
function resizePreviewToHost(runtime: StudioAppRuntime, host: HTMLElement): void {
  const renderer = runtime.appCtx.threeRenderer
  const camera = runtime.appCtx.threeCamera
  if (!renderer || !camera) return
  const width = Math.max(1, Math.round(host.clientWidth))
  const height = Math.max(1, Math.round(host.clientHeight))
  renderer.setSize(width, height, false)
  camera.userData.viewportAspect = width / height
  if (camera.isOrthographicCamera) {
    const frameSize = Number(camera.userData.frameSize) || 10
    if (typeof (runtime as any).applyOrthoFrame === 'function') {
      ;(runtime as any).applyOrthoFrame(frameSize, width / height)
    } else {
      camera.updateProjectionMatrix()
    }
  } else {
    camera.aspect = width / height
    camera.updateProjectionMatrix()
  }
  runtime.refreshSceneRender?.({ scene: true, shadows: false })
}

/** 重置预览机位：回到总览构图（与「重置视角」语义一致）。 */
function resetEditorCamera(runtime: StudioAppRuntime): void {
  const snapshot = runtime.captureOverviewCamera?.()
  if (snapshot && runtime.applyCameraState) {
    runtime.applyCameraState(snapshot, snapshot.viewportAspect)
    runtime.refreshSceneRender?.({ scene: true, shadows: false })
    return
  }
  runtime.requestSceneRebuild?.({ scope: 'all' })
}

/** 户型里是否有庭院对象（决定室外组的提示语）。 */
function sceneHasCourtyard(runtime: StudioAppRuntime): boolean {
  const items = runtime.appCtx.studioState?.items || []
  return items.some(
    (item: any) =>
      typeof item?.type === 'string' && (item.type.startsWith('courtyard-') || item.type.startsWith('garden-')),
  )
}

/** 保存后把「当前主题 id」写回文档（工作台保存成功时由调用方触发）。 */
function rememberEditorMaterialTheme(runtime: StudioAppRuntime, theme: MaterialThemeDocument | null): void {
  writeBackMaterialThemeId(runtime, theme?.id ?? null)
  applyEditorMaterialTheme(runtime, theme)
}
