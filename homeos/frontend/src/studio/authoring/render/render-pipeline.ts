import type { StudioAppRuntime } from '../app/runtime/contract'
import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'
import { adaptiveDeviceLightBudget, adaptiveLightRenderCost, clamp } from '../plan/geometry'
import { syncControlValue } from '../editor/controls'
import { finite } from '../loaders/normalization'
import type { SceneRefreshOptions } from '../app/app-types'
import { forceWebGLContextLoss } from '../../shared/util/webgl-dispose'
import { disposeStudioFonts } from '../app/boot/studio-boot'
import { releaseMetalEnvironmentTextures } from '../materials/metal-environment'
import { releaseMaterialThemeTextures } from '../materials/material-theme'
import { releaseSurfaceDetailTextures, releaseSurfaceStyleTextures } from '../materials/surface'
import { disposeOverlapAndPreview } from '../editor/overlap-and-preview'
import { cacheObjectTransforms } from '@/studio/bridge/scene/matrix-cache'

export function assessRenderBudget(runtime: StudioAppRuntime) {
  const activeLightEntries = runtime.collectActiveLightEntries(),
    rendererCanvas = runtime.appCtx.threeRenderer?.domElement,
    previewPixelCount =
      rendererCanvas?.width && rendererCanvas?.height
        ? rendererCanvas.width * rendererCanvas.height
        : Math.max(window.innerWidth * window.innerHeight * 0.32, 120000)
  // 与 `collectActiveLightEntries` 用同一个数组实例做键：一帧内 2–4 次调用只会真正算一次。过去每次都要 `map()` 出 N 个临时灯对象再喂给代价模型。
  if (renderBudgetCache.lights === activeLightEntries && renderBudgetCache.previewPixels === previewPixelCount)
    return renderBudgetCache.result
  const result = {
    count: activeLightEntries.length,
    cost: adaptiveLightRenderCost(
      activeLightEntries.map((lightEntry: any) => ({
        type: lightEntry.type,
        angle: lightEntry.lightAngle,
        brightness: lightEntry.lightBrightness,
        enabled: true,
      })),
    ),
    budget: adaptiveDeviceLightBudget({
      hardwareConcurrency: navigator.hardwareConcurrency,
      deviceMemory: navigator.deviceMemory,
      previewPixels: previewPixelCount,
    }),
  }
  renderBudgetCache.lights = activeLightEntries
  renderBudgetCache.previewPixels = previewPixelCount
  renderBudgetCache.result = result
  return result
}

/** `assessRenderBudget` 的单槽缓存（同一批灯对象 + 同一画布像素数即视为同一次评估）。 */
const renderBudgetCache: {
  lights: any[] | null
  previewPixels: number
  result: { count: number; cost: number; budget: number }
} = { lights: null, previewPixels: -1, result: { count: 0, cost: 0, budget: 0 } }

export function canRenderScene(runtime: StudioAppRuntime) {
  if (runtime.isEmbeddedStage)
    return (
      (runtime.appCtx.isAdaptiveRenderActive = true),
      (runtime.appCtx.hasAdaptiveRenderStarted = true),
      {
        count: 0,
        cost: 0,
        budget: 0,
      }
    )
  const renderBudget = runtime.assessRenderBudget(),
    adaptiveRenderActiveNow = runtime.appCtx.isAdaptiveRenderActive
  return (
    runtime.appCtx.hasAdaptiveRenderStarted
      ? runtime.appCtx.isAdaptiveRenderActive &&
        renderBudget.cost <
          Math.min(renderBudget.budget * 0.68, Math.max(runtime.appCtx.adaptiveRenderCostBudget * 0.55, 1)) &&
        ((runtime.appCtx.isAdaptiveRenderActive = false),
        (runtime.appCtx.adaptiveRenderCostBudget = 0),
        (runtime.appCtx.slowFrameStreak = 0))
      : (runtime.appCtx.hasAdaptiveRenderStarted = true),
    adaptiveRenderActiveNow &&
      !runtime.appCtx.isAdaptiveRenderActive &&
      ((runtime.appCtx.modelRevisionCounter += 1),
      (runtime.appCtx.isCacheReady = false),
      (runtime.appCtx.isFrameDirty = false),
      runtime.setFadeOverlay(false)),
    renderBudget
  )
}

