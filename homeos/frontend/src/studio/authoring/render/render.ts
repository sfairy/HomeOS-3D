import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'
import { clamp } from '../plan/geometry'
import { DEFAULT_BASE_LIGHTING, finite, normalizeBaseLighting } from '../loaders/normalization'
import type { CameraInteractionOptions } from '../app/app-types'
import {
  CAMERA_ZOOM_MAX,
  MAX_CAMERA_POLAR_ANGLE,
  ORBIT_MAX_ZOOM,
  ORBIT_MIN_ZOOM,
  clampCameraFocalLength,
  clampCameraZoom,
  constrainCameraPose as constrainCameraPoseImpl,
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
  lightEffectColorHex as lightEffectColorHexImpl,
  mapLightEffectState as mapLightEffectStateImpl,
} from '@/studio/bridge/light-motion'
import { normalizeStudioDocument } from '../scene/payload/document-payload'
import { mergeFloors } from '../app/store'
import { createStudioRenderContext } from '../app/app-resources'
import { materialThemeController } from '../materials/material-theme'
import { fetchMaterialTheme } from '../materials/material-theme-source'
import { STUDIO_RANGE_SCENE_ID } from '@/studio/shared/scene/studio-light-ranges'
import { setRenderPixelRatio } from './stats'
import { createSnapshotCameraSync } from './loop-snapshot-camera'
import { createViewGestureSession } from './loop-view-gesture'
import { createOrbitControlsSlice } from './loop-orbit-controls'
import { createLightTransitionSlice } from './loop-light-transitions'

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

/** 窗帘结构比较：避免帧内 JSON.stringify/parse 做 diff。 */
function sameCurtainValue(left: any, right: any): boolean {
  if (Object.is(left, right)) return true
  if (Array.isArray(left) && Array.isArray(right)) {
    if (left.length !== right.length) return false
    for (let index = 0; index < left.length; index++) if (!sameCurtainValue(left[index], right[index])) return false
    return true
  }
  if (left && right && typeof left === 'object' && typeof right === 'object') {
    const leftKeys = Object.keys(left)
    if (leftKeys.length !== Object.keys(right).length) return false
    for (const key of leftKeys) if (!sameCurtainValue(left[key], right[key])) return false
    return true
  }
  return false
}
function groupCurtainPanels(entries: any[]): Map<string, any[]> {
  const panelsByKey = new Map<string, any[]>()
  for (const curtainEntry of entries) {
    if (!Array.isArray(curtainEntry)) continue
    const panelKey = String(curtainEntry[1] ?? '')
    let panelEntries = panelsByKey.get(panelKey)
    panelEntries || panelsByKey.set(panelKey, (panelEntries = []))
    panelEntries.push(curtainEntry)
  }
  return panelsByKey
}
function mapCurtainPoses(entries: any[]): Map<string, { floorId: string; modelId: string; entry: any }> {
  const posesByKey = new Map<string, { floorId: string; modelId: string; entry: any }>()
  for (const curtainEntry of entries) {
    if (!Array.isArray(curtainEntry) || curtainEntry.length < 3) continue
    const floorId = String(curtainEntry[1] ?? ''),
      modelId = String(curtainEntry[2] ?? '')
    posesByKey.set(floorId + ':' + modelId, { floorId, modelId, entry: curtainEntry })
  }
  return posesByKey
}

const environmentPickModelKey = (floorId: any, modelId: any) => String(floorId) + '\u0000' + String(modelId),
  environmentPickRaycaster = new THREE.Raycaster(),
  environmentPickNdc = new THREE.Vector2()
interface EnvironmentPickMeshRecord {
  mesh: any
  key: string
  curtainPanel: boolean
  entry: { modelId: any; floorId: any }
}
let environmentPickMeshCache: {
  root: any
  revision: any
  curtainKey: any
  modelRevision: any
  records: EnvironmentPickMeshRecord[]
} | null = null

