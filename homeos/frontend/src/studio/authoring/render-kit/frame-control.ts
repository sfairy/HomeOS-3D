import type { StudioAppRuntime } from '../app-runtime/contract'
import { clamp } from '../plan/geometry'
import { finite } from '../loaders/normalization'
import { urlFlag } from '../render-kit/url-flags'
import { recordStudioGpuIncident } from '../gpu-compat'
import type { StudioAppContext } from '../app-context'

const CONTEXT_LOST_RECOVERY_TIMEOUT_MS = 8000
const CONTEXT_LOST_HINT_TEXT = '3D 图形上下文丢失，正在自动恢复…'
const CONTEXT_LOST_FATAL_TEXT = '3D 图形上下文已丢失且未能自动恢复，请刷新页面重试。'
/** `#webgl-message` 节点缺失（或文案被清空）时的兜底：恢复后别把提示留成空白。 */
const CONTEXT_LOST_FALLBACK_TEXT = '当前浏览器无法创建 3D 画面。'

function createContextLostHint(runtime: StudioAppRuntime, ownerDocument: Document) {
  let recoveryTimer: number | null = null
  let isShown = false
  // 初始化失败的兜底文案也写在这个节点上（见 createStudioRenderer 的 catch）；恢复后要还回去，不能留空 —— 否则下次真失败时用户看到的是一块空白提示。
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
  runtime.appCtx.isLightCacheReady = true
  runtime.appCtx.isLightCachePending = false
  runtime.appCtx.lightingScheduler?.wake()
}

export function bindFrameDriver(runtime: StudioAppRuntime, frameCallback: any) {
  const webglCanvasElement = runtime.appCtx.threeRenderer.domElement,
    contextLostHint = createContextLostHint(runtime, webglCanvasElement.ownerDocument),
    handleRendererLost = (rendererLostEvent: any) => {
      rendererLostEvent.preventDefault()
      // 上下文丢失是 GPU 进程出问题最直接的信号：记一条带时间的故障，连续出现会在下一次引导自动切到兼容模式（见 studio-gpu-compat.ts）。
      recordStudioGpuIncident('context-lost')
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
      // 上下文恢复**不代表**这次不是 GPU 崩溃：Chromium 在 GPU 进程崩溃后会自动重建上下文并触发
      // `webglcontextrestored`。若在这里撤销刚记下的丢失事件，反复「丢失→恢复」永远达不到熔断阈值，
      // 浏览器会一直用满画质把 GPU 再次撞崩，最终降级成 WebGL 不可用。丢失事件留给崩溃循环判定。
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
    webglCanvasElement.addEventListener('webglcontextlost', handleRendererLost),
    webglCanvasElement.addEventListener('webglcontextrestored', handleRendererRestored),
    () => {
      contextLostHint.dispose()
      webglCanvasElement.removeEventListener('webglcontextlost', handleRendererLost)
      webglCanvasElement.removeEventListener('webglcontextrestored', handleRendererRestored)
    }
  )
}

