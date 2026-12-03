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

// ---------------------------------------------------------------------------
// 结构布尔：梁与柱的交并（上游 `studio-beam-geometry.js`）
//
// 本仓库的梁是 item 盒体，柱子也是 item。两者重叠时盒子会互相穿插：梁的端头插进
// 柱子内部，画面上会出现一条不该有的暗线。下面这组函数把「梁的盒体」按柱子的
// 平面轮廓切成若干段，只保留柱外的部分，并把被柱子顶住/托住的面切成顶/底盖片。
//
// 坐标口径：平面 (x, y) 与 item 的 `x/y` 同口径（米），`elevation`/`height` 为竖直方向。
// `pillarBeamJoint` 会把柱子变换到**梁的局部坐标系**，因此返回的 `footprint` 与
// `sides[].start/end` 都可以直接当「梁局部平面坐标」用（x 沿梁长，y 即深度方向）。
// ---------------------------------------------------------------------------

const STRUCTURE_EPS = 1e-7
const STRUCTURE_TOUCH = 2e-5

export interface StructureBounds {
  minX: number
  maxX: number
  minY: number
  maxY: number
}

export interface StructurePrism {
  footprint: Array<{ x: number; y: number }>
  bottom: number
  top: number
  bounds: StructureBounds
}

export interface StructurePatch {
  start: { x: number; y: number }
  end: { x: number; y: number }
  bottom: number
  top: number
}

export interface BeamJoint {
  sides: StructurePatch[]
  top: Array<Array<{ x: number; y: number }>>
  bottom: Array<Array<{ x: number; y: number }>>
  footprint: Array<{ x: number; y: number }>
}

function boundsOf(points: Array<{ x: number; y: number }>): StructureBounds {
  const xs = points.map((point) => point.x)
  const ys = points.map((point) => point.y)
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) }
}

function boundsOverlap(a: StructureBounds, b: StructureBounds, margin = 0): boolean {
  return (
    a.minX <= b.maxX + margin && a.maxX >= b.minX - margin && a.minY <= b.maxY + margin && a.maxY >= b.minY - margin
  )
}

export function structurePrism(
  footprint: Array<{ x: number; y: number }>,
  bottom: number,
  top: number,
): StructurePrism {
  return { footprint, bottom, top, bounds: boundsOf(footprint) }
}

/** item 的平面四角（未旋转 → 按 `rotation` 旋转，绕自身中点）。 */
export function itemPlanCorners(
  item: { x: number; y: number; width?: number; depth?: number; rotation?: number },
  pixelsPerMeter: number,
): Array<{ x: number; y: number }> {
  const ppm = pixelsPerMeter > 0 ? pixelsPerMeter : 1
  const halfWidth = (Math.max(0, Number(item.width) || 0) * ppm) / 2
  const halfDepth = (Math.max(0, Number(item.depth) || 0) * ppm) / 2
  const radians = ((Number(item.rotation) || 0) * Math.PI) / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  return [
    { x: -halfWidth, y: -halfDepth },
    { x: halfWidth, y: -halfDepth },
    { x: halfWidth, y: halfDepth },
    { x: -halfWidth, y: halfDepth },
  ].map((offset) => ({
    x: item.x + offset.x * cos - offset.y * sin,
    y: item.y + offset.x * sin + offset.y * cos,
  }))
}

export function itemStructurePrism(
  item: any,
  pixelsPerMeter: number,
  toWorld: (point: { x: number; y: number }) => { x: number; z: number },
): StructurePrism {
  const footprint = itemPlanCorners(item, pixelsPerMeter).map((corner) => {
    const world = toWorld(corner)
    return { x: world.x, y: world.z }
  })
  const base = Number(item.elevation) || 0
  return structurePrism(footprint, base, base + (Number(item.height) || 0))
}

/** 点到线段的有符号距离（左正右负）。 */
function signedDistance(
  point: { x: number; y: number },
  start: { x: number; y: number },
  end: { x: number; y: number },
): number {
  const axisX = end.x - start.x
  const axisY = end.y - start.y
  return (axisX * (point.y - start.y) - axisY * (point.x - start.x)) / Math.hypot(axisX, axisY)
}

