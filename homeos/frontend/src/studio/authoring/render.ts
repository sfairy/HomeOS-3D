import { StudioAppRuntime } from './app-runtime/contract'
import * as THREE from '/static/vendor/three/0.187.0/three.module.min.js'
import { adaptiveDeviceLightBudget, adaptiveLightRenderCost, assessAdaptiveRenderFrames, clamp } from './plan/geometry'
import { syncControlValue } from './editor-ui/controls'
import { DEFAULT_BASE_LIGHTING, finite, normalizeBaseLighting } from './loaders/normalization'
import { SceneRefreshOptions } from './app-types'
import type {
  CameraInteractionOptions,
  CameraModeOptions,
  CameraSnapshotOptions,
  CameraViewChangeOptions,
  LightEffectOptions,
} from './app-types'
import {
  CAMERA_ZOOM_MAX,
  MAX_CAMERA_POLAR_ANGLE,
  ORBIT_MAX_ZOOM,
  ORBIT_MIN_ZOOM,
  clampCameraFocalLength,
  clampCameraZoom,
  constrainCameraPose as constrainCameraPoseImpl,
  constrainCameraPosition,
} from './scene/camera-constraints'
import { OrbitControls } from '/static/vendor/three/0.187.0/OrbitControls.js'
import { createStudioOrbitControls } from './app-resources'
import { forceWebGLContextLoss } from '../shared/util/webgl-dispose'
import { normalizeActiveExportPresetSlot } from './export/presets'
import { isPerformanceDiagnostics as hasPerformanceDiagnosticsFlag, urlFlag } from './render-kit/url-flags'
import {
  STUDIO_COMPAT_CAPTURES_PER_SYNC,
  STUDIO_COMPAT_NOTICE,
  bindStudioCompatChange,
  invalidateStudioCompatDecisionCache,
  isStudioCompatMode,
  recordStudioGpuIncident,
  studioCompatModeSource,
} from './gpu-compat'
import {
  configureCappedGroundReflection,
  createMotionIdleQualityApplier,
  createSceneTextureAnisotropySync,
  createShadowCasterMuter,
} from './render-kit/idle-quality'
import {
  EDITOR_CONTACT_SHADOW_CAPTURES_PER_SYNC,
  idleRenderPixelRatio,
  interactionResourcePolicy,
  resolveSunShadowMapSize,
} from './app-resources'
import type { StudioAppContext } from './app-context'
import { trimRetainedFloors as trimRetainedFloorsImpl } from './scene/floor/cache-budget'
import { normalizeSceneStyle } from '@/studio/shared/scene-styles'
import { sceneModelOrigin } from './plan/courtyard-geometry'
import { createInteractionBatches } from './app-resources'
import { stageStartup } from './stage-startup'
import { createStartupPresentation } from './scene/startup-presentation'
import { createGroundReflections, createReflectionDetail, createReflectionPasses } from './reflection/reflection'
import { createOverviewDetail } from './scene/overview/detail'
import { createOverviewStack, overviewFloorId as overviewFloorIdOf } from './scene/overview/stack'
import { createFloorTransition } from './scene/floor/transition'
import { createMotionPresentation } from './scene/motion-presentation'
import {
  hasPendingVisibleShaderWarmup,
  precompileShaderPrograms,
  visiblePrecompileBudgetMs,
  whenVisibleShaderWarmupSettled,
} from './scene/shader-precompile'
import { transformSceneCamera } from '@/studio/bridge/scene/camera-frame'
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
import { lightBrightnessResponse } from './lights/app-light-data'
import { syncStripFixture } from './lights/strip-light'
import { lampItemTypeSet } from './items/item-catalog'
import { composeItemKey } from './editor-ui/naming'
import { normalizeStudioDocument } from './scene/payload/document-payload'
import { mergeFloors } from './store'
import { createStudioRenderContext } from './app-resources'
import { computeDownlightRange } from './scene-geometry'
import { inspectShadowReceiverTrial } from './shadow-receiver-trial'
import { sha256, stableCacheJSON } from '@/studio/bridge/scene/render-cache'
import { createEffectCache } from './app-resources'
import { createPreviewResourceHandoff } from './app-resources'
import { createContextResourceTracker } from './app-resources'
import { createRenderInfoSnapshot, syncRenderInfoDataset } from './render-kit/render-info'
import { countRendererStats } from '@/kernel/perf/render-counters'
import { createMotionBuffer } from './scene/motion-buffer'
import { createBackgroundCache } from './scene/background-cache'
import { installLightingShaderFailsafe, restoreLightingShaderChecksIfReady } from './lights/lighting'
import type { LightingShaderFailsafe } from './lights/lighting'
import { probeWebglAvailability, webglUnavailableMessage } from '@/kernel/perf/webgl-availability'
import type { WebglAvailability } from '@/kernel/perf/webgl-availability'
import { createWeatherAtmosphereController, installWeatherHostMessages } from './lights/weather-atmosphere'
import { createSpotShadowAtlasController } from './scene/shadow'
import { createRegionLightController } from './plan/region-lights'
import { createContactShadowController } from './plan/contact-shadow-controller'
import { disposeStudioFonts } from './boot/studio-boot'
import { releaseMetalEnvironmentTextures } from './materials/metal-environment'
import { materialThemeController, releaseMaterialThemeTextures } from './materials/material-theme'
import { fetchMaterialTheme } from './materials/material-theme-source'
import { releaseSurfaceDetailTextures, releaseSurfaceStyleTextures } from './materials/surface'
import { disposeOverlapAndPreview } from './editor-ui/overlap-and-preview'
import { cacheObjectTransforms } from '@/studio/bridge/scene/matrix-cache'
import { createViewGestureLimit, isViewGestureRaycastHit } from './scene/view-gesture'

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
} from './render-kit/camera-view'

export async function saveCameraView(runtime: StudioAppRuntime) {
  if (!runtime.appCtx.threeCamera || !runtime.appCtx.orbitControls) return
  const cameraViewLabel = runtime.getPreviewFloorMode() === 'all' ? '总览视角' : '当前层视角'
  runtime.appCtx.pendingRuntimeSettings || runtime.deselectAll()
  const target = runtime.appCtx.orbitControls.target
  if (
    (runtime.storeFixedCameraView({
      mode: runtime.appCtx.threeCamera.isPerspectiveCamera ? 'perspective' : 'orthographic',
      view: runtime.getCameraView(),
      topRotation: runtime.getCameraTopRotation(),
      position: {
        x: runtime.appCtx.threeCamera.position.x,
        y: runtime.appCtx.threeCamera.position.y,
        z: runtime.appCtx.threeCamera.position.z,
      },
      target: {
        x: target.x,
        y: target.y,
        z: target.z,
      },
      visibleHeight: runtime.computeVisibleHeight(runtime.appCtx.threeCamera, target),
      // frameSize 与 zoom 分开存：前者是视锥短边（与 zoom 无关），后者是取景倍率。只存「有效高」会让恢复端在 zoom≠1 时差一个 zoom 倍，且与后端/预设的区间对不上。
      frameSize: runtime.computeFrameSize(runtime.appCtx.threeCamera, target),
      zoom: clampCameraZoom(runtime.appCtx.threeCamera.zoom),
      fov: runtime.appCtx.threeCamera.isPerspectiveCamera ? runtime.appCtx.threeCamera.fov : 36,
      focalLength: runtime.appCtx.threeCamera.isPerspectiveCamera ? runtime.getCameraFocalLength() : null,
    }),
    runtime.refreshFloorControls(),
    runtime.appCtx.pendingRuntimeSettings)
  ) {
    ;(runtime.exportStatusElement.textContent = cameraViewLabel + '已保存'),
      await runtime.flushAutosave(),
      runtime.showToast(cameraViewLabel + '已保存。')
    return
  }
  runtime.markDocumentDirty(),
    window.clearTimeout(runtime.appCtx.autosaveTimeoutId),
    (runtime.appCtx.autosaveTimeoutId = null),
    await runtime.flushAutosave(),
    runtime.showToast(
      runtime.appCtx.localSaveRevision === runtime.appCtx.remoteSaveRevision
        ? cameraViewLabel + '已保存。'
        : cameraViewLabel + '已记录，正在保存…',
    )
}

export function applyCameraSnapshot(runtime: StudioAppRuntime, snapshotOptions: CameraSnapshotOptions = {}) {
  const capturedView = runtime.captureCameraView()
  if (!capturedView || !runtime.appCtx.threeCamera || !runtime.appCtx.orbitControls) return
  const hasModeChanged = capturedView.mode !== runtime.getCameraMode(),
    hasViewChanged = capturedView.view !== runtime.getCameraView(),
    hasRotationChanged = capturedView.topRotation !== runtime.getCameraTopRotation(),
    hasFocalLengthChanged =
      capturedView.focalLength !== null && Math.abs(capturedView.focalLength - runtime.getCameraFocalLength()) > 1e-8,
    shouldRecordChange = snapshotOptions.recordChange !== false
  ;(hasModeChanged || hasViewChanged || hasRotationChanged || hasFocalLengthChanged) &&
    shouldRecordChange &&
    runtime.deselectAll()
  const cameraSettingsSnapshot = runtime.cameraSettings()
  // cameraMode 由 `setCameraMode` 写（唯一真源），这里只落另外三项。
  ;(cameraSettingsSnapshot.cameraView = capturedView.view),
    (cameraSettingsSnapshot.cameraTopRotation = capturedView.topRotation),
    capturedView.focalLength !== null && (cameraSettingsSnapshot.cameraFocalLength = capturedView.focalLength),
    runtime.setCameraMode(capturedView.mode, {
      preserveView: false,
    })
  const snapshotTargetVector = new THREE.Vector3(capturedView.target.x, capturedView.target.y, capturedView.target.z)
  // zoom 也要跟着快照还原：只恢复 frameSize 会让「放大到 3 倍」在重开后回到 1 倍。
  const snapshotZoom = clampCameraZoom(capturedView.zoom)
  runtime.appCtx.threeCamera.position.set(capturedView.position.x, capturedView.position.y, capturedView.position.z),
    runtime.appCtx.threeCamera.up.copy(
      capturedView.view === 'top' ? runtime.buildCameraUpVector(capturedView.topRotation) : new THREE.Vector3(0, 1, 0),
    ),
    (runtime.appCtx.threeCamera.userData.viewportAspect ||= Math.max(
      runtime.selectElement('#preview-3d').clientWidth / Math.max(runtime.selectElement('#preview-3d').clientHeight, 1),
      0.1,
    ))
  const preservedFrameSize = runtime.resolveFrameSize(
    capturedView,
    runtime.appCtx.threeCamera.userData.viewportAspect,
    snapshotZoom,
  )
  if (
    ((runtime.appCtx.threeCamera.userData.frameSize = preservedFrameSize),
    (runtime.appCtx.threeCamera.userData.cameraView = capturedView.view),
    (runtime.appCtx.threeCamera.userData.topRotation = capturedView.topRotation),
    (runtime.appCtx.threeCamera.zoom = snapshotZoom),
    runtime.appCtx.threeCamera.isPerspectiveCamera
      ? ((runtime.appCtx.threeCamera.aspect = runtime.appCtx.threeCamera.userData.viewportAspect),
        capturedView.focalLength !== null
          ? runtime.applyCameraFocalLength(runtime.appCtx.threeCamera, capturedView.focalLength)
          : ((runtime.appCtx.threeCamera.fov = capturedView.fov),
            runtime.appCtx.threeCamera.updateProjectionMatrix(),
            (cameraSettingsSnapshot.cameraFocalLength = clampCameraFocalLength(
              runtime.appCtx.threeCamera.getFocalLength(),
            ))))
      : runtime.applyOrthoFrame(
          preservedFrameSize,
          runtime.appCtx.threeCamera.userData.viewportAspect,
          runtime.appCtx.threeCamera,
        ),
    runtime.updateCameraPlanes(runtime.appCtx.threeCamera, snapshotTargetVector),
    runtime.appCtx.threeCamera.lookAt(snapshotTargetVector),
    runtime.appCtx.threeCamera.updateProjectionMatrix(),
    runtime.appCtx.orbitControls.target.copy(snapshotTargetVector),
    runtime.requestStudioRender(),
    runtime.appCtx.orbitControls.update(),
    runtime.syncCameraModeControls(capturedView.mode),
    runtime.syncCameraViewControls(capturedView.view),
    (hasModeChanged || hasViewChanged || hasRotationChanged || hasFocalLengthChanged) &&
      shouldRecordChange &&
      runtime.markDocumentDirty(),
    !snapshotOptions.silent)
  ) {
    const restoredViewLabel = runtime.getPreviewFloorMode() === 'all' ? '总览视角' : '当前层视角'
    runtime.showToast('已恢复上次保存的' + restoredViewLabel + '。')
  }
}