export function setFadeOverlay(runtime: StudioAppRuntime, isOverlayVisible: any) {
  runtime.previewLightCacheCanvasElement.hidden = !isOverlayVisible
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
      renderTaskOptions.cancelled = true
      renderTaskOptions.frame !== null && window.cancelAnimationFrame(renderTaskOptions.frame)
      renderTaskOptions.timer !== null && window.clearTimeout(renderTaskOptions.timer)
      renderTaskOptions.idle !== null && window.cancelIdleCallback?.(renderTaskOptions.idle)
      renderTaskOptions.frame = renderTaskOptions.timer = renderTaskOptions.idle = null
      window.removeEventListener('pagehide', cancelRenderTask)
      window.removeEventListener('pointerdown', cancelRenderTask, true)
      window.removeEventListener('wheel', cancelRenderTask, true)
      studioOrbitControls?.removeEventListener('start', cancelRenderTask)
      studioOrbitControls?.removeEventListener('change', cancelRenderTask)
      drawingSourceImage && ((drawingSourceImage.width = drawingSourceImage.height = 0), (drawingSourceImage = null))
      runtime.appCtx.activeLongTask === renderTaskOptions && (runtime.appCtx.activeLongTask = null)
    }
  renderTaskOptions.cancel = cancelRenderTask
  runtime.appCtx.activeLongTask = renderTaskOptions
  const handleRenderTaskError = (renderError: any) =>
      window.HomeOSLog?.error!(renderError, {
        phase: 'interaction3d-cache-write',
      })!,
    handleRenderTaskIdle = () => {
      renderTaskOptions.idle = null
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
    })
    window.addEventListener('pointerdown', cancelRenderTask, {
      capture: true,
      passive: true,
    })
    window.addEventListener('wheel', cancelRenderTask, {
      capture: true,
      passive: true,
    })
    studioOrbitControls?.addEventListener('start', cancelRenderTask)
    studioOrbitControls?.addEventListener('change', cancelRenderTask)
    renderTaskOptions.frame = window.requestAnimationFrame(() => {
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
    })
  } catch (renderLoopError: any) {
    cancelRenderTask()
    handleRenderTaskError(renderLoopError)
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
  captureCanvas.width = captureWidth
  captureCanvas.height = captureHeight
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
      const modelLoadSnapshot = runtime.externalModelRegistry.modelLoadState()
      if ((modelLoadSnapshot.pending ?? modelLoadSnapshot.active + modelLoadSnapshot.queued) > 0) {
        runtime.appCtx.renderCommitTimeoutId = null
        runtime.scheduleStudioRender(240)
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
  window.clearTimeout(runtime.appCtx.deferredRenderTimeoutId)
  runtime.appCtx.deferredRenderTimeoutId = null
  runtime.appCtx.isWindowHidden = true
  window.clearTimeout(runtime.appCtx.renderCommitTimeoutId)
  runtime.appCtx.renderCommitTimeoutId = null
  runtime.appCtx.isCapturingLights && ((runtime.appCtx.modelRevisionCounter += 1), (runtime.appCtx.isFrameDirty = true))
}

export function endStudioGesture(runtime: StudioAppRuntime) {
  window.clearTimeout(runtime.appCtx.deferredRenderTimeoutId)
  runtime.appCtx.deferredRenderTimeoutId = window.setTimeout(() => {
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
  }, 120)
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

/** 渲染循环里与相机同步 / 资源回收相关的叶子操作（从 `runStudioRenderLoop` 的闭包里拆出）。拆出的原因只有一个：宿主文件已经是「一个函数装下整个渲染循环」的形态，任何新增的回收逻辑都会让它继续膨胀。 */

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

/** 立体采样下把相机视口偏移同步到渲染分辨率。签名没变时只重算快照相机，避免每帧都 `setViewOffset`（three.js 会因此重建投影矩阵）。 */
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

/** 本次渲染循环的显式回收入口（幂等）。SPA 内路由切换不会触发 `pagehide`，所以四个渲染子系统不能只挂 `pagehide`：旧实例的探针捕获循环与交互预热会与新实例并存，持续出帧、抓住已 release 的 scene，并把 GPU 时间翻倍。 */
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

/** 反射探针 mesh + pagehide 回收（从 studio-render-loop 拆出）。 */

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
  computeAverage: (numberList?: any) => any
  computePercentile: (sampleSeries?: any, percentileRatio?: any) => any
  diagnosticsState: any
  externalModelRegistry: any
  /** URL 开关 `?perf-diagnostics`：开启后渲染循环才记录诊断数据。 */
  isPerformanceDiagnostics: boolean
  meshStatsByType: any
  publishIntervalMs: any
  roundToDigits: (numericValue?: any, digitCount?: any) => any
  snapshotRenderStats: () => any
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
  const diagnostics = diagnosticsState
  if (!shouldForcePublish && publishTimestamp - diagnostics.lastPublishAt < publishIntervalMs) return
  diagnostics.lastPublishAt = publishTimestamp
  const statsCanvasElement = appCtx.threeRenderer.domElement,
    averageFrameMs = computeAverage(diagnostics.frameIntervals),
    medianFrameMs = computePercentile(diagnostics.frameIntervals, 0.5),
    renderStats = snapshotRenderStats(),
    shaderProgramCount = appCtx.threeRenderer.info.programs?.length,
    statsPublishPayload = {
      enabled: true,
      floorSwitch: diagnostics.floorSwitch
        ? {
            target: diagnostics.floorSwitch.target,
            frames: diagnostics.floorSwitch.frames,
            maxFrameMs: roundToDigits(diagnostics.floorSwitch.maxTickMs || 0, 2),
            longFrames: diagnostics.floorSwitch.tickLongFrames || 0,
            maxRenderGapMs: roundToDigits(diagnostics.floorSwitch.maxMs, 2),
            maxRenderCpuMs: roundToDigits(diagnostics.floorSwitch.maxRenderCpuMs || 0, 2),
            slowRenderCount: diagnostics.floorSwitch.slowRenderCount || 0,
            phases: diagnostics.floorSwitch.phases,
            worstFrame: diagnostics.floorSwitch.worstFrame,
            averageCpuMs: roundToDigits(diagnostics.floorSwitch.cpuMs / Math.max(1, diagnostics.floorSwitch.frames), 2),
          }
        : null,
      motionActive: diagnostics.motionActive,
      frame: {
        samples: diagnostics.frameIntervals.length,
        averageFps: roundToDigits(averageFrameMs ? 1000 / averageFrameMs : null),
        medianFps: roundToDigits(medianFrameMs ? 1000 / medianFrameMs : null),
        p95Ms: roundToDigits(computePercentile(diagnostics.frameIntervals, 0.95), 2),
      },
      cpuRenderMs: {
        samples: diagnostics.cpuRenderTimes.length,
        average: roundToDigits(computeAverage(diagnostics.cpuRenderTimes), 2),
        p95: roundToDigits(computePercentile(diagnostics.cpuRenderTimes, 0.95), 2),
      },
      gpuRenderMs: {
        supported: !!diagnostics.gpuExtension,
        status: diagnostics.gpuStatus,
        samples: diagnostics.gpuRenderTimes.length,
        average: roundToDigits(computeAverage(diagnostics.gpuRenderTimes), 2),
        p95: roundToDigits(computePercentile(diagnostics.gpuRenderTimes, 0.95), 2),
      },
      render: {
        calls: Number(statsCanvasElement.dataset.renderCalls || 0),
        triangles: Number(statsCanvasElement.dataset.renderTriangles || 0),
        lines: Number(statsCanvasElement.dataset.renderLines || 0),
      },
      memory: {
        geometries: Number(appCtx.threeRenderer.info.memory.geometries || 0),
        textures: Number(appCtx.threeRenderer.info.memory.textures || 0),
        programs: Number.isFinite(shaderProgramCount) ? shaderProgramCount : null,
      },
      scene: renderStats,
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
        canvasWidth: statsCanvasElement.width,
        canvasHeight: statsCanvasElement.height,
        cssWidth: Math.round(statsCanvasElement.clientWidth),
        cssHeight: Math.round(statsCanvasElement.clientHeight),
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
  diagnostics.hud.innerHTML = [
    '<strong>3D 性能诊断</strong><span>' + (diagnostics.motionActive ? '交互 / 阻尼中' : '空闲') + '</span>',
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
    '<span>场景</span><b>' + renderStats.meshes + ' mesh · ' + renderStats.materials + ' 材质实例</b>',
    '<span>资源</span><b>' +
      statsPublishPayload.memory.geometries +
      ' 几何 · ' +
      statsPublishPayload.memory.textures +
      ' 纹理 · ' +
      (statsPublishPayload.memory.programs ?? '—') +
      ' 程序</b>',
    '<span>灯光</span><b>' +
      renderStats.visibleLights +
      '/' +
      renderStats.lights +
      ' 可见 · ' +
      renderStats.activeUserFixtures +
      ' 用户灯 · ' +
      renderStats.activeSpotShadows +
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
  ].join('')
  document.documentElement.dataset.performanceDiagnostics = JSON.stringify(statsPublishPayload)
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
    from: clamp(
      finite(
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
      // 实例可能已在淡入过程中被回收（SPA 换页 / GPU 上下文丢失）：渲染器一旦释放，这个自续约的帧步进必须自己停下，否则会永远对着已 dispose 的 scene 出帧。
      if (!runtime.appCtx.threeRenderer || runtime.appCtx.isDisposed) {
        runtime.appCtx.lightCaptureFrameId = 0
        return
      }
      const fadeProgress = clamp((fadeTimestamp - fadeStartMs) / fadeDurationMs, 0, 1),
        easedFadeProgress = fadeProgress * fadeProgress * (3 - 2 * fadeProgress)
      for (const lightFadeTarget of lightFadeEntries)
        runtime.appCtx.lightGainByFloor.set(
          lightFadeTarget.groupId,
          lightFadeTarget.from + (lightFadeTarget.to - lightFadeTarget.from) * easedFadeProgress,
        )
      runtime.restoreLightVisibility()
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
    lightsActive = runtime.areLightsEnabled() && !runtime.appCtx.pendingRuntimeSettings,
    fadeLightEntries: FadeLightEntry[] = []
  if (
    (runtime.appCtx.sceneRootNode.traverse((fadeLightObject: FadeLightLike) => {
      const lightGroupId = fadeLightObject.userData?.lightGroupId
      if (!fadeLightObject.isLight || !lightGroupId || !fadeGroupIdSet.has(lightGroupId)) return
      const targetLightIntensity =
        runtime.findLightGroup(lightGroupId)?.enabled !== false && !lightsActive
          ? finite(fadeLightObject.userData.lightOnIntensity, 0)
          : 0
      targetLightIntensity > 0 && (fadeLightObject.visible = true)
      fadeLightEntries.push({
        object: fadeLightObject,
        from: finite(fadeLightObject.intensity, 0),
        to: targetLightIntensity,
      })
    }),
    !fadeLightEntries.length)
  )
    return false
  fadeLightEntries.some(({ to: fadeListEntry }) => fadeListEntry > 0) &&
    runtime.setupSceneShadows(runtime.appCtx.sceneRootNode, {
      rebuildAtlas: false,
    })
  cancelAnimationFrame(runtime.appCtx.cacheWarmFrameId)
  const fadeOutStartMs = performance.now(),
    fadeOutFrameStep = (fadeOutTimestamp: number) => {
      if (!runtime.appCtx.threeRenderer || runtime.appCtx.isDisposed) {
        runtime.appCtx.cacheWarmFrameId = 0
        return
      }
      const fadeOutProgress = clamp((fadeOutTimestamp - fadeOutStartMs) / fadeOutDurationMs, 0, 1),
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

/** 渲染循环的依赖边界。 */