export function applyAdaptiveQuality(runtime: StudioAppRuntime, frameAssessment: any) {
  runtime.appCtx.isAdaptiveRenderActive ||
    !frameAssessment?.sufficient ||
    ((runtime.appCtx.isAdaptiveRenderActive = true),
    (runtime.appCtx.hasAdaptiveRenderStarted = true),
    (runtime.appCtx.adaptiveRenderCostBudget = runtime.assessRenderBudget().cost),
    (runtime.appCtx.modelRevisionCounter += 1),
    (runtime.appCtx.isFrameDirty = true),
    runtime.requestStudioRender())
}

export function refreshFloorControls(runtime: StudioAppRuntime) {
  const hasMultipleFloors = (runtime.appCtx.studioProject?.floors.length || 0) > 1,
    isOverviewMode = runtime.getPreviewFloorMode() === 'all'
  runtime.floorCameraActionsElement.hidden = isOverviewMode
  runtime.overviewCameraActionsElement.hidden = !hasMultipleFloors || !isOverviewMode
  runtime.previewFloorGapControlElement.hidden = !hasMultipleFloors || !isOverviewMode
  syncControlValue(runtime.previewFloorGapInput, finite(runtime.appCtx.studioProject?.previewFloorGap, 3).toFixed(1))
  runtime.previewFloorUniformControlElement.hidden = !hasMultipleFloors || !isOverviewMode
  runtime.previewFloorUniformInput.checked = runtime.appCtx.studioProject?.uniformOverviewStack === true
  const hasSavedFloorView = !!runtime.appCtx.studioState.settings?.fixedCameraView,
    hasSavedOverviewView = !!runtime.appCtx.studioProject?.combinedFixedCameraView
  runtime.fixedCameraViewButton.disabled = !hasSavedFloorView
  runtime.fixedCameraViewButton.classList.toggle('has-saved-view', hasSavedFloorView)
  runtime.fixedOverviewViewButton.disabled = !hasSavedOverviewView
  runtime.fixedOverviewViewButton.classList.toggle('has-saved-view', hasSavedOverviewView)
  const hasSavedCameraView = isOverviewMode ? hasSavedOverviewView : hasSavedFloorView
  runtime.exportSaveViewButton.textContent = isOverviewMode ? '保存总览' : '保存视角'
  runtime.exportSaveViewButton.title = isOverviewMode
    ? '记录当前导图的全楼角度和投影方式'
    : '记录当前导图的角度、缩放和投影方式'
  runtime.selectElement('#export-use-fixed').textContent = isOverviewMode ? '恢复总览' : '恢复视角'
  runtime.selectElement('#export-use-fixed').title = isOverviewMode
    ? '恢复已保存的全楼总览视角'
    : '恢复当前楼层已保存的视角'
  runtime.selectElement('#export-use-fixed').disabled = !!runtime.appCtx.isInteractionLocked || !hasSavedCameraView
  runtime.selectElement('#export-use-fixed').classList.toggle('has-saved-view', hasSavedCameraView)
}

