/** 摄像头模型类型与标签高度（上游 `camera-models.js`）。标签/状态点的挂点高度 —— 户外机型有向下的俯仰角，标签不能简单按「安装高度 + 高度/2」算，要按俯仰把几何中心往下偏。 */

const OUTDOOR_CAMERA_MODEL_TYPE = 'outdoor-camera'

/** 参与「安防摄像头」流程的模型类型（面板列表、状态点、点选命中）。 */
export const CAMERA_MODEL_TYPES: ReadonlyArray<string> = Object.freeze(['camera', OUTDOOR_CAMERA_MODEL_TYPE])

interface CameraModelLike {
  type?: string
  elevation?: number
  height?: number
  depth?: number
  verticalRotation?: number
}

export function cameraLabelHeight(item: CameraModelLike | null | undefined): number {
  const elevation = Number(item?.elevation) || 0
  const height = Number(item?.height) || 0.3
  if (item?.type !== OUTDOOR_CAMERA_MODEL_TYPE) return elevation + height / 2
  const pitch = ((Number(item.verticalRotation) || 0) * Math.PI) / 180
  const depth = Number(item.depth) || 0.1717
  return elevation - (height / 2) * Math.cos(pitch) - depth * (0.024 / 0.1717) * Math.sin(pitch)
}
