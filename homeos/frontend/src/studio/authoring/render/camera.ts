import { type StudioAppRuntime } from '../runtime/studio-app-runtime'
import * as ns2 from '/static/vendor/three/0.187.0/three.module.min.js'
import { clamp as clamp2 } from '../plan/geometry'
import { syncControlValue as syncControlValue2 } from '../ui/ui-controls'
import { finite as finite2 } from '../loaders/studio-normalization'
import { type CameraSnapshotOptions, type CameraModeOptions, type CameraViewChangeOptions } from '../studio-app-types'
import {
  MAX_CAMERA_POLAR_ANGLE as MAX_CAMERA_POLAR_ANGLE2,
  CAMERA_FRAME_SIZE_DEFAULT,
  CAMERA_FRAME_SIZE_MAX,
  CAMERA_FRAME_SIZE_MIN,
  clampCameraFocalLength,
  clampCameraZoom,
  clampFrameSize,
  constrainCameraPosition as constrainCameraPosition2,
  ORBIT_MAX_ZOOM,
  ORBIT_MIN_ZOOM,
  orthoFrustumBounds,
} from '../scene/studio-camera-constraints'
import { OrbitControls as OrbitControls2 } from '/static/vendor/three/0.187.0/OrbitControls.js'
import { createStudioOrbitControls } from '../studio-orbit-controls'
import { normalizeActiveExportPresetSlot as normalizeActiveExportPresetSlot2 } from '../export/export-presets'

export function cameraSettings(runtime: StudioAppRuntime) {
  return runtime.getPreviewFloorMode() === 'all'
    ? runtime.appCtx.studioProject.combinedCameraSettings
    : runtime.appCtx.studioState.settings
}

export function getCameraMode(runtime: StudioAppRuntime) {
  const settingsMode = runtime.cameraSettings()?.cameraMode
  if (settingsMode === 'perspective' || settingsMode === 'orthographic') return settingsMode
  // 设置还没就绪（草稿未加载）时不能再编一个默认值：直接问相机对象。
  // 否则会出现「按钮说透视、画面是正交」，而 `setCameraMode` 的模式比对是看相机的，
  // 两者不一致时按钮点了像没反应。
  return runtime.appCtx?.threeCamera && !runtime.appCtx.threeCamera.isPerspectiveCamera ? 'orthographic' : 'perspective'
}

export function getCameraView(runtime: StudioAppRuntime) {
  return runtime.cameraSettings()?.cameraView === 'top' ? 'top' : 'free'
}

export function getCameraTopRotation(runtime: StudioAppRuntime) {
  return (((Math.round(finite2(runtime.cameraSettings()?.cameraTopRotation, 0) / 90) * 90) % 360) + 360) % 360
}

export function buildCameraUpVector(runtime: StudioAppRuntime, topRotationDegrees = runtime.getCameraTopRotation()) {
  const degToRad3 = ns2.MathUtils.degToRad(topRotationDegrees)
  return new ns2.Vector3(Math.sin(degToRad3), 0, -Math.cos(degToRad3))
}

export function getCameraFocalLength(runtime: StudioAppRuntime) {
  return clampCameraFocalLength(runtime.cameraSettings()?.cameraFocalLength)
}

export function syncCameraModeControls(runtime: StudioAppRuntime, cameraMode = runtime.getCameraMode()) {
  for (const cameraModeButton of runtime.cameraModeControls) {
    const isCameraModeActive = cameraModeButton.dataset.cameraMode === cameraMode
    // 选中态与 `aria-pressed` 必须同帧落盘：导出弹窗里的投影按钮没有 `aria-pressed`，
    // 读屏用户会一直拿到「都没选」的状态（预览头部的按钮本来就有这个属性）。
    cameraModeButton.classList.toggle('active', isCameraModeActive)
    cameraModeButton.setAttribute('aria-pressed', String(isCameraModeActive))
  }
  runtime.syncCameraFocalLengthControl(cameraMode)
}

export function syncCameraViewControls(runtime: StudioAppRuntime, cameraView = runtime.getCameraView()) {
  for (const cameraViewButton of runtime.cameraViewControls) {
    const isCameraViewActive = cameraViewButton.dataset.cameraView === cameraView
    cameraViewButton.classList.toggle('active', isCameraViewActive),
      cameraViewButton.setAttribute('aria-pressed', String(isCameraViewActive))
  }
  for (const cameraViewDependentButton of runtime.cameraRotateTopControls)
    cameraViewDependentButton.disabled = cameraView !== 'top'
}