export function resizeStudioRenderer(
  runtime: StudioAppRuntime,
  { preserveCanvasSize: shouldPreserveCanvasSize = false } = {},
) {
  if (!runtime.appCtx.threeRenderer) return
  if (runtime.appCtx.pendingRuntimeSettings) {
    runtime.resizeRenderCanvas()
    return
  }
  const previewStageElement = runtime.selectElement('#preview-3d'),
    size = runtime.isEmbeddedStage ? runtime.appCtx.threeRenderer.getSize(new THREE.Vector2()) : null,
    viewportWidth = Math.max(shouldPreserveCanvasSize && size ? size.x : previewStageElement.clientWidth, 1),
    viewportHeight = Math.max(shouldPreserveCanvasSize && size ? size.y : previewStageElement.clientHeight, 1),
    isViewportSizeUnchanged = size?.x === viewportWidth && size?.y === viewportHeight,
    projectionElementsSnapshot = runtime.isEmbeddedStage
      ? embedProjectionScratch.set(runtime.appCtx.threeCamera.projectionMatrix.elements)
      : null
  isViewportSizeUnchanged ||
    (runtime.appCtx.isRenderSuppressed && (runtime.appCtx.diagnosticCanvasResizesDuringInteraction += 1),
    runtime.appCtx.threeRenderer.setSize(viewportWidth, viewportHeight, false))
  runtime.appCtx.threeCamera.userData.viewportAspect = viewportWidth / viewportHeight
  runtime.appCtx.threeCamera.isOrthographicCamera
    ? runtime.applyOrthoFrame(
        runtime.appCtx.threeCamera.userData.frameSize || 10,
        runtime.appCtx.threeCamera.userData.viewportAspect,
      )
    : ((runtime.appCtx.threeCamera.aspect = runtime.appCtx.threeCamera.userData.viewportAspect),
      runtime.applyCameraFocalLength())
  ;(!isViewportSizeUnchanged ||
    !projectionElementsSnapshot ||
    !projectionMatrixEquals(projectionElementsSnapshot, runtime.appCtx.threeCamera.projectionMatrix.elements)) &&
    runtime.refreshSceneRender()
}

/** 嵌入式舞台的投影矩阵快照缓冲（16 个元素，复用）。 */
const embedProjectionScratch = new Float32Array(16)

/** 逐元素比较投影矩阵（3x3/4x4 都是 16 元素，浮点噪声容忍与 three 内部一致）。 */
function projectionMatrixEquals(left: Float32Array, right: ArrayLike<number>) {
  for (let elementIndex = 0; elementIndex < 16; elementIndex++) {
    const leftValue = left[elementIndex],
      rightValue = right[elementIndex]
    if (leftValue === rightValue) continue
    if (
      Number.isFinite(leftValue) &&
      Number.isFinite(rightValue) &&
      Math.abs(leftValue - rightValue) <= 16 * Number.EPSILON * Math.max(1, Math.abs(leftValue), Math.abs(rightValue))
    )
      continue
    return false
  }
  return true
}

export function stateViewportAspectGetCanvasSize(runtime: StudioAppRuntime) {
  return {
    width: Math.round(clamp(finite(runtime.exportWidthInput.value, runtime.defaultExportWidth), 320, 4096)),
    height: Math.round(clamp(finite(runtime.exportHeightInput.value, runtime.defaultExportHeight), 320, 4096)),
  }
}

export function refreshCanvasSizeUi(runtime: StudioAppRuntime) {
  const { width: exportWidth, height: exportHeight } = runtime.stateViewportAspectGetCanvasSize()
  runtime.exportResolutionLabelElement.textContent = exportWidth + ' × ' + exportHeight + ' px'
  const greatestCommonDivisor = ((gcdLeft, gcdRight) => {
      for (; gcdRight; ) [gcdLeft, gcdRight] = [gcdRight, gcdLeft % gcdRight]
      return gcdLeft
    })(exportWidth, exportHeight),
    ratioWidth = exportWidth / greatestCommonDivisor,
    ratioHeight = exportHeight / greatestCommonDivisor
  runtime.exportAspectLabelElement.textContent =
    ratioWidth <= 32 && ratioHeight <= 32
      ? ratioWidth + ' : ' + ratioHeight
      : (exportWidth / exportHeight).toFixed(2) + ' : 1'
  runtime.exportPreviewFrameElement.style.setProperty('--export-aspect', String(exportWidth / exportHeight))
}

export function resolvePixelRatio(runtime: StudioAppRuntime, isExportMode = false) {
  const devicePixelRatioValue = window.devicePixelRatio || 1
  if (!runtime.isAutoDiagramEmbed || !runtime.exportPreviewStageElement) return devicePixelRatioValue
  const { width: hostCanvasWidth, height: hostCanvasHeight } = runtime.stateViewportAspectGetCanvasSize(),
    hostClientWidth = Math.max(runtime.exportPreviewStageElement.clientWidth, 1),
    hostClientHeight = Math.max(runtime.exportPreviewStageElement.clientHeight, 1),
    cappedPixelRatio = Math.max(
      devicePixelRatioValue,
      hostCanvasWidth / hostClientWidth,
      hostCanvasHeight / hostClientHeight,
      1.5,
    )
  return Math.min(cappedPixelRatio, isExportMode ? 2 : 4)
}