export function setCameraView(
  runtime: StudioAppRuntime,
  requestedCameraView: any,
  viewChangeOptions: CameraViewChangeOptions = {},
) {
  const cameraViewName = requestedCameraView === 'top' ? 'top' : 'free',
    cameraTopRotation = runtime.getCameraTopRotation()
  if ((runtime.syncCameraViewControls(cameraViewName), !runtime.appCtx.threeCamera || !runtime.appCtx.orbitControls))
    return
  if (
    runtime.appCtx.threeCamera.userData.cameraView === cameraViewName &&
    (cameraViewName !== 'top' || runtime.appCtx.threeCamera.userData.topRotation === cameraTopRotation) &&
    viewChangeOptions.force !== true
  ) {
    runtime.requestStudioRender()
    return
  }
  if (cameraViewName === 'free') {
    runtime.updateCameraView({
      view: 'free',
    })
    return
  }
  const clone = runtime.appCtx.orbitControls.target.clone(),
    frameVisibleHeight = runtime.computeVisibleHeight(runtime.appCtx.threeCamera, clone),
    computedFrameSize = runtime.computeFrameSize(runtime.appCtx.threeCamera, clone),
    cameraTopDistance = Math.max(runtime.appCtx.threeCamera.position.distanceTo(clone), 8)
  if (
    (runtime.appCtx.threeCamera.up.copy(runtime.buildCameraUpVector(cameraTopRotation)),
    runtime.appCtx.threeCamera.isPerspectiveCamera)
  ) {
    runtime.applyCameraFocalLength()
    const effectiveFovRadians = THREE.MathUtils.degToRad(runtime.appCtx.threeCamera.getEffectiveFOV()),
      cameraFreeDistance = Math.max(frameVisibleHeight / (2 * Math.tan(effectiveFovRadians / 2)), 8)
    runtime.appCtx.threeCamera.position.set(clone.x, clone.y + cameraFreeDistance, clone.z)
  } else
    runtime.applyOrthoFrame(
      computedFrameSize,
      runtime.appCtx.threeCamera.userData.viewportAspect || 1,
      runtime.appCtx.threeCamera,
    ),
      runtime.appCtx.threeCamera.position.set(clone.x, clone.y + cameraTopDistance, clone.z)
  ;(runtime.appCtx.threeCamera.userData.frameSize = computedFrameSize),
    (runtime.appCtx.threeCamera.userData.cameraView = 'top'),
    (runtime.appCtx.threeCamera.userData.topRotation = cameraTopRotation),
    runtime.updateCameraPlanes(runtime.appCtx.threeCamera, clone),
    runtime.appCtx.threeCamera.lookAt(clone),
    runtime.appCtx.threeCamera.updateProjectionMatrix(),
    runtime.appCtx.orbitControls.target.copy(clone),
    runtime.requestStudioRender(),
    runtime.appCtx.orbitControls.update()
}

export function setCameraMode(
  runtime: StudioAppRuntime,
  requestedCameraMode: any,
  modeChangeOptions: CameraModeOptions = {},
) {
  const cameraModeValue = requestedCameraMode === 'perspective' ? 'perspective' : 'orthographic'
  // 投影的唯一写入口：其余地方只读 `getCameraMode()`。少了这次回写，相机会切、UI 会翻，但 settings 仍停在旧值 —— 随后切楼层 / 恢复视角会按旧值重建，看起来像「自己变回去了」。
  const modeSettings = runtime.cameraSettings()
  modeSettings && (modeSettings.cameraMode = cameraModeValue)
  if ((runtime.syncCameraModeControls(cameraModeValue), !runtime.appCtx.threeRenderer)) return
  if ((cameraModeValue === 'perspective') == !!runtime.appCtx.threeCamera?.isPerspectiveCamera) {
    // 幂等分支也要同步控件：调用方可能是「设置变了、相机已经同型」（草稿加载、导出往返），此时焦段控件的可用性仍要跟着投影刷新。
    runtime.syncCameraModeControls(cameraModeValue), runtime.applyCameraFocalLength(), runtime.requestStudioRender()
    return
  }
  const shouldPreserveView = modeChangeOptions.preserveView !== false,
    previousCamera = runtime.appCtx.threeCamera,
    previousCameraTarget = runtime.appCtx.orbitControls?.target.clone() || new THREE.Vector3(0, 0.6, 0),
    sub = previousCamera
      ? previousCamera.position.clone().sub(previousCameraTarget)
      : new THREE.Vector3(1.12, 1.42, 1.2),
    defaultCameraDistance = Math.max(sub.length(), 2),
    normalize = sub.lengthSq() > 1e-8 ? sub.normalize() : new THREE.Vector3(1.12, 1.42, 1.2).normalize(),
    newCameraAspect =
      previousCamera?.userData.viewportAspect ||
      Math.max(
        runtime.selectElement('#preview-3d').clientWidth /
          Math.max(runtime.selectElement('#preview-3d').clientHeight, 1),
        0.1,
      ),
    previousVisibleHeight =
      shouldPreserveView && previousCamera
        ? runtime.computeVisibleHeight(previousCamera, previousCameraTarget)
        : previousCamera?.userData.frameSize || 10,
    adjustedFrameSize =
      shouldPreserveView && previousCamera
        ? runtime.adjustFrameSize(previousVisibleHeight, newCameraAspect)
        : previousCamera?.userData.frameSize || 10
  if ((runtime.appCtx.orbitControls?.dispose(), cameraModeValue === 'perspective')) {
    ;(runtime.appCtx.threeCamera = new THREE.PerspectiveCamera(36, newCameraAspect, 0.02, 200)),
      runtime.applyCameraFocalLength(runtime.appCtx.threeCamera)
    const computedCameraDistance =
        previousVisibleHeight /
        (2 * Math.tan(THREE.MathUtils.degToRad(runtime.appCtx.threeCamera.getEffectiveFOV()) / 2)),
      cameraPlacementDistance = shouldPreserveView ? computedCameraDistance : defaultCameraDistance
    runtime.appCtx.threeCamera.position
      .copy(previousCameraTarget)
      .addScaledVector(normalize, Math.max(cameraPlacementDistance, 2))
  } else
    (runtime.appCtx.threeCamera = new THREE.OrthographicCamera(-5, 5, 5, -5, 0.02, 200)),
      runtime.appCtx.threeCamera.position.copy(previousCameraTarget).addScaledVector(normalize, defaultCameraDistance),
      runtime.applyOrthoFrame(adjustedFrameSize, newCameraAspect, runtime.appCtx.threeCamera)
  runtime.appCtx.threeCamera.layers.enable(runtime.lampsLayerIndex),
    (runtime.appCtx.threeCamera.userData.viewportAspect = newCameraAspect),
    (runtime.appCtx.threeCamera.userData.frameSize = adjustedFrameSize),
    (runtime.appCtx.threeCamera.userData.cameraView = previousCamera?.userData.cameraView || 'free'),
    (runtime.appCtx.threeCamera.userData.topRotation = previousCamera?.userData.topRotation || 0),
    runtime.appCtx.threeCamera.up.copy(previousCamera?.up || new THREE.Vector3(0, 1, 0)),
    runtime.updateCameraPlanes(runtime.appCtx.threeCamera, previousCameraTarget),
    runtime.appCtx.threeCamera.lookAt(previousCameraTarget),
    runtime.appCtx.threeCamera.updateProjectionMatrix(),
    (runtime.appCtx.orbitControls = runtime.createOrbitControls(runtime.appCtx.threeCamera)),
    runtime.appCtx.orbitControls.target.copy(previousCameraTarget),
    // 新建的 controls 带的是默认 zoom 区间（0.35..6）：相机当前 zoom 落在区间外时一滚轮就会被拽回边界。与 `buildCameraPose` 同口径，只把区间撑到包含当前值，不放宽默认范围本身。
    (runtime.appCtx.orbitControls.minZoom = Math.min(
      runtime.appCtx.orbitControls.minZoom,
      runtime.appCtx.threeCamera.zoom,
    )),
    (runtime.appCtx.orbitControls.maxZoom = Math.max(
      runtime.appCtx.orbitControls.maxZoom,
      runtime.appCtx.threeCamera.zoom,
    )),
    runtime.requestStudioRender(),
    (runtime.isEmbeddedStage && modeChangeOptions.deferControlUpdate === true) || runtime.appCtx.orbitControls.update()
}

