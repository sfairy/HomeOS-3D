import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'
import { precompileShaderPrograms, visiblePrecompileBudgetMs } from '../scene/shader-precompile'
import { finite } from '../loaders/normalization'
import { urlFlag } from './url-flags'
import {
  STUDIO_COMPAT_CAPTURES_PER_SYNC,
  STUDIO_COMPAT_NOTICE,
  bindStudioCompatChange,
  isStudioCompatMode,
  recordStudioGpuIncident,
  studioCompatModeSource,
} from './gpu-compat'
import {
  EDITOR_CONTACT_SHADOW_CAPTURES_PER_SYNC,
  interactionResourcePolicy,
  resolveSunShadowMapSize,
} from '../app/app-resources'
import type { StudioAppContext } from '../app/app-context'
import { getStageStartup } from '../app/stage-startup'
import { createOverviewStack } from '../scene/overview/stack'
import { hasPendingVisibleShaderWarmup, whenVisibleShaderWarmupSettled } from '../scene/shader-precompile'
import { createDemandFrameLoop } from '@/studio/bridge/scene/frame-loop'
import { sha256, stableCacheJSON } from '@/studio/bridge/scene/render-cache'
import { createEffectCache } from '../app/app-resources'
import { createPreviewResourceHandoff } from '../app/app-resources'
import { createContextResourceTracker } from '../app/app-resources'
import { createRenderInfoSnapshot, syncRenderInfoDataset } from './render-info'
import { countRendererStats } from '@/core/perf/render-counters'
import { createMotionBuffer } from '../scene/motion-buffer'
import { createBackgroundCache } from '../scene/background-cache'
import { installLightingShaderFailsafe, restoreLightingShaderChecksIfReady } from '../lights/lighting'
import type { LightingShaderFailsafe } from '../lights/lighting'
import { probeWebglAvailability, webglUnavailableMessage } from '@/core/perf/webgl-availability'
import type { WebglAvailability } from '@/core/perf/webgl-availability'
import { createWeatherAtmosphereController, installWeatherHostMessages } from '../lights/weather-atmosphere'
import { createSpotShadowAtlasController } from '../scene/shadow'
import { createRegionLightController } from '../plan/region-lights'
import { createContactShadowController } from '../plan/contact-shadow-controller'
import { normalizeNaturalPhase, normalizeSceneStyle } from '@/studio/shared/scene-styles'
import { setRenderPixelRatio } from './stats'

export interface AcquireRenderSurfaceDeps {
  appCtx: StudioAppContext
  collectLampEntries: () => any
  drawToActiveSurface: (drawingTargetCanvas?: any, drawingSourceImage?: any, isCancelled?: any) => any
  ensureLightCache: (lightEntries?: any) => any
  hasPendingSceneWork: () => any
  previewLightCacheCanvasElement: HTMLCanvasElement
  renderCacheWriter: any
  requestStudioRender: () => any
  sceneCacheDescriptor: (descriptorWidth?: any, descriptorHeight?: any) => any
  scheduleStudioRender: (renderDelayMs?: any) => any
  setFadeOverlay: (isOverlayVisible?: any) => any
  showCachedLights: (cacheMapForDisplay?: any) => any
}

