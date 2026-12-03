/**
 * 结构构件（横梁）的几何与吸附（上游 `studio-beam-geometry.js` 中本仓库用到的部分）。
 *
 * 横梁在本仓库是**普通场景 item**（`type: 'beam'`），不是墙：
 * - `width`  = 沿 `rotation` 方向的长度（米）；
 * - `depth`  = 梁厚（米）；
 * - `height` = 梁高（米，垂直方向）；
 * - `elevation` = 离地高度（米）；
 * - `x/y` + `rotation` = 平面中点与朝向。
 *
 * 这样它能直接复用现有的选中、拖动、缩放、复制、撤销与导出链路；上游把它做成独立
 * 结构体（带剪裁/交并）是因为它的墙是带厚度的实体并且要与柱体交并，本仓库的柱体本来就
 * 是 item，重叠部分在视觉上只差一两个像素，不值得引入一套结构布尔运算。
 *
 * 两点放置：起点/终点先各自吸附（墙端点 → 墙投影/交点由 `snapPoint` 负责，
 * 立柱由本模块负责），再把两点折算成「中点 + 长度 + 朝向」。
 */

export interface BeamEndpoint {
  x: number
  y: number
}

export interface BeamPlacement {
  /** 平面中点（与场景 item 的 `x/y` 同口径）。 */
  x: number
  y: number
  /** 梁长（米）。 */
  width: number
  /** 朝向（度，与 item 的 `rotation` 同口径）。 */
  rotation: number
}

/** 两点 → 中点 + 长度 + 朝向。`pixelsPerMeter` 为平面像素/米。 */
export function beamFromEndpoints(start: BeamEndpoint, end: BeamEndpoint, pixelsPerMeter: number): BeamPlacement {
  const deltaX = end.x - start.x
  const deltaY = end.y - start.y
  const ppm = pixelsPerMeter > 0 ? pixelsPerMeter : 1
  return {
    x: (start.x + end.x) / 2,
    y: (start.y + end.y) / 2,
    width: Math.hypot(deltaX, deltaY) / ppm,
    rotation: (Math.atan2(deltaY, deltaX) * 180) / Math.PI,
  }
}

/** 中点 + 长度 + 朝向 → 两个端点（画 2D 图元与命中用）。 */
export function beamEndpoints(
  beam: { x: number; y: number; width: number; rotation?: number },
  pixelsPerMeter: number,
): [BeamEndpoint, BeamEndpoint] {
  const half = (Math.max(0, Number(beam.width) || 0) * Math.max(1e-6, pixelsPerMeter)) / 2
  const radians = ((Number(beam.rotation) || 0) * Math.PI) / 180
  const deltaX = Math.cos(radians) * half
  const deltaY = Math.sin(radians) * half
  return [
    { x: beam.x - deltaX, y: beam.y - deltaY },
    { x: beam.x + deltaX, y: beam.y + deltaY },
  ]
}

export interface PillarLike {
  x: number
  y: number
  width?: number
  depth?: number
  rotation?: number
  type?: string
}

/**
 * 把一点吸附到立柱的**中心**或**四个角**（取最近且在容差内的那个）。
 *
 * 为什么只吸中心与角、不吸边：梁通常从柱心起算，角点用来贴柱边对齐；边中点
 * 在梁厚与柱宽相差较大时会吸到一个「看起来偏了半格」的位置，反而更难用。
 */
export function snapBeamPointToPillars(
  point: BeamEndpoint,
  pillars: readonly PillarLike[],
  pixelsPerMeter: number,
  tolerance: number,
): BeamEndpoint {
  if (!pillars.length || tolerance <= 0) return point
  const ppm = pixelsPerMeter > 0 ? pixelsPerMeter : 1
  let best: BeamEndpoint | null = null
  let bestDistance = tolerance
  for (const pillar of pillars) {
    const halfWidth = (Math.max(0, Number(pillar.width) || 0) * ppm) / 2
    const halfDepth = (Math.max(0, Number(pillar.depth) || 0) * ppm) / 2
    const radians = ((Number(pillar.rotation) || 0) * Math.PI) / 180
    const cos = Math.cos(radians)
    const sin = Math.sin(radians)
    const corners: BeamEndpoint[] = [
      { x: 0, y: 0 },
      { x: -halfWidth, y: -halfDepth },
      { x: halfWidth, y: -halfDepth },
      { x: halfWidth, y: halfDepth },
      { x: -halfWidth, y: halfDepth },
    ].map((offset) => ({
      x: pillar.x + offset.x * cos - offset.y * sin,
      y: pillar.y + offset.x * sin + offset.y * cos,
    }))
    for (const candidate of corners) {
      const distance = Math.hypot(candidate.x - point.x, candidate.y - point.y)
      if (distance < bestDistance) {
        bestDistance = distance
        best = candidate
      }
    }
  }
  return best ?? point
}

/** 梁的平面命中：点到梁轴线距离 ≤ 半梁厚（像素）。 */
export function beamHitTest(
  point: BeamEndpoint,
  beam: { x: number; y: number; width: number; depth: number; rotation?: number },
  pixelsPerMeter: number,
): boolean {
  const [start, end] = beamEndpoints(beam, pixelsPerMeter)
  const axisX = end.x - start.x
  const axisY = end.y - start.y
  const lengthSquared = axisX * axisX + axisY * axisY
  if (lengthSquared <= 1e-9) return false
  // 投影参数夹到 [0,1]：命中区是「梁轴线段 + 半梁厚」的胶囊。
  const t = Math.min(1, Math.max(0, ((point.x - start.x) * axisX + (point.y - start.y) * axisY) / lengthSquared))
  const closestX = start.x + axisX * t
  const closestY = start.y + axisY * t
  const halfThickness = (Math.max(0.02, Number(beam.depth) || 0) * pixelsPerMeter) / 2
  return Math.hypot(point.x - closestX, point.y - closestY) <= Math.max(halfThickness, 2)
}
