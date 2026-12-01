/**
 * 渲染主循环：帧驱动、生命周期、空闲降质、反射探针、统计发布、灯光淡入淡出。
 * 这些环节共享同一份帧状态与同一处 rAF 调度，拆开后每加一个环节都要改 6 个文件。
 */

import { type StudioAppRuntime } from '../app-runtime/runtime'
import { urlFlag, isPerformanceDiagnostics as hasPerformanceDiagnosticsFlag } from '../render-kit/url-flags'
import { forgiveStudioGpuIncident, invalidateStudioCompatDecisionCache, recordStudioGpuIncident } from '../gpu-compat'
import { applyTreeTextureAnisotropy, isLegacyTextureQuality, textureAnisotropyFor } from '../render-kit/texture-quality'
import { resolveReflectionResolution, resolveTextureAnisotropy, interactionResourcePolicy } from '../resource-policy'
import { type StudioAppContext } from '../app-context'
import { clamp as clamp2 } from '../plan/geometry'
import {
  finite as finite2,
  DEFAULT_BASE_LIGHTING as DEFAULT_BASE_LIGHTING2,
  normalizeBaseLighting as normalizeBaseLighting2,
} from '../loaders/studio-normalization'
import { trimRetainedFloors as trimRetainedFloors2 } from '../scene-parts/floor/studio-floor-cache-budget'
import { normalizeSceneStyle } from '../../app/shared/scene-styles'
import { sceneModelOrigin as sceneModelOrigin2 } from '../plan/courtyard-geometry'
import { createInteractionBatches as createInteractionBatches2 } from '../interaction-batches'
import { stageStartup as stageStartup2 } from '../stage-startup'
import { createStartupPresentation as createStartupPresentation2 } from '../scene-parts/studio-startup-presentation'
import {
  MAX_CAMERA_POLAR_ANGLE as MAX_CAMERA_POLAR_ANGLE2,
  CAMERA_ZOOM_MAX,
  ORBIT_MAX_ZOOM,
  ORBIT_MIN_ZOOM,
  clampCameraFocalLength,
  clampCameraZoom,
  constrainCameraPosition as constrainCameraPosition2,
  constrainCameraPose as constrainCameraPose2,
} from '../scene-parts/studio-camera-constraints'
import { createReflectionPasses as createReflectionPasses2 } from '../reflection/studio-reflection-passes'
import { createReflectionDetail as createReflectionDetail2 } from '../reflection/studio-reflection-detail'
import { createOverviewDetail as createOverviewDetail2 } from '../scene-parts/overview/studio-overview-detail'
import { overviewFloorId as overviewFloorId2 } from '../scene-parts/overview/studio-overview-stack'
import { createFloorTransition as createFloorTransition2 } from '../scene-parts/floor/studio-floor-transition'
import { createGroundReflections as createGroundReflections2 } from '../reflection/studio-ground-reflections'
import { createMotionPresentation as createMotionPresentation2 } from '../scene-parts/studio-motion-presentation'
import { transformSceneCamera as transformSceneCamera2 } from '@app/bridge/scene/scene-frame'
import { normalizeGroundReflection as normalizeGroundReflection2 } from '@app/bridge/scene/reflection-settings'
import { sceneUpdatePlan as sceneUpdatePlan2, sceneSyncFailureMessage } from '@app/bridge/scene/scene-update'
import { createDemandFrameLoop as createDemandFrameLoop2 } from '@app/bridge/scene/frame-loop'
import { withRequestTimeout as withRequestTimeout2 } from '../../app/shared/util/request-timeout'
import * as ns2 from '/static/vendor/three/0.187.0/three.module.min.js'
import {
  createLightTransition as createLightTransition2,
  sampleLightTransition as sampleLightTransition2,
  lightTransitionDurationMs as lightTransitionDurationMs2,
  mapLightEffectState as mapLightEffectState2,
  lightEffectColorHex as lightEffectColorHex2,
} from '../../app/bridge/light-motion'
import { lightBrightnessResponse } from '../lights/studio-app-light-data'
import { syncStripFixture } from '../lights/strip-light'
import { lampItemTypeSet } from '../items/item-catalog'
import { type LightEffectOptions, type CameraInteractionOptions } from '../app-types'
import { composeItemKey } from '../ui/studio-app-helpers'
import { normalizeStudioDocument } from '../scene-parts/payload/studio-document-payload'
import { mergeFloors } from '@/studio/authoring/store/scene-sync-controller'
import { createStudioRenderContext } from '../render-context'
import { computeDownlightRange } from '../scene-geometry'

/** 上下文丢失后等浏览器自己恢复的窗口；超过它基本可以认定 GPU 进程没能重建（Edge 会退化到 --use-gl=disabled）。 */
const CONTEXT_LOST_RECOVERY_TIMEOUT_MS = 8000
const CONTEXT_LOST_HINT_TEXT = '3D 图形上下文丢失，正在自动恢复…'
const CONTEXT_LOST_FATAL_TEXT = '3D 图形上下文已丢失且未能自动恢复，请刷新页面重试。'
/** `#webgl-message` 节点缺失（或文案被清空）时的兜底：恢复后别把提示留成空白。 */
const CONTEXT_LOST_FALLBACK_TEXT = '当前浏览器无法创建 3D 画面。'

function createContextLostHint(runtime: StudioAppRuntime, ownerDocument: Document) {
  let recoveryTimer: number | null = null
  let isShown = false
  // 初始化失败的兜底文案也写在这个节点上（见 createStudioRenderer 的 catch）；
  // 恢复后要还回去，不能留空 —— 否则下次真失败时用户看到的是一块空白提示。
  const defaultText = ownerDocument.getElementById('webgl-message')?.textContent?.trim() || CONTEXT_LOST_FALLBACK_TEXT
  const clearRecoveryTimer = () => {
    if (recoveryTimer !== null) window.clearTimeout(recoveryTimer)
    recoveryTimer = null
  }
  const paint = (text: string) => {
    const messageElement = ownerDocument.getElementById('webgl-message') as HTMLElement | null
    if (!messageElement) return false
    messageElement.hidden = false
    messageElement.textContent = text
    isShown = true
    return true
  }
  return {
    show() {
      if (runtime.isEmbeddedStage) return
      clearRecoveryTimer()
      if (!paint(CONTEXT_LOST_HINT_TEXT)) return
      recoveryTimer = window.setTimeout(() => {
        recoveryTimer = null
        paint(CONTEXT_LOST_FATAL_TEXT)
      }, CONTEXT_LOST_RECOVERY_TIMEOUT_MS)
    },
    hide() {
      clearRecoveryTimer()
      if (!isShown) return
      isShown = false
      const messageElement = ownerDocument.getElementById('webgl-message') as HTMLElement | null
      if (!messageElement) return
      messageElement.hidden = true
      messageElement.textContent = defaultText
    },
    dispose() {
      clearRecoveryTimer()
    },
  }
}

export function renderStudioFrame(runtime: StudioAppRuntime) {
  ;(runtime.appCtx.isLightCacheReady = true),
    (runtime.appCtx.isLightCachePending = false),
    runtime.appCtx.lightingScheduler?.wake()
}

export function bindFrameDriver(runtime: StudioAppRuntime, frameCallback: any) {
  const domElement3 = runtime.appCtx.threeRenderer.domElement,
    contextLostHint = createContextLostHint(runtime, domElement3.ownerDocument),
    handleRendererLost = (rendererLostEvent: any) => {
      rendererLostEvent.preventDefault(),
        // 上下文丢失是 GPU 进程出问题最直接的信号：记一条带时间的故障，连续出现会在
        // 下一次引导自动切到兼容模式（见 studio-gpu-compat.ts）。
        recordStudioGpuIncident('context-lost'),
        !runtime.appCtx.isDisposed &&
          ((runtime.appCtx.isDisposed = true),
          runtime.emitRuntimeDiagnostic('gpu-lost'),
          contextLostHint.show(),
          // 先就地 dispose 渲染期登记的 GPU 资源再清缓存，否则上下文丢失后它们悬空占显存。
          runtime.appCtx.contextResources?.releaseLostContext(),
          runtime.appCtx.lightingScheduler?.setAvailable(false),
          (runtime.appCtx.modelRevisionCounter += 1),
          (runtime.appCtx.isFrameDirty = true),
          window.clearTimeout(runtime.appCtx.renderCommitTimeoutId),
          (runtime.appCtx.renderCommitTimeoutId = null),
          runtime.appCtx.activeLongTask?.cancel(),
          runtime.disposeShadowAtlas(),
          runtime.appCtx.compiledShaderCache?.clear(),
          runtime.effectCache?.resetContext(),
          runtime.previewResources?.release(),
          window.clearTimeout(runtime.appCtx.precompileDebounceId),
          (runtime.appCtx.precompileDebounceId = null),
          window.clearTimeout(runtime.appCtx.precompileTimeoutId),
          (runtime.appCtx.precompileTimeoutId = null),
          (runtime.appCtx.isEnvironmentLoading = true),
          runtime.appCtx.lightPrecompileController?.setContextLost(true))
    },
    handleRendererRestored = () => {
      // 上下文回来了 = 这次不是致命崩溃：撤销刚记下的那条丢失事件，
      // 别让「睡眠唤醒 / 显示器切换」这种瞬时复位累积成崩溃循环（见 studio-gpu-compat.ts）。
      forgiveStudioGpuIncident('context-lost'),
        runtime.appCtx.isDisposed &&
          ((runtime.appCtx.isDisposed = false),
          runtime.emitRuntimeDiagnostic('gpu-restored'),
          contextLostHint.hide(),
          runtime.disposeShadowAtlas(),
          runtime.appCtx.compiledShaderCache?.clear(),
          runtime.effectCache?.resetContext(),
          runtime.previewResources?.release(),
          (runtime.appCtx.isCacheReady = false),
          (runtime.appCtx.isFrameDirty = true),
          runtime.setFadeOverlay(false),
          runtime.appCtx.contactShadowController?.invalidateContext(),
          runtime.appCtx.rendererLossHandler?.invalidateContext(),
          runtime.appCtx.threeScene?.traverse((traversedLight: any) => {
            traversedLight.isLight &&
              traversedLight.castShadow &&
              traversedLight.shadow &&
              (traversedLight.shadow.needsUpdate = true)
          }),
          (runtime.appCtx.currentPrecompileSignature = ''),
          runtime.precompiledMaterialKeySet.clear(),
          runtime.renderStudioFrame(),
          frameCallback(),
          runtime.needsMotionPresentation() && runtime.scheduleLightPrecompile())
    }
  return (
    domElement3.addEventListener('webglcontextlost', handleRendererLost),
    domElement3.addEventListener('webglcontextrestored', handleRendererRestored),
    () => {
      contextLostHint.dispose(),
        domElement3.removeEventListener('webglcontextlost', handleRendererLost),
        domElement3.removeEventListener('webglcontextrestored', handleRendererRestored)
    }
  )
}

export function setFadeOverlay(runtime: StudioAppRuntime, isOverlayVisible: any) {
  ;(runtime.previewLightCacheCanvasElement.hidden = !isOverlayVisible),
    runtime.isEmbeddedStage &&
      runtime.appCtx.threeRenderer &&
      (runtime.appCtx.threeRenderer.domElement.style.opacity = isOverlayVisible ? '0' : '1')
}

export function hasPendingSceneWork(runtime: StudioAppRuntime) {
  const modelLoadState = runtime.externalModelRegistry.modelLoadState()
  return (
    (modelLoadState.pending ?? modelLoadState.active + modelLoadState.queued) > 0 ||
    runtime.appCtx.isModelLoadPending ||
    runtime.appCtx.replacementFrameCount > 0 ||
    runtime.appCtx.modelLoadTimeoutId !== null ||
    runtime.appCtx.isPrecompileBlocked
  )
}

export function canBuildScene(runtime: StudioAppRuntime) {
  return !(runtime.isEmbeddedStage && runtime.appCtx.isExternalModelPending) && !runtime.hasPendingSceneWork()
}

export function drawToActiveSurface(
  runtime: StudioAppRuntime,
  drawingTargetCanvas: any,
  drawingSourceImage: any,
  isCancelled: any,
) {
  runtime.appCtx.activeLongTask?.cancel()
  const studioOrbitControls = runtime.appCtx.orbitControls,
    renderTaskOptions = {
      cancelled: false,
      frame: null as any,
      timer: null as any,
      idle: null as any,
      cancel: null as any,
    },
    isRenderTaskActive = () => !renderTaskOptions.cancelled && isCancelled(),
    cancelRenderTask = () => {
      ;(renderTaskOptions.cancelled = true),
        renderTaskOptions.frame !== null && window.cancelAnimationFrame(renderTaskOptions.frame),
        renderTaskOptions.timer !== null && window.clearTimeout(renderTaskOptions.timer),
        renderTaskOptions.idle !== null && window.cancelIdleCallback?.(renderTaskOptions.idle),
        (renderTaskOptions.frame = renderTaskOptions.timer = renderTaskOptions.idle = null),
        window.removeEventListener('pagehide', cancelRenderTask),
        window.removeEventListener('pointerdown', cancelRenderTask, true),
        window.removeEventListener('wheel', cancelRenderTask, true),
        studioOrbitControls?.removeEventListener('start', cancelRenderTask),
        studioOrbitControls?.removeEventListener('change', cancelRenderTask),
        drawingSourceImage && ((drawingSourceImage.width = drawingSourceImage.height = 0), (drawingSourceImage = null)),
        runtime.appCtx.activeLongTask === renderTaskOptions && (runtime.appCtx.activeLongTask = null)
    }
  ;(renderTaskOptions.cancel = cancelRenderTask), (runtime.appCtx.activeLongTask = renderTaskOptions)
  const handleRenderTaskError = (renderError: any) =>
      window.HomeOSLog?.error!(renderError, {
        phase: 'interaction3d-cache-write',
      })!,
    handleRenderTaskIdle = () => {
      ;(renderTaskOptions.idle = null),
        Promise.resolve()
          .then(() => {
            if (isRenderTaskActive())
              return runtime.renderCacheWriter?.write(drawingTargetCanvas, drawingSourceImage, isRenderTaskActive)
          })
          .catch(handleRenderTaskError)
          .finally(cancelRenderTask)
    }
  try {
    window.addEventListener('pagehide', cancelRenderTask, {
      once: true,
    }),
      window.addEventListener('pointerdown', cancelRenderTask, {
        capture: true,
        passive: true,
      }),
      window.addEventListener('wheel', cancelRenderTask, {
        capture: true,
        passive: true,
      }),
      studioOrbitControls?.addEventListener('start', cancelRenderTask),
      studioOrbitControls?.addEventListener('change', cancelRenderTask),
      (renderTaskOptions.frame = window.requestAnimationFrame(() => {
        if (((renderTaskOptions.frame = null), !isRenderTaskActive())) {
          cancelRenderTask()
          return
        }
        renderTaskOptions.timer = window.setTimeout(() => {
          if (((renderTaskOptions.timer = null), !isRenderTaskActive())) {
            cancelRenderTask()
            return
          }
          try {
            typeof window.requestIdleCallback == 'function'
              ? (renderTaskOptions.idle = window.requestIdleCallback(handleRenderTaskIdle))
              : handleRenderTaskIdle()
          } catch (renderSetupError: any) {
            cancelRenderTask(), handleRenderTaskError(renderSetupError)
          }
        }, 180)
      }))
  } catch (renderLoopError: any) {
    cancelRenderTask(), handleRenderTaskError(renderLoopError)
  }
}

export function awaitNextFramePair(runtime: StudioAppRuntime) {
  return (
    runtime.captureLightSnapshot(),
    new Promise((resolveFramePair) => requestAnimationFrame(() => requestAnimationFrame(resolveFramePair)))
  )
}

export function captureFramePixels(runtime: StudioAppRuntime, captureWidth: any, captureHeight: any) {
  const captureCanvas = document.createElement('canvas')
  ;(captureCanvas.width = captureWidth), (captureCanvas.height = captureHeight)
  const capturePixelPainter = captureCanvas.getContext('2d', {
    willReadFrequently: true,
  })
  if (!capturePixelPainter) throw new Error('当前浏览器无法创建多灯缓存画布。')
  return (
    capturePixelPainter.drawImage(runtime.appCtx.threeRenderer.domElement, 0, 0, captureWidth, captureHeight),
    capturePixelPainter.getImageData(0, 0, captureWidth, captureHeight)
  )
}

export function rerenderScene(runtime: StudioAppRuntime) {
  for (let renderPassIndex = 0; renderPassIndex < 3; renderPassIndex += 1)
    runtime.appCtx.threeRenderer.render(runtime.appCtx.threeScene, runtime.appCtx.threeCamera)
}

export function ensureRenderReady(_runtime: StudioAppRuntime) {
  return globalThis.scheduler?.yield
    ? globalThis.scheduler.yield()
    : new Promise<void>((resolveRenderWait) => requestAnimationFrame(() => resolveRenderWait()))
}

export function waitForIdleFrame(_runtime: StudioAppRuntime) {
  return globalThis.scheduler?.yield
    ? globalThis.scheduler.yield()
    : typeof globalThis.requestIdleCallback === 'function'
      ? new Promise<void>((resolveIdleWait) =>
          requestIdleCallback(() => resolveIdleWait(), {
            timeout: 80,
          }),
        )
      : new Promise<void>((resolveAnimationWait) => requestAnimationFrame(() => resolveAnimationWait()))
}

export function scheduleStudioRender(runtime: StudioAppRuntime, renderDelayMs = 420) {
  runtime.appCtx.isDisposed ||
    (runtime.isEmbeddedStage && !runtime.appCtx.isHighDetailQuality) ||
    (runtime.isEmbeddedStage && runtime.renderCacheWriter?.closed) ||
    !runtime.appCtx.threeRenderer ||
    !runtime.appCtx.sceneRootNode ||
    runtime.appCtx.pendingRuntimeSettings ||
    runtime.appCtx.isRenderSuppressed ||
    runtime.appCtx.isWindowHidden ||
    runtime.appCtx.isCapturingLights ||
    runtime.appCtx.prewarmState ||
    runtime.appCtx.isPrewarming ||
    !runtime.areLightsEnabled() ||
    (window.clearTimeout(runtime.appCtx.renderCommitTimeoutId),
    (runtime.appCtx.renderCommitTimeoutId = window.setTimeout(() => {
      const modelLoadState2 = runtime.externalModelRegistry.modelLoadState()
      if ((modelLoadState2.pending ?? modelLoadState2.active + modelLoadState2.queued) > 0) {
        ;(runtime.appCtx.renderCommitTimeoutId = null), runtime.scheduleStudioRender(240)
        return
      }
      runtime.beginLightingPreview()
    }, renderDelayMs)))
}

export function discardLightingEdit(runtime: StudioAppRuntime) {
  !runtime.areLightsEnabled() ||
    runtime.appCtx.pendingRuntimeSettings ||
    runtime.appCtx.isCapturingLights ||
    ((runtime.appCtx.isFrameDirty = true), runtime.scheduleStudioRender(0), runtime.requestStudioRender())
}

export function resetPlanInteraction(runtime: StudioAppRuntime) {
  window.clearTimeout(runtime.appCtx.deferredRenderTimeoutId),
    (runtime.appCtx.deferredRenderTimeoutId = null),
    (runtime.appCtx.isWindowHidden = true),
    window.clearTimeout(runtime.appCtx.renderCommitTimeoutId),
    (runtime.appCtx.renderCommitTimeoutId = null),
    runtime.appCtx.isCapturingLights &&
      ((runtime.appCtx.modelRevisionCounter += 1), (runtime.appCtx.isFrameDirty = true))
}

export function endStudioGesture(runtime: StudioAppRuntime) {
  window.clearTimeout(runtime.appCtx.deferredRenderTimeoutId),
    (runtime.appCtx.deferredRenderTimeoutId = window.setTimeout(() => {
      if (
        ((runtime.appCtx.deferredRenderTimeoutId = null),
        (runtime.appCtx.isWindowHidden = false),
        runtime.handleInteractionEnded(),
        runtime.dirtyFloorIdSet.size && !runtime.appCtx.isPrecompileBlocked)
      ) {
        const activeScopes = [...runtime.dirtyFloorIdSet],
          activeScopeName = activeScopes.includes('all') ? 'all' : activeScopes[0]
        runtime.requestSceneRebuild({
          scope: activeScopeName as string,
          preserveLightCache: !runtime.appCtx.isLightCachePreserved,
        })
      }
      runtime.appCtx.isFrameDirty && runtime.scheduleStudioRender(420),
        runtime.appCtx.isModelLoadPending && runtime.requestSceneRender()
    }, 120))
}

/** 效果缓存可用性：与 `ng` 同一判定集（渲染冲突时一律退回整帧）。 */
export function isEffectCacheReady(runtime: StudioAppRuntime) {
  return (
    !!runtime.effectCache &&
    !runtime.appCtx.isRenderSuppressed &&
    !runtime.appCtx.isCapturingLights &&
    !runtime.appCtx.isCurtainMoving &&
    !runtime.appCtx.isVacuumMoving &&
    !runtime.appCtx.isLockMoving &&
    runtime.studioReflectionDetailMode === 1 &&
    !runtime.appCtx.pendingRuntimeSettings &&
    !runtime.appCtx.contactShadowController?.isPending?.() &&
    !runtime.appCtx.contactShadowController?.hasPendingSurfaces?.() &&
    urlFlag('effect-cache') !== 'baseline'
  )
}

/**
 * 渲染循环里与相机同步 / 资源回收相关的叶子操作（从 `runStudioRenderLoop` 的闭包里拆出）。
 *
 * 拆出的原因只有一个：宿主文件已经是「一个函数装下整个渲染循环」的形态，任何新增的回收逻辑
 * 都会让它继续膨胀。这里只放不依赖闭包状态的动作，闭包状态一律由调用方显式传入。
 */

type OrbitControlsLike = {
  enablePan?: boolean
  enableZoom?: boolean
  minPolarAngle?: number
  maxPolarAngle?: number
  minAzimuthAngle?: number
  maxAzimuthAngle?: number
  getPolarAngle: () => number
  getAzimuthalAngle: () => number
}

type CameraLike = {
  uuid: string
  setViewOffset: (
    fullWidth: number,
    fullHeight: number,
    offsetX: number,
    offsetY: number,
    width: number,
    height: number,
  ) => void
  clearViewOffset: () => void
}

type ScreenSize = { x?: number; y?: number }

/** 渲染循环闭包里与相机相关的可变状态。 */
type RenderLoopCameraState = {
  cameraViewMode?: string
  stereoSampleIndex?: number
  lastViewOffsetSignature?: string
  shouldEnablePan?: boolean
  shouldEnableZoom?: boolean
}

/** 渲染循环闭包里自管的帧步进句柄与定时器。 */
type RenderLoopTeardownState = {
  renderTickCounter?: number
  reflectionPassCounter?: number
  overviewTimeoutHandle?: number | null
  presentationHandle?: number | null
  isPresentationRunning?: boolean
  hasEffectsPrepared?: boolean
}

export function applyOrbitControlSettingsTo(
  appCtx: { orbitControls: OrbitControlsLike },
  ctx: RenderLoopCameraState,
): void {
  const orbitControls = appCtx.orbitControls
  orbitControls.enablePan = ctx.shouldEnablePan
  orbitControls.enableZoom = ctx.shouldEnableZoom
  if (ctx.cameraViewMode === 'horizontal')
    orbitControls.minPolarAngle = orbitControls.maxPolarAngle = orbitControls.getPolarAngle()
  if (ctx.cameraViewMode === 'vertical')
    orbitControls.minAzimuthAngle = orbitControls.maxAzimuthAngle = orbitControls.getAzimuthalAngle()
}

/**
 * 立体采样下把相机视口偏移同步到渲染分辨率。
 *
 * 签名没变时只重算快照相机，避免每帧都 `setViewOffset`（three.js 会因此重建投影矩阵）。
 */
export function syncViewOffsetFor(
  appCtx: { threeRenderer: { getSize: (target: ScreenSize) => unknown }; threeCamera: CameraLike },
  ctx: RenderLoopCameraState,
  projectedScreenPoint: ScreenSize,
  syncSnapshotCamera: () => void,
): void {
  appCtx.threeRenderer.getSize(projectedScreenPoint)
  const viewOffsetWidth = Math.max(projectedScreenPoint.x || 1, 1),
    viewOffsetHeight = Math.max(projectedScreenPoint.y || 1, 1),
    stereoSampleIndex = ctx.stereoSampleIndex ?? 0,
    viewOffsetSignature =
      viewOffsetWidth + '/' + viewOffsetHeight + '/' + stereoSampleIndex + '/' + appCtx.threeCamera.uuid
  if (viewOffsetSignature === ctx.lastViewOffsetSignature) {
    syncSnapshotCamera()
    return
  }
  ctx.lastViewOffsetSignature = viewOffsetSignature
  if (stereoSampleIndex)
    appCtx.threeCamera.setViewOffset(
      viewOffsetWidth,
      viewOffsetHeight,
      (viewOffsetWidth * stereoSampleIndex) / 2,
      0,
      viewOffsetWidth,
      viewOffsetHeight,
    )
  else appCtx.threeCamera.clearViewOffset()
  syncSnapshotCamera()
}

type PageHideHandlerBinding = {
  target?: EventTarget | null
  handler: EventListenerOrEventListenerObject
  options?: boolean | AddEventListenerOptions
}