export function applyCameraState(
  runtime: StudioAppRuntime,
  cameraStateSnapshot: any,
  stateViewportAspect = cameraStateSnapshot?.viewportAspect || 1,
) {
  // 归一化后的快照是普通对象（{x,y,z}）。three 的 `lookAt()` 只认 Vector3，传普通对象会写出 NaN 四元数（后续 orbitControls.update 才会修回来），这里先转一次。
  const stateTargetValue = cameraStateSnapshot?.target
  const stateTarget =
    stateTargetValue?.isVector3 === true
      ? stateTargetValue
      : Array.isArray(stateTargetValue)
        ? new THREE.Vector3().fromArray(stateTargetValue)
        : new THREE.Vector3().copy(stateTargetValue || { x: 0, y: 0, z: 0 })
  const stateZoom = clampCameraZoom(cameraStateSnapshot?.zoom)
  const stateFocalLength =
    cameraStateSnapshot?.focalLength === null || cameraStateSnapshot?.focalLength === undefined
      ? null
      : clampCameraFocalLength(cameraStateSnapshot.focalLength)
  const stateSettings = runtime.cameraSettings()
  !cameraStateSnapshot ||
    !runtime.appCtx.threeRenderer ||
    (runtime.setCameraMode(cameraStateSnapshot.mode, {
      preserveView: false,
    }),
    // 投影切换会写 settings，但 view / topRotation / 焦段只在下面按快照落一次，漏掉任何一项都会让「设置 vs 相机」再次分叉（总览 ↔ 楼层就是这条路径）。
    stateSettings && (stateSettings.cameraView = cameraStateSnapshot.cameraView === 'top' ? 'top' : 'free'),
    stateSettings &&
      (stateSettings.cameraTopRotation =
        (((Math.round(finite(cameraStateSnapshot.topRotation, 0) / 90) * 90) % 360) + 360) % 360),
    stateSettings && stateFocalLength !== null && (stateSettings.cameraFocalLength = stateFocalLength),
    runtime.appCtx.threeCamera.position.copy(cameraStateSnapshot.position),
    runtime.appCtx.threeCamera.up.copy(cameraStateSnapshot.up),
    (runtime.appCtx.threeCamera.zoom = stateZoom),
    (runtime.appCtx.threeCamera.near = cameraStateSnapshot.near),
    (runtime.appCtx.threeCamera.far = cameraStateSnapshot.far),
    (runtime.appCtx.threeCamera.userData.frameSize = runtime.resolveFrameSize(
      cameraStateSnapshot,
      stateViewportAspect,
      stateZoom,
    )),
    (runtime.appCtx.threeCamera.userData.viewportAspect = stateViewportAspect),
    (runtime.appCtx.threeCamera.userData.cameraView = cameraStateSnapshot.cameraView || runtime.getCameraView()),
    (runtime.appCtx.threeCamera.userData.topRotation = cameraStateSnapshot.topRotation || 0),
    runtime.appCtx.threeCamera.isPerspectiveCamera
      ? ((runtime.appCtx.threeCamera.fov = cameraStateSnapshot.fov),
        (runtime.appCtx.threeCamera.aspect = stateViewportAspect),
        stateFocalLength !== null && runtime.applyCameraFocalLength(runtime.appCtx.threeCamera, stateFocalLength))
      : runtime.applyOrthoFrame(
          runtime.appCtx.threeCamera.userData.frameSize,
          stateViewportAspect,
          runtime.appCtx.threeCamera,
        ),
    runtime.appCtx.threeCamera.lookAt(stateTarget),
    runtime.appCtx.threeCamera.updateProjectionMatrix(),
    runtime.appCtx.orbitControls.target.copy(stateTarget),
    runtime.requestStudioRender(),
    runtime.appCtx.orbitControls.update())
}

export function handleOrbitStart(runtime: StudioAppRuntime) {
  const hasShadowPreparePending = runtime.appCtx.rendererRestoreTimeoutId !== null
  window.clearTimeout(runtime.appCtx.rendererRestoreTimeoutId),
    (runtime.appCtx.rendererRestoreTimeoutId = null),
    (runtime.appCtx.isRenderSuppressed = true),
    (runtime.appCtx.isAdaptiveRenderPaused = hasShadowPreparePending || runtime.appCtx.isShadowFrozen),
    (runtime.appCtx.frameDurationSamples = []),
    (runtime.appCtx.samplingWindowStartMs = 0),
    runtime.requestStudioRender()
}

export function handleOrbitChange(runtime: StudioAppRuntime) {
  runtime.appCtx.isAdaptiveRenderPaused ||
    ((runtime.appCtx.isAdaptiveRenderPaused = true),
    runtime.requestStudioRender(),
    runtime.updateShadowState(true, {
      preserveLightCache: true,
    }))
}

export function handleOrbitEnd(runtime: StudioAppRuntime) {
  const adaptiveRenderPausedNow = runtime.appCtx.isAdaptiveRenderPaused
  if (
    (runtime.resetFrameSamples(),
    (runtime.appCtx.isRenderSuppressed = false),
    runtime.handleInteractionEnded(),
    (runtime.appCtx.isAdaptiveRenderPaused = false),
    (runtime.appCtx.samplingWindowStartMs = 0),
    runtime.requestStudioRender(),
    window.clearTimeout(runtime.appCtx.rendererRestoreTimeoutId),
    !adaptiveRenderPausedNow)
  ) {
    runtime.appCtx.pendingRuntimeSettings && !runtime.appCtx.isInteractionLocked && runtime.syncExportControls()
    return
  }
  // 立即恢复全质量像素比，避免拖转结束后再糊 140ms。
  ;(runtime.appCtx.rendererRestoreTimeoutId = null),
    runtime.updateShadowState(false, {
      preserveLightCache: true,
    }),
    runtime.appCtx.pendingRuntimeSettings && !runtime.appCtx.isInteractionLocked && runtime.syncExportControls()
}

export function createOrbitControls(runtime: StudioAppRuntime, orbitCamera: any) {
  const orbitControlsHandle = createStudioOrbitControls(
    OrbitControls,
    orbitCamera,
    runtime.appCtx.threeRenderer.domElement,
    {
      touchDragThreshold: runtime.isEmbeddedStage ? 8 : 0,
      rotateSmoothing: 8,
      rotateSmoothingThreshold: 0.000001,
    },
  )
  ;(orbitControlsHandle.enableDamping = true),
    (orbitControlsHandle.dampingFactor = 0.22),
    (orbitControlsHandle.minDistance = 2),
    (orbitControlsHandle.maxDistance = 100),
    (orbitControlsHandle.minZoom = ORBIT_MIN_ZOOM),
    (orbitControlsHandle.maxZoom = ORBIT_MAX_ZOOM),
    (orbitControlsHandle.maxPolarAngle = MAX_CAMERA_POLAR_ANGLE),
    orbitControlsHandle.target.set(0, 0.6, 0)
  const bind = orbitControlsHandle.update.bind(orbitControlsHandle)
  return (
    (orbitControlsHandle.update = (deltaSeconds: any) => {
      orbitControlsHandle._quat.identity(),
        orbitControlsHandle._quatInverse.identity(),
        runtime.getCameraView() !== 'top' &&
          (!runtime.isEmbeddedStage ||
            orbitControlsHandle._sphericalDelta.theta ||
            orbitControlsHandle._sphericalDelta.phi) &&
          orbitCamera.up.set(0, 1, 0),
        (orbitControlsHandle.maxPolarAngle = Math.min(orbitControlsHandle.maxPolarAngle, MAX_CAMERA_POLAR_ANGLE)),
        (orbitControlsHandle.minPolarAngle = Math.min(
          orbitControlsHandle.minPolarAngle,
          orbitControlsHandle.maxPolarAngle,
        ))
      const boundOrbitDelta = bind(deltaSeconds),
        polarAngle = orbitControlsHandle.getPolarAngle()
      return (
        ((polarAngle >= orbitControlsHandle.maxPolarAngle - 1e-8 && orbitControlsHandle._sphericalDelta.phi > 0) ||
          (polarAngle <= orbitControlsHandle.minPolarAngle + 0.000001 &&
            orbitControlsHandle._sphericalDelta.phi < 0)) &&
          (orbitControlsHandle._sphericalDelta.phi = 0),
        constrainCameraPosition(orbitCamera.position, orbitControlsHandle.target)
          ? (orbitControlsHandle._sphericalDelta.phi > 0 && (orbitControlsHandle._sphericalDelta.phi = 0),
            orbitCamera.lookAt(orbitControlsHandle.target),
            orbitCamera.updateMatrixWorld(),
            orbitControlsHandle.dispatchEvent({
              type: 'change',
            }),
            true)
          : boundOrbitDelta
      )
    }),
    orbitControlsHandle.addEventListener('start', runtime.handleOrbitStart),
    orbitControlsHandle.addEventListener('change', () => {
      runtime.updateCameraPlanes(orbitCamera, orbitControlsHandle.target),
        runtime.appCtx.isRenderSuppressed
          ? (runtime.handleOrbitChange(),
            runtime.refreshSceneRender({
              preserveLightCache: true,
            }))
          : runtime.refreshSceneRender()
    }),
    orbitControlsHandle.addEventListener('change', () => {
      if (!runtime.appCtx.pendingRuntimeSettings || runtime.appCtx.isInteractionLocked) return
      const activePresetSlot = normalizeActiveExportPresetSlot(
        runtime.appCtx.studioProject?.activeExportPresetSlot,
        runtime.appCtx.studioProject?.exportPresets?.length,
      )
      runtime.appCtx.isExportPresetDirty ||
        runtime.appCtx.studioProject?.exportPresets?.[activePresetSlot] ||
        ((runtime.appCtx.isExportPresetDirty = true), runtime.renderExportPresetSlots())
    }),
    orbitControlsHandle.addEventListener('end', runtime.handleOrbitEnd),
    orbitControlsHandle
  )
}

export { beginMotionMeasurement, endMotionMeasurement, needsMotionPresentation } from './render-kit/camera-motion'

export function updateMotionStats(runtime: StudioAppRuntime, motionTimestamp: any, isMotionActive: any) {
  runtime.isPerformanceDiagnostics &&
    ((runtime.diagnosticsState.motionActive = isMotionActive),
    isMotionActive || (runtime.diagnosticsState.lastMotionRenderAt = 0),
    runtime.flushGpuQueries(),
    runtime.publishRenderStats(motionTimestamp))
}

/** 渲染主循环：帧驱动、生命周期、空闲降质、反射探针、统计发布、灯光淡入淡出。这些环节共享同一份帧状态与同一处 rAF 调度，拆开后每加一个环节都要改 6 个文件。 */

/** 上下文丢失后等浏览器自己恢复的窗口；超过它基本可以认定 GPU 进程没能重建（Edge 会退化到 --use-gl=disabled）。 */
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
  ;(runtime.appCtx.isLightCacheReady = true),
    (runtime.appCtx.isLightCachePending = false),
    runtime.appCtx.lightingScheduler?.wake()
}