export async function acquireRenderSurface(deps: AcquireRenderSurfaceDeps) {
  const {
    appCtx,
    collectLampEntries,
    drawToActiveSurface,
    ensureLightCache,
    hasPendingSceneWork,
    previewLightCacheCanvasElement,
    renderCacheWriter,
    requestStudioRender,
    sceneCacheDescriptor,
    scheduleStudioRender,
    setFadeOverlay,
    showCachedLights,
  } = deps

  if (
    ((appCtx.renderCommitTimeoutId = null),
    appCtx.isDisposed ||
      !appCtx.isHighDetailQuality ||
      renderCacheWriter?.closed ||
      !appCtx.threeRenderer ||
      appCtx.pendingRuntimeSettings ||
      appCtx.isRenderSuppressed ||
      appCtx.isWindowHidden ||
      appCtx.isCapturingLights ||
      appCtx.prewarmState ||
      appCtx.isPrewarming ||
      appCtx.isCurtainMoving ||
      appCtx.isVacuumMoving ||
      appCtx.isBackgroundMoving ||
      appCtx.isPrecompilePending)
  )
    return
  if (
    hasPendingSceneWork() ||
    appCtx.lightPrecompileController?.isBuilding() ||
    appCtx.lightPrecompileController?.isPending()
  ) {
    scheduleStudioRender(120)
    return
  }
  const sourceCanvasElement = appCtx.threeRenderer.domElement,
    readbackWidth = sourceCanvasElement.width,
    readbackHeight = sourceCanvasElement.height
  if (!readbackWidth || !readbackHeight) return
  const modelRevision = appCtx.modelRevisionCounter,
    shouldAbortSurface = () =>
      !appCtx.isDisposed &&
      appCtx.isHighDetailQuality &&
      !renderCacheWriter?.closed &&
      !hasPendingSceneWork() &&
      modelRevision === appCtx.modelRevisionCounter &&
      !appCtx.pendingRuntimeSettings &&
      !appCtx.isRenderSuppressed &&
      !appCtx.isWindowHidden &&
      !appCtx.prewarmState &&
      !appCtx.isPrewarming &&
      !appCtx.isCurtainMoving &&
      !appCtx.isVacuumMoving &&
      !appCtx.isBackgroundMoving &&
      !appCtx.isPrecompilePending
  appCtx.isCapturingLights = true
  let acquiredSurfaceCanvas: any,
    previousSurfaceCanvas: any = null,
    surfaceKey,
    isSurfaceSuspended = false
  try {
    const lampEntriesForCache = collectLampEntries(),
      surfaceRequestKey = sha256(
        stableCacheJSON({
          kind: 'settled-rgba-v1',
          base: sceneCacheDescriptor(readbackWidth, readbackHeight),
          lights: lampEntriesForCache.map(
            ({ item: lightEntryItem, itemKey: lightEntryKey, group: lightEntryGroup }: any) => ({
              key: lightEntryKey,
              enabled: lightEntryGroup?.enabled !== false,
              brightness: lightEntryItem.lightBrightness,
              temperature: lightEntryItem.lightTemperature,
              color: lightEntryItem.lightColorRgb || null,
            }),
          ),
        }),
      )
    if (
      ((surfaceKey = surfaceRequestKey),
      (acquiredSurfaceCanvas = await renderCacheWriter?.acquire(
        surfaceRequestKey,
        readbackWidth,
        readbackHeight,
        shouldAbortSurface,
      )),
      !shouldAbortSurface())
    )
      return
    if (hasPendingVisibleShaderWarmup(appCtx.threeRenderer)) {
      await whenVisibleShaderWarmupSettled(appCtx.threeRenderer)
      if (!shouldAbortSurface()) return
    }
    if (!acquiredSurfaceCanvas) {
      const lightCache = ensureLightCache(lampEntriesForCache)
      showCachedLights(lightCache)
      requestStudioRender()
      appCtx.threeRenderer.render(appCtx.threeScene, appCtx.threeCamera)
      acquiredSurfaceCanvas = document.createElement('canvas')
      previousSurfaceCanvas = acquiredSurfaceCanvas
      acquiredSurfaceCanvas.width = readbackWidth
      acquiredSurfaceCanvas.height = readbackHeight
      const context = acquiredSurfaceCanvas.getContext('2d')
      if (!context) throw new Error('当前浏览器无法创建静止画面缓存。')
      context.drawImage(sourceCanvasElement, 0, 0)
    }
    if (!shouldAbortSurface()) return
    const snapshotSurfacePainter = previewLightCacheCanvasElement.getContext('2d')
    if (!snapshotSurfacePainter) throw new Error('当前浏览器无法创建静止画面缓存。')
    previewLightCacheCanvasElement.width = readbackWidth
    previewLightCacheCanvasElement.height = readbackHeight
    snapshotSurfacePainter.clearRect(0, 0, readbackWidth, readbackHeight)
    snapshotSurfacePainter.drawImage(acquiredSurfaceCanvas.image || acquiredSurfaceCanvas, 0, 0)
    appCtx.lightGroupCacheByFloor.clear()
    appCtx.lightGainByFloor.clear()
    appCtx.isCacheReady = true
    appCtx.isFrameDirty = false
    sourceCanvasElement.dataset.lightCachePixels = String(readbackWidth * readbackHeight)
    sourceCanvasElement.dataset.lightCacheRetainedGroups = 'complete-frame'
    setFadeOverlay(true)
    previousSurfaceCanvas &&
      (drawToActiveSurface(surfaceKey, previousSurfaceCanvas, shouldAbortSurface), (previousSurfaceCanvas = null))
  } catch (snapshotError: any) {
    isSurfaceSuspended = true
    setFadeOverlay(false)
    window.HomeOSLog?.error!(snapshotError, {
      phase: 'interaction3d-settled-cache',
    })!
  } finally {
    try {
      acquiredSurfaceCanvas?.close?.()
      previousSurfaceCanvas && (previousSurfaceCanvas.width = previousSurfaceCanvas.height = 0)
    } finally {
      appCtx.isCapturingLights = false
    }
    appCtx.isFrameDirty &&
      (!isSurfaceSuspended || modelRevision !== appCtx.modelRevisionCounter) &&
      scheduleStudioRender(420)
  }
}

export interface CreateStudioRendererDeps {
  appCtx: StudioAppContext
  beginMotionMeasurement: (motionActivity?: any) => any
  bindFrameDriver: (frameCallback?: any) => any
  canBuildScene: () => any
  computeRenderPixelRatio: (isMotionQuality?: any) => any
  createOrbitControls: (orbitCamera?: any) => any
  disposeShadowAtlas: () => any
  effectCache: any
  endMotionMeasurement: (motionSession?: any) => any
  ensureDiagnosticsHud: () => any
  getPreviewFloorMode: () => any
  hasPendingSceneWork: () => any
  isEmbedStageMode: any
  isEmbeddedStage: any
  isPerformanceDiagnostics: any
  isRenderStatsTest: any
  lampsLayerIndex: any
  needsMotionPresentation: () => any
  planToWorldPoint: (calibrationFloor?: any, planPoint?: any) => any
  previewResources: any
  publishModelLoadState: () => any
  publishRenderStats: (deps?: any, publishTimestamp?: any, shouldForcePublish?: any) => any
  recordFrameTime: (frameTimestamp?: any) => any
  recordRenderTiming: (renderTimestamp?: any, cpuRenderMs?: any, motionActive?: any) => any
  refreshBaseLighting: () => any
  /** 每帧画完重算 3D 编辑叠层（渲染函数末尾的 `overlay.update`）。灯位圆点是「世界坐标 × 当前相机」的投影；挂在 orbitControls 的 `change` 上不够 —— 相机模式切换会 dispose 并重建 controls，旧监听静默失效，圆点就停在旧位置。 */
  refreshEditorOverlay: () => void
  renderStudioFrame: () => any
  resizeStudioRenderer: (sizeOptions?: any) => any
  scheduleLightPrecompile: () => any
  scheduleStudioRender: (renderDelayMs?: any) => any
  selectElement: (selectorText?: any) => any
  setShadowFreeze: (isFrozen?: any) => any
  setupSceneShadows: (root: unknown, options?: { rebuildAtlas?: boolean }) => number
  syncCameraModeControls: (cameraMode?: any) => any
  syncCameraViewControls: (cameraView?: any) => any
  updateCameraView: (cameraViewOptions?: any) => any
  updateMotionStats: (motionTimestamp?: any, isMotionActive?: any) => any
  updateRenderStatsHud: () => any
}

