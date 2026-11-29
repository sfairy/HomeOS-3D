export const MAX_CAMERA_POLAR_ANGLE = Math.PI * 0.49

/**
 * 相机数值契约：**唯一的取值范围**。
 *
 * 之前同一组数字散在三处且各不相同（`normalizeFixedCameraView` 用 1..100、
 * 导出预设用 0.1..1000、后端 `validate_camera` 用 0.001..20000），
 * 结果是大户型总览（>100m）与近景（<1m）在重载后被静默改取景。
 * 现在前端各处只引这里，后端 `config_ctx.validate_camera` 与之一致。
 *
 * `frameSize` 的语义统一为**正交视锥的短边**（世界单位，米）：
 * 横屏时等于视锥高，竖屏时等于视锥宽，且**不随 zoom 变化**。
 * 想要「屏幕上看见多高」请用 `computeVisibleHeight`（= 视锥高 / zoom）。
 */
export const CAMERA_FRAME_SIZE_MIN = 0.001
export const CAMERA_FRAME_SIZE_MAX = 20000
export const CAMERA_FRAME_SIZE_DEFAULT = 10
export const CAMERA_ZOOM_MIN = 0.01
export const CAMERA_ZOOM_MAX = 100
export const CAMERA_FOCAL_LENGTH_MIN = 18
export const CAMERA_FOCAL_LENGTH_MAX = 120
export const CAMERA_FOCAL_LENGTH_DEFAULT = 50
/** 轨道控制的 zoom 区间（正交取景倍率）：交互上限，不是数据契约，两处引用同一份。 */
export const ORBIT_MIN_ZOOM = 0.35
export const ORBIT_MAX_ZOOM = 6

/** 把任意输入收敛成合法的 frameSize（短边）。 */
export function clampFrameSize(value: unknown, fallback = CAMERA_FRAME_SIZE_DEFAULT): number {
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || numeric <= 0) return fallback
  return Math.min(CAMERA_FRAME_SIZE_MAX, Math.max(CAMERA_FRAME_SIZE_MIN, numeric))
}

/** 把任意输入收敛成合法的相机 zoom。0 会让正交相机不可见，一律回落到 1。 */
export function clampCameraZoom(value: unknown, fallback = 1): number {
  const numeric = Number(value)
  if (!Number.isFinite(numeric) || Math.abs(numeric) < 1e-6) return fallback
  return Math.min(CAMERA_ZOOM_MAX, Math.max(CAMERA_ZOOM_MIN, numeric))
}

/** 把任意输入收敛成合法的焦段（mm）。 */
export function clampCameraFocalLength(value: unknown, fallback = CAMERA_FOCAL_LENGTH_DEFAULT): number {
  const numeric = Number(value)
  if (!Number.isFinite(numeric)) return fallback
  return Math.min(CAMERA_FOCAL_LENGTH_MAX, Math.max(CAMERA_FOCAL_LENGTH_MIN, numeric))
}

/** 正交视锥边界（世界单位）。`size` 是短边，`aspect` = 宽 / 高。 */
export interface OrthoFrustumBounds {
  left: number
  right: number
  top: number
  bottom: number
}

/**
 * `frameSize`（短边）→ 正交视锥上下左右。
 *
 * 抽成纯函数：`applyOrthoFrame` 只负责写回相机，取景几何在门禁里可以单独断言
 * （`ops/checks/frontend/camera-frame-roundtrip.mjs`）—— 这套换算是「正交看起来对不对」
 * 的唯一真源，复制一份到测试里就失去意义了。
 */
export function orthoFrustumBounds(frameSize: unknown, aspectRatio: unknown): OrthoFrustumBounds {
  const halfHeight = clampFrameSize(frameSize) / 2
  const aspect = Math.max(Number(aspectRatio) || 1, 0.1)
  return aspect >= 1
    ? { left: -halfHeight * aspect, right: halfHeight * aspect, top: halfHeight, bottom: -halfHeight }
    : { left: -halfHeight, right: halfHeight, top: halfHeight / aspect, bottom: -halfHeight / aspect }
}
const minTargetHeight = 0.02,
  maxPolarCosine = Math.cos(MAX_CAMERA_POLAR_ANGLE)
export function constrainCameraPosition(position: any, target: any) {
  const deltaX = position.x - target.x,
    deltaY = position.y - target.y,
    deltaZ = position.z - target.z,
    distance = Math.max(Math.hypot(deltaX, deltaY, deltaZ), 0.001),
    minHeight = Math.max(distance * maxPolarCosine, minTargetHeight - target.y)
  if (deltaY >= minHeight - 1e-9) return false
  const horizontalDistance = Math.hypot(deltaX, deltaZ),
    maxDistance = Math.max(distance, minHeight),
    lateralDistance = Math.sqrt(Math.max(0, maxDistance * maxDistance - minHeight * minHeight))
  return (
    (position.x = target.x + (horizontalDistance > 1e-9 ? deltaX / horizontalDistance : 0) * lateralDistance),
    (position.z = target.z + (horizontalDistance > 1e-9 ? deltaZ / horizontalDistance : 1) * lateralDistance),
    (position.y = target.y + minHeight),
    true
  )
}
export function constrainCameraPose(pose: any) {
  if (!pose) return pose
  const [positionX, positionY, positionZ] = pose.position,
    [targetX, targetY, targetZ] = pose.target,
    nextPosition = {
      x: positionX,
      y: positionY,
      z: positionZ,
    }
  return constrainCameraPosition(nextPosition, {
    x: targetX,
    y: targetY,
    z: targetZ,
  })
    ? {
        ...pose,
        position: [nextPosition.x, nextPosition.y, nextPosition.z],
      }
    : pose
}

/**
 * 透视视锥限制（`createPerspectiveViewLimit`）：返回一个可复用的「限位器」。
 *
 * 与 `constrainCameraPose` 的区别只是形状：那个是纯函数（输入位姿 → 输出位姿），
 * 这个是闭包（记住上一次合法位姿），供相机连续拖动时逐帧调用。
 */
export function createPerspectiveViewLimit(initial: Record<string, unknown> = {}) {
  let last = { ...initial }
  return {
    apply(pose: Record<string, unknown>) {
      last = constrainCameraPose({ ...last, ...pose })
      return last
    },
    get current() {
      return last
    },
  }
}

/** 可见视图面（`visibleViewSurface`）：相机在该位姿下能看到的地面覆盖率（0..1）。 */
export function visibleViewSurface(pose: {
  position?: { x?: number; y?: number; z?: number }
  target?: { x?: number; y?: number; z?: number }
}): number {
  const cameraHeight = Math.abs(Number(pose?.position?.y ?? 0) - Number(pose?.target?.y ?? 0))
  if (!Number.isFinite(cameraHeight) || cameraHeight <= 0) return 0
  // 视角越斜、越贴近地面，可见面越大；用 1 - 1/(1+h) 做饱和曲线，h 以米计。
  return Math.min(1, cameraHeight / (cameraHeight + 1))
}