export function resizeRenderCanvas(runtime: StudioAppRuntime) {
  if (
    !runtime.appCtx.pendingRuntimeSettings ||
    runtime.appCtx.isInteractionLocked ||
    !runtime.appCtx.threeRenderer ||
    !runtime.appCtx.threeCamera
  )
    return
  const { width: aspectCanvasWidth, height: aspectCanvasHeight } = runtime.stateViewportAspectGetCanvasSize(),
    canvasAspect = aspectCanvasWidth / aspectCanvasHeight,
    canvasClientWidth = Math.max(runtime.exportPreviewStageElement.clientWidth, 1),
    canvasClientHeight = Math.max(runtime.exportPreviewStageElement.clientHeight, 1),
    previewPixelRatio = runtime.isAutoDiagramEmbed
      ? runtime.resolvePixelRatio(false)
      : Math.min(window.devicePixelRatio || 1, 2)
  runtime.appCtx.threeRenderer.setPixelRatio(previewPixelRatio)
  runtime.appCtx.threeRenderer.setSize(canvasClientWidth, canvasClientHeight, false)
  runtime.appCtx.threeCamera.userData.viewportAspect = canvasAspect
  runtime.appCtx.threeCamera.isOrthographicCamera
    ? runtime.applyOrthoFrame(
        runtime.appCtx.threeCamera.userData.frameSize || 10,
        canvasAspect,
        runtime.appCtx.threeCamera,
      )
    : ((runtime.appCtx.threeCamera.aspect = canvasAspect), runtime.applyCameraFocalLength())
  runtime.appCtx.orbitControls.update()
  runtime.refreshSceneRender()
}

export function syncCanvasSizeInputs(runtime: StudioAppRuntime) {
  runtime.refreshCanvasSizeUi()
  requestAnimationFrame(() => requestAnimationFrame(runtime.resizeRenderCanvas))
}

export function handleCanvasSizeInput(runtime: StudioAppRuntime, dimensionName: any, shouldCommitSize = false) {
  const inputDimensionValue = Number(
    (dimensionName === 'width' ? runtime.exportWidthInput : runtime.exportHeightInput).value,
  )
  if (!Number.isFinite(inputDimensionValue) || inputDimensionValue <= 0) return
  let nextCanvasWidth = dimensionName === 'width' ? inputDimensionValue : Number(runtime.exportWidthInput.value),
    nextCanvasHeight = dimensionName === 'height' ? inputDimensionValue : Number(runtime.exportHeightInput.value)
  nextCanvasWidth =
    Number.isFinite(nextCanvasWidth) && nextCanvasWidth > 0 ? nextCanvasWidth : runtime.defaultExportWidth
  nextCanvasHeight =
    Number.isFinite(nextCanvasHeight) && nextCanvasHeight > 0 ? nextCanvasHeight : runtime.defaultExportHeight
  runtime.exportLockRatioInput.checked &&
    (dimensionName === 'width'
      ? shouldCommitSize
        ? ((nextCanvasWidth = clamp(nextCanvasWidth, 320, 4096)),
          (nextCanvasHeight = Math.round(nextCanvasWidth / runtime.appCtx.exportAspectRatio)),
          nextCanvasHeight < 320 &&
            ((nextCanvasHeight = 320),
            (nextCanvasWidth = Math.round(nextCanvasHeight * runtime.appCtx.exportAspectRatio))),
          nextCanvasHeight > 4096 &&
            ((nextCanvasHeight = 4096),
            (nextCanvasWidth = Math.round(nextCanvasHeight * runtime.appCtx.exportAspectRatio))))
        : (nextCanvasHeight = Math.round(clamp(nextCanvasWidth / runtime.appCtx.exportAspectRatio, 320, 4096)))
      : shouldCommitSize
        ? ((nextCanvasHeight = clamp(nextCanvasHeight, 320, 4096)),
          (nextCanvasWidth = Math.round(nextCanvasHeight * runtime.appCtx.exportAspectRatio)),
          nextCanvasWidth < 320 &&
            ((nextCanvasWidth = 320),
            (nextCanvasHeight = Math.round(nextCanvasWidth / runtime.appCtx.exportAspectRatio))),
          nextCanvasWidth > 4096 &&
            ((nextCanvasWidth = 4096),
            (nextCanvasHeight = Math.round(nextCanvasWidth / runtime.appCtx.exportAspectRatio))))
        : (nextCanvasWidth = Math.round(clamp(nextCanvasHeight * runtime.appCtx.exportAspectRatio, 320, 4096))))
  shouldCommitSize
    ? ((nextCanvasWidth = Math.round(clamp(nextCanvasWidth, 320, 4096))),
      (nextCanvasHeight = Math.round(clamp(nextCanvasHeight, 320, 4096))),
      (runtime.exportWidthInput.value = String(nextCanvasWidth)),
      (runtime.exportHeightInput.value = String(nextCanvasHeight)))
    : runtime.exportLockRatioInput.checked &&
      (dimensionName === 'width'
        ? (runtime.exportHeightInput.value = String(nextCanvasHeight))
        : (runtime.exportWidthInput.value = String(nextCanvasWidth)))
  runtime.syncCanvasSizeInputs()
}

