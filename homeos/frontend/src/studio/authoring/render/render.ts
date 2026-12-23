import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'
import { clamp } from '../plan/geometry'
import { DEFAULT_BASE_LIGHTING, finite, normalizeBaseLighting } from '../loaders/normalization'
import type { CameraInteractionOptions, LightEffectOptions } from '../app/app-types'
import {
  CAMERA_ZOOM_MAX,
  MAX_CAMERA_POLAR_ANGLE,
  ORBIT_MAX_ZOOM,
  ORBIT_MIN_ZOOM,
  clampCameraFocalLength,
  clampCameraZoom,
  constrainCameraPose as constrainCameraPoseImpl,
  constrainCameraPosition,
} from '../scene/camera-constraints'
import { forceWebGLContextLoss } from '../../shared/util/webgl-dispose'
import { isPerformanceDiagnostics as hasPerformanceDiagnosticsFlag, urlFlag } from './url-flags'
import { invalidateStudioCompatDecisionCache } from './gpu-compat'
import {
  configureCappedGroundReflection,
  createMotionIdleQualityApplier,
  createSceneTextureAnisotropySync,
  createShadowCasterMuter,
} from './idle-quality'
import { interactionResourcePolicy } from '../app/app-resources'
import type { StudioAppContext } from '../app/app-context'
import { trimRetainedFloors as trimRetainedFloorsImpl } from '../scene/floor/cache-budget'
import { normalizeNaturalPhase, normalizeSceneStyle } from '@/studio/shared/scene-styles'
import { sceneModelOrigin } from '../plan/courtyard-geometry'
import { createInteractionBatches } from '../app/app-resources'
import { getStageStartup } from '../app/stage-startup'
import { createStartupPresentation } from '../scene/startup-presentation'
import { createGroundReflections, createReflectionDetail, createReflectionPasses } from '../reflection/reflection'
import { createOverviewDetail } from '../scene/overview/detail'
import { overviewFloorId as overviewFloorIdOf } from '../scene/overview/stack'
import { createFloorTransition } from '../scene/floor/transition'
import { createMotionPresentation } from '../scene/motion-presentation'
import { whenVisibleShaderWarmupSettled } from '../scene/shader-precompile'
import { transformSceneCamera } from '@/studio/bridge/scene/camera-frame'
import { nextAnimationFrame } from '@/studio/shared/viewport-transition'
import { normalizeGroundReflection as normalizeGroundReflectionImpl } from '@/studio/bridge/scene/reflection-settings'
import { sceneSyncFailureMessage, sceneUpdatePlan as sceneUpdatePlanImpl } from '@/studio/bridge/scene/update-plan'
import { createDemandFrameLoop } from '@/studio/bridge/scene/frame-loop'
import { withRequestTimeout } from '@/studio/shared/util/request-timeout'
import {
  createLightTransition,
  lightEffectColorHex as lightEffectColorHexImpl,
  lightTransitionDurationMs as lightTransitionDurationMsImpl,
  mapLightEffectState as mapLightEffectStateImpl,
  sampleLightTransition,
} from '@/studio/bridge/light-motion'
import { lightBrightnessResponse } from '../lights/app-light-data'
import { syncStripFixture } from '../lights/strip-light'
import { lampItemTypeSet } from '../items/item-catalog'
import { composeItemKey } from '../editor/naming'
import { normalizeStudioDocument } from '../scene/payload/document-payload'
import { mergeFloors } from '../app/store'
import { createStudioRenderContext } from '../app/app-resources'
import { computeDownlightRange } from '../scene/scene-geometry'
import { materialThemeController } from '../materials/material-theme'
import { fetchMaterialTheme } from '../materials/material-theme-source'
import { STUDIO_RANGE_SCENE_ID } from '@/studio/shared/scene/studio-light-ranges'
import { createViewGestureLimit, isViewGestureRaycastHit } from '../scene/view-gesture'
import { setRenderPixelRatio } from './stats'

export {
  cameraSettings,
  getCameraMode,
  getCameraView,
  getCameraTopRotation,
  buildCameraUpVector,
  getCameraFocalLength,
  syncCameraModeControls,
  syncCameraViewControls,
  syncCameraFocalLengthControl,
  applyCameraFocalLength,
  captureCameraView,
  storeFixedCameraView,
  updateCameraPlanes,
  computeVisibleHeight,
  adjustFrameSize,
  computeFrameSize,
  resolveFrameSize,
  applyOrthoFrame,
  captureOverviewCamera,
} from './camera-view'

export { beginMotionMeasurement, endMotionMeasurement, needsMotionPresentation } from './camera-motion'

export {
  saveCameraView,
  applyCameraSnapshot,
  setCameraView,
  setCameraMode,
  applyCameraState,
  handleOrbitStart,
  handleOrbitChange,
  handleOrbitEnd,
  createOrbitControls,
  updateMotionStats,
} from './camera-actions'

export {
  renderStudioFrame,
  bindFrameDriver,
  setFadeOverlay,
  hasPendingSceneWork,
  canBuildScene,
  drawToActiveSurface,
  awaitNextFramePair,
  captureFramePixels,
  rerenderScene,
  ensureRenderReady,
  waitForIdleFrame,
  scheduleStudioRender,
  discardLightingEdit,
  resetPlanInteraction,
  endStudioGesture,
  isEffectCacheReady,
  publishRenderStats,
  fadeLightsIn,
  fadeLightsOut,
} from './frame-control'

import {
  applyOrbitControlSettingsTo,
  attachReflectionProbeMesh,
  bindNamedPageHideOnce,
  createRenderLoopTeardown,
  syncViewOffsetFor,
} from './frame-control'
import type { PageHideBinding } from './frame-control'
export type { PublishRenderStatsDeps } from './frame-control'