export function bindFrameDriver(runtime: StudioAppRuntime, frameCallback: any) {
  const webglCanvasElement = runtime.appCtx.threeRenderer.domElement,
    contextLostHint = createContextLostHint(runtime, webglCanvasElement.ownerDocument),
    handleRendererLost = (rendererLostEvent: any) => {
      rendererLostEvent.preventDefault(),
        // 上下文丢失是 GPU 进程出问题最直接的信号：记一条带时间的故障，连续出现会在下一次引导自动切到兼容模式（见 studio-gpu-compat.ts）。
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
      contextLostHint.dispose(),
        webglCanvasElement.removeEventListener('webglcontextlost', handleRendererLost),
        webglCanvasElement.removeEventListener('webglcontextrestored', handleRendererRestored)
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
      const modelLoadSnapshot = runtime.externalModelRegistry.modelLoadState()
      if ((modelLoadSnapshot.pending ?? modelLoadSnapshot.active + modelLoadSnapshot.queued) > 0) {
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

function applyOrbitControlSettingsTo(appCtx: { orbitControls: OrbitControlsLike }, ctx: RenderLoopCameraState): void {
  const orbitControls = appCtx.orbitControls
  orbitControls.enablePan = ctx.shouldEnablePan
  orbitControls.enableZoom = ctx.shouldEnableZoom
  if (ctx.cameraViewMode === 'horizontal')
    orbitControls.minPolarAngle = orbitControls.maxPolarAngle = orbitControls.getPolarAngle()
  if (ctx.cameraViewMode === 'vertical')
    orbitControls.minAzimuthAngle = orbitControls.maxAzimuthAngle = orbitControls.getAzimuthalAngle()
}

/** 立体采样下把相机视口偏移同步到渲染分辨率。签名没变时只重算快照相机，避免每帧都 `setViewOffset`（three.js 会因此重建投影矩阵）。 */
function syncViewOffsetFor(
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
function createRenderLoopTeardown(params: {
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

type PageHideBinding = {
  target?: EventTarget | null
  handler: EventListenerOrEventListenerObject
  options?: boolean | AddEventListenerOptions
}

/** F04：具名 pagehide（once）登记，teardown 时对称 remove。 */
function bindNamedPageHideOnce(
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
function attachReflectionProbeMesh(params: {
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
  ;(diagnostics.hud.innerHTML = [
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
      targetLightIntensity > 0 && (fadeLightObject.visible = true),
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
    }),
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
      }),
        appCtx.regionLightController?.releaseRoot?.(releaseEntry.node),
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
      trimRetainedFloorsImpl(retainedFloorsByKey, disposeRetainedNode),
      true
    )
  }
  appCtx.lightPreviewWorker?.close(), (appCtx.lightPreviewWorker = null)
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
    }),
      Object.assign(snapshotPerspectiveCamera, {
        fov: THREE.MathUtils.radToDeg(
          2 * Math.atan(snapshotSceneHeight / (2 * syncSnapshotCameraCameraTargetDistance)),
        ),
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
      projectionElements = snapshotPerspectiveCamera.projectionMatrix.elements
    for (let matrixUpdateIndex = 0; matrixUpdateIndex < 16; matrixUpdateIndex++)
      appCtx.threeCamera.projectionMatrix.elements[matrixUpdateIndex] =
        elements[matrixUpdateIndex] * (1 - weight) +
        (projectionElements[matrixUpdateIndex] / syncSnapshotCameraCameraTargetDistance) * weight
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
    const normalizeLightBrightnessLightBrightnessRatio = clamp(finite(brightnessPercent, 0), 0, 150) / 100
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
            (managedLight.intensity = shouldLightBeOn ? finite(managedLight.userData.lightOnIntensity, 0) : 0),
              (managedLight.visible = shouldLightBeOn),
              managedLight.color.setHex(
                lightEffectColorHexImpl(lightRecord.item.lightTemperature, lightRecord.item.lightColorRgb),
              ),
              syncStripFixture(managedLight)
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
    const lampEntries = collectLampEntries()
    ;(ctx.runStudioRenderLoopLightsByItemKey = ensureLightCache(lampEntries)),
      (ctx.lightRecordsByItemKey = new Map(
        lampEntries.map((resetRecordEntry: any) => [resetRecordEntry.itemKey, resetRecordEntry]),
      )),
      (ctx.pendingCameraState = appCtx.sceneRootNode),
      (ctx.pendingTransitionSpec = appCtx.sceneRootNode?.children[0]),
      (ctx.shouldResetCamera = true)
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
          ;(affectedLight.userData.lightOnIntensity = lightEffectOptionsTargetLightIntensity),
            (affectedLight.userData.lightBrightness = effectState.item.lightBrightness)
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
          applySpotLightState(affectedLight, sampleLightTransition(newLightTransition, effectNow)),
            (shouldRefreshLights ||= previousVisible !== affectedLight.visible),
            lightTransitionDurationMs
              ? lightTransitionsByLight.set(affectedLight, newLightTransition)
              : lightTransitionsByLight.delete(affectedLight)
        }
    }
    lightsEnabled && sampleLightTransitions(effectNow),
      (shouldRefreshLights || lightsEnabled) &&
        setupSceneShadows(appCtx.sceneRootNode, {
          rebuildAtlas: false,
        }),
      shouldRefreshLights && scheduleLightPrecompile(),
      applyLightTransitionFrame(lightTransitionsByLight.size > 0),
      renderStudioFrame(),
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
      ;(ctx.renderRootRef = appCtx.sceneRootNode),
        (ctx.renderKeyRef = appCtx.sceneRevisionCount),
        (ctx.renderViewRef = targetScopeKey),
        (ctx.viewportBaseCamera =
          floorOverviewBox ||
          (computedSceneBounds.isEmpty() ? null : computedSceneBounds.getCenter(new THREE.Vector3())))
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
    let orbitEnabledState = configureOrbitControlsOrbitControls.enabled
    Object.defineProperty(configureOrbitControlsOrbitControls, 'enabled', {
      configurable: true,
      get: () => ctx.isOrbitEnabled && !ctx.isSnapshotMode && orbitEnabledState,
      set: (controlsSetState) => {
        orbitEnabledState = controlsSetState === true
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
    reflectionDetail = createReflectionDetail({
      THREE,
      includeRuntime: !isBaselineGeometryMode,
      worldError: 0.06,
      ratio: 0.1,
      runtimeWorldError: 0.025,
      requestFrame: () => {
        groundReflections.changed(), renderStudioFrame()
      },
    }),
    reflectionPasses = createReflectionPasses({
      THREE,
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
    startupPresentation = createStartupPresentation({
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
  // F04：具名 pagehide —— 匿名 `once` 闭包在 SPA 卸载路径上摘不掉，会把整个渲染循环闭包（含 `appCtx` 与户型文档）留到整页卸载为止。改走 pageHideBindings，由 `createRenderLoopTeardown` 与 pagehide 共享同一个对称回收入口。
  bindNamedPageHideOnce(pageHideBindings, () => {
    progressListenerSet.clear(), startupPresentation.dispose()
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
      persistentCache: isEmbedStageMode ? stageStartup?.reflectionCache : null,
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
    normalizeGroundReflection: normalizeGroundReflectionImpl,
    groundReflections,
    renderStudioFrame,
  })
  const motionPresentation = createMotionPresentation({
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
  const floorEffectsFollowEnabled =
    (isEmbedStageMode || floorEffectsQuery === 'follow') && floorEffectsQuery !== 'deferred'
  const shadowIntensitiesByLight = new Map()
  const muteShadowCasters = createShadowCasterMuter(appCtx, shadowIntensitiesByLight)
  function setShadowsEnabled(shadowEnabledFlag: any) {
    if (ctx.hasShadowBoost !== shadowEnabledFlag) {
      if (((ctx.hasShadowBoost = shadowEnabledFlag), floorEffectsFollowEnabled)) {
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
          configureOrbitControls()),
          floorEffectsFollowEnabled && !invalidatedFloorId && computeSceneExtent(),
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
          (motionRecord.lightingTransform ||= new THREE.Matrix4())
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
    const previousCameraPosition = appCtx.threeCamera.position.clone()
    appCtx.orbitControls.dispose(),
      (appCtx.orbitControls = createOrbitControls(appCtx.threeCamera)),
      appCtx.threeCamera.position.copy(previousCameraPosition),
      appCtx.orbitControls.target.copy(poseTarget)
    const poseDistance = Math.max(previousCameraPosition.distanceTo(poseTarget), 0.001)
    ;(appCtx.orbitControls.minDistance = Math.min(ctx.isPerspectiveCameraMode ? 0.1 : 2, poseDistance)),
      (appCtx.orbitControls.maxDistance = Math.max(100, poseDistance * 2)),
      (appCtx.orbitControls.minZoom = Math.min(ORBIT_MIN_ZOOM, appCtx.threeCamera.zoom)),
      (appCtx.orbitControls.maxZoom = Math.max(
        ctx.isPerspectiveCameraMode ? CAMERA_ZOOM_MAX : ORBIT_MAX_ZOOM,
        appCtx.threeCamera.zoom,
      )),
      (appCtx.orbitControls.maxPolarAngle = MAX_CAMERA_POLAR_ANGLE),
      (appCtx.orbitControls.enableRotate = true),
      (appCtx.orbitControls.enabled = ctx.isOrbitEnabled),
      appCtx.orbitControls.update(),
      applyOrbitControlSettings(),
      configureOrbitControls(),
      syncViewOffset(),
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
            (curtainMovingNow || (resetLightEffectStates(), sampleLightTransitions(performance.now(), true)),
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
    /** 重新应用像素比（屏幕 DPR × 渲染分辨率，含兼容模式封顶）。必须先作废判定缓存：`computeRenderPixelRatio` 走 `isStudioCompatMode()`，那个结论缓存了 5s；开关刚变的瞬间重算会读到旧值，消息就成了空操作。 */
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
        objectsByMesh.has(floorId) || objectsByMesh.set(floorId, []), objectsByMesh.get(floorId).push(raycastMesh)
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
      appCtx.regionLightController?.sync(appCtx.threeCamera), renderStudioFrame()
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
        ;(runtimeSceneProject.baseLighting = normalizedReplacement.baseLighting),
          mergeFloors(runtimeSceneProject, normalizedReplacement, replaceScenePlan.floors),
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
          ;(appCtx.threeRenderer.domElement.style.visibility = visibility),
            (previewLightCacheCanvasElement.style.visibility = previousVisibility),
            thumbnailCanvas.remove()
        }
      )
    },
    getOrbitCenter() {
      return computeCameraTarget(appCtx.orbitControls.target).toArray()
    },
    setOrbitPivot(orbitPivot: any) {
      ;(ctx.orbitTargetVector = orbitPivot ? new THREE.Vector3().fromArray(orbitPivot) : null), configureOrbitControls()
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
        ;(orbitUpVector = new THREE.Vector3(Math.sin(topRotationRadians), 0, -Math.cos(topRotationRadians))),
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
      ;(ctx.stereoSampleIndex = cameraBlendValue),
        this.applyCameraPose(targetCameraMode, targetCameraPose, isCameraWeightEqual),
        motionPresentation.advance(targetCameraPose)
    },
    applyCameraPose(cameraViewState: any, poseWeight = 1, applyPoseImmediately = true) {
      ;(cameraViewState = constrainCameraPoseImpl(cameraViewState)),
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
      // 投影是相机四件套之一：退出聚焦的归位动画只走这条路径，漏写会让 settings 停在「调整时选的投影」，与实际相机 / 按钮选中态分叉。
      const cameraSettingsSnapshot = cameraSettings()
      ;(cameraSettingsSnapshot.cameraView = cameraViewState.view || 'free'),
        (cameraSettingsSnapshot.cameraTopRotation = cameraViewState.topRotation || 0),
        (cameraSettingsSnapshot.cameraFocalLength = cameraViewState.focalLength || 50),
        // 只在姿态显式带投影时回写：缺字段的旧调用不能用「非 perspective 即 orthographic」把透视错误地改成正交。
        (cameraSettingsSnapshot.cameraMode =
          cameraViewState.mode === 'perspective'
            ? 'perspective'
            : cameraViewState.mode === 'orthographic'
              ? 'orthographic'
              : cameraSettingsSnapshot.cameraMode),
        appCtx.threeCamera.position.fromArray(cameraViewState.position),
        appCtx.orbitControls.target.fromArray(cameraViewState.target),
        appCtx.threeCamera.up.fromArray(cameraViewState.up || [0, 1, 0]),
        (appCtx.threeCamera.zoom = cameraViewState.zoom),
        (appCtx.threeCamera.userData.frameSize = cameraViewState.frameSize || 10),
        (appCtx.threeCamera.userData.cameraView = cameraSettingsSnapshot.cameraView),
        (appCtx.threeCamera.userData.topRotation = cameraSettingsSnapshot.cameraTopRotation),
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
        (appCtx.regionLightController?.setSceneStyle?.(appearanceSceneStyle),
        appearanceSceneStyle !== appCtx.sceneStyle || appearanceWallOpacity !== appCtx.wallOpacityValue)
      ) {
        this.finishFloorTransition(), trimRetainedFloors()
        const capturedCameraState = this.cameraState()
        ;(appCtx.sceneStyle = appearanceSceneStyle),
          (appCtx.wallOpacityValue = appearanceWallOpacity),
          rebuildFloorLayers(),
          (ctx.orbitTargetVector = null),
          (ctx.renderRootRef = null),
          this.restoreCamera(capturedCameraState)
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
        ((ctx.lastStateJson = lightRegionOverridesJson), groundReflections.changed(), refreshSceneRender()),
        (ctx.hasBaseLightingApplied = !!appearanceSettings.baseLighting)
      const clampedRenderScale = clamp(finite(appearanceSettings.renderScale, 1), 0.25, 2),
        clampedMotionRenderScale =
          typeof appearanceSettings.motionRenderScale == 'number' &&
          Number.isFinite(appearanceSettings.motionRenderScale)
            ? clamp(appearanceSettings.motionRenderScale, 0.25, 1)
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
        document.documentElement.classList.toggle('is-background-hidden', !ctx.isBackgroundVisible),
        prepareReflectionTargets()
      const normalizedAppearanceLighting = normalizeBaseLighting(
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
      ;(ctx.unusedRenderCounter = clamp(transitionProgressRatio, 0, 1)),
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
      ),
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
      return floorEffectsFollowEnabled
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
            geometry.boundingBox || geometry.computeBoundingBox(),
              geometry.boundingBox &&
                floorBoundsBox.union(
                  geometry.boundingBox.clone().applyMatrix4(transitionFloorIdVisibleNode.matrixWorld),
                )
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
            ? new THREE.Vector3().fromArray(cameraInteractionOptions.focusPoint)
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
                (sceneStillLoading &&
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
            await whenVisibleShaderWarmupSettled(appCtx.threeRenderer),
            isCurrentAppInstance() &&
              (stageLoadTiming(isEmbedStageMode ? 'light-cache-not-required' : 'light-cache-ready'),
              stageLoadTiming('final-render-start'),
              appCtx.threeRenderer.render(appCtx.threeScene, appCtx.threeCamera),
              stageLoadTiming('final-render-end'),
              await new Promise(requestAnimationFrame),
              isCurrentAppInstance() &&
                (stageLoadTiming('presented'),
                geometryCacheHandle?.presented?.(),
                stageStartup?.furnitureCache?.presented?.(),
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
        (restoredCameraState = constrainCameraPoseImpl(restoredCameraState)),
        (ctx.cameraMotionSpec = null),
        !restoredCameraState)
      ) {
        updateCameraView(), buildCameraPose()
        return
      }
      const cameraSettingsSnapshot = cameraSettings()
      ;(cameraSettingsSnapshot.cameraView = restoredCameraState.view || 'free'),
        (cameraSettingsSnapshot.cameraTopRotation = restoredCameraState.topRotation || 0),
        (cameraSettingsSnapshot.cameraFocalLength = clampCameraFocalLength(restoredCameraState.focalLength)),
        // 投影由 `setCameraMode` 写（唯一真源），这里不再重复赋值。
        setCameraMode(restoredCameraState.mode, {
          preserveView: false,
        }),
        appCtx.threeCamera.position.fromArray(restoredCameraState.position),
        restoredCameraState.up && appCtx.threeCamera.up.fromArray(restoredCameraState.up),
        appCtx.orbitControls.target.fromArray(restoredCameraState.target),
        (appCtx.threeCamera.zoom = clampCameraZoom(restoredCameraState.zoom)),
        restoredCameraState.frameSize && (appCtx.threeCamera.userData.frameSize = restoredCameraState.frameSize),
        (appCtx.threeCamera.userData.cameraView = cameraSettingsSnapshot.cameraView),
        (appCtx.threeCamera.userData.topRotation = cameraSettingsSnapshot.cameraTopRotation),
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
    beginViewGesture,
  }
}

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
  ;(renderBudgetCache.lights = activeLightEntries),
    (renderBudgetCache.previewPixels = previewPixelCount),
    (renderBudgetCache.result = result)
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

export function resetFrameSamples(runtime: StudioAppRuntime) {
  if (runtime.appCtx.isAdaptiveRenderActive) return
  const renderFrameAssessment = assessAdaptiveRenderFrames(runtime.appCtx.frameDurationSamples)
  if (!renderFrameAssessment.sufficient) return
  const forcedRenderBudget = runtime.assessRenderBudget(),
    renderCostRatio = forcedRenderBudget.cost / Math.max(forcedRenderBudget.budget, 1),
    qualityStepLimit = renderCostRatio >= 1.8 ? 3 : renderCostRatio >= 1 ? 4 : 5
  renderFrameAssessment.severe
    ? (runtime.appCtx.slowFrameStreak = qualityStepLimit)
    : renderFrameAssessment.slow
      ? (runtime.appCtx.slowFrameStreak += 1)
      : renderFrameAssessment.smooth && (runtime.appCtx.slowFrameStreak = 0),
    runtime.appCtx.slowFrameStreak >= qualityStepLimit && runtime.applyAdaptiveQuality(renderFrameAssessment)
}

export function recordFrameTime(runtime: StudioAppRuntime, frameTimestamp = performance.now()) {
  if (
    (!runtime.appCtx.isRenderSuppressed && !(runtime.isEmbeddedStage && runtime.appCtx.isPrewarming)) ||
    runtime.appCtx.pendingRuntimeSettings ||
    runtime.appCtx.isAdaptiveRenderActive ||
    !runtime.collectActiveLightEntries().length
  ) {
    runtime.appCtx.samplingWindowStartMs = 0
    return
  }
  if (runtime.appCtx.samplingWindowStartMs > 0) {
    const frameDeltaMs = frameTimestamp - runtime.appCtx.samplingWindowStartMs
    frameDeltaMs >= 8 &&
      (frameDeltaMs <= 120 || (runtime.isEmbeddedStage && frameDeltaMs <= 2000)) &&
      runtime.appCtx.frameDurationSamples.push(Math.min(frameDeltaMs, 120))
  }
  ;(runtime.appCtx.samplingWindowStartMs = frameTimestamp),
    !(runtime.appCtx.frameDurationSamples.length < 24) &&
      // 丢弃最旧的 12 个样本：`copyWithin` + 截断与 `splice(0, 12)` 等价，但不产生返回数组、也不逐个搬移。
      (runtime.resetFrameSamples(),
      runtime.appCtx.frameDurationSamples.copyWithin(0, 12),
      (runtime.appCtx.frameDurationSamples.length -= 12))
}

export function getPreviewSyncMode(runtime: StudioAppRuntime) {
  return runtime.appCtx.studioState.settings?.livePreviewEnabled !== false
}

export function refreshPreviewSync(runtime: StudioAppRuntime) {
  const previewSyncMode = runtime.getPreviewSyncMode()
  for (const previewSyncButton of runtime.previewSyncControls) {
    const isPreviewSyncActive = previewSyncButton.dataset.previewSync === (previewSyncMode ? 'live' : 'manual')
    previewSyncButton.classList.toggle('active', isPreviewSyncActive),
      previewSyncButton.setAttribute('aria-pressed', String(isPreviewSyncActive))
  }
  ;(runtime.refreshPreviewButton.hidden = previewSyncMode),
    (runtime.refreshPreviewButton.disabled = !runtime.appCtx.isSceneDirty),
    runtime.refreshPreviewButton.classList.toggle('is-dirty', runtime.appCtx.isSceneDirty),
    (runtime.refreshPreviewButton.textContent = runtime.appCtx.isSceneDirty ? '待更新 · 更新' : '已更新')
}

export function requestStudioRender(runtime: StudioAppRuntime) {
  if (!runtime.appCtx.orbitControls) return
  // 有新内容要画：静态帧缓存作废，下一次整帧重新捕获。
  runtime.effectCache?.invalidate()
  const lightsOn = runtime.areLightsEnabled(),
    prewarmReady = runtime.isEmbeddedStage && runtime.appCtx.prewarmState && !runtime.appCtx.isCapturingLights
  runtime.appCtx.lightPrecompileController?.setEnabled(runtime.isEmbeddedStage || !lightsOn || !!prewarmReady),
    (runtime.appCtx.orbitControls.enableRotate = runtime.getCameraView() !== 'top'),
    /** 预览状态徽标：**每次重绘都强制隐藏并清空**，与上游 `qt` 一致（那边同样是 `hidden = true; title = ''; textContent = ''`）。 */
    runtime.previewQualityStatusElement &&
      ((runtime.previewQualityStatusElement.hidden = true),
      (runtime.previewQualityStatusElement.title = ''),
      (runtime.previewQualityStatusElement.textContent = '')),
    runtime.refreshLightPreviewButton &&
      ((runtime.refreshLightPreviewButton.hidden = true), (runtime.refreshLightPreviewButton.disabled = true))
}

export function computeRenderPixelRatio(runtime: StudioAppRuntime, isMotionQuality = false) {
  // 参数名历史遗留：true = 运动/交互中的质量档，false = 静置高清档。
  const idleRatio = idleRenderPixelRatio(runtime.isEmbeddedStage ? runtime.appCtx.basePixelRatio : 1)
  if (
    runtime.isEmbeddedStage &&
    isMotionQuality &&
    runtime.appCtx.adaptivePixelRatio !== null &&
    (!runtime.appCtx.isPrewarming || runtime.appCtx.isRenderSuppressed)
  )
    return Math.max(idleRatio * runtime.appCtx.adaptivePixelRatio, Math.min(idleRatio, 1))
  if (runtime.isEmbedStageMode) {
    return isMotionQuality ? Math.min(idleRatio, interactionResourcePolicy.motion.maxPixelRatio) : idleRatio
  }
  const isEmbeddedPrewarming = runtime.isEmbeddedStage && runtime.appCtx.isPrewarming
  let ratio = idleRatio
  // 运动期不再把 DPR 硬砍到 1；仅在超预算时温和下调，地板不低于 0.85×idle。
  if (runtime.isEmbeddedStage && (isMotionQuality || isEmbeddedPrewarming)) {
    const { cost: budgetCost, budget: budgetLimit } = runtime.assessRenderBudget()
    budgetCost > budgetLimit &&
      (ratio = Math.min(ratio, clamp(Math.sqrt(budgetLimit / budgetCost) * idleRatio, idleRatio * 0.85, idleRatio)))
  }
  return ratio
}

export function updateRenderStatsHud(runtime: StudioAppRuntime) {
  if (!runtime.isRenderStatsTest || !runtime.appCtx.threeRenderer) return
  runtime.updateExternalModelDataset()
  const domElement = runtime.appCtx.threeRenderer.domElement,
    renderStatsPayload = {
      calls: Number(domElement.dataset.renderCalls || 0),
      triangles: Number(domElement.dataset.renderTriangles || 0),
      instanceSaved: Number(domElement.dataset.instanceDrawCallsSaved || 0),
      staticItemSaved: Number(domElement.dataset.staticItemDrawCallsSaved || 0),
    }
  let homeosRenderStatsTestOutputElement = document.querySelector('#homeos-render-stats-test-output')
  homeosRenderStatsTestOutputElement ||
    ((homeosRenderStatsTestOutputElement = document.createElement('output')),
    (homeosRenderStatsTestOutputElement.id = 'homeos-render-stats-test-output'),
    document.body.append(homeosRenderStatsTestOutputElement)),
    (homeosRenderStatsTestOutputElement.textContent =
      '渲染统计：' +
      renderStatsPayload.calls +
      ' 次调用，' +
      renderStatsPayload.triangles +
      ' 个三角面；重复实例节省 ' +
      renderStatsPayload.instanceSaved +
      ' 次，跨模型材质合批节省 ' +
      renderStatsPayload.staticItemSaved +
      ' 次。'),
    (document.documentElement.dataset.renderStatsTest = JSON.stringify(renderStatsPayload))
}

export function pushBoundedSample(runtime: StudioAppRuntime, sampleList: any, sampleValue: any) {
  Number.isFinite(sampleValue) &&
    (sampleList.push(sampleValue),
    sampleList.length > runtime.maxFrameSampleCount &&
      sampleList.splice(0, sampleList.length - runtime.maxFrameSampleCount))
}

export function computeAverage(_runtime: StudioAppRuntime, numberList: any) {
  return numberList.length
    ? numberList.reduce((sumAccumulator: any, numberValue: any) => sumAccumulator + numberValue, 0) / numberList.length
    : null
}

export function computePercentile(_runtime: StudioAppRuntime, sampleSeries: any, percentileRatio: any) {
  if (!sampleSeries.length) return null
  const sort = [...sampleSeries].sort((leftSample, rightSample) => leftSample - rightSample),
    percentileIndex = Math.min(sort.length - 1, Math.max(0, Math.ceil(sort.length * percentileRatio) - 1))
  return sort[percentileIndex]
}

export function roundToDigits(_runtime: StudioAppRuntime, numericValue: any, digitCount = 1) {
  return Number.isFinite(numericValue) ? Number(numericValue.toFixed(digitCount)) : null
}

export function ensureDiagnosticsHud(runtime: StudioAppRuntime) {
  if (!runtime.isPerformanceDiagnostics || !runtime.appCtx.threeRenderer || runtime.diagnosticsState.hud) return
  const diagnosticsOutputElement = document.createElement('output')
  ;(diagnosticsOutputElement.id = 'performance-diagnostics'),
    (diagnosticsOutputElement.className = 'performance-diagnostics'),
    diagnosticsOutputElement.setAttribute('aria-label', '3D 性能诊断'),
    diagnosticsOutputElement.setAttribute('aria-live', 'off'),
    (diagnosticsOutputElement.textContent = '性能诊断初始化中…'),
    runtime.selectElement('#preview-3d')?.append(diagnosticsOutputElement),
    (runtime.diagnosticsState.hud = diagnosticsOutputElement),
    (runtime.diagnosticsState.gpuContext = runtime.appCtx.threeRenderer.getContext?.() || null),
    (runtime.diagnosticsState.gpuExtension =
      runtime.diagnosticsState.gpuContext?.getExtension?.('EXT_disjoint_timer_query_webgl2') || null),
    (runtime.diagnosticsState.gpuStatus = runtime.diagnosticsState.gpuExtension ? '等待样本' : '不可用')
}

export function flushGpuQueries(runtime: StudioAppRuntime) {
  if (!runtime.isPerformanceDiagnostics) return
  const diagnostics = runtime.diagnosticsState,
    queriesGpuContext = diagnostics.gpuContext,
    timerQueryExtension = diagnostics.gpuExtension
  if (!queriesGpuContext || !timerQueryExtension || !diagnostics.gpuQueriesPending.length) return
  if (queriesGpuContext.getParameter(timerQueryExtension.GPU_DISJOINT_EXT)) {
    for (const gpuQueryHandle of diagnostics.gpuQueriesPending.splice(0)) queriesGpuContext.deleteQuery(gpuQueryHandle)
    ;(diagnostics.gpuRenderTimes.length = 0), (diagnostics.gpuStatus = '采样失效')
    return
  }
  const pendingGpuQueryHandles: any = []
  for (const pendingGpuQuery of diagnostics.gpuQueriesPending) {
    if (!queriesGpuContext.getQueryParameter(pendingGpuQuery, queriesGpuContext.QUERY_RESULT_AVAILABLE)) {
      pendingGpuQueryHandles.push(pendingGpuQuery)
      continue
    }
    const queryParameter = queriesGpuContext.getQueryParameter(pendingGpuQuery, queriesGpuContext.QUERY_RESULT)
    runtime.pushBoundedSample(diagnostics.gpuRenderTimes, queryParameter / 1000000),
      queriesGpuContext.deleteQuery(pendingGpuQuery),
      (diagnostics.gpuStatus = '可用')
  }
  diagnostics.gpuQueriesPending = pendingGpuQueryHandles
}

export function measureFloorSwitchPhase(runtime: StudioAppRuntime, phaseName: any, phaseTask: any) {
  const floorSwitch = runtime.isPerformanceDiagnostics && runtime.diagnosticsState.floorSwitch
  if (!floorSwitch || performance.now() > floorSwitch.until) return phaseTask()
  const now = performance.now()
  try {
    return phaseTask()
  } finally {
    const phaseElapsedMs = performance.now() - now
    ;(floorSwitch.phases ||= {}), (floorSwitch.pendingPhases ||= {})
    const phaseStats = (floorSwitch.phases[phaseName] ||= {
      calls: 0,
      totalMs: 0,
      maxMs: 0,
    })
    phaseStats.calls++,
      (phaseStats.totalMs += phaseElapsedMs),
      (phaseStats.maxMs = Math.max(phaseStats.maxMs, phaseElapsedMs)),
      (floorSwitch.pendingPhases[phaseName] = (floorSwitch.pendingPhases[phaseName] || 0) + phaseElapsedMs)
  }
}

export function recordFloorSwitchTick(runtime: StudioAppRuntime, tickTimestamp: any, shouldTrackLongFrame = true) {
  const floorSwitchState = runtime.isPerformanceDiagnostics && runtime.diagnosticsState.floorSwitch
  if (!(!floorSwitchState || performance.now() > floorSwitchState.until)) {
    if (!shouldTrackLongFrame) {
      floorSwitchState.lastTick = null
      return
    }
    if (floorSwitchState.lastTick != null) {
      const tickDeltaMs = tickTimestamp - floorSwitchState.lastTick
      ;(floorSwitchState.maxTickMs = Math.max(floorSwitchState.maxTickMs || 0, tickDeltaMs)),
        tickDeltaMs > 50 && (floorSwitchState.tickLongFrames = (floorSwitchState.tickLongFrames || 0) + 1)
    }
    ;(floorSwitchState.lastTick = tickTimestamp),
      (floorSwitchState.checksSinceRender = (floorSwitchState.checksSinceRender || 0) + 1)
  }
}

export function recordRenderTiming(
  runtime: StudioAppRuntime,
  renderTimestamp: any,
  cpuRenderMs: any,
  motionActive: any,
) {
  if (!runtime.isPerformanceDiagnostics) return
  const diagnostics = runtime.diagnosticsState,
    floorSwitchDiagnostics = diagnostics.floorSwitch,
    renderNowMs = performance.now()
  if (floorSwitchDiagnostics && renderNowMs <= floorSwitchDiagnostics.until) {
    const renderGapMs = renderNowMs - floorSwitchDiagnostics.last
    ;(floorSwitchDiagnostics.last = renderNowMs),
      floorSwitchDiagnostics.frames++,
      renderGapMs > floorSwitchDiagnostics.maxMs &&
        (floorSwitchDiagnostics.worstFrame = {
          renderGapMs: renderGapMs,
          cpuRenderMs: cpuRenderMs,
          checksSinceRender: floorSwitchDiagnostics.checksSinceRender,
          phases: {
            ...floorSwitchDiagnostics.pendingPhases,
          },
          programs: runtime.appCtx.threeRenderer.info.programs?.length,
          geometries: runtime.appCtx.threeRenderer.info.memory.geometries,
          contact: runtime.appCtx.contactShadowController
            ? {
                ...runtime.appCtx.contactShadowController.stats,
              }
            : null,
        }),
      (floorSwitchDiagnostics.pendingPhases = {}),
      (floorSwitchDiagnostics.checksSinceRender = 0),
      (floorSwitchDiagnostics.maxMs = Math.max(floorSwitchDiagnostics.maxMs, renderGapMs)),
      renderGapMs > 50 && floorSwitchDiagnostics.longFrames++,
      (floorSwitchDiagnostics.cpuMs += cpuRenderMs),
      (floorSwitchDiagnostics.maxRenderCpuMs = Math.max(floorSwitchDiagnostics.maxRenderCpuMs || 0, cpuRenderMs)),
      cpuRenderMs > 50 && (floorSwitchDiagnostics.slowRenderCount = (floorSwitchDiagnostics.slowRenderCount || 0) + 1)
  }
  if (motionActive) {
    if ((runtime.pushBoundedSample(diagnostics.cpuRenderTimes, cpuRenderMs), diagnostics.lastMotionRenderAt > 0)) {
      const frameIntervalMs = renderTimestamp - diagnostics.lastMotionRenderAt
      frameIntervalMs >= 2 &&
        frameIntervalMs <= 250 &&
        runtime.pushBoundedSample(diagnostics.frameIntervals, frameIntervalMs)
    }
    diagnostics.lastMotionRenderAt = renderTimestamp
  } else diagnostics.lastMotionRenderAt = 0
}

export function snapshotRenderStats(runtime: StudioAppRuntime) {
  const materialSet = new Set(),
    meshTypeStats: Record<string, { meshes: number; triangles: number }> = {},
    itemTypeByModelId = new Map(
      (runtime.appCtx.studioProject?.floors || []).flatMap((sceneFloor: any) =>
        (sceneFloor.scene?.items || []).map((snapshotRenderStatsSceneItem: any) => [
          snapshotRenderStatsSceneItem.id,
          snapshotRenderStatsSceneItem.type,
        ]),
      ),
    ),
    furnitureStatsByKind = {
      before: 0,
      after: 0,
      triangles: 0,
    }
  let meshCount = 0,
    lightCount = 0,
    visibleLightCount = 0,
    activeSpotShadowCount = 0
  runtime.appCtx.threeScene?.traverse((snapshotRenderStatsSceneObject: any) => {
    if (snapshotRenderStatsSceneObject.isMesh) {
      meshCount += 1
      let instanceItemType = snapshotRenderStatsSceneObject.userData.instanceItemType
      for (
        let objectNode = snapshotRenderStatsSceneObject;
        objectNode && !instanceItemType;
        objectNode = objectNode.parent
      )
        instanceItemType =
          itemTypeByModelId.get(objectNode.userData.editorModelId) || objectNode.userData.environmentModelType
      instanceItemType ||= snapshotRenderStatsSceneObject.userData.reflectionOverlay
        ? 'reflection'
        : snapshotRenderStatsSceneObject.userData.exportRole || 'other'
      const typeMeshStats = (meshTypeStats[instanceItemType] ||= {
        meshes: 0,
        triangles: 0,
      })
      if (
        (typeMeshStats.meshes++,
        (typeMeshStats.triangles +=
          ((snapshotRenderStatsSceneObject.geometry?.index?.count ??
            snapshotRenderStatsSceneObject.geometry?.attributes.position?.count ??
            0) /
            3) *
          (snapshotRenderStatsSceneObject.isInstancedMesh ? snapshotRenderStatsSceneObject.count : 1)),
        snapshotRenderStatsSceneObject.userData.runtimeFurnitureStats)
      ) {
        for (const furnitureStatKey of Object.keys(furnitureStatsByKind))
          (furnitureStatsByKind as any)[furnitureStatKey] +=
            snapshotRenderStatsSceneObject.userData.runtimeFurnitureStats[furnitureStatKey]
      }
      const material = Array.isArray(snapshotRenderStatsSceneObject.material)
        ? snapshotRenderStatsSceneObject.material
        : [snapshotRenderStatsSceneObject.material]
      for (const sceneMaterial of material) sceneMaterial && materialSet.add(sceneMaterial)
    }
    snapshotRenderStatsSceneObject.isLight &&
      ((lightCount += 1),
      snapshotRenderStatsSceneObject.visible !== false &&
        finite(snapshotRenderStatsSceneObject.intensity, 0) > 0 &&
        (visibleLightCount += 1),
      snapshotRenderStatsSceneObject.isSpotLight &&
        snapshotRenderStatsSceneObject.castShadow &&
        snapshotRenderStatsSceneObject.visible !== false &&
        (activeSpotShadowCount += 1))
  }),
    runtime.appCtx.threeRenderer?.domElement?.dataset.spotShadowMode === 'atlas' &&
      (activeSpotShadowCount = Math.max(
        activeSpotShadowCount,
        Math.floor(finite(runtime.appCtx.threeRenderer.domElement.dataset.activeSpotShadows, 0)),
      ))
  const activeUserLightEntries = runtime
    .collectLampEntries()
    .filter(
      ({ item: lightItemEntry, group: lightGroupEntry }: any) =>
        lightGroupEntry?.enabled !== false && finite(lightItemEntry.lightBrightness, 0) > 0,
    ).length
  // 阴影接收试验（`?shadow-receiver-trial=non-casters`）只做诊断上报，默认关闭。
  const shadowReceiverTrialStats = inspectShadowReceiverTrial(runtime.appCtx.sceneRootNode),
    shadowReceiverTrial = shadowReceiverTrialStats.mode ? shadowReceiverTrialStats : null,
    diagnosticsDataset = runtime.appCtx.threeRenderer?.domElement?.ownerDocument?.documentElement?.dataset
  diagnosticsDataset &&
    (shadowReceiverTrial
      ? (diagnosticsDataset.shadowReceiverTrial = JSON.stringify(shadowReceiverTrial))
      : delete diagnosticsDataset.shadowReceiverTrial)
  return {
    meshes: meshCount,
    materials: materialSet.size,
    lights: lightCount,
    visibleLights: visibleLightCount,
    activeUserFixtures: activeUserLightEntries,
    activeSpotShadows: activeSpotShadowCount,
    shadowReceiverTrial,
    runtimeFurniture: furnitureStatsByKind,
    meshTypes: meshTypeStats,
  }
}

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
      showCachedLights(lightCache),
        requestStudioRender(),
        appCtx.threeRenderer.render(appCtx.threeScene, appCtx.threeCamera),
        (acquiredSurfaceCanvas = document.createElement('canvas')),
        (previousSurfaceCanvas = acquiredSurfaceCanvas),
        (acquiredSurfaceCanvas.width = readbackWidth),
        (acquiredSurfaceCanvas.height = readbackHeight)
      const context = acquiredSurfaceCanvas.getContext('2d')
      if (!context) throw new Error('当前浏览器无法创建静止画面缓存。')
      context.drawImage(sourceCanvasElement, 0, 0)
    }
    if (!shouldAbortSurface()) return
    const snapshotSurfacePainter = previewLightCacheCanvasElement.getContext('2d')
    if (!snapshotSurfacePainter) throw new Error('当前浏览器无法创建静止画面缓存。')
    ;(previewLightCacheCanvasElement.width = readbackWidth),
      (previewLightCacheCanvasElement.height = readbackHeight),
      snapshotSurfacePainter.clearRect(0, 0, readbackWidth, readbackHeight),
      snapshotSurfacePainter.drawImage(acquiredSurfaceCanvas.image || acquiredSurfaceCanvas, 0, 0),
      appCtx.lightGroupCacheByFloor.clear(),
      appCtx.lightGainByFloor.clear(),
      (appCtx.isCacheReady = true),
      (appCtx.isFrameDirty = false),
      (sourceCanvasElement.dataset.lightCachePixels = String(readbackWidth * readbackHeight)),
      (sourceCanvasElement.dataset.lightCacheRetainedGroups = 'complete-frame'),
      setFadeOverlay(true),
      previousSurfaceCanvas &&
        (drawToActiveSurface(surfaceKey, previousSurfaceCanvas, shouldAbortSurface), (previousSurfaceCanvas = null))
  } catch (snapshotError: any) {
    ;(isSurfaceSuspended = true),
      setFadeOverlay(false),
      window.HomeOSLog?.error!(snapshotError, {
        phase: 'interaction3d-settled-cache',
      })!
  } finally {
    try {
      acquiredSurfaceCanvas?.close?.(),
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
    ;(appCtx.threeScene = new THREE.Scene()),
      (appCtx.threeCamera = new THREE.OrthographicCamera(-5, 5, 5, -5, 0.05, 200)),
      appCtx.threeCamera.layers.enable(lampsLayerIndex),
      (appCtx.threeRenderer = createRendererWithFallback()),
      // 在渲染函数末尾统一刷一次编辑叠层（灯位圆点 / 圆环 / 高度手柄）。这里包住 `render` 建立同一个不变量：**画面更新 ⇒ 叠层更新**，与走哪条渲染路径无关（帧循环、直接 `renderStudioFrame`、灯光缓存、静止画面缓存）。
      installOverlayRefreshHook(appCtx, refreshEditorOverlay),
      // 非嵌入舞台（= 编辑态）才追踪上下文资源；嵌入舞台用的是宿主页面共享的渲染上下文。
      isEmbedStageMode || (appCtx.contextResources = createContextResourceTracker(appCtx.threeRenderer)),
      // 灯光补丁的编译兜底会临时打开 checkShaderErrors（见 installLightingShaderFailsafe），所以舞台上的 `checkShaderErrors = false` 也交给它统一管。
      (lightingShaderFailsafe = installLightingShaderFailsafe({
        appCtx,
        setupSceneShadows,
        scheduleStudioRender,
      })),
      appCtx.threeRenderer.setPixelRatio(computeRenderPixelRatio()),
      (appCtx.threeRenderer.outputColorSpace = THREE.SRGBColorSpace),
      (appCtx.threeRenderer.toneMapping = THREE.NeutralToneMapping),
      (appCtx.threeRenderer.toneMappingExposure = 1.04),
      isEmbeddedStage &&
        isEmbedStageMode &&
        ((appCtx.shadowAtlasCanvas = createMotionBuffer({
          THREE,
          renderer: appCtx.threeRenderer,
          maxSamples: interactionResourcePolicy.motion.maxSamples,
        })),
        registerPageHide(() => {
          disposeShadowAtlas(), appCtx.shadowAtlasCanvas.dispose()
        })),
      (appCtx.threeRenderer.shadowMap.enabled = !isEmbedStageMode || interactionResourcePolicy.stageSunShadow.enabled),
      (appCtx.threeRenderer.shadowMap.type = THREE.VSMShadowMap),
      previewViewportElement.append(appCtx.threeRenderer.domElement),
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
        })),
      ensureDiagnosticsHud(),
      (appCtx.orbitControls = createOrbitControls(appCtx.threeCamera)),
      publishModelLoadState(),
      // 不写字面量：默认值来自设置（草稿）或相机对象，避免「按钮默认正交、相机默认透视」。
      syncCameraModeControls(),
      syncCameraViewControls(),
      (appCtx.hemisphereLight = new THREE.HemisphereLight(12504556, 1515053, 1.12)),
      appCtx.hemisphereLight.layers.enable(lampsLayerIndex),
      appCtx.threeScene.add(appCtx.hemisphereLight),
      (appCtx.ambientLight = new THREE.AmbientLight(7175581, 0.42)),
      appCtx.ambientLight.layers.enable(lampsLayerIndex),
      appCtx.threeScene.add(appCtx.ambientLight),
      (appCtx.mainDirectionalLight = new THREE.DirectionalLight(14543103, 2.05)),
      appCtx.mainDirectionalLight.position.set(-7, 22, 6),
      (appCtx.mainDirectionalLight.castShadow = true),
      appCtx.mainDirectionalLight.shadow.mapSize.set(
        resolveSunShadowMapSize(isEmbedStageMode),
        resolveSunShadowMapSize(isEmbedStageMode),
      ),
      isEmbedStageMode &&
        ((appCtx.mainDirectionalLight.shadow.bias = interactionResourcePolicy.stageSunShadow.bias),
        (appCtx.mainDirectionalLight.shadow.normalBias = interactionResourcePolicy.stageSunShadow.normalBias),
        // 静态：只在场景重建（`setupSceneShadows` 会打 needsUpdate）与交互期由`setShadowsEnabled` 放开，日常帧不重渲阴影图。
        (appCtx.threeRenderer.shadowMap.autoUpdate = false)),
      (appCtx.mainDirectionalLight.shadow.camera.left = -20),
      (appCtx.mainDirectionalLight.shadow.camera.right = 20),
      (appCtx.mainDirectionalLight.shadow.camera.top = 20),
      (appCtx.mainDirectionalLight.shadow.camera.bottom = -20),
      (appCtx.mainDirectionalLight.shadow.autoUpdate = false),
      (appCtx.mainDirectionalLight.shadow.needsUpdate = true),
      appCtx.mainDirectionalLight.layers.enable(lampsLayerIndex),
      appCtx.threeScene.add(appCtx.mainDirectionalLight),
      (appCtx.fillDirectionalLight = new THREE.DirectionalLight(8886724, 0.72)),
      appCtx.fillDirectionalLight.position.set(9, 7, -10),
      appCtx.fillDirectionalLight.layers.enable(lampsLayerIndex),
      appCtx.threeScene.add(appCtx.fillDirectionalLight),
      (appCtx.topDirectionalLight = new THREE.DirectionalLight(15791103, 0.68)),
      appCtx.topDirectionalLight.position.set(0, 16, 1),
      appCtx.topDirectionalLight.layers.enable(lampsLayerIndex),
      appCtx.threeScene.add(appCtx.topDirectionalLight),
      /** 天气大气：把天气键换成光照系数（主光 / 环境光 / 曝光 / 雾）。 */
      (appCtx.weatherAtmosphere = createWeatherAtmosphereController({
        appCtx,
        THREE,
        /** 重绘一步：走「**不重算阴影**」的那条路径。三条看似可行的捷径都必须避开。 */
        requestRender: () => {
          appCtx.isLightCacheReady = false
          appCtx.isLightCacheDeferred = true
          appCtx.isLightCachePending = true
          appCtx.lightingScheduler?.wake?.()
        },
      })),
      (disposeWeatherHostMessages = installWeatherHostMessages(appCtx)),
      (appCtx.sceneRootNode = new THREE.Group()),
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
      ;(appCtx.lightPrecompileController = null),
        (appCtx.regionLightController = null),
        (appCtx.contactShadowController = null)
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
        persistentCache: isEmbeddedStage ? stageStartup?.shadowCache : null,
        getRoot: () => appCtx.sceneRootNode,
        requestFrame: renderStudioFrame,
        followMotion: true,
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
    }

    /** 供绘制页切换光影模式：换管线 + 让调用方重建灯光层（灯光要重新注册）。 */
    appCtx.applyLightingPipeline = (mode: 'standard' | 'region', options?: { render?: boolean }) => {
      appCtx.previewLightingMode = mode
      setupLightingPipeline(isEmbedStageMode || mode === 'region')
      refreshBaseLighting()
      options?.render === false || renderStudioFrame()
    }

    ;(appCtx.overviewStackController = createOverviewStack({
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
    })),
      registerPageHide(() => appCtx.overviewStackController?.dispose()),
      // 光影管线可切换（绘制页的「标准光影 / 轻量柔光」）。嵌入舞台仍由 `isEmbedStageMode` 固定；绘制页初值取户型草稿里的 `lightingMode`。
      setupLightingPipeline(isEmbedStageMode || appCtx.previewLightingMode === 'region'),
      refreshBaseLighting(),
      (appCtx.resizeObserverInstance = new ResizeObserver(() => resizeStudioRenderer())),
      appCtx.resizeObserverInstance.observe(previewViewportElement),
      // 像素比只在建渲染器 / 分辨率设置变化时算一次，所以「兼容模式开关被改」必须自己重算：开关由宿主属性面板从**另一个文档**写进 localStorage，`storage` 事件是唯一的即时通知。少了这一步，「退出兼容模式」按钮点了也还是 1×，要等下一次改分辨率才恢复 —— 按钮看起来没生效，用户只会反复点。
      registerPageHide(
        bindStudioCompatChange(() => {
          if (!appCtx.threeRenderer) return
          appCtx.threeRenderer.setPixelRatio(computeRenderPixelRatio())
          resizeStudioRenderer()
          renderStudioFrame()
        }),
      ),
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
      endMotionMeasurement(motionMeasurement),
        recordRenderTiming(frameStepTimestamp, motionMeasureMs, motionMeasureSkipped),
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
          appCtx.lightingScheduler.setAvailable(shouldPresentMotion),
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
          ;(appCtx.isHighDetailQuality = visibilityEvent.detail === true),
            handlePageVisibility(),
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
          lightingShaderFailsafe?.dispose(), (lightingShaderFailsafe = null)
          shaderWarmupCanceller?.(), (shaderWarmupCanceller = null)
          disposeWeatherHostMessages?.(), (disposeWeatherHostMessages = null)
          appCtx.weatherAtmosphere?.dispose?.(), (appCtx.weatherAtmosphere = null)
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
    lightingShaderFailsafe?.dispose(), (lightingShaderFailsafe = null)
    disposeWeatherHostMessages?.(), (disposeWeatherHostMessages = null)
  }

  return disposeRendererEvents
}

export function refreshFloorControls(runtime: StudioAppRuntime) {
  const hasMultipleFloors = (runtime.appCtx.studioProject?.floors.length || 0) > 1,
    isOverviewMode = runtime.getPreviewFloorMode() === 'all'
  ;(runtime.floorCameraActionsElement.hidden = isOverviewMode),
    (runtime.overviewCameraActionsElement.hidden = !hasMultipleFloors || !isOverviewMode),
    (runtime.previewFloorGapControlElement.hidden = !hasMultipleFloors || !isOverviewMode),
    syncControlValue(runtime.previewFloorGapInput, finite(runtime.appCtx.studioProject?.previewFloorGap, 3).toFixed(1)),
    (runtime.previewFloorUniformControlElement.hidden = !hasMultipleFloors || !isOverviewMode),
    (runtime.previewFloorUniformInput.checked = runtime.appCtx.studioProject?.uniformOverviewStack === true)
  const hasSavedFloorView = !!runtime.appCtx.studioState.settings?.fixedCameraView,
    hasSavedOverviewView = !!runtime.appCtx.studioProject?.combinedFixedCameraView
  ;(runtime.fixedCameraViewButton.disabled = !hasSavedFloorView),
    runtime.fixedCameraViewButton.classList.toggle('has-saved-view', hasSavedFloorView),
    (runtime.fixedOverviewViewButton.disabled = !hasSavedOverviewView),
    runtime.fixedOverviewViewButton.classList.toggle('has-saved-view', hasSavedOverviewView)
  const hasSavedCameraView = isOverviewMode ? hasSavedOverviewView : hasSavedFloorView
  ;(runtime.exportSaveViewButton.textContent = isOverviewMode ? '保存总览' : '保存视角'),
    (runtime.exportSaveViewButton.title = isOverviewMode
      ? '记录当前导图的全楼角度和投影方式'
      : '记录当前导图的角度、缩放和投影方式'),
    (runtime.selectElement('#export-use-fixed').textContent = isOverviewMode ? '恢复总览' : '恢复视角'),
    (runtime.selectElement('#export-use-fixed').title = isOverviewMode
      ? '恢复已保存的全楼总览视角'
      : '恢复当前楼层已保存的视角'),
    (runtime.selectElement('#export-use-fixed').disabled = !!runtime.appCtx.isInteractionLocked || !hasSavedCameraView),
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
  isViewportSizeUnchanged || runtime.appCtx.threeRenderer.setSize(viewportWidth, viewportHeight, false),
    (runtime.appCtx.threeCamera.userData.viewportAspect = viewportWidth / viewportHeight),
    runtime.appCtx.threeCamera.isOrthographicCamera
      ? runtime.applyOrthoFrame(
          runtime.appCtx.threeCamera.userData.frameSize || 10,
          runtime.appCtx.threeCamera.userData.viewportAspect,
        )
      : ((runtime.appCtx.threeCamera.aspect = runtime.appCtx.threeCamera.userData.viewportAspect),
        runtime.applyCameraFocalLength()),
    (!isViewportSizeUnchanged ||
      !projectionElementsSnapshot ||
      !projectionMatrixEquals(projectionElementsSnapshot, runtime.appCtx.threeCamera.projectionMatrix.elements)) &&
      runtime.refreshSceneRender()
}

/** 嵌入式舞台的投影矩阵快照缓冲（16 个元素，复用）。 */
const embedProjectionScratch = new Float32Array(16)

/** 逐帧分发的相机帧事件（嵌入舞台专用）。每帧 `new Event(...)` 是纯垃圾：这个事件不带任何数据、也不会被重投递，同一个实例重复 dispatch 是安全的。 */
const cameraFrameEvent = typeof Event === 'undefined' ? null : new Event('hb-i3d-camera-frame')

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
  ;(runtime.exportAspectLabelElement.textContent =
    ratioWidth <= 32 && ratioHeight <= 32
      ? ratioWidth + ' : ' + ratioHeight
      : (exportWidth / exportHeight).toFixed(2) + ' : 1'),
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
  runtime.appCtx.threeRenderer.setPixelRatio(previewPixelRatio),
    runtime.appCtx.threeRenderer.setSize(canvasClientWidth, canvasClientHeight, false),
    (runtime.appCtx.threeCamera.userData.viewportAspect = canvasAspect),
    runtime.appCtx.threeCamera.isOrthographicCamera
      ? runtime.applyOrthoFrame(
          runtime.appCtx.threeCamera.userData.frameSize || 10,
          canvasAspect,
          runtime.appCtx.threeCamera,
        )
      : ((runtime.appCtx.threeCamera.aspect = canvasAspect), runtime.applyCameraFocalLength()),
    runtime.appCtx.orbitControls.update(),
    runtime.refreshSceneRender()
}

export function syncCanvasSizeInputs(runtime: StudioAppRuntime) {
  runtime.refreshCanvasSizeUi(), requestAnimationFrame(() => requestAnimationFrame(runtime.resizeRenderCanvas))
}

export function handleCanvasSizeInput(runtime: StudioAppRuntime, dimensionName: any, shouldCommitSize = false) {
  const inputDimensionValue = Number(
    (dimensionName === 'width' ? runtime.exportWidthInput : runtime.exportHeightInput).value,
  )
  if (!Number.isFinite(inputDimensionValue) || inputDimensionValue <= 0) return
  let nextCanvasWidth = dimensionName === 'width' ? inputDimensionValue : Number(runtime.exportWidthInput.value),
    nextCanvasHeight = dimensionName === 'height' ? inputDimensionValue : Number(runtime.exportHeightInput.value)
  ;(nextCanvasWidth =
    Number.isFinite(nextCanvasWidth) && nextCanvasWidth > 0 ? nextCanvasWidth : runtime.defaultExportWidth),
    (nextCanvasHeight =
      Number.isFinite(nextCanvasHeight) && nextCanvasHeight > 0 ? nextCanvasHeight : runtime.defaultExportHeight),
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
          : (nextCanvasWidth = Math.round(clamp(nextCanvasHeight * runtime.appCtx.exportAspectRatio, 320, 4096)))),
    shouldCommitSize
      ? ((nextCanvasWidth = Math.round(clamp(nextCanvasWidth, 320, 4096))),
        (nextCanvasHeight = Math.round(clamp(nextCanvasHeight, 320, 4096))),
        (runtime.exportWidthInput.value = String(nextCanvasWidth)),
        (runtime.exportHeightInput.value = String(nextCanvasHeight)))
      : runtime.exportLockRatioInput.checked &&
        (dimensionName === 'width'
          ? (runtime.exportHeightInput.value = String(nextCanvasHeight))
          : (runtime.exportWidthInput.value = String(nextCanvasWidth))),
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
  window.clearTimeout(runtime.appCtx.shadowPrepareTimeoutId),
    (runtime.appCtx.shadowPrepareTimeoutId = null),
    (runtime.appCtx.isShadowPreparing = runtime.appCtx.isShadowFrozen = false),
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
  const renderPixelRatio = runtime.computeRenderPixelRatio(true)
  renderPixelRatio >= runtime.computeRenderPixelRatio(false) ||
    runtime.appCtx.shadowAtlasCanvas.matches(renderPixelRatio) ||
    (runtime.appCtx.shadowPrepareTimeoutId = window.setTimeout(() => {
      ;(runtime.appCtx.shadowPrepareTimeoutId = null),
        !runtime.appCtx.isRenderSuppressed &&
          !runtime.appCtx.isShadowPreparing &&
          !document.hidden &&
          runtime.appCtx.isHighDetailQuality &&
          runtime.appCtx.shadowAtlasCanvas.prepare(runtime.computeRenderPixelRatio(true))
    }, 250))
}

/** presented 前的 shader 预热（B12）。 */

/** 只依赖 compile 的最小渲染器契约，避免把 three 类型拖进宿主侧构建。 */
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

/** 在空闲时段预热 scene/camera 的 program；返回取消函数（渲染器销毁时调用）。失败静默：预热只影响流畅度，任何异常都不应打断渲染器初始化。 */
function scheduleShaderWarmup({ renderer, scene, camera, idleTimeoutMs = 1200 }: ShaderWarmupOptions): () => void {
  if (typeof renderer?.compile !== 'function') return () => {}
  const idleGlobal = idleCapableGlobal()
  let canceled = false
  let idleCallbackId: number | null = null
  const runWarmup = () => {
    idleCallbackId = null
    if (canceled) return
    try {
      // 不再走 `compileAsync`：它内部会一次性同步 compile 整场景，是 GPU 进程最容易被判超时的一笔提交。
      // 改为分片编译并在批间等待 program 就绪，与外部模型 / 灯光预编译共用同一条串行队列。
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