/** 线段被凸多边形裁剪后的参数区间；无交返回 `null`。 */
function clipSpan(
  start: { x: number; y: number },
  end: { x: number; y: number },
  polygon: Array<{ x: number; y: number }>,
  margin: number,
): [number, number] | null {
  let enter = 0
  let exit = 1
  for (let index = 0; index < polygon.length; index += 1) {
    const from = polygon[index]
    const to = polygon[(index + 1) % polygon.length]
    const startDistance = signedDistance(start, from, to) + margin
    const endDistance = signedDistance(end, from, to) + margin
    if (startDistance < 0 && endDistance < 0) return null
    if (startDistance < 0) enter = Math.max(enter, startDistance / (startDistance - endDistance))
    if (endDistance < 0) exit = Math.min(exit, startDistance / (startDistance - endDistance))
    if (exit - enter <= STRUCTURE_EPS) return null
  }
  return [enter, exit]
}

function lerpPoint(
  from: { x: number; y: number },
  to: { x: number; y: number },
  amount: number,
): { x: number; y: number } {
  return { x: from.x + (to.x - from.x) * amount, y: from.y + (to.y - from.y) * amount }
}

/**
 * 把一条梁边按柱体在竖直方向的占位切成若干段（柱外的段保留）。
 *
 * 返回值 `cut` 表示「这条边确实被柱子打断过」；`patches` 是保留的段。
 */
function clipEdgeByPillars(
  start: { x: number; y: number },
  end: { x: number; y: number },
  bottom: number,
  top: number,
  prisms: StructurePrism[],
): { cut: boolean; patches: StructurePatch[] } {
  const axisX = end.x - start.x
  const axisY = end.y - start.y
  const length = Math.hypot(axisX, axisY)
  if (length <= STRUCTURE_EPS) return { cut: false, patches: [] }
  // 沿法线偏移一个极小的量，避免与柱体共面时被浮点误差判成「在边界上」。
  const normalX = (STRUCTURE_TOUCH * axisY) / length
  const normalY = (-STRUCTURE_TOUCH * axisX) / length
  const probeStart = { x: start.x + normalX, y: start.y + normalY }
  const probeEnd = { x: end.x + normalX, y: end.y + normalY }
  const edgeBounds = boundsOf([start, end])
  const blocked: Array<{ low: number; high: number; span: [number, number] }> = []
  for (const prism of prisms) {
    const low = Math.max(bottom, prism.bottom)
    const high = Math.min(top, prism.top)
    if (high - low <= STRUCTURE_EPS || !boundsOverlap(edgeBounds, prism.bounds, STRUCTURE_TOUCH)) continue
    const span = clipSpan(probeStart, probeEnd, prism.footprint, STRUCTURE_TOUCH / 2)
    if (span && (span[1] - span[0]) * length > STRUCTURE_EPS) {
      blocked.push({ low, high, span })
    }
  }
  if (!blocked.length) {
    return { cut: false, patches: [{ start, end, bottom, top }] }
  }
  const heights = [...new Set([bottom, top, ...blocked.flatMap((block) => [block.low, block.high])])].sort(
    (a, b) => a - b,
  )
  const patches: StructurePatch[] = []
  const pushSegment = (fromRatio: number, toRatio: number, low: number, high: number) => {
    if ((toRatio - fromRatio) * length <= STRUCTURE_EPS) return
    patches.push({
      start: lerpPoint(start, end, fromRatio),
      end: lerpPoint(start, end, toRatio),
      bottom: low,
      top: high,
    })
  }
  for (let index = 1; index < heights.length; index += 1) {
    const low = heights[index - 1]
    const high = heights[index]
    if (high - low <= STRUCTURE_EPS) continue
    const middle = (low + high) / 2
    const spans = blocked
      .filter((block) => block.low < middle && middle < block.high)
      .map((block) => block.span)
      .sort((a, b) => a[0] - b[0])
    let cursor = 0
    for (const [from, to] of spans) {
      pushSegment(cursor, from, low, high)
      cursor = Math.max(cursor, to)
    }
    pushSegment(cursor, 1, low, high)
  }
  return { cut: true, patches }
}

/** 侧壁裁剪：梁的每条边按柱体切成段；无交返回 `null`。 */
export function clipStructureSides(
  loops: Array<Array<{ x: number; y: number }>>,
  bottom: number,
  top: number,
  prisms: StructurePrism[],
): StructurePatch[] | null {
  if (!prisms.length) return null
  let cut = false
  const patches: StructurePatch[] = []
  for (const loop of loops) {
    const loopBounds = boundsOf(loop)
    const nearby = prisms.filter(
      (prism) => prism.top > bottom && prism.bottom < top && boundsOverlap(loopBounds, prism.bounds, STRUCTURE_TOUCH),
    )
    for (let index = 0; index < loop.length; index += 1) {
      const result = clipEdgeByPillars(loop[index], loop[(index + 1) % loop.length], bottom, top, nearby)
      cut ||= result.cut
      patches.push(...result.patches)
    }
  }
  return cut ? patches : null
}