export interface StudioRenderDeps {
  interactionBatches: any
  /** 本帧强制刷新光效（渲染循环会把它写回 true）。 */
  shouldForceEffectFrame: boolean
  /** 反射精度档位（0 关闭 / 1 简化 / 2 完整），由启动动画推进。 */
  studioReflectionDetailMode: number
  effectCache: any
  stageLoadTiming: (phase: string) => void
  appCtx: StudioAppContext
  applyBaseLighting: (baseLightingConfig?: any) => any
  applyCameraFocalLength: () => any
  applyLoadedDraft: (deps?: any) => any
  applyOrthoFrame: (orthoFrameSize?: any, orthoFrameAspect?: any) => any
  areLightsEnabled: () => boolean
  assetLoaderState: any
  buildLightCacheMap: () => any
  cameraSettings: () => any
  canBuildScene: () => boolean
  collectLampEntries: () => any
  composeLightGroupKey: (groupKeyFloor?: any, groupKeyGroup?: any) => any
  computeCourtyardBounds: (boundsOptions?: any) => any
  computeRenderPixelRatio: (isMotionQuality?: any) => any
  computeSceneBounds: (boundsOptions?: any) => any
  computeSceneExtent: () => any
  computeVisibleHeight: (heightCamera?: any, heightTarget?: any) => any
  createOrbitControls: (orbitCamera?: any) => any
  currentSceneSyncSinceKey: () => any
  diagnosticsState: any
  disposeObjectTree: (disposedRoot?: any) => any
  emitRuntimeDiagnostic: (eventName?: any, timingRecord?: any) => any
  ensureLightCache: (lightEntries?: any) => any
  finishModelLoad: () => any
  flushSceneSyncRuntime: () => any
  geometryCacheHandle: { presented?: () => void } | null
  getActiveFloor: () => any
  getCameraFocalLength: () => any
  getCameraMode: () => any
  getCameraTopRotation: () => any
  getCameraView: () => any
  getPreviewFloorMode: () => any
  handleOrbitChange: () => any
  handleOrbitEnd: () => any
  handleOrbitStart: () => any
  /** 嵌入式舞台（iframe 只读态）。 */
  isEmbedStageMode: boolean
  isEmbeddedStage: boolean
  /** URL 开关 `?perf-diagnostics`：开启后渲染循环才记录诊断数据。 */
  isPerformanceDiagnostics: boolean
  isRenderStatsTest: boolean
  measureFloorSwitchPhase: (phaseName?: any, phaseTask?: any) => any
  /** 模型呈现状态（渲染循环只写 `presented`）。 */
  modelPresentationState: { presented: boolean }
  planToWorldPoint: (calibrationFloor?: any, planPoint?: any) => any
  preloadDefaultModels: () => any
  /** 灯效预览的离屏画布（渲染循环把它当 `drawImage` 的源）。 */
  previewLightCacheCanvasElement: HTMLCanvasElement
  rebuildFloorLayers: () => any
  recordFloorSwitchTick: (tickTimestamp?: any, shouldTrackLongFrame?: any) => any
  refreshAfterSceneSyncOutcome: (sceneSyncOutcome?: any) => any
  refreshFloorControls: () => any
  refreshSceneRender: (refreshOptions?: any) => any
  /** 渲染循环在启动时挂上：同步到新 baseLighting 后重建灯光派生状态。 */
  refreshSceneSyncLightingDerived: (() => void) | null
  rememberSceneSyncKey: (sceneUpdateResponse?: any) => any
  renderStudioFrame: () => any
  requestSceneRebuild: (rebuildOptions?: any) => any
  requestSceneRender: () => any
  requestStudioRender: () => any
  resetFrameSamples: () => any
  resizeStudioRenderer: (sizeOptions?: any) => any
  resolveFrameSize: (cameraViewSettings?: any, targetAspect?: any, targetZoom?: any) => any
  restoreLightVisibility: () => any
  restorePreviewAfterFade: () => any
  scheduleLightPrecompile: () => any
  scheduleStudioRender: (renderDelayMs?: any) => any
  selectElement: (selectorText?: any) => any
  setCameraMode: (requestedCameraMode?: any, modeChangeOptions?: any) => any
  setCameraView: (requestedCameraView?: any, viewChangeOptions?: any) => any
  setFadeOverlay: (isOverlayVisible?: any) => any
  setPreviewFloor: (previewFloorId?: any, persist?: any) => any
  setupSceneShadows: (shadowSetupRoot?: any, rebuildAtlas?: any) => any
  studioDocumentDeps: () => any
  studioSceneSyncController: {
    decide: (scene: any) => any
    handleRemoteScene: (scene: any) => Promise<any>
  }
  syncFloorGroups: (layerKeySet?: any) => any
  updateCameraPlanes: (planeCamera?: any, planeTarget?: any) => any
  updateCameraView: () => any
  updateFloorPreviewButtons: () => any
  updateShadowState: (isShadowsEnabled?: any, preserveLightCache?: any) => any
  waitForSceneReady: (sceneWaitTimeout?: any) => any
  waitForSceneRevision: () => any
  waitForStageReady: () => any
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
  /** 共享柔光范围回执（对齐上游 `a`）：PATCH 广播 / 保存按单调 revision 采纳，过滤旧消息。 */
  let sharedLightRangeReceipt: { revision: number; overrides: Record<string, any> } | null = null
  const isSharedLightRangesMode = () =>
    appCtx.loadedDraft?.sharedLightRanges === true ||
    (isEmbeddedStage && new URLSearchParams(window.location.search).get('sceneId') === STUDIO_RANGE_SCENE_ID)
  const draftSharedLightRangeRevision = () => {
    const revision = Number(appCtx.loadedDraft?.revision)
    return Number.isFinite(revision) && revision > 0 ? Math.trunc(revision) : 0
  }
  /** F04：本次渲染循环登记的具名 pagehide，dispose 时对称摘除 */
  const pageHideBindings: PageHideBinding[] = []
  const normalizedDocument = normalizeStudioDocument(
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
      // 被释放的楼层节点会从场景树里摘掉，正在扫它的预热任务必须立刻停：否则生成器会继续遍历一棵已经 dispose 的树，把几何烘进缓存却永远不会被挂载。
      deps.interactionBatches?.cancelPrewarm?.()
      ctx.floorRetentionService?.releaseRoot?.(releaseEntry.node, {
        dispose: true,
      })
      appCtx.regionLightController?.releaseRoot?.(releaseEntry.node)
      disposeObjectTree(releaseEntry.node)
    },
    trimRetainedFloors = (keepKeySet: any = null) => {
      keepKeySet || ctx.cacheEpoch++
      for (const [retainedKey, retainedEntry] of retainedFloorsByKey) {
        const shouldKeep = keepKeySet ? keepKeySet.has(retainedKey) : false
        if (shouldKeep) continue
        disposeRetainedNode(retainedEntry)
        retainedFloorsByKey.delete(retainedKey)
      }
    }
  // C4：同步到新的 baseLighting 后重建灯光派生状态（缓存裁剪 + 灯光应用），与旧 readSceneUpdate 的非全量灯光分支语义一致。
  deps.refreshSceneSyncLightingDerived = () => {
    if (ctx.hasBaseLightingApplied) return
    trimRetainedFloors()
    applyBaseLighting(appCtx.studioProject.baseLighting)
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
      trimRetainedFloorsImpl(retainedFloorsByKey, disposeRetainedNode),
      true
    )
  }
  appCtx.lightPreviewWorker?.close()
  appCtx.lightPreviewWorker = null
  ctx.isBackgroundVisible = !isEmbeddedStage
  const retainedLayerKeySet = new Set(['items', 'lights'])
  const snapshotOrthoCamera = new THREE.OrthographicCamera(),
    snapshotPerspectiveCamera = new THREE.PerspectiveCamera(),
    cameraSyncState = {
      matrix: new THREE.Matrix4(),
      motion: null as any,
      camera: null as any,
      distance: 0,
      height: 0,
      aspect: 1,
      weight: 0,
      near: 0,
      far: 0,
    },
    projectedScreenPoint = new THREE.Vector2()
  function computeCameraFrameDistance(cameraFrameSpec: any) {
    return cameraFrameSpec.mode !== 'perspective'
      ? Math.max(1, cameraFrameSpec.frameSize || 10) /
          cameraFrameSpec.zoom /
          Math.min(1, Math.max(0.1, appCtx.threeCamera.userData.viewportAspect || 1))
      : ((snapshotPerspectiveCamera.aspect = appCtx.threeCamera.userData.viewportAspect || 1),
        (snapshotPerspectiveCamera.zoom = cameraFrameSpec.zoom),
        snapshotPerspectiveCamera.setFocalLength(cameraFrameSpec.focalLength || 50),
        2 *
          new THREE.Vector3()
            .fromArray(cameraFrameSpec.position)
            .distanceTo(new THREE.Vector3().fromArray(cameraFrameSpec.target)) *
          Math.tan(THREE.MathUtils.degToRad(snapshotPerspectiveCamera.getEffectiveFOV()) / 2))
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
      previousView = snapshotOrthoCamera.view,
      isViewEqual =
        view === previousView ||
        (view &&
          previousView &&
          view.enabled === previousView.enabled &&
          view.fullWidth === previousView.fullWidth &&
          view.fullHeight === previousView.fullHeight &&
          view.offsetX === previousView.offsetX &&
          view.offsetY === previousView.offsetY &&
          view.width === previousView.width &&
          view.height === previousView.height)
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
    })
    Object.assign(snapshotPerspectiveCamera, {
      fov: THREE.MathUtils.radToDeg(2 * Math.atan(snapshotSceneHeight / (2 * syncSnapshotCameraCameraTargetDistance))),
      aspect: viewportAspect,
      near: appCtx.threeCamera.near,
      far: appCtx.threeCamera.far,
      zoom: 1,
    })
    for (const cameraForProjection of [snapshotOrthoCamera, snapshotPerspectiveCamera]) {
      cameraForProjection.view = appCtx.threeCamera.view
        ? {
            ...appCtx.threeCamera.view,
          }
        : null
      cameraForProjection.updateProjectionMatrix()
    }
    const elements = snapshotOrthoCamera.projectionMatrix.elements,
      projectionElements = snapshotPerspectiveCamera.projectionMatrix.elements
    for (let matrixUpdateIndex = 0; matrixUpdateIndex < 16; matrixUpdateIndex++)
      appCtx.threeCamera.projectionMatrix.elements[matrixUpdateIndex] =
        elements[matrixUpdateIndex] * (1 - weight) +
        (projectionElements[matrixUpdateIndex] / syncSnapshotCameraCameraTargetDistance) * weight
    appCtx.threeCamera.projectionMatrixInverse.copy(appCtx.threeCamera.projectionMatrix).invert()
    cameraSyncState.motion = ctx.cameraMotionSpec
    cameraSyncState.camera = appCtx.threeCamera
    cameraSyncState.distance = syncSnapshotCameraCameraTargetDistance
    cameraSyncState.height = snapshotSceneHeight
    cameraSyncState.aspect = viewportAspect
    cameraSyncState.weight = weight
    cameraSyncState.near = appCtx.threeCamera.near
    cameraSyncState.far = appCtx.threeCamera.far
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
      appCtx.isPrewarming = true
      appCtx.samplingWindowStartMs = 0
      updateShadowState(true, {
        preserveLightCache: true,
      })
    } else
      appCtx.isPrewarming &&
        (ctx.presentationHandle = window.setTimeout(() => {
          ctx.presentationHandle = null
          appCtx.isPrewarming = false
          resetFrameSamples()
          appCtx.samplingWindowStartMs = 0
          updateShadowState(appCtx.isRenderSuppressed, {
            preserveLightCache: true,
          })
        }, 140))
  }
  function normalizeLightBrightness(runStudioRenderLoopLightObject: any, brightnessPercent: any) {
    const normalizeLightBrightnessLightBrightnessRatio = clamp(finite(brightnessPercent, 0), 0, 150) / 100
    return lightBrightnessResponse(
      runStudioRenderLoopLightObject.type,
      normalizeLightBrightnessLightBrightnessRatio,
      isEmbedStageMode,
    )
  }
  function applySpotLightState(spotLightUpdater: any, spotLightState: any) {
    spotLightUpdater.intensity = spotLightState.intensity
    spotLightUpdater.color.fromArray(spotLightState.color)
    spotLightUpdater.visible = spotLightState.intensity > 0.000001 || !spotLightState.complete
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
          for (const managedLight of groupedLights) {
            managedLight.intensity = shouldLightBeOn ? finite(managedLight.userData.lightOnIntensity, 0) : 0
            managedLight.visible = shouldLightBeOn
            managedLight.color.setHex(
              lightEffectColorHexImpl(lightRecord.item.lightTemperature, lightRecord.item.lightColorRgb),
            )
            syncStripFixture(managedLight)
          }
        }
      ctx.shouldResetCamera = false
    }
    for (const [transitionLight, lightTransition] of lightTransitionsByLight)
      applySpotLightState(transitionLight, sampleLightTransition(lightTransition, transitionTimestamp))
  }
  function sampleTransitionProgress(sampledTransition: any, sampleTimestamp: any) {
    const transitionProgress = sampledTransition.duration
      ? clamp((sampleTimestamp - sampledTransition.started) / sampledTransition.duration, 0, 1)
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
    ctx.renderTickCounter && cancelAnimationFrame(ctx.renderTickCounter)
    ctx.renderTickCounter = 0
    lightTransitionsByKey.clear()
    appCtx.isPrecompilePending = false
  }
  function resetLightTransitions(changedTimestamp: any) {
    if (
      ((ctx.renderTickCounter = 0),
      !appCtx.isCacheReady || appCtx.isFrameDirty || previewLightCacheCanvasElement.hidden || appCtx.prewarmState)
    ) {
      onLightsChanged()
      return
    }
    for (const [resetLight, resetTransition] of lightTransitionsByKey) {
      appCtx.lightGainByFloor.set(resetLight, sampleTransitionProgress(resetTransition, changedTimestamp))
      changedTimestamp >= resetTransition.started + resetTransition.duration && lightTransitionsByKey.delete(resetLight)
    }
    appCtx.isPrecompilePending = lightTransitionsByKey.size > 0
    restoreLightVisibility()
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
      const lightGroupKey = composeLightGroupKey(appliedLightState.floorId, appliedLightState.item.lightGroupId),
        existingLightTransition = lightTransitionsByKey.get(lightGroupKey),
        lightOnProgress = existingLightTransition
          ? sampleTransitionProgress(existingLightTransition, applyNow)
          : finite(appCtx.lightGainByFloor.get(lightGroupKey), appliedLightState.wasOn ? 1 : 0)
      lightTransitionsByKey.set(lightGroupKey, {
        from: lightOnProgress,
        to: appliedLightState.isOn ? 1 : 0,
        started: applyNow,
        duration: lightTransitionDurationMsImpl(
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
    onLightsChanged()
    appCtx.prewarmState = controlsRestoreOptions
    ctx.overviewTimeoutHandle !== null && window.clearTimeout(ctx.overviewTimeoutHandle)
    ctx.overviewTimeoutHandle = null
    window.clearTimeout(appCtx.renderCommitTimeoutId)
    appCtx.renderCommitTimeoutId = null
    appCtx.modelRevisionCounter += 1
    appCtx.isFrameDirty = true
    appCtx.isCapturingLights || restorePreviewAfterFade()
    setFadeOverlay(false)
    const lampEntries = collectLampEntries()
    ctx.runStudioRenderLoopLightsByItemKey = ensureLightCache(lampEntries)
    ctx.lightRecordsByItemKey = new Map(
      lampEntries.map((resetRecordEntry: any) => [resetRecordEntry.itemKey, resetRecordEntry]),
    )
    ctx.pendingCameraState = appCtx.sceneRootNode
    ctx.pendingTransitionSpec = appCtx.sceneRootNode?.children[0]
    ctx.shouldResetCamera = true
    const resetNow = performance.now()
    for (const resetRecord of lampEntries) {
      const previousTransition = previousTransitionsByKey.get(resetRecord.groupKey)
      if (!previousTransition) continue
      const resetProgress = sampleTransitionProgress(previousTransition, resetNow)
      for (const restoredLight of ctx.runStudioRenderLoopLightsByItemKey.get(resetRecord.itemKey) || []) {
        const resetLightEffectStatesLightOnIntensity = finite(restoredLight.userData.lightOnIntensity, 0),
          array = restoredLight.color.toArray()
        lightTransitionsByLight.set(
          restoredLight,
          createLightTransition(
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
      appCtx.prewarmState = null
      areLightsEnabled() && ((appCtx.isFrameDirty = true), scheduleStudioRender(0))
    }
  }
  function checkTransitionsSettled(controlsTimestamp: any) {
    ctx.reflectionPassCounter = 0
    sampleLightTransitions(controlsTimestamp)
    let hasPendingTransition = false
    for (const [pendingLight, pendingTransition] of lightTransitionsByLight)
      controlsTimestamp - pendingTransition.started < pendingTransition.duration ||
        (lightTransitionsByLight.delete(pendingLight), pendingLight.visible || (hasPendingTransition = true))
    hasPendingTransition &&
      (setupSceneShadows(appCtx.sceneRootNode, {
        rebuildAtlas: false,
      }),
      scheduleLightPrecompile())
    renderStudioFrame()
    lightTransitionsByLight.size
      ? (ctx.reflectionPassCounter = requestAnimationFrame(checkTransitionsSettled))
      : (applyLightTransitionFrame(false),
        appCtx.prewarmState === controlsRestoreOptions &&
          (ctx.overviewTimeoutHandle = window.setTimeout(scheduleControlsRestore, 180)))
  }
  function hasActiveLightTransition() {
    if (!appCtx.sceneRootNode || !appCtx.threeScene) {
      // 回收顺序里 renderer/scene 可能已被置空：此时绝不能继续 setupSceneShadows，只把定时器与过渡表收干净，避免 SPA 内离开 /3d-studio 时读空 sceneRootNode。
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
    onLightsChanged()
    ctx.reflectionPassCounter && cancelAnimationFrame(ctx.reflectionPassCounter)
    ctx.overviewTimeoutHandle !== null && window.clearTimeout(ctx.overviewTimeoutHandle)
    ctx.presentationHandle !== null && window.clearTimeout(ctx.presentationHandle)
    ctx.reflectionPassCounter = 0
    ctx.overviewTimeoutHandle = null
    ctx.presentationHandle = null
    appCtx.isPrewarming = false
    for (const [activeLight, activeTransition] of lightTransitionsByLight)
      applySpotLightState(activeLight, {
        ...activeTransition.to,
        complete: true,
      })
    lightTransitionsByLight.clear()
    ctx.isViewTransitioning = false
    ctx.runStudioRenderLoopLightsByItemKey.clear()
    ctx.lightRecordsByItemKey.clear()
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
    lightEffectEntries = isPartialUpdate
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
        )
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
      const lightEffectState = mapLightEffectStateImpl(lightEffect),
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
            bucketItems.push(effectSceneItem)
            lightEffectBucket.items.set(effectSceneItem.lightGroupId, bucketItems)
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
            (effectLightItem.lightBrightness = previousLightValue.brightness)
        Number.isFinite(lightEffectState.kelvin)
          ? (effectLightItem.lightTemperature = lightEffectState.kelvin)
          : lightEffect.temperatureSupported === false && (effectLightItem.lightTemperature = previousLightValue.kelvin)
        effectLightItem.lightColorRgb = lightEffectState.colorRgb || null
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
    const lightsEnabled = areLightsEnabled()
    if (lightsEnabled && applyLightStates(pendingEffectsByKey, isImmediateTransition, lightEffectOptions)) return
    let lightsByKey = buildLightCacheMap()
    const previousLightsByKey = lightsByKey
    const isSettledSurfaceShown = previewLightCacheCanvasElement.hidden !== true
    lightsEnabled && isSettledSurfaceShown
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
              color: new THREE.Color(
                lightEffectColorHexImpl(effectState.item.lightTemperature, effectState.item.lightColorRgb),
              ).toArray(),
            },
            currentTransitionSample = existingEffectTransition
              ? sampleLightTransition(existingEffectTransition, effectNow)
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
                    intensity: lightsEnabled
                      ? effectState.wasOn
                        ? baseLightIntensity * previousBrightnessRatio
                        : 0
                      : affectedLight.intensity,
                    color: lightsEnabled
                      ? new THREE.Color(
                          lightEffectColorHexImpl(effectState.previousKelvin, effectState.previousColorRgb),
                        ).toArray()
                      : affectedLight.color.toArray(),
                  }
          affectedLight.userData.lightOnIntensity = lightEffectOptionsTargetLightIntensity
          affectedLight.userData.lightBrightness = effectState.item.lightBrightness
          const lightTransitionDurationMs = lightTransitionDurationMsImpl(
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
            newLightTransition = createLightTransition(
              lightStartState,
              lightTargetState,
              effectNow,
              lightTransitionDurationMs,
            ),
            previousVisible = affectedLight.visible
          applySpotLightState(affectedLight, sampleLightTransition(newLightTransition, effectNow))
          shouldRefreshLights ||= previousVisible !== affectedLight.visible
          lightTransitionDurationMs
            ? lightTransitionsByLight.set(affectedLight, newLightTransition)
            : lightTransitionsByLight.delete(affectedLight)
        }
    }
    lightsEnabled && sampleLightTransitions(effectNow)
    ;(shouldRefreshLights || lightsEnabled) &&
      setupSceneShadows(appCtx.sceneRootNode, {
        rebuildAtlas: false,
      })
    shouldRefreshLights && scheduleLightPrecompile()
    applyLightTransitionFrame(lightTransitionsByLight.size > 0)
    renderStudioFrame()
    ctx.reflectionPassCounter ||
      (lightTransitionsByLight.size
        ? (ctx.reflectionPassCounter = requestAnimationFrame(checkTransitionsSettled))
        : lightsEnabled && (ctx.overviewTimeoutHandle = window.setTimeout(scheduleControlsRestore, 100)))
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
      const sortedFloors = [...appCtx.studioProject.floors].sort(
          (firstElevationFloor, secondElevationFloor) => firstElevationFloor.elevation - secondElevationFloor.elevation,
        ),
        stackedFloorWorldPoint = planToWorldPoint(targetFloorRecord, {
          x: targetPlanX,
          y: targetPlanY,
        })
      return new THREE.Vector3(
        stackedFloorWorldPoint.x,
        sortedFloors.indexOf(targetFloorRecord) * appCtx.studioProject.previewFloorGap + floorElevation,
        stackedFloorWorldPoint.z,
      )
    }
    const floorElevationFloorModelOrigin = sceneModelOrigin(targetFloorRecord.scene, targetFloorRecord)
    return new THREE.Vector3(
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
    return new THREE.Matrix4()
      .makeBasis(
        planToWorldForFloor(lookupFloorId, targetFloorPpm, 0, 0)!.sub(floorTargetPoint),
        new THREE.Vector3(0, 1, 0),
        planToWorldForFloor(lookupFloorId, 0, targetFloorPpm, 0)!.sub(floorTargetPoint),
      )
      .setPosition(floorTargetPoint)
  }
  function computeOverviewBox() {
    const courtyardBounds = computeCourtyardBounds({
      physicalStack: appCtx.studioProject.uniformOverviewStack === true,
    })
    if (courtyardBounds) return courtyardBounds.getCenter(new THREE.Vector3())
    const isOverviewAllFloorsView = getPreviewFloorMode() === 'all'
    if (isOverviewAllFloorsView && appCtx.studioProject.floors.length < 2) return null
    const overviewStackFloors = isOverviewAllFloorsView
        ? appCtx.studioProject.floors
        : appCtx.studioProject.floors.filter((includedFloor: any) => includedFloor.id === appCtx.activeFloorId),
      computeOverviewBoxOverviewBoundsBox = new THREE.Box3()
    let maxFloorElevation = 0
    for (const computeOverviewBoxOverviewFloor of overviewStackFloors)
      for (const overviewWall of computeOverviewBoxOverviewFloor.scene.walls || []) {
        for (const wallPlanPoint of [overviewWall.start, overviewWall.end]) {
          if (!wallPlanPoint || !Number.isFinite(wallPlanPoint.x) || !Number.isFinite(wallPlanPoint.y)) continue
          const wallWorldPoint = isOverviewAllFloorsView
            ? planToWorldPoint(computeOverviewBoxOverviewFloor, wallPlanPoint)
            : {
                x: wallPlanPoint.x,
                z: wallPlanPoint.y,
              }
          computeOverviewBoxOverviewBoundsBox.expandByPoint(new THREE.Vector3(wallWorldPoint.x, 0, wallWorldPoint.z))
        }
        maxFloorElevation = Math.max(
          maxFloorElevation,
          finite(overviewWall.height, computeOverviewBoxOverviewFloor.scene.settings?.wallHeight || 2.8),
        )
      }
    if (computeOverviewBoxOverviewBoundsBox.isEmpty()) return null
    const center = computeOverviewBoxOverviewBoundsBox.getCenter(new THREE.Vector3())
    if (isOverviewAllFloorsView) {
      const floorElevations = overviewStackFloors.map((stackFloor: any) => stackFloor.elevation),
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
      ctx.renderRootRef = appCtx.sceneRootNode
      ctx.renderKeyRef = appCtx.sceneRevisionCount
      ctx.renderViewRef = targetScopeKey
      ctx.viewportBaseCamera =
        floorOverviewBox || (computedSceneBounds.isEmpty() ? null : computedSceneBounds.getCenter(new THREE.Vector3()))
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
      boundControlsUpdate = configureOrbitControlsOrbitControls.update.bind(configureOrbitControlsOrbitControls)
    ctx.orbitTargetAnchor = configureOrbitControlsOrbitControls
    const [orbitFrom, orbitDelta] = [new THREE.Quaternion(), new THREE.Quaternion()],
      [orbitOffset, orbitShift] = [new THREE.Vector3(), new THREE.Vector3()]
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
        const cameraToTargetDirection = configureOrbitControlsOrbitControls.target
            .clone()
            .sub(activeCamera.position)
            .normalize(),
          dot = ctx.cameraForwardVector.clone().sub(activeCamera.position).dot(cameraToTargetDirection)
        !Number.isFinite(dot) ||
          dot <= configureOrbitControlsOrbitControls.minDistance ||
          configureOrbitControlsOrbitControls.target
            .copy(activeCamera.position)
            .addScaledVector(cameraToTargetDirection, dot)
      },
      boundControlsPan = configureOrbitControlsOrbitControls._pan.bind(configureOrbitControlsOrbitControls)
    configureOrbitControlsOrbitControls._pan = (panDeltaX: any, panDeltaY: any) => {
      panCameraForward()
      const zoom = ctx.isPerspectiveCameraMode && activeCamera.isPerspectiveCamera ? activeCamera.zoom : 1
      return boundControlsPan(panDeltaX / zoom, panDeltaY / zoom)
    }
    for (const dollyMethodName of ['_dollyIn', '_dollyOut']) {
      const boundControlsDolly = configureOrbitControlsOrbitControls[dollyMethodName].bind(
        configureOrbitControlsOrbitControls,
      )
      configureOrbitControlsOrbitControls[dollyMethodName] = (dollyDelta: any) => (
        panCameraForward(), boundControlsDolly(dollyDelta)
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
    })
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
    })
    configureOrbitControlsOrbitControls.addEventListener('end', () => {
      ctx.isSnapshotMode || ((ctx.isViewTransitioning = false), queueControlsRestore())
    })
    let orbitEnabledState = configureOrbitControlsOrbitControls.enabled
    Object.defineProperty(configureOrbitControlsOrbitControls, 'enabled', {
      configurable: true,
      get: () => ctx.isOrbitEnabled && !ctx.isSnapshotMode && orbitEnabledState,
      set: (controlsSetState) => {
        orbitEnabledState = controlsSetState === true
      },
    })
    Object.defineProperty(configureOrbitControlsOrbitControls, 'enableRotate', {
      configurable: true,
      get: () => true,
      set() {},
    })
    configureOrbitControlsOrbitControls.update = (controlsDeltaTime: any) => {
      if (
        ctx.isSnapshotMode ||
        configureOrbitControlsOrbitControls !== appCtx.orbitControls ||
        activeCamera !== appCtx.threeCamera
      )
        return false
      ctx.orbitTargetVector || (ctx.orbitTargetVector = computeCameraTarget(configureOrbitControlsOrbitControls.target))
      const orbitQuaternionBefore = orbitFrom.copy(activeCamera.quaternion)
      if (
        getCameraView() === 'top' &&
        (configureOrbitControlsOrbitControls._sphericalDelta.theta ||
          configureOrbitControlsOrbitControls._sphericalDelta.phi)
      ) {
        const cameraTargetOffset = activeCamera.position.clone().sub(configureOrbitControlsOrbitControls.target),
          targetDistance = Math.max(cameraTargetOffset.length(), 0.001)
        if (
          Math.hypot(cameraTargetOffset.x, cameraTargetOffset.z) < targetDistance * 0.00001 &&
          cameraTargetOffset.y > 0
        ) {
          const quaternion = new THREE.Vector3(0, 1, 0).applyQuaternion(activeCamera.quaternion)
          ;(quaternion.y = 0),
            quaternion.normalize(),
            cameraTargetOffset.set(
              -quaternion.x * targetDistance * 0.000001,
              targetDistance,
              -quaternion.z * targetDistance * 0.000001,
            ),
            activeCamera.position.copy(configureOrbitControlsOrbitControls.target).add(cameraTargetOffset)
        }
        activeCamera.up.set(0, 1, 0),
          configureOrbitControlsOrbitControls._quat.identity(),
          configureOrbitControlsOrbitControls._quatInverse.identity(),
          configureOrbitControlsOrbitControls._spherical.setFromVector3(cameraTargetOffset),
          (configureOrbitControlsOrbitControls.minPolarAngle = 0),
          (configureOrbitControlsOrbitControls.maxPolarAngle = MAX_CAMERA_POLAR_ANGLE),
          (configureOrbitControlsOrbitControls.minAzimuthAngle = -Infinity),
          (configureOrbitControlsOrbitControls.maxAzimuthAngle = Infinity),
          (cameraSettings().cameraView = 'free'),
          (activeCamera.userData.cameraView = 'free'),
          applyOrbitControlSettings()
      }
      const controlsUpdate = boundControlsUpdate(controlsDeltaTime)
      if (
        ctx.isSnapshotMode ||
        configureOrbitControlsOrbitControls !== appCtx.orbitControls ||
        activeCamera !== appCtx.threeCamera
      )
        return controlsUpdate
      if (ctx.isOrbitEnabled && orbitQuaternionBefore.angleTo(activeCamera.quaternion) > 1e-7) {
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
              ? fallbackPivotBounds.getCenter(new THREE.Vector3())
              : configureOrbitControlsOrbitControls.target.clone())),
            (cachedOrbitShiftProject = appCtx.studioProject),
            (cachedOrbitShiftScope = orbitShiftScope),
            (cachedOrbitShiftFloorGap = orbitShiftFloorGap),
            (cachedOrbitShiftRuntimeSettings = appCtx.pendingRuntimeSettings),
            (cachedOrbitShiftOverview = isOverviewOrbitShift)
        }
        const multiply = orbitDelta.copy(activeCamera.quaternion).multiply(orbitQuaternionBefore.invert()),
          pivotOffset = orbitOffset.copy(cachedOrbitShiftPivot).sub(configureOrbitControlsOrbitControls.target),
          shiftedOffset = orbitShift.copy(pivotOffset).sub(pivotOffset.applyQuaternion(multiply))
        return (
          activeCamera.position.add(shiftedOffset),
          configureOrbitControlsOrbitControls.target.add(shiftedOffset),
          constrainCameraPosition(activeCamera.position, configureOrbitControlsOrbitControls.target),
          activeCamera.lookAt(configureOrbitControlsOrbitControls.target),
          activeCamera.updateMatrixWorld(),
          configureOrbitControlsOrbitControls.dispatchEvent({
            type: 'change',
          }),
          true
        )
      }
      return controlsUpdate
    }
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
          for (const reflectionMaterial of [reflectionTarget.material].flat().filter(Boolean)) {
            reflectionMaterialsByMesh.has(reflectionMaterial) ||
              reflectionMaterialsByMesh.set(reflectionMaterial, reflectionMaterial.opacity)
            reflectionMaterial.opacity = reflectionMaterialsByMesh.get(reflectionMaterial) * ctx.reflectionModeIndex
          }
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
      }))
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
    reflectionDetail = createReflectionDetail({
      THREE,
      includeRuntime: !isBaselineGeometryMode,
      worldError: 0.06,
      ratio: 0.1,
      runtimeWorldError: 0.025,
      requestFrame: () => {
        groundReflections.changed()
        renderStudioFrame()
      },
    }),
    reflectionPasses = createReflectionPasses({
      THREE,
      requestFrame: () => {
        groundReflections.changed()
        renderStudioFrame()
      },
    })
  reflectionPasses.options.small = false
  const isReflectionDiagnosticsMode = hasPerformanceDiagnosticsFlag() && urlFlag('reflection-work') === 'baseline'
  ctx.previousReflectionEnabled = isEmbeddedStage
  ctx.isReflectionDisabled = !isEmbeddedStage
  ctx.reflectionDetailMode = isEmbeddedStage ? 0 : 1
  deps.studioReflectionDetailMode = ctx.reflectionDetailMode
  ctx.shouldStartPresentation = !isEmbeddedStage
  appCtx.regionLightController?.setPresentationGain(ctx.reflectionDetailMode)
  appCtx.regionLightController?.setShadowPresentationGain(ctx.reflectionModeIndex)
  const progressListenerSet = new Set<(progress: number) => void>(),
    startupPresentation = createStartupPresentation({
      coverWindow: window.parent,
      waitForEffects: true,
      onPreparationFrame: (preparationFrame: any) =>
        appCtx.contactShadowController?.prepareDuringEntrance?.(preparationFrame),
      onProgress: (startupProgress: any) => {
        appCtx.overviewStackController?.setEntryProgress(startupProgress)
        appCtx.regionLightController?.setPresentationGain(startupProgress)
        renderStudioFrame()
      },
      onShadowsProgress: (shadowsProgress: any) => {
        shadowsProgress > 0 &&
          !ctx.hasEffectsPrepared &&
          ((ctx.hasEffectsPrepared = true), stageLoadTiming('shadows-reveal-start'))
        ctx.reflectionModeIndex = shadowsProgress
        appCtx.regionLightController?.setShadowPresentationGain(shadowsProgress)
        applyReflectionVisibility()
        renderStudioFrame()
      },
      onEffectsProgress: (effectsProgress: any) => {
        effectsProgress > 0 &&
          !ctx.isStartupPresentationDone &&
          ((ctx.isStartupPresentationDone = true), stageLoadTiming('effects-reveal-start'))
        ctx.reflectionDetailMode = effectsProgress
        deps.studioReflectionDetailMode = effectsProgress
        for (const progressListener of progressListenerSet) progressListener(effectsProgress)
      },
      onComplete: () => {
        stageLoadTiming('entry-finished')
      },
      onMotionComplete: () => {
        stageLoadTiming('entry-motion-finished')
        ctx.isReflectionDisabled = true
        appCtx.contactShadowController?.finishDeferredSurfaceBake?.()
        renderStudioFrame()
      },
    })
  // F04：具名 pagehide —— 匿名 `once` 闭包在 SPA 卸载路径上摘不掉，会把整个渲染循环闭包（含 `appCtx` 与户型文档）留到整页卸载为止。改走 pageHideBindings，由 `createRenderLoopTeardown` 与 pagehide 共享同一个对称回收入口。
  bindNamedPageHideOnce(pageHideBindings, () => {
    progressListenerSet.clear()
    startupPresentation.dispose()
  })
  const groundReflections = (appCtx.rendererLossHandler = createGroundReflections({
      passes: reflectionPasses,
      detail: reflectionDetail,
      THREE,
      renderer: appCtx.threeRenderer,
      scene: appCtx.threeScene,
      ...interactionResourcePolicy.reflections,
      getRoot: () => appCtx.sceneRootNode,
      getSceneRevision: () => appCtx.sceneRevisionCount + ':' + appCtx.curtainFrameKey,
      floorLighting: isEmbedStageMode,
      persistentCache: isEmbedStageMode ? getStageStartup()?.reflectionCache : null,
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
      onTargetResize: () => {
        appCtx.isRenderSuppressed && (appCtx.diagnosticReflectionTargetResizesDuringInteraction += 1)
      },
      onTargetSize: (targetWidth: number, targetHeight: number) => {
        appCtx.diagnosticReflectionTargetWidth = targetWidth
        appCtx.diagnosticReflectionTargetHeight = targetHeight
      },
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
  appCtx.groundReflectionsController = groundReflections
  ctx.previousReflectionEnabled && groundReflections.setSuspended(true)
  const applyMotionIdleQuality = createMotionIdleQualityApplier({
    appCtx,
    getAppearanceGroundReflection: () => ctx.appearanceGroundReflection,
    normalizeGroundReflection: normalizeGroundReflectionImpl,
    groundReflections,
    renderStudioFrame,
  })
  const motionPresentation = createMotionPresentation({
    reflections(reflectionsSuspended: any) {
      ctx.shouldSuspendReflections = reflectionsSuspended
      groundReflections.setSuspended?.(
        ctx.previousReflectionEnabled || ctx.isReflectionsSuspended || reflectionsSuspended,
        {
          fade: !ctx.isReflectionsSuspended && !ctx.previousReflectionEnabled,
        },
      )
      applyMotionIdleQuality(reflectionsSuspended)
    },
    shadows(shadowsEnabled: any) {
      appCtx.contactShadowController?.setVisibleFloor?.(getPreviewFloorMode() === 'all' ? null : appCtx.activeFloorId)
      appCtx.contactShadowController?.setMotion?.(shadowsEnabled)
    },
  })
  function applyShadowSettings(nextShadowsEnabled: any, prevShadowsEnabled: any) {
    const shadowSettingsChanged = nextShadowsEnabled && !prevShadowsEnabled
    appCtx.threeRenderer.domElement.dataset.editorEffects = nextShadowsEnabled
      ? prevShadowsEnabled
        ? 'light-preview'
        : 'paused'
      : 'runtime'
    ctx.isReflectionsSuspended !== shadowSettingsChanged &&
      ((ctx.isReflectionsSuspended = shadowSettingsChanged),
      groundReflections.setSuspended?.(
        ctx.previousReflectionEnabled || ctx.isReflectionsSuspended || ctx.shouldSuspendReflections,
      ),
      renderStudioFrame())
  }
  const floorEffectsFollowEnabled =
    (isEmbedStageMode || floorEffectsQuery === 'follow') && floorEffectsQuery !== 'deferred'
  const shadowIntensitiesByLight = new Map()
  const muteShadowCasters = createShadowCasterMuter(appCtx, shadowIntensitiesByLight)
  function setShadowsEnabled(shadowEnabledFlag: any) {
    if (ctx.hasShadowBoost !== shadowEnabledFlag) {
      if (((ctx.hasShadowBoost = shadowEnabledFlag), floorEffectsFollowEnabled)) {
        shadowEnabledFlag && (ctx.isShadowBoostActive = appCtx.threeRenderer.shadowMap.autoUpdate)
        appCtx.threeRenderer.shadowMap.autoUpdate = shadowEnabledFlag || ctx.isShadowBoostActive
        appCtx.threeRenderer.shadowMap.needsUpdate = true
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
          (ctx.shadowBoostStart = performance.now()))
      appCtx.regionLightController?.setMotion?.(shadowEnabledFlag)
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
    motionPresentation.floor(suspendedFlag)
    setShadowsEnabled(suspendedFlag)
  }
  const floorTransition = createFloorTransition({
      THREE,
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
          configureOrbitControls())
        floorEffectsFollowEnabled && !invalidatedFloorId && computeSceneExtent()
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
  appCtx.contactShadowController?.setFrameProvider?.(invalidateFloorTransition)
  appCtx.regionLightController?.setMotionTransformProvider?.((motionNode: any) => {
    const motionRecord = floorTransition.records.find((motionRecordEntry: any) => motionRecordEntry.id === motionNode)
    return motionRecord
      ? (motionRecord.node.updateWorldMatrix(true, false),
        (motionRecord.lightingTransform ||= new THREE.Matrix4())
          .copy(motionRecord.node.matrixWorld)
          .invert()
          .premultiply(appCtx.sceneRootNode.matrixWorld))
      : null
  })
  // F04：具名 pagehide；仍挂在逗号表达式链里，不能写成语句式 `;(`，否则 TS1109。
  bindNamedPageHideOnce(pageHideBindings, () => {
    floorTransition.finish(), trimRetainedFloors()
  })
  bindNamedPageHideOnce(pageHideBindings, () => groundReflections.dispose())
  const { previousOnBeforeRender: onBeforeRender, disposeReflectionProbeMesh } = attachReflectionProbeMesh({
    THREE: THREE as unknown as Parameters<typeof attachReflectionProbeMesh>[0]['THREE'],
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
  // 诊断 JSON（反射 / 合批 / 总览细节）按 400ms 采样发布，避免诊断开启时每帧分配并写 dataset
  let lastRenderLoopDiagnosticsPublishMs = 0
  appCtx.threeScene.onBeforeRender = function (...renderArgs: any[]) {
    if (groundReflections.stats.inCapture) {
      isReflectionDiagnosticsMode && appCtx.regionLightController?.sync(renderArgs[2], true)
      return
    }
    const loopDiagnosticsNowMs = isRenderLoopPerformanceDiagnostics || isRenderStatsTest ? performance.now() : 0
    const shouldPublishLoopDiagnostics =
      isRenderStatsTest ||
      (isRenderLoopPerformanceDiagnostics &&
        (lastRenderLoopDiagnosticsPublishMs === 0 || loopDiagnosticsNowMs - lastRenderLoopDiagnosticsPublishMs >= 400))
    if (shouldPublishLoopDiagnostics && isRenderLoopPerformanceDiagnostics) {
      lastRenderLoopDiagnosticsPublishMs = loopDiagnosticsNowMs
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
            ctx.geometryBoxes.push(new THREE.Box3().setFromObject(probeNode))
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
      shouldPublishLoopDiagnostics &&
        (() => {
          const reflectionStatsJson = JSON.stringify({
            ...groundReflections.stats,
            detail: reflectionDetail?.stats,
          })
          appCtx.threeRenderer.domElement.dataset.reflectionStats !== reflectionStatsJson &&
            (appCtx.threeRenderer.domElement.dataset.reflectionStats = reflectionStatsJson)
        })()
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
        // 预热必须在 `begin()` 之前：`begin()` 会隐藏原始网格并挂上代理，而预热是靠遍历原始网格来收集候选的（隐藏了就会被判定为不可见）。
        deps.interactionBatches.prewarm(
          collectInteractionFloorRoots(),
          appCtx.sceneRevisionCount + ':' + appCtx.curtainFrameKey,
        ),
        deps.interactionBatches.begin(renderArgs[2]),
        shouldPublishLoopDiagnostics &&
          (appCtx.threeRenderer.domElement.dataset.interactionBatchStats = JSON.stringify(
            deps.interactionBatches.stats,
          ))),
      shouldPublishLoopDiagnostics &&
        (appCtx.threeRenderer.domElement.dataset.overviewDetailStats = JSON.stringify(overviewDetail.stats)))
  }
  const overviewDetail = createOverviewDetail({
    THREE,
    renderer: appCtx.threeRenderer,
    scene: appCtx.threeScene,
    getCamera: () => appCtx.threeCamera,
    getFloorId: overviewFloorIdOf,
    getFloorCamera: (overviewCamera, overviewFloorId) =>
      appCtx.overviewStackController?.cameraForFloor(overviewFloorIdOf(overviewCamera), overviewFloorId) ||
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
      appCtx.compiledShaderCache?.clear()
      renderStudioFrame()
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
  deps.interactionBatches = createInteractionBatches({
    THREE: THREE as unknown as Parameters<typeof createInteractionBatches>[0]['THREE'],
    renderer: appCtx.threeRenderer,
    scene: appCtx.threeScene,
    isDynamicObject: (sceneNode: any) => effectCache?.isDynamicObject(sceneNode) === true,
    getCamera: (sceneNode: any, floorCamera: any) =>
      appCtx.overviewStackController?.cameraForFloor(sceneNode.userData?.environmentFloorId, floorCamera) ||
      floorCamera,
    materialState: (material: any) => ctx.floorRetentionService?.persistentMaterialKey?.(material) ?? null,
    /** 静态版本号必须与 `prepare()` 收到的 token 完全一致（同一次场景重建 / 同一段幕布动画）：令牌变了 `prepare` 已经清空并重扫，令牌没变说明场景静态没动，`begin` 就可以跳过逐网格校验。位移、材质、可见性变化都会推高 `sceneRevisionCount` 或换掉 `curtainFrameKey`。 */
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
    onAfterRender?.apply(this, afterRenderArgs)
    ctx.isShadowReady &&
      ctx.reflectionDetailMode === 1 &&
      afterRenderArgs[2] === appCtx.threeCamera &&
      (!appCtx.threeRenderer.getRenderTarget() || appCtx.shadowAtlasCanvas?.isScreenPass) &&
      (appCtx.contactShadowController?.allowPersistence?.(), groundReflections.allowPersistence())
    !ctx.shouldStartPresentation &&
      afterRenderArgs[2] === appCtx.threeCamera &&
      ctx.reflectionModeIndex > 0 &&
      ((ctx.shouldStartPresentation = true), renderStudioFrame())
  }
  function buildCameraPose(poseTarget = appCtx.orbitControls.target.clone()) {
    const previousCameraPosition = appCtx.threeCamera.position.clone()
    appCtx.orbitControls.dispose()
    appCtx.orbitControls = createOrbitControls(appCtx.threeCamera)
    appCtx.threeCamera.position.copy(previousCameraPosition)
    appCtx.orbitControls.target.copy(poseTarget)
    const poseDistance = Math.max(previousCameraPosition.distanceTo(poseTarget), 0.001)
    appCtx.orbitControls.minDistance = Math.min(ctx.isPerspectiveCameraMode ? 0.1 : 2, poseDistance)
    appCtx.orbitControls.maxDistance = Math.max(100, poseDistance * 2)
    appCtx.orbitControls.minZoom = Math.min(ORBIT_MIN_ZOOM, appCtx.threeCamera.zoom)
    appCtx.orbitControls.maxZoom = Math.max(
      ctx.isPerspectiveCameraMode ? CAMERA_ZOOM_MAX : ORBIT_MAX_ZOOM,
      appCtx.threeCamera.zoom,
    )
    appCtx.orbitControls.maxPolarAngle = MAX_CAMERA_POLAR_ANGLE
    appCtx.orbitControls.enableRotate = true
    appCtx.orbitControls.enabled = ctx.isOrbitEnabled
    appCtx.orbitControls.update()
    applyOrbitControlSettings()
    configureOrbitControls()
    syncViewOffset()
    appCtx.threeCamera.updateMatrixWorld()
  }
  let viewGestureSceneCache: {
    root: any
    revision: number
    activeFloorId: string
    floorMode: any
    meshes: any[]
    corners: any[]
    limit: (position: any, displacement: any, near: number, layersMask?: number) => number
  } | null = null
  function getViewGestureSceneData() {
    const root = appCtx.sceneRootNode as any
    const revision = appCtx.sceneRevisionCount
    const floorMode = getPreviewFloorMode()
    const activeFloorId = appCtx.activeFloorId
    if (
      viewGestureSceneCache &&
      viewGestureSceneCache.root === root &&
      viewGestureSceneCache.revision === revision &&
      viewGestureSceneCache.floorMode === floorMode &&
      viewGestureSceneCache.activeFloorId === activeFloorId
    )
      return viewGestureSceneCache
    const meshes: any[] = []
    root.updateWorldMatrix(true, true)
    root.traverse((node: any) => {
      if (!node.isMesh || node.userData?.floorPlanGroundShadow || node.userData?.batchedWallContactShadowCount != null)
        return
      for (let ancestor = node; ancestor && ancestor !== root; ancestor = ancestor.parent)
        if (
          ancestor.userData?.environmentEffect ||
          ['background', 'grid', 'light-source-preview'].includes(ancestor.userData?.exportRole)
        )
          return
      meshes.push(node)
    })
    const sceneBounds = computeSceneBounds({ excludeModelLayers: retainedLayerKeySet })
    const corners: any[] = []
    if (sceneBounds && !sceneBounds.isEmpty()) {
      for (const x of [sceneBounds.min.x, sceneBounds.max.x])
        for (const y of [sceneBounds.min.y, sceneBounds.max.y])
          for (const z of [sceneBounds.min.z, sceneBounds.max.z]) corners.push(new THREE.Vector3(x, y, z))
    }
    viewGestureSceneCache = {
      root,
      revision,
      activeFloorId,
      floorMode,
      meshes,
      corners,
      limit: createViewGestureLimit(meshes),
    }
    return viewGestureSceneCache
  }
  function beginViewGesture(
    clientX: number,
    clientY: number,
    { magnification = 1, overviewZoom }: { magnification?: number; overviewZoom?: number } = {},
  ) {
    const canvasElement = appCtx.threeRenderer?.domElement
    if (!canvasElement || ctx.isSnapshotMode || !appCtx.sceneRootNode || !appCtx.threeCamera || !appCtx.orbitControls)
      return null
    const canvasRect = canvasElement.getBoundingClientRect()
    if (!(canvasRect.width > 0 && canvasRect.height > 0)) return null
    const camera = appCtx.threeCamera
    const controls = appCtx.orbitControls
    const sceneRoot = appCtx.sceneRootNode
    const capturedFloorMode = getPreviewFloorMode()
    const capturedActiveFloorId = appCtx.activeFloorId
    const baseZoom = overviewZoom ?? camera.zoom
    const raycaster = new THREE.Raycaster()
    const pointerNdc = new THREE.Vector2()
    raycaster.layers.mask = camera.layers.mask
    const forwardVector = camera.getWorldDirection(new THREE.Vector3())
    const targetPlane = new THREE.Plane()
    const pointerRay = (x: number, y: number) => {
      pointerNdc.set(
        ((x - canvasRect.left) / canvasRect.width) * 2 - 1,
        1 - ((y - canvasRect.top) / canvasRect.height) * 2,
      )
      raycaster.setFromCamera(pointerNdc, camera)
      return raycaster.ray
    }
    const startRay = pointerRay(clientX, clientY)
    const forwardDistanceScratch = new THREE.Vector3()
    const sceneData = getViewGestureSceneData()
    const startHit = raycaster.intersectObjects(sceneData.meshes, false).find((hit: any) => {
      const hitForwardDistance = forwardDistanceScratch.subVectors(hit.point, camera.position).dot(forwardVector)
      return hitForwardDistance > camera.near && hitForwardDistance < camera.far && isViewGestureRaycastHit(hit)
    })
    targetPlane.setFromNormalAndCoplanarPoint(forwardVector, controls.target)
    const anchorPoint = startHit?.point || startRay.intersectPlane(targetPlane, new THREE.Vector3())
    if (!anchorPoint) return null
    targetPlane.setFromNormalAndCoplanarPoint(forwardVector, anchorPoint)
    const cameraRightScratch = new THREE.Vector3()
    const cameraUpScratch = new THREE.Vector3()
    const cameraSpaceScratch = new THREE.Vector3()
    const isSameScene = () =>
      sceneRoot === appCtx.sceneRootNode &&
      capturedActiveFloorId === appCtx.activeFloorId &&
      capturedFloorMode === getPreviewFloorMode()
    const perspectiveLimit = camera.isPerspectiveCamera
      ? (cameraPosition: any, displacement: any) =>
          isSameScene()
            ? getViewGestureSceneData().limit(cameraPosition, displacement, camera.near, camera.layers.mask)
            : 1
      : null
    let currentMagnification = magnification
    controls.dispatchEvent({ type: 'start' })
    return {
      apply(point: { x: number; y: number }, factor: number) {
        if (camera !== appCtx.threeCamera || controls !== appCtx.orbitControls || ctx.isSnapshotMode || !isSameScene())
          return null
        const previousZoom = camera.zoom
        let anchorDistance = 1
        const displacement = new THREE.Vector3()
        if (perspectiveLimit) {
          anchorDistance = forwardDistanceScratch.subVectors(anchorPoint, camera.position).dot(forwardVector)
          const pointerDirection = pointerRay(point.x, point.y).direction
          const directionDotForward = pointerDirection.dot(forwardVector)
          if (anchorDistance <= 1e-8 || directionDotForward <= 1e-8) return null
          const minAnchorDistance = Math.min(anchorDistance, Math.max(0.16, camera.near * 1.3))
          const targetDistance = Math.max(
            minAnchorDistance,
            (anchorDistance * currentMagnification) / Math.max(factor, 1e-8),
          )
          displacement
            .subVectors(anchorPoint, camera.position)
            .addScaledVector(pointerDirection, -targetDistance / directionDotForward)
        } else {
          camera.zoom = baseZoom * factor
          camera.updateProjectionMatrix()
          if (!pointerRay(point.x, point.y).intersectPlane(targetPlane, displacement)) {
            camera.zoom = previousZoom
            camera.updateProjectionMatrix()
            return null
          }
          displacement.subVectors(anchorPoint, displacement)
        }
        const planeOffset = perspectiveLimit ? displacement.dot(forwardVector) : 0
        let minHorizontal = Infinity
        let maxHorizontal = -Infinity
        let minVertical = Infinity
        let maxVertical = -Infinity
        const projectionMatrix = camera.projectionMatrix.elements
        for (const corner of sceneData.corners) {
          cameraSpaceScratch.copy(corner).applyMatrix4(camera.matrixWorldInverse)
          const depth = -cameraSpaceScratch.z - planeOffset
          if (depth <= camera.near) continue
          const scale = perspectiveLimit ? depth : 1
          const halfWidth = (0.85 * scale) / projectionMatrix[0]
          const halfHeight = (0.85 * scale) / projectionMatrix[5]
          minHorizontal = Math.min(minHorizontal, cameraSpaceScratch.x - halfWidth)
          maxHorizontal = Math.max(maxHorizontal, cameraSpaceScratch.x + halfWidth)
          minVertical = Math.min(minVertical, cameraSpaceScratch.y - halfHeight)
          maxVertical = Math.max(maxVertical, cameraSpaceScratch.y + halfHeight)
        }
        if (minHorizontal <= maxHorizontal) {
          cameraRightScratch.setFromMatrixColumn(camera.matrixWorld, 0)
          cameraUpScratch.setFromMatrixColumn(camera.matrixWorld, 1)
          const clampedHorizontal = clamp(displacement.dot(cameraRightScratch), minHorizontal, maxHorizontal)
          const clampedVertical = clamp(displacement.dot(cameraUpScratch), minVertical, maxVertical)
          displacement
            .copy(forwardVector)
            .multiplyScalar(planeOffset)
            .addScaledVector(cameraRightScratch, clampedHorizontal)
            .addScaledVector(cameraUpScratch, clampedVertical)
        }
        if (perspectiveLimit) displacement.multiplyScalar(perspectiveLimit(camera.position, displacement))
        if (previousZoom === camera.zoom && displacement.lengthSq() < 1e-16)
          return perspectiveLimit && factor < currentMagnification ? ((currentMagnification = 1), 1) : null
        let nextMagnification = factor
        if (perspectiveLimit) {
          const distanceRatio = (anchorDistance - displacement.dot(forwardVector)) / anchorDistance
          nextMagnification = clamp(
            currentMagnification / distanceRatio,
            Math.min(currentMagnification, factor),
            Math.max(currentMagnification, factor),
          )
          const nextTargetDistance = Math.max(0.001, camera.position.distanceTo(controls.target) * distanceRatio)
          controls.minDistance = Math.min(controls.minDistance, nextTargetDistance)
          controls.maxDistance = Math.max(controls.maxDistance, nextTargetDistance)
          controls.target.copy(camera.position).addScaledVector(forwardVector, nextTargetDistance)
        } else {
          controls.maxZoom = Math.max(controls.maxZoom, camera.zoom)
        }
        controls.target.add(displacement)
        camera.position.add(displacement)
        if (constrainCameraPosition(camera.position, controls.target)) camera.lookAt(controls.target)
        camera.updateMatrixWorld()
        currentMagnification = nextMagnification <= 1 + 1e-6 ? 1 : nextMagnification
        controls.dispatchEvent({ type: 'change' })
        return currentMagnification
      },
      end() {
        controls === appCtx.orbitControls && !ctx.isSnapshotMode && controls.dispatchEvent({ type: 'end' })
      },
    }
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
      // SPA 卸载路径也要跑完 pagehide 那条路做的事（见 attachReflectionProbeMesh 的注释）：只摘处理器不执行它，探针与保留楼层会留到场景被整体 GC 为止。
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
    disposeRenderer() {
      forceWebGLContextLoss(appCtx.threeRenderer)
    },
    onCameraChange(changedCamera: any) {
      const cameraFrameCanvas = appCtx.threeRenderer.domElement
      return (
        cameraFrameCanvas.addEventListener('hb-i3d-camera-frame', changedCamera),
        () => cameraFrameCanvas.removeEventListener('hb-i3d-camera-frame', changedCamera)
      )
    },
    createFrameLoop: (frameLoopCallback: any) => createDemandFrameLoop(frameLoopCallback),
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
    THREE,
    constrainCameraPose: constrainCameraPoseImpl,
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
        curtainMovingNow = appCtx.isCurtainMoving
      if (!(!hasCurtainKeyChanged && curtainMovingNow === runStudioRenderLoopIsCurtainMoving)) {
        if (hasCurtainKeyChanged)
          try {
            const parseCurtainFrame = (curtainPayloadJson: any) => {
                const curtainPanelsByKey = new Map()
                for (const curtainEntryPair of JSON.parse(curtainPayloadJson)) {
                  const curtainEntryValue = curtainEntryPair[1]
                  curtainPanelsByKey.has(curtainEntryValue) || curtainPanelsByKey.set(curtainEntryValue, [])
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
          appCtx.regionLightController?.invalidate())
        ctx.invalidationBounds = [...new Set([...ctx.backgroundBoundaries, ...curtainFloorIds])]
        ctx.backgroundBoundaries = curtainFloorIds
        ;(hasCurtainKeyChanged || runStudioRenderLoopIsCurtainMoving) &&
          (curtainMovingNow || (resetLightEffectStates(), sampleLightTransitions(performance.now(), true)),
          hasCurtainKeyChanged && (ctx.shouldRefreshGeometry = true),
          (appCtx.modelRevisionCounter += 1),
          (appCtx.isFrameDirty = true),
          setFadeOverlay(false))
        appCtx.curtainStructureJson = curtainKey
        appCtx.isCurtainMoving = runStudioRenderLoopIsCurtainMoving
        appCtx.curtainFrameKey = curtainStructure
        runStudioRenderLoopIsCurtainMoving || scheduleControlsRestore()
        renderStudioFrame()
      }
    },
    requestRender() {
      refreshSceneRender({
        preserveLightCache: true,
      })
    },
    /** 重新应用像素比（屏幕 DPR × 渲染分辨率，含兼容模式封顶）。必须先作废判定缓存：`computeRenderPixelRatio` 走 `isStudioCompatMode()`，那个结论缓存了 5s；开关刚变的瞬间重算会读到旧值，消息就成了空操作。 */
    refreshRenderQuality() {
      if (!appCtx.threeRenderer) return
      invalidateStudioCompatDecisionCache()
      setRenderPixelRatio({ appCtx }, computeRenderPixelRatio())
      resizeStudioRenderer()
      renderStudioFrame()
    },
    /** 动态体（电视画面/喷雾/流光）发生变化：下一帧强制重建静态帧缓存。 */
    requestEffectRender() {
      appCtx.compiledShaderCache?.clear()
      deps.shouldForceEffectFrame = true
      appCtx.isLightCacheReady = true
      appCtx.lightingScheduler?.wake()
    },
    /** 登记某组动态对象：它们变化时只重绘叠加层，不重算静态帧。 */
    setDynamicRenderObjects(renderObjectKey: any, renderObjects: any[] = []) {
      effectCache?.setDynamicObjects(renderObjectKey, renderObjects) && renderStudioFrame()
    },
    /** 车辆停稳 / 驶离后重烘焙一次接触阴影（上游 `refreshPose`）。只重算影子，不动布局缓存：车影只影响它所在楼层的接收面，整份布局重建会让切层时多一次全量烘焙。 */
    refreshContactShadow(floorIds: any = null) {
      appCtx.contactShadowController?.refreshPose?.(floorIds)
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
      appCtx.backgroundController = backgroundTheme
      prepareReflectionTargets()
    },
    backgroundFrame(backgroundValue: any, { separate: separateBackground = false } = {}) {
      const isBackgroundEnabled = backgroundValue === true
      isBackgroundEnabled !== appCtx.isBackgroundMoving &&
        ((appCtx.isBackgroundMoving = isBackgroundEnabled),
        isEmbedStageMode ||
          (isBackgroundEnabled
            ? (resetLightEffectStates(), sampleLightTransitions(performance.now(), true))
            : (appCtx.modelRevisionCounter++, (appCtx.isFrameDirty = true), scheduleControlsRestore())))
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
      poseRoot = poseRoot.userData.vacuumMobileRoot || poseRoot
      poseRoot.updateWorldMatrix(true, true)
      const poseBoundsBox = new THREE.Box3(),
        poseResultBox = new THREE.Box3()
      return (
        poseRoot.traverse((poseMesh: any) => {
          if (!(!poseMesh.isMesh || !poseMesh.geometry)) {
            for (
              let poseAncestorNode = poseMesh;
              poseAncestorNode && poseAncestorNode !== poseRoot;
              poseAncestorNode = poseAncestorNode.parent
            )
              if (poseAncestorNode.userData?.environmentEffect) return
            poseMesh.geometry.computeBoundingBox()
            poseMesh.geometry.boundingBox &&
              poseBoundsBox.union(poseResultBox.copy(poseMesh.geometry.boundingBox).applyMatrix4(poseMesh.matrixWorld))
          }
        }),
        poseBoundsBox.isEmpty()
          ? null
          : {
              center: poseBoundsBox.getCenter(new THREE.Vector3()).toArray(),
              size: poseBoundsBox.getSize(new THREE.Vector3()).toArray(),
              forward: new THREE.Vector3(0, 0, 1).transformDirection(poseRoot.matrixWorld).toArray(),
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
      // 模型键用拼接而不是每次 JSON.stringify([...])：命中路径上每 mesh 会算 3~4 次，3000+ draw call 的场景里这是纯字符串分配开销。
      const environmentModelKey = (floorId: any, modelId: any) => `${floorId}\u0000${modelId}`
      const usedModelKeySet = new Set(
          pickFloorEntries.map((usedModelEntry) => environmentModelKey(usedModelEntry.floorId, usedModelEntry.modelId)),
        ),
        entriesByMesh = new Map(),
        pickableMeshes: any = [],
        visitedModelKeySet = new Set()
      appCtx.sceneRootNode.updateWorldMatrix(true, true)
      appCtx.threeCamera.updateMatrixWorld()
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
            (renderableNode: any) => renderableNode && renderableNode.visible !== false && renderableNode.opacity !== 0,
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
        pickRaycaster = new THREE.Raycaster(),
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
        objectsByMesh.has(floorId) || objectsByMesh.set(floorId, [])
        objectsByMesh.get(floorId).push(raycastMesh)
      }
      for (const [sampleOffsetX, sampleOffsetY] of sampleOffsets) {
        const sampleNdcPoint = new THREE.Vector2(
          ((pointerClientX + sampleOffsetX - canvasClientRect.left) / canvasClientRect.width) * 2 - 1,
          1 - ((pointerClientY + sampleOffsetY - canvasClientRect.top) / canvasClientRect.height) * 2,
        )
        let nearestHit: any = null
        for (const [raycastObject, raycastTargets] of objectsByMesh) {
          appCtx.overviewStackController
            ? appCtx.overviewStackController.rayForFloor(raycastObject, sampleNdcPoint, pickRaycaster)
            : pickRaycaster.setFromCamera(sampleNdcPoint, appCtx.threeCamera)
          for (const rayIntersection of pickRaycaster.intersectObjects(raycastTargets, false)) {
            const hitMaterialSource = (rayIntersection.object as THREE.Mesh).material,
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
      return DEFAULT_BASE_LIGHTING
    },
    get regionLighting() {
      return appCtx.regionLightController
    },
    invalidateRegionLighting() {
      appCtx.regionLightController?.sync(appCtx.threeCamera)
      renderStudioFrame()
    },
    transformCamera(cameraFromState: any, cameraToState: any, immediateCameraTransform = false) {
      return transformSceneCamera(
        cameraFromState,
        normalizedDocument,
        appCtx.studioProject,
        cameraToState,
        immediateCameraTransform,
      )
    },
    async readSceneUpdate(sceneUpdatePayload: any) {
      const sceneUpdateParams = new URLSearchParams(window.location.search),
        sceneUpdateQuery = new URLSearchParams({
          projectId: sceneUpdateParams.get('projectId') || '',
          since: currentSceneSyncSinceKey(),
        }),
        sceneUpdateResponse = await withRequestTimeout(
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
          // 保存成功后本地内容已经是服务端最新，而本轮载荷是保存前的陈旧快照；直接丢弃本轮，下一轮再比较（一致即 ignored），避免用旧载荷回滚本地。
          return null
        }
        // 本地干净：交回 stage 的 adopt 流程（replaceScene(full) → applyLoadedDraft），由它采纳新保存基线，同时保留相机 / 活动楼层 / 灯光过渡。
        rememberSceneSyncKey(sceneUpdateResponse)
        return { ...sceneUpdateResponse, scene: remoteSceneDocument }
      }
      // 非全量：只就地更新运行时楼层 / 灯光 / 楼层名，不碰 loadedDraft、dirty 与 revision。
      const sceneSyncOutcome = await studioSceneSyncController.handleRemoteScene(remoteSceneDocument)
      refreshAfterSceneSyncOutcome(sceneSyncOutcome)
      // 任何「已应用」的结果都要推进同步游标，包括只改了楼层名的 metadata-only：漏记会让同一份远端数据每一轮轮询都被判成新数据，反复 merge 并多打一次 getSceneBundle。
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
    get sharedLightRanges() {
      if (!isSharedLightRangesMode()) return null
      if (sharedLightRangeReceipt && sharedLightRangeReceipt.revision >= draftSharedLightRangeRevision())
        return sharedLightRangeReceipt.overrides
      const draftOverrides = appCtx.loadedDraft?.scene?.lightRegionOverrides
      return draftOverrides && typeof draftOverrides === 'object' && !Array.isArray(draftOverrides)
        ? draftOverrides
        : {}
    },
    adoptSharedLightRanges(payload: any) {
      if (!isSharedLightRangesMode()) return false
      if (
        !payload ||
        typeof payload !== 'object' ||
        !Number.isSafeInteger(payload.revision) ||
        payload.revision < 0 ||
        !payload.overrides ||
        typeof payload.overrides !== 'object' ||
        Array.isArray(payload.overrides)
      )
        return false
      if (payload.revision < Math.max(draftSharedLightRangeRevision(), sharedLightRangeReceipt?.revision ?? 0))
        return false
      sharedLightRangeReceipt = {
        revision: payload.revision,
        overrides: structuredClone(payload.overrides),
      }
      return true
    },
    async replaceScene(replacementScene: any) {
      const normalizedReplacement = normalizeStudioDocument(replacementScene.scene, studioDocumentDeps()),
        replaceScenePlan = sceneUpdatePlanImpl(
          normalizeStudioDocument(appCtx.loadedDraft.scene, studioDocumentDeps()),
          normalizedReplacement,
        )
      if (
        (floorTransition.finish(),
        trimRetainedFloors(
          // ``sceneUpdatePlan.floors`` 是**变化过**的楼层 id。缓存要保留的是「没变过」的那些 —— 传变化集合进来等于把该留的全丢掉、该丢的全留下。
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
        // 非全量（C4）：只就地合并受影响楼层与基础灯光（保留本地视图设置与灯组开关），绝不整体替换 studioProject，也**不改写 loadedDraft** —— 保存基线只由全量路径维护。
        const runtimeSceneProject = appCtx.studioProject
        runtimeSceneProject.baseLighting = normalizedReplacement.baseLighting
        mergeFloors(runtimeSceneProject, normalizedReplacement, replaceScenePlan.floors)
        ctx.overviewStackOption !== undefined && (runtimeSceneProject.uniformOverviewStack = ctx.overviewStackOption)
        appCtx.studioState = getActiveFloor().scene
        syncFloorGroups(new Set(replaceScenePlan.floors))
        Promise.allSettled(preloadDefaultModels())
        return
      }
      const replacementPayload =
        replacementScene &&
        typeof replacementScene === 'object' &&
        replacementScene.sharedLightRanges === undefined &&
        appCtx.loadedDraft?.sharedLightRanges === true
          ? { ...replacementScene, sharedLightRanges: true }
          : replacementScene
      await applyLoadedDraft(replacementPayload)
      ctx.overviewStackOption !== undefined && (appCtx.studioProject.uniformOverviewStack = ctx.overviewStackOption)
    },
    coverSceneUpdate() {
      appCtx.compiledShaderCache?.clear()
      const thumbnailCanvas = document.createElement('canvas')
      thumbnailCanvas.width = appCtx.threeRenderer.domElement.width
      thumbnailCanvas.height = appCtx.threeRenderer.domElement.height
      appCtx.threeRenderer.render(appCtx.threeScene, appCtx.threeCamera)
      const thumbnailPainter = thumbnailCanvas.getContext('2d')
      thumbnailPainter!.drawImage(appCtx.threeRenderer.domElement, 0, 0)
      previewLightCacheCanvasElement.hidden ||
        thumbnailPainter!.drawImage(previewLightCacheCanvasElement, 0, 0, thumbnailCanvas.width, thumbnailCanvas.height)
      const visibility = appCtx.threeRenderer.domElement.style.visibility,
        previousVisibility = previewLightCacheCanvasElement.style.visibility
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
          appCtx.threeRenderer.domElement.style.visibility = visibility
          previewLightCacheCanvasElement.style.visibility = previousVisibility
          thumbnailCanvas.remove()
        }
      )
    },
    getOrbitCenter() {
      return computeCameraTarget(appCtx.orbitControls.target).toArray()
    },
    setOrbitPivot(orbitPivot: any) {
      ctx.orbitTargetVector = orbitPivot ? new THREE.Vector3().fromArray(orbitPivot) : null
      configureOrbitControls()
    },
    orbitCameraPose(orbitPose: any, topRotation: any) {
      const orbitPoseSnapshot = structuredClone(orbitPose),
        normalizedTopRotation = finite(topRotation, 0) % (Math.PI * 2)
      if (Math.abs(normalizedTopRotation) < 1e-12 || Math.abs(Math.abs(normalizedTopRotation) - Math.PI * 2) < 1e-12)
        return orbitPoseSnapshot
      ctx.orbitTargetVector ||
        (ctx.orbitTargetVector = computeCameraTarget(new THREE.Vector3().fromArray(orbitPose.target)))
      const setFromAxisAngle = new THREE.Quaternion().setFromAxisAngle(
        new THREE.Vector3(0, 1, 0),
        normalizedTopRotation,
      )
      for (const cameraPoseKey of ['position', 'target'])
        orbitPoseSnapshot[cameraPoseKey] = new THREE.Vector3()
          .fromArray(orbitPose[cameraPoseKey])
          .sub(ctx.orbitTargetVector)
          .applyQuaternion(setFromAxisAngle)
          .add(ctx.orbitTargetVector)
          .toArray()
      let orbitUpVector = new THREE.Vector3().fromArray(orbitPose.up || [0, 1, 0])
      const scratchVector = new THREE.Vector3()
        .fromArray(orbitPose.position)
        .sub(new THREE.Vector3().fromArray(orbitPose.target))
      if (orbitUpVector.lengthSq() < 1e-12 || orbitUpVector.clone().cross(scratchVector).lengthSq() < 1e-12) {
        const topRotationRadians = THREE.MathUtils.degToRad(finite(orbitPose.topRotation, 0))
        orbitUpVector = new THREE.Vector3(Math.sin(topRotationRadians), 0, -Math.cos(topRotationRadians))
        orbitUpVector.clone().cross(scratchVector).lengthSq() < 1e-12 && orbitUpVector.set(1, 0, 0)
      }
      return ((orbitPoseSnapshot.up = orbitUpVector.applyQuaternion(setFromAxisAngle).toArray()), orbitPoseSnapshot)
    },
    setFocusViewport(focusViewport: any) {
      const focusWeight = clamp(finite(focusViewport, 0), 0, 0.7)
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
        animationHeight = shouldAnimateCamera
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
              fromHeight: animationHeight,
              toHeight: computeCameraFrameDistance(cameraAnimationEnabled),
              height: animationHeight,
              fromWeight: startCameraWeight,
              toWeight: runStudioRenderLoopCameraMode === 'perspective' ? 1 : 0,
              weight: startCameraWeight,
            }),
            cameraState)
          : this.cameraState()
      )
    },
    applyCameraFrame(targetCameraMode: any, targetCameraPose: any, cameraBlendWeight: any) {
      const cameraBlendValue = clamp(finite(cameraBlendWeight, 0), 0, 0.7),
        isCameraWeightEqual = cameraBlendValue === ctx.stereoSampleIndex
      ctx.stereoSampleIndex = cameraBlendValue
      this.applyCameraPose(targetCameraMode, targetCameraPose, isCameraWeightEqual)
      motionPresentation.advance(targetCameraPose)
    },
    applyCameraPose(cameraViewState: any, poseWeight = 1, applyPoseImmediately = true) {
      cameraViewState = constrainCameraPoseImpl(cameraViewState)
      ctx.cameraMotionSpec &&
        (poseWeight >= 1
          ? (ctx.cameraMotionSpec = null)
          : ((ctx.cameraMotionSpec.height =
              ctx.cameraMotionSpec.fromHeight +
              (ctx.cameraMotionSpec.toHeight - ctx.cameraMotionSpec.fromHeight) * poseWeight),
            (ctx.cameraMotionSpec.weight =
              ctx.cameraMotionSpec.fromWeight +
              (ctx.cameraMotionSpec.toWeight - ctx.cameraMotionSpec.fromWeight) * poseWeight)))
      handleOrbitChange()
      // 投影是相机四件套之一：退出聚焦的归位动画只走这条路径，漏写会让 settings 停在「调整时选的投影」，与实际相机 / 按钮选中态分叉。
      const cameraSettingsSnapshot = cameraSettings()
      cameraSettingsSnapshot.cameraView = cameraViewState.view || 'free'
      cameraSettingsSnapshot.cameraTopRotation = cameraViewState.topRotation || 0
      cameraSettingsSnapshot.cameraFocalLength = cameraViewState.focalLength || 50
      // 只在姿态显式带投影时回写：缺字段的旧调用不能用「非 perspective 即 orthographic」把透视错误地改成正交。
      cameraSettingsSnapshot.cameraMode =
        cameraViewState.mode === 'perspective'
          ? 'perspective'
          : cameraViewState.mode === 'orthographic'
            ? 'orthographic'
            : cameraSettingsSnapshot.cameraMode
      appCtx.threeCamera.position.fromArray(cameraViewState.position)
      appCtx.orbitControls.target.fromArray(cameraViewState.target)
      appCtx.threeCamera.up.fromArray(cameraViewState.up || [0, 1, 0])
      appCtx.threeCamera.zoom = cameraViewState.zoom
      appCtx.threeCamera.userData.frameSize = cameraViewState.frameSize || 10
      appCtx.threeCamera.userData.cameraView = cameraSettingsSnapshot.cameraView
      appCtx.threeCamera.userData.topRotation = cameraSettingsSnapshot.cameraTopRotation
      appCtx.threeCamera.isOrthographicCamera
        ? applyOrthoFrame(appCtx.threeCamera.userData.frameSize, appCtx.threeCamera.userData.viewportAspect || 1)
        : applyCameraFocalLength()
      appCtx.threeCamera.lookAt(appCtx.orbitControls.target)
      updateCameraPlanes(appCtx.threeCamera, appCtx.orbitControls.target)
      appCtx.threeCamera.updateMatrixWorld()
      syncViewOffset()
      refreshSceneRender({
        preserveLightCache: applyPoseImmediately,
      })
    },
    endCameraMotion() {
      motionPresentation.camera(false)
      ctx.isSnapshotMode = false
      ctx.isRenderLoopOverviewMode = false
      buildCameraPose()
      handleOrbitEnd()
      refreshSceneRender()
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
      const clampedFloorGap = Number.isFinite(floorGapValue) ? clamp(floorGapValue, 0, 20) : null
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
        appearanceNaturalPhase = normalizeNaturalPhase(appearanceSettings.naturalPhase ?? appCtx.naturalPhase),
        appearanceWallOpacity =
          typeof appearanceSettings.wallOpacity == 'number' && Number.isFinite(appearanceSettings.wallOpacity)
            ? clamp(appearanceSettings.wallOpacity, 0, 1)
            : null
      // 材质主题：展示端与编辑器共用同一套场景装配，主题在这里落地。判重不能只看 id：主题被编辑后 id 不变、revision 变，展示端的项目 revision 会跟着变（后端 `materialThemeRevision` 参与汇总），此时 `appearance` 会带着同一个 id** 再调一次 —— 只比 id 就永远拿不到新内容，仪表盘上看到的是旧材质。
      const requestedThemeId =
        typeof appearanceSettings.materialThemeId === 'string' ? appearanceSettings.materialThemeId : null
      const themeCache = appCtx as any
      const themeTtlMs = 2000
      const themeStale =
        themeCache.__appliedMaterialThemeId !== requestedThemeId ||
        (requestedThemeId !== null &&
          Date.now() - Number(themeCache.__materialThemeFetchedAt || 0) > themeTtlMs &&
          themeCache.__materialThemeFetchInFlight !== requestedThemeId)
      if (themeStale) {
        themeCache.__appliedMaterialThemeId = requestedThemeId
        themeCache.__materialThemeFetchInFlight = requestedThemeId
        void (async () => {
          try {
            const theme = requestedThemeId ? await fetchMaterialTheme(requestedThemeId) : null
            if (themeCache.__appliedMaterialThemeId !== requestedThemeId) return
            themeCache.__materialThemeFetchedAt = Date.now()
            if (!materialThemeController().setTheme(theme)) return
            rebuildFloorLayers()
            refreshSceneRender({ scene: true, shadows: false })
          } catch {
            // 主题不可用（已删除 / 网络）：保持基底风格，不打断展示。
          } finally {
            if (themeCache.__materialThemeFetchInFlight === requestedThemeId)
              themeCache.__materialThemeFetchInFlight = null
          }
        })()
      }
      if (
        (appCtx.regionLightController?.setSceneStyle?.(appearanceSceneStyle, appearanceNaturalPhase),
        appearanceSceneStyle !== appCtx.sceneStyle || appearanceWallOpacity !== appCtx.wallOpacityValue)
      ) {
        this.finishFloorTransition()
        trimRetainedFloors()
        const capturedCameraState = this.cameraState()
        appCtx.sceneStyle = appearanceSceneStyle
        appCtx.wallOpacityValue = appearanceWallOpacity
        rebuildFloorLayers()
        ctx.orbitTargetVector = null
        ctx.renderRootRef = null
        this.restoreCamera(capturedCameraState)
      }
      const appearanceSignatureJson = JSON.stringify([
        appearanceSettings.baseLighting,
        appearanceSettings.lightingMode,
        appearanceSceneStyle,
        appearanceNaturalPhase,
        appearanceWallOpacity,
      ])
      appearanceSignatureJson !== ctx.lastRenderSignature &&
        (trimRetainedFloors(), (ctx.lastRenderSignature = appearanceSignatureJson), groundReflections.changed())
      configureCappedGroundReflection({
        appearanceGroundReflection: appearanceSettings.groundReflection,
        normalizeGroundReflection: normalizeGroundReflectionImpl,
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
        ((ctx.lastStateJson = lightRegionOverridesJson), groundReflections.changed(), refreshSceneRender())
      ctx.hasBaseLightingApplied = !!appearanceSettings.baseLighting
      const clampedRenderScale = clamp(finite(appearanceSettings.renderScale, 1), 0.25, 2),
        clampedMotionRenderScale =
          typeof appearanceSettings.motionRenderScale == 'number' &&
          Number.isFinite(appearanceSettings.motionRenderScale)
            ? clamp(appearanceSettings.motionRenderScale, 0.25, 1)
            : null
      ;(clampedRenderScale !== appCtx.basePixelRatio || clampedMotionRenderScale !== appCtx.adaptivePixelRatio) &&
        ((appCtx.basePixelRatio = clampedRenderScale),
        (appCtx.adaptivePixelRatio = clampedMotionRenderScale),
        setRenderPixelRatio({ appCtx }, computeRenderPixelRatio(appCtx.isRenderSuppressed)),
        resizeStudioRenderer(),
        refreshSceneRender())
      const hasBackgroundVisibilityChanged =
          ctx.isBackgroundVisible !== (appearanceSettings.backgroundVisible !== false),
        resolvedBackgroundTheme = appCtx.backgroundController?.theme || 'grid',
        hasBackgroundThemeChanged = appCtx.backgroundThemeName !== resolvedBackgroundTheme
      appCtx.backgroundThemeName = resolvedBackgroundTheme
      ctx.isBackgroundVisible = appearanceSettings.backgroundVisible !== false
      document.body.classList.toggle('is-background-hidden', !ctx.isBackgroundVisible)
      document.documentElement.classList.toggle('is-background-hidden', !ctx.isBackgroundVisible)
      prepareReflectionTargets()
      const normalizedAppearanceLighting = normalizeBaseLighting(
        appearanceSettings.baseLighting || appCtx.studioProject.baseLighting,
      )
      appCtx.regionLightController?.setFloorBrightness(normalizedAppearanceLighting.floorBrightness) &&
        refreshSceneRender()
      JSON.stringify(normalizedAppearanceLighting) !== JSON.stringify(appCtx.baseLightingSettings) &&
        applyBaseLighting(normalizedAppearanceLighting)
      ;(hasBackgroundVisibilityChanged || hasBackgroundThemeChanged) && refreshSceneRender()
    },
    floorDefaultCamera(defaultCameraFloorId: any) {
      const fixedCameraView =
        defaultCameraFloorId === 'all'
          ? normalizedDocument?.combinedFixedCameraView
          : normalizedDocument?.floors.find((cameraFloorEntry: any) => cameraFloorEntry.id === defaultCameraFloorId)
              ?.scene.settings?.fixedCameraView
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
      return transformSceneCamera(
        floorDefaultCameraOptions,
        normalizedDocument,
        appCtx.studioProject,
        defaultCameraFloorId,
      )
    },
    get floorTransitionActive() {
      return floorTransition.active
    },
    advanceFloorTransition(transitionProgressRatio: any, transitionFrame: any) {
      ctx.unusedRenderCounter = clamp(transitionProgressRatio, 0, 1)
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
            distance: new THREE.Vector3()
              .fromArray(transitionFrame.position)
              .distanceTo(new THREE.Vector3().fromArray(transitionFrame.target)),
          }
        : null
      scheduleTask('motion-and-settle', () =>
        floorTransition.sample(transitionProgressRatio, transitionFrame, floorTransitionFrameOptions),
      )
      transitionProgressRatio >= 1 && ((ctx.transitionRange = null), (appCtx.animatedTransitionValue = null))
    },
    setFloorSlideCameras(floorSlideCameras: any, floorSlideViews: any) {
      const measureCameraDistance = (slidePose: any) =>
        new THREE.Vector3().fromArray(slidePose.position).distanceTo(new THREE.Vector3().fromArray(slidePose.target))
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
      floorTransition.finish()
      ctx.transitionRange = null
      appCtx.animatedTransitionValue = null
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
      return floorEffectsFollowEnabled
    },
    transitionFloor(transitionFloorId: any) {
      ctx.unusedRenderState = getPreviewFloorMode() === 'all' ? 'all' : appCtx.activeFloorId
      ctx.unusedRenderCounter = 0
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
            setPosition = new THREE.Matrix4()
              .makeBasis(
                this.worldPoint(cacheFloorId, cachedFloorPpm, 0, 0).sub(worldPoint),
                new THREE.Vector3(0, 1, 0),
                this.worldPoint(cacheFloorId, 0, cachedFloorPpm, 0).sub(worldPoint),
              )
              .setPosition(worldPoint)
          return (capturedFramesByKey.set(frameCacheKey, setPosition), setPosition.clone())
        },
        isTransitionAllFloors = getPreviewFloorMode() === 'all'
      ctx.transitionRange = {
        from: appCtx.animatedTransitionValue ?? (isTransitionAllFloors ? 1 : 0),
        to: transitionFloorId === 'all' ? 1 : 0,
      }
      appCtx.animatedTransitionValue = ctx.transitionRange.from
      const transitionScopeKey = isTransitionAllFloors ? 'all' : appCtx.activeFloorId,
        detachedRecords = scheduleTask('detach-source', () =>
          floorTransition.take(
            isTransitionAllFloors ? sortedFloorIds : [appCtx.activeFloorId],
            frameForFloor,
            isTransitionAllFloors,
          ),
        )
      for (const detachedRecord of detachedRecords) {
        detachedRecord.cacheKey ||= transitionScopeKey
        detachedRecord.cacheEpoch ??= ctx.cacheEpoch
      }
      const isSingleFloorTransition = !isTransitionAllFloors && transitionFloorId !== 'all'
      let unionBounds
      if (isSingleFloorTransition)
        unionBounds = computeVisibleHeight(appCtx.threeCamera, appCtx.orbitControls.target) * 1.2
      else {
        const floorBoundsBox = new THREE.Box3()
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
            geometry.boundingBox || geometry.computeBoundingBox()
            geometry.boundingBox &&
              floorBoundsBox.union(geometry.boundingBox.clone().applyMatrix4(transitionFloorIdVisibleNode.matrixWorld))
          })
        const floorSize = floorBoundsBox.getSize(new THREE.Vector3())
        unionBounds = Math.max(20, floorSize.x, floorSize.z) * 1.5
      }
      // 切层预准备（上游 `prepareFloorTravel`）：目标层模型先插队，过渡动画期间不再一层层「长出来」；目标是全楼层时按全部楼层排序。
      ;(appCtx as any).prioritizeFloorModels?.(transitionFloorId === 'all' ? sortedFloorIds : [transitionFloorId])
      const normalizedCameraUpVector = isSingleFloorTransition
          ? new THREE.Vector3(0, 1, 0).applyQuaternion(appCtx.threeCamera.quaternion).normalize()
          : null,
        indexOf =
          detachedRecords.find((scrollRecord: any) => Number.isFinite(scrollRecord.scrollPosition))?.scrollPosition ??
          sortedFloorIds.indexOf(transitionScopeKey),
        transitionFloorIndex = sortedFloorIds.indexOf(transitionFloorId),
        transitionFloorIds = isSingleFloorTransition
          ? sortedFloorIds.slice(
              Math.min(Math.floor(indexOf), transitionFloorIndex),
              Math.max(Math.ceil(indexOf), transitionFloorIndex) + 1,
            )
          : [],
        transitionFloorOrder =
          transitionFloorId === 'all'
            ? sortedFloorIds
            : [
                transitionFloorId,
                ...transitionFloorIds.filter((orderedFloorId) => orderedFloorId !== transitionFloorId),
              ],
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
          singleCaptureRecord.frame = singleCaptureRecord.baseFrame.clone()
          singleCaptureRecord.cacheKey = transitionFloorOrder[captureIndex]
          singleCaptureRecord.cacheEpoch = ctx.cacheEpoch
          singleCaptureRecord.node.removeFromParent()
          orderedRecords[captureIndex] = singleCaptureRecord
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
        for (const capturedFloorEntry of allCapturedRecords) {
          ctx.floorRetentionService?.releaseRoot?.(capturedFloorEntry.node)
          appCtx.regionLightController?.releaseRoot?.(capturedFloorEntry.node)
          retainedFloorsByKey.delete(capturedFloorEntry.id)
        }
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
      for (const destinationRecord of destinationRecords) {
        destinationRecord.cacheKey = transitionFloorId
        destinationRecord.cacheEpoch = ctx.cacheEpoch
      }
      return (
        scheduleTask('begin-motion', () =>
          floorTransition.begin(
            detachedRecords,
            destinationRecords,
            sortedFloorIds,
            unionBounds,
            isSingleFloorTransition,
            normalizedCameraUpVector,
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
          appCtx.studioProject.previewFloorMode = appliedFloorMode
          updateFloorPreviewButtons()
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
          appCtx.sceneRootNode.userData.regionFloorId = appliedFloor.id
          appCtx.regionLightController &&
            appCtx.sceneRootNode.traverse((sceneLightNode: any) => {
              if (!sceneLightNode.isLight || !sceneLightNode.userData.lightItemId) return
              const matchedLightItem = appCtx.studioProject.floors
                .find((lightFloorRecord: any) => lightFloorRecord.id === sceneLightNode.userData.lightFloorId)
                ?.scene.items.find((lightItemRecord: any) => lightItemRecord.id === sceneLightNode.userData.lightItemId)
              matchedLightItem && appCtx.regionLightController.register(sceneLightNode, matchedLightItem)
            })
          setupSceneShadows(appCtx.sceneRootNode)
          setCameraMode(getCameraMode(), {
            preserveView: false,
          })
          refreshSceneRender({
            scene: true,
            shadows: true,
          })
          computeSceneExtent()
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
        new THREE.Vector3(pointPlanX / pointFloorPpm, pointElevation, pointPlanY / pointFloorPpm)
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
    mapLightEffectState: (lightEffectStateInput: any) => mapLightEffectStateImpl(lightEffectStateInput),
    lightEffectColorHex: (lightColorHexInput: any) => lightEffectColorHexImpl(lightColorHexInput),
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
      })
      buildCameraPose()
    },
    setCameraFocalLength(cameraFocalLength: any) {
      // 正交没有焦段：写进 settings 只会让「保存视角 / 恢复流程」带出一个永不生效的值。
      appCtx.threeCamera?.isPerspectiveCamera &&
        ((cameraSettings().cameraFocalLength = clampCameraFocalLength(cameraFocalLength)), applyCameraFocalLength())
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
      ctx.isOrbitEnabled = isCameraInteractionEnabled
      ctx.cameraViewMode = rotationMode!
      ctx.shouldEnablePan = isPanEnabled
      ctx.shouldEnableZoom = isZoomEnabled
      ctx.isPerspectiveCameraMode = isFocusEditingEnabled
      ctx.cameraForwardVector =
        isFocusEditingEnabled &&
        Array.isArray(cameraInteractionOptions.focusPoint) &&
        cameraInteractionOptions.focusPoint.length === 3 &&
        cameraInteractionOptions.focusPoint.every(Number.isFinite)
          ? new THREE.Vector3().fromArray(cameraInteractionOptions.focusPoint)
          : null
      cameraInteractionChanged ? buildCameraPose() : (appCtx.orbitControls.enabled = isCameraInteractionEnabled)
      configureOrbitControls()
    },
    whenPresented() {
      return (
        (ctx.cameraRestoreState ||= (async () => {
          const appInstance = appCtx.studioProject,
            isCurrentAppInstance = () => !assetLoaderState.disposed && appCtx.studioProject === appInstance
          stageLoadTiming('presentation-start')
          appCtx.isExternalModelPending = true
          window.clearTimeout(appCtx.modelLoadTimeoutId)
          appCtx.modelLoadTimeoutId = null
          const modelPreloadPromise = preloadDefaultModels()
          let settledTimerHandle
          const modelsSettledPromise = Promise.allSettled(modelPreloadPromise).then(
            () => (stageLoadTiming('models-settled'), true),
          )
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
            const sceneStillLoading = appCtx.isSceneStillLoading
            if (sceneStillLoading) {
              if (((appCtx.isModelLoadPending = false), isEmbeddedStage)) {
                if (!(await waitForSceneRevision())) return
              } else {
                appCtx.isSceneStillLoading = false
                requestSceneRebuild({
                  force: true,
                  precompile: true,
                })
              }
            } else appCtx.isModelLoadPending && finishModelLoad()
            if (
              (await nextAnimationFrame(),
              !isCurrentAppInstance() ||
                (sceneStillLoading &&
                  (this.restoreCamera(ctx.savedCameraState?.value || null, ctx.savedCameraState?.projection || null),
                  (ctx.savedCameraState = null),
                  await waitForSceneReady(ctx.floorRetentionService)),
                !isCurrentAppInstance()))
            )
              return
            stageLoadTiming('replacement-frame')
          } finally {
            window.clearTimeout(settledTimerHandle)
            appCtx.studioProject === appInstance &&
              ((appCtx.isExternalModelPending = false),
              isCurrentAppInstance() && appCtx.isModelLoadPending && requestSceneRender())
          }
          for (
            renderStudioFrame(), await nextAnimationFrame();
            !isEmbeddedStage && appCtx.contactShadowController?.isPending() && canBuildScene();
          )
            await nextAnimationFrame()
          isCurrentAppInstance() &&
            (stageLoadTiming('settled-frame'),
            prepareReflectionTargets(),
            stageLoadTiming('presentation-background-ready'),
            await waitForStageReady(),
            await whenVisibleShaderWarmupSettled(appCtx.threeRenderer),
            isCurrentAppInstance() &&
              (stageLoadTiming(isEmbedStageMode ? 'light-cache-not-required' : 'light-cache-ready'),
              stageLoadTiming('final-render-start'),
              appCtx.threeRenderer.render(appCtx.threeScene, appCtx.threeCamera),
              stageLoadTiming('final-render-end'),
              await nextAnimationFrame(),
              isCurrentAppInstance() &&
                (stageLoadTiming('presented'),
                geometryCacheHandle?.presented?.(),
                getStageStartup()?.furnitureCache?.presented?.(),
                stageLoadTiming(cameraReadyResolve ? 'complete-model-frame' : 'fallback-model-frame'),
                startupPresentation.start(),
                (modelPresentationState.presented = true))))
        })()),
        ctx.cameraRestoreState
      )
    },
    setCameraView(runStudioRenderLoopCameraView: any) {
      cameraSettings().cameraView = runStudioRenderLoopCameraView === 'top' ? 'top' : 'free'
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
        (restoredCameraState = constrainCameraPoseImpl(restoredCameraState)),
        (ctx.cameraMotionSpec = null),
        !restoredCameraState)
      ) {
        updateCameraView()
        buildCameraPose()
        return
      }
      const cameraSettingsSnapshot = cameraSettings()
      cameraSettingsSnapshot.cameraView = restoredCameraState.view || 'free'
      cameraSettingsSnapshot.cameraTopRotation = restoredCameraState.topRotation || 0
      cameraSettingsSnapshot.cameraFocalLength = clampCameraFocalLength(restoredCameraState.focalLength)
      // 投影由 `setCameraMode` 写（唯一真源），这里不再重复赋值。
      setCameraMode(restoredCameraState.mode, {
        preserveView: false,
      })
      appCtx.threeCamera.position.fromArray(restoredCameraState.position)
      restoredCameraState.up && appCtx.threeCamera.up.fromArray(restoredCameraState.up)
      appCtx.orbitControls.target.fromArray(restoredCameraState.target)
      appCtx.threeCamera.zoom = clampCameraZoom(restoredCameraState.zoom)
      restoredCameraState.frameSize && (appCtx.threeCamera.userData.frameSize = restoredCameraState.frameSize)
      appCtx.threeCamera.userData.cameraView = cameraSettingsSnapshot.cameraView
      appCtx.threeCamera.userData.topRotation = cameraSettingsSnapshot.cameraTopRotation
      updateCameraPlanes(appCtx.threeCamera, appCtx.orbitControls.target)
      resizeStudioRenderer({
        preserveCanvasSize: true,
      })
      buildCameraPose(appCtx.orbitControls.target.clone())
      ctx.cameraMotionSpec = cameraRestoreOptions
        ? {
            ...cameraRestoreOptions,
          }
        : null
      syncViewOffset()
      refreshSceneRender()
    },
    topView() {
      setCameraView('top', {
        force: true,
      })
    },
    beginViewGesture,
  }
}

export {
  assessRenderBudget,
  canRenderScene,
  applyAdaptiveQuality,
  refreshFloorControls,
  resizeStudioRenderer,
  stateViewportAspectGetCanvasSize,
  refreshCanvasSizeUi,
  resolvePixelRatio,
  resizeRenderCanvas,
  syncCanvasSizeInputs,
  handleCanvasSizeInput,
  releaseStudioRenderer,
  releaseStudioOwnedResources,
  clearStudioDocumentResidue,
  refreshSceneRender,
  disposeShadowAtlas,
  prepareShadowAtlas,
} from './render-pipeline'

export {
  resetFrameSamples,
  recordFrameTime,
  getPreviewSyncMode,
  refreshPreviewSync,
  requestStudioRender,
  computeRenderPixelRatio,
  updateRenderStatsHud,
  pushBoundedSample,
  computeAverage,
  computePercentile,
  roundToDigits,
  ensureDiagnosticsHud,
  flushGpuQueries,
  measureFloorSwitchPhase,
  recordFloorSwitchTick,
  recordRenderTiming,
  snapshotRenderStats,
} from './stats'

export type { AcquireRenderSurfaceDeps, CreateStudioRendererDeps } from './renderer'
export { acquireRenderSurface, createStudioRenderer } from './renderer'
