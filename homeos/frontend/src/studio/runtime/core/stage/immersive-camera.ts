/**
 * 沉浸式 3D 交互的相机变换：以当前户型环绕中心为基准，按沉浸缩放比例
 * 调整相机位置 / 目标，并把缩放倍率同步到 `zoom`。
 *
 * 与上游 `Lh(three, pose, center, scale)` 一致：
 * - 先沿「水平视线分量」向环绕中心平移，使画面左右居中；
 * - 沿「上下方向」只收回 `1 - 1/g`，保持上下位置基本不变（100% 保持原大小，110% 放大 10%）；
 * - 缩放比例夹在 50%..150%，非法值回落 110%。
 */
export function immersiveCamera(three: any, cameraPose: any, orbitCenter: any, immersiveScale = 110) {
  if (!cameraPose || !orbitCenter?.length || !orbitCenter.every(Number.isFinite)) return cameraPose
  const zoomFactor =
      Number.isFinite(immersiveScale) && immersiveScale >= 50 && immersiveScale <= 150 ? immersiveScale / 100 : 1.1,
    cameraPosition = new three.Vector3().fromArray(cameraPose.position),
    cameraTarget = new three.Vector3().fromArray(cameraPose.target),
    viewDirection = cameraPosition.clone().sub(cameraTarget).normalize(),
    horizontalAxis = new three.Vector3().fromArray(cameraPose.up || [0, 1, 0]).cross(viewDirection)
  if (horizontalAxis.lengthSq() < 1e-12) return cameraPose
  horizontalAxis.normalize()
  const verticalAxis = viewDirection.clone().cross(horizontalAxis),
    centerOffset = new three.Vector3().fromArray(orbitCenter).sub(cameraTarget),
    shift = horizontalAxis
      .multiplyScalar(centerOffset.dot(horizontalAxis))
      .addScaledVector(verticalAxis, centerOffset.dot(verticalAxis) * (1 - 1 / zoomFactor))
  return {
    ...cameraPose,
    position: cameraPosition.add(shift).toArray(),
    target: cameraTarget.add(shift).toArray(),
    zoom: cameraPose.zoom * zoomFactor,
  }
}