/** studio 引导期的资源释放（从 `studio-app/boot` 的 teardown 闭包里拆出）。这里只有「对已经建好的句柄做释放」和「清掉挂在 document / window 上的残留」两类动作，不持有任何引导期状态 —— 于是可以从那个 4000 行的宿主函数里独立出来。 */

type DisposableLike = { dispose?: () => void }
type RendererLike = DisposableLike & { forceContextLoss?: () => void }

/** teardown 需要回收的 three.js 句柄（`appCtx` 的子集）。 */
type StudioRendererHandles = {
  orbitControls?: DisposableLike | null
  contextResources?: DisposableLike | null
  threeRenderer?: RendererLike | null
  threeScene?: unknown
  threeCamera?: unknown
  sceneRootNode?: unknown
}

/** 按依赖顺序释放渲染器相关资源。`contextResources` 必须在 `threeRenderer.dispose()` 之前：它还原 EventDispatcher 补丁并清空登记表，晚于 renderer 释放就再也拿不到那些对象了。 */
export function releaseStudioRenderer(appCtx: StudioRendererHandles): void {
  try {
    appCtx.orbitControls?.dispose?.()
  } catch {
    /* 清理期失败无需处理：资源可能已释放 / 上下文已丢失，继续走后续清理 */
  }
  try {
    appCtx.contextResources?.dispose?.()
  } catch {
    /* 清理期失败无需处理：资源可能已释放 / 上下文已丢失，继续走后续清理 */
  }
  appCtx.contextResources = null
  try {
    // 模块级共享纹理跨实例存活，必须趁渲染器还在时释放，否则它们的 dispose 监听留住旧渲染器与画布。
    releaseMetalEnvironmentTextures()
    releaseSurfaceDetailTextures()
    releaseSurfaceStyleTextures()
    releaseMaterialThemeTextures()
  } catch {
    /* 清理期失败无需处理：资源可能已释放 / 上下文已丢失，继续走后续清理 */
  }
  try {
    appCtx.threeRenderer?.dispose?.()
  } catch {
    /* 清理期失败无需处理：资源可能已释放 / 上下文已丢失，继续走后续清理 */
  }
  forceWebGLContextLoss(appCtx.threeRenderer)
  appCtx.threeRenderer = null
  appCtx.threeScene = null
  appCtx.threeCamera = null
  appCtx.orbitControls = null
  appCtx.sceneRootNode = null
}

/** studio 实例级资源：`StudioAppRuntime` 上能取到的四张「按规格共享」缓存。 */
type StudioSharedCaches = {
  geometryCacheByKey?: Map<unknown, unknown> | null
  floorGroupCacheByKey?: Map<unknown, unknown> | null
  textureCacheByKey?: Map<unknown, unknown> | null
  materialCacheByKey?: Map<unknown, unknown> | null
}

/** 地毯缓存条目：一份 base 几何 + 一份 inset 面（运行时是裸 three 对象，这里只关心 dispose）。 */
type RugGeometryRecord = { base?: DisposableLike; inset?: DisposableLike }