/** WebGL 可用性探测结果落日志。软件光栅化（SwiftShader 等）能出图但帧时间是硬件的几十倍；硬件则留一条 GPU 指纹 —— 线上报「3D 崩了」时第一件要确认的就是到底跑在什么 GPU / 驱动上（同一版本浏览器在不同 GPU 上表现完全不同）。 */
function reportWebglAvailability(availability: WebglAvailability): void {
  if (availability.isSoftware) {
    window.HomeOSLog?.warn?.('WebGL 走软件光栅化，3D 画面会明显变慢', {
      phase: 'studio-webgl-software',
      renderer: availability.renderer,
      vendor: availability.vendor,
    })
    return
  }
  window.HomeOSLog?.info?.('GPU 指纹', {
    phase: 'studio-gpu-info',
    api: availability.api,
    renderer: availability.renderer,
    vendor: availability.vendor,
  })
}

/** 建场景前的着色器预热（B12）。兼容模式跳过：`compileAsync` 会为整个场景一次性并行编译所有 program，是初始化阶段最大的一笔 GPU 提交，也正是 GPU 看门狗最容易判超时的地方 —— 我们用「后续交互偶尔编译卡一下」换「不至于把 GPU 进程搞崩」。 */
function startShaderWarmup(
  renderer: Parameters<typeof scheduleShaderWarmup>[0]['renderer'],
  scene: unknown,
  camera: unknown,
): (() => void) | null {
  if (isStudioCompatMode()) {
    window.HomeOSLog?.warn?.(STUDIO_COMPAT_NOTICE, {
      phase: 'studio-gpu-compat',
      source: studioCompatModeSource(),
    })
    return null
  }
  return scheduleShaderWarmup({ renderer, scene, camera })
}

function resolveContactShadowCaptureCap(isEmbeddedStage: boolean): number {
  if (isEmbeddedStage) return 1
  return isStudioCompatMode() ? STUDIO_COMPAT_CAPTURES_PER_SYNC : EDITOR_CONTACT_SHADOW_CAPTURES_PER_SYNC
}

/** 让「每一次主画面出图」都顺带刷新一次 3D 编辑叠层。而**画面变了叠层必须变**，所以唯一可靠的锚点就是「主相机出图」这一件事本身。 */
function installOverlayRefreshHook(
  appCtx: {
    threeRenderer: {
      render: (scene: unknown, camera: unknown) => unknown
      getRenderTarget?: () => unknown
    }
    threeCamera: unknown
  },
  refresh: () => void,
): void {
  const renderer = appCtx.threeRenderer
  if (!renderer || typeof renderer.render !== 'function') return
  const baseRender = renderer.render.bind(renderer)
  renderer.render = (scene: unknown, camera: unknown) => {
    const result = baseRender(scene, camera)
    // 只在「主相机 → 屏幕」这一路刷新；shadow atlas / 反射 / 导出都用自己的相机或帧缓冲。
    if (camera === appCtx.threeCamera && !renderer.getRenderTarget?.())
      // 叠层是纯 DOM：它出错绝不能把 3D 出帧一起带崩（否则表现为「转一下画面就停了」）。
      try {
        refresh()
      } catch (overlayError) {
        console.warn('[studio] 编辑叠层刷新失败', overlayError)
      }
    return result
  }
}

