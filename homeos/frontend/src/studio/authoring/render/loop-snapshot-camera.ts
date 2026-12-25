/** 渲染循环切片：正交/透视快照相机同步 + 相机画框距离（从 render.ts 拆出，行为不变）。 */

import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'
import type { StudioRenderContext } from '../app/app-resources'
import type { StudioAppContext } from '../app/app-context'

export function createSnapshotCameraSync(appCtx: StudioAppContext, ctx: StudioRenderContext) {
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
  return { projectedScreenPoint, computeCameraFrameDistance, syncSnapshotCamera }
}