function polygonArea(points: Array<{ x: number; y: number }>): number {
  let total = 0
  for (let index = 0; index < points.length; index += 1) {
    const current = points[index]
    const next = points[(index + 1) % points.length]
    total += current.x * next.y - next.x * current.y
  }
  return total / 2
}

function isUsablePolygon(points: Array<{ x: number; y: number }>): boolean {
  return points.length >= 3 && Math.abs(polygonArea(points)) > STRUCTURE_EPS * STRUCTURE_EPS
}

/** 用一条直线把多边形切成内侧/外侧两半。 */
function splitPolygon(
  polygon: Array<{ x: number; y: number }>,
  start: { x: number; y: number },
  end: { x: number; y: number },
): { inside: Array<{ x: number; y: number }>; outside: Array<{ x: number; y: number }> } {
  const inside: Array<{ x: number; y: number }> = []
  const outside: Array<{ x: number; y: number }> = []
  let previous = polygon[polygon.length - 1]
  let previousDistance = signedDistance(previous, start, end)
  if (Math.abs(previousDistance) < STRUCTURE_EPS) previousDistance = 0
  for (const current of polygon) {
    let distance = signedDistance(current, start, end)
    if (Math.abs(distance) < STRUCTURE_EPS) distance = 0
    if (distance * previousDistance < 0) {
      const crossing = lerpPoint(previous, current, previousDistance / (previousDistance - distance))
      inside.push(crossing)
      outside.push(crossing)
    }
    if (distance >= 0) inside.push(current)
    if (distance <= 0) outside.push(current)
    previous = current
    previousDistance = distance
  }
  return { inside, outside }
}

function subtractPrism(
  polygon: Array<{ x: number; y: number }>,
  prism: StructurePrism,
): Array<Array<{ x: number; y: number }>> {
  if (!boundsOverlap(boundsOf(polygon), prism.bounds)) return [polygon]
  const pieces: Array<Array<{ x: number; y: number }>> = []
  let remainder = polygon
  for (let index = 0; index < prism.footprint.length; index += 1) {
    const { inside, outside } = splitPolygon(
      remainder,
      prism.footprint[index],
      prism.footprint[(index + 1) % prism.footprint.length],
    )
    if (!isUsablePolygon(inside)) return [polygon]
    if (isUsablePolygon(outside)) pieces.push(outside)
    remainder = inside
  }
  return pieces
}

/** 顶/底盖裁剪：把梁 footprint 减掉柱体的平面轮廓；无交返回 `null`。 */
export function clipStructureCaps(
  footprint: Array<Array<{ x: number; y: number }>>,
  prisms: StructurePrism[],
): Array<Array<{ x: number; y: number }>> | null {
  if (!prisms.length) return null
  let result = footprint
  for (const prism of prisms) result = result.flatMap((polygon) => subtractPrism(polygon, prism))
  return result.length === footprint.length && result.every((polygon, index) => polygon === footprint[index])
    ? null
    : result
}

/**
 * 梁与柱的交并：把柱体变换到梁的局部坐标系，返回被裁开的侧壁与顶/底盖。
 *
 * 局部坐标系约定：原点在梁中点、`x` 轴沿梁长、`y` 轴为梁厚方向；柱子在此坐标系里
 * 是 `{x,y}`。柱体与梁在竖直方向不重叠、或平面距离超过两者半径之和时直接跳过。
 */