export function syncCameraFocalLengthControl(runtime: StudioAppRuntime, cameraModeName = runtime.getCameraMode()) {
  for (const focalLengthInput of runtime.cameraFocalLengthControls)
    syncControlValue2(focalLengthInput, Math.round(runtime.getCameraFocalLength())),
      (focalLengthInput.disabled = cameraModeName !== 'perspective'),
      focalLengthInput.closest('.camera-focal-control')?.classList.toggle('is-disabled', focalLengthInput.disabled)
}

export function applyCameraFocalLength(
  runtime: StudioAppRuntime,
  targetCamera = runtime.appCtx.threeCamera,
  focalLengthValue = runtime.getCameraFocalLength(),
) {
  // 正交相机没有视锥张角：setFocalLength 不存在，写进去只会让人以为「生效了」。
  targetCamera?.isPerspectiveCamera && targetCamera.setFocalLength(clampCameraFocalLength(focalLengthValue))
}

export function captureCameraView(runtime: StudioAppRuntime) {
  return runtime.getPreviewFloorMode() === 'all'
    ? runtime.appCtx.studioProject?.combinedFixedCameraView
    : runtime.appCtx.studioState.settings?.fixedCameraView
}

export function storeFixedCameraView(runtime: StudioAppRuntime, cameraViewSnapshot: any) {
  runtime.getPreviewFloorMode() === 'all'
    ? (runtime.appCtx.studioProject.combinedFixedCameraView = cameraViewSnapshot)
    : (runtime.appCtx.studioState.settings.fixedCameraView = cameraViewSnapshot)
}

export function updateCameraPlanes(
  runtime: StudioAppRuntime,
  planeCamera = runtime.appCtx.threeCamera,
  planeTarget = runtime.appCtx.orbitControls?.target,
) {
  if (!planeCamera || !planeTarget) return false
  const cameraTargetDistance = Math.max(planeCamera.position.distanceTo(planeTarget), 1),
    computedCameraNear = planeCamera.isPerspectiveCamera
      ? clamp2(cameraTargetDistance * runtime.cameraNearFactor, runtime.minCameraNear, runtime.maxCameraNear)
      : 0.02,
    computedCameraFar = Math.max(cameraTargetDistance * (planeCamera.isPerspectiveCamera ? 6 : 5), 100)
  return Math.abs(planeCamera.near - computedCameraNear) < 0.000001 &&
    Math.abs(planeCamera.far - computedCameraFar) < 0.0001
    ? false
    : ((planeCamera.near = computedCameraNear),
      (planeCamera.far = computedCameraFar),
      planeCamera.updateProjectionMatrix(),
      true)
}

export function computeVisibleHeight(_runtime: StudioAppRuntime, heightCamera: any, heightTarget: any) {
  if (heightCamera?.isOrthographicCamera)
    return Math.abs(heightCamera.top - heightCamera.bottom) / Math.max(heightCamera.zoom || 1, 0.000001)
  if (heightCamera?.isPerspectiveCamera) {
    const cameraDistance = Math.max(heightCamera.position.distanceTo(heightTarget), 0.0001),
      degToRad4 = ns2.MathUtils.degToRad(heightCamera.getEffectiveFOV())
    return 2 * cameraDistance * Math.tan(degToRad4 / 2)
  }
  return CAMERA_FRAME_SIZE_DEFAULT
}

export function adjustFrameSize(
  _runtime: StudioAppRuntime,
  visibleHeight: any,
  viewportAspectRatio = 1,
  cameraZoomFactor = 1,
) {
  const clampedAspect = Math.max(finite2(viewportAspectRatio, 1), 0.1),
    clampedZoom = clampCameraZoom(cameraZoomFactor)
  return Math.min(
    CAMERA_FRAME_SIZE_MAX,
    Math.max(
      CAMERA_FRAME_SIZE_MIN,
      Math.max(finite2(visibleHeight, CAMERA_FRAME_SIZE_DEFAULT), 0.000001) * Math.min(1, clampedAspect) * clampedZoom,
    ),
  )
}