/** F04：对称摘除 createRenderLoopTeardown 登记过的具名 pagehide。 */
function removeRenderLoopPageHideHandlers(bindings: PageHideHandlerBinding[] | undefined): void {
  for (const binding of bindings || []) {
    try {
      ;(binding.target || globalThis.window)?.removeEventListener?.(
        'pagehide',
        binding.handler as EventListener,
        binding.options as boolean | EventListenerOptions | undefined,
      )
    } catch {
      /* 宿主已拆时 remove 可能抛，忽略 */
    }
  }
}

function cancelRenderLoopFrameHandles(state: RenderLoopTeardownState): void {
  if (state.renderTickCounter) cancelAnimationFrame(state.renderTickCounter)
  state.renderTickCounter = 0
  if (state.reflectionPassCounter) cancelAnimationFrame(state.reflectionPassCounter)
  state.reflectionPassCounter = 0
  if (state.overviewTimeoutHandle != null) window.clearTimeout(state.overviewTimeoutHandle)
  state.overviewTimeoutHandle = null
  if (state.presentationHandle != null) window.clearTimeout(state.presentationHandle)
  state.presentationHandle = null
}

function disposeRenderLoopSubsystems(subsystems: ({ dispose?: () => void } | null | undefined)[]): void {
  for (const renderSubsystem of subsystems) {
    try {
      renderSubsystem?.dispose?.()
    } catch (disposeError) {
      // 显存/上下文可能已丢失，单个子系统回收失败不应阻断其余回收。
      console.warn('[studio] 渲染子系统回收失败', disposeError)
    }
  }
}

/**
 * 本次渲染循环的显式回收入口（幂等）。
 *
 * SPA 内路由切换不会触发 `pagehide`，所以四个渲染子系统不能只挂 `pagehide`：
 * 旧实例的探针捕获循环与交互预热会与新实例并存，持续出帧、抓住已 release 的 scene，
 * 并把 GPU 时间翻倍。闭包里自管的 RAF / 定时器同理必须在这里取消。
 *
 * F04：具名 pagehide 必须在这里对称 removeEventListener；匿名 once 监听在 SPA 卸载路径
 * 上摘不掉，会在真 pagehide 时打到已释放的子系统上。
 */
export function createRenderLoopTeardown(params: {
  state: RenderLoopTeardownState
  appCtx: { rendererLossHandler?: unknown }
  groundReflections: unknown
  progressListeners: { clear: () => void }
  subsystems: ({ dispose?: () => void } | null | undefined)[]
  releaseInteractionBatches: () => void
  /** 具名 pagehide 句柄：teardown 时对称摘除（F04） */
  pageHideHandlers?: PageHideHandlerBinding[]
}): () => void {
  let isDisposed = false
  return () => {
    if (isDisposed) return
    isDisposed = true
    const { state } = params
    removeRenderLoopPageHideHandlers(params.pageHideHandlers)
    cancelRenderLoopFrameHandles(state)
    params.progressListeners.clear()
    disposeRenderLoopSubsystems(params.subsystems)
    if (params.appCtx.rendererLossHandler === params.groundReflections) params.appCtx.rendererLossHandler = null
    params.releaseInteractionBatches()
    state.isPresentationRunning = false
    state.hasEffectsPrepared = false
  }
}

/**
 * Q02/U12：相机运动时压 anisotropy / 反射分辨率；闲时抬回。
 *
 * 从 `studio-render-loop.ts` 拆出，避免渲染循环宿主继续膨胀。
 */

export { resolveReflectionResolution }

type GroundReflectionLike = {
  configure: (settings: Record<string, unknown>) => boolean
  settings: unknown
}

type AppearanceGroundReflection = Record<string, unknown> & {
  resolution?: number
}

type IdleTexture = {
  anisotropy?: number
  needsUpdate?: boolean
}

type IdleMaterial = Record<string, IdleTexture | undefined> | null | undefined

type IdleSceneNode = {
  material?: IdleMaterial | IdleMaterial[]
}

type IdleQualityAppCtx = {
  threeRenderer?: {
    capabilities?: { getMaxAnisotropy?: () => number }
  }
  threeScene?: {
    traverse?: (cb: (node: IdleSceneNode) => void) => void
  }
  reflectionSettingsJson?: string
  scheduleNearbyModelUpgrades?: () => void
}

const legacyTextureQuality = isLegacyTextureQuality()

/**
 * 反射分辨率默认不随运动切换：256 ↔ 512 每次都要 setSize 重分配渲染目标并整批重捕，
 * 起步与停下各卡一拍。`?reflection-motion-resolution=cap` 恢复旧的运动压分辨率（计划 0.9 移除）。
 * 低端设备在 `resolveReflectionResolution` 里全程封顶，不受影响。
 */
const capReflectionDuringMotion = urlFlag('reflection-motion-resolution') === 'cap'

const reflectionBudgetIdle = (isIdle: boolean) => isIdle || !capReflectionDuringMotion