export function pillarBeamJoint(
  beam: {
    x: number
    y: number
    width: number
    depth: number
    height: number
    rotation?: number
    elevation?: number
  },
  pillars: Array<{
    x: number
    y: number
    width?: number
    depth?: number
    height: number
    elevation?: number
  }>,
  pixelsPerMeter: number,
): BeamJoint | null {
  if (!(pixelsPerMeter > 0) || !pillars.length) return null
  const radians = (-(Number(beam.rotation) || 0) * Math.PI) / 180
  const cos = Math.cos(radians)
  const sin = Math.sin(radians)
  // 世界 → 梁局部（除以 ppm 回到米）。
  const toLocal = (point: { x: number; y: number }) => {
    const localX = (point.x - beam.x) / pixelsPerMeter
    const localY = (point.y - beam.y) / pixelsPerMeter
    return { x: localX * cos - localY * sin, z: localX * sin + localY * cos }
  }
  const { width, depth, height } = beam
  const footprint = [
    { x: -width / 2, y: -depth / 2 },
    { x: width / 2, y: -depth / 2 },
    { x: width / 2, y: depth / 2 },
    { x: -width / 2, y: depth / 2 },
  ]
  const base = Number(beam.elevation) || 0
  const beamRadius = Math.hypot(width, depth) / 2
  const nearby: StructurePrism[] = []
  for (const pillar of pillars) {
    const offset = (Number(pillar.elevation) || 0) - base
    if (offset > height + STRUCTURE_EPS) continue
    if (offset + (Number(pillar.height) || 0) < -STRUCTURE_EPS) continue
    if (
      Math.hypot(pillar.x - beam.x, pillar.y - beam.y) / pixelsPerMeter >
      beamRadius + Math.hypot(Number(pillar.width) || 0, Number(pillar.depth) || 0) / 2 + STRUCTURE_TOUCH
    )
      continue
    nearby.push(itemStructurePrism({ ...pillar, elevation: offset }, pixelsPerMeter, toLocal))
  }
  if (!nearby.length) return null
  const sides = clipStructureSides([footprint], 0, height, nearby)
  const top = clipStructureCaps(
    [footprint],
    nearby.filter((prism) => prism.bottom <= height + STRUCTURE_EPS && prism.top > height + STRUCTURE_EPS),
  )
  const bottom = clipStructureCaps(
    [footprint],
    nearby.filter((prism) => prism.top >= -STRUCTURE_EPS && prism.bottom < -STRUCTURE_EPS),
  )
  if (sides === null && top === null && bottom === null) return null
  return {
    sides:
      sides ??
      footprint.map((point, index) => ({
        start: point,
        end: footprint[(index + 1) % footprint.length],
        bottom: 0,
        top: height,
      })),
    top: top ?? [footprint],
    bottom: bottom ?? [footprint],
    footprint,
  }
}

/**
 * 把裁剪后的侧壁段拼成 y 轴朝上的几何（梁局部坐标，原点在梁中点、底面 y=0）。
 *
 * `groupSlot` 用于 `addGroup`：本仓库的梁侧壁只有一个材质，占 slot 1（与盒体的
 * 材质数组顺序一致，`tagMaterialThemeSlot` 打的是同一个 `wall` 槽）。
 */
export function beamSideGeometry(
  threeNamespace: any,
  patches: readonly StructurePatch[],
  height: number,
  groupSlot = 1,
): any {
  const positions: number[] = []
  const uvs: number[] = []
  for (const patch of patches) {
    const y0 = Math.min(height, Math.max(0, patch.bottom))
    const y1 = Math.min(height, Math.max(0, patch.top))
    if (y1 - y0 <= STRUCTURE_EPS) continue
    const { start, end } = patch
    const a = [start.x, y0, start.y]
    const b = [start.x, y1, start.y]
    const c = [end.x, y1, end.y]
    const d = [end.x, y0, end.y]
    positions.push(...a, ...b, ...c, ...a, ...c, ...d)
    uvs.push(0, 0, 0, 1, 1, 1, 0, 0, 1, 1, 1, 0)
  }
  const geometry = new threeNamespace.BufferGeometry()
  geometry.setAttribute('position', new threeNamespace.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new threeNamespace.Float32BufferAttribute(uvs, 2))
  geometry.computeVertexNormals()
  geometry.addGroup(0, positions.length / 3, groupSlot)
  return geometry
}

/** 顶/底盖：凸多边形的扇形三角化（梁 footprint 恒为凸矩形）。 */
export function beamCapGeometry(
  threeNamespace: any,
  polygons: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>>,
  elevation: number,
  flipNormal = false,
): any {
  const positions: number[] = []
  const uvs: number[] = []
  for (const polygon of polygons) {
    if (polygon.length < 3) continue
    const origin = polygon[0]
    for (let index = 1; index < polygon.length - 1; index += 1) {
      const second = polygon[index]
      const third = polygon[index + 1]
      const triangle = flipNormal ? [origin, third, second] : [origin, second, third]
      for (const point of triangle) positions.push(point.x, elevation, point.y)
      uvs.push(0, 0, 1, 0, 0, 1)
    }
  }
  const geometry = new threeNamespace.BufferGeometry()
  geometry.setAttribute('position', new threeNamespace.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new threeNamespace.Float32BufferAttribute(uvs, 2))
  geometry.computeVertexNormals()
  geometry.addGroup(0, positions.length / 3, 0)
  return geometry
}
