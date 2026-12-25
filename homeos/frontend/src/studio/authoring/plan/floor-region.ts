import { pointInPolygon } from './geometry'
import { type FloorPoint, type FloorRegion, validFloorLevelCm } from './floor-finish'

export { validFloorLevelCm }

/** 地面分区工具的**全部用户文案**（`studio-floor-region-editor.js`）。 */

/** 引导语：随状态切换（未选中 / 已选中 / 标记起点 / 点终点）。 */
export const FLOOR_REGION_PROMPT = Object.freeze({
  idle: '在平面图中点选房间或已有分区。',
  selected: '点选房间或已有分区，可以设置铺面，也可以画分割线。',
  selectedShort: '选择铺面，或在这块地面上画分割线。',
  splitStart: '点击边界或区内定起点。',
  splitEnd: '点击下一点画直线。Backspace 撤回，Enter 闭合，A 切换直线/弧线，Shift 锁定。',
  splitArc: '点击确定弧线终点。',
  splitBulge: '移动鼠标，点击定弧度。',
})

/** 失败提示。 */
export const FLOOR_REGION_ERROR = Object.freeze({
  noFloor: '请选择有闭合墙体的室内地面。',
  notNearEdge: '请靠近所选区域的边界。',
  splitInvalid: '分割线需留在所选区域内，避开洞口，并将区域分成两块。',
  tooComplex: '分区边界过于复杂，或已达到本层分区上限。',
})

/** 地面分区的**交互状态机**。 */

/** 平面点（米，与 plan 坐标 / FloorPoint 同形：{x, y}）。 */
export type PlanPoint = { x: number; y: number }

/** 状态机阶段。 */
type FloorRegionPhase = 'select' | 'split'

/** 一次交互的完整状态。 */
export type FloorDrawPoint = PlanPoint & { mode?: 'line' | 'arc'; bulge?: number }

export type FloorRegionInteraction = {
  phase: FloorRegionPhase
  /** `split` 阶段的第一个点；`select` 阶段为 `null`。 */
  splitStart: PlanPoint | null
  /** 已选中的区域下标；`null` 表示没选中。提交时按 `recordId` / 选择时保存的几何定位，避免「切分后下标错位改到邻居」。 */
  selectedIndex: number | null
  points: FloorDrawPoint[]
  pendingArcEnd: PlanPoint | null
  hoverPoint: PlanPoint | null
  segmentMode: 'line' | 'arc'
  closedLoop: boolean
}

/** 「点在哪块地面里」的判定误差（米）：墙厚以内都算命中，避免点墙中心线落空。 */
const REGION_HIT_TOLERANCE = 0.05

/** 分割线最短长度（米）：短于此视为误触。 */
export const MIN_SPLIT_LENGTH = 0.3

export function createFloorRegionInteraction(): FloorRegionInteraction {
  return {
    phase: 'select',
    splitStart: null,
    selectedIndex: null,
    points: [],
    pendingArcEnd: null,
    hoverPoint: null,
    segmentMode: 'line',
    closedLoop: false,
  }
}

/** 一个区域在平面上的包围盒（与 `FloorPoint` 同单位：场景米）。 */
type RegionBounds = { minX: number; maxX: number; minY: number; maxY: number }

/** 算区域的包围盒；点数不足 3 时返回 `null`。闭环地面在旧户型里可能带自相交边（早年绘制器不校验），射线法在这种多边形上会因为奇偶计数错乱而判成「点在区域外」——表现就是「这块地面怎么点都选不中」。 */
function regionBounds(polygon: ReadonlyArray<PlanPoint>): RegionBounds | null {
  if (polygon.length < 3) return null
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity
  for (const vertex of polygon) {
    if (!Number.isFinite(vertex.x) || !Number.isFinite(vertex.y)) return null
    minX = Math.min(minX, vertex.x)
    maxX = Math.max(maxX, vertex.x)
    minY = Math.min(minY, vertex.y)
    maxY = Math.max(maxY, vertex.y)
  }
  return { minX, maxX, minY, maxY }
}

/** 带包围盒兜底的区域命中（`studio-floor-regions.js`）。 */
export function regionHitsWithBounds(
  point: PlanPoint,
  polygon: ReadonlyArray<PlanPoint>,
  tolerance = REGION_HIT_TOLERANCE,
): boolean {
  const bounds = regionBounds(polygon)
  if (!bounds) return false
  if (point.x < bounds.minX - tolerance || point.x > bounds.maxX + tolerance) return false
  if (point.y < bounds.minY - tolerance || point.y > bounds.maxY + tolerance) return false
  return pointInPolygon(point, polygon, tolerance * 2)
}

/** 进入切分模式（选中区域后才允许）。 */
export function armSplit(interaction: FloorRegionInteraction): FloorRegionInteraction {
  if (interaction.selectedIndex === null) return interaction
  return {
    ...interaction,
    phase: 'split',
    splitStart: null,
    points: [],
    pendingArcEnd: null,
    hoverPoint: null,
    closedLoop: false,
  }
}