export function createStudioRenderer(deps: CreateStudioRendererDeps) {
  const {
    appCtx,
    beginMotionMeasurement,
    bindFrameDriver,
    canBuildScene,
    computeRenderPixelRatio,
    createOrbitControls,
    disposeShadowAtlas,
    endMotionMeasurement,
    ensureDiagnosticsHud,
    getPreviewFloorMode,
    hasPendingSceneWork,
    isEmbedStageMode,
    isEmbeddedStage,
    isPerformanceDiagnostics,
    isRenderStatsTest,
    lampsLayerIndex,
    needsMotionPresentation,
    planToWorldPoint,
    publishModelLoadState,
    publishRenderStats,
    recordFrameTime,
    recordRenderTiming,
    refreshBaseLighting,
    refreshEditorOverlay,
    renderStudioFrame,
    resizeStudioRenderer,
    scheduleLightPrecompile,
    scheduleStudioRender,
    selectElement,
    setShadowFreeze,
    setupSceneShadows,
    syncCameraModeControls,
    syncCameraViewControls,
    updateCameraView,
    updateMotionStats,
    updateRenderStatsHud,
  } = deps

  let disposeRendererEvents: (() => void) | null = null
  /** B12：presented 前的着色器空闲预热（compileAsync）。 */
  let shaderWarmupCanceller: (() => void) | null = null
  /** 灯光补丁编译兜底（见 `lighting-shader-failsafe.ts`）；渲染器建好之后才注册。 */
  let lightingShaderFailsafe: LightingShaderFailsafe | null = null
  /** 天气消息监听的卸载句柄（见 `installWeatherHostMessages`）。 */
  let disposeWeatherHostMessages: (() => void) | null = null
  /** 本实例登记的 `pagehide` 监听（具名 + 可摘）。 */
  const pageHideCleanups: Array<() => void> = []
  function registerPageHide(handler: () => void): void {
    const listener = () => handler()
    window.addEventListener('pagehide', listener, { once: true })
    pageHideCleanups.push(() => window.removeEventListener('pagehide', listener))
  }
  function removePageHideListeners(): void {
    for (const removeListener of pageHideCleanups.splice(0)) {
      try {
        removeListener()
      } catch {
        /* 宿主已拆时 remove 可能抛，忽略 */
      }
    }
  }
  const previewViewportElement = selectElement('#preview-3d')
  /** 创建 WebGL 渲染器，失败时逐步降级。预检只是提前省掉注定失败的三级尝试，不能当成硬闸门：
   * 有的环境（GPU 进程刚重启 / 离屏画布受限）预检拿不到上下文，但真正创建渲染器时能成功。
   * 预检失败时只尝试一种最保守的配置；确实仍失败再按「WebGL 已被禁用」上报并记一条故障。 */
  function createRendererWithFallback() {
    const availability = probeWebglAvailability()
    if (availability.available) reportWebglAvailability(availability)
    else
      window.HomeOSLog?.warn?.('WebGL 预检未通过，尝试直接创建渲染器', {
        phase: 'studio-webgl-probe-failed',
        api: availability.api,
        renderer: availability.renderer,
        vendor: availability.vendor,
      })
    const attempts = availability.available
      ? ([
          { antialias: true, alpha: true, powerPreference: 'high-performance' },
          { antialias: false, alpha: true, powerPreference: 'default' },
          { antialias: false, alpha: true },
        ] as const)
      : ([{ antialias: false, alpha: true, powerPreference: 'default' }] as const)
    let lastError: unknown = null
    for (let index = 0; index < attempts.length; index += 1) {
      try {
        const renderer = new THREE.WebGLRenderer(attempts[index] as any)
        if (!availability.available) {
          window.HomeOSLog?.info?.('WebGL 预检失败但渲染器创建成功', {
            phase: 'studio-webgl-probe-recovered',
          })
        } else if (index > 0) {
          window.HomeOSLog?.warn?.('3D 渲染器已降级创建', {
            phase: 'studio-webgl-fallback',
            attempt: index,
          })!
        }
        return renderer
      } catch (rendererError: unknown) {
        lastError = rendererError
        window.HomeOSLog?.warn?.(rendererError, {
          phase: 'studio-webgl-attempt',
          attempt: index,
        })!
      }
    }
    if (!availability.available) {
      // 记一条带时间的故障：同一环境短时间内反复拿不到 GL 时，下次引导直接进兼容模式，而不是每次都以「最高画质 + 着色器预热」去撞同一堵墙（见 studio-gpu-compat.ts）。
      recordStudioGpuIncident('webgl-unavailable')
      window.HomeOSLog?.warn?.('WebGL 不可用，跳过渲染器创建', {
        phase: 'studio-webgl-unavailable',
        api: availability.api,
        renderer: availability.renderer,
        vendor: availability.vendor,
      })
      throw new Error(webglUnavailableMessage())
    }
    throw lastError || new Error('无法创建 WebGL 渲染器')
  }
  try {
    appCtx.threeScene = new THREE.Scene()
    appCtx.threeCamera = new THREE.OrthographicCamera(-5, 5, 5, -5, 0.05, 200)
    appCtx.threeCamera.layers.enable(lampsLayerIndex)
    appCtx.threeRenderer = createRendererWithFallback()
    // 在渲染函数末尾统一刷一次编辑叠层（灯位圆点 / 圆环 / 高度手柄）。这里包住 `render` 建立同一个不变量：**画面更新 ⇒ 叠层更新**，与走哪条渲染路径无关（帧循环、直接 `renderStudioFrame`、灯光缓存、静止画面缓存）。
    installOverlayRefreshHook(appCtx, refreshEditorOverlay)
    // 非嵌入舞台（= 编辑态）才追踪上下文资源；嵌入舞台用的是宿主页面共享的渲染上下文。
    isEmbedStageMode || (appCtx.contextResources = createContextResourceTracker(appCtx.threeRenderer))
    // 灯光补丁的编译兜底会临时打开 checkShaderErrors（见 installLightingShaderFailsafe），所以舞台上的 `checkShaderErrors = false` 也交给它统一管。
    lightingShaderFailsafe = installLightingShaderFailsafe({
      appCtx,
      setupSceneShadows,
      scheduleStudioRender,
    })
    appCtx.threeRenderer.setPixelRatio(computeRenderPixelRatio())
    appCtx.threeRenderer.outputColorSpace = THREE.SRGBColorSpace
    appCtx.threeRenderer.toneMapping = THREE.NeutralToneMapping
    appCtx.threeRenderer.toneMappingExposure = 1.04
    isEmbeddedStage &&
      isEmbedStageMode &&
      ((appCtx.shadowAtlasCanvas = createMotionBuffer({
        THREE,
        renderer: appCtx.threeRenderer,
        maxSamples: interactionResourcePolicy.motion.maxSamples,
      })),
      registerPageHide(() => {
        disposeShadowAtlas(), appCtx.shadowAtlasCanvas.dispose()
      }))
    appCtx.threeRenderer.shadowMap.enabled = !isEmbedStageMode || interactionResourcePolicy.stageSunShadow.enabled
    appCtx.threeRenderer.shadowMap.type = THREE.VSMShadowMap
    previewViewportElement.append(appCtx.threeRenderer.domElement)
    isEmbeddedStage &&
      ((appCtx.compiledShaderCache = createBackgroundCache({
        THREE,
        renderer: appCtx.threeRenderer,
      })),
      (deps.effectCache = createEffectCache({
        THREE,
        renderer: appCtx.threeRenderer,
      })),
      (deps.previewResources = createPreviewResourceHandoff((resource: any) => resource?.dispose?.())),
      registerPageHide(() => {
        appCtx.compiledShaderCache?.dispose(), deps.effectCache?.dispose(), deps.previewResources?.release()
      }))
    ensureDiagnosticsHud()
    appCtx.orbitControls = createOrbitControls(appCtx.threeCamera)
    publishModelLoadState()
    // 不写字面量：默认值来自设置（草稿）或相机对象，避免「按钮默认正交、相机默认透视」。
    syncCameraModeControls()
    syncCameraViewControls()
    appCtx.hemisphereLight = new THREE.HemisphereLight(12504556, 1515053, 1.12)
    appCtx.hemisphereLight.layers.enable(lampsLayerIndex)
    appCtx.threeScene.add(appCtx.hemisphereLight)
    appCtx.ambientLight = new THREE.AmbientLight(7175581, 0.42)
    appCtx.ambientLight.layers.enable(lampsLayerIndex)
    appCtx.threeScene.add(appCtx.ambientLight)
    appCtx.mainDirectionalLight = new THREE.DirectionalLight(14543103, 2.05)
    appCtx.mainDirectionalLight.position.set(-7, 22, 6)
    appCtx.mainDirectionalLight.castShadow = true
    appCtx.mainDirectionalLight.shadow.mapSize.set(
      resolveSunShadowMapSize(isEmbedStageMode),
      resolveSunShadowMapSize(isEmbedStageMode),
    )
    isEmbedStageMode &&
      ((appCtx.mainDirectionalLight.shadow.bias = interactionResourcePolicy.stageSunShadow.bias),
      (appCtx.mainDirectionalLight.shadow.normalBias = interactionResourcePolicy.stageSunShadow.normalBias),
      // 静态：只在场景重建（`setupSceneShadows` 会打 needsUpdate）与交互期由`setShadowsEnabled` 放开，日常帧不重渲阴影图。
      (appCtx.threeRenderer.shadowMap.autoUpdate = false))
    appCtx.mainDirectionalLight.shadow.camera.left = -20
    appCtx.mainDirectionalLight.shadow.camera.right = 20
    appCtx.mainDirectionalLight.shadow.camera.top = 20
    appCtx.mainDirectionalLight.shadow.camera.bottom = -20
    appCtx.mainDirectionalLight.shadow.autoUpdate = false
    appCtx.mainDirectionalLight.shadow.needsUpdate = true
    appCtx.mainDirectionalLight.layers.enable(lampsLayerIndex)
    appCtx.threeScene.add(appCtx.mainDirectionalLight)
    appCtx.fillDirectionalLight = new THREE.DirectionalLight(8886724, 0.72)
    appCtx.fillDirectionalLight.position.set(9, 7, -10)
    appCtx.fillDirectionalLight.layers.enable(lampsLayerIndex)
    appCtx.threeScene.add(appCtx.fillDirectionalLight)
    appCtx.topDirectionalLight = new THREE.DirectionalLight(15791103, 0.68)
    appCtx.topDirectionalLight.position.set(0, 16, 1)
    appCtx.topDirectionalLight.layers.enable(lampsLayerIndex)
    appCtx.threeScene.add(appCtx.topDirectionalLight)
    /** 天气大气：把天气键换成光照系数（主光 / 环境光 / 曝光 / 雾）。 */
    appCtx.weatherAtmosphere = createWeatherAtmosphereController({
      appCtx,
      THREE,
      /** 重绘一步：走「**不重算阴影**」的那条路径。三条看似可行的捷径都必须避开。 */
      requestRender: () => {
        appCtx.isLightCacheReady = false
        appCtx.isLightCacheDeferred = true
        appCtx.isLightCachePending = true
        appCtx.lightingScheduler?.wake?.()
      },
    })
    disposeWeatherHostMessages = installWeatherHostMessages(appCtx)
    appCtx.sceneRootNode = new THREE.Group()
    appCtx.threeScene.add(appCtx.sceneRootNode)
    let previousOverviewSource: any,
      previousOverviewGap: any,
      overviewStackCenter = [0, 0, 0],
      floorBoundsById = new Map()

    /** 建 / 换光影管线。两条管线互斥，**不能并存**：轻量柔光会在 `scene.onBeforeRender` 里换掉受光面材质，标准光影的聚光灯阴影图集则按逐灯投影另算一套；同时存在会得到「双倍亮度 + 两套阴影」。 */
    function setupLightingPipeline(useRegion: boolean) {
      appCtx.lightPrecompileController?.dispose?.()
      appCtx.regionLightController?.dispose?.()
      appCtx.contactShadowController?.dispose?.()
      appCtx.lightPrecompileController = null
      appCtx.regionLightController = null
      appCtx.contactShadowController = null
      if (!useRegion) {
        appCtx.lightPrecompileController = createSpotShadowAtlasController({
          THREE,
          renderer: appCtx.threeRenderer,
          scene: appCtx.threeScene,
          camera: appCtx.threeCamera,
          syncBeforeRender: isEmbeddedStage,
          // 嵌入舞台切层时旧楼层还在淡出，保留它的阴影层，避免切层那几帧阴影闪一下。
          retainDetachedFloors: isEmbeddedStage,
          // 图集彻底失败时把原生逐灯阴影重排一遍；否则这些灯会一直停在`castShadow = false`，用户看到的是一整片没有阴影的场景。
          onFallback: (failedRoot: unknown) =>
            setupSceneShadows(failedRoot, {
              rebuildAtlas: false,
            }),
          requestFrame: renderStudioFrame,
          canBuild: () =>
            !document.hidden &&
            !appCtx.pendingRuntimeSettings &&
            !appCtx.isRenderSuppressed &&
            !appCtx.isPrewarming &&
            !appCtx.isCurtainMoving &&
            !appCtx.isVacuumMoving &&
            !appCtx.isBackgroundMoving &&
            !appCtx.isWindowHidden &&
            !appCtx.isCapturingLights &&
            !hasPendingSceneWork(),
        })
        return
      }
      appCtx.contactShadowController = createContactShadowController({
        THREE,
        renderer: appCtx.threeRenderer,
        ...(isEmbeddedStage ? interactionResourcePolicy.contactShadows : {}),
        persistentCache: isEmbeddedStage ? getStageStartup()?.shadowCache : null,
        getRoot: () => appCtx.sceneRootNode,
        requestFrame: renderStudioFrame,
        followMotion: true,
        deferTransientCaptures: isEmbeddedStage,
        maxCapturesPerSync: resolveContactShadowCaptureCap(isEmbeddedStage),
        deferSurfaceBake: isEmbeddedStage,
        deferInitialBake: isEmbeddedStage,
        surfaceBatchSize: isEmbeddedStage ? 4 : 2,
        canBuild: canBuildScene,
      })
      appCtx.regionLightController = createRegionLightController({
        THREE,
        renderer: appCtx.threeRenderer,
        reuseRendererMatrices: isEmbeddedStage && interactionResourcePolicy.reuseLightMatrices,
        scene: appCtx.threeScene,
        getRoot: () => appCtx.sceneRootNode,
        contactShadows: appCtx.contactShadowController,
        requestFrame: renderStudioFrame,
      })
      // 控制器建好就先把当前的太阳方向 / 阴影浓度灌进去：`refreshBaseLighting` 可能在它之前就跑过一次（那时还没有 controller），不补这一下，首帧墙面会按uniform 的缺省方向算朝向，切层后也不会自己纠正。
      if (appCtx.mainDirectionalLight) {
        appCtx.regionLightController.setSunDirection(
          appCtx.mainDirectionalLight.position.x,
          appCtx.mainDirectionalLight.position.y,
          appCtx.mainDirectionalLight.position.z,
        )
        appCtx.regionLightController.setSunShadowScale(appCtx.mainDirectionalLight.shadow?.intensity ?? 0.18)
      }
      appCtx.regionLightController.setSceneStyle?.(
        normalizeSceneStyle(appCtx.sceneStyle),
        normalizeNaturalPhase(appCtx.naturalPhase),
      )
    }

    /** 供绘制页切换光影模式：换管线 + 让调用方重建灯光层（灯光要重新注册）。 */
    appCtx.applyLightingPipeline = (mode: 'standard' | 'region', options?: { render?: boolean }) => {
      appCtx.previewLightingMode = mode
      setupLightingPipeline(isEmbedStageMode || mode === 'region')
      refreshBaseLighting()
      options?.render === false || renderStudioFrame()
    }

    appCtx.overviewStackController = createOverviewStack({
      THREE,
      renderer: appCtx.threeRenderer,
      scene: appCtx.threeScene,
      getCamera: () => appCtx.threeCamera,
      getLayout: () => {
        const overviewFloors = appCtx.studioProject?.floors || [],
          overviewFloorGap = appCtx.pendingRuntimeSettings
            ? finite(appCtx.studioProject?.exportFloorGap, 3)
            : finite(appCtx.studioProject?.previewFloorGap, 3)
        if (
          appCtx.studioProject?.uniformOverviewStack &&
          (previousOverviewSource !== appCtx.studioProject || previousOverviewGap !== appCtx.sceneRevisionCount)
        ) {
          const overviewBoundsBox = new THREE.Box3()
          floorBoundsById = new Map()
          for (const overviewFloor of overviewFloors) {
            const floorBoundsPoints: any[] = []
            for (const floorWall of overviewFloor.scene.walls)
              for (const wallEndpoint of [floorWall.start, floorWall.end]) {
                const overviewWallWorldPoint = planToWorldPoint(overviewFloor, wallEndpoint)
                overviewBoundsBox.expandByPoint(
                  new THREE.Vector3(overviewWallWorldPoint.x, 0, overviewWallWorldPoint.z),
                ),
                  floorBoundsPoints.push(
                    [overviewWallWorldPoint.x, 0, overviewWallWorldPoint.z],
                    [overviewWallWorldPoint.x, finite(floorWall.height, 2.8), overviewWallWorldPoint.z],
                  )
              }
            floorBoundsById.set(overviewFloor.id, floorBoundsPoints)
          }
          ;(overviewStackCenter = (
            overviewBoundsBox.isEmpty() ? new THREE.Vector3() : overviewBoundsBox.getCenter(new THREE.Vector3())
          ).toArray()),
            (previousOverviewSource = appCtx.studioProject),
            (previousOverviewGap = appCtx.sceneRevisionCount)
        }
        return {
          enabled: appCtx.studioProject?.uniformOverviewStack === true,
          floors: overviewFloors,
          gap: overviewFloorGap,
          bounds: floorBoundsById,
          cullMovingFloors: true,
          center: [
            overviewStackCenter[0],
            ((overviewFloors.length - 1) * overviewFloorGap) / 2,
            overviewStackCenter[2],
          ],
          amount: appCtx.animatedTransitionValue ?? (getPreviewFloorMode() === 'all' ? 1 : 0),
        }
      },
    })
    registerPageHide(() => appCtx.overviewStackController?.dispose())
    // 光影管线可切换（绘制页的「标准光影 / 轻量柔光」）。嵌入舞台仍由 `isEmbedStageMode` 固定；绘制页初值取户型草稿里的 `lightingMode`。
    setupLightingPipeline(isEmbedStageMode || appCtx.previewLightingMode === 'region')
    refreshBaseLighting()
    appCtx.resizeObserverInstance = new ResizeObserver(() => resizeStudioRenderer())
    appCtx.resizeObserverInstance.observe(previewViewportElement)
    // 像素比只在建渲染器 / 分辨率设置变化时算一次，所以「兼容模式开关被改」必须自己重算：开关由宿主属性面板从**另一个文档**写进 localStorage，`storage` 事件是唯一的即时通知。少了这一步，「退出兼容模式」按钮点了也还是 1×，要等下一次改分辨率才恢复 —— 按钮看起来没生效，用户只会反复点。
    registerPageHide(
      bindStudioCompatChange(() => {
        if (!appCtx.threeRenderer) return
        setRenderPixelRatio({ appCtx }, computeRenderPixelRatio())
        resizeStudioRenderer()
        renderStudioFrame()
      }),
    )
    updateCameraView()
    let lastStatsPublishMs = performance.now(),
      lastMotionMs = -Infinity,
      lastRenderResourcesPublishMs = 0,
      lastRenderFrameChecksPublishMs = 0
    const lastRenderInfo = createRenderInfoSnapshot()
    const stepStudioFrame = (frameStepTimestamp = performance.now()) => {
      if (!appCtx.threeRenderer) return
      restoreLightingShaderChecksIfReady(appCtx, lightingShaderFailsafe)
      const frameStepDelta = Math.min(Math.max((frameStepTimestamp - lastStatsPublishMs) / 1000, 0), 0.05)
      if (
        ((lastStatsPublishMs = frameStepTimestamp),
        document.hidden || (isEmbeddedStage && appCtx.isExternalModelPending))
      )
        return Infinity
      const didControlsUpdate = appCtx.orbitControls.update(frameStepDelta)
      didControlsUpdate && (lastMotionMs = frameStepTimestamp)
      const renderWakeValue = frameStepTimestamp - lastMotionMs < 600 ? 0 : Infinity
      didControlsUpdate && (appCtx.isLightCacheReady = true)
      const motionMeasureSkipped = appCtx.isRenderSuppressed || didControlsUpdate || appCtx.isPrewarming
      if (
        (updateMotionStats(frameStepTimestamp, motionMeasureSkipped),
        !appCtx.isLightCacheReady && !appCtx.isLightCacheDeferred && appCtx.isLightCachePending)
      )
        return renderWakeValue
      const lightCacheUsable = appCtx.isLightCacheReady || !appCtx.isLightCachePending
      appCtx.isLightCacheReady = appCtx.isLightCacheDeferred = false
      const motionMeasurement = beginMotionMeasurement(motionMeasureSkipped),
        motionMeasureStartMs = isPerformanceDiagnostics ? performance.now() : 0
      setShadowFreeze(lightCacheUsable)
      const motionMeasureMs = isPerformanceDiagnostics ? performance.now() - motionMeasureStartMs : 0
      endMotionMeasurement(motionMeasurement)
      recordRenderTiming(frameStepTimestamp, motionMeasureMs, motionMeasureSkipped)
      isPerformanceDiagnostics && renderWakeValue === Infinity && publishRenderStats(frameStepTimestamp, true)
      const render = appCtx.threeRenderer.info.render
      // 常驻计数：draw call 与 GPU 对象数（一次属性读，无分配）。让批次 3 的批合并与「楼层复用」有可断言的数字，而不是只在 ?render-stats-test 下可见。
      countRendererStats(
        render.calls,
        appCtx.threeRenderer.info.memory.geometries,
        appCtx.threeRenderer.info.memory.textures,
      )
      if (
        (syncRenderInfoDataset(appCtx.threeRenderer.domElement.dataset, render, lastRenderInfo),
        isEmbeddedStage &&
          (isPerformanceDiagnostics || isRenderStatsTest) &&
          (lastRenderResourcesPublishMs === 0 || frameStepTimestamp - lastRenderResourcesPublishMs >= 500))
      ) {
        lastRenderResourcesPublishMs = frameStepTimestamp
        const stringify = JSON.stringify({
          ...appCtx.threeRenderer.info.memory,
          programs: appCtx.threeRenderer.info.programs?.length,
          contact: appCtx.contactShadowController?.stats,
        })
        appCtx.threeRenderer.domElement.dataset.renderResources !== stringify &&
          (appCtx.threeRenderer.domElement.dataset.renderResources = stringify)
      }
      return (
        updateRenderStatsHud(),
        recordFrameTime(),
        (appCtx.isLightCachePending = true),
        isEmbeddedStage && appCtx.threeRenderer.domElement.dispatchEvent(cameraFrameEvent),
        renderWakeValue
      )
    }
    {
      appCtx.lightingScheduler = createDemandFrameLoop({
        // 按推进间隔对齐截止时间（舞台侧同款），避免 setTimeout 抖动顶帧。
        alignDeadlines: true,
        // 默认 60；`?max-fps=120` 在高刷屏上做真机 A/B（天气画质阈值按 60 帧间隔标定）。
        maxFps: Number(urlFlag('max-fps')) || 60,
        onWake() {
          const publishNowMs = performance.now()
          publishNowMs - lastStatsPublishMs > 50 && (lastStatsPublishMs = publishNowMs)
        },
        step(frameStepSeconds: any) {
          // 分类过渡期间顺带记录 GL 帧耗时（没有采样会话时为 null，`render()` 直接忽略）。
          const categoryFrameStartedAt = appCtx.categoryDiagnostics?.startFrame?.() ?? null
          const frameStepResult = stepStudioFrame(frameStepSeconds)
          appCtx.categoryDiagnostics?.render?.(categoryFrameStartedAt, {
            calls: appCtx.threeRenderer?.info?.render?.calls ?? 0,
          })
          const checksPublishNow = performance.now()
          if (checksPublishNow - lastRenderFrameChecksPublishMs >= 500) {
            lastRenderFrameChecksPublishMs = checksPublishNow
            appCtx.threeRenderer.domElement.dataset.renderFrameChecks = String(appCtx.lightingScheduler.stats.frames)
          }
          return frameStepResult
        },
      })
      const rendererDomElement = appCtx.threeRenderer.domElement
      let rendererEventsDisposed = false
      const wakeStudio = () => appCtx.lightingScheduler.wake(),
        handlePageVisibility = () => {
          lastStatsPublishMs = performance.now()
          const shouldPresentMotion = needsMotionPresentation()
          appCtx.lightingScheduler.setAvailable(shouldPresentMotion)
          shouldPresentMotion
            ? (appCtx.lightPrecompileController?.setContextLost(false),
              renderStudioFrame(),
              appCtx.isFrameDirty && scheduleStudioRender())
            : (disposeShadowAtlas(),
              appCtx.compiledShaderCache?.clear(),
              window.clearTimeout(appCtx.renderCommitTimeoutId),
              (appCtx.renderCommitTimeoutId = null))
        },
        handleParentVisibility = (visibilityEvent: any) => {
          appCtx.isHighDetailQuality = visibilityEvent.detail === true
          handlePageVisibility()
          appCtx.isHighDetailQuality && appCtx.isEnvironmentLoading && scheduleLightPrecompile()
        },
        unbindFrameDriver = bindFrameDriver(handlePageVisibility)
      rendererDomElement.addEventListener('hb-i3d-parent-visibility', handleParentVisibility)
      for (const visibilityEventName of [
        'pointerdown',
        'pointermove',
        'pointerup',
        'pointercancel',
        'wheel',
        'keydown',
        'keyup',
      ])
        rendererDomElement.addEventListener(visibilityEventName, wakeStudio, {
          passive: true,
        })
      document.addEventListener('visibilitychange', handlePageVisibility)
      // 手机 PWA 旋转：iOS 在旋转瞬间会把 `innerHeight` 换掉而元素尺寸晚一拍才更新，ResizeObserver 因此只收到一次「中间态」尺寸，画布按旧比例拉伸后就再没有人纠正 —— 表现是「旋转后 3D 画面停住 / 比例不对」。这里在旋转事件后连等两帧再算尺寸与取景，第二帧拿到的是最终布局；同时强制重绘一次，避免 rAF 在后台被节流后停在旧帧。
      let viewportTurnFrame = 0
      const handleViewportTurn = () => {
        cancelAnimationFrame(viewportTurnFrame)
        viewportTurnFrame = requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            viewportTurnFrame = 0
            resizeStudioRenderer()
            lastStatsPublishMs = performance.now()
            renderStudioFrame()
          }),
        )
      }
      window.addEventListener('orientationchange', handleViewportTurn)
      screen.orientation?.addEventListener?.('change', handleViewportTurn)
      disposeRendererEvents = () => {
        if (rendererEventsDisposed) return
        rendererEventsDisposed = true
        // 先摘本实例登记过的 pagehide（含它自己）：否则闭包把 appCtx / deps 钉住。
        removePageHideListeners()
        unbindFrameDriver()
        cancelAnimationFrame(viewportTurnFrame)
        window.removeEventListener('orientationchange', handleViewportTurn)
        screen.orientation?.removeEventListener?.('change', handleViewportTurn)
        document.removeEventListener('visibilitychange', handlePageVisibility)
        rendererDomElement.removeEventListener('hb-i3d-parent-visibility', handleParentVisibility)
        for (const removeEventName of [
          'pointerdown',
          'pointermove',
          'pointerup',
          'pointercancel',
          'wheel',
          'keydown',
          'keyup',
        ])
          rendererDomElement.removeEventListener(removeEventName, wakeStudio)
        try {
          appCtx.lightingScheduler?.dispose?.()
          appCtx.lightPrecompileController?.dispose?.()
          appCtx.regionLightController?.dispose?.()
          appCtx.contactShadowController?.dispose?.()
          // 兜底注册的 onShaderError 闭包住整个 appCtx；不注销会在下一次引导里留着旧 handler。
          lightingShaderFailsafe?.dispose()
          lightingShaderFailsafe = null
          shaderWarmupCanceller?.()
          shaderWarmupCanceller = null
          disposeWeatherHostMessages?.()
          disposeWeatherHostMessages = null
          appCtx.weatherAtmosphere?.dispose?.()
          appCtx.weatherAtmosphere = null
        } catch {
          /* 清理期失败无需处理：资源可能已释放 / 上下文已丢失 */
        }
      }
      // 整页卸载（pagehide）与 SPA 内显式回收都会走到同一个清理函数，重复调用是幂等的。
      registerPageHide(disposeRendererEvents)
      // B12：先让首帧出画，再在空闲时用 compileAsync 预热着色器，减少后续交互的编译卡顿。
      shaderWarmupCanceller = startShaderWarmup(appCtx.threeRenderer, appCtx.threeScene, appCtx.threeCamera)
      handlePageVisibility()
      wakeStudio()
    }
  } catch (frameDriverError: unknown) {
    const frameDriverMessage =
      frameDriverError instanceof Error ? frameDriverError.message : String(frameDriverError ?? '')
    const webglMessageElement = selectElement('#webgl-message') as HTMLElement | null
    if (webglMessageElement) webglMessageElement.hidden = false
    if (window.parent !== window) {
      window.parent.postMessage(
        {
          channel: 'hb-i3d-v1',
          type: 'error',
          message: `3D 画面初始化失败：${frameDriverMessage || 'WebGL 上下文不可用'}`,
        },
        window.location.origin,
      )
    }
    window.HomeOSLog?.error?.(frameDriverError, {
      phase: 'studio-webgl-init',
    })
    console.error(frameDriverError)
    // 引导中途中止时渲染器可能已经建好：兜底 handler 也一并撤掉，避免挂到废弃上下文上。
    removePageHideListeners()
    // 上下文资源追踪器给 `EventDispatcher.prototype.addEventListener` 装了引用计数补丁：不在失败分支里还原，整个页面会一直带着这个补丁，并继续收集后续渲染器的资源。
    try {
      appCtx.contextResources?.dispose?.()
    } catch {
      /* 清理期失败无需处理：资源可能已释放 / 上下文已丢失 */
    }
    appCtx.contextResources = null
    lightingShaderFailsafe?.dispose()
    lightingShaderFailsafe = null
    disposeWeatherHostMessages?.()
    disposeWeatherHostMessages = null
  }

  return disposeRendererEvents
}

