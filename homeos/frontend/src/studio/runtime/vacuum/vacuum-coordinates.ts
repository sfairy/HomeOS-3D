/**
 * 扫地机坐标换算（上游 `vacuum-coordinates.js`）。
 *
 * 一条链路：机器坐标 → 标定三点重心插值 → 地图像素 → 楼层局部米坐标 → 地图贴片变换。
 * 抽出来的理由：追觅 / 科沃斯 / 石头都走同一套「三点标定 + 像素」，只有
 * 「没有标定时用什么替代」不同（石头用 `(x-25500)/1000` 与 y 轴翻转）。
 *
 * 纯函数、不依赖 three：可以单独断言（上游同）。
 */

export interface VacuumPoint {
  x: number
  y: number
}

interface VacuumCalibrationPoint {
  vacuum: VacuumPoint
  map: VacuumPoint
}

export interface VacuumMapConfig {
  x?: number
  y?: number
  width?: number
  depth?: number
  rotation?: number
}

/** 合法点：两个有限数。 */
export function vacuumPoint(value: unknown): VacuumPoint | null {
  const record = value as Partial<VacuumPoint> | null
  return Number.isFinite(record?.x) && Number.isFinite(record?.y)
    ? { x: record!.x as number, y: record!.y as number }
    : null
}

/** 归一化坐标的越界容差；超出容差的点视为无效（HA 偶尔会推 `-1/-1` 之类的哨兵值）。 */
const BOUNDED_POINT_TOLERANCE = 0.05
export function boundedVacuumMapPoint(value: unknown): VacuumPoint | null {
  const point = vacuumPoint(value)
  if (!point) return null
  if (
    point.x < -BOUNDED_POINT_TOLERANCE ||
    point.x > 1 + BOUNDED_POINT_TOLERANCE ||
    point.y < -BOUNDED_POINT_TOLERANCE ||
    point.y > 1 + BOUNDED_POINT_TOLERANCE
  )
    return null
  return {
    x: Math.min(1, Math.max(0, point.x)),
    y: Math.min(1, Math.max(0, point.y)),
  }
}

/** 三点标定是否可用（三个点都合法且不共线）。 */
function vacuumCalibrationValid(points: unknown): points is VacuumCalibrationPoint[] {
  if (!Array.isArray(points) || points.length < 3) return false
  const [first, second, third] = points as VacuumCalibrationPoint[]
  if (![first, second, third].every((point) => vacuumPoint(point?.vacuum) && vacuumPoint(point?.map))) return false
  const determinant =
    (second.vacuum.x - first.vacuum.x) * (third.vacuum.y - first.vacuum.y) -
    (second.vacuum.y - first.vacuum.y) * (third.vacuum.x - first.vacuum.x)
  return Math.abs(determinant) >= 1e-9
}

/** 机器坐标 → 地图像素坐标（重心插值）。标定不可用时返回 `null`。 */
export function vacuumPixelProjection(points: unknown): ((point: VacuumPoint) => VacuumPoint) | null {
  if (!vacuumCalibrationValid(points)) return null
  const [first, second, third] = points
  const secondX = second.vacuum.x - first.vacuum.x
  const secondY = second.vacuum.y - first.vacuum.y
  const thirdX = third.vacuum.x - first.vacuum.x
  const thirdY = third.vacuum.y - first.vacuum.y
  const determinant = secondX * thirdY - secondY * thirdX
  if (Math.abs(determinant) < 1e-9) return null
  return (point) => {
    const deltaX = point.x - first.vacuum.x
    const deltaY = point.y - first.vacuum.y
    const secondWeight = (deltaX * thirdY - deltaY * thirdX) / determinant
    const thirdWeight = (secondX * deltaY - secondY * deltaX) / determinant
    return {
      x: first.map.x + secondWeight * (second.map.x - first.map.x) + thirdWeight * (third.map.x - first.map.x),
      y: first.map.y + secondWeight * (second.map.y - first.map.y) + thirdWeight * (third.map.y - first.map.y),
    }
  }
}

export function rotateVacuumPoint(x: number, y: number, degrees = 0): VacuumPoint {
  const radians = (degrees * Math.PI) / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  return { x: x * cos - y * sin, y: x * sin + y * cos }
}

/** 归一化像素 → 楼层局部米坐标（地图贴片的中心 + 尺寸 + 旋转）。 */
export function vacuumFloorPoint(
  normalizedX: number,
  normalizedY: number,
  config: VacuumMapConfig | null | undefined,
): VacuumPoint | null {
  if (!(Number(config?.width) > 0 && Number(config?.depth) > 0)) return null
  const rotated = rotateVacuumPoint(
    (normalizedX - 0.5) * (config!.width as number),
    (normalizedY - 0.5) * (config!.depth as number),
    config?.rotation,
  )
  return { x: (config?.x || 0) + rotated.x, y: (config?.y || 0) + rotated.y }
}

/** 完整链路：机器坐标 → 楼层局部米坐标。 */
export function vacuumMapPoint(
  point: unknown,
  calibrationPoints: unknown,
  mapPixelSize: { width?: number; height?: number } | null | undefined,
  mapConfig: VacuumMapConfig | null | undefined,
): VacuumPoint | null {
  const validPoint = vacuumPoint(point)
  if (!validPoint || !(Number(mapPixelSize?.width) > 0 && Number(mapPixelSize?.height) > 0)) return null
  const project = vacuumPixelProjection(calibrationPoints)
  if (!project) return null
  const pixel = project(validPoint)
  return vacuumFloorPoint(
    pixel.x / (mapPixelSize!.width as number),
    pixel.y / (mapPixelSize!.height as number),
    mapConfig,
  )
}

/**
 * 石头（Roborock）在没有三点标定时的落点：`(x-25500)/1000` 米、y 轴按需翻转。
 *
 * 这个偏移量与 `25500` 是石头诊断服务输出坐标的原点约定（与 HA 集成一致）；
 * 有标定时**不要**用这条路径 —— 标定是用户亲手对齐的，优先级更高。
 */
export function roborockFloorOffset(
  point: unknown,
  mapConfig: VacuumMapConfig | null | undefined,
  pixelsPerMeter = 1,
  flipY = false,
): VacuumPoint | null {
  const validPoint = vacuumPoint(point)
  if (!validPoint || !(pixelsPerMeter > 0)) return null
  const x = ((validPoint.x - 25500) * pixelsPerMeter) / 1000
  const y = ((validPoint.y - 25500) * pixelsPerMeter) / 1000
  return rotateVacuumPoint(x, flipY ? y : -y, mapConfig?.rotation)
}