/** 放弃当前分割线：保留选中，回到 `select`。 */
export function cancelSplit(interaction: FloorRegionInteraction): FloorRegionInteraction {
  return {
    ...interaction,
    phase: 'select',
    splitStart: null,
    points: [],
    pendingArcEnd: null,
    hoverPoint: null,
    closedLoop: false,
  }
}

/** 记录切分的第一点（面板点「画分割线」后的第一次点击）。 */
export function setSplitStart(interaction: FloorRegionInteraction, point: PlanPoint): FloorRegionInteraction {
  return {
    ...interaction,
    phase: 'split',
    splitStart: point,
    points: [point],
    pendingArcEnd: null,
    hoverPoint: null,
    closedLoop: false,
  }
}

export function floorRegionDrawHint(interaction: FloorRegionInteraction): string {
  if (interaction.phase !== 'split') return FLOOR_REGION_PROMPT.selectedShort
  if (interaction.pendingArcEnd) return FLOOR_REGION_PROMPT.splitBulge
  if (!interaction.points.length) return FLOOR_REGION_PROMPT.splitStart
  return interaction.segmentMode === 'arc' ? FLOOR_REGION_PROMPT.splitArc : FLOOR_REGION_PROMPT.splitEnd
}

/** 面板标题：带序号，避免用户不知道改的是哪一块。 */
export function floorRegionTitle(interaction: FloorRegionInteraction, regionCount: number): string {
  if (interaction.selectedIndex === null) return '地面分区'
  return `地面分区 ${interaction.selectedIndex + 1}/${regionCount}`
}

/** 地面分区的**切分与吸附**（`splitFloorRegion` / `snapFloorRegionEdge`）。这里只做几何，不碰 DOM —— 切分算错的表现是分区消失或出现自交多边形，这类错误必须能在 node 里重现。 */

/** 面积下限（平方场景单位）。低于它的碎块视为「没切开」。 */
const MIN_REGION_AREA = 0.01

/** 顶点离分割线多近才算「在线上」（场景单位）。 */
const SPLIT_EPSILON = 1e-6

/** 环的有向面积（格林公式；正负只表示绕向）。 */
function ringArea(ring: readonly FloorPoint[]): number {
  let total = 0
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const point = ring[index]!
    const last = ring[previous]!
    total += last.x * point.y - point.x * last.y
  }
  return total / 2
}

/** 无向面积。 */
function ringAreaAbs(ring: readonly FloorPoint[]): number {
  return Math.abs(ringArea(ring))
}

/** 点在有向直线的哪一侧：>0 左侧，<0 右侧，≈0 在线上。 */
function sideOfLine(point: FloorPoint, origin: FloorPoint, direction: FloorPoint): number {
  return (point.x - origin.x) * direction.y - (point.y - origin.y) * direction.x
}

/** 两条线段的交点（参数用于在环上定位）。无交点返回 `null`。 */
function segmentIntersection(
  segmentStart: FloorPoint,
  segmentEnd: FloorPoint,
  lineStart: FloorPoint,
  lineEnd: FloorPoint,
): FloorPoint | null {
  const segmentDirection = { x: segmentEnd.x - segmentStart.x, y: segmentEnd.y - segmentStart.y }
  const lineDirection = { x: lineEnd.x - lineStart.x, y: lineEnd.y - lineStart.y }
  const denominator = segmentDirection.x * lineDirection.y - segmentDirection.y * lineDirection.x
  if (Math.abs(denominator) < SPLIT_EPSILON) return null
  const delta = { x: lineStart.x - segmentStart.x, y: lineStart.y - segmentStart.y }
  const alongSegment = (delta.x * lineDirection.y - delta.y * lineDirection.x) / denominator
  if (alongSegment < -SPLIT_EPSILON || alongSegment > 1 + SPLIT_EPSILON) return null
  return {
    x: segmentStart.x + segmentDirection.x * alongSegment,
    y: segmentStart.y + segmentDirection.y * alongSegment,
  }
}

/** 把交点并入保留侧的输出环（先留当前点，再补交点）。 */
function pushClippedVertex(
  output: FloorPoint[],
  current: FloorPoint,
  next: FloorPoint,
  lineStart: FloorPoint,
  lineEnd: FloorPoint,
  currentSide: number,
  nextSide: number,
): void {
  if (currentSide >= -SPLIT_EPSILON) output.push(current)
  const crosses =
    (currentSide > SPLIT_EPSILON && nextSide < -SPLIT_EPSILON) ||
    (currentSide < -SPLIT_EPSILON && nextSide > SPLIT_EPSILON)
  if (!crosses) return
  const intersection = segmentIntersection(current, next, lineStart, lineEnd)
  if (intersection) output.push(intersection)
}