function applyIdleTextureAnisotropy(
  appCtx: Pick<IdleQualityAppCtx, 'threeRenderer' | 'threeScene'>,
  isIdle: boolean,
): void {
  if (!legacyTextureQuality) return
  const deviceMax = appCtx.threeRenderer?.capabilities?.getMaxAnisotropy?.() || 1
  const nextAnisotropy = resolveTextureAnisotropy(isIdle, deviceMax)
  appCtx.threeScene?.traverse?.((node) => {
    const materials = Array.isArray(node.material) ? node.material : node.material ? [node.material] : []
    for (const material of materials) {
      for (const mapKey of ['map', 'bumpMap', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap']) {
        const texture = material?.[mapKey]
        if (texture && typeof texture.anisotropy === 'number' && texture.anisotropy !== nextAnisotropy) {
          texture.anisotropy = nextAnisotropy
          texture.needsUpdate = true
        }
      }
    }
  })
}

/** 运动压反射分辨率；闲时恢复/保留外观档。 */
function applyIdleReflectionBudget(params: {
  isIdle: boolean
  appearanceGroundReflection: AppearanceGroundReflection | null | undefined
  normalizeGroundReflection: (value: unknown) => AppearanceGroundReflection
  groundReflections: GroundReflectionLike
  appCtx: Pick<IdleQualityAppCtx, 'reflectionSettingsJson'>
  renderStudioFrame: () => void
}): void {
  const base = params.normalizeGroundReflection(params.appearanceGroundReflection)
  const next = {
    ...base,
    resolution: resolveReflectionResolution(reflectionBudgetIdle(params.isIdle), base.resolution ?? 0),
  }
  params.groundReflections.configure(next) &&
    ((params.appCtx.reflectionSettingsJson = JSON.stringify(params.groundReflections.settings)),
    params.renderStudioFrame())
}

/** 按运动态同步 anisotropy + 反射预算，闲时顺带触发近场模型升级。 */
function syncIdleRenderQuality(params: {
  isIdle: boolean
  appCtx: IdleQualityAppCtx
  appearanceGroundReflection: AppearanceGroundReflection | null | undefined
  normalizeGroundReflection: (value: unknown) => AppearanceGroundReflection
  groundReflections: GroundReflectionLike
  renderStudioFrame: () => void
}): void {
  applyIdleTextureAnisotropy(params.appCtx, params.isIdle)
  applyIdleReflectionBudget({
    isIdle: params.isIdle,
    appearanceGroundReflection: params.appearanceGroundReflection,
    normalizeGroundReflection: params.normalizeGroundReflection,
    groundReflections: params.groundReflections,
    appCtx: params.appCtx,
    renderStudioFrame: params.renderStudioFrame,
  })
  params.isIdle && params.appCtx.scheduleNearbyModelUpgrades?.()
}

/** 外观配置里的地面反射：按当前是否闲时压分辨率。 */
function capGroundReflectionForMotion(params: {
  appearanceGroundReflection: unknown
  normalizeGroundReflection: (value: unknown) => AppearanceGroundReflection
  isIdle: boolean
  resolveReflectionResolution: (isIdle: boolean, resolution: number) => number
}): { normalized: AppearanceGroundReflection; capped: AppearanceGroundReflection } {
  const normalized = params.normalizeGroundReflection(params.appearanceGroundReflection)
  return {
    normalized,
    capped: {
      ...normalized,
      resolution: params.resolveReflectionResolution(reflectionBudgetIdle(params.isIdle), normalized.resolution ?? 0),
    },
  }
}

/** 配置外观地面反射并在变更时刷新。 */
export function configureCappedGroundReflection(params: {
  appearanceGroundReflection: unknown
  normalizeGroundReflection: (value: unknown) => AppearanceGroundReflection
  isIdle: boolean
  groundReflections: GroundReflectionLike
  appCtx: Pick<IdleQualityAppCtx, 'reflectionSettingsJson'>
  assignAppearance: (normalized: AppearanceGroundReflection) => void
  onConfigured: () => void
}): void {
  const { normalized, capped } = capGroundReflectionForMotion({
    ...params,
    resolveReflectionResolution,
  })
  params.assignAppearance(normalized)
  params.groundReflections.configure(capped) &&
    ((params.appCtx.reflectionSettingsJson = JSON.stringify(params.groundReflections.settings)), params.onConfigured())
}

/** 创建「运动压画质 / 闲时抬回」回调，供 shadows / reflections 共用。 */
export function createMotionIdleQualityApplier(params: {
  appCtx: IdleQualityAppCtx
  getAppearanceGroundReflection: () => AppearanceGroundReflection | null | undefined
  normalizeGroundReflection: (value: unknown) => AppearanceGroundReflection
  groundReflections: GroundReflectionLike
  renderStudioFrame: () => void
}): (isMoving: boolean) => void {
  return (isMoving: boolean) =>
    syncIdleRenderQuality({
      isIdle: !isMoving,
      appCtx: params.appCtx,
      appearanceGroundReflection: params.getAppearanceGroundReflection(),
      normalizeGroundReflection: params.normalizeGroundReflection,
      groundReflections: params.groundReflections,
      renderStudioFrame: params.renderStudioFrame,
    })
}

type RevisionedSceneCtx = {
  sceneRevisionCount?: number
  modelRevisionCounter?: number
  threeRenderer?: Parameters<typeof textureAnisotropyFor>[0]
  threeScene?: {
    traverse?: (visit: (node: ShadowCasterNode & IdleSceneNode) => void) => void
  }
}

type ShadowCasterNode = {
  isLight?: boolean
  castShadow?: boolean
  shadow?: { intensity?: number } | null
}

const revisionKey = (appCtx: RevisionedSceneCtx) => `${appCtx.sceneRevisionCount}:${appCtx.modelRevisionCounter}`

/** 场景/模型版本变化后的首帧之前补齐各向异性（只升不降、不触发重传）。 */
export function createSceneTextureAnisotropySync(appCtx: RevisionedSceneCtx): () => void {
  let appliedKey = ''
  return () => {
    const nextKey = revisionKey(appCtx)
    if (legacyTextureQuality || nextKey === appliedKey) return
    appliedKey = nextKey
    applyTreeTextureAnisotropy(appCtx.threeScene, textureAnisotropyFor(appCtx.threeRenderer))
  }
}

/** 运动起步要静音的投影灯：按场景/模型版本缓存，不在每次起步都遍历整棵场景树。 */
export function createShadowCasterMuter(
  appCtx: RevisionedSceneCtx,
  baselineIntensities: Map<NonNullable<ShadowCasterNode['shadow']>, number>,
): () => void {
  let casterKey = ''
  let casters: ShadowCasterNode[] = []
  return () => {
    const nextKey = revisionKey(appCtx)
    if (nextKey !== casterKey) {
      casterKey = nextKey
      casters = []
      appCtx.threeScene?.traverse?.((node) => {
        node.isLight && node.castShadow && node.shadow && casters.push(node)
      })
    }
    for (const caster of casters) {
      const shadow = caster.castShadow ? caster.shadow : null
      if (!shadow) continue
      baselineIntensities.has(shadow) || baselineIntensities.set(shadow, shadow.intensity ?? 1)
      shadow.intensity = 0
    }
  }
}

export type PageHideBinding = {
  target?: EventTarget | null
  handler: EventListenerOrEventListenerObject
  options?: boolean | AddEventListenerOptions
}

/** F04：具名 pagehide（once）登记，teardown 时对称 remove。 */
export function bindNamedPageHideOnce(
  bindings: PageHideBinding[],
  handler: EventListenerOrEventListenerObject,
  target: EventTarget | null | undefined = globalThis.window,
): void {
  if (!target) return
  const options: AddEventListenerOptions = { once: true }
  target.addEventListener('pagehide', handler, options)
  bindings.push({ target, handler, options })
}

/**
 * 反射探针 mesh + pagehide 回收（从 studio-render-loop 拆出）。
 */

type ProbeMesh = {
  name: string
  frustumCulled: boolean
  renderOrder: number
  layers: { enableAll: () => void }
  onBeforeRender: (...args: unknown[]) => void
  removeFromParent: () => void
  geometry: { dispose: () => void }
  material: { dispose: () => void }
}

type ProbeNs = {
  Mesh: new (geometry: unknown, material: unknown) => ProbeMesh
  BufferGeometry: new () => { setAttribute: (name: string, attr: unknown) => unknown }
  Float32BufferAttribute: new (array: number[], itemSize: number) => unknown
  MeshBasicMaterial: new (params: Record<string, unknown>) => unknown
}

/** 挂接 curtain-shadow 刷新探针，并登记 pagehide dispose。 */
export function attachReflectionProbeMesh(params: {
  THREE: ProbeNs
  threeScene: {
    add: (mesh: ProbeMesh) => void
    onBeforeRender?: (...args: unknown[]) => void
  }
  pageHideBindings: PageHideBinding[]
  shouldRefreshGeometry: () => boolean
  hasShadowBoost: () => boolean
  setShouldRefreshGeometry: (value: boolean) => void
  lightPrecompileController?: { refreshGeometry?: (root: unknown, boxes: unknown) => boolean } | null
  sceneRootNode: unknown
  geometryBoxes: unknown
}): {
  reflectionProbeMesh: ProbeMesh
  previousOnBeforeRender: ((...args: unknown[]) => void) | undefined
  /** 拆掉探针（幂等）：SPA 卸载与真 pagehide 两条路径都调它。 */
  disposeReflectionProbeMesh: () => void
} {
  const { THREE: ns } = params
  const reflectionProbeMesh = new ns.Mesh(
    new ns.BufferGeometry().setAttribute('position', new ns.Float32BufferAttribute([], 3)),
    new ns.MeshBasicMaterial({
      colorWrite: false,
      depthWrite: false,
      depthTest: false,
    }),
  )
  reflectionProbeMesh.name = 'interaction3d-curtain-shadow-refresh'
  reflectionProbeMesh.frustumCulled = false
  reflectionProbeMesh.renderOrder = -1000000000
  reflectionProbeMesh.layers.enableAll()
  reflectionProbeMesh.onBeforeRender = () => {
    params.shouldRefreshGeometry() &&
      !params.hasShadowBoost() &&
      params.setShouldRefreshGeometry(
        params.lightPrecompileController
          ? !params.lightPrecompileController.refreshGeometry?.(params.sceneRootNode, params.geometryBoxes)
          : false,
      )
  }
  const previousOnBeforeRender = params.threeScene.onBeforeRender
  params.threeScene.add(reflectionProbeMesh)
  const disposeReflectionProbeMesh = () => {
    reflectionProbeMesh.removeFromParent()
    reflectionProbeMesh.geometry.dispose()
    reflectionProbeMesh.material.dispose()
  }
  bindNamedPageHideOnce(params.pageHideBindings, disposeReflectionProbeMesh)
  return { reflectionProbeMesh, previousOnBeforeRender, disposeReflectionProbeMesh }
}

export interface PublishRenderStatsDeps {
  appCtx: StudioAppContext
  computeAverage: any
  computePercentile: any
  diagnosticsState: any
  externalModelRegistry: any
  isPerformanceDiagnostics: any
  meshStatsByType: any
  publishIntervalMs: any
  roundToDigits: any
  snapshotRenderStats: any
}

export function publishRenderStats(
  deps: PublishRenderStatsDeps,
  publishTimestamp = performance.now(),
  shouldForcePublish = false,
) {
  const {
    appCtx,
    computeAverage,
    computePercentile,
    diagnosticsState,
    externalModelRegistry,
    isPerformanceDiagnostics,
    meshStatsByType,
    publishIntervalMs,
    roundToDigits,
    snapshotRenderStats,
  } = deps

  if (!isPerformanceDiagnostics || !appCtx.threeRenderer || !diagnosticsState.hud) return
  const xt6 = diagnosticsState
  if (!shouldForcePublish && publishTimestamp - xt6.lastPublishAt < publishIntervalMs) return
  xt6.lastPublishAt = publishTimestamp
  const domElement2 = appCtx.threeRenderer.domElement,
    bu2 = computeAverage(xt6.frameIntervals),
    ql2 = computePercentile(xt6.frameIntervals, 0.5),
    jy2 = snapshotRenderStats(),
    shaderProgramCount = appCtx.threeRenderer.info.programs?.length,
    statsPublishPayload = {
      enabled: true,
      floorSwitch: xt6.floorSwitch
        ? {
            target: xt6.floorSwitch.target,
            frames: xt6.floorSwitch.frames,
            maxFrameMs: roundToDigits(xt6.floorSwitch.maxTickMs || 0, 2),
            longFrames: xt6.floorSwitch.tickLongFrames || 0,
            maxRenderGapMs: roundToDigits(xt6.floorSwitch.maxMs, 2),
            maxRenderCpuMs: roundToDigits(xt6.floorSwitch.maxRenderCpuMs || 0, 2),
            slowRenderCount: xt6.floorSwitch.slowRenderCount || 0,
            phases: xt6.floorSwitch.phases,
            worstFrame: xt6.floorSwitch.worstFrame,
            averageCpuMs: roundToDigits(xt6.floorSwitch.cpuMs / Math.max(1, xt6.floorSwitch.frames), 2),
          }
        : null,
      motionActive: xt6.motionActive,
      frame: {
        samples: xt6.frameIntervals.length,
        averageFps: roundToDigits(bu2 ? 1000 / bu2 : null),
        medianFps: roundToDigits(ql2 ? 1000 / ql2 : null),
        p95Ms: roundToDigits(computePercentile(xt6.frameIntervals, 0.95), 2),
      },
      cpuRenderMs: {
        samples: xt6.cpuRenderTimes.length,
        average: roundToDigits(computeAverage(xt6.cpuRenderTimes), 2),
        p95: roundToDigits(computePercentile(xt6.cpuRenderTimes, 0.95), 2),
      },
      gpuRenderMs: {
        supported: !!xt6.gpuExtension,
        status: xt6.gpuStatus,
        samples: xt6.gpuRenderTimes.length,
        average: roundToDigits(computeAverage(xt6.gpuRenderTimes), 2),
        p95: roundToDigits(computePercentile(xt6.gpuRenderTimes, 0.95), 2),
      },
      render: {
        calls: Number(domElement2.dataset.renderCalls || 0),
        triangles: Number(domElement2.dataset.renderTriangles || 0),
        lines: Number(domElement2.dataset.renderLines || 0),
      },
      memory: {
        geometries: Number(appCtx.threeRenderer.info.memory.geometries || 0),
        textures: Number(appCtx.threeRenderer.info.memory.textures || 0),
        programs: Number.isFinite(shaderProgramCount) ? shaderProgramCount : null,
      },
      scene: jy2,
      models: {
        loads: externalModelRegistry.modelLoadState(),
        templates: externalModelRegistry.cacheRepresentation(
          (appCtx.studioProject?.floors || []).flatMap(
            (shouldForcePublishFloorEntry: any) => shouldForcePublishFloorEntry.scene?.items || [],
          ),
        ),
        built: Object.fromEntries(meshStatsByType),
      },
      viewport: {
        devicePixelRatio: roundToDigits(appCtx.threeRenderer.getPixelRatio(), 2),
        canvasWidth: domElement2.width,
        canvasHeight: domElement2.height,
        cssWidth: Math.round(domElement2.clientWidth),
        cssHeight: Math.round(domElement2.clientHeight),
      },
      lighting: {
        adaptiveCacheEnabled: appCtx.isAdaptiveRenderActive,
        residentCacheMode: appCtx.isResidentCacheMode,
        cacheReady: appCtx.isCacheReady,
      },
    },
    frameStatsText = statsPublishPayload.frame.samples
      ? statsPublishPayload.frame.averageFps +
        ' / ' +
        statsPublishPayload.frame.medianFps +
        ' FPS · P95 ' +
        statsPublishPayload.frame.p95Ms +
        ' ms'
      : '移动镜头后采样',
    status = statsPublishPayload.gpuRenderMs.samples
      ? statsPublishPayload.gpuRenderMs.average + ' ms · P95 ' + statsPublishPayload.gpuRenderMs.p95 + ' ms'
      : statsPublishPayload.gpuRenderMs.status
  ;(xt6.hud.innerHTML = [
    '<strong>3D 性能诊断</strong><span>' + (xt6.motionActive ? '交互 / 阻尼中' : '空闲') + '</span>',
    '<span>帧率</span><b>' + frameStatsText + '</b>',
    '<span>CPU 提交</span><b>' +
      (statsPublishPayload.cpuRenderMs.average ?? '—') +
      ' ms · P95 ' +
      (statsPublishPayload.cpuRenderMs.p95 ?? '—') +
      ' ms</b>',
    '<span>GPU 渲染</span><b>' + status + '</b>',
    '<span>绘制</span><b>' +
      statsPublishPayload.render.calls +
      ' calls · ' +
      statsPublishPayload.render.triangles.toLocaleString() +
      ' tris</b>',
    '<span>场景</span><b>' + jy2.meshes + ' mesh · ' + jy2.materials + ' 材质实例</b>',
    '<span>资源</span><b>' +
      statsPublishPayload.memory.geometries +
      ' 几何 · ' +
      statsPublishPayload.memory.textures +
      ' 纹理 · ' +
      (statsPublishPayload.memory.programs ?? '—') +
      ' 程序</b>',
    '<span>灯光</span><b>' +
      jy2.visibleLights +
      '/' +
      jy2.lights +
      ' 可见 · ' +
      jy2.activeUserFixtures +
      ' 用户灯 · ' +
      jy2.activeSpotShadows +
      ' 阴影</b>',
    '<span>画布</span><b>' +
      statsPublishPayload.viewport.canvasWidth +
      '×' +
      statsPublishPayload.viewport.canvasHeight +
      ' · DPR ' +
      statsPublishPayload.viewport.devicePixelRatio +
      '</b>',
    '<span>光照缓存</span><b>' +
      (statsPublishPayload.lighting.adaptiveCacheEnabled
        ? '自适应'
        : statsPublishPayload.lighting.residentCacheMode
          ? '驻留'
          : '实时') +
      '</b>',
  ].join('')),
    (document.documentElement.dataset.performanceDiagnostics = JSON.stringify(statsPublishPayload))
}

/** 灯光组淡入 / 淡出帧步进（原属 `render/render-stats-and-frame-loop`，随之拆出到此）。 */

type FadeLightLike = {
  isLight?: boolean
  visible: boolean
  intensity: number
  userData: { lightGroupId?: string; lightOnIntensity?: number }
}

type FadeLightEntry = { object: FadeLightLike; from: number; to: number }

export function fadeLightsIn(
  runtime: StudioAppRuntime,
  lightGroupIdList: string[],
  fadeDurationMs = runtime.lightTransitionMs,
) {
  const uniqueLightGroupIds = [...new Set(lightGroupIdList)].filter(Boolean)
  if (!uniqueLightGroupIds.length) return
  const lightFadeEntries = uniqueLightGroupIds.map((fadeGroupId) => ({
    groupId: runtime.composeLightGroupKey(runtime.appCtx.activeFloorId, fadeGroupId),
    from: clamp2(
      finite2(
        runtime.appCtx.lightGainByFloor.get(runtime.composeLightGroupKey(runtime.appCtx.activeFloorId, fadeGroupId)),
        runtime.findLightGroup(fadeGroupId)?.enabled === false ? 0 : 1,
      ),
      0,
      1,
    ),
    to: runtime.findLightGroup(fadeGroupId)?.enabled === false ? 0 : 1,
  }))
  if ((cancelAnimationFrame(runtime.appCtx.lightCaptureFrameId), !runtime.appCtx.isCacheReady)) {
    for (const lightFadeEntry of lightFadeEntries)
      runtime.appCtx.lightGainByFloor.set(lightFadeEntry.groupId, lightFadeEntry.to)
    runtime.appCtx.isCapturingLights || runtime.scheduleStudioRender(0)
    return
  }
  const fadeStartMs = performance.now(),
    fadeFrameStep = (fadeTimestamp: number) => {
      // 实例可能已在淡入过程中被回收（SPA 换页 / GPU 上下文丢失）：渲染器一旦释放，
      // 这个自续约的帧步进必须自己停下，否则会永远对着已 dispose 的 scene 出帧。
      if (!runtime.appCtx.threeRenderer || runtime.appCtx.isDisposed) {
        runtime.appCtx.lightCaptureFrameId = 0
        return
      }
      const fadeProgress = clamp2((fadeTimestamp - fadeStartMs) / fadeDurationMs, 0, 1),
        easedFadeProgress = fadeProgress * fadeProgress * (3 - 2 * fadeProgress)
      for (const lightFadeTarget of lightFadeEntries)
        runtime.appCtx.lightGainByFloor.set(
          lightFadeTarget.groupId,
          lightFadeTarget.from + (lightFadeTarget.to - lightFadeTarget.from) * easedFadeProgress,
        )
      runtime.restoreLightVisibility(),
        fadeProgress < 1
          ? (runtime.appCtx.lightCaptureFrameId = requestAnimationFrame(fadeFrameStep))
          : (runtime.appCtx.lightCaptureFrameId = 0)
    }
  runtime.appCtx.lightCaptureFrameId = requestAnimationFrame(fadeFrameStep)
}

export function fadeLightsOut(
  runtime: StudioAppRuntime,
  fadeGroupIdList: string[],
  fadeOutDurationMs = runtime.lightTransitionMs,
) {
  if (!runtime.appCtx.sceneRootNode) return false
  const fadeGroupIdSet = new Set(fadeGroupIdList),
    ht3 = runtime.areLightsEnabled() && !runtime.appCtx.pendingRuntimeSettings,
    fadeLightEntries: FadeLightEntry[] = []
  if (
    (runtime.appCtx.sceneRootNode.traverse((fadeLightObject: FadeLightLike) => {
      const lightGroupId = fadeLightObject.userData?.lightGroupId
      if (!fadeLightObject.isLight || !lightGroupId || !fadeGroupIdSet.has(lightGroupId)) return
      const targetLightIntensity =
        runtime.findLightGroup(lightGroupId)?.enabled !== false && !ht3
          ? finite2(fadeLightObject.userData.lightOnIntensity, 0)
          : 0
      targetLightIntensity > 0 && (fadeLightObject.visible = true),
        fadeLightEntries.push({
          object: fadeLightObject,
          from: finite2(fadeLightObject.intensity, 0),
          to: targetLightIntensity,
        })
    }),
    !fadeLightEntries.length)
  )
    return false
  fadeLightEntries.some(({ to: fadeListEntry }) => fadeListEntry > 0) &&
    runtime.setupSceneShadows(runtime.appCtx.sceneRootNode, {
      rebuildAtlas: false,
    }),
    cancelAnimationFrame(runtime.appCtx.cacheWarmFrameId)
  const fadeOutStartMs = performance.now(),
    fadeOutFrameStep = (fadeOutTimestamp: number) => {
      if (!runtime.appCtx.threeRenderer || runtime.appCtx.isDisposed) {
        runtime.appCtx.cacheWarmFrameId = 0
        return
      }
      const fadeOutProgress = clamp2((fadeOutTimestamp - fadeOutStartMs) / fadeOutDurationMs, 0, 1),
        easedFadeOutProgress = fadeOutProgress * fadeOutProgress * (3 - 2 * fadeOutProgress)
      for (const fadeOutLightEntry of fadeLightEntries)
        fadeOutLightEntry.object.intensity =
          fadeOutLightEntry.from + (fadeOutLightEntry.to - fadeOutLightEntry.from) * easedFadeOutProgress
      if ((runtime.renderStudioFrame(), fadeOutProgress < 1))
        runtime.appCtx.cacheWarmFrameId = requestAnimationFrame(fadeOutFrameStep)
      else {
        runtime.appCtx.cacheWarmFrameId = 0
        let hasVisibilityChange = false
        for (const fadeOutTarget of fadeLightEntries)
          fadeOutTarget.to > 0 || ((fadeOutTarget.object.visible = false), (hasVisibilityChange = true))
        hasVisibilityChange &&
          runtime.setupSceneShadows(runtime.appCtx.sceneRootNode, {
            rebuildAtlas: false,
          })
      }
    }
  return ((runtime.appCtx.cacheWarmFrameId = requestAnimationFrame(fadeOutFrameStep)), true)
}

/**
 * 渲染循环的依赖边界。
 *
 * 60+ 个成员全是 `any` 是历史债（WebGL / three.js 对象与运行期注册的钩子混在一起）：
 * 逐字段类型化按需推进（不再有 any 计数门禁，改到哪个字段就补哪个字段的类型）。
 * 名字固定为 `StudioRenderDeps`，便于在「谁需要渲染循环能力」时被检索到。
 */
export interface StudioRenderDeps {
  interactionBatches: any
  shouldForceEffectFrame: any
  studioReflectionDetailMode: any
  effectCache: any
  stageLoadTiming: any
  appCtx: any
  applyBaseLighting: any
  applyCameraFocalLength: any
  applyLoadedDraft: any
  applyOrthoFrame: any
  areLightsEnabled: any
  assetLoaderState: any
  buildLightCacheMap: any
  cameraSettings: any
  canBuildScene: any
  collectLampEntries: any
  composeLightGroupKey: any
  computeCourtyardBounds: any
  computeRenderPixelRatio: any
  computeSceneBounds: any
  computeSceneExtent: any
  computeVisibleHeight: any
  createOrbitControls: any
  currentSceneSyncSinceKey: any
  diagnosticsState: any
  disposeObjectTree: any
  emitRuntimeDiagnostic: any
  ensureLightCache: any
  finishModelLoad: any
  flushSceneSyncRuntime: any
  geometryCacheHandle: any
  getActiveFloor: any
  getCameraFocalLength: any
  getCameraMode: any
  getCameraTopRotation: any
  getCameraView: any
  getPreviewFloorMode: any
  handleOrbitChange: any
  handleOrbitEnd: any
  handleOrbitStart: any
  isEmbedStageMode: any
  isEmbeddedStage: any
  isPerformanceDiagnostics: any
  isRenderStatsTest: any
  measureFloorSwitchPhase: any
  modelPresentationState: any
  planToWorldPoint: any
  preloadDefaultModels: any
  previewLightCacheCanvasElement: any
  rebuildFloorLayers: any
  recordFloorSwitchTick: any
  refreshAfterSceneSyncOutcome: any
  refreshFloorControls: any
  refreshSceneRender: any
  refreshSceneSyncLightingDerived: any
  rememberSceneSyncKey: any
  renderStudioFrame: any
  requestSceneRebuild: any
  requestSceneRender: any
  requestStudioRender: any
  resetFrameSamples: any
  resizeStudioRenderer: any
  resolveFrameSize: any
  restoreLightVisibility: any
  restorePreviewAfterFade: any
  scheduleLightPrecompile: any
  scheduleStudioRender: any
  selectElement: any
  setCameraMode: any
  setCameraView: any
  setFadeOverlay: any
  setPreviewFloor: any
  setupSceneShadows: any
  studioDocumentDeps: any
  studioSceneSyncController: any
  syncFloorGroups: any
  updateCameraPlanes: any
  updateCameraView: any
  updateFloorPreviewButtons: any
  updateShadowState: any
  waitForSceneReady: any
  waitForSceneRevision: any
  waitForStageReady: any
}

export function runStudioRenderLoop(deps: StudioRenderDeps): any {
  const {
    appCtx,
    effectCache,
    stageLoadTiming,
    applyBaseLighting,
    applyCameraFocalLength,
    applyLoadedDraft,
    applyOrthoFrame,
    areLightsEnabled,
    assetLoaderState,
    buildLightCacheMap,
    cameraSettings,
    canBuildScene,
    collectLampEntries,
    composeLightGroupKey,
    computeCourtyardBounds,
    computeRenderPixelRatio,
    computeSceneBounds,
    computeSceneExtent,
    computeVisibleHeight,
    createOrbitControls,
    currentSceneSyncSinceKey,
    diagnosticsState,
    disposeObjectTree,
    emitRuntimeDiagnostic,
    ensureLightCache,
    finishModelLoad,
    flushSceneSyncRuntime,
    geometryCacheHandle,
    getActiveFloor,
    getCameraFocalLength,
    getCameraMode,
    getCameraTopRotation,
    getCameraView,
    getPreviewFloorMode,
    handleOrbitChange,
    handleOrbitEnd,
    handleOrbitStart,
    isEmbedStageMode,
    isEmbeddedStage,
    isPerformanceDiagnostics,
    isRenderStatsTest,
    measureFloorSwitchPhase,
    modelPresentationState,
    planToWorldPoint,
    preloadDefaultModels,
    previewLightCacheCanvasElement,
    rebuildFloorLayers,
    recordFloorSwitchTick,
    refreshAfterSceneSyncOutcome,
    refreshFloorControls,
    refreshSceneRender,
    rememberSceneSyncKey,
    renderStudioFrame,
    requestSceneRebuild,
    requestSceneRender,
    requestStudioRender,
    resetFrameSamples,
    resizeStudioRenderer,
    resolveFrameSize,
    restoreLightVisibility,
    restorePreviewAfterFade,
    scheduleLightPrecompile,
    scheduleStudioRender,
    selectElement,
    setCameraMode,
    setCameraView,
    setFadeOverlay,
    setPreviewFloor,
    setupSceneShadows,
    studioDocumentDeps,
    studioSceneSyncController,
    syncFloorGroups,
    updateCameraPlanes,
    updateCameraView,
    updateFloorPreviewButtons,
    updateShadowState,
    waitForSceneReady,
    waitForSceneRevision,
    waitForStageReady,
  } = deps

  const ctx = createStudioRenderContext()
  /** F04：本次渲染循环登记的具名 pagehide，dispose 时对称摘除 */
  const pageHideBindings: PageHideBinding[] = []
  const zn4 = normalizeStudioDocument(
    appCtx.loadedDraft.referenceScene || appCtx.loadedDraft.scene,
    studioDocumentDeps(),
  )
  const retainedFloorsByKey = new Map(),
    renderLoopStats = {
      reusedTransitions: 0,
      rebuiltTransitions: 0,
      reusedFloors: 0,
    }
  const disposeRetainedNode = (releaseEntry: any) => {
      // 被释放的楼层节点会从场景树里摘掉，正在扫它的预热任务必须立刻停：
      // 否则生成器会继续遍历一棵已经 dispose 的树，把几何烘进缓存却永远不会被挂载。
      deps.interactionBatches?.cancelPrewarm?.()
      ctx.floorRetentionService?.releaseRoot?.(releaseEntry.node, {
        dispose: true,
      }),
        appCtx.regionLightController?.releaseRoot?.(releaseEntry.node),
        disposeObjectTree(releaseEntry.node)
    },
    trimRetainedFloors = (keepKeySet: any = null) => {
      // 语义：``keepKeySet`` 是「**要保留**的楼层键」；为 ``null`` 表示全部淘汰（全量替换）。
      //
      // 此前这里是 `(keepKeySet && !keepKeySet.has(k)) || dispose(...)`：该保留的因为
      // 左侧为 false 落到了右侧 → 被 dispose；该淘汰的左侧为 true 反而留下。
      // 净效果是「切回改过的楼层要从零重建、没改过的楼层永远不释放」。
      keepKeySet || ctx.cacheEpoch++
      for (const [retainedKey, retainedEntry] of retainedFloorsByKey) {
        const shouldKeep = keepKeySet ? keepKeySet.has(retainedKey) : false
        if (shouldKeep) continue
        disposeRetainedNode(retainedEntry)
        retainedFloorsByKey.delete(retainedKey)
      }
    }
  // C4：同步到新的 baseLighting 后重建灯光派生状态（缓存裁剪 + 灯光应用），
  // 与旧 readSceneUpdate 的非全量灯光分支语义一致。
  deps.refreshSceneSyncLightingDerived = () => {
    if (ctx.hasBaseLightingApplied) return
    trimRetainedFloors(), applyBaseLighting(appCtx.studioProject.baseLighting)
  }
  function retainFloorNode(retainRequest: any) {
    if (!retainRequest.cacheKey || retainRequest.cacheEpoch !== ctx.cacheEpoch) return false
    const retainFloorId = retainRequest.id,
      previousRetainedEntry = retainedFloorsByKey.get(retainFloorId)
    return (
      previousRetainedEntry &&
        previousRetainedEntry.node !== retainRequest.node &&
        disposeRetainedNode(previousRetainedEntry),
      retainRequest.node.position.set(0, 0, 0),
      retainRequest.node.quaternion.identity(),
      retainRequest.node.scale.set(1, 1, 1),
      retainRequest.node.updateMatrixWorld(true),
      retainedFloorsByKey.delete(retainFloorId),
      retainedFloorsByKey.set(retainFloorId, retainRequest),
      appCtx.regionLightController?.retainRoot?.(retainRequest.node),
      ctx.floorRetentionService?.retainRoot?.(retainRequest.node),
      trimRetainedFloors2(retainedFloorsByKey, disposeRetainedNode),
      true
    )
  }
  appCtx.lightPreviewWorker?.close(), (appCtx.lightPreviewWorker = null)
  ctx.isBackgroundVisible = !isEmbeddedStage
  const retainedLayerKeySet = new Set(['items', 'lights'])
  const snapshotOrthoCamera = new ns2.OrthographicCamera(),
    snapshotPerspectiveCamera = new ns2.PerspectiveCamera(),
    cameraSyncState = {
      matrix: new ns2.Matrix4(),
      motion: null as any,
      camera: null as any,
      distance: 0,
      height: 0,
      aspect: 1,
      weight: 0,
      near: 0,
      far: 0,
    },
    projectedScreenPoint = new ns2.Vector2()
  function computeCameraFrameDistance(cameraFrameSpec: any) {
    return cameraFrameSpec.mode !== 'perspective'
      ? Math.max(1, cameraFrameSpec.frameSize || 10) /
          cameraFrameSpec.zoom /
          Math.min(1, Math.max(0.1, appCtx.threeCamera.userData.viewportAspect || 1))
      : ((snapshotPerspectiveCamera.aspect = appCtx.threeCamera.userData.viewportAspect || 1),
        (snapshotPerspectiveCamera.zoom = cameraFrameSpec.zoom),
        snapshotPerspectiveCamera.setFocalLength(cameraFrameSpec.focalLength || 50),
        2 *
          new ns2.Vector3()
            .fromArray(cameraFrameSpec.position)
            .distanceTo(new ns2.Vector3().fromArray(cameraFrameSpec.target)) *
          Math.tan(ns2.MathUtils.degToRad(snapshotPerspectiveCamera.getEffectiveFOV()) / 2))
  }
  function syncSnapshotCamera() {
    if (!ctx.cameraMotionSpec) return
    const syncSnapshotCameraCameraTargetDistance = Math.max(
        0.000001,
        appCtx.threeCamera.position.distanceTo(appCtx.orbitControls.target),
      ),
      snapshotSceneHeight = Math.max(0.000001, ctx.cameraMotionSpec.height),
      viewportAspect = appCtx.threeCamera.userData.viewportAspect || 1,
      weight = ctx.cameraMotionSpec.weight,
      view = appCtx.threeCamera.view,
      view2 = snapshotOrthoCamera.view,
      isViewEqual =
        view === view2 ||
        (view &&
          view2 &&
          view.enabled === view2.enabled &&
          view.fullWidth === view2.fullWidth &&
          view.fullHeight === view2.fullHeight &&
          view.offsetX === view2.offsetX &&
          view.offsetY === view2.offsetY &&
          view.width === view2.width &&
          view.height === view2.height)
    if (
      cameraSyncState.motion === ctx.cameraMotionSpec &&
      cameraSyncState.camera === appCtx.threeCamera &&
      cameraSyncState.distance === syncSnapshotCameraCameraTargetDistance &&
      cameraSyncState.height === snapshotSceneHeight &&
      cameraSyncState.aspect === viewportAspect &&
      cameraSyncState.weight === weight &&
      cameraSyncState.near === appCtx.threeCamera.near &&
      cameraSyncState.far === appCtx.threeCamera.far &&
      isViewEqual &&
      cameraSyncState.matrix.equals(appCtx.threeCamera.projectionMatrix)
    )
      return
    Object.assign(snapshotOrthoCamera, {
      left: (-snapshotSceneHeight * viewportAspect) / 2,
      right: (snapshotSceneHeight * viewportAspect) / 2,
      top: snapshotSceneHeight / 2,
      bottom: -snapshotSceneHeight / 2,
      near: appCtx.threeCamera.near,
      far: appCtx.threeCamera.far,
      zoom: 1,
    }),
      Object.assign(snapshotPerspectiveCamera, {
        fov: ns2.MathUtils.radToDeg(2 * Math.atan(snapshotSceneHeight / (2 * syncSnapshotCameraCameraTargetDistance))),
        aspect: viewportAspect,
        near: appCtx.threeCamera.near,
        far: appCtx.threeCamera.far,
        zoom: 1,
      })
    for (const cameraForProjection of [snapshotOrthoCamera, snapshotPerspectiveCamera])
      (cameraForProjection.view = appCtx.threeCamera.view
        ? {
            ...appCtx.threeCamera.view,
          }
        : null),
        cameraForProjection.updateProjectionMatrix()
    const elements = snapshotOrthoCamera.projectionMatrix.elements,
      elements2 = snapshotPerspectiveCamera.projectionMatrix.elements
    for (let matrixUpdateIndex = 0; matrixUpdateIndex < 16; matrixUpdateIndex++)
      appCtx.threeCamera.projectionMatrix.elements[matrixUpdateIndex] =
        elements[matrixUpdateIndex] * (1 - weight) +
        (elements2[matrixUpdateIndex] / syncSnapshotCameraCameraTargetDistance) * weight
    appCtx.threeCamera.projectionMatrixInverse.copy(appCtx.threeCamera.projectionMatrix).invert(),
      (cameraSyncState.motion = ctx.cameraMotionSpec),
      (cameraSyncState.camera = appCtx.threeCamera),
      (cameraSyncState.distance = syncSnapshotCameraCameraTargetDistance),
      (cameraSyncState.height = snapshotSceneHeight),
      (cameraSyncState.aspect = viewportAspect),
      (cameraSyncState.weight = weight),
      (cameraSyncState.near = appCtx.threeCamera.near),
      (cameraSyncState.far = appCtx.threeCamera.far),
      cameraSyncState.matrix.copy(appCtx.threeCamera.projectionMatrix)
  }
  const lightTransitionsByLight = new Map(),
    lightTransitionsByKey = new Map()
  ctx.runStudioRenderLoopLightsByItemKey = new Map()
  ctx.lightRecordsByItemKey = new Map()
  const controlsRestoreOptions = {
    restore: () => sampleLightTransitions(performance.now(), true),
  }
  function applyLightTransitionFrame(runStudioRenderLoopFrameTimestamp: any) {
    if (
      (ctx.presentationHandle !== null && window.clearTimeout(ctx.presentationHandle),
      (ctx.presentationHandle = null),
      runStudioRenderLoopFrameTimestamp)
    ) {
      if (appCtx.isPrewarming) return
      ;(appCtx.isPrewarming = true),
        (appCtx.samplingWindowStartMs = 0),
        updateShadowState(true, {
          preserveLightCache: true,
        })
    } else
      appCtx.isPrewarming &&
        (ctx.presentationHandle = window.setTimeout(() => {
          ;(ctx.presentationHandle = null),
            (appCtx.isPrewarming = false),
            resetFrameSamples(),
            (appCtx.samplingWindowStartMs = 0),
            updateShadowState(appCtx.isRenderSuppressed, {
              preserveLightCache: true,
            })
        }, 140))
  }
  function normalizeLightBrightness(runStudioRenderLoopLightObject: any, brightnessPercent: any) {
    const normalizeLightBrightnessLightBrightnessRatio = clamp2(finite2(brightnessPercent, 0), 0, 150) / 100
    return lightBrightnessResponse(
      runStudioRenderLoopLightObject.type,
      normalizeLightBrightnessLightBrightnessRatio,
      isEmbedStageMode,
    )
  }
  function applySpotLightState(spotLightUpdater: any, spotLightState: any) {
    ;(spotLightUpdater.intensity = spotLightState.intensity),
      spotLightUpdater.color.fromArray(spotLightState.color),
      (spotLightUpdater.visible = spotLightState.intensity > 0.000001 || !spotLightState.complete),
      syncStripFixture(spotLightUpdater)
  }
  function sampleLightTransitions(transitionTimestamp: any, immediateTransition = false) {
    if (appCtx.prewarmState === controlsRestoreOptions) {
      if (
        ((ctx.pendingCameraState !== appCtx.sceneRootNode ||
          ctx.pendingTransitionSpec !== appCtx.sceneRootNode?.children[0]) &&
          ((ctx.pendingCameraState = appCtx.sceneRootNode),
          (ctx.pendingTransitionSpec = appCtx.sceneRootNode?.children[0]),
          (ctx.runStudioRenderLoopLightsByItemKey = buildLightCacheMap()),
          (ctx.lightRecordsByItemKey = new Map(
            collectLampEntries().map((lightRecordEntry: any) => [lightRecordEntry.itemKey, lightRecordEntry]),
          )),
          (ctx.shouldResetCamera = true)),
        immediateTransition || ctx.shouldResetCamera)
      )
        for (const [lightItemKey, groupedLights] of ctx.runStudioRenderLoopLightsByItemKey) {
          const lightRecord = ctx.lightRecordsByItemKey.get(lightItemKey)
          if (!lightRecord) continue
          const shouldLightBeOn = lightRecord.group?.enabled !== false && lightRecord.item.lightBrightness > 0
          for (const managedLight of groupedLights)
            (managedLight.intensity = shouldLightBeOn ? finite2(managedLight.userData.lightOnIntensity, 0) : 0),
              (managedLight.visible = shouldLightBeOn),
              managedLight.color.setHex(
                lightEffectColorHex2(lightRecord.item.lightTemperature, lightRecord.item.lightColorRgb),
              ),
              syncStripFixture(managedLight)
        }
      ctx.shouldResetCamera = false
    }
    for (const [transitionLight, lightTransition] of lightTransitionsByLight)
      applySpotLightState(transitionLight, sampleLightTransition2(lightTransition, transitionTimestamp))
  }
  function sampleTransitionProgress(sampledTransition: any, sampleTimestamp: any) {
    const transitionProgress = sampledTransition.duration
      ? clamp2((sampleTimestamp - sampledTransition.started) / sampledTransition.duration, 0, 1)
      : 1
    return (
      sampledTransition.from +
      (sampledTransition.to - sampledTransition.from) *
        transitionProgress *
        transitionProgress *
        (3 - 2 * transitionProgress)
    )
  }
  function onLightsChanged() {
    ctx.renderTickCounter && cancelAnimationFrame(ctx.renderTickCounter),
      (ctx.renderTickCounter = 0),
      lightTransitionsByKey.clear(),
      (appCtx.isPrecompilePending = false)
  }
  function resetLightTransitions(changedTimestamp: any) {
    if (
      ((ctx.renderTickCounter = 0),
      !appCtx.isCacheReady || appCtx.isFrameDirty || previewLightCacheCanvasElement.hidden || appCtx.prewarmState)
    ) {
      onLightsChanged()
      return
    }
    for (const [resetLight, resetTransition] of lightTransitionsByKey)
      appCtx.lightGainByFloor.set(resetLight, sampleTransitionProgress(resetTransition, changedTimestamp)),
        changedTimestamp >= resetTransition.started + resetTransition.duration &&
          lightTransitionsByKey.delete(resetLight)
    ;(appCtx.isPrecompilePending = lightTransitionsByKey.size > 0),
      restoreLightVisibility(),
      lightTransitionsByKey.size && (ctx.renderTickCounter = requestAnimationFrame(resetLightTransitions))
  }
  function applyLightStates(lightStateMap: any, applyTimestamp: any, lightApplyOptions: any) {
    if (
      !appCtx.isCacheReady ||
      appCtx.isFrameDirty ||
      appCtx.isCapturingLights ||
      previewLightCacheCanvasElement.hidden ||
      appCtx.prewarmState ||
      ctx.isSnapshotMode ||
      ctx.isViewTransitioning
    )
      return false
    const visibleLightEntries = [...lightStateMap.values()].filter(
      (floorLightEntry) => getPreviewFloorMode() === 'all' || floorLightEntry.floorId === appCtx.activeFloorId,
    )
    if (
      !visibleLightEntries.every(
        (lightStateEntry) =>
          !lightStateEntry.colorChanged &&
          lightStateEntry.previousBrightness === lightStateEntry.item.lightBrightness &&
          lightStateEntry.previousKelvin === lightStateEntry.item.lightTemperature &&
          appCtx.lightGroupCacheByFloor.has(
            composeLightGroupKey(lightStateEntry.floorId, lightStateEntry.item.lightGroupId),
          ),
      )
    )
      return false
    const applyNow = performance.now()
    for (const appliedLightState of visibleLightEntries) {
      const es2 = composeLightGroupKey(appliedLightState.floorId, appliedLightState.item.lightGroupId),
        existingLightTransition = lightTransitionsByKey.get(es2),
        lightOnProgress = existingLightTransition
          ? sampleTransitionProgress(existingLightTransition, applyNow)
          : finite2(appCtx.lightGainByFloor.get(es2), appliedLightState.wasOn ? 1 : 0)
      lightTransitionsByKey.set(es2, {
        from: lightOnProgress,
        to: appliedLightState.isOn ? 1 : 0,
        started: applyNow,
        duration: lightTransitionDurationMs2(
          appliedLightState.wasOn,
          appliedLightState.isOn,
          appliedLightState.fadeDuration,
          {
            ...lightApplyOptions,
            immediate: applyTimestamp,
          },
        ),
      })
    }
    return (ctx.renderTickCounter && cancelAnimationFrame(ctx.renderTickCounter), resetLightTransitions(applyNow), true)
  }
  function resetLightEffectStates() {
    const previousTransitionsByKey = new Map(lightTransitionsByKey)
    onLightsChanged(),
      (appCtx.prewarmState = controlsRestoreOptions),
      ctx.overviewTimeoutHandle !== null && window.clearTimeout(ctx.overviewTimeoutHandle),
      (ctx.overviewTimeoutHandle = null),
      window.clearTimeout(appCtx.renderCommitTimeoutId),
      (appCtx.renderCommitTimeoutId = null),
      (appCtx.modelRevisionCounter += 1),
      (appCtx.isFrameDirty = true),
      appCtx.isCapturingLights || restorePreviewAfterFade(),
      setFadeOverlay(false)
    const fr3 = collectLampEntries()
    ;(ctx.runStudioRenderLoopLightsByItemKey = ensureLightCache(fr3)),
      (ctx.lightRecordsByItemKey = new Map(
        fr3.map((resetRecordEntry: any) => [resetRecordEntry.itemKey, resetRecordEntry]),
      )),
      (ctx.pendingCameraState = appCtx.sceneRootNode),
      (ctx.pendingTransitionSpec = appCtx.sceneRootNode?.children[0]),
      (ctx.shouldResetCamera = true)
    const resetNow = performance.now()
    for (const resetRecord of fr3) {
      const previousTransition = previousTransitionsByKey.get(resetRecord.groupKey)
      if (!previousTransition) continue
      const resetProgress = sampleTransitionProgress(previousTransition, resetNow)
      for (const restoredLight of ctx.runStudioRenderLoopLightsByItemKey.get(resetRecord.itemKey) || []) {
        const resetLightEffectStatesLightOnIntensity = finite2(restoredLight.userData.lightOnIntensity, 0),
          array = restoredLight.color.toArray()
        lightTransitionsByLight.set(
          restoredLight,
          createLightTransition2(
            {
              intensity: resetLightEffectStatesLightOnIntensity * resetProgress,
              color: array,
            },
            {
              intensity: resetLightEffectStatesLightOnIntensity * previousTransition.to,
              color: array,
            },
            resetNow,
            Math.max(0, previousTransition.started + previousTransition.duration - resetNow),
          ),
        )
      }
    }
    return (
      lightTransitionsByLight.size &&
        !ctx.reflectionPassCounter &&
        (ctx.reflectionPassCounter = requestAnimationFrame(checkTransitionsSettled)),
      requestStudioRender(),
      ctx.runStudioRenderLoopLightsByItemKey
    )
  }
  function scheduleControlsRestore() {
    if (
      ((ctx.overviewTimeoutHandle = null),
      !(
        appCtx.isEnvironmentActive ||
        appCtx.isCurtainMoving ||
        appCtx.isVacuumMoving ||
        appCtx.isBackgroundMoving ||
        ctx.isSnapshotMode ||
        ctx.isViewTransitioning ||
        lightTransitionsByLight.size ||
        appCtx.prewarmState !== controlsRestoreOptions
      ))
    ) {
      if (appCtx.isCapturingLights || appCtx.isPrewarming) {
        ctx.overviewTimeoutHandle = window.setTimeout(scheduleControlsRestore, 60)
        return
      }
      ;(appCtx.prewarmState = null), areLightsEnabled() && ((appCtx.isFrameDirty = true), scheduleStudioRender(0))
    }
  }
  function checkTransitionsSettled(controlsTimestamp: any) {
    ;(ctx.reflectionPassCounter = 0), sampleLightTransitions(controlsTimestamp)
    let hasPendingTransition = false
    for (const [pendingLight, pendingTransition] of lightTransitionsByLight)
      controlsTimestamp - pendingTransition.started < pendingTransition.duration ||
        (lightTransitionsByLight.delete(pendingLight), pendingLight.visible || (hasPendingTransition = true))
    hasPendingTransition &&
      (setupSceneShadows(appCtx.sceneRootNode, {
        rebuildAtlas: false,
      }),
      scheduleLightPrecompile()),
      renderStudioFrame(),
      lightTransitionsByLight.size
        ? (ctx.reflectionPassCounter = requestAnimationFrame(checkTransitionsSettled))
        : (applyLightTransitionFrame(false),
          appCtx.prewarmState === controlsRestoreOptions &&
            (ctx.overviewTimeoutHandle = window.setTimeout(scheduleControlsRestore, 180)))
  }
  function hasActiveLightTransition() {
    if (!appCtx.sceneRootNode || !appCtx.threeScene) {
      // 回收顺序里 renderer/scene 可能已被置空：此时绝不能继续 setupSceneShadows，
      // 只把定时器与过渡表收干净，避免 SPA 内离开 /3d-studio 时读空 sceneRootNode。
      ctx.reflectionPassCounter && cancelAnimationFrame(ctx.reflectionPassCounter)
      ctx.overviewTimeoutHandle !== null && window.clearTimeout(ctx.overviewTimeoutHandle)
      ctx.presentationHandle !== null && window.clearTimeout(ctx.presentationHandle)
      ctx.reflectionPassCounter = 0
      ctx.overviewTimeoutHandle = null
      ctx.presentationHandle = null
      lightTransitionsByLight.clear()
      ctx.isViewTransitioning = false
      return
    }
    onLightsChanged(),
      ctx.reflectionPassCounter && cancelAnimationFrame(ctx.reflectionPassCounter),
      ctx.overviewTimeoutHandle !== null && window.clearTimeout(ctx.overviewTimeoutHandle),
      ctx.presentationHandle !== null && window.clearTimeout(ctx.presentationHandle),
      (ctx.reflectionPassCounter = 0),
      (ctx.overviewTimeoutHandle = null),
      (ctx.presentationHandle = null),
      (appCtx.isPrewarming = false)
    for (const [activeLight, activeTransition] of lightTransitionsByLight)
      applySpotLightState(activeLight, {
        ...activeTransition.to,
        complete: true,
      })
    lightTransitionsByLight.clear(),
      (ctx.isViewTransitioning = false),
      ctx.runStudioRenderLoopLightsByItemKey.clear(),
      ctx.lightRecordsByItemKey.clear(),
      appCtx.prewarmState === controlsRestoreOptions && (appCtx.prewarmState = null)
  }
  // 暴露给 bootStudio 的 innerCleanup：SPA 内卸载时先结算灯光过渡，再释放 renderer。
  ;(appCtx as { settleLightTransitions?: () => void }).settleLightTransitions = hasActiveLightTransition
  const weakMap = new WeakMap()
  function applyLightEffects(lightEffectEntries: any, lightEffectOptions: LightEffectOptions = {}) {
    const lightEffectsByKey = new Map(
        lightEffectEntries.map((lightEffectEntry: any) => [
          composeItemKey(lightEffectEntry.floorId, lightEffectEntry.groupId),
          lightEffectEntry,
        ]),
      ),
      isPartialUpdate = lightEffectOptions.partial === true
    ;(lightEffectEntries = isPartialUpdate
      ? [...lightEffectsByKey.values()]
      : appCtx.studioProject.floors.flatMap((effectFloor: any) =>
          (effectFloor.scene.lightGroups || []).map(
            (effectGroup: any) =>
              lightEffectsByKey.get(composeItemKey(effectFloor.id, effectGroup.id)) || {
                floorId: effectFloor.id,
                groupId: effectGroup.id,
                on: false,
                brightnessSupported: false,
                temperatureSupported: false,
              },
          ),
        )),
      ctx.isPresentationRunning ||
        ((ctx.isPresentationRunning = true), bindNamedPageHideOnce(pageHideBindings, hasActiveLightTransition))
    const isImmediateTransition =
        lightEffectOptions.immediate === true ||
        !ctx.isEntranceComplete ||
        window.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
      pendingEffectsByKey = new Map(),
      floorsByFloorId = new Map(
        appCtx.studioProject.floors.map((lightEffectOptionsFloorEntry: any) => [
          lightEffectOptionsFloorEntry.id,
          lightEffectOptionsFloorEntry,
        ]),
      ),
      lightEffectBucketsByFloor = new Map()
    for (const lightEffect of lightEffectEntries) {
      const lightEffectState = mapLightEffectState2(lightEffect),
        effectFloorRecord = floorsByFloorId.get(lightEffect.floorId) as any
      if (!effectFloorRecord) continue
      let lightEffectBucket = lightEffectBucketsByFloor.get(effectFloorRecord)
      if (!lightEffectBucket) {
        lightEffectBucket = {
          groups: new Map(
            (effectFloorRecord.scene.lightGroups || []).map((bucketGroup: any) => [bucketGroup.id, bucketGroup]),
          ),
          items: new Map(),
        }
        for (const effectSceneItem of effectFloorRecord.scene.items)
          if (lampItemTypeSet.has(effectSceneItem.type)) {
            const bucketItems = lightEffectBucket.items.get(effectSceneItem.lightGroupId) || []
            bucketItems.push(effectSceneItem), lightEffectBucket.items.set(effectSceneItem.lightGroupId, bucketItems)
          }
        lightEffectBucketsByFloor.set(effectFloorRecord, lightEffectBucket)
      }
      const effectLightGroup = lightEffectBucket.groups.get(lightEffect.groupId)
      if (!effectLightGroup) continue
      const isLightGroupEnabled = effectLightGroup.enabled !== false,
        isLightOn = lightEffect.on === true
      effectLightGroup.enabled = isLightOn
      for (const effectLightItem of lightEffectBucket.items.get(effectLightGroup.id) || []) {
        const lightBrightness = effectLightItem.lightBrightness,
          lightTemperature = effectLightItem.lightTemperature,
          lightColorRgb = effectLightItem.lightColorRgb
        weakMap.has(effectLightItem) ||
          weakMap.set(effectLightItem, {
            brightness: lightBrightness,
            kelvin: lightTemperature,
          })
        const previousLightValue = weakMap.get(effectLightItem)
        Number.isFinite(lightEffectState.brightness)
          ? (effectLightItem.lightBrightness = lightEffectState.brightness)
          : lightEffect.brightnessSupported === false &&
            (effectLightItem.lightBrightness = previousLightValue.brightness),
          Number.isFinite(lightEffectState.kelvin)
            ? (effectLightItem.lightTemperature = lightEffectState.kelvin)
            : lightEffect.temperatureSupported === false &&
              (effectLightItem.lightTemperature = previousLightValue.kelvin),
          (effectLightItem.lightColorRgb = lightEffectState.colorRgb || null)
        const hasLightColorChanged = String(lightColorRgb || []) !== String(effectLightItem.lightColorRgb || [])
        ;(!ctx.hasControlsRestored &&
          !hasLightColorChanged &&
          isLightGroupEnabled === isLightOn &&
          lightBrightness === effectLightItem.lightBrightness &&
          lightTemperature === effectLightItem.lightTemperature) ||
          pendingEffectsByKey.set(composeItemKey(effectFloorRecord.id, effectLightItem.id), {
            item: effectLightItem,
            floorId: effectFloorRecord.id,
            wasOn: isLightGroupEnabled,
            isOn: isLightOn,
            previousBrightness: lightBrightness,
            previousKelvin: lightTemperature,
            previousColorRgb: lightColorRgb,
            colorChanged: hasLightColorChanged,
            fadeDuration: lightEffect.fadeDuration,
          })
      }
    }
    if (
      (isPartialUpdate || ((ctx.isEntranceComplete = true), (ctx.hasControlsRestored = false)),
      !pendingEffectsByKey.size)
    )
      return
    const ht4 = areLightsEnabled()
    if (ht4 && applyLightStates(pendingEffectsByKey, isImmediateTransition, lightEffectOptions)) return
    let lightsByKey = buildLightCacheMap()
    const previousLightsByKey = lightsByKey
    const isSettledSurfaceShown = previewLightCacheCanvasElement.hidden !== true
    ht4 && isSettledSurfaceShown
      ? (lightsByKey = resetLightEffectStates())
      : [...pendingEffectsByKey.keys()].some((pendingLightKey) => !lightsByKey.has(pendingLightKey)) &&
        (lightsByKey = ensureLightCache(
          collectLampEntries().filter((trackedLightRecord: any) => pendingEffectsByKey.has(trackedLightRecord.itemKey)),
        ))
    let shouldRefreshLights = false
    const effectNow = performance.now()
    for (const [effectKey, effectState] of pendingEffectsByKey) {
      if (getPreviewFloorMode() !== 'all' && effectState.floorId !== appCtx.activeFloorId) continue
      const affectedLights = lightsByKey.get(effectKey)
      if (affectedLights?.length)
        for (const affectedLight of affectedLights) {
          const existingEffectTransition = lightTransitionsByLight.get(affectedLight),
            previousBrightnessRatio = normalizeLightBrightness(effectState.item, effectState.previousBrightness),
            baseLightIntensity =
              previousLightsByKey.get(effectKey)?.includes(affectedLight) &&
              previousBrightnessRatio > 1e-7 &&
              affectedLight.userData.lightOnIntensity > 0
                ? affectedLight.userData.lightOnIntensity / previousBrightnessRatio
                : computeDownlightRange(effectState.item),
            lightEffectOptionsTargetLightIntensity =
              baseLightIntensity * normalizeLightBrightness(effectState.item, effectState.item.lightBrightness),
            lightTargetState = {
              intensity: effectState.isOn ? lightEffectOptionsTargetLightIntensity : 0,
              color: new ns2.Color(
                lightEffectColorHex2(effectState.item.lightTemperature, effectState.item.lightColorRgb),
              ).toArray(),
            },
            currentTransitionSample = existingEffectTransition
              ? sampleLightTransition2(existingEffectTransition, effectNow)
              : null,
            lightStartState =
              !effectState.wasOn &&
              effectState.isOn &&
              (!currentTransitionSample || currentTransitionSample.intensity <= 0.000001)
                ? {
                    intensity: 0,
                    color: lightTargetState.color,
                  }
                : currentTransitionSample || {
                    intensity: ht4
                      ? effectState.wasOn
                        ? baseLightIntensity * previousBrightnessRatio
                        : 0
                      : affectedLight.intensity,
                    color: ht4
                      ? new ns2.Color(
                          lightEffectColorHex2(effectState.previousKelvin, effectState.previousColorRgb),
                        ).toArray()
                      : affectedLight.color.toArray(),
                  }
          ;(affectedLight.userData.lightOnIntensity = lightEffectOptionsTargetLightIntensity),
            (affectedLight.userData.lightBrightness = effectState.item.lightBrightness)
          const lightTransitionDurationMs = lightTransitionDurationMs2(
              effectState.wasOn,
              effectState.isOn,
              effectState.fadeDuration,
              {
                ...lightEffectOptions,
                immediate: isImmediateTransition,
                temperatureChanged:
                  effectState.colorChanged || effectState.previousKelvin !== effectState.item.lightTemperature,
              },
            ),
            newLightTransition = createLightTransition2(
              lightStartState,
              lightTargetState,
              effectNow,
              lightTransitionDurationMs,
            ),
            visible2 = affectedLight.visible
          applySpotLightState(affectedLight, sampleLightTransition2(newLightTransition, effectNow)),
            (shouldRefreshLights ||= visible2 !== affectedLight.visible),
            lightTransitionDurationMs
              ? lightTransitionsByLight.set(affectedLight, newLightTransition)
              : lightTransitionsByLight.delete(affectedLight)
        }
    }
    ht4 && sampleLightTransitions(effectNow),
      (shouldRefreshLights || ht4) &&
        setupSceneShadows(appCtx.sceneRootNode, {
          rebuildAtlas: false,
        }),
      shouldRefreshLights && scheduleLightPrecompile(),
      applyLightTransitionFrame(lightTransitionsByLight.size > 0),
      renderStudioFrame(),
      ctx.reflectionPassCounter ||
        (lightTransitionsByLight.size
          ? (ctx.reflectionPassCounter = requestAnimationFrame(checkTransitionsSettled))
          : ht4 && (ctx.overviewTimeoutHandle = window.setTimeout(scheduleControlsRestore, 100)))
  }
  const syncViewOffset = () => syncViewOffsetFor(appCtx, ctx, projectedScreenPoint, syncSnapshotCamera)
  const applyOrbitControlSettings = () => applyOrbitControlSettingsTo(appCtx, ctx)
  function planToWorldForFloor(
    runStudioRenderLoopTargetFloorId: any,
    targetPlanX: any,
    targetPlanY: any,
    floorElevation = 0.1,
  ) {
    const targetFloorRecord = appCtx.studioProject.floors.find(
      (matchingFloor: any) => matchingFloor.id === runStudioRenderLoopTargetFloorId,
    )
    if (!targetFloorRecord) return null
    const floorElevationFloorPixelsPerMeter = targetFloorRecord.scene.calibration?.pixelsPerMeter || 1
    if (getPreviewFloorMode() === 'all') {
      const sort9 = [...appCtx.studioProject.floors].sort(
          (firstElevationFloor, secondElevationFloor) => firstElevationFloor.elevation - secondElevationFloor.elevation,
        ),
        $a5 = planToWorldPoint(targetFloorRecord, {
          x: targetPlanX,
          y: targetPlanY,
        })
      return new ns2.Vector3(
        $a5.x,
        sort9.indexOf(targetFloorRecord) * appCtx.studioProject.previewFloorGap + floorElevation,
        $a5.z,
      )
    }
    const floorElevationFloorModelOrigin = sceneModelOrigin2(targetFloorRecord.scene, targetFloorRecord)
    return new ns2.Vector3(
      (targetPlanX - floorElevationFloorModelOrigin.x) / floorElevationFloorPixelsPerMeter,
      floorElevation,
      (targetPlanY - floorElevationFloorModelOrigin.y) / floorElevationFloorPixelsPerMeter,
    )
  }
  function cameraTargetForFloor(lookupFloorId: any) {
    if (!appCtx.studioProject.floors.some((presentFloor: any) => presentFloor.id === lookupFloorId)) return null
    const targetFloorPpm =
        appCtx.studioProject.floors.find((targetFloorEntry: any) => targetFloorEntry.id === lookupFloorId)?.scene
          .calibration?.pixelsPerMeter || 1,
      floorTargetPoint = planToWorldForFloor(lookupFloorId, 0, 0, 0)!
    return new ns2.Matrix4()
      .makeBasis(
        planToWorldForFloor(lookupFloorId, targetFloorPpm, 0, 0)!.sub(floorTargetPoint),
        new ns2.Vector3(0, 1, 0),
        planToWorldForFloor(lookupFloorId, 0, targetFloorPpm, 0)!.sub(floorTargetPoint),
      )
      .setPosition(floorTargetPoint)
  }
  function computeOverviewBox() {
    const ug3 = computeCourtyardBounds({
      physicalStack: appCtx.studioProject.uniformOverviewStack === true,
    })
    if (ug3) return ug3.getCenter(new ns2.Vector3())
    const isOverviewAllFloorsView = getPreviewFloorMode() === 'all'
    if (isOverviewAllFloorsView && appCtx.studioProject.floors.length < 2) return null
    const floors3 = isOverviewAllFloorsView
        ? appCtx.studioProject.floors
        : appCtx.studioProject.floors.filter((includedFloor: any) => includedFloor.id === appCtx.activeFloorId),
      computeOverviewBoxOverviewBoundsBox = new ns2.Box3()
    let maxFloorElevation = 0
    for (const computeOverviewBoxOverviewFloor of floors3)
      for (const overviewWall of computeOverviewBoxOverviewFloor.scene.walls || []) {
        for (const wallPlanPoint of [overviewWall.start, overviewWall.end]) {
          if (!wallPlanPoint || !Number.isFinite(wallPlanPoint.x) || !Number.isFinite(wallPlanPoint.y)) continue
          const $a6 = isOverviewAllFloorsView
            ? planToWorldPoint(computeOverviewBoxOverviewFloor, wallPlanPoint)
            : {
                x: wallPlanPoint.x,
                z: wallPlanPoint.y,
              }
          computeOverviewBoxOverviewBoundsBox.expandByPoint(new ns2.Vector3($a6.x, 0, $a6.z))
        }
        maxFloorElevation = Math.max(
          maxFloorElevation,
          finite2(overviewWall.height, computeOverviewBoxOverviewFloor.scene.settings?.wallHeight || 2.8),
        )
      }
    if (computeOverviewBoxOverviewBoundsBox.isEmpty()) return null
    const center = computeOverviewBoxOverviewBoundsBox.getCenter(new ns2.Vector3())
    if (isOverviewAllFloorsView) {
      const floorElevations = floors3.map((stackFloor: any) => stackFloor.elevation),
        overviewStackGap =
          appCtx.studioProject.uniformOverviewStack === true
            ? Math.max(...floorElevations) - Math.min(...floorElevations)
            : (appCtx.studioProject.floors.length - 1) * appCtx.studioProject.previewFloorGap
      return ((center.y = overviewStackGap / 2 + maxFloorElevation / 2), center)
    }
    return planToWorldForFloor(appCtx.activeFloorId, center.x, center.z, maxFloorElevation / 2)
  }
  function computeCameraTarget(targetVector: any) {
    const targetScopeKey = getPreviewFloorMode() === 'all' ? 'all' : appCtx.activeFloorId
    if (
      ctx.renderRootRef !== appCtx.sceneRootNode ||
      ctx.renderKeyRef !== appCtx.sceneRevisionCount ||
      ctx.renderViewRef !== targetScopeKey
    ) {
      const floorOverviewBox = computeOverviewBox(),
        computedSceneBounds = floorOverviewBox
          ? null
          : computeSceneBounds({
              excludeModelLayers: retainedLayerKeySet,
            })
      ;(ctx.renderRootRef = appCtx.sceneRootNode),
        (ctx.renderKeyRef = appCtx.sceneRevisionCount),
        (ctx.renderViewRef = targetScopeKey),
        (ctx.viewportBaseCamera =
          floorOverviewBox || (computedSceneBounds.isEmpty() ? null : computedSceneBounds.getCenter(new ns2.Vector3())))
    }
    return (ctx.viewportBaseCamera || targetVector).clone()
  }
  function configureOrbitControls() {
    if (
      (ctx.orbitTargetVector || (ctx.orbitTargetVector = computeCameraTarget(appCtx.orbitControls.target)),
      ctx.orbitTargetAnchor === appCtx.orbitControls)
    )
      return
    const configureOrbitControlsOrbitControls = appCtx.orbitControls,
      activeCamera = appCtx.threeCamera,
      bind2 = configureOrbitControlsOrbitControls.update.bind(configureOrbitControlsOrbitControls)
    ctx.orbitTargetAnchor = configureOrbitControlsOrbitControls
    const [orbitFrom, orbitDelta] = [new ns2.Quaternion(), new ns2.Quaternion()],
      [orbitOffset, orbitShift] = [new ns2.Vector3(), new ns2.Vector3()]
    let cachedOrbitShiftPivot: any = null,
      cachedOrbitShiftProject: any = null,
      cachedOrbitShiftScope: any = null,
      cachedOrbitShiftFloorGap: any = null,
      cachedOrbitShiftRuntimeSettings: any = null,
      cachedOrbitShiftOverview: any = null
    const panCameraForward = () => {
        if (
          !ctx.isPerspectiveCameraMode ||
          !activeCamera.isPerspectiveCamera ||
          !ctx.cameraForwardVector ||
          ctx.isSnapshotMode
        )
          return
        const normalize3 = configureOrbitControlsOrbitControls.target.clone().sub(activeCamera.position).normalize(),
          dot = ctx.cameraForwardVector.clone().sub(activeCamera.position).dot(normalize3)
        !Number.isFinite(dot) ||
          dot <= configureOrbitControlsOrbitControls.minDistance ||
          configureOrbitControlsOrbitControls.target.copy(activeCamera.position).addScaledVector(normalize3, dot)
      },
      bind3 = configureOrbitControlsOrbitControls._pan.bind(configureOrbitControlsOrbitControls)
    configureOrbitControlsOrbitControls._pan = (panDeltaX: any, panDeltaY: any) => {
      panCameraForward()
      const zoom = ctx.isPerspectiveCameraMode && activeCamera.isPerspectiveCamera ? activeCamera.zoom : 1
      return bind3(panDeltaX / zoom, panDeltaY / zoom)
    }
    for (const dollyMethodName of ['_dollyIn', '_dollyOut']) {
      const bind4 = configureOrbitControlsOrbitControls[dollyMethodName].bind(configureOrbitControlsOrbitControls)
      configureOrbitControlsOrbitControls[dollyMethodName] = (dollyDelta: any) => (
        panCameraForward(), bind4(dollyDelta)
      )
    }
    const queueControlsRestore = () => {
      appCtx.prewarmState === controlsRestoreOptions &&
        (ctx.overviewTimeoutHandle !== null && window.clearTimeout(ctx.overviewTimeoutHandle),
        (ctx.overviewTimeoutHandle = null),
        ctx.isViewTransitioning || (ctx.overviewTimeoutHandle = window.setTimeout(scheduleControlsRestore, 180)))
    }
    configureOrbitControlsOrbitControls.addEventListener('start', () => {
      ctx.isSnapshotMode || (ctx.isViewTransitioning = true)
    }),
      configureOrbitControlsOrbitControls.addEventListener('change', () => {
        ctx.isSnapshotMode ||
          (ctx.isViewTransitioning &&
            areLightsEnabled() &&
            appCtx.prewarmState !== controlsRestoreOptions &&
            (resetLightEffectStates(),
            sampleLightTransitions(performance.now()),
            setupSceneShadows(appCtx.sceneRootNode, {
              rebuildAtlas: false,
            })),
          queueControlsRestore())
      }),
      configureOrbitControlsOrbitControls.addEventListener('end', () => {
        ctx.isSnapshotMode || ((ctx.isViewTransitioning = false), queueControlsRestore())
      })
    let enabled2 = configureOrbitControlsOrbitControls.enabled
    Object.defineProperty(configureOrbitControlsOrbitControls, 'enabled', {
      configurable: true,
      get: () => ctx.isOrbitEnabled && !ctx.isSnapshotMode && enabled2,
      set: (controlsSetState) => {
        enabled2 = controlsSetState === true
      },
    }),
      Object.defineProperty(configureOrbitControlsOrbitControls, 'enableRotate', {
        configurable: true,
        get: () => true,
        set() {},
      }),
      (configureOrbitControlsOrbitControls.update = (controlsDeltaTime: any) => {
        if (
          ctx.isSnapshotMode ||
          configureOrbitControlsOrbitControls !== appCtx.orbitControls ||
          activeCamera !== appCtx.threeCamera
        )
          return false
        ctx.orbitTargetVector ||
          (ctx.orbitTargetVector = computeCameraTarget(configureOrbitControlsOrbitControls.target))
        const clone7 = orbitFrom.copy(activeCamera.quaternion)
        if (
          getCameraView() === 'top' &&
          (configureOrbitControlsOrbitControls._sphericalDelta.theta ||
            configureOrbitControlsOrbitControls._sphericalDelta.phi)
        ) {
          const sub2 = activeCamera.position.clone().sub(configureOrbitControlsOrbitControls.target),
            targetDistance = Math.max(sub2.length(), 0.001)
          if (Math.hypot(sub2.x, sub2.z) < targetDistance * 0.00001 && sub2.y > 0) {
            const quaternion = new ns2.Vector3(0, 1, 0).applyQuaternion(activeCamera.quaternion)
            ;(quaternion.y = 0),
              quaternion.normalize(),
              sub2.set(
                -quaternion.x * targetDistance * 0.000001,
                targetDistance,
                -quaternion.z * targetDistance * 0.000001,
              ),
              activeCamera.position.copy(configureOrbitControlsOrbitControls.target).add(sub2)
          }
          activeCamera.up.set(0, 1, 0),
            configureOrbitControlsOrbitControls._quat.identity(),
            configureOrbitControlsOrbitControls._quatInverse.identity(),
            configureOrbitControlsOrbitControls._spherical.setFromVector3(sub2),
            (configureOrbitControlsOrbitControls.minPolarAngle = 0),
            (configureOrbitControlsOrbitControls.maxPolarAngle = MAX_CAMERA_POLAR_ANGLE2),
            (configureOrbitControlsOrbitControls.minAzimuthAngle = -Infinity),
            (configureOrbitControlsOrbitControls.maxAzimuthAngle = Infinity),
            (cameraSettings().cameraView = 'free'),
            (activeCamera.userData.cameraView = 'free'),
            applyOrbitControlSettings()
        }
        const controlsUpdate = bind2(controlsDeltaTime)
        if (
          ctx.isSnapshotMode ||
          configureOrbitControlsOrbitControls !== appCtx.orbitControls ||
          activeCamera !== appCtx.threeCamera
        )
          return controlsUpdate
        if (ctx.isOrbitEnabled && clone7.angleTo(activeCamera.quaternion) > 1e-7) {
          const orbitShiftScope = getPreviewFloorMode(),
            orbitShiftFloorGap = appCtx.pendingRuntimeSettings
              ? appCtx.studioProject?.exportFloorGap
              : appCtx.studioProject?.previewFloorGap,
            isOverviewOrbitShift = !!(
              appCtx.pendingRuntimeSettings &&
              orbitShiftScope === 'all' &&
              appCtx.studioProject?.uniformOverviewStack
            )
          if (
            !cachedOrbitShiftPivot ||
            cachedOrbitShiftProject !== appCtx.studioProject ||
            cachedOrbitShiftScope !== orbitShiftScope ||
            cachedOrbitShiftFloorGap !== orbitShiftFloorGap ||
            cachedOrbitShiftRuntimeSettings !== appCtx.pendingRuntimeSettings ||
            cachedOrbitShiftOverview !== isOverviewOrbitShift
          ) {
            const overviewOrbitPivot = isOverviewOrbitShift ? appCtx.overviewStackController?.getOrbitPivot?.() : null,
              fallbackPivotCenter = overviewOrbitPivot ? null : computeOverviewBox(),
              fallbackPivotBounds =
                overviewOrbitPivot || fallbackPivotCenter
                  ? null
                  : appCtx.sceneRootNode
                    ? computeSceneBounds({
                        excludeModelLayers: new Set(['items', 'lights']),
                      })
                    : null
            ;(cachedOrbitShiftPivot =
              overviewOrbitPivot?.clone() ||
              fallbackPivotCenter?.clone() ||
              (fallbackPivotBounds && !fallbackPivotBounds.isEmpty()
                ? fallbackPivotBounds.getCenter(new ns2.Vector3())
                : configureOrbitControlsOrbitControls.target.clone())),
              (cachedOrbitShiftProject = appCtx.studioProject),
              (cachedOrbitShiftScope = orbitShiftScope),
              (cachedOrbitShiftFloorGap = orbitShiftFloorGap),
              (cachedOrbitShiftRuntimeSettings = appCtx.pendingRuntimeSettings),
              (cachedOrbitShiftOverview = isOverviewOrbitShift)
          }
          const multiply = orbitDelta.copy(activeCamera.quaternion).multiply(clone7.invert()),
            sub3 = orbitOffset.copy(cachedOrbitShiftPivot).sub(configureOrbitControlsOrbitControls.target),
            sub4 = orbitShift.copy(sub3).sub(sub3.applyQuaternion(multiply))
          return (
            activeCamera.position.add(sub4),
            configureOrbitControlsOrbitControls.target.add(sub4),
            constrainCameraPosition2(activeCamera.position, configureOrbitControlsOrbitControls.target),
            activeCamera.lookAt(configureOrbitControlsOrbitControls.target),
            activeCamera.updateMatrixWorld(),
            configureOrbitControlsOrbitControls.dispatchEvent({
              type: 'change',
            }),
            true
          )
        }
        return controlsUpdate
      })
  }
  ctx.reflectionModeIndex = isEmbeddedStage ? 0 : 1
  const reflectionMaterialsByMesh = new WeakMap()
  ctx.isReflectionEnabled = !isEmbeddedStage
  function applyReflectionVisibility() {
    if (!ctx.isReflectionEnabled) {
      for (const reflectionTarget of ctx.syncTargets)
        if (
          !(
            !reflectionTarget.userData?.floorPlanGroundShadow &&
            reflectionTarget.userData?.batchedWallContactShadowCount == null
          )
        ) {
          for (const reflectionMaterial of [reflectionTarget.material].flat().filter(Boolean))
            reflectionMaterialsByMesh.has(reflectionMaterial) ||
              reflectionMaterialsByMesh.set(reflectionMaterial, reflectionMaterial.opacity),
              (reflectionMaterial.opacity = reflectionMaterialsByMesh.get(reflectionMaterial) * ctx.reflectionModeIndex)
        }
      ctx.reflectionModeIndex === 1 && (ctx.isReflectionEnabled = true)
    }
  }
  function prepareReflectionTargets() {
    ;(ctx.cameraRootRef !== appCtx.sceneRootNode || ctx.cameraFirstChildRef !== appCtx.sceneRootNode?.children[0]) &&
      ((ctx.cameraRootRef = appCtx.sceneRootNode),
      (ctx.cameraFirstChildRef = appCtx.sceneRootNode?.children[0]),
      (ctx.syncTargets = []),
      appCtx.sceneRootNode?.traverse((reflectionNode: any) => {
        ;(['background', 'grid'].includes(reflectionNode.userData?.exportRole) ||
          reflectionNode.userData?.floorPlanGroundShadow === true ||
          reflectionNode.userData?.batchedWallContactShadowCount != null) &&
          ctx.syncTargets.push(reflectionNode)
      })),
      appCtx.backgroundController?.sync(ctx.syncTargets, ctx.isBackgroundVisible)
    for (const preparedReflectionTarget of ctx.syncTargets)
      preparedReflectionTarget.visible =
        ctx.isBackgroundVisible &&
        (!preparedReflectionTarget.userData.floorBackgroundHidden ||
          preparedReflectionTarget.userData.backgroundThemeKeepVisible === true) &&
        !preparedReflectionTarget.userData.backgroundThemeHidden
    applyReflectionVisibility()
  }
  const isRenderLoopPerformanceDiagnostics = hasPerformanceDiagnosticsFlag(),
    isBaselineGeometryMode = isRenderLoopPerformanceDiagnostics && urlFlag('geometry-detail') === 'baseline',
    reflectionDetail = createReflectionDetail2({
      THREE: ns2,
      includeRuntime: !isBaselineGeometryMode,
      worldError: 0.06,
      ratio: 0.1,
      runtimeWorldError: 0.025,
      requestFrame: () => {
        groundReflections.changed(), renderStudioFrame()
      },
    }),
    reflectionPasses = createReflectionPasses2({
      THREE: ns2,
      requestFrame: () => {
        groundReflections.changed(), renderStudioFrame()
      },
    })
  reflectionPasses.options.small = false
  const isReflectionDiagnosticsMode = hasPerformanceDiagnosticsFlag() && urlFlag('reflection-work') === 'baseline'
  ctx.previousReflectionEnabled = isEmbeddedStage
  ctx.isReflectionDisabled = !isEmbeddedStage
  ctx.reflectionDetailMode = isEmbeddedStage ? 0 : 1
  deps.studioReflectionDetailMode = ctx.reflectionDetailMode
  ctx.shouldStartPresentation = !isEmbeddedStage
  appCtx.regionLightController?.setPresentationGain(ctx.reflectionDetailMode),
    appCtx.regionLightController?.setShadowPresentationGain(ctx.reflectionModeIndex)
  const progressListenerSet = new Set<(progress: number) => void>(),
    startupPresentation = createStartupPresentation2({
      coverWindow: window.parent,
      waitForEffects: true,
      onPreparationFrame: (preparationFrame: any) =>
        appCtx.contactShadowController?.prepareDuringEntrance?.(preparationFrame),
      onProgress: (startupProgress: any) => {
        appCtx.overviewStackController?.setEntryProgress(startupProgress),
          appCtx.regionLightController?.setPresentationGain(startupProgress),
          renderStudioFrame()
      },
      onShadowsProgress: (shadowsProgress: any) => {
        shadowsProgress > 0 &&
          !ctx.hasEffectsPrepared &&
          ((ctx.hasEffectsPrepared = true), stageLoadTiming('shadows-reveal-start')),
          (ctx.reflectionModeIndex = shadowsProgress),
          appCtx.regionLightController?.setShadowPresentationGain(shadowsProgress),
          applyReflectionVisibility(),
          renderStudioFrame()
      },
      onEffectsProgress: (effectsProgress: any) => {
        effectsProgress > 0 &&
          !ctx.isStartupPresentationDone &&
          ((ctx.isStartupPresentationDone = true), stageLoadTiming('effects-reveal-start')),
          (ctx.reflectionDetailMode = effectsProgress),
          (deps.studioReflectionDetailMode = effectsProgress)
        for (const progressListener of progressListenerSet) progressListener(effectsProgress)
      },
      onComplete: () => {
        stageLoadTiming('entry-finished')
      },
      onMotionComplete: () => {
        stageLoadTiming('entry-motion-finished'),
          (ctx.isReflectionDisabled = true),
          appCtx.contactShadowController?.finishDeferredSurfaceBake?.(),
          renderStudioFrame()
      },
    })
  // F04：具名 pagehide —— 匿名 `once` 闭包在 SPA 卸载路径上摘不掉，会把整个渲染循环
  // 闭包（含 `appCtx` 与户型文档）留到整页卸载为止。改走 pageHideBindings，
  // 由 `createRenderLoopTeardown` 与 pagehide 共享同一个对称回收入口。
  bindNamedPageHideOnce(pageHideBindings, () => {
    progressListenerSet.clear(), startupPresentation.dispose()
  })
  const groundReflections = (appCtx.rendererLossHandler = createGroundReflections2({
      passes: reflectionPasses,
      detail: reflectionDetail,
      THREE: ns2,
      renderer: appCtx.threeRenderer,
      scene: appCtx.threeScene,
      ...interactionResourcePolicy.reflections,
      getRoot: () => appCtx.sceneRootNode,
      getSceneRevision: () => appCtx.sceneRevisionCount + ':' + appCtx.curtainFrameKey,
      floorLighting: isEmbedStageMode,
      persistentCache: isEmbedStageMode ? stageStartup2?.reflectionCache : null,
      getPersistentState: (floorId: any) => appCtx.regionLightController?.persistentKey?.(floorId),
      getPersistentMaterialState: (material: any) => ctx.floorRetentionService?.persistentMaterialKey?.(material),
      getFloorCamera: (floorCamera: any, cameraFloorId: any) =>
        appCtx.overviewStackController?.reflectionCamera(floorCamera, cameraFloorId) || floorCamera,
      cull: !isReflectionDiagnosticsMode,
      maxResumeCapturesPerFrame: 1,
      syncLighting: (lightingCamera: any) =>
        isReflectionDiagnosticsMode
          ? appCtx.regionLightController?.sync(lightingCamera, true)
          : appCtx.regionLightController?.syncCamera(lightingCamera),
      requestFrame: () => renderStudioFrame(),
      getStateKey: () =>
        [
          appCtx.sceneRevisionCount,
          appCtx.isEnvironmentActive,
          appCtx.studioProject.uniformOverviewStack === true,
          isEmbedStageMode ? '' : appCtx.modelRevisionCounter,
          appCtx.isCacheReady,
          appCtx.threeRenderer.toneMappingExposure,
        ].join('|'),
    })),
    floorEffectsQuery = urlFlag('floorEffects')
  ctx.previousReflectionEnabled && groundReflections.setSuspended(true)
  const applyMotionIdleQuality = createMotionIdleQualityApplier({
    appCtx,
    getAppearanceGroundReflection: () => ctx.appearanceGroundReflection,
    normalizeGroundReflection: normalizeGroundReflection2,
    groundReflections,
    renderStudioFrame,
  })
  const motionPresentation = createMotionPresentation2({
    reflections(reflectionsSuspended: any) {
      ;(ctx.shouldSuspendReflections = reflectionsSuspended),
        groundReflections.setSuspended?.(
          ctx.previousReflectionEnabled || ctx.isReflectionsSuspended || reflectionsSuspended,
          {
            fade: !ctx.isReflectionsSuspended && !ctx.previousReflectionEnabled,
          },
        )
      applyMotionIdleQuality(reflectionsSuspended)
    },
    shadows(shadowsEnabled: any) {
      appCtx.contactShadowController?.setVisibleFloor?.(getPreviewFloorMode() === 'all' ? null : appCtx.activeFloorId),
        appCtx.contactShadowController?.setMotion?.(shadowsEnabled)
    },
  })
  function applyShadowSettings(nextShadowsEnabled: any, prevShadowsEnabled: any) {
    const shadowSettingsChanged = nextShadowsEnabled && !prevShadowsEnabled
    ;(appCtx.threeRenderer.domElement.dataset.editorEffects = nextShadowsEnabled
      ? prevShadowsEnabled
        ? 'light-preview'
        : 'paused'
      : 'runtime'),
      ctx.isReflectionsSuspended !== shadowSettingsChanged &&
        ((ctx.isReflectionsSuspended = shadowSettingsChanged),
        groundReflections.setSuspended?.(
          ctx.previousReflectionEnabled || ctx.isReflectionsSuspended || ctx.shouldSuspendReflections,
        ),
        renderStudioFrame())
  }
  const We3 = (isEmbedStageMode || floorEffectsQuery === 'follow') && floorEffectsQuery !== 'deferred'
  const shadowIntensitiesByLight = new Map()
  const muteShadowCasters = createShadowCasterMuter(appCtx, shadowIntensitiesByLight)
  function setShadowsEnabled(shadowEnabledFlag: any) {
    if (ctx.hasShadowBoost !== shadowEnabledFlag) {
      if (((ctx.hasShadowBoost = shadowEnabledFlag), We3)) {
        shadowEnabledFlag && (ctx.isShadowBoostActive = appCtx.threeRenderer.shadowMap.autoUpdate),
          (appCtx.threeRenderer.shadowMap.autoUpdate = shadowEnabledFlag || ctx.isShadowBoostActive),
          (appCtx.threeRenderer.shadowMap.needsUpdate = true),
          appCtx.regionLightController?.setMotion?.(shadowEnabledFlag, true)
        applyMotionIdleQuality(shadowEnabledFlag)
        return
      }
      shadowEnabledFlag
        ? ((ctx.shadowBoostStart = null),
          (ctx.isShadowBoostActive = appCtx.threeRenderer.shadowMap.autoUpdate),
          (appCtx.threeRenderer.shadowMap.autoUpdate = false),
          (appCtx.threeRenderer.shadowMap.needsUpdate = false),
          muteShadowCasters())
        : ((appCtx.threeRenderer.shadowMap.autoUpdate = ctx.isShadowBoostActive),
          (appCtx.threeRenderer.shadowMap.needsUpdate = true),
          (ctx.shadowBoostStart = performance.now())),
        appCtx.regionLightController?.setMotion?.(shadowEnabledFlag),
        applyMotionIdleQuality(shadowEnabledFlag)
    }
  }
  function updateShadowBoost() {
    if (ctx.hasShadowBoost || ctx.shadowBoostStart === null) return
    const shadowBoostProgress = Math.min(1, (performance.now() - ctx.shadowBoostStart) / 280)
    for (const [boostedLight, baselineIntensity] of shadowIntensitiesByLight)
      boostedLight.intensity = baselineIntensity * shadowBoostProgress
    shadowBoostProgress < 1 ? renderStudioFrame() : (shadowIntensitiesByLight.clear(), (ctx.shadowBoostStart = null))
  }
  const scheduleTask = (schedulerKey: any, schedulerWork: any) =>
    typeof measureFloorSwitchPhase == 'function'
      ? measureFloorSwitchPhase(schedulerKey, schedulerWork)
      : schedulerWork()
  function suspendReflections(suspendedFlag: any) {
    motionPresentation.floor(suspendedFlag), setShadowsEnabled(suspendedFlag)
  }
  const floorTransition = createFloorTransition2({
      THREE: ns2,
      getRoot: () => appCtx.sceneRootNode,
      dispose: disposeObjectTree,
      release: retainFloorNode,
      suspendReflections: suspendReflections,
      invalidate: (invalidatedFloorId) => {
        invalidatedFloorId &&
          ((ctx.orbitTargetVector = null),
          (ctx.renderRootRef = null),
          (ctx.renderKeyRef = undefined),
          (ctx.viewportBaseCamera = null),
          configureOrbitControls()),
          We3 && !invalidatedFloorId && computeSceneExtent(),
          refreshSceneRender(
            invalidatedFloorId
              ? {
                  scene: true,
                  shadows: true,
                }
              : {
                  preserveLightCache: true,
                },
          )
      },
    }),
    recordsByFloorId = new Map()
  function invalidateFloorTransition(resolvedFloorId: any) {
    const floorTransitionRecord = floorTransition.records.find(
      (transitionRecord: any) => transitionRecord.id === resolvedFloorId,
    )
    if (floorTransitionRecord)
      return (
        floorTransitionRecord.node.updateWorldMatrix(true, false),
        floorTransitionRecord.node.matrixWorld.clone().multiply(floorTransitionRecord.baseFrame)
      )
    const sceneSnapshotKeys = [
      appCtx.sceneRootNode,
      appCtx.studioProject,
      appCtx.sceneRevisionCount,
      getPreviewFloorMode(),
      appCtx.studioProject.previewFloorGap,
    ]
    return (
      sceneSnapshotKeys.some(
        (snapshotItem, snapshotIndex) => snapshotItem !== ctx.previousSceneSnapshot[snapshotIndex],
      ) && ((ctx.previousSceneSnapshot = sceneSnapshotKeys), recordsByFloorId.clear()),
      recordsByFloorId.has(resolvedFloorId) ||
        recordsByFloorId.set(resolvedFloorId, cameraTargetForFloor(resolvedFloorId)),
      recordsByFloorId.get(resolvedFloorId)
    )
  }
  appCtx.contactShadowController?.setFrameProvider?.(invalidateFloorTransition),
    appCtx.regionLightController?.setMotionTransformProvider?.((motionNode: any) => {
      const motionRecord = floorTransition.records.find((motionRecordEntry: any) => motionRecordEntry.id === motionNode)
      return motionRecord
        ? (motionRecord.node.updateWorldMatrix(true, false),
          (motionRecord.lightingTransform ||= new ns2.Matrix4())
            .copy(motionRecord.node.matrixWorld)
            .invert()
            .premultiply(appCtx.sceneRootNode.matrixWorld))
        : null
    }),
    // F04：具名 pagehide；仍挂在逗号表达式链里，不能写成语句式 `;(`，否则 TS1109。
    bindNamedPageHideOnce(pageHideBindings, () => {
      floorTransition.finish(), trimRetainedFloors()
    }),
    bindNamedPageHideOnce(pageHideBindings, () => groundReflections.dispose())
  const { previousOnBeforeRender: onBeforeRender, disposeReflectionProbeMesh } = attachReflectionProbeMesh({
    THREE: ns2 as unknown as Parameters<typeof attachReflectionProbeMesh>[0]['THREE'],
    threeScene: appCtx.threeScene,
    pageHideBindings,
    shouldRefreshGeometry: () => ctx.shouldRefreshGeometry,
    hasShadowBoost: () => ctx.hasShadowBoost,
    setShouldRefreshGeometry: (value) => {
      ctx.shouldRefreshGeometry = value
    },
    lightPrecompileController: appCtx.lightPrecompileController,
    sceneRootNode: appCtx.sceneRootNode,
    geometryBoxes: ctx.geometryBoxes,
  })
  const syncSceneTextureAnisotropy = createSceneTextureAnisotropySync(appCtx)
  appCtx.threeScene.onBeforeRender = function (...renderArgs: any[]) {
    if (groundReflections.stats.inCapture) {
      isReflectionDiagnosticsMode && appCtx.regionLightController?.sync(renderArgs[2], true)
      return
    }
    groundReflections.setInsideEnabled?.(getPreviewFloorMode() !== 'all')
    syncSceneTextureAnisotropy()
    if (
      (updateShadowBoost(),
      ctx.reflectionDetailMode === 0 && ctx.releaseStartupDeviceSync?.(),
      ctx.hasShadowBoost || scheduleTask('curtains', () => ctx.releaseCurtains?.()),
      scheduleTask('television-screens', () => ctx.releaseTelevisionScreens?.()),
      ctx.shouldRefreshGeometry && !ctx.hasShadowBoost)
    ) {
      ;(ctx.geometryRootRef !== appCtx.sceneRootNode || ctx.geometryKeyRef !== appCtx.sceneRevisionCount) &&
        ((ctx.geometryRootRef = appCtx.sceneRootNode),
        (ctx.geometryKeyRef = appCtx.sceneRevisionCount),
        (ctx.shadowLights = []),
        (ctx.geometryBoxes = []),
        appCtx.sceneRootNode?.updateWorldMatrix(true, true),
        appCtx.sceneRootNode?.traverse((probeNode: any) => {
          probeNode.userData?.environmentModelType === 'curtain' &&
            ctx.geometryBoxes.push(new ns2.Box3().setFromObject(probeNode))
        }),
        appCtx.threeScene.traverse((sceneShadowNode: any) => {
          sceneShadowNode.isLight &&
            sceneShadowNode.castShadow &&
            sceneShadowNode.shadow &&
            ctx.shadowLights.push(sceneShadowNode)
        }))
      for (const shadowUpdateLight of ctx.shadowLights) shadowUpdateLight.shadow.needsUpdate = true
      appCtx.contactShadowController?.invalidate(ctx.invalidationBounds, true)
    }
    if (
      (scheduleTask('lighting-and-contact', () => onBeforeRender?.apply(this, renderArgs)),
      ctx.hasShadowBoost ||
        (ctx.floorRetentionService?.setRoot(
          appCtx.sceneRootNode,
          appCtx.sceneRevisionCount + ':' + appCtx.curtainFrameKey,
        ),
        ctx.sceneRetentionService?.setRoot(appCtx.sceneRootNode, appCtx.sceneRevisionCount)),
      prepareReflectionTargets(),
      syncViewOffset(),
      ctx.previousReflectionEnabled &&
        ctx.isReflectionDisabled &&
        !appCtx.contactShadowController?.isPending?.() &&
        !appCtx.contactShadowController?.hasPendingSurfaces?.() &&
        ((ctx.previousReflectionEnabled = false),
        groundReflections.setSuspended(ctx.isReflectionsSuspended || ctx.shouldSuspendReflections, {
          fadeIn: true,
        }),
        groundReflections.changed(),
        stageLoadTiming('surface-shadows-ready'),
        startupPresentation.shadowsReady()),
      !ctx.previousReflectionEnabled &&
        (!appCtx.threeRenderer.getRenderTarget() || appCtx.shadowAtlasCanvas?.isScreenPass) &&
        (scheduleTask('reflections', () => {
          const renderGroundReflections = () =>
            groundReflections.render(renderArgs[2], {
              worldMatricesCurrent: true,
            })
          ctx.reflectionDetailMode < 1 && appCtx.regionLightController
            ? appCtx.regionLightController.withPresentationGain(1, renderGroundReflections)
            : renderGroundReflections()
        }),
        ctx.isReflectionDisabled &&
          !ctx.isShadowReady &&
          groundReflections.isPrepared() &&
          ((ctx.isShadowReady = true), stageLoadTiming('reflections-ready'), startupPresentation.effectsReady()),
        isRenderLoopPerformanceDiagnostics || isRenderStatsTest))
    ) {
      const reflectionStatsJson = JSON.stringify({
        ...groundReflections.stats,
        detail: reflectionDetail?.stats,
      })
      appCtx.threeRenderer.domElement.dataset.reflectionStats !== reflectionStatsJson &&
        (appCtx.threeRenderer.domElement.dataset.reflectionStats = reflectionStatsJson)
    }
    renderArgs[2] === appCtx.threeCamera &&
      (!appCtx.threeRenderer.getRenderTarget() || appCtx.shadowAtlasCanvas?.isScreenPass) &&
      (overviewDetail.prepare(appCtx.sceneRootNode, appCtx.sceneRevisionCount),
      overviewDetail.begin(renderArgs[2]),
      isInteractionBatchesEnabled() &&
        (deps.interactionBatches.prepare(
          appCtx.sceneRootNode,
          appCtx.sceneRevisionCount + ':' + appCtx.curtainFrameKey,
        ),
        // 预热必须在 `begin()` 之前：`begin()` 会隐藏原始网格并挂上代理，
        // 而预热是靠遍历原始网格来收集候选的（隐藏了就会被判定为不可见）。
        deps.interactionBatches.prewarm(
          collectInteractionFloorRoots(),
          appCtx.sceneRevisionCount + ':' + appCtx.curtainFrameKey,
        ),
        deps.interactionBatches.begin(renderArgs[2]),
        (isRenderLoopPerformanceDiagnostics || isRenderStatsTest) &&
          (appCtx.threeRenderer.domElement.dataset.interactionBatchStats = JSON.stringify(
            deps.interactionBatches.stats,
          ))),
      isRenderLoopPerformanceDiagnostics &&
        (appCtx.threeRenderer.domElement.dataset.overviewDetailStats = JSON.stringify(overviewDetail.stats)))
  }
  const overviewDetail = createOverviewDetail2({
    THREE: ns2,
    renderer: appCtx.threeRenderer,
    scene: appCtx.threeScene,
    getCamera: () => appCtx.threeCamera,
    getFloorId: overviewFloorId2,
    getFloorCamera: (overviewCamera, overviewFloorId) =>
      appCtx.overviewStackController?.cameraForFloor(overviewFloorId2(overviewCamera), overviewFloorId) ||
      overviewFloorId,
    enabled: () =>
      !isBaselineGeometryMode &&
      getPreviewFloorMode() === 'all' &&
      !ctx.isPerspectiveCameraMode &&
      !ctx.stereoSampleIndex &&
      !ctx.isRenderLoopOverviewMode &&
      !ctx.hasShadowBoost &&
      ctx.isReflectionDisabled &&
      ctx.reflectionDetailMode === 1 &&
      !appCtx.pendingRuntimeSettings &&
      (!appCtx.threeRenderer.getRenderTarget() || appCtx.shadowAtlasCanvas?.isScreenPass),
    requestFrame: () => {
      appCtx.compiledShaderCache?.clear(), renderStudioFrame()
    },
  })
  bindNamedPageHideOnce(pageHideBindings, () => overviewDetail.dispose())
  /** 交互批处理：仅嵌入式 stage、高细节、非诊断模式与 `?interaction-batches=baseline` 关闭时启用。 */
  function isInteractionBatchesEnabled() {
    return (
      !isBaselineGeometryMode &&
      ctx.reflectionDetailMode === 1 &&
      !appCtx.pendingRuntimeSettings &&
      urlFlag('interaction-batches') !== 'baseline'
    )
  }
  /** 预热的目标：每层一个根节点（总览模式下是 `sceneRootNode` 下带 `floorId` 的子节点）。 */
  function collectInteractionFloorRoots() {
    const sceneRoot = appCtx.sceneRootNode
    if (!sceneRoot) return []
    const floorRoots = sceneRoot.children.filter((child: { userData?: { floorId?: unknown } }) =>
      Boolean(child?.userData?.floorId),
    )
    return floorRoots.length ? floorRoots : [sceneRoot]
  }
  deps.interactionBatches = createInteractionBatches2({
    THREE: ns2 as unknown as Parameters<typeof createInteractionBatches2>[0]['THREE'],
    renderer: appCtx.threeRenderer,
    scene: appCtx.threeScene,
    isDynamicObject: (sceneNode: any) => effectCache?.isDynamicObject(sceneNode) === true,
    getCamera: (sceneNode: any, floorCamera: any) =>
      appCtx.overviewStackController?.cameraForFloor(sceneNode.userData?.environmentFloorId, floorCamera) ||
      floorCamera,
    materialState: (material: any) => ctx.floorRetentionService?.persistentMaterialKey?.(material) ?? null,
    /**
     * 静态版本号必须与 `prepare()` 收到的 token 完全一致（同一次场景重建 / 同一段幕布动画）：
     * 令牌变了 `prepare` 已经清空并重扫，令牌没变说明场景静态没动，`begin` 就可以跳过逐网格校验。
     * 位移、材质、可见性变化都会推高 `sceneRevisionCount` 或换掉 `curtainFrameKey`。
     */
    getStaticRevision: () => appCtx.sceneRevisionCount + ':' + appCtx.curtainFrameKey,
    /** 分片烘焙只在页面可见、没有预置运行时设置时推进（后台标签页不烧 CPU）。 */
    available: () => !document.hidden && !appCtx.isPrewarming && !appCtx.isRenderSuppressed,
    idleAvailable: () =>
      !document.hidden && !appCtx.pendingRuntimeSettings && !appCtx.isPrewarming && !appCtx.isRenderSuppressed,
    requestFrame: () => requestStudioRender(),
  })
  bindNamedPageHideOnce(pageHideBindings, () => deps.interactionBatches?.dispose())
  const onAfterRender = appCtx.threeScene.onAfterRender
  appCtx.threeScene.onAfterRender = function (...afterRenderArgs: any[]) {
    onAfterRender?.apply(this, afterRenderArgs),
      ctx.isShadowReady &&
        ctx.reflectionDetailMode === 1 &&
        afterRenderArgs[2] === appCtx.threeCamera &&
        (!appCtx.threeRenderer.getRenderTarget() || appCtx.shadowAtlasCanvas?.isScreenPass) &&
        (appCtx.contactShadowController?.allowPersistence?.(), groundReflections.allowPersistence()),
      !ctx.shouldStartPresentation &&
        afterRenderArgs[2] === appCtx.threeCamera &&
        ctx.reflectionModeIndex > 0 &&
        ((ctx.shouldStartPresentation = true), renderStudioFrame())
  }
  function buildCameraPose(poseTarget = appCtx.orbitControls.target.clone()) {
    const clone8 = appCtx.threeCamera.position.clone()
    appCtx.orbitControls.dispose(),
      (appCtx.orbitControls = createOrbitControls(appCtx.threeCamera)),
      appCtx.threeCamera.position.copy(clone8),
      appCtx.orbitControls.target.copy(poseTarget)
    const poseDistance = Math.max(clone8.distanceTo(poseTarget), 0.001)
    ;(appCtx.orbitControls.minDistance = Math.min(ctx.isPerspectiveCameraMode ? 0.1 : 2, poseDistance)),
      (appCtx.orbitControls.maxDistance = Math.max(100, poseDistance * 2)),
      (appCtx.orbitControls.minZoom = Math.min(ORBIT_MIN_ZOOM, appCtx.threeCamera.zoom)),
      (appCtx.orbitControls.maxZoom = Math.max(
        ctx.isPerspectiveCameraMode ? CAMERA_ZOOM_MAX : ORBIT_MAX_ZOOM,
        appCtx.threeCamera.zoom,
      )),
      (appCtx.orbitControls.maxPolarAngle = MAX_CAMERA_POLAR_ANGLE2),
      (appCtx.orbitControls.enableRotate = true),
      (appCtx.orbitControls.enabled = ctx.isOrbitEnabled),
      appCtx.orbitControls.update(),
      applyOrbitControlSettings(),
      configureOrbitControls(),
      syncViewOffset(),
      appCtx.threeCamera.updateMatrixWorld()
  }
  const teardownRenderLoop = createRenderLoopTeardown({
    state: ctx,
    appCtx,
    groundReflections,
    progressListeners: progressListenerSet,
    subsystems: [
      startupPresentation,
      groundReflections,
      overviewDetail,
      deps.interactionBatches,
      // SPA 卸载路径也要跑完 pagehide 那条路做的事（见 attachReflectionProbeMesh 的注释）：
      // 只摘处理器不执行它，探针与保留楼层会留到场景被整体 GC 为止。
      { dispose: disposeReflectionProbeMesh },
      {
        dispose: () => {
          floorTransition.finish()
          trimRetainedFloors()
        },
      },
    ],
    releaseInteractionBatches: () => ((deps.interactionBatches = null), undefined),
    pageHideHandlers: pageHideBindings,
  })
  return {
    /** 显式回收本次渲染循环持有的资源（SPA 路由切换不触发 pagehide）。 */
    dispose: teardownRenderLoop,
    reportLifecycle(lifecycleEvent: any, lifecycleDetail: any) {
      emitRuntimeDiagnostic(lifecycleEvent, lifecycleDetail)
    },
    onCameraChange(changedCamera: any) {
      const domElement9 = appCtx.threeRenderer.domElement
      return (
        domElement9.addEventListener('hb-i3d-camera-frame', changedCamera),
        () => domElement9.removeEventListener('hb-i3d-camera-frame', changedCamera)
      )
    },
    createFrameLoop: (frameLoopCallback: any) => createDemandFrameLoop2(frameLoopCallback),
    /** 舞台把分类过渡采样器挂进来，渲染环每帧回报一次 GL 耗时。 */
    setCategoryDiagnostics(categoryDiagnostics: any) {
      appCtx.categoryDiagnostics = categoryDiagnostics
    },
    setPresentedVisible(presentedVisible: any) {
      appCtx.threeRenderer.domElement.dispatchEvent?.(
        new CustomEvent('hb-i3d-parent-visibility', {
          detail: presentedVisible === true,
        }),
      )
    },
    THREE: ns2,
    constrainCameraPose: constrainCameraPose2,
    container: selectElement('#preview-3d'),
    canvas: appCtx.threeRenderer.domElement,
    groundReflections,
    invalidateReflections(reflectionInvalidateReason: any) {
      groundReflections.changed(reflectionInvalidateReason)
    },
    get modelRoot() {
      return appCtx.sceneRootNode
    },
    get retainedModelRoots() {
      return [...retainedFloorsByKey.values()].map((environmentEntry) => environmentEntry.node)
    },
    get overlayScene() {
      return appCtx.threeScene
    },
    get backgroundFloor() {
      return getPreviewFloorMode() === 'all' ? 'all' : appCtx.activeFloorId
    },
    get backgroundFloorTransition() {
      return floorTransition.active && ctx.unusedRenderState
        ? {
            from: ctx.unusedRenderState,
            amount: ctx.unusedRenderCounter,
          }
        : null
    },
    get sceneRevision() {
      return appCtx.sceneRevisionCount
    },
    get environmentRevision() {
      return appCtx.sceneRevisionCount + ':' + appCtx.curtainFrameKey
    },
    prepareEnvironmentMaterials() {
      appCtx.regionLightController?.prepareMaterials()
    },
    setEnvironmentScene(environmentScene: any) {
      ctx.floorRetentionService = environmentScene
    },
    setEnvironmentAirflow(environmentAirflow: any) {
      ctx.sceneRetentionService = environmentAirflow
    },
    setCurtainSync(curtainSync: any) {
      ctx.releaseCurtains = curtainSync
    },
    setTelevisionSync(televisionSync: any) {
      ctx.releaseTelevisionScreens = televisionSync
    },
    setStartupDeviceSync(startupDeviceSync: any) {
      ctx.releaseStartupDeviceSync = startupDeviceSync
    },
    curtainFrame({
      key: curtainKey,
      structure: curtainStructure,
      floorIds: curtainFloorIds = [],
      moving: runStudioRenderLoopIsCurtainMoving,
    }: any) {
      const hasCurtainKeyChanged = curtainKey !== appCtx.curtainStructureJson,
        Dr2 = appCtx.isCurtainMoving
      if (!(!hasCurtainKeyChanged && Dr2 === runStudioRenderLoopIsCurtainMoving)) {
        if (hasCurtainKeyChanged)
          try {
            const parseCurtainFrame = (curtainPayloadJson: any) => {
                const curtainPanelsByKey = new Map()
                for (const curtainEntryPair of JSON.parse(curtainPayloadJson)) {
                  const curtainEntryValue = curtainEntryPair[1]
                  curtainPanelsByKey.has(curtainEntryValue) || curtainPanelsByKey.set(curtainEntryValue, []),
                    curtainPanelsByKey.get(curtainEntryValue).push(curtainEntryPair)
                }
                return curtainPanelsByKey
              },
              previousCurtainPanels = parseCurtainFrame(appCtx.curtainStructureJson),
              currentCurtainPanels = parseCurtainFrame(curtainKey)
            groundReflections.changed(
              [...new Set([...previousCurtainPanels.keys(), ...currentCurtainPanels.keys()])].filter(
                (curtainPanelKey) =>
                  JSON.stringify(previousCurtainPanels.get(curtainPanelKey)) !==
                  JSON.stringify(currentCurtainPanels.get(curtainPanelKey)),
              ),
            )
          } catch {
            groundReflections.changed(curtainFloorIds)
          }
        curtainStructure !== appCtx.curtainFrameKey &&
          (appCtx.lightPrecompileController?.prepareRoot(appCtx.sceneRootNode),
          appCtx.regionLightController?.invalidate()),
          (ctx.invalidationBounds = [...new Set([...ctx.backgroundBoundaries, ...curtainFloorIds])]),
          (ctx.backgroundBoundaries = curtainFloorIds),
          (hasCurtainKeyChanged || runStudioRenderLoopIsCurtainMoving) &&
            (Dr2 || (resetLightEffectStates(), sampleLightTransitions(performance.now(), true)),
            hasCurtainKeyChanged && (ctx.shouldRefreshGeometry = true),
            (appCtx.modelRevisionCounter += 1),
            (appCtx.isFrameDirty = true),
            setFadeOverlay(false)),
          (appCtx.curtainStructureJson = curtainKey),
          (appCtx.isCurtainMoving = runStudioRenderLoopIsCurtainMoving),
          (appCtx.curtainFrameKey = curtainStructure),
          runStudioRenderLoopIsCurtainMoving || scheduleControlsRestore(),
          renderStudioFrame()
      }
    },
    requestRender() {
      refreshSceneRender({
        preserveLightCache: true,
      })
    },
    /**
     * 重新应用像素比（屏幕 DPR × 渲染分辨率，含兼容模式封顶）。
     *
     * 为什么不依赖「舞台自己发现」：像素比只在建渲染器 / 外观设置变化时才重算，而
     * 「兼容模式被宿主关掉」这件事发生在**另一个文档**里。舞台内的 `storage` 监听在
     * 实测中并不总会触发（同一份事件能被我注入的探针收到，画质却不重算），于是退出
     * 兼容模式后要等下一次外观同步（约 10s）才真正变清晰 —— 用户会以为按钮没生效。
     *
     * 必须先作废判定缓存：`computeRenderPixelRatio` 走 `isStudioCompatMode()`，那个
     * 结论缓存了 5s；开关刚变的瞬间重算会读到旧值，消息就成了空操作。
     */
    refreshRenderQuality() {
      if (!appCtx.threeRenderer) return
      invalidateStudioCompatDecisionCache()
      appCtx.threeRenderer.setPixelRatio(computeRenderPixelRatio())
      resizeStudioRenderer()
      renderStudioFrame()
    },
    /** 动态体（电视画面/喷雾/流光）发生变化：下一帧强制重建静态帧缓存。 */
    requestEffectRender() {
      appCtx.compiledShaderCache?.clear(),
        (deps.shouldForceEffectFrame = true),
        (appCtx.isLightCacheReady = true),
        appCtx.lightingScheduler?.wake()
    },
    /** 登记某组动态对象：它们变化时只重绘叠加层，不重算静态帧。 */
    setDynamicRenderObjects(renderObjectKey: any, renderObjects: any[] = []) {
      effectCache?.setDynamicObjects(renderObjectKey, renderObjects) && renderStudioFrame()
    },
    requestDynamicRender() {
      isEmbeddedStage
        ? (appCtx.compiledShaderCache?.clear(),
          (deps.shouldForceEffectFrame = true),
          (appCtx.isLightCacheReady = true),
          appCtx.lightingScheduler?.wake())
        : refreshSceneRender({
            preserveLightCache: true,
          })
    },
    setBackgroundTheme(backgroundTheme: any) {
      ;(appCtx.backgroundController = backgroundTheme), prepareReflectionTargets()
    },
    backgroundFrame(backgroundValue: any, { separate: separateBackground = false } = {}) {
      const isBackgroundEnabled = backgroundValue === true
      isBackgroundEnabled !== appCtx.isBackgroundMoving &&
        ((appCtx.isBackgroundMoving = isBackgroundEnabled),
        isEmbedStageMode ||
          (isBackgroundEnabled
            ? (resetLightEffectStates(), sampleLightTransitions(performance.now(), true))
            : (appCtx.modelRevisionCounter++, (appCtx.isFrameDirty = true), scheduleControlsRestore()))),
        separateBackground && isBackgroundEnabled
          ? ((appCtx.isLightCacheDeferred = true), appCtx.lightingScheduler?.wake())
          : renderStudioFrame()
    },
    setVacuumMoving(vacuumMoving: any) {
      const isVacuumMovingRequested = vacuumMoving === true
      isVacuumMovingRequested !== appCtx.isVacuumMoving &&
        ((appCtx.isVacuumMoving = isVacuumMovingRequested),
        appCtx.vacuumMoveCount++,
        isVacuumMovingRequested
          ? (resetLightEffectStates(), sampleLightTransitions(performance.now(), true))
          : (appCtx.modelRevisionCounter++, (appCtx.isFrameDirty = true), scheduleControlsRestore()),
        renderStudioFrame())
    },
    setLockMoving(lockMoving: any) {
      const isLockMovingRequested = lockMoving === true
      isLockMovingRequested !== appCtx.isLockMoving &&
        ((appCtx.isLockMoving = isLockMovingRequested),
        appCtx.lockMoveCount++,
        isLockMovingRequested
          ? (resetLightEffectStates(), sampleLightTransitions(performance.now(), true))
          : (appCtx.modelRevisionCounter++, (appCtx.isFrameDirty = true), scheduleControlsRestore()),
        renderStudioFrame())
    },
    environmentModelPose(environmentPose: any, poseFloorId: any) {
      let poseRoot: any
      if (
        (appCtx.sceneRootNode?.traverse((poseCandidateNode: any) => {
          poseCandidateNode.userData?.environmentFloorId === environmentPose &&
            poseCandidateNode.userData?.environmentModelId === poseFloorId &&
            (poseRoot = poseCandidateNode)
        }),
        !poseRoot)
      )
        return null
      ;(poseRoot = poseRoot.userData.vacuumMobileRoot || poseRoot), poseRoot.updateWorldMatrix(true, true)
      const poseBoundsBox = new ns2.Box3(),
        poseResultBox = new ns2.Box3()
      return (
        poseRoot.traverse((poseMesh: any) => {
          if (!(!poseMesh.isMesh || !poseMesh.geometry)) {
            for (
              let poseAncestorNode = poseMesh;
              poseAncestorNode && poseAncestorNode !== poseRoot;
              poseAncestorNode = poseAncestorNode.parent
            )
              if (poseAncestorNode.userData?.environmentEffect) return
            poseMesh.geometry.computeBoundingBox(),
              poseMesh.geometry.boundingBox &&
                poseBoundsBox.union(
                  poseResultBox.copy(poseMesh.geometry.boundingBox).applyMatrix4(poseMesh.matrixWorld),
                )
          }
        }),
        poseBoundsBox.isEmpty()
          ? null
          : {
              center: poseBoundsBox.getCenter(new ns2.Vector3()).toArray(),
              size: poseBoundsBox.getSize(new ns2.Vector3()).toArray(),
              forward: new ns2.Vector3(0, 0, 1).transformDirection(poseRoot.matrixWorld).toArray(),
            }
      )
    },
    setEnvironmentActive(environmentActive: any) {
      const isEnvironmentActiveRequested = environmentActive === true
      isEnvironmentActiveRequested !== appCtx.isEnvironmentActive &&
        (isEnvironmentActiveRequested && (resetLightEffectStates(), sampleLightTransitions(performance.now(), true)),
        (appCtx.isEnvironmentActive = isEnvironmentActiveRequested),
        isEnvironmentActiveRequested || scheduleControlsRestore(),
        refreshSceneRender())
    },
    pickEnvironmentModel(pointerClientX: any, pointerClientY: any, pickFloorEntries: any[] = [], pickSpreadRadius = 0) {
      if (!appCtx.sceneRootNode || !pickFloorEntries.length) return null
      const canvasClientRect = appCtx.threeRenderer.domElement.getBoundingClientRect()
      if (!canvasClientRect.width || !canvasClientRect.height) return null
      // 模型键用拼接而不是每次 JSON.stringify([...])：命中路径上每 mesh 会算 3~4 次，
      // 3000+ draw call 的场景里这是纯字符串分配开销。
      const environmentModelKey = (floorId: any, modelId: any) => `${floorId}\u0000${modelId}`
      const usedModelKeySet = new Set(
          pickFloorEntries.map((usedModelEntry) => environmentModelKey(usedModelEntry.floorId, usedModelEntry.modelId)),
        ),
        entriesByMesh = new Map(),
        pickableMeshes: any = [],
        visitedModelKeySet = new Set()
      appCtx.sceneRootNode.updateWorldMatrix(true, true),
        appCtx.threeCamera.updateMatrixWorld(),
        appCtx.sceneRootNode.traverse((pickMesh: any) => {
          if (!pickMesh.isMesh) return
          let currentPickEntry: any = null
          for (let pickAncestorNode = pickMesh; pickAncestorNode; pickAncestorNode = pickAncestorNode.parent) {
            if (!pickAncestorNode.visible || pickAncestorNode.userData?.environmentEffect) return
            !currentPickEntry &&
              pickAncestorNode.userData?.environmentModelId &&
              (currentPickEntry = {
                modelId: pickAncestorNode.userData.environmentModelId,
                floorId: pickAncestorNode.userData.environmentFloorId,
              })
          }
          !currentPickEntry ||
            !usedModelKeySet.has(environmentModelKey(currentPickEntry.floorId, currentPickEntry.modelId)) ||
            !(Array.isArray(pickMesh.material) ? pickMesh.material : [pickMesh.material]).some(
              (renderableNode: any) =>
                renderableNode && renderableNode.visible !== false && renderableNode.opacity !== 0,
            ) ||
            (entriesByMesh.set(pickMesh, currentPickEntry),
            pickableMeshes.push(pickMesh),
            pickMesh.userData?.curtainMotionPanel &&
              visitedModelKeySet.add(environmentModelKey(currentPickEntry.floorId, currentPickEntry.modelId)))
        })
      const renderedMeshes = pickableMeshes.filter((filterMesh: any) => {
          const meshEntry = entriesByMesh.get(filterMesh)
          return (
            !visitedModelKeySet.has(environmentModelKey(meshEntry.floorId, meshEntry.modelId)) ||
            filterMesh.userData?.curtainMotionPanel
          )
        }),
        pickRaycaster = new ns2.Raycaster(),
        clampedSpreadRadius = Math.max(0, Math.min(12, pickSpreadRadius)),
        sampleOffsets = [
          [0, 0],
          ...(clampedSpreadRadius
            ? [
                [clampedSpreadRadius, 0],
                [-clampedSpreadRadius, 0],
                [0, clampedSpreadRadius],
                [0, -clampedSpreadRadius],
                [clampedSpreadRadius * 0.7, clampedSpreadRadius * 0.7],
                [-clampedSpreadRadius * 0.7, clampedSpreadRadius * 0.7],
                [clampedSpreadRadius * 0.7, -clampedSpreadRadius * 0.7],
                [-clampedSpreadRadius * 0.7, -clampedSpreadRadius * 0.7],
              ]
            : []),
        ],
        objectsByMesh = new Map()
      for (const raycastMesh of renderedMeshes) {
        const floorId = entriesByMesh.get(raycastMesh).floorId
        objectsByMesh.has(floorId) || objectsByMesh.set(floorId, []), objectsByMesh.get(floorId).push(raycastMesh)
      }
      for (const [sampleOffsetX, sampleOffsetY] of sampleOffsets) {
        const sampleNdcPoint = new ns2.Vector2(
          ((pointerClientX + sampleOffsetX - canvasClientRect.left) / canvasClientRect.width) * 2 - 1,
          1 - ((pointerClientY + sampleOffsetY - canvasClientRect.top) / canvasClientRect.height) * 2,
        )
        let nearestHit: any = null
        for (const [raycastObject, raycastTargets] of objectsByMesh) {
          appCtx.overviewStackController
            ? appCtx.overviewStackController.rayForFloor(raycastObject, sampleNdcPoint, pickRaycaster)
            : pickRaycaster.setFromCamera(sampleNdcPoint, appCtx.threeCamera)
          for (const rayIntersection of pickRaycaster.intersectObjects(raycastTargets, false)) {
            const hitMaterialSource = (rayIntersection.object as ns2.Mesh).material,
              hitMaterial = Array.isArray(hitMaterialSource)
                ? hitMaterialSource[rayIntersection.face?.materialIndex || 0]
                : hitMaterialSource
            hitMaterial?.visible !== false &&
              hitMaterial?.opacity !== 0 &&
              (!nearestHit || rayIntersection.distance < nearestHit.distance) &&
              (nearestHit = rayIntersection)
          }
        }
        if (nearestHit) return entriesByMesh.get(nearestHit.object)
      }
      return null
    },
    get camera() {
      return appCtx.threeCamera
    },
    presentationCamera(presentationCameraRoot: any) {
      if (typeof presentationCameraRoot != 'string')
        for (
          let presentationAncestor = presentationCameraRoot;
          presentationAncestor;
          presentationAncestor = presentationAncestor.parent
        ) {
          const presentationFloorId =
            presentationAncestor.userData?.floorId ||
            presentationAncestor.userData?.environmentFloorId ||
            presentationAncestor.userData?.regionFloorId
          if (presentationFloorId) {
            presentationCameraRoot = String(presentationFloorId)
            break
          }
        }
      return appCtx.overviewStackController?.cameraForFloor(presentationCameraRoot) || appCtx.threeCamera
    },
    presentationRay(rayCamera: any, rayClientX: any, rayClientY: any) {
      return appCtx.overviewStackController
        ? appCtx.overviewStackController.rayForFloor(rayCamera, rayClientX, rayClientY)
        : (rayClientY.setFromCamera(rayClientX, appCtx.threeCamera), rayClientY)
    },
    get controls() {
      return appCtx.orbitControls
    },
    get document() {
      return appCtx.studioProject
    },
    get defaults() {
      return DEFAULT_BASE_LIGHTING2
    },
    get regionLighting() {
      return appCtx.regionLightController
    },
    invalidateRegionLighting() {
      appCtx.regionLightController?.sync(appCtx.threeCamera), renderStudioFrame()
    },
    transformCamera(cameraFromState: any, cameraToState: any, immediateCameraTransform = false) {
      return transformSceneCamera2(cameraFromState, zn4, appCtx.studioProject, cameraToState, immediateCameraTransform)
    },
    async readSceneUpdate(sceneUpdatePayload: any) {
      const sceneUpdateParams = new URLSearchParams(window.location.search),
        sceneUpdateQuery = new URLSearchParams({
          projectId: sceneUpdateParams.get('projectId') || '',
          since: currentSceneSyncSinceKey(),
        }),
        sceneUpdateResponse = await withRequestTimeout2(
          15000,
          async (sceneUpdatePayloadAbortSignal) => {
            const sceneUpdateFetchResponse = await fetch(
              '/api/v1/modules/interaction3d/scenes/' +
                encodeURIComponent(sceneUpdateParams.get('sceneId') || '') +
                '/current?' +
                sceneUpdateQuery,
              {
                credentials: 'same-origin',
                signal: sceneUpdatePayloadAbortSignal,
              },
            )
            if (sceneUpdateFetchResponse.status === 204) return null
            if (!sceneUpdateFetchResponse.ok) throw new Error(await sceneSyncFailureMessage(sceneUpdateFetchResponse))
            return sceneUpdateFetchResponse.json()
          },
          sceneUpdatePayload,
        )
      if (!sceneUpdateResponse) return null
      const remoteSceneDocument = normalizeStudioDocument(sceneUpdateResponse.scene, studioDocumentDeps())
      // C4：决策是纯函数（只读运行时快照与脏标记），不读写 loadedDraft / 保存版本线。
      const sceneSyncDecision = studioSceneSyncController.decide(remoteSceneDocument)
      if (sceneSyncDecision.kind === 'deferred') return null
      if (sceneSyncDecision.kind === 'ignored') {
        // embedded 预览永不参与同步；「无视觉变化」说明内容已一致，推进游标避免重复传输。
        if (sceneSyncDecision.reason === 'no-visual-change') rememberSceneSyncKey(sceneUpdateResponse)
        return null
      }
      if (sceneSyncDecision.kind === 'full-reload' || sceneSyncDecision.kind === 'flush-then-reload') {
        // 全量推送：本地脏时先保存；冲突 / 保存失败时绝不覆盖本地运行时草稿。
        if (sceneSyncDecision.kind === 'flush-then-reload') {
          const sceneSyncFlushOutcome = await flushSceneSyncRuntime()
          if (sceneSyncFlushOutcome !== 'saved') return null
          // 保存成功后本地内容已经是服务端最新，而本轮载荷是保存前的陈旧快照；
          // 直接丢弃本轮，下一轮再比较（一致即 ignored），避免用旧载荷回滚本地。
          return null
        }
        // 本地干净：交回 stage 的 adopt 流程（replaceScene(full) → applyLoadedDraft），
        // 由它采纳新保存基线，同时保留相机 / 活动楼层 / 灯光过渡。
        rememberSceneSyncKey(sceneUpdateResponse)
        return { ...sceneUpdateResponse, scene: remoteSceneDocument }
      }
      // 非全量：只就地更新运行时楼层 / 灯光 / 楼层名，不碰 loadedDraft、dirty 与 revision。
      const sceneSyncOutcome = await studioSceneSyncController.handleRemoteScene(remoteSceneDocument)
      refreshAfterSceneSyncOutcome(sceneSyncOutcome)
      // 任何「已应用」的结果都要推进同步游标，包括只改了楼层名的 metadata-only：
      // 漏记会让同一份远端数据每一轮轮询都被判成新数据，反复 merge 并多打一次 getSceneBundle。
      if (
        sceneSyncOutcome.kind === 'merge-floors' ||
        sceneSyncOutcome.kind === 'lighting-only' ||
        sceneSyncOutcome.kind === 'metadata-only'
      )
        rememberSceneSyncKey(sceneUpdateResponse)
      return null
    },
    get savedScene() {
      return appCtx.loadedDraft
    },
    async replaceScene(replacementScene: any) {
      const zn6 = normalizeStudioDocument(replacementScene.scene, studioDocumentDeps()),
        replaceScenePlan = sceneUpdatePlan2(
          normalizeStudioDocument(appCtx.loadedDraft.scene, studioDocumentDeps()),
          zn6,
        )
      if (
        (floorTransition.finish(),
        trimRetainedFloors(
          // ``sceneUpdatePlan.floors`` 是**变化过**的楼层 id。缓存要保留的是
          // 「没变过」的那些 —— 传变化集合进来等于把该留的全丢掉、该丢的全留下。
          replaceScenePlan.full || replaceScenePlan.lighting
            ? null
            : new Set(
                (appCtx.studioProject?.scene?.floors || [])
                  .map((floorEntry: any) => String(floorEntry?.id ?? ''))
                  .filter((floorId: string) => floorId && !replaceScenePlan.floors.includes(floorId)),
              ),
        ),
        hasActiveLightTransition(),
        (ctx.cameraRestoreState = null),
        (ctx.orbitTargetVector = null),
        (ctx.renderRootRef = null),
        (ctx.renderKeyRef = undefined),
        (ctx.viewportBaseCamera = null),
        (ctx.isEntranceComplete = false),
        (ctx.hasControlsRestored = true),
        (ctx.cameraRootRef = null),
        (ctx.cameraFirstChildRef = null),
        !replaceScenePlan.full)
      ) {
        // 非全量（C4）：只就地合并受影响楼层与基础灯光（保留本地视图设置与灯组开关），
        // 绝不整体替换 studioProject，也**不改写 loadedDraft** —— 保存基线只由全量路径维护。
        const runtimeSceneProject = appCtx.studioProject
        ;(runtimeSceneProject.baseLighting = zn6.baseLighting),
          mergeFloors(runtimeSceneProject, zn6, replaceScenePlan.floors),
          ctx.overviewStackOption !== undefined && (runtimeSceneProject.uniformOverviewStack = ctx.overviewStackOption),
          (appCtx.studioState = getActiveFloor().scene),
          syncFloorGroups(new Set(replaceScenePlan.floors)),
          Promise.allSettled(preloadDefaultModels())
        return
      }
      await applyLoadedDraft(replacementScene),
        ctx.overviewStackOption !== undefined && (appCtx.studioProject.uniformOverviewStack = ctx.overviewStackOption)
    },
    coverSceneUpdate() {
      appCtx.compiledShaderCache?.clear()
      const thumbnailCanvas = document.createElement('canvas')
      ;(thumbnailCanvas.width = appCtx.threeRenderer.domElement.width),
        (thumbnailCanvas.height = appCtx.threeRenderer.domElement.height),
        appCtx.threeRenderer.render(appCtx.threeScene, appCtx.threeCamera)
      const thumbnailPainter = thumbnailCanvas.getContext('2d')
      thumbnailPainter!.drawImage(appCtx.threeRenderer.domElement, 0, 0),
        previewLightCacheCanvasElement.hidden ||
          thumbnailPainter!.drawImage(
            previewLightCacheCanvasElement,
            0,
            0,
            thumbnailCanvas.width,
            thumbnailCanvas.height,
          )
      const visibility = appCtx.threeRenderer.domElement.style.visibility,
        visibility2 = previewLightCacheCanvasElement.style.visibility
      return (
        (appCtx.threeRenderer.domElement.style.visibility = 'hidden'),
        (previewLightCacheCanvasElement.style.visibility = 'hidden'),
        Object.assign(thumbnailCanvas.style, {
          position: 'absolute',
          inset: '0',
          width: '100%',
          height: '100%',
          zIndex: '6',
          pointerEvents: 'auto',
        }),
        thumbnailCanvas.setAttribute('aria-label', '正在同步户型'),
        selectElement('#preview-3d').append(thumbnailCanvas),
        () => {
          ;(appCtx.threeRenderer.domElement.style.visibility = visibility),
            (previewLightCacheCanvasElement.style.visibility = visibility2),
            thumbnailCanvas.remove()
        }
      )
    },
    getOrbitCenter() {
      return computeCameraTarget(appCtx.orbitControls.target).toArray()
    },
    setOrbitPivot(orbitPivot: any) {
      ;(ctx.orbitTargetVector = orbitPivot ? new ns2.Vector3().fromArray(orbitPivot) : null), configureOrbitControls()
    },
    orbitCameraPose(orbitPose: any, topRotation: any) {
      const structuredClone2 = structuredClone(orbitPose),
        normalizedTopRotation = finite2(topRotation, 0) % (Math.PI * 2)
      if (Math.abs(normalizedTopRotation) < 1e-12 || Math.abs(Math.abs(normalizedTopRotation) - Math.PI * 2) < 1e-12)
        return structuredClone2
      ctx.orbitTargetVector ||
        (ctx.orbitTargetVector = computeCameraTarget(new ns2.Vector3().fromArray(orbitPose.target)))
      const setFromAxisAngle = new ns2.Quaternion().setFromAxisAngle(new ns2.Vector3(0, 1, 0), normalizedTopRotation)
      for (const cameraPoseKey of ['position', 'target'])
        structuredClone2[cameraPoseKey] = new ns2.Vector3()
          .fromArray(orbitPose[cameraPoseKey])
          .sub(ctx.orbitTargetVector)
          .applyQuaternion(setFromAxisAngle)
          .add(ctx.orbitTargetVector)
          .toArray()
      let array2 = new ns2.Vector3().fromArray(orbitPose.up || [0, 1, 0])
      const sub5 = new ns2.Vector3().fromArray(orbitPose.position).sub(new ns2.Vector3().fromArray(orbitPose.target))
      if (array2.lengthSq() < 1e-12 || array2.clone().cross(sub5).lengthSq() < 1e-12) {
        const degToRad7 = ns2.MathUtils.degToRad(finite2(orbitPose.topRotation, 0))
        ;(array2 = new ns2.Vector3(Math.sin(degToRad7), 0, -Math.cos(degToRad7))),
          array2.clone().cross(sub5).lengthSq() < 1e-12 && array2.set(1, 0, 0)
      }
      return ((structuredClone2.up = array2.applyQuaternion(setFromAxisAngle).toArray()), structuredClone2)
    },
    setFocusViewport(focusViewport: any) {
      const focusWeight = clamp2(finite2(focusViewport, 0), 0, 0.7)
      focusWeight !== ctx.stereoSampleIndex &&
        ((ctx.stereoSampleIndex = focusWeight),
        syncViewOffset(),
        refreshSceneRender({
          preserveLightCache: false,
        }))
    },
    beginCameraMotion(runStudioRenderLoopCameraMode: any, cameraAnimationEnabled: any, motionReason = 'focus') {
      motionPresentation.camera(!!cameraAnimationEnabled, {
        live: motionReason === 'focus',
      })
      const cameraState = this.cameraState(),
        shouldAnimateCamera =
          cameraAnimationEnabled && (ctx.cameraMotionSpec || cameraState.mode !== runStudioRenderLoopCameraMode),
        bo4 = shouldAnimateCamera
          ? (ctx.cameraMotionSpec?.height ?? computeVisibleHeight(appCtx.threeCamera, appCtx.orbitControls.target))
          : 0,
        startCameraWeight = ctx.cameraMotionSpec?.weight ?? (cameraState.mode === 'perspective' ? 1 : 0)
      return (
        (ctx.cameraMotionSpec = null),
        (ctx.isSnapshotMode = true),
        (ctx.isRenderLoopOverviewMode = !!cameraAnimationEnabled),
        (ctx.isViewTransitioning = false),
        areLightsEnabled() &&
          (resetLightEffectStates(),
          sampleLightTransitions(performance.now()),
          setupSceneShadows(appCtx.sceneRootNode, {
            rebuildAtlas: false,
          }),
          renderStudioFrame()),
        setCameraMode(runStudioRenderLoopCameraMode, {
          preserveView: true,
          deferControlUpdate: true,
        }),
        buildCameraPose(),
        configureOrbitControls(),
        // 自动旋转 / idle 回位保持静置像素比；仅用户 focus / 交互走运动降采样。
        motionReason !== 'idle' && handleOrbitStart(),
        shouldAnimateCamera
          ? ((ctx.cameraMotionSpec = {
              fromHeight: bo4,
              toHeight: computeCameraFrameDistance(cameraAnimationEnabled),
              height: bo4,
              fromWeight: startCameraWeight,
              toWeight: runStudioRenderLoopCameraMode === 'perspective' ? 1 : 0,
              weight: startCameraWeight,
            }),
            cameraState)
          : this.cameraState()
      )
    },
    applyCameraFrame(targetCameraMode: any, targetCameraPose: any, cameraBlendWeight: any) {
      const cameraBlendValue = clamp2(finite2(cameraBlendWeight, 0), 0, 0.7),
        isCameraWeightEqual = cameraBlendValue === ctx.stereoSampleIndex
      ;(ctx.stereoSampleIndex = cameraBlendValue),
        this.applyCameraPose(targetCameraMode, targetCameraPose, isCameraWeightEqual),
        motionPresentation.advance(targetCameraPose)
    },
    applyCameraPose(cameraViewState: any, poseWeight = 1, applyPoseImmediately = true) {
      ;(cameraViewState = constrainCameraPose2(cameraViewState)),
        ctx.cameraMotionSpec &&
          (poseWeight >= 1
            ? (ctx.cameraMotionSpec = null)
            : ((ctx.cameraMotionSpec.height =
                ctx.cameraMotionSpec.fromHeight +
                (ctx.cameraMotionSpec.toHeight - ctx.cameraMotionSpec.fromHeight) * poseWeight),
              (ctx.cameraMotionSpec.weight =
                ctx.cameraMotionSpec.fromWeight +
                (ctx.cameraMotionSpec.toWeight - ctx.cameraMotionSpec.fromWeight) * poseWeight))),
        handleOrbitChange()
      // 投影是相机四件套之一：退出聚焦的归位动画只走这条路径，漏写会让 settings
      // 停在「调整时选的投影」，与实际相机 / 按钮选中态分叉。
      const ut7 = cameraSettings()
      ;(ut7.cameraView = cameraViewState.view || 'free'),
        (ut7.cameraTopRotation = cameraViewState.topRotation || 0),
        (ut7.cameraFocalLength = cameraViewState.focalLength || 50),
        // 只在姿态显式带投影时回写：缺字段的旧调用不能用「非 perspective 即 orthographic」
        // 把透视错误地改成正交。
        (ut7.cameraMode =
          cameraViewState.mode === 'perspective'
            ? 'perspective'
            : cameraViewState.mode === 'orthographic'
              ? 'orthographic'
              : ut7.cameraMode),
        appCtx.threeCamera.position.fromArray(cameraViewState.position),
        appCtx.orbitControls.target.fromArray(cameraViewState.target),
        appCtx.threeCamera.up.fromArray(cameraViewState.up || [0, 1, 0]),
        (appCtx.threeCamera.zoom = cameraViewState.zoom),
        (appCtx.threeCamera.userData.frameSize = cameraViewState.frameSize || 10),
        (appCtx.threeCamera.userData.cameraView = ut7.cameraView),
        (appCtx.threeCamera.userData.topRotation = ut7.cameraTopRotation),
        appCtx.threeCamera.isOrthographicCamera
          ? applyOrthoFrame(appCtx.threeCamera.userData.frameSize, appCtx.threeCamera.userData.viewportAspect || 1)
          : applyCameraFocalLength(),
        appCtx.threeCamera.lookAt(appCtx.orbitControls.target),
        updateCameraPlanes(appCtx.threeCamera, appCtx.orbitControls.target),
        appCtx.threeCamera.updateMatrixWorld(),
        syncViewOffset(),
        refreshSceneRender({
          preserveLightCache: applyPoseImmediately,
        })
    },
    endCameraMotion() {
      motionPresentation.camera(false),
        (ctx.isSnapshotMode = false),
        (ctx.isRenderLoopOverviewMode = false),
        buildCameraPose(),
        handleOrbitEnd(),
        refreshSceneRender(),
        typeof appCtx.prewarmState < 'u' &&
          appCtx.prewarmState === controlsRestoreOptions &&
          !lightTransitionsByLight.size &&
          (ctx.overviewTimeoutHandle !== null && window.clearTimeout(ctx.overviewTimeoutHandle),
          (ctx.overviewTimeoutHandle = window.setTimeout(scheduleControlsRestore, 180)))
    },
    setUniformOverviewStack(uniformOverviewEnabled: any) {
      ctx.overviewStackOption = typeof uniformOverviewEnabled == 'boolean' ? uniformOverviewEnabled : undefined
      const resolvedUniformOverview = ctx.overviewStackOption ?? appCtx.loadedDraft.scene.uniformOverviewStack === true
      appCtx.studioProject.uniformOverviewStack !== resolvedUniformOverview &&
        (this.finishFloorTransition(),
        (appCtx.studioProject.uniformOverviewStack = resolvedUniformOverview),
        (ctx.orbitTargetVector = null),
        (ctx.renderRootRef = null),
        groundReflections.changed(),
        refreshSceneRender({
          scene: true,
        }))
    },
    setFloorGap(floorGapValue: any) {
      const clampedFloorGap = Number.isFinite(floorGapValue) ? clamp2(floorGapValue, 0, 20) : null
      if (clampedFloorGap !== null || ctx.unusedRenderHandle !== null) {
        const previewFloorGap =
          clampedFloorGap ?? normalizeStudioDocument(appCtx.loadedDraft.scene, studioDocumentDeps()).previewFloorGap
        if (Math.abs(appCtx.studioProject.previewFloorGap - previewFloorGap) > 0.000001) {
          floorTransition.finish()
          const isOverviewAllFloors = getPreviewFloorMode() === 'all',
            take = isOverviewAllFloors
              ? floorTransition.take(
                  appCtx.studioProject.floors.map((overviewFloorEntry: any) => overviewFloorEntry.id),
                  cameraTargetForFloor,
                  true,
                )
              : []
          try {
            appCtx.studioProject.previewFloorGap = previewFloorGap
            for (const reusableTransition of take)
              floorTransition.reuse(reusableTransition, cameraTargetForFloor(reusableTransition.id))
          } finally {
            isOverviewAllFloors && suspendReflections(false)
          }
          isOverviewAllFloors &&
            ((ctx.orbitTargetVector = null),
            (ctx.renderRootRef = null),
            computeSceneExtent(),
            refreshSceneRender({
              scene: true,
              shadows: true,
            }))
        }
      }
      ctx.unusedRenderHandle = clampedFloorGap
    },
    appearance(appearanceSettings: any) {
      const appearanceSceneStyle = normalizeSceneStyle(appearanceSettings.sceneStyle),
        appearanceWallOpacity =
          typeof appearanceSettings.wallOpacity == 'number' && Number.isFinite(appearanceSettings.wallOpacity)
            ? clamp2(appearanceSettings.wallOpacity, 0, 1)
            : null
      if (
        (appCtx.regionLightController?.setSceneStyle?.(appearanceSceneStyle),
        appearanceSceneStyle !== appCtx.sceneStyle || appearanceWallOpacity !== appCtx.wallOpacityValue)
      ) {
        this.finishFloorTransition(), trimRetainedFloors()
        const cameraState2 = this.cameraState()
        ;(appCtx.sceneStyle = appearanceSceneStyle),
          (appCtx.wallOpacityValue = appearanceWallOpacity),
          rebuildFloorLayers(),
          (ctx.orbitTargetVector = null),
          (ctx.renderRootRef = null),
          this.restoreCamera(cameraState2)
      }
      const appearanceSignatureJson = JSON.stringify([
        appearanceSettings.baseLighting,
        appearanceSettings.lightingMode,
        appearanceSceneStyle,
        appearanceWallOpacity,
      ])
      appearanceSignatureJson !== ctx.lastRenderSignature &&
        (trimRetainedFloors(), (ctx.lastRenderSignature = appearanceSignatureJson), groundReflections.changed())
      configureCappedGroundReflection({
        appearanceGroundReflection: appearanceSettings.groundReflection,
        normalizeGroundReflection: normalizeGroundReflection2,
        isIdle: !ctx.hasShadowBoost,
        groundReflections,
        appCtx,
        assignAppearance: (normalized) => {
          ctx.appearanceGroundReflection = normalized
        },
        onConfigured: refreshSceneRender,
      })
      const lightRegionOverrides =
          appCtx.regionLightController?.setOverrides(appearanceSettings.lightRegionOverrides || {}) ??
          appearanceSettings.lightRegionOverrides ??
          {},
        lightRegionOverridesJson = JSON.stringify(lightRegionOverrides)
      lightRegionOverridesJson !== ctx.lastStateJson &&
        ((ctx.lastStateJson = lightRegionOverridesJson), groundReflections.changed(), refreshSceneRender()),
        (ctx.hasBaseLightingApplied = !!appearanceSettings.baseLighting)
      const clampedRenderScale = clamp2(finite2(appearanceSettings.renderScale, 1), 0.25, 2),
        clampedMotionRenderScale =
          typeof appearanceSettings.motionRenderScale == 'number' &&
          Number.isFinite(appearanceSettings.motionRenderScale)
            ? clamp2(appearanceSettings.motionRenderScale, 0.25, 1)
            : null
      ;(clampedRenderScale !== appCtx.basePixelRatio || clampedMotionRenderScale !== appCtx.adaptivePixelRatio) &&
        ((appCtx.basePixelRatio = clampedRenderScale),
        (appCtx.adaptivePixelRatio = clampedMotionRenderScale),
        appCtx.threeRenderer.setPixelRatio(computeRenderPixelRatio(appCtx.isRenderSuppressed)),
        resizeStudioRenderer(),
        refreshSceneRender())
      const hasBackgroundVisibilityChanged =
          ctx.isBackgroundVisible !== (appearanceSettings.backgroundVisible !== false),
        resolvedBackgroundTheme = appCtx.backgroundController?.theme || 'grid',
        hasBackgroundThemeChanged = appCtx.backgroundThemeName !== resolvedBackgroundTheme
      ;(appCtx.backgroundThemeName = resolvedBackgroundTheme),
        (ctx.isBackgroundVisible = appearanceSettings.backgroundVisible !== false),
        document.body.classList.toggle('is-background-hidden', !ctx.isBackgroundVisible),
        prepareReflectionTargets()
      const normalizedAppearanceLighting = normalizeBaseLighting2(
        appearanceSettings.baseLighting || appCtx.studioProject.baseLighting,
      )
      appCtx.regionLightController?.setFloorBrightness(normalizedAppearanceLighting.floorBrightness) &&
        refreshSceneRender(),
        JSON.stringify(normalizedAppearanceLighting) !== JSON.stringify(appCtx.baseLightingSettings) &&
          applyBaseLighting(normalizedAppearanceLighting),
        (hasBackgroundVisibilityChanged || hasBackgroundThemeChanged) && refreshSceneRender()
    },
    floorDefaultCamera(defaultCameraFloorId: any) {
      const fixedCameraView =
        defaultCameraFloorId === 'all'
          ? zn4?.combinedFixedCameraView
          : zn4?.floors.find((cameraFloorEntry: any) => cameraFloorEntry.id === defaultCameraFloorId)?.scene.settings
              ?.fixedCameraView
      if (!fixedCameraView) return null
      const resolvedPreviewAspect =
          appCtx.threeCamera.userData.viewportAspect ||
          Math.max(
            selectElement('#preview-3d').clientWidth / Math.max(selectElement('#preview-3d').clientHeight, 1),
            0.1,
          ),
        floorDefaultCameraOptions = {
          mode: fixedCameraView.mode,
          view: fixedCameraView.view,
          topRotation: fixedCameraView.topRotation,
          position: [fixedCameraView.position.x, fixedCameraView.position.y, fixedCameraView.position.z],
          target: [fixedCameraView.target.x, fixedCameraView.target.y, fixedCameraView.target.z],
          zoom: clampCameraZoom(fixedCameraView.zoom),
          frameSize: resolveFrameSize(fixedCameraView, resolvedPreviewAspect, clampCameraZoom(fixedCameraView.zoom)),
          focalLength: fixedCameraView.focalLength || 50,
        }
      return transformSceneCamera2(floorDefaultCameraOptions, zn4, appCtx.studioProject, defaultCameraFloorId)
    },
    get floorTransitionActive() {
      return floorTransition.active
    },
    advanceFloorTransition(transitionProgressRatio: any, transitionFrame: any) {
      ;(ctx.unusedRenderCounter = clamp2(transitionProgressRatio, 0, 1)),
        ctx.transitionRange &&
          (appCtx.animatedTransitionValue =
            ctx.transitionRange.from + (ctx.transitionRange.to - ctx.transitionRange.from) * transitionProgressRatio)
      const floorTransitionFrameOptions = transitionFrame
        ? {
            height: ctx.cameraMotionSpec
              ? ctx.cameraMotionSpec.fromHeight +
                (ctx.cameraMotionSpec.toHeight - ctx.cameraMotionSpec.fromHeight) * transitionProgressRatio
              : computeCameraFrameDistance(transitionFrame),
            weight: ctx.cameraMotionSpec
              ? ctx.cameraMotionSpec.fromWeight +
                (ctx.cameraMotionSpec.toWeight - ctx.cameraMotionSpec.fromWeight) * transitionProgressRatio
              : transitionFrame.mode === 'perspective'
                ? 1
                : 0,
            distance: new ns2.Vector3()
              .fromArray(transitionFrame.position)
              .distanceTo(new ns2.Vector3().fromArray(transitionFrame.target)),
          }
        : null
      scheduleTask('motion-and-settle', () =>
        floorTransition.sample(transitionProgressRatio, transitionFrame, floorTransitionFrameOptions),
      ),
        transitionProgressRatio >= 1 && ((ctx.transitionRange = null), (appCtx.animatedTransitionValue = null))
    },
    setFloorSlideCameras(floorSlideCameras: any, floorSlideViews: any) {
      const measureCameraDistance = (slidePose: any) =>
        new ns2.Vector3().fromArray(slidePose.position).distanceTo(new ns2.Vector3().fromArray(slidePose.target))
      floorTransition.setSlideCameras(floorSlideCameras, floorSlideViews, {
        from: {
          height: ctx.cameraMotionSpec?.fromHeight ?? computeCameraFrameDistance(floorSlideCameras),
          weight: ctx.cameraMotionSpec?.fromWeight ?? (floorSlideCameras.mode === 'perspective' ? 1 : 0),
          distance: measureCameraDistance(floorSlideCameras),
        },
        to: {
          height: computeCameraFrameDistance(floorSlideViews),
          weight: floorSlideViews.mode === 'perspective' ? 1 : 0,
          distance: measureCameraDistance(floorSlideViews),
        },
      })
    },
    finishFloorTransition() {
      floorTransition.finish(),
        (ctx.transitionRange = null),
        (appCtx.animatedTransitionValue = null),
        typeof isPerformanceDiagnostics < 'u' &&
          isPerformanceDiagnostics &&
          diagnosticsState.floorSwitch &&
          (diagnosticsState.floorSwitch.until = performance.now() + 400)
    },
    get floorCacheSize() {
      return retainedFloorsByKey.size
    },
    profileFrameWork: scheduleTask,
    recordFloorFrame(recordedFloorId: any, recordedFrame: any) {
      typeof recordFloorSwitchTick == 'function' && recordFloorSwitchTick(recordedFloorId, recordedFrame)
    },
    get floorEffectsFollow() {
      return We3
    },
    transitionFloor(transitionFloorId: any) {
      ;(ctx.unusedRenderState = getPreviewFloorMode() === 'all' ? 'all' : appCtx.activeFloorId),
        (ctx.unusedRenderCounter = 0),
        typeof isPerformanceDiagnostics < 'u' &&
          isPerformanceDiagnostics &&
          (diagnosticsState.floorSwitch = {
            target: transitionFloorId,
            last: performance.now(),
            until: Infinity,
            frames: 0,
            maxMs: 0,
            longFrames: 0,
            cpuMs: 0,
          })
      const sortedFloorIds = [...appCtx.studioProject.floors]
          .sort((firstSortedFloor, secondSortedFloor) => firstSortedFloor.elevation - secondSortedFloor.elevation)
          .map((sortedFloorRecord) => sortedFloorRecord.id),
        capturedFramesByKey = new Map(),
        frameForFloor = (cacheFloorId: any) => {
          const frameCacheKey = JSON.stringify([getPreviewFloorMode(), cacheFloorId])
          if (capturedFramesByKey.has(frameCacheKey)) return capturedFramesByKey.get(frameCacheKey).clone()
          const cachedFloor = appCtx.studioProject.floors.find(
              (cachedFloorRecord: any) => cachedFloorRecord.id === cacheFloorId,
            ),
            cachedFloorPpm = cachedFloor.scene.calibration?.pixelsPerMeter || 1,
            worldPoint = this.worldPoint(cacheFloorId, 0, 0, 0),
            setPosition = new ns2.Matrix4()
              .makeBasis(
                this.worldPoint(cacheFloorId, cachedFloorPpm, 0, 0).sub(worldPoint),
                new ns2.Vector3(0, 1, 0),
                this.worldPoint(cacheFloorId, 0, cachedFloorPpm, 0).sub(worldPoint),
              )
              .setPosition(worldPoint)
          return (capturedFramesByKey.set(frameCacheKey, setPosition), setPosition.clone())
        },
        isTransitionAllFloors = getPreviewFloorMode() === 'all'
      ;(ctx.transitionRange = {
        from: appCtx.animatedTransitionValue ?? (isTransitionAllFloors ? 1 : 0),
        to: transitionFloorId === 'all' ? 1 : 0,
      }),
        (appCtx.animatedTransitionValue = ctx.transitionRange.from)
      const transitionScopeKey = isTransitionAllFloors ? 'all' : appCtx.activeFloorId,
        detachedRecords = scheduleTask('detach-source', () =>
          floorTransition.take(
            isTransitionAllFloors ? sortedFloorIds : [appCtx.activeFloorId],
            frameForFloor,
            isTransitionAllFloors,
          ),
        )
      for (const detachedRecord of detachedRecords)
        (detachedRecord.cacheKey ||= transitionScopeKey), (detachedRecord.cacheEpoch ??= ctx.cacheEpoch)
      const isSingleFloorTransition = !isTransitionAllFloors && transitionFloorId !== 'all'
      let unionBounds
      if (isSingleFloorTransition)
        unionBounds = computeVisibleHeight(appCtx.threeCamera, appCtx.orbitControls.target) * 1.2
      else {
        const floorBoundsBox = new ns2.Box3()
        for (const capturedRecord of detachedRecords)
          capturedRecord.node.traverseVisible((transitionFloorIdVisibleNode: any) => {
            if (
              !transitionFloorIdVisibleNode.isMesh ||
              !transitionFloorIdVisibleNode.geometry ||
              ['background', 'grid', 'contact-shadow'].includes(transitionFloorIdVisibleNode.userData?.exportRole)
            )
              return
            const geometry = transitionFloorIdVisibleNode.isInstancedMesh
              ? transitionFloorIdVisibleNode
              : transitionFloorIdVisibleNode.geometry
            geometry.boundingBox || geometry.computeBoundingBox(),
              geometry.boundingBox &&
                floorBoundsBox.union(
                  geometry.boundingBox.clone().applyMatrix4(transitionFloorIdVisibleNode.matrixWorld),
                )
          })
        const size4 = floorBoundsBox.getSize(new ns2.Vector3())
        unionBounds = Math.max(20, size4.x, size4.z) * 1.5
      }
      const normalize4 = isSingleFloorTransition
          ? new ns2.Vector3(0, 1, 0).applyQuaternion(appCtx.threeCamera.quaternion).normalize()
          : null,
        indexOf =
          detachedRecords.find((scrollRecord: any) => Number.isFinite(scrollRecord.scrollPosition))?.scrollPosition ??
          sortedFloorIds.indexOf(transitionScopeKey),
        indexOf2 = sortedFloorIds.indexOf(transitionFloorId),
        slice2 = isSingleFloorTransition
          ? sortedFloorIds.slice(Math.min(Math.floor(indexOf), indexOf2), Math.max(Math.ceil(indexOf), indexOf2) + 1)
          : [],
        transitionFloorOrder =
          transitionFloorId === 'all'
            ? sortedFloorIds
            : [transitionFloorId, ...slice2.filter((orderedFloorId) => orderedFloorId !== transitionFloorId)],
        orderedRecords = transitionFloorOrder.map(
          (destFloorId) =>
            detachedRecords.find(
              (capturedFloorRecord: any) =>
                capturedFloorRecord.id === destFloorId && capturedFloorRecord.cacheEpoch === ctx.cacheEpoch,
            ) || retainedFloorsByKey.get(destFloorId),
        ),
        readyRecordCount = orderedRecords.filter(Boolean).length
      if (isSingleFloorTransition || transitionFloorId === 'all')
        for (let captureIndex = 0; captureIndex < transitionFloorOrder.length; captureIndex++) {
          if (orderedRecords[captureIndex]) continue
          this.setFloor(transitionFloorOrder[captureIndex])
          const singleCaptureRecord = floorTransition.capture(
            [transitionFloorOrder[captureIndex]],
            frameForFloor,
            false,
          )[0]
          ;(singleCaptureRecord.frame = singleCaptureRecord.baseFrame.clone()),
            (singleCaptureRecord.cacheKey = transitionFloorOrder[captureIndex]),
            (singleCaptureRecord.cacheEpoch = ctx.cacheEpoch),
            singleCaptureRecord.node.removeFromParent(),
            (orderedRecords[captureIndex] = singleCaptureRecord)
        }
      const allCapturedRecords = orderedRecords.every(Boolean) ? orderedRecords : null
      if (
        (allCapturedRecords && readyRecordCount === transitionFloorOrder.length
          ? renderLoopStats.reusedTransitions++
          : renderLoopStats.rebuiltTransitions++,
        allCapturedRecords && (renderLoopStats.reusedFloors += readyRecordCount),
        (appCtx.threeRenderer.domElement.dataset.floorReuseStats = JSON.stringify(renderLoopStats)),
        allCapturedRecords)
      ) {
        for (const capturedFloorEntry of allCapturedRecords)
          ctx.floorRetentionService?.releaseRoot?.(capturedFloorEntry.node),
            appCtx.regionLightController?.releaseRoot?.(capturedFloorEntry.node),
            retainedFloorsByKey.delete(capturedFloorEntry.id)
      } else trimRetainedFloors(new Set(transitionFloorOrder))
      scheduleTask('set-destination', () => this.setFloor(transitionFloorId, allCapturedRecords, frameForFloor))
      const orbitCenter = this.getOrbitCenter(),
        destinationRecords = scheduleTask('capture-destination', () =>
          floorTransition.capture(
            transitionFloorOrder,
            frameForFloor,
            transitionFloorId === 'all' || transitionFloorOrder.length > 1,
          ),
        )
      for (const destinationRecord of destinationRecords)
        (destinationRecord.cacheKey = transitionFloorId), (destinationRecord.cacheEpoch = ctx.cacheEpoch)
      return (
        scheduleTask('begin-motion', () =>
          floorTransition.begin(
            detachedRecords,
            destinationRecords,
            sortedFloorIds,
            unionBounds,
            isSingleFloorTransition,
            normalize4,
            transitionFloorId,
          ),
        ),
        appCtx.contactShadowController?.prepareMotion?.(),
        ctx.releaseCurtains?.(),
        ctx.releaseTelevisionScreens?.(),
        orbitCenter
      )
    },
    setFloor(appliedFloorId: any, reusedFloorIds: any = null, resolveFloorTarget = cameraTargetForFloor) {
      const appliedFloor =
          appCtx.studioProject.floors.find((appliedFloorRecord: any) => appliedFloorRecord.id === appliedFloorId) ||
          appCtx.studioProject.floors[0],
        appliedFloorMode = appliedFloorId === 'all' && appCtx.studioProject.floors.length > 1 ? 'all' : 'active'
      if (
        !(!reusedFloorIds && appCtx.activeFloorId === appliedFloor.id && getPreviewFloorMode() === appliedFloorMode)
      ) {
        if (
          ((lightTransitionsByLight.size ||
            (typeof appCtx.prewarmState < 'u' && appCtx.prewarmState === controlsRestoreOptions)) &&
            hasActiveLightTransition(),
          (ctx.isEntranceComplete = false),
          (ctx.hasControlsRestored = true),
          (appCtx.activeFloorId = appliedFloor.id),
          (appCtx.studioProject.activeFloorId = appliedFloor.id),
          (appCtx.studioState = appliedFloor.scene),
          reusedFloorIds)
        ) {
          ;(appCtx.studioProject.previewFloorMode = appliedFloorMode),
            updateFloorPreviewButtons(),
            refreshFloorControls()
          const lowestFloorId = [...appCtx.studioProject.floors].sort(
            (firstSortedElevationFloor, secondSortedElevationFloor) =>
              firstSortedElevationFloor.elevation - secondSortedElevationFloor.elevation,
          )[0].id
          for (const reusedFloorId of reusedFloorIds)
            floorTransition
              .reuse(reusedFloorId, resolveFloorTarget(reusedFloorId.id))
              .traverse((reusedFloorNode: any) => {
                ;['background', 'grid'].includes(reusedFloorNode.userData?.exportRole) &&
                  ((reusedFloorNode.userData.floorBackgroundHidden =
                    appliedFloorMode === 'all' && reusedFloorId.id !== lowestFloorId),
                  (reusedFloorNode.visible =
                    ctx.isBackgroundVisible &&
                    (!reusedFloorNode.userData.floorBackgroundHidden ||
                      reusedFloorNode.userData.backgroundThemeKeepVisible === true) &&
                    !reusedFloorNode.userData.backgroundThemeHidden))
              })
          ;(appCtx.sceneRootNode.userData.regionFloorId = appliedFloor.id),
            appCtx.regionLightController &&
              appCtx.sceneRootNode.traverse((sceneLightNode: any) => {
                if (!sceneLightNode.isLight || !sceneLightNode.userData.lightItemId) return
                const matchedLightItem = appCtx.studioProject.floors
                  .find((lightFloorRecord: any) => lightFloorRecord.id === sceneLightNode.userData.lightFloorId)
                  ?.scene.items.find(
                    (lightItemRecord: any) => lightItemRecord.id === sceneLightNode.userData.lightItemId,
                  )
                matchedLightItem && appCtx.regionLightController.register(sceneLightNode, matchedLightItem)
              }),
            setupSceneShadows(appCtx.sceneRootNode),
            setCameraMode(getCameraMode(), {
              preserveView: false,
            }),
            refreshSceneRender({
              scene: true,
              shadows: true,
            }),
            computeSceneExtent(),
            updateCameraView()
        } else
          setPreviewFloor(appliedFloorId === 'all' ? 'all' : 'active', {
            persist: false,
          })
        ctx.orbitTargetVector = null
      }
    },
    worldPoint: planToWorldForFloor,
    presentationPoint(pointFloorId: any, pointPlanX: any, pointPlanY: any, pointElevation = 0.1) {
      const pointFloorRecord = floorTransition.records.find(
          (pointRecordEntry: any) => pointRecordEntry.id === pointFloorId,
        ),
        transformPresentationPoint = (transformedPoint: any) =>
          transformedPoint && appCtx.overviewStackController
            ? appCtx.overviewStackController.presentationPoint(pointFloorId, transformedPoint)
            : transformedPoint
      if (!pointFloorRecord)
        return transformPresentationPoint(planToWorldForFloor(pointFloorId, pointPlanX, pointPlanY, pointElevation))
      const pointFloor = appCtx.studioProject.floors.find((pointFloorEntry: any) => pointFloorEntry.id === pointFloorId)
      if (!pointFloor) return null
      pointFloorRecord.node.updateWorldMatrix(true, false)
      const pointFloorPpm = pointFloor.scene.calibration?.pixelsPerMeter || 1
      return transformPresentationPoint(
        new ns2.Vector3(pointPlanX / pointFloorPpm, pointElevation, pointPlanY / pointFloorPpm)
          .applyMatrix4(pointFloorRecord.baseFrame)
          .applyMatrix4(pointFloorRecord.node.matrixWorld),
      )
    },
    get lightStatePatchReady() {
      return ctx.isEntranceComplete && !ctx.hasControlsRestored
    },
    setLightStates: applyLightEffects,
    onStartupEffectsProgress(startupEffectsProgress: any) {
      return (
        progressListenerSet.add(startupEffectsProgress),
        startupEffectsProgress(ctx.reflectionDetailMode),
        () => progressListenerSet.delete(startupEffectsProgress)
      )
    },
    setEditorEffects: applyShadowSettings,
    mapLightEffectState: (lightEffectStateInput: any) => mapLightEffectState2(lightEffectStateInput),
    lightEffectColorHex: (lightColorHexInput: any) => lightEffectColorHex2(lightColorHexInput),
    cameraState(applyCameraStateImmediately = false) {
      return (
        applyCameraStateImmediately && buildCameraPose(),
        {
          position: appCtx.threeCamera.position.toArray(),
          target: appCtx.orbitControls.target.toArray(),
          zoom: appCtx.threeCamera.zoom,
          mode: appCtx.threeCamera.isPerspectiveCamera ? 'perspective' : 'orthographic',
          up: appCtx.threeCamera.up.toArray(),
          frameSize: appCtx.threeCamera.userData.frameSize || 10,
          view: getCameraView(),
          topRotation: getCameraTopRotation(),
          focalLength: getCameraFocalLength(),
        }
      )
    },
    setCameraProjection(cameraProjection: any) {
      // 投影只由 `setCameraMode` 写入 settings（唯一真源），这里不再各自预赋值。
      setCameraMode(cameraProjection === 'perspective' ? 'perspective' : 'orthographic', {
        preserveView: true,
        deferControlUpdate: true,
      }),
        buildCameraPose()
    },
    setCameraFocalLength(cameraFocalLength: any) {
      // 正交没有焦段：写进 settings 只会让「保存视角 / 恢复流程」带出一个永不生效的值。
      appCtx.threeCamera?.isPerspectiveCamera &&
        ((cameraSettings().cameraFocalLength = clampCameraFocalLength(cameraFocalLength)), applyCameraFocalLength()),
        refreshSceneRender()
    },
    setCameraInteraction(cameraInteractionOptions: CameraInteractionOptions = {}) {
      const rotationMode = ['horizontal', 'vertical'].includes(cameraInteractionOptions.rotationMode!)
          ? cameraInteractionOptions.rotationMode
          : 'free',
        isCameraInteractionEnabled = cameraInteractionOptions.enabled === true,
        isPanEnabled = cameraInteractionOptions.panEnabled !== false,
        isZoomEnabled = cameraInteractionOptions.zoomEnabled !== false,
        isFocusEditingEnabled = cameraInteractionOptions.focusEditing === true,
        cameraInteractionChanged =
          ctx.isOrbitEnabled !== isCameraInteractionEnabled ||
          ctx.cameraViewMode !== rotationMode ||
          ctx.shouldEnablePan !== isPanEnabled ||
          ctx.shouldEnableZoom !== isZoomEnabled ||
          ctx.isPerspectiveCameraMode !== isFocusEditingEnabled
      ;(ctx.isOrbitEnabled = isCameraInteractionEnabled),
        (ctx.cameraViewMode = rotationMode!),
        (ctx.shouldEnablePan = isPanEnabled),
        (ctx.shouldEnableZoom = isZoomEnabled),
        (ctx.isPerspectiveCameraMode = isFocusEditingEnabled),
        (ctx.cameraForwardVector =
          isFocusEditingEnabled &&
          Array.isArray(cameraInteractionOptions.focusPoint) &&
          cameraInteractionOptions.focusPoint.length === 3 &&
          cameraInteractionOptions.focusPoint.every(Number.isFinite)
            ? new ns2.Vector3().fromArray(cameraInteractionOptions.focusPoint)
            : null),
        cameraInteractionChanged ? buildCameraPose() : (appCtx.orbitControls.enabled = isCameraInteractionEnabled),
        configureOrbitControls()
    },
    whenPresented() {
      return (
        (ctx.cameraRestoreState ||= (async () => {
          const appInstance = appCtx.studioProject,
            isCurrentAppInstance = () => !assetLoaderState.disposed && appCtx.studioProject === appInstance
          stageLoadTiming('presentation-start'),
            (appCtx.isExternalModelPending = true),
            window.clearTimeout(appCtx.modelLoadTimeoutId),
            (appCtx.modelLoadTimeoutId = null)
          const cl2 = preloadDefaultModels()
          let settledTimerHandle
          const modelsSettledPromise = Promise.allSettled(cl2).then(() => (stageLoadTiming('models-settled'), true))
          let cameraReadyResolve
          try {
            if (
              ((cameraReadyResolve = await Promise.race([
                modelsSettledPromise,
                new Promise((cameraReadyResolver) => {
                  settledTimerHandle = window.setTimeout(() => cameraReadyResolver(false), 8000)
                }),
              ])),
              !isCurrentAppInstance())
            )
              return
            cameraReadyResolve || stageLoadTiming('model-wait-timeout')
            const jo2 = appCtx.isSceneStillLoading
            if (jo2) {
              if (((appCtx.isModelLoadPending = false), isEmbeddedStage)) {
                if (!(await waitForSceneRevision())) return
              } else
                (appCtx.isSceneStillLoading = false),
                  requestSceneRebuild({
                    force: true,
                    precompile: true,
                  })
            } else appCtx.isModelLoadPending && finishModelLoad()
            if (
              (await new Promise(requestAnimationFrame),
              !isCurrentAppInstance() ||
                (jo2 &&
                  (this.restoreCamera(ctx.savedCameraState?.value || null, ctx.savedCameraState?.projection || null),
                  (ctx.savedCameraState = null),
                  await waitForSceneReady(ctx.floorRetentionService)),
                !isCurrentAppInstance()))
            )
              return
            stageLoadTiming('replacement-frame')
          } finally {
            window.clearTimeout(settledTimerHandle),
              appCtx.studioProject === appInstance &&
                ((appCtx.isExternalModelPending = false),
                isCurrentAppInstance() && appCtx.isModelLoadPending && requestSceneRender())
          }
          for (
            renderStudioFrame(), await new Promise(requestAnimationFrame);
            !isEmbeddedStage && appCtx.contactShadowController?.isPending() && canBuildScene();
          )
            await new Promise(requestAnimationFrame)
          isCurrentAppInstance() &&
            (stageLoadTiming('settled-frame'),
            prepareReflectionTargets(),
            stageLoadTiming('presentation-background-ready'),
            await waitForStageReady(),
            isCurrentAppInstance() &&
              (stageLoadTiming(isEmbedStageMode ? 'light-cache-not-required' : 'light-cache-ready'),
              stageLoadTiming('final-render-start'),
              appCtx.threeRenderer.render(appCtx.threeScene, appCtx.threeCamera),
              stageLoadTiming('final-render-end'),
              await new Promise(requestAnimationFrame),
              isCurrentAppInstance() &&
                (stageLoadTiming('presented'),
                geometryCacheHandle?.presented?.(),
                stageStartup2?.furnitureCache?.presented?.(),
                stageLoadTiming(cameraReadyResolve ? 'complete-model-frame' : 'fallback-model-frame'),
                startupPresentation.start(),
                (modelPresentationState.presented = true))))
        })()),
        ctx.cameraRestoreState
      )
    },
    setCameraView(runStudioRenderLoopCameraView: any) {
      ;(cameraSettings().cameraView = runStudioRenderLoopCameraView === 'top' ? 'top' : 'free'),
        setCameraView(cameraSettings().cameraView, {
          force: true,
        })
    },
    getCameraMotionState() {
      return ctx.cameraMotionSpec
        ? {
            ...ctx.cameraMotionSpec,
          }
        : null
    },
    restoreCamera(restoredCameraState: any, cameraRestoreOptions: any = null) {
      if (
        (appCtx.isSceneStillLoading &&
          (ctx.savedCameraState = {
            value: restoredCameraState,
            projection: cameraRestoreOptions,
          }),
        (restoredCameraState = constrainCameraPose2(restoredCameraState)),
        (ctx.cameraMotionSpec = null),
        !restoredCameraState)
      ) {
        updateCameraView(), buildCameraPose()
        return
      }
      const ut8 = cameraSettings()
      ;(ut8.cameraView = restoredCameraState.view || 'free'),
        (ut8.cameraTopRotation = restoredCameraState.topRotation || 0),
        (ut8.cameraFocalLength = clampCameraFocalLength(restoredCameraState.focalLength)),
        // 投影由 `setCameraMode` 写（唯一真源），这里不再重复赋值。
        setCameraMode(restoredCameraState.mode, {
          preserveView: false,
        }),
        appCtx.threeCamera.position.fromArray(restoredCameraState.position),
        restoredCameraState.up && appCtx.threeCamera.up.fromArray(restoredCameraState.up),
        appCtx.orbitControls.target.fromArray(restoredCameraState.target),
        (appCtx.threeCamera.zoom = clampCameraZoom(restoredCameraState.zoom)),
        restoredCameraState.frameSize && (appCtx.threeCamera.userData.frameSize = restoredCameraState.frameSize),
        (appCtx.threeCamera.userData.cameraView = ut8.cameraView),
        (appCtx.threeCamera.userData.topRotation = ut8.cameraTopRotation),
        updateCameraPlanes(appCtx.threeCamera, appCtx.orbitControls.target),
        resizeStudioRenderer({
          preserveCanvasSize: true,
        }),
        buildCameraPose(appCtx.orbitControls.target.clone()),
        (ctx.cameraMotionSpec = cameraRestoreOptions
          ? {
              ...cameraRestoreOptions,
            }
          : null),
        syncViewOffset(),
        refreshSceneRender()
    },
    topView() {
      setCameraView('top', {
        force: true,
      })
    },
  }
}