/**
 * 正交视锥的**短边**（世界单位，米）—— 唯一的 frameSize 语义。
 *
 * 正交相机上直接读 `userData.frameSize`（它由 `applyOrthoFrame` 写入，与 zoom 无关）；
 * 透视相机则由「可见高 × min(1, 宽高比)」推导。写入侧一律用本函数，
 * 恢复侧一律交给 `applyOrthoFrame` + 相机 zoom，不要再出现「除以 zoom」的第二套值。
 */
export function computeFrameSize(runtime: StudioAppRuntime, frameCamera: any, frameTarget: any) {
  const storedFrameSize = Number(frameCamera?.userData?.frameSize)
  if (frameCamera?.isOrthographicCamera && Number.isFinite(storedFrameSize) && storedFrameSize > 0)
    return clampFrameSize(storedFrameSize)
  const cameraAspect = frameCamera?.userData?.viewportAspect || frameCamera?.aspect || 1,
    cameraZoom = frameCamera?.isOrthographicCamera ? Math.max(frameCamera.zoom || 1, 0.000001) : 1
  return runtime.adjustFrameSize(runtime.computeVisibleHeight(frameCamera, frameTarget), cameraAspect, cameraZoom)
}

export function resolveFrameSize(
  runtime: StudioAppRuntime,
  cameraViewSettings: any,
  targetAspect: any,
  targetZoom = 1,
) {
  const settingsFrameSize = Number(cameraViewSettings?.frameSize)
  return Number.isFinite(settingsFrameSize) && settingsFrameSize > 0
    ? clampFrameSize(settingsFrameSize)
    : runtime.adjustFrameSize(cameraViewSettings?.visibleHeight, targetAspect, targetZoom)
}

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
      // frameSize 与 zoom 分开存：前者是视锥短边（与 zoom 无关），后者是取景倍率。
      // 只存「有效高」会让恢复端在 zoom≠1 时差一个 zoom 倍，且与后端/预设的区间对不上。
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
  const cs2 = runtime.captureCameraView()
  if (!cs2 || !runtime.appCtx.threeCamera || !runtime.appCtx.orbitControls) return
  const hasModeChanged = cs2.mode !== runtime.getCameraMode(),
    hasViewChanged = cs2.view !== runtime.getCameraView(),
    hasRotationChanged = cs2.topRotation !== runtime.getCameraTopRotation(),
    hasFocalLengthChanged =
      cs2.focalLength !== null && Math.abs(cs2.focalLength - runtime.getCameraFocalLength()) > 1e-8,
    shouldRecordChange = snapshotOptions.recordChange !== false
  ;(hasModeChanged || hasViewChanged || hasRotationChanged || hasFocalLengthChanged) &&
    shouldRecordChange &&
    runtime.deselectAll()
  const ut2 = runtime.cameraSettings()
  // cameraMode 由 `setCameraMode` 写（唯一真源），这里只落另外三项。
  ;(ut2.cameraView = cs2.view),
    (ut2.cameraTopRotation = cs2.topRotation),
    cs2.focalLength !== null && (ut2.cameraFocalLength = cs2.focalLength),
    runtime.setCameraMode(cs2.mode, {
      preserveView: false,
    })
  const snapshotTargetVector = new ns2.Vector3(cs2.target.x, cs2.target.y, cs2.target.z)
  // zoom 也要跟着快照还原：只恢复 frameSize 会让「放大到 3 倍」在重开后回到 1 倍。
  const snapshotZoom = clampCameraZoom(cs2.zoom)
  runtime.appCtx.threeCamera.position.set(cs2.position.x, cs2.position.y, cs2.position.z),
    runtime.appCtx.threeCamera.up.copy(
      cs2.view === 'top' ? runtime.buildCameraUpVector(cs2.topRotation) : new ns2.Vector3(0, 1, 0),
    ),
    (runtime.appCtx.threeCamera.userData.viewportAspect ||= Math.max(
      runtime.selectElement('#preview-3d').clientWidth / Math.max(runtime.selectElement('#preview-3d').clientHeight, 1),
      0.1,
    ))
  const ds2 = runtime.resolveFrameSize(cs2, runtime.appCtx.threeCamera.userData.viewportAspect, snapshotZoom)
  if (
    ((runtime.appCtx.threeCamera.userData.frameSize = ds2),
    (runtime.appCtx.threeCamera.userData.cameraView = cs2.view),
    (runtime.appCtx.threeCamera.userData.topRotation = cs2.topRotation),
    (runtime.appCtx.threeCamera.zoom = snapshotZoom),
    runtime.appCtx.threeCamera.isPerspectiveCamera
      ? ((runtime.appCtx.threeCamera.aspect = runtime.appCtx.threeCamera.userData.viewportAspect),
        cs2.focalLength !== null
          ? runtime.applyCameraFocalLength(runtime.appCtx.threeCamera, cs2.focalLength)
          : ((runtime.appCtx.threeCamera.fov = cs2.fov),
            runtime.appCtx.threeCamera.updateProjectionMatrix(),
            (ut2.cameraFocalLength = clampCameraFocalLength(runtime.appCtx.threeCamera.getFocalLength()))))
      : runtime.applyOrthoFrame(ds2, runtime.appCtx.threeCamera.userData.viewportAspect, runtime.appCtx.threeCamera),
    runtime.updateCameraPlanes(runtime.appCtx.threeCamera, snapshotTargetVector),
    runtime.appCtx.threeCamera.lookAt(snapshotTargetVector),
    runtime.appCtx.threeCamera.updateProjectionMatrix(),
    runtime.appCtx.orbitControls.target.copy(snapshotTargetVector),
    runtime.requestStudioRender(),
    runtime.appCtx.orbitControls.update(),
    runtime.syncCameraModeControls(cs2.mode),
    runtime.syncCameraViewControls(cs2.view),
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
    qn2 = runtime.getCameraTopRotation()
  if ((runtime.syncCameraViewControls(cameraViewName), !runtime.appCtx.threeCamera || !runtime.appCtx.orbitControls))
    return
  if (
    runtime.appCtx.threeCamera.userData.cameraView === cameraViewName &&
    (cameraViewName !== 'top' || runtime.appCtx.threeCamera.userData.topRotation === qn2) &&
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
    bo2 = runtime.computeVisibleHeight(runtime.appCtx.threeCamera, clone),
    wf2 = runtime.computeFrameSize(runtime.appCtx.threeCamera, clone),
    cameraTopDistance = Math.max(runtime.appCtx.threeCamera.position.distanceTo(clone), 8)
  if (
    (runtime.appCtx.threeCamera.up.copy(runtime.buildCameraUpVector(qn2)),
    runtime.appCtx.threeCamera.isPerspectiveCamera)
  ) {
    runtime.applyCameraFocalLength()
    const degToRad5 = ns2.MathUtils.degToRad(runtime.appCtx.threeCamera.getEffectiveFOV()),
      cameraFreeDistance = Math.max(bo2 / (2 * Math.tan(degToRad5 / 2)), 8)
    runtime.appCtx.threeCamera.position.set(clone.x, clone.y + cameraFreeDistance, clone.z)
  } else
    runtime.applyOrthoFrame(wf2, runtime.appCtx.threeCamera.userData.viewportAspect || 1, runtime.appCtx.threeCamera),
      runtime.appCtx.threeCamera.position.set(clone.x, clone.y + cameraTopDistance, clone.z)
  ;(runtime.appCtx.threeCamera.userData.frameSize = wf2),
    (runtime.appCtx.threeCamera.userData.cameraView = 'top'),
    (runtime.appCtx.threeCamera.userData.topRotation = qn2),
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
  // 投影的唯一写入口：其余地方只读 `getCameraMode()`。少了这次回写，相机会切、UI 会翻，
  // 但 settings 仍停在旧值 —— 随后切楼层 / 恢复视角会按旧值重建，看起来像「自己变回去了」。
  const modeSettings = runtime.cameraSettings()
  modeSettings && (modeSettings.cameraMode = cameraModeValue)
  if ((runtime.syncCameraModeControls(cameraModeValue), !runtime.appCtx.threeRenderer)) return
  if ((cameraModeValue === 'perspective') == !!runtime.appCtx.threeCamera?.isPerspectiveCamera) {
    // 幂等分支也要同步控件：调用方可能是「设置变了、相机已经同型」（草稿加载、导出往返），
    // 此时焦段控件的可用性仍要跟着投影刷新。
    runtime.syncCameraModeControls(cameraModeValue), runtime.applyCameraFocalLength(), runtime.requestStudioRender()
    return
  }
  const shouldPreserveView = modeChangeOptions.preserveView !== false,
    previousCamera = runtime.appCtx.threeCamera,
    previousCameraTarget = runtime.appCtx.orbitControls?.target.clone() || new ns2.Vector3(0, 0.6, 0),
    sub = previousCamera ? previousCamera.position.clone().sub(previousCameraTarget) : new ns2.Vector3(1.12, 1.42, 1.2),
    defaultCameraDistance = Math.max(sub.length(), 2),
    normalize = sub.lengthSq() > 1e-8 ? sub.normalize() : new ns2.Vector3(1.12, 1.42, 1.2).normalize(),
    newCameraAspect =
      previousCamera?.userData.viewportAspect ||
      Math.max(
        runtime.selectElement('#preview-3d').clientWidth /
          Math.max(runtime.selectElement('#preview-3d').clientHeight, 1),
        0.1,
      ),
    bo3 =
      shouldPreserveView && previousCamera
        ? runtime.computeVisibleHeight(previousCamera, previousCameraTarget)
        : previousCamera?.userData.frameSize || 10,
    oc2 =
      shouldPreserveView && previousCamera
        ? runtime.adjustFrameSize(bo3, newCameraAspect)
        : previousCamera?.userData.frameSize || 10
  if ((runtime.appCtx.orbitControls?.dispose(), cameraModeValue === 'perspective')) {
    ;(runtime.appCtx.threeCamera = new ns2.PerspectiveCamera(36, newCameraAspect, 0.02, 200)),
      runtime.applyCameraFocalLength(runtime.appCtx.threeCamera)
    const computedCameraDistance =
        bo3 / (2 * Math.tan(ns2.MathUtils.degToRad(runtime.appCtx.threeCamera.getEffectiveFOV()) / 2)),
      cameraPlacementDistance = shouldPreserveView ? computedCameraDistance : defaultCameraDistance
    runtime.appCtx.threeCamera.position
      .copy(previousCameraTarget)
      .addScaledVector(normalize, Math.max(cameraPlacementDistance, 2))
  } else
    (runtime.appCtx.threeCamera = new ns2.OrthographicCamera(-5, 5, 5, -5, 0.02, 200)),
      runtime.appCtx.threeCamera.position.copy(previousCameraTarget).addScaledVector(normalize, defaultCameraDistance),
      runtime.applyOrthoFrame(oc2, newCameraAspect, runtime.appCtx.threeCamera)
  runtime.appCtx.threeCamera.layers.enable(runtime.lampsLayerIndex),
    (runtime.appCtx.threeCamera.userData.viewportAspect = newCameraAspect),
    (runtime.appCtx.threeCamera.userData.frameSize = oc2),
    (runtime.appCtx.threeCamera.userData.cameraView = previousCamera?.userData.cameraView || 'free'),
    (runtime.appCtx.threeCamera.userData.topRotation = previousCamera?.userData.topRotation || 0),
    runtime.appCtx.threeCamera.up.copy(previousCamera?.up || new ns2.Vector3(0, 1, 0)),
    runtime.updateCameraPlanes(runtime.appCtx.threeCamera, previousCameraTarget),
    runtime.appCtx.threeCamera.lookAt(previousCameraTarget),
    runtime.appCtx.threeCamera.updateProjectionMatrix(),
    (runtime.appCtx.orbitControls = runtime.createOrbitControls(runtime.appCtx.threeCamera)),
    runtime.appCtx.orbitControls.target.copy(previousCameraTarget),
    // 新建的 controls 带的是默认 zoom 区间（0.35..6）：相机当前 zoom 落在区间外时
    // 一滚轮就会被拽回边界。与 `buildCameraPose` 同口径，只把区间撑到包含当前值，
    // 不放宽默认范围本身。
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

export function applyOrthoFrame(
  runtime: StudioAppRuntime,
  orthoFrameSize: any,
  orthoFrameAspect: any,
  orthoFrameCamera = runtime.appCtx.threeCamera,
) {
  if (!orthoFrameCamera?.isOrthographicCamera) return
  const bounds = orthoFrustumBounds(orthoFrameSize, orthoFrameAspect)
  ;(orthoFrameCamera.left = bounds.left),
    (orthoFrameCamera.right = bounds.right),
    (orthoFrameCamera.top = bounds.top),
    (orthoFrameCamera.bottom = bounds.bottom),
    orthoFrameCamera.updateProjectionMatrix()
}

export function captureOverviewCamera(runtime: StudioAppRuntime) {
  return !runtime.appCtx.threeCamera || !runtime.appCtx.orbitControls
    ? null
    : {
        mode: runtime.appCtx.threeCamera.isPerspectiveCamera ? 'perspective' : 'orthographic',
        cameraView: runtime.appCtx.threeCamera.userData.cameraView || runtime.getCameraView(),
        topRotation: runtime.appCtx.threeCamera.userData.topRotation || 0,
        position: runtime.appCtx.threeCamera.position.clone(),
        target: runtime.appCtx.orbitControls.target.clone(),
        up: runtime.appCtx.threeCamera.up.clone(),
        zoom: runtime.appCtx.threeCamera.zoom,
        visibleHeight: runtime.computeVisibleHeight(runtime.appCtx.threeCamera, runtime.appCtx.orbitControls.target),
        frameSize: runtime.computeFrameSize(runtime.appCtx.threeCamera, runtime.appCtx.orbitControls.target),
        viewportAspect: runtime.appCtx.threeCamera.userData.viewportAspect || 1,
        fov: runtime.appCtx.threeCamera.isPerspectiveCamera ? runtime.appCtx.threeCamera.fov : 36,
        // 焦段要随快照走：自动导图的组件属性只在创建时写过一次，之后不会再更新。
        focalLength: runtime.getCameraFocalLength(),
        near: runtime.appCtx.threeCamera.near,
        far: runtime.appCtx.threeCamera.far,
      }
}

export function applyCameraState(
  runtime: StudioAppRuntime,
  cameraStateSnapshot: any,
  stateViewportAspect = cameraStateSnapshot?.viewportAspect || 1,
) {
  // 归一化后的快照是普通对象（{x,y,z}）。three 的 `lookAt()` 只认 Vector3，
  // 传普通对象会写出 NaN 四元数（后续 orbitControls.update 才会修回来），这里先转一次。
  const stateTargetValue = cameraStateSnapshot?.target
  const stateTarget =
    stateTargetValue?.isVector3 === true
      ? stateTargetValue
      : Array.isArray(stateTargetValue)
        ? new ns2.Vector3().fromArray(stateTargetValue)
        : new ns2.Vector3().copy(stateTargetValue || { x: 0, y: 0, z: 0 })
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
    // 投影切换会写 settings，但 view / topRotation / 焦段只在下面按快照落一次，
    // 漏掉任何一项都会让「设置 vs 相机」再次分叉（总览 ↔ 楼层就是这条路径）。
    stateSettings && (stateSettings.cameraView = cameraStateSnapshot.cameraView === 'top' ? 'top' : 'free'),
    stateSettings &&
      (stateSettings.cameraTopRotation =
        (((Math.round(finite2(cameraStateSnapshot.topRotation, 0) / 90) * 90) % 360) + 360) % 360),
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
  const Xi2 = runtime.appCtx.isAdaptiveRenderPaused
  if (
    (runtime.resetFrameSamples(),
    (runtime.appCtx.isRenderSuppressed = false),
    runtime.handleInteractionEnded(),
    (runtime.appCtx.isAdaptiveRenderPaused = false),
    (runtime.appCtx.samplingWindowStartMs = 0),
    runtime.requestStudioRender(),
    window.clearTimeout(runtime.appCtx.rendererRestoreTimeoutId),
    !Xi2)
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
    OrbitControls2,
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
    (orbitControlsHandle.maxPolarAngle = MAX_CAMERA_POLAR_ANGLE2),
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
        (orbitControlsHandle.maxPolarAngle = Math.min(orbitControlsHandle.maxPolarAngle, MAX_CAMERA_POLAR_ANGLE2)),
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
        constrainCameraPosition2(orbitCamera.position, orbitControlsHandle.target)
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
      const activePresetSlot = normalizeActiveExportPresetSlot2(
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
