/** Camera view/frame helpers extracted from render.ts (2026-12-10 godfile slim). */
import type { StudioAppRuntime } from '../app-runtime/contract'
import * as ns2 from '/static/vendor/three/0.187.0/three.module.min.js'
import { clamp as clamp2 } from '../plan/geometry'
import { syncControlValue as syncControlValue2 } from '../editor-ui/controls'
import { finite as finite2 } from '../loaders/normalization'
import {
  CAMERA_FRAME_SIZE_DEFAULT,
  CAMERA_FRAME_SIZE_MAX,
  CAMERA_FRAME_SIZE_MIN,
  clampCameraFocalLength,
  clampCameraZoom,
  clampFrameSize,
  orthoFrustumBounds,
} from '../scene/camera-constraints'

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
