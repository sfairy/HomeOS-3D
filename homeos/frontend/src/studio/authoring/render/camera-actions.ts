import type { StudioAppRuntime } from '../app/runtime/contract'
import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'
import { finite } from '../loaders/normalization'
import type { CameraModeOptions, CameraSnapshotOptions, CameraViewChangeOptions } from '../app/app-types'
import {
  MAX_CAMERA_POLAR_ANGLE,
  ORBIT_MAX_ZOOM,
  ORBIT_MIN_ZOOM,
  clampCameraFocalLength,
  clampCameraZoom,
  constrainCameraPosition,
} from '../scene/camera-constraints'
import { OrbitControls } from '/static/vendor/three/0.188.0/OrbitControls.js'
import { createStudioOrbitControls } from '../app/app-resources'
import { normalizeActiveExportPresetSlot } from '../export/presets'
import { beginInteractionQualityGesture, scheduleInteractionQualityRestore } from './stats'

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
    runtime.exportStatusElement.textContent = cameraViewLabel + '已保存'
    await runtime.flushAutosave()
    runtime.showToast(cameraViewLabel + '已保存。')
    return
  }
  runtime.markDocumentDirty()
  window.clearTimeout(runtime.appCtx.autosaveTimeoutId)
  runtime.appCtx.autosaveTimeoutId = null
  await runtime.flushAutosave()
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
  cameraSettingsSnapshot.cameraView = capturedView.view
  cameraSettingsSnapshot.cameraTopRotation = capturedView.topRotation
  capturedView.focalLength !== null && (cameraSettingsSnapshot.cameraFocalLength = capturedView.focalLength)
  runtime.setCameraMode(capturedView.mode, {
    preserveView: false,
  })
  const snapshotTargetVector = new THREE.Vector3(capturedView.target.x, capturedView.target.y, capturedView.target.z)
  // zoom 也要跟着快照还原：只恢复 frameSize 会让「放大到 3 倍」在重开后回到 1 倍。
  const snapshotZoom = clampCameraZoom(capturedView.zoom)
  runtime.appCtx.threeCamera.position.set(capturedView.position.x, capturedView.position.y, capturedView.position.z)
  runtime.appCtx.threeCamera.up.copy(
    capturedView.view === 'top' ? runtime.buildCameraUpVector(capturedView.topRotation) : new THREE.Vector3(0, 1, 0),
  )
  runtime.appCtx.threeCamera.userData.viewportAspect ||= Math.max(
    runtime.selectElement('#preview-3d').clientWidth / Math.max(runtime.selectElement('#preview-3d').clientHeight, 1),
    0.1,
  )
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
  } else {
    runtime.applyOrthoFrame(
      computedFrameSize,
      runtime.appCtx.threeCamera.userData.viewportAspect || 1,
      runtime.appCtx.threeCamera,
    )
    runtime.appCtx.threeCamera.position.set(clone.x, clone.y + cameraTopDistance, clone.z)
  }
  runtime.appCtx.threeCamera.userData.frameSize = computedFrameSize
  runtime.appCtx.threeCamera.userData.cameraView = 'top'
  runtime.appCtx.threeCamera.userData.topRotation = cameraTopRotation
  runtime.updateCameraPlanes(runtime.appCtx.threeCamera, clone)
  runtime.appCtx.threeCamera.lookAt(clone)
  runtime.appCtx.threeCamera.updateProjectionMatrix()
  runtime.appCtx.orbitControls.target.copy(clone)
  runtime.requestStudioRender()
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
    runtime.syncCameraModeControls(cameraModeValue)
    runtime.applyCameraFocalLength()
    runtime.requestStudioRender()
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
    runtime.appCtx.threeCamera = new THREE.PerspectiveCamera(36, newCameraAspect, 0.02, 200)
    runtime.applyCameraFocalLength(runtime.appCtx.threeCamera)
    const computedCameraDistance =
        previousVisibleHeight /
        (2 * Math.tan(THREE.MathUtils.degToRad(runtime.appCtx.threeCamera.getEffectiveFOV()) / 2)),
      cameraPlacementDistance = shouldPreserveView ? computedCameraDistance : defaultCameraDistance
    runtime.appCtx.threeCamera.position
      .copy(previousCameraTarget)
      .addScaledVector(normalize, Math.max(cameraPlacementDistance, 2))
  } else {
    runtime.appCtx.threeCamera = new THREE.OrthographicCamera(-5, 5, 5, -5, 0.02, 200)
    runtime.appCtx.threeCamera.position.copy(previousCameraTarget).addScaledVector(normalize, defaultCameraDistance)
    runtime.applyOrthoFrame(adjustedFrameSize, newCameraAspect, runtime.appCtx.threeCamera)
  }
  runtime.appCtx.threeCamera.layers.enable(runtime.lampsLayerIndex)
  runtime.appCtx.threeCamera.userData.viewportAspect = newCameraAspect
  runtime.appCtx.threeCamera.userData.frameSize = adjustedFrameSize
  runtime.appCtx.threeCamera.userData.cameraView = previousCamera?.userData.cameraView || 'free'
  runtime.appCtx.threeCamera.userData.topRotation = previousCamera?.userData.topRotation || 0
  runtime.appCtx.threeCamera.up.copy(previousCamera?.up || new THREE.Vector3(0, 1, 0))
  runtime.updateCameraPlanes(runtime.appCtx.threeCamera, previousCameraTarget)
  runtime.appCtx.threeCamera.lookAt(previousCameraTarget)
  runtime.appCtx.threeCamera.updateProjectionMatrix()
  runtime.appCtx.orbitControls = runtime.createOrbitControls(runtime.appCtx.threeCamera)
  runtime.appCtx.orbitControls.target.copy(previousCameraTarget)
  // 新建的 controls 带的是默认 zoom 区间（0.35..6）：相机当前 zoom 落在区间外时一滚轮就会被拽回边界。与 `buildCameraPose` 同口径，只把区间撑到包含当前值，不放宽默认范围本身。
  runtime.appCtx.orbitControls.minZoom = Math.min(runtime.appCtx.orbitControls.minZoom, runtime.appCtx.threeCamera.zoom)
  runtime.appCtx.orbitControls.maxZoom = Math.max(runtime.appCtx.orbitControls.maxZoom, runtime.appCtx.threeCamera.zoom)
  runtime.requestStudioRender()
  ;(runtime.isEmbeddedStage && modeChangeOptions.deferControlUpdate === true) || runtime.appCtx.orbitControls.update()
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
  window.clearTimeout(runtime.appCtx.rendererRestoreTimeoutId)
  runtime.appCtx.rendererRestoreTimeoutId = null
  runtime.appCtx.isRenderSuppressed = true
  runtime.appCtx.isAdaptiveRenderPaused = hasShadowPreparePending || runtime.appCtx.isShadowFrozen
  runtime.appCtx.frameDurationSamples = []
  runtime.appCtx.samplingWindowStartMs = 0
  beginInteractionQualityGesture(runtime)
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
  // 交互期分级降档：松开后回闲稳定 300ms 再恢复，避免手势内来回升降档；未降档时这是空操作。
  scheduleInteractionQualityRestore(runtime)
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
  runtime.appCtx.rendererRestoreTimeoutId = null
  runtime.updateShadowState(false, {
    preserveLightCache: true,
  })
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
  orbitControlsHandle.enableDamping = true
  orbitControlsHandle.dampingFactor = 0.22
  orbitControlsHandle.minDistance = 2
  orbitControlsHandle.maxDistance = 100
  orbitControlsHandle.minZoom = ORBIT_MIN_ZOOM
  orbitControlsHandle.maxZoom = ORBIT_MAX_ZOOM
  orbitControlsHandle.maxPolarAngle = MAX_CAMERA_POLAR_ANGLE
  orbitControlsHandle.target.set(0, 0.6, 0)
  const bind = orbitControlsHandle.update.bind(orbitControlsHandle)
  return (
    (orbitControlsHandle.update = (deltaSeconds: any) => {
      orbitControlsHandle._quat.identity()
      orbitControlsHandle._quatInverse.identity()
      runtime.getCameraView() !== 'top' &&
        (!runtime.isEmbeddedStage ||
          orbitControlsHandle._sphericalDelta.theta ||
          orbitControlsHandle._sphericalDelta.phi) &&
        orbitCamera.up.set(0, 1, 0)
      orbitControlsHandle.maxPolarAngle = Math.min(orbitControlsHandle.maxPolarAngle, MAX_CAMERA_POLAR_ANGLE)
      orbitControlsHandle.minPolarAngle = Math.min(orbitControlsHandle.minPolarAngle, orbitControlsHandle.maxPolarAngle)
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
      runtime.updateCameraPlanes(orbitCamera, orbitControlsHandle.target)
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

export function updateMotionStats(runtime: StudioAppRuntime, motionTimestamp: any, isMotionActive: any) {
  runtime.isPerformanceDiagnostics &&
    ((runtime.diagnosticsState.motionActive = isMotionActive),
    isMotionActive || (runtime.diagnosticsState.lastMotionRenderAt = 0),
    runtime.flushGpuQueries(),
    runtime.publishRenderStats(motionTimestamp))
}

/** 渲染主循环：帧驱动、生命周期、空闲降质、反射探针、统计发布、灯光淡入淡出。这些环节共享同一份帧状态与同一处 rAF 调度，拆开后每加一个环节都要改 6 个文件。 */

/** 上下文丢失后等浏览器自己恢复的窗口；超过它基本可以认定 GPU 进程没能重建（Edge 会退化到 --use-gl=disabled）。 */
