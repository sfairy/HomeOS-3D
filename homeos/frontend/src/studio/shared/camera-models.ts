/**
 * 摄像头模型类型与标签高度（上游 `camera-models.js`）。
 *
 * 0.9.2 新增「户外摄像头」：它是 GLB 模型，支持安装高度（`elevation`）与俯仰
 * （`verticalRotation`）。它与室内 `camera` 的区别只有两处：
 * 1. 外形（GLB vs 程序化半球）；
 * 2. 标签/状态点的挂点高度 —— 户外机型有向下的俯仰角，标签不能简单按
 *    「安装高度 + 高度/2」算，要按俯仰把几何中心往下偏。
 *
 * 其余（是否贴墙/贴顶吸附、能否绑定实体）走同一套 `SECURITY_MOUNT_MODEL_TYPES`。
 */

export const OUTDOOR_CAMERA_MODEL_TYPE = 'outdoor-camera'

/** 参与「安防摄像头」流程的模型类型（面板列表、状态点、点选命中）。 */
export const CAMERA_MODEL_TYPES: ReadonlyArray<string> = Object.freeze(['camera', OUTDOOR_CAMERA_MODEL_TYPE])

/** 需要「贴墙/贴顶」安装语义的模型类型（含存在感应）。 */
export const SECURITY_MOUNT_MODEL_TYPES: ReadonlyArray<string> = Object.freeze([...CAMERA_MODEL_TYPES, 'presence'])

export interface CameraModelLike {
  type?: string
  elevation?: number
  height?: number
  depth?: number
  verticalRotation?: number
}

/**
 * 标签 / 状态点应该挂在多高（米，与 `elevation` 同一世界刻度）。
 *
 * 室内半球：几何中心 = 安装高度 + 高度/2（原来就是这个口径）。
 * 户外机型：绕自身俯仰轴转之后，几何中心会往下跑一段 —— 用
 * `h/2·cos(θ) + depth·k·sin(θ)` 近似（`k = 0.024/0.1717` 取自上游对同一份 GLB 的标定）。
 */
export function cameraLabelHeight(item: CameraModelLike | null | undefined): number {
  const elevation = Number(item?.elevation) || 0
  const height = Number(item?.height) || 0.3
  if (item?.type !== OUTDOOR_CAMERA_MODEL_TYPE) return elevation + height / 2
  const pitch = ((Number(item.verticalRotation) || 0) * Math.PI) / 180
  const depth = Number(item.depth) || 0.1717
  return elevation - (height / 2) * Math.cos(pitch) - depth * (0.024 / 0.1717) * Math.sin(pitch)
}