/** 逐帧分发的相机帧事件（嵌入舞台专用）。 */
const cameraFrameEvent = typeof Event === 'undefined' ? null : new Event('hb-i3d-camera-frame')

/** presented 前的 shader 预热（B12）。 */
type CompilableRenderer = Parameters<typeof precompileShaderPrograms>[0]

type ShaderWarmupOptions = {
  renderer: CompilableRenderer
  scene: unknown
  camera: unknown
  idleTimeoutMs?: number
}

type IdleCapableGlobal = typeof globalThis & {
  requestIdleCallback?: (callback: () => void, options?: { timeout?: number }) => number
  cancelIdleCallback?: (handle: number) => void
}

function idleCapableGlobal(): IdleCapableGlobal {
  return globalThis as IdleCapableGlobal
}

/** 在空闲时段预热 scene/camera 的 program；返回取消函数（渲染器销毁时调用）。失败静默。 */
function scheduleShaderWarmup({ renderer, scene, camera, idleTimeoutMs = 1200 }: ShaderWarmupOptions): () => void {
  if (typeof renderer?.compile !== 'function') return () => {}
  const idleGlobal = idleCapableGlobal()
  let canceled = false
  let idleCallbackId: number | null = null
  const runWarmup = () => {
    idleCallbackId = null
    if (canceled) return
    try {
      precompileShaderPrograms(
        renderer,
        scene as Parameters<typeof precompileShaderPrograms>[1],
        camera as Parameters<typeof precompileShaderPrograms>[2],
        () => !canceled,
        {
          visibleOnly: true,
          pollInterval: 16,
          budgetMs: visiblePrecompileBudgetMs,
        },
      ).catch(() => {
        /* 预热失败静默降级 */
      })
    } catch {
      /* 预热失败静默降级 */
    }
  }
  if (typeof idleGlobal.requestIdleCallback !== 'function') runWarmup()
  else idleCallbackId = idleGlobal.requestIdleCallback(runWarmup, { timeout: idleTimeoutMs })
  return () => {
    canceled = true
    if (idleCallbackId !== null) {
      idleGlobal.cancelIdleCallback?.(idleCallbackId)
      idleCallbackId = null
    }
  }
}