function collectEnvironmentPickMeshRecords(appCtx: StudioAppContext): EnvironmentPickMeshRecord[] {
  const pickCache = environmentPickMeshCache
  if (
    pickCache &&
    pickCache.root === appCtx.sceneRootNode &&
    pickCache.revision === appCtx.sceneRevisionCount &&
    pickCache.curtainKey === appCtx.curtainFrameKey &&
    pickCache.modelRevision === appCtx.modelRevisionCounter
  )
    return pickCache.records
  const records: EnvironmentPickMeshRecord[] = []
  appCtx.sceneRootNode?.traverse((pickMesh: any) => {
    if (!pickMesh.isMesh) return
    let modelId: any,
      floorId: any,
      hasModel = false
    for (let ancestor = pickMesh; ancestor; ancestor = ancestor.parent) {
      if (!hasModel && ancestor.userData?.environmentModelId) {
        modelId = ancestor.userData.environmentModelId
        floorId = ancestor.userData.environmentFloorId
        hasModel = true
      }
    }
    if (!hasModel) return
    records.push({
      mesh: pickMesh,
      key: environmentPickModelKey(floorId, modelId),
      curtainPanel: pickMesh.userData?.curtainMotionPanel === true,
      entry: { modelId, floorId },
    })
  })
  environmentPickMeshCache = {
    root: appCtx.sceneRootNode,
    revision: appCtx.sceneRevisionCount,
    curtainKey: appCtx.curtainFrameKey,
    modelRevision: appCtx.modelRevisionCounter,
    records,
  }
  return records
}
function environmentPickMeshVisible(mesh: any): boolean {
  for (let ancestor = mesh; ancestor; ancestor = ancestor.parent)
    if (!ancestor.visible || ancestor.userData?.environmentEffect) return false
  return true
}
function environmentPickMaterialVisible(mesh: any): boolean {
  const materialSource = mesh.material
  if (Array.isArray(materialSource)) {
    for (let materialIndex = 0; materialIndex < materialSource.length; materialIndex++) {
      const material = materialSource[materialIndex]
      if (material && material.visible !== false && material.opacity !== 0) return true
    }
    return false
  }
  return !!materialSource && materialSource.visible !== false && materialSource.opacity !== 0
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
  const { projectedScreenPoint, computeCameraFrameDistance, syncSnapshotCamera } = createSnapshotCameraSync(appCtx, ctx)
  const {
    lightTransitionsByLight,
    controlsRestoreOptions,
    sampleLightTransitions,
    scheduleControlsRestore,
    hasActiveLightTransition,
    resetLightEffectStates,
    applyLightEffects,
  } = createLightTransitionSlice({
    appCtx,
    ctx,
    isEmbedStageMode,
    areLightsEnabled,
    buildLightCacheMap,
    collectLampEntries,
    previewLightCacheCanvasElement,
    ensureLightCache,
    setupSceneShadows,
    scheduleLightPrecompile,
    scheduleStudioRender,
    renderStudioFrame,
    updateShadowState,
    resetFrameSamples,
    restoreLightVisibility,
    restorePreviewAfterFade,
    composeLightGroupKey,
    setFadeOverlay,
    getPreviewFloorMode,
    bindNamedPageHideOnce,
    pageHideBindings,
  })
  const syncViewOffset = () => syncViewOffsetFor(appCtx, ctx, projectedScreenPoint, syncSnapshotCamera)
  const applyOrbitControlSettings = () => applyOrbitControlSettingsTo(appCtx, ctx)
  const { planToWorldForFloor, cameraTargetForFloor, computeCameraTarget, configureOrbitControls } =
    createOrbitControlsSlice({
      appCtx,
      ctx,
      retainedLayerKeySet,
      getPreviewFloorMode,
      computeSceneBounds,
      computeCourtyardBounds,
      planToWorldPoint,
      scheduleControlsRestore,
      areLightsEnabled,
      resetLightEffectStates,
      sampleLightTransitions,
      setupSceneShadows,
      controlsRestoreOptions,
      cameraSettings,
      applyOrbitControlSettings,
      getCameraView,
    })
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
    liveFloorReflections: true,
    reflections(reflectionsSuspended: any, floorActive: any) {
      ctx.shouldSuspendReflections = reflectionsSuspended
      groundReflections.setSuspended?.(
        ctx.previousReflectionEnabled || ctx.isReflectionsSuspended || reflectionsSuspended,
        {
          fade: !ctx.isReflectionsSuspended && !ctx.previousReflectionEnabled,
          fadeIn: !floorActive,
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
      if (appCtx.curtainContactShadowHandled) appCtx.curtainContactShadowHandled = false
      else appCtx.contactShadowController?.invalidate(ctx.invalidationBounds, true)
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
  const { beginViewGesture } = createViewGestureSession(
    appCtx,
    ctx,
    getPreviewFloorMode,
    retainedLayerKeySet,
    computeSceneBounds,
  )
  /** 上一次解析过的窗帘 pose 载荷：同一份 JSON 字符串只解析一次。 */
  const curtainPosePayloadCache: { json: string; entries: any[] } = { json: '', entries: [] }
  const resolveCurtainPoseEntries = (payloadJson: string, structuredEntries?: any[]): any[] => {
    if (Array.isArray(structuredEntries)) {
      curtainPosePayloadCache.json = payloadJson
      curtainPosePayloadCache.entries = structuredEntries
      return structuredEntries
    }
    if (curtainPosePayloadCache.json === payloadJson) return curtainPosePayloadCache.entries
    const parsedEntries = JSON.parse(payloadJson)
    if (!Array.isArray(parsedEntries)) throw new Error('invalid curtain pose payload')
    curtainPosePayloadCache.json = payloadJson
    curtainPosePayloadCache.entries = parsedEntries
    return parsedEntries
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
  /** 跟拍/镜头定位用的环境模型节点与包围盒缓存：按场景版本 + 模型姿态版本失效，避免逐帧遍历整棵场景树与重算包围盒。 */
  const environmentPoseRootCache = new Map<
    string,
    { root: any; sceneRoot: any; sceneRevision: number; modelRevision: number }
  >()
  const environmentPoseBoundsCache = new WeakMap<
    object,
    { revisionKey: string; matrixElements: number[]; result: any }
  >()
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
    setPresentedVisible(presentedVisible: any, _options: any = {}) {
      presentedVisible !== true && startupPresentation.cancelWake()
      appCtx.threeRenderer.domElement.dispatchEvent?.(
        new CustomEvent('hb-i3d-parent-visibility', {
          detail: presentedVisible === true,
        }),
      )
    },
    revealAfterScreensaver() {
      !document.hidden &&
        !appCtx.isDisposed &&
        appCtx.isHighDetailQuality &&
        modelPresentationState.presented &&
        startupPresentation.revealAfterScreensaver()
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
      poseEntries: structuredPoseEntries,
      floorIds: curtainFloorIds = [],
      moving: runStudioRenderLoopIsCurtainMoving,
      hasLocalShadow: curtainHasLocalShadow = null,
    }: any) {
      const hasCurtainKeyChanged = curtainKey !== appCtx.curtainStructureJson,
        curtainMovingNow = appCtx.isCurtainMoving,
        curtainStopped = curtainMovingNow && !runStudioRenderLoopIsCurtainMoving,
        curtainStructureUnchanged = curtainStructure === appCtx.curtainFrameKey
      if (
        hasCurtainKeyChanged ||
        !curtainStructureUnchanged ||
        curtainMovingNow !== runStudioRenderLoopIsCurtainMoving
      ) {
        let changedCurtainEntries: { floorId: string; modelId: string }[] = [],
          parsedCurtainPoses = false
        if (hasCurtainKeyChanged) {
          try {
            const previousPoseEntries = resolveCurtainPoseEntries(appCtx.curtainStructureJson),
              currentPoseEntries = resolveCurtainPoseEntries(curtainKey, structuredPoseEntries),
              previousCurtainPanels = groupCurtainPanels(previousPoseEntries),
              currentCurtainPanels = groupCurtainPanels(currentPoseEntries)
            const changedCurtainPanelKeys: string[] = []
            const panelKeySet = new Set<string>([...previousCurtainPanels.keys(), ...currentCurtainPanels.keys()])
            for (const curtainPanelKey of panelKeySet)
              sameCurtainValue(previousCurtainPanels.get(curtainPanelKey), currentCurtainPanels.get(curtainPanelKey)) ||
                changedCurtainPanelKeys.push(curtainPanelKey)
            changedCurtainPanelKeys.length && groundReflections.changed(changedCurtainPanelKeys)
            const previousPoses = mapCurtainPoses(previousPoseEntries),
              currentPoses = mapCurtainPoses(currentPoseEntries)
            for (const [poseKeyValue, poseEntry] of currentPoses)
              sameCurtainValue(previousPoses.get(poseKeyValue)?.entry, poseEntry.entry) ||
                changedCurtainEntries.push({ floorId: poseEntry.floorId, modelId: poseEntry.modelId })
            for (const [poseKeyValue, poseEntry] of previousPoses)
              currentPoses.has(poseKeyValue) ||
                changedCurtainEntries.push({ floorId: poseEntry.floorId, modelId: poseEntry.modelId })
            parsedCurtainPoses = true
          } catch {
            groundReflections.changed(curtainFloorIds)
          }
        }
        const previousMovingFloors = new Set(appCtx.curtainShadowFloorIds),
          nextMovingFloors = new Set(previousMovingFloors),
          changedCurtainFloorSet = new Set<string>()
        if (hasCurtainKeyChanged) {
          if (parsedCurtainPoses)
            for (const changedEntry of changedCurtainEntries)
              changedEntry.floorId && changedCurtainFloorSet.add(changedEntry.floorId)
          else
            for (const floorIdValue of [...ctx.backgroundBoundaries, ...curtainFloorIds])
              floorIdValue != null && changedCurtainFloorSet.add(String(floorIdValue))
        }
        if (runStudioRenderLoopIsCurtainMoving)
          for (const floorIdValue of changedCurtainFloorSet) nextMovingFloors.add(floorIdValue)
        else nextMovingFloors.clear()
        if (curtainStopped) for (const floorIdValue of previousMovingFloors) changedCurtainFloorSet.add(floorIdValue)
        const everyChangedCurtainHasLocalShadow =
            typeof curtainHasLocalShadow === 'function' &&
            changedCurtainEntries.length > 0 &&
            changedCurtainEntries.every((changedEntry) => curtainHasLocalShadow(changedEntry)),
          skipCurtainContactShadow =
            !!appCtx.contactShadowController &&
            curtainStructureUnchanged &&
            everyChangedCurtainHasLocalShadow &&
            !curtainStopped
        if (appCtx.contactShadowController) {
          if (!skipCurtainContactShadow)
            for (const floorIdValue of changedCurtainFloorSet)
              appCtx.contactShadowController.invalidate(floorIdValue, true, {
                transient: runStudioRenderLoopIsCurtainMoving,
              })
          appCtx.curtainContactShadowHandled = hasCurtainKeyChanged
        }
        appCtx.curtainShadowFloorIds = [...nextMovingFloors]
        curtainStructure !== appCtx.curtainFrameKey &&
          (appCtx.lightPrecompileController?.prepareRoot(appCtx.sceneRootNode),
          appCtx.regionLightController?.invalidate())
        ctx.invalidationBounds = [...new Set([...ctx.backgroundBoundaries, ...curtainFloorIds])]
        ctx.backgroundBoundaries = curtainFloorIds
        ;(hasCurtainKeyChanged || runStudioRenderLoopIsCurtainMoving || curtainStopped) &&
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
      const sceneRoot = appCtx.sceneRootNode
      if (!sceneRoot) return null
      const poseSceneRevision = appCtx.sceneRevisionCount,
        poseModelRevision = appCtx.modelRevisionCounter,
        poseLookupKey = String(environmentPose ?? '') + '\u0000' + String(poseFloorId ?? '')
      let poseCandidateRoot: any = null
      const cachedPoseRoot = environmentPoseRootCache.get(poseLookupKey)
      if (
        cachedPoseRoot &&
        cachedPoseRoot.sceneRoot === sceneRoot &&
        cachedPoseRoot.sceneRevision === poseSceneRevision &&
        cachedPoseRoot.modelRevision === poseModelRevision &&
        cachedPoseRoot.root?.parent
      )
        poseCandidateRoot = cachedPoseRoot.root
      else {
        sceneRoot.traverse((poseCandidateNode: any) => {
          if (
            !poseCandidateRoot &&
            poseCandidateNode.userData?.environmentFloorId === environmentPose &&
            poseCandidateNode.userData?.environmentModelId === poseFloorId
          )
            poseCandidateRoot = poseCandidateNode
        })
        if (poseCandidateRoot) {
          if (environmentPoseRootCache.size >= 64 && !environmentPoseRootCache.has(poseLookupKey)) {
            const oldestPoseKey = environmentPoseRootCache.keys().next().value
            oldestPoseKey !== undefined && environmentPoseRootCache.delete(oldestPoseKey)
          }
          environmentPoseRootCache.set(poseLookupKey, {
            root: poseCandidateRoot,
            sceneRoot,
            sceneRevision: poseSceneRevision,
            modelRevision: poseModelRevision,
          })
        } else environmentPoseRootCache.delete(poseLookupKey)
      }
      if (!poseCandidateRoot) return null
      const poseRoot = poseCandidateRoot.userData?.vacuumMobileRoot || poseCandidateRoot
      poseRoot.updateWorldMatrix(true, false)
      const poseMatrixWorld = poseRoot.matrixWorld,
        poseMatrixElements = poseMatrixWorld?.elements
      const poseRevisionKey =
        poseSceneRevision +
        ':' +
        poseModelRevision +
        ':' +
        appCtx.vacuumMoveCount +
        ':' +
        appCtx.lockMoveCount +
        ':' +
        appCtx.curtainFrameKey +
        ':' +
        (poseRoot.userData?.environmentOutlineRevision ?? '') +
        ':' +
        (poseRoot.position?.version ?? 0) +
        ':' +
        (poseRoot.quaternion?.version ?? 0) +
        ':' +
        (poseRoot.scale?.version ?? 0)
      const cachedPoseBounds = environmentPoseBoundsCache.get(poseRoot)
      let isPoseCached = !!cachedPoseBounds && cachedPoseBounds.revisionKey === poseRevisionKey
      if (isPoseCached && poseMatrixElements) {
        const cachedMatrixElements = cachedPoseBounds!.matrixElements
        if (cachedMatrixElements.length !== poseMatrixElements.length) isPoseCached = false
        else
          for (let matrixIndex = 0; matrixIndex < poseMatrixElements.length; matrixIndex++)
            if (cachedMatrixElements[matrixIndex] !== poseMatrixElements[matrixIndex]) {
              isPoseCached = false
              break
            }
      }
      if (isPoseCached) return cachedPoseBounds!.result
      poseRoot.updateWorldMatrix(false, true)
      const poseBoundsBox = new THREE.Box3(),
        poseResultBox = new THREE.Box3()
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
      })
      const poseResult = poseBoundsBox.isEmpty()
        ? null
        : {
            center: poseBoundsBox.getCenter(new THREE.Vector3()).toArray(),
            size: poseBoundsBox.getSize(new THREE.Vector3()).toArray(),
            forward: new THREE.Vector3(0, 0, 1).transformDirection(poseRoot.matrixWorld).toArray(),
          }
      environmentPoseBoundsCache.set(poseRoot, {
        revisionKey: poseRevisionKey,
        matrixElements: poseMatrixElements ? Array.from(poseMatrixElements as ArrayLike<number>) : [],
        result: poseResult,
      })
      return poseResult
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
      const usedModelKeySet = new Set(
          pickFloorEntries.map((usedModelEntry) =>
            environmentPickModelKey(usedModelEntry.floorId, usedModelEntry.modelId),
          ),
        ),
        visitedModelKeySet = new Set<string>(),
        recordByMesh = new Map<any, EnvironmentPickMeshRecord>(),
        objectsByMesh = new Map<any, any[]>()
      appCtx.sceneRootNode.updateWorldMatrix(true, true)
      appCtx.threeCamera.updateMatrixWorld()
      const pickableRecords: EnvironmentPickMeshRecord[] = []
      for (const pickRecord of collectEnvironmentPickMeshRecords(appCtx)) {
        if (!usedModelKeySet.has(pickRecord.key)) continue
        if (!environmentPickMeshVisible(pickRecord.mesh)) continue
        if (!environmentPickMaterialVisible(pickRecord.mesh)) continue
        pickableRecords.push(pickRecord)
        recordByMesh.set(pickRecord.mesh, pickRecord)
        pickRecord.curtainPanel && visitedModelKeySet.add(pickRecord.key)
      }
      for (const filterRecord of pickableRecords) {
        if (visitedModelKeySet.has(filterRecord.key) && !filterRecord.curtainPanel) continue
        const floorId = filterRecord.entry.floorId
        let raycastTargets = objectsByMesh.get(floorId)
        raycastTargets || objectsByMesh.set(floorId, (raycastTargets = []))
        raycastTargets.push(filterRecord.mesh)
      }
      const clampedSpreadRadius = Math.max(0, Math.min(12, pickSpreadRadius)),
        sampleCount = clampedSpreadRadius ? 9 : 1
      for (let sampleIndex = 0; sampleIndex < sampleCount; sampleIndex++) {
        let sampleOffsetX = 0,
          sampleOffsetY = 0
        if (sampleIndex === 1) sampleOffsetX = clampedSpreadRadius
        else if (sampleIndex === 2) sampleOffsetX = -clampedSpreadRadius
        else if (sampleIndex === 3) sampleOffsetY = clampedSpreadRadius
        else if (sampleIndex === 4) sampleOffsetY = -clampedSpreadRadius
        else if (sampleIndex >= 5) {
          const diagonalOffset = clampedSpreadRadius * 0.7
          sampleOffsetX = sampleIndex === 5 || sampleIndex === 7 ? diagonalOffset : -diagonalOffset
          sampleOffsetY = sampleIndex === 5 || sampleIndex === 6 ? diagonalOffset : -diagonalOffset
        }
        environmentPickNdc.set(
          ((pointerClientX + sampleOffsetX - canvasClientRect.left) / canvasClientRect.width) * 2 - 1,
          1 - ((pointerClientY + sampleOffsetY - canvasClientRect.top) / canvasClientRect.height) * 2,
        )
        let nearestHit: any = null
        for (const [raycastObject, raycastTargets] of objectsByMesh) {
          appCtx.overviewStackController
            ? appCtx.overviewStackController.rayForFloor(raycastObject, environmentPickNdc, environmentPickRaycaster)
            : environmentPickRaycaster.setFromCamera(environmentPickNdc, appCtx.threeCamera)
          for (const rayIntersection of environmentPickRaycaster.intersectObjects(raycastTargets, false)) {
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
        if (nearestHit) return recordByMesh.get(nearestHit.object)?.entry ?? null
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
    refreshDeviceContactShadow(floorIds: any = null, { localHandoff = false }: { localHandoff?: boolean } = {}) {
      const targetFloorIds =
        floorIds == null
          ? null
          : new Set<string>(
              (Array.isArray(floorIds) ? floorIds : [floorIds]).filter((floorId: any) => floorId != null).map(String),
            )
      let transient = false
      appCtx.sceneRootNode?.traverse((node: any) => {
        if (transient || !(node.userData?.vehiclePresenceMoving || node.userData?.movingGroundShadow)) return
        let cursor = node
        while (cursor && cursor.userData?.regionFloorId === undefined && cursor.userData?.floorId === undefined)
          cursor = cursor.parent
        const nodeFloorId = String(cursor?.userData?.regionFloorId ?? cursor?.userData?.floorId ?? 'default')
        if (!targetFloorIds || targetFloorIds.has(nodeFloorId)) transient = true
      })
      appCtx.contactShadowController?.invalidate?.(floorIds, true, {
        transient,
        refreshPose: true,
        localHandoff,
      })
    },
    afterDeviceContactShadow(floorId: any, callback: () => void, options?: { entering?: boolean }) {
      return appCtx.contactShadowController?.afterCapture?.(floorId, callback, options)
    },
    groundAtWorld(floorId: any, worldX: number, worldZ: number) {
      const layoutRecord = appCtx.floorGroundLayout
      if (!layoutRecord || String(layoutRecord.floorId) !== String(floorId) || !layoutRecord.levels) return 0
      const planPointX = worldX * layoutRecord.ppm + layoutRecord.origin.x,
        planPointY = worldZ * layoutRecord.ppm + layoutRecord.origin.y
      return layoutRecord.levels.at?.(planPointX, planPointY, 0) ?? 0
    },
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
