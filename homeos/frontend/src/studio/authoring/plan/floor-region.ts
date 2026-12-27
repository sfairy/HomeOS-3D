import { pointInPolygon } from './geometry'
import { type FloorPoint, validFloorLevelCm } from './floor-finish'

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

/** 地面分区的切分几何类型出口。 */

/** 顶点去重误差（场景单位）。 */
const DEDUPE_EPSILON = 1e-6

/** 去掉连续重复点与首尾重合（进渲染前必须清掉）。 */
export function dedupeRing(ring: readonly FloorPoint[], epsilon = DEDUPE_EPSILON): FloorPoint[] {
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

/** 切分结果：两块分区（id 由调用方给，这里只产出几何）。 */
export type FloorRegionSplitSide = {
  outline: FloorPoint[]
  holes: FloorPoint[][]
}