/** 用一条无限长直线把环裁剪到「左侧」或「右侧」。`keepLeft` 决定保留哪一侧；`direction` 是线的方向向量（不需要归一化）。 */
function clipRingByLine(
  ring: readonly FloorPoint[],
  lineStart: FloorPoint,
  lineEnd: FloorPoint,
  keepLeft: boolean,
): FloorPoint[] {
  const direction = { x: lineEnd.x - lineStart.x, y: lineEnd.y - lineStart.y }
  if (Math.abs(direction.x) < SPLIT_EPSILON && Math.abs(direction.y) < SPLIT_EPSILON) return []
  const sign = keepLeft ? 1 : -1
  const output: FloorPoint[] = []
  for (let index = 0; index < ring.length; index += 1) {
    const current = ring[index]!
    const next = ring[(index + 1) % ring.length]!
    pushClippedVertex(
      output,
      current,
      next,
      lineStart,
      lineEnd,
      sideOfLine(current, lineStart, direction) * sign,
      sideOfLine(next, lineStart, direction) * sign,
    )
  }
  return dedupeRing(output)
}

/** 去掉连续重复点与首尾重合（裁剪会产出重复点，进渲染前必须清掉）。 */
export function dedupeRing(ring: readonly FloorPoint[], epsilon = SPLIT_EPSILON): FloorPoint[] {
  const points: FloorPoint[] = []
  for (const point of ring) {
    const previous = points[points.length - 1]
    if (previous && Math.abs(previous.x - point.x) < epsilon && Math.abs(previous.y - point.y) < epsilon) continue
    points.push({ x: point.x, y: point.y })
  }
  const first = points[0]
  const last = points[points.length - 1]
  if (
    points.length > 1 &&
    first &&
    last &&
    Math.abs(first.x - last.x) < epsilon &&
    Math.abs(first.y - last.y) < epsilon
  ) {
    points.pop()
  }
  return points
}

/** 线段相交（不含端点接触）：自交检测用。 */
function segmentsCross(a1: FloorPoint, a2: FloorPoint, b1: FloorPoint, b2: FloorPoint): boolean {
  const orientation = (p: FloorPoint, q: FloorPoint, r: FloorPoint) =>
    (q.y - p.y) * (r.x - q.x) - (q.x - p.x) * (r.y - q.y)
  const o1 = orientation(a1, a2, b1)
  const o2 = orientation(a1, a2, b2)
  const o3 = orientation(b1, b2, a1)
  const o4 = orientation(b1, b2, a2)
  return o1 * o2 < -SPLIT_EPSILON && o3 * o4 < -SPLIT_EPSILON
}

/** 环是否自交（非相邻边交叉）。切分结果必须过这一关：半平面裁剪对深度凹区域可能产出自交环，那种环进渲染会变成碎片，比「切分失败」难排查得多。 */
function hasSelfIntersection(ring: readonly FloorPoint[]): boolean {
  const count = ring.length
  if (count < 4) return false
  for (let first = 0; first < count; first += 1) {
    const firstNext = (first + 1) % count
    for (let second = first + 2; second < count; second += 1) {
      const secondNext = (second + 1) % count
      // 相邻边共享端点，不算相交。
      if (first === secondNext || firstNext === second) continue
      if (segmentsCross(ring[first]!, ring[firstNext]!, ring[second]!, ring[secondNext]!)) return true
    }
  }
  return false
}

/** 切分结果：两块分区（id 由调用方给，这里只产出几何）。 */
export type FloorRegionSplitSide = {
  outline: FloorPoint[]
  holes: FloorPoint[][]
}

/** 用一条分割线把一个分区切成两块。 */
export function splitFloorRegionByLine(
  region: Pick<FloorRegion, 'outline' | 'holes'>,
  lineStart: FloorPoint,
  lineEnd: FloorPoint,
): { left: FloorRegionSplitSide; right: FloorRegionSplitSide } | null {
  const left = dedupeRing(clipRingByLine(region.outline, lineStart, lineEnd, true))
  const right = dedupeRing(clipRingByLine(region.outline, lineStart, lineEnd, false))
  if (left.length < 3 || right.length < 3) return null
  if (ringAreaAbs(left) < MIN_REGION_AREA || ringAreaAbs(right) < MIN_REGION_AREA) return null
  if (hasSelfIntersection(left) || hasSelfIntersection(right)) return null
  const leftHoles = clipHolesByLine(region.holes || [], lineStart, lineEnd, true)
  const rightHoles = clipHolesByLine(region.holes || [], lineStart, lineEnd, false)
  return { left: { outline: left, holes: leftHoles }, right: { outline: right, holes: rightHoles } }
}

/** 把每个洞口裁到分割线的指定一侧；裁没了的洞口直接丢弃（不该留下 1–2 点的环）。 */
function clipHolesByLine(
  holes: ReadonlyArray<readonly FloorPoint[]>,
  lineStart: FloorPoint,
  lineEnd: FloorPoint,
  keepLeft: boolean,
): FloorPoint[][] {
  const clipped: FloorPoint[][] = []
  for (const hole of holes) {
    const ring = dedupeRing(clipRingByLine(hole, lineStart, lineEnd, keepLeft))
    if (ring.length >= 3) clipped.push(ring)
  }
  return clipped
}