/** 释放「只挂在 pagehide 上、SPA 路由切换永远等不到」的实例级资源。按规格共享的架构几何 / 材质：`disposeObjectTree` 刻意跳过带 `shared` 标记的资源，所以必须在这里单独收尾（`textureCacheByKey` 里放的是材质，不是纹理，历史命名）。 */
/** 释放按规格共享的架构几何（含地毯的 base / inset 两份）。 */
function disposeSharedGeometries(caches?: StudioSharedCaches): void {
  const geometrySet = new Set<DisposableLike>()
  for (const sharedGeometry of caches?.geometryCacheByKey?.values() ?? [])
    if (sharedGeometry) geometrySet.add(sharedGeometry as DisposableLike)
  for (const rugEntry of caches?.floorGroupCacheByKey?.values() ?? []) {
    const rugRecord = rugEntry as RugGeometryRecord | null
    if (rugRecord?.base) geometrySet.add(rugRecord.base)
    if (rugRecord?.inset) geometrySet.add(rugRecord.inset)
  }
  for (const sharedGeometry of geometrySet) sharedGeometry.dispose?.()
  caches?.geometryCacheByKey?.clear()
  caches?.floorGroupCacheByKey?.clear()
}

/** 释放按规格共享的材质（`textureCacheByKey` 里放的也是材质，历史命名）。 */
function disposeSharedMaterials(caches?: StudioSharedCaches): void {
  const materialSet = new Set<DisposableLike>()
  for (const cachedMaterial of caches?.textureCacheByKey?.values() ?? [])
    if (cachedMaterial) materialSet.add(cachedMaterial as DisposableLike)
  for (const cachedMaterial of caches?.materialCacheByKey?.values() ?? [])
    if (cachedMaterial) materialSet.add(cachedMaterial as DisposableLike)
  for (const sharedMaterial of materialSet) sharedMaterial.dispose?.()
  caches?.textureCacheByKey?.clear()
  caches?.materialCacheByKey?.clear()
}

export function releaseStudioOwnedResources(
  runtime: unknown,
  externalModelRegistry?: DisposableLike | null,
  caches?: StudioSharedCaches,
): void {
  try {
    disposeOverlapAndPreview(runtime as never)
  } catch {
    /* 清理期失败无需处理：资源可能已释放 / 上下文已丢失，继续走后续清理 */
  }
  try {
    externalModelRegistry?.dispose?.()
  } catch {
    /* 清理期失败无需处理：资源可能已释放 / 上下文已丢失，继续走后续清理 */
  }
  disposeSharedGeometries(caches)
  disposeSharedMaterials(caches)
}

/** 引导期写在 DOM 上的诊断标记：嵌入式 stage 的 body 类、dataset 键与 window 内部契约。 */
export function clearStudioDocumentResidue(): void {
  disposeStudioFonts()
  document.body.classList.remove('auto-diagram-embedded')
  document.documentElement.classList.remove('list-drag-active')
  const documentDataset = document.documentElement.dataset
  for (const datasetKey of [
    'lightRenderCache',
    'renderStatsTest',
    'performanceDiagnostics',
    'modelExportReady',
    'modelExportError',
    'materialTestStage',
    'materialTestStats',
    'materialTestReady',
    'materialTestError',
    'instanceTestStats',
    'instanceTestReady',
    'instanceTestError',
    'effectCacheStats',
    'interactionBatchStats',
    'shadowReceiverTrial',
    // 灯光路径的诊断标记：舞台/编辑器模式、「已退回原生逐灯」的结论、锥体参数就地同步计数。
    'stageLightingMode',
    'lightingFallback',
    'lightShapeSync',
  ]) {
    delete documentDataset[datasetKey]
  }
  // 挂在 window 上的内部契约（`__homeosStudioModuleVersion` 是模块求值期写入的版本标记，不随本次引导产生，因此这里不动它）。
  const windowContract = window as unknown as Record<string, unknown>
  delete windowContract.__homeosWallRuntimeProfile
  delete windowContract.__homeosDeferExternalModel
  delete windowContract.__homeosReleasingDeferredModels
  delete windowContract.__homeosExportFurnitureJson
  delete windowContract.externalModelLoadsDeferred
}

export function refreshSceneRender(runtime: StudioAppRuntime, refreshOptions: SceneRefreshOptions = {}) {
  // 场景/材质/阴影有变化时先作废静态帧缓存，下一次渲染会重新捕获。
  runtime.effectCache?.invalidate()
  if (
    (runtime.isEmbeddedStage &&
      (refreshOptions.scene === true || refreshOptions.shadows === true) &&
      runtime.appCtx.sceneRevisionCount++,
    (runtime.appCtx.isLightCacheReady = true),
    (runtime.appCtx.isLightCachePending = false),
    runtime.appCtx.lightingScheduler?.wake(),
    runtime.isEmbeddedStage &&
      (refreshOptions.scene === true || refreshOptions.shadows === true) &&
      cacheObjectTransforms(runtime.appCtx.threeScene, THREE.Object3D),
    refreshOptions.shadows === true &&
      runtime.appCtx.threeScene?.traverse((shadowLightObject: any) => {
        shadowLightObject.isLight &&
          shadowLightObject.castShadow &&
          shadowLightObject.shadow &&
          (shadowLightObject.shadow.needsUpdate = true)
      }),
    !runtime.appCtx.isLightOverrideOn)
  ) {
    if (
      refreshOptions.preserveLightCache === true &&
      runtime.areLightsEnabled() &&
      !runtime.appCtx.pendingRuntimeSettings
    ) {
      !runtime.appCtx.isCacheReady && !runtime.appCtx.isCapturingLights && runtime.scheduleStudioRender()
      return
    }
    runtime.areLightsEnabled() && !runtime.appCtx.pendingRuntimeSettings
      ? ((runtime.appCtx.modelRevisionCounter += 1),
        (runtime.appCtx.isFrameDirty = true),
        (runtime.isEmbeddedStage || refreshOptions.scene === true || !runtime.appCtx.isCacheReady) &&
          runtime.setFadeOverlay(false),
        runtime.scheduleStudioRender(),
        runtime.requestStudioRender())
      : (window.clearTimeout(runtime.appCtx.renderCommitTimeoutId),
        (runtime.appCtx.renderCommitTimeoutId = null),
        (runtime.appCtx.isCacheReady = false),
        (runtime.appCtx.isFrameDirty = false),
        runtime.setFadeOverlay(false))
  }
}

export function disposeShadowAtlas(runtime: StudioAppRuntime) {
  window.clearTimeout(runtime.appCtx.shadowPrepareTimeoutId)
  runtime.appCtx.shadowPrepareTimeoutId = null
  runtime.appCtx.isShadowPreparing = runtime.appCtx.isShadowFrozen = false
  runtime.appCtx.shadowAtlasCanvas?.clear()
}

export function prepareShadowAtlas(runtime: StudioAppRuntime) {
  if (
    !runtime.appCtx.shadowAtlasCanvas ||
    runtime.appCtx.shadowPrepareTimeoutId !== null ||
    runtime.appCtx.isRenderSuppressed ||
    runtime.appCtx.isShadowPreparing ||
    document.hidden ||
    !runtime.appCtx.isHighDetailQuality ||
    runtime.appCtx.isExternalModelPending
  )
    return
  const motionPixelRatio = runtime.computeRenderPixelRatio(true)
  // 运动档与静置档同像素比时也按该比例准备一次（之后 matches 恒为真），避免交互起停反复 setSize；
  // 不再为 1.5× 降档单独准备缓冲，从而消除 2.0 ↔ 1.5 的阴影图集重分配。
  runtime.appCtx.shadowAtlasCanvas.matches(motionPixelRatio) ||
    (runtime.appCtx.shadowPrepareTimeoutId = window.setTimeout(() => {
      runtime.appCtx.shadowPrepareTimeoutId = null
      !runtime.appCtx.isRenderSuppressed &&
        !runtime.appCtx.isShadowPreparing &&
        !document.hidden &&
        runtime.appCtx.isHighDetailQuality &&
        runtime.appCtx.shadowAtlasCanvas.prepare(runtime.computeRenderPixelRatio(true))
    }, 250))
}
