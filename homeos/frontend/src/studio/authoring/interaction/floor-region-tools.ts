/** 「地面分区」工具宿主粘合层。依赖 plan/ 下纯几何与状态机，脱离 three/DOM 可测。 */
import {
  FLOOR_REGION_ERROR,
  FLOOR_REGION_PROMPT,
  armSplit,
  cancelSplit,
  createFloorRegionInteraction,
  floorRegionDrawHint,
  floorRegionTitle,
  regionHitsWithBounds,
  setSplitStart,
  type FloorDrawPoint,
  type FloorRegionInteraction,
  type PlanPoint,
} from '../plan/floor-region'
import { type FloorRegionSplitSide } from '../plan/floor-region'
import {
  bendAt,
  expandFloorPath,
  floorArcPoints,
  floorPathError,
  nearestOnRing,
  partitionFloor,
  snapFloorRegionEdge,
} from '../plan/floor-partition'
import {
  type FloorFinish,
  type FloorPoint,
  type FloorRegion,
  type FloorToneKind,
  type FloorToneStyle,
  clampFloorTone,
  compactRegionTones,
  hasNonZeroTone,
  normalizeRegionTones,
  validFloorLevelCm,
  regionToneForStyle,
} from '../plan/floor-finish'
import {
  floorRegionInspectorView,
  normalizedToneStyle,
  paintFloorRegionInspector,
} from '../plan/floor-region-inspector'
import { closedWallPolygons, pointInPolygon, polygonArea, subtractPolygonLoops } from '../plan/geometry'
import { validateLevelsScene } from '../plan/levels-trial'
import { patchStudioFacadeState } from '@/studio/engine/facades'
import type { StudioAppRuntime } from '../app/runtime/contract'

/** 地面分区工具的附加绑定：楼层级「显示地暖盘管」开关。单独一个函数而不是塞进 `selectStudioTool`：那个函数已经很长，再加分支会读不出主线。 */
export function installFloorRegionToolBindings(runtime: StudioAppRuntime): void {
  installUnderfloorHeatingToggle({
    floors: () => runtime.appCtx.studioProject?.floors || [],
    activeFloorId: () => runtime.appCtx.activeFloorId,
    markDirty: () => runtime.markDocumentDirty(),
    // 盘管与地面板一起挂，所以必须重建建筑层（只刷视图看不到变化）。
    rebuildArchitecture: () => runtime.rebuildFloorLayers({ layers: new Set(['architecture']) }),
    notify: runtime.showToast,
  })
}

/** 工具当前的交互状态。状态放在模块里只在工具激活期间有意义，换工具必须清空；单例 + 显式 resetFloorRegionTool 比在巨型 appCtx 上加字段更容易守住棘轮，避免忘了清空时把分割线带到下一个工具。 */
/** 选中的一块地面：`recordId` 为空表示这块地面还没有写进 `floorRegions`。 */
type FloorRegionSelection = {
  /** 已落盘分区的 id；`null` 表示选中的是墙线围出的整块房间，还没有分区记录。 */
  recordId: string | null
  /** 选中区域的几何；`room` 来源时洞口为空（墙线闭合环本身不带洞）。 */
  area: FloorRegion
  /** 选中时所在的楼层 id。交互入口在每次点击前用楼层 id 校验一次即可避免。 */
  floorId: string
}

/** 命中结果：几何 + 面板标题要用的序号 / 总数（楼层 id 由调用方补上）。 */
type FloorRegionPick = Omit<FloorRegionSelection, 'floorId'> & {
  display: { index: number; count: number }
}

const state: {
  interaction: FloorRegionInteraction
  selection: FloorRegionSelection | null
  display: { index: number; count: number } | null
} = {
  interaction: createFloorRegionInteraction(),
  selection: null,
  display: null,
}

/** 当前层的墙线与合并容差（像素），用于求闭合地面。 */
type FloorPolygonSource = {
  walls: unknown
  mergeTolerance: number
  pixelsPerMeter?: number
  /** 可铺设地面要**排除**的区域（平面坐标）：楼板洞口（`flooropening` 的投影）。不排除的话，点洞口会得到一块「把洞口也铺上」的分区；表现是挑空处突然出现地板，与整板渲染（`subtractPolygonLoops` 挖掉洞口）不一致。 */
  excludeLoops?: ReadonlyArray<ReadonlyArray<FloorPoint>>
}

/** 一次点击的结果，宿主据此显示提示 / 落盘。 */
type FloorRegionClickResult =
  | { kind: 'selected'; index: number; label: string }
  | { kind: 'awaiting-end'; label: string }
  | { kind: 'drawing'; label: string }
  | { kind: 'split'; pieces: { left: FloorRegionSplitSide; right: FloorRegionSplitSide } }
  | { kind: 'partition'; parts: FloorRegionSplitSide[] }
  | { kind: 'error'; message: string }

/** 换工具 / 退出平面视图时清空。 */
function resetFloorRegionTool(): void {
  state.interaction = createFloorRegionInteraction()
  state.selection = null
  state.display = null
}

/** 进入「画分割线」等待第一个点；未选中区域时返回 `false`。 */
export function beginFloorRegionSplit(): boolean {
  if (!state.selection) return false
  const next = armSplit(state.interaction)
  if (next === state.interaction) return false
  state.interaction = next
  return true
}

/** 放弃分割线（Esc）。 */
export function cancelFloorRegionSplit(): void {
  state.interaction = cancelSplit(state.interaction)
}

/** 当前是否在等分割线。 */
function isAwaitingFloorRegionSplit(): boolean {
  return state.interaction.phase === 'split'
}

export function floorRegionDrawState() {
  return {
    drawing: state.interaction.phase === 'split',
    points: state.interaction.points,
    pendingArcEnd: state.interaction.pendingArcEnd,
    hoverPoint: state.interaction.hoverPoint,
    segmentMode: state.interaction.segmentMode,
    closedLoop: state.interaction.closedLoop,
    hint: floorRegionDrawHint(state.interaction),
  }
}

function currentPixelsPerMeter(source: FloorPolygonSource) {
  return Number(source.pixelsPerMeter) || 100
}

function flattenDrawPoints(points: FloorDrawPoint[], pixelsPerMeter: number, extra: FloorDrawPoint[] = []) {
  return expandFloorPath([...points, ...extra], pixelsPerMeter)
}

function snapDrawPoint(
  point: PlanPoint,
  source: FloorPolygonSource,
  shiftKey = false,
): { point: PlanPoint; finish: boolean } {
  const outline = state.selection?.area.outline || []
  const tolerance = Math.max(1, currentPixelsPerMeter(source) * 0.01)
  const last = state.interaction.points.at(-1)
  if (
    state.interaction.closedLoop &&
    state.interaction.points[0] &&
    Math.hypot(point.x - state.interaction.points[0].x, point.y - state.interaction.points[0].y) <= tolerance
  ) {
    return { point: state.interaction.points[0], finish: true }
  }
  let probe = point
  if (shiftKey && last && state.interaction.segmentMode === 'line') {
    probe =
      Math.abs(point.x - last.x) > Math.abs(point.y - last.y) ? { x: point.x, y: last.y } : { x: last.x, y: point.y }
  }
  const edge = !state.interaction.closedLoop ? snapFloorRegionEdge(probe, outline, tolerance) : null
  return { point: edge || probe, finish: Boolean(edge) }
}

/** 读出当前层的地面多边形（{x, y}，至少三点）。 */
function currentFloorPolygons(source: FloorPolygonSource): FloorPoint[][] {
  const tolerance = Math.max(Number(source.mergeTolerance) || 0, 1e-7)
  const polygons = closedWallPolygons(source.walls, tolerance)
  return (polygons as unknown[]).filter(
    (polygon): polygon is FloorPoint[] =>
      Array.isArray(polygon) && polygon.length >= 3 && polygon.every((vertex) => isPlanPoint(vertex as FloorPoint)),
  )
}

/** 处理一次平面点击。切分的「第二点」由状态机产出线段；这里立刻切成两块轮廓返回给宿主，宿主负责生成新 `FloorRegion`（新 id、铺面沿用）并打 undo 快照。 */
function clickFloorRegionTool(
  point: PlanPoint,
  source: FloorPolygonSource,
  storedRegions: ReadonlyArray<FloorRegion> = [],
  floorId = '',
  shiftKey = false,
): FloorRegionClickResult {
  const rooms = currentFloorPolygons(source)
  // 已进入切分但还没定起点：这一次点击就是起点。
  if (state.interaction.phase === 'split') return continueFloorRegionDraw(point, source, shiftKey)

  const pick = pickFloorRegion(point, rooms, storedRegions, source.excludeLoops || [])
  // `void`：点落在已存分区的洞口里。洞口是挖空的地面，不能退回去选中整块房间，否则下一次「换铺面 / 切分」会在洞口上压出一块重叠分区。
  if (!pick || pick === 'void') return { kind: 'error', message: FLOOR_REGION_ERROR.noFloor }
  state.selection = { recordId: pick.recordId, area: pick.area, floorId }
  state.display = pick.display
  state.interaction = { ...createFloorRegionInteraction(), selectedIndex: pick.display.index }
  return {
    kind: 'selected',
    index: pick.display.index,
    label: floorRegionTitle(state.interaction, pick.display.count),
  }
}

/** 命中一块地面：**已存分区优先**，其次才是墙线围出的整块房间。房间这一路必须先做**差集**（房间 − 已存分区 − 楼板洞口）：否则在一块已被切走一半的房间的剩余区域上点选，会生成一条覆盖整间房的新记录，与已有分区重叠 —— 渲染上表现为色块互相压盖，切分与铺面都会作用到错误的面。 */
function pickFloorRegion(
  point: PlanPoint,
  rooms: ReadonlyArray<FloorPoint[]>,
  storedRegions: ReadonlyArray<FloorRegion>,
  excludeLoops: ReadonlyArray<ReadonlyArray<FloorPoint>> = [],
): FloorRegionPick | 'void' | null {
  for (let index = storedRegions.length - 1; index >= 0; index -= 1) {
    const region = storedRegions[index]
    if (!region) continue
    if (!regionHitsWithBounds(point, region.outline)) continue
    // 洞口是挖空区域：点到里面不命中任何一块地面。
    if ((region.holes || []).some((hole) => pointInPolygon(point, hole))) return 'void'
    return { recordId: region.id, area: region, display: { index, count: storedRegions.length } }
  }
  for (let index = rooms.length - 1; index >= 0; index -= 1) {
    const outline = rooms[index]
    if (!outline || !regionHitsWithBounds(point, outline)) continue
    const areas = roomRemainderAreas(outline, storedRegions, excludeLoops)
    // 后画的（数组靠后的）优先：差集结果的叠放顺序与渲染一致。
    for (let areaIndex = areas.length - 1; areaIndex >= 0; areaIndex -= 1) {
      const area = areas[areaIndex]
      if (!area || !regionHitsWithBounds(point, area.outline)) continue
      if (area.holes.some((hole) => pointInPolygon(point, hole))) continue
      return {
        recordId: null,
        area: { id: '', finish: 'theme', outline: area.outline, holes: area.holes },
        display: { index, count: rooms.length },
      }
    }
    // 点在房间里，但已被已有分区 / 洞口挖空：不能退回去生成整间房记录。
    return 'void'
  }
  return null
}

/** 差集结果的一块（外环 + 洞口），与 `FloorRegion` 的几何字段同形。 */
type FloorAreaOutline = { outline: FloorPoint[]; holes: FloorPoint[][] }

/** 复制一条环，断开与原数组/对象的引用（差集结果会被写进文档）。 */
function copyRing(ring: ReadonlyArray<FloorPoint>): FloorPoint[] {
  return ring.map((vertex) => ({
    x: vertex.x,
    y: vertex.y,
    ...(vertex.wallEdge ? { wallEdge: { ...vertex.wallEdge } } : {}),
  }))
}

/** 把 `subtractPolygonLoops` 的输出还原成「外环 + 洞口」列表。该函数的输出沿用 three `Shape` 的约定：**正面积是外环、负面积是洞**，洞本身不保证紧跟在自己的外环后面，必须按「首点落在哪个外环内」重新归属。 */
function loopsToAreas(loops: ReadonlyArray<ReadonlyArray<FloorPoint>>): FloorAreaOutline[] {
  const areas: FloorAreaOutline[] = []
  const holes: FloorPoint[][] = []
  for (const loop of loops) {
    if (!Array.isArray(loop) || loop.length < 3) continue
    const area = polygonArea(loop)
    if (area > 0) areas.push({ outline: copyRing(loop), holes: [] })
    else if (area < 0) holes.push(copyRing(loop))
  }
  if (!areas.length) {
    for (const loop of holes) areas.push({ outline: [...loop].reverse(), holes: [] })
    return areas
  }
  for (const hole of holes) {
    const home = areas
      .filter((candidate) => pointInPolygon(hole[0]!, candidate.outline, 1e-6))
      .sort((left, right) => polygonArea(left.outline) - polygonArea(right.outline))[0]
    home?.holes.push(hole)
  }
  return areas
}

/** 房间的可铺设剩余区域：房间轮廓减去已存分区与楼板洞口。差集失败（几何退化，例如墙线自相交）时回落成整间房：宁可让用户看到一次重叠，也不要因为几何异常让整个工具点不动 —— 后者更难自查。 */
function roomRemainderAreas(
  outline: ReadonlyArray<FloorPoint>,
  storedRegions: ReadonlyArray<FloorRegion>,
  excludeLoops: ReadonlyArray<ReadonlyArray<FloorPoint>>,
): FloorAreaOutline[] {
  const cutLoops: FloorPoint[][] = [
    ...excludeLoops.map(copyRing),
    ...storedRegions.flatMap((region) => [copyRing(region.outline), ...(region.holes || []).map(copyRing)]),
  ]
  const room = copyRing(outline)
  if (!cutLoops.length) return [{ outline: room, holes: [] }]
  let loops: ReadonlyArray<ReadonlyArray<FloorPoint>> = []
  try {
    loops = subtractPolygonLoops([room], cutLoops)
  } catch {
    loops = []
  }
  const areas = loopsToAreas(loops)
  return areas.length ? areas : [{ outline: room, holes: [] }]
}

/** 切分第二点：用选中区域的真实几何（含洞口）切分，而不是墙线下标。 */
function continueFloorRegionDraw(
  point: PlanPoint,
  source: FloorPolygonSource,
  shiftKey = false,
): FloorRegionClickResult {
  const selection = state.selection
  if (!selection) {
    resetFloorRegionTool()
    return { kind: 'error', message: FLOOR_REGION_ERROR.noFloor }
  }
  const pixelsPerMeter = currentPixelsPerMeter(source)
  const voids = (source.excludeLoops || []).map((loop) => [...loop])
  const hit = snapDrawPoint(point, source, shiftKey)
  if (state.interaction.pendingArcEnd) {
    const start = state.interaction.points.at(-1)!
    const end = state.interaction.pendingArcEnd
    const bulge = bendAt({ start, end }, point)
    const arcPoints = bulge
      ? floorArcPoints(start, end, bulge, pixelsPerMeter).map((sample) => ({
          x: sample.x,
          y: sample.y,
          mode: 'arc' as const,
          bulge,
        }))
      : [{ ...end, mode: 'line' as const }]
    const nextPath = flattenDrawPoints(state.interaction.points, pixelsPerMeter, arcPoints)
    const finishHit = nearestOnRing(end, selection.area.outline, Math.max(1, pixelsPerMeter * 0.01))
    if (finishHit && !state.interaction.closedLoop) return commitFloorRegionPartition(nextPath, false, source)
    const pathError = floorPathError(selection.area, nextPath, voids, state.interaction.closedLoop, false)
    if (pathError) return { kind: 'error', message: pathError }
    state.interaction = {
      ...state.interaction,
      points: [...state.interaction.points, { ...end, mode: 'arc', bulge }],
      pendingArcEnd: null,
      hoverPoint: null,
      splitStart: state.interaction.points[0] || end,
    }
    return { kind: 'drawing', label: floorRegionDrawHint(state.interaction) }
  }
  if (!state.interaction.points.length) {
    const pathError = floorPathError(selection.area, [hit.point], voids, !hit.finish, false)
    if (pathError) return { kind: 'error', message: pathError }
    state.interaction = setSplitStart(state.interaction, hit.point)
    state.interaction.closedLoop = !hit.finish
    return { kind: 'awaiting-end', label: floorRegionDrawHint(state.interaction) }
  }
  const last = state.interaction.points.at(-1)!
  if (Math.hypot(hit.point.x - last.x, hit.point.y - last.y) < 1e-5) return { kind: 'error', message: '请拉开相邻点。' }
  if (state.interaction.segmentMode === 'arc') {
    const pathError = floorPathError(
      selection.area,
      [...flattenDrawPoints(state.interaction.points, pixelsPerMeter), hit.point],
      voids,
      state.interaction.closedLoop,
      false,
    )
    if (pathError) return { kind: 'error', message: pathError }
    state.interaction = { ...state.interaction, pendingArcEnd: hit.point, hoverPoint: null }
    return { kind: 'drawing', label: FLOOR_REGION_PROMPT.splitBulge }
  }
  const nextPoints: FloorDrawPoint[] = [...state.interaction.points, { x: hit.point.x, y: hit.point.y, mode: 'line' }]
  const nextPath = flattenDrawPoints(nextPoints, pixelsPerMeter)
  if (hit.finish && !state.interaction.closedLoop) return commitFloorRegionPartition(nextPath, false, source)
  if (
    state.interaction.closedLoop &&
    state.interaction.points[0] &&
    Math.hypot(hit.point.x - state.interaction.points[0].x, hit.point.y - state.interaction.points[0].y) <=
      Math.max(1, pixelsPerMeter * 0.01) &&
    nextPoints.length >= 3
  ) {
    return commitFloorRegionPartition(
      flattenDrawPoints(nextPoints.slice(0, -1), pixelsPerMeter).concat([state.interaction.points[0]]),
      true,
      source,
    )
  }
  const pathError = floorPathError(selection.area, nextPath, voids, state.interaction.closedLoop, false)
  if (pathError) return { kind: 'error', message: pathError }
  state.interaction = {
    ...state.interaction,
    points: nextPoints,
    hoverPoint: null,
    splitStart: nextPoints[0] || hit.point,
  }
  return { kind: 'drawing', label: floorRegionDrawHint(state.interaction) }
}

function commitFloorRegionPartition(
  path: FloorPoint[],
  closed: boolean,
  source: FloorPolygonSource,
): FloorRegionClickResult {
  const selection = state.selection
  if (!selection) return { kind: 'error', message: FLOOR_REGION_ERROR.noFloor }
  const pixelsPerMeter = currentPixelsPerMeter(source)
  const walls = Array.isArray(source.walls) ? (source.walls as any[]) : []
  const voids = (source.excludeLoops || []).map((loop) => [...loop])
  const result = partitionFloor(
    selection.area,
    path.map((point) => ({
      x: point.x,
      y: point.y,
      mode: (point as FloorDrawPoint).mode,
      bulge: (point as FloorDrawPoint).bulge,
    })),
    closed,
    voids,
    pixelsPerMeter,
    walls,
  )
  if (result.error) return { kind: 'error', message: result.error }
  state.interaction = cancelSplit(state.interaction)
  return {
    kind: 'partition',
    parts: (result.parts || []).map((part) => ({ outline: part.outline, holes: part.holes })),
  }
}

function isPlanPoint(value: FloorPoint | undefined): value is FloorPoint {
  return Boolean(value) && Number.isFinite(value?.x) && Number.isFinite(value?.y)
}

function applySplitToFloorRegions(
  regions: readonly FloorRegion[],
  selected: { recordId: string | null; area: Pick<FloorRegion, 'finish' | 'tones' | 'levelCm'> },
  pieces: { left: FloorRegionSplitSide; right: FloorRegionSplitSide },
  createId: (prefix: string) => string,
): FloorRegion[] {
  const originalIndex = selected.recordId ? regions.findIndex((region) => region.id === selected.recordId) : -1
  const source = originalIndex >= 0 ? regions[originalIndex]! : selected.area
  const finish = source.finish
  const inherited = {
    ...(validFloorLevelCm(source.levelCm) && source.levelCm ? { levelCm: source.levelCm } : {}),
    ...(source.tones ? { tones: { ...source.tones } } : {}),
  }
  const left: FloorRegion = {
    id: createId('floor-region'),
    finish,
    outline: pieces.left.outline,
    holes: pieces.left.holes,
    ...inherited,
  }
  const right: FloorRegion = {
    id: createId('floor-region'),
    finish,
    outline: pieces.right.outline,
    holes: pieces.right.holes,
    ...(inherited.levelCm ? { levelCm: inherited.levelCm } : {}),
    ...(inherited.tones ? { tones: { ...inherited.tones } } : {}),
  }
  if (originalIndex >= 0) return [...regions.slice(0, originalIndex), left, right, ...regions.slice(originalIndex + 1)]
  return [...regions, left, right]
}

/** 切分完成后清空选中：两块新区域各有新 id，继续保留旧记录会编辑到已经被替换的那一块。 */
function clearFloorRegionSelection(): void {
  state.interaction = createFloorRegionInteraction()
  state.selection = null
  state.display = null
}

/** 把当前选区同步到 facade（检查器显隐 / 标题）。集中在这里而不是在每次点击后各写一遍：`select` / `split` / `error` / `reset` 四条路径只要漏一条，就会出现「面板还开着但已经没选中」这种很难查的错位。 */
function syncFloorRegionFacade(
  patch: (partial: { floorRegion: FloorRegionFacadeValue }) => void,
  _regionCount = 0,
): void {
  patch({ floorRegion: floorRegionFacadeValue() })
}

/** facade 上的选区形态。 */
type FloorRegionFacadeValue = { label: string; regionCount: number; canSplit: boolean } | null

/** 由当前交互状态算出 facade 值（选中信息由 `clickFloorRegionTool` 写入状态）。 */
export function floorRegionFacadeValue(_regionCount = 0): FloorRegionFacadeValue {
  if (!state.selection) return null
  const count = state.display?.count ?? 0
  return {
    label: state.display ? floorRegionTitle(state.interaction, count) : '地面分区',
    regionCount: count,
    canSplit: true,
  }
}

/** 移除选中的分区（检查器「移除分区」）。 */
function removeFloorRegionAt(regions: readonly FloorRegion[], index: number): FloorRegion[] | null {
  if (index < 0 || index >= regions.length) return null
  return [...regions.slice(0, index), ...regions.slice(index + 1)]
}

/** 「显示本层地暖盘管」复选框的节点 id。与 `StudioView.vue` 的标记一一对应；放常量而不是各写字符串，改名时只有一处要改。 */
const UNDERFLOOR_HEATING_INPUT_ID = 'floor-underfloor-heating'

/** 把楼层开关同步到复选框（切换楼层 / 重载文档后调用）。 */
function syncUnderfloorHeatingToggle(enabled: boolean): void {
  const input = document.getElementById(UNDERFLOOR_HEATING_INPUT_ID) as HTMLInputElement | null
  if (input) input.checked = enabled
}

/** 换工具时清空（分支放在这里，避免给宿主的 `selectStudioTool` 增加复杂度）。 */
export function resetFloorRegionToolIfLeaving(nextToolId: string): void {
  if (nextToolId === 'floor-region') return
  resetFloorRegionTool()
}

/** 绑定「显示本层地暖盘管」开关（只绑一次）。开关写的是**楼层**字段 `underfloorHeating`，然后请求重建建筑层 —— 盘管是与地面板一起挂的，不重建就不会出现/消失。 */
function installUnderfloorHeatingToggle(host: {
  floors: () => ReadonlyArray<{ id?: string; underfloorHeating?: boolean }>
  activeFloorId: () => string
  markDirty: () => void
  rebuildArchitecture: () => void
  notify: (message: string, kind?: string) => void
}): void {
  const input = document.getElementById(UNDERFLOOR_HEATING_INPUT_ID) as HTMLInputElement | null
  if (!input || input.dataset.floorUnderfloorBound === '1') return
  input.dataset.floorUnderfloorBound = '1'
  input.addEventListener('change', () => {
    const floor = host.floors().find((candidate) => candidate.id === host.activeFloorId())
    if (!floor) {
      host.notify('没有找到当前楼层，无法切换地暖盘管。', 'error')
      return
    }
    floor.underfloorHeating = input.checked
    host.markDirty()
    host.rebuildArchitecture()
  })
}

/** `handlePointerDown` 转发所需的宿主能力（显式传入，避免依赖弱类型的 deps 对象）。 */
type FloorRegionPointerHost = {
  point: PlanPoint
  shiftKey?: boolean
  source: FloorPolygonSource
  activeFloorId: string
  /** 所有楼层记录（只读用于查找当前层）。 */
  floors: ReadonlyArray<{ id?: string; floorRegions?: FloorRegion[]; underfloorHeating?: boolean }>
  createId: (prefix: string) => string
  pushUndoEntry: () => void
  markDocumentDirty: () => void
  notify: (message: string, kind?: string) => void
}

/** 一次「地面分区」点击的**完整处理**（含提示、落盘、facade 同步）。全部收在这里是为了让 `handlePointerDown` 只留一行调用 —— 那个文件已经很大，一次 if/else 链就会让分支数再涨一截。 */
export function handleFloorRegionPointer(
  host: FloorRegionPointerHost,
  patchFacade: (partial: { floorRegion: FloorRegionFacadeValue }) => void,
): void {
  const activeFloor = host.floors.find((floorRecord) => floorRecord.id === host.activeFloorId)
  // 换过楼层：旧选中的几何 / 记录 / 切分起点都属于上一层，必须先清空再判断这次点击。这样落到新楼层的点击是「选中这块地面」，而不是继续切上一层的区域。
  if (state.selection?.floorId && state.selection.floorId !== host.activeFloorId) resetFloorRegionTool()
  // 命中测试必须同时看已存分区与墙线房间：只看墙线时，切分出来的子块永远选不中。
  const result = clickFloorRegionTool(
    host.point,
    host.source,
    activeFloor?.floorRegions || [],
    host.activeFloorId,
    host.shiftKey,
  )
  if (result.kind === 'error') {
    host.notify(result.message, 'error')
  } else if (result.kind === 'awaiting-end' || result.kind === 'drawing') {
    host.notify(result.label, 'info')
  } else if (result.kind === 'selected') {
    host.notify(`已选中${result.label}`, 'info')
  } else if (result.kind === 'partition') {
    applyPartition(host, result.parts)
  } else {
    applySplit(host, result.pieces)
  }
  // 选中/切分之后顺手把楼层的地暖开关状态同步到复选框：切楼层不重建检查器，不在这里同步会显示上一层勾选状态。
  syncUnderfloorHeatingToggle(
    host.floors.find((floorRecord) => floorRecord.id === host.activeFloorId)?.underfloorHeating === true,
  )
  syncFloorRegionFacade(patchFacade)
  // 选区变了：检查器的铺面高亮、深浅值与「移除分区」可用性都要跟着重画。
  repaintFloorRegionInspector()
}

function applySplit(
  host: FloorRegionPointerHost,
  pieces: { left: FloorRegionSplitSide; right: FloorRegionSplitSide },
): void {
  const selection = state.selection
  const activeFloor = host.floors.find((floorRecord) => floorRecord.id === host.activeFloorId)
  if (!activeFloor || !selection) {
    host.notify('没有找到当前楼层，无法切分地面。', 'error')
    return
  }
  // 切分用的是选中时缓存的几何；楼层已变时必须拒绝，否则会把旧楼层的轮廓写进新楼层。
  if (selection.floorId && selection.floorId !== host.activeFloorId) {
    clearFloorRegionSelection()
    host.notify('已切换楼层，请在新楼层重新点选一块地面。', 'warning')
    return
  }
  host.pushUndoEntry()
  activeFloor.floorRegions = applySplitToFloorRegions(activeFloor.floorRegions || [], selection, pieces, host.createId)
  clearFloorRegionSelection()
  host.markDocumentDirty()
  host.notify('已分割为两块地面。', 'success')
}

function applyPartition(host: FloorRegionPointerHost, parts: FloorRegionSplitSide[]): void {
  const selection = state.selection
  const activeFloor = host.floors.find((floorRecord) => floorRecord.id === host.activeFloorId)
  if (!activeFloor || !selection || parts.length < 2) {
    host.notify('没有找到当前楼层，无法切分地面。', 'error')
    return
  }
  if (selection.floorId && selection.floorId !== host.activeFloorId) {
    clearFloorRegionSelection()
    host.notify('已切换楼层，请在新楼层重新点选一块地面。', 'warning')
    return
  }
  host.pushUndoEntry()
  const originalIndex = selection.recordId
    ? (activeFloor.floorRegions || []).findIndex((region) => region.id === selection.recordId)
    : -1
  const source = originalIndex >= 0 ? activeFloor.floorRegions![originalIndex]! : selection.area
  const created = parts.map((part, index) => ({
    id: !index && source.id ? source.id : host.createId('floor-region'),
    finish: source.finish || 'theme',
    outline: part.outline,
    holes: part.holes,
    ...(source.levelCm ? { levelCm: source.levelCm } : {}),
    ...(source.tones ? { tones: { ...source.tones } } : {}),
  }))
  const regions = activeFloor.floorRegions || []
  activeFloor.floorRegions =
    originalIndex >= 0
      ? [...regions.slice(0, originalIndex), ...created, ...regions.slice(originalIndex + 1)]
      : [...regions, ...created]
  clearFloorRegionSelection()
  host.markDocumentDirty()
  host.notify(parts.length > 2 ? '已划出新的地面区域。' : '已分割为两块地面。', 'success')
}

export function setFloorRegionSegmentMode(mode: 'line' | 'arc'): boolean {
  if (state.interaction.phase !== 'split') return false
  if (state.interaction.pendingArcEnd) return false
  state.interaction = { ...state.interaction, segmentMode: mode, hoverPoint: null }
  return true
}

export function handleFloorRegionHover(point: PlanPoint): boolean {
  if (state.interaction.phase !== 'split') return false
  state.interaction = { ...state.interaction, hoverPoint: point }
  return true
}

export function handleFloorRegionKey(
  key: string,
  host: FloorRegionPointerHost,
  patchFacade: (partial: { floorRegion: FloorRegionFacadeValue }) => void,
): boolean {
  if (state.interaction.phase !== 'split') return false
  if (key === 'Escape') {
    cancelFloorRegionSplit()
  } else if (key === 'Backspace') {
    if (state.interaction.pendingArcEnd) state.interaction = { ...state.interaction, pendingArcEnd: null }
    else {
      const nextPoints = state.interaction.points.slice(0, -1)
      state.interaction = nextPoints.length
        ? { ...state.interaction, points: nextPoints, splitStart: nextPoints[0] || null, hoverPoint: null }
        : { ...state.interaction, points: [], splitStart: null, closedLoop: false, hoverPoint: null }
    }
  } else if (key.toLowerCase() === 'a') {
    if (!setFloorRegionSegmentMode(state.interaction.segmentMode === 'arc' ? 'line' : 'arc')) return true
  } else if (key === 'Enter') {
    if (state.interaction.pendingArcEnd) {
      host.notify('请先点击定弧度。', 'warning')
    } else if (state.interaction.closedLoop && state.interaction.points.length >= 3) {
      const pixelsPerMeter = currentPixelsPerMeter(host.source)
      const result = commitFloorRegionPartition(
        flattenDrawPoints(state.interaction.points, pixelsPerMeter),
        true,
        host.source,
      )
      if (result.kind === 'error') host.notify(result.message, 'error')
      else if (result.kind === 'partition') applyPartition(host, result.parts)
    } else {
      host.notify('请点到外边界完成切分。', 'warning')
    }
  } else {
    return false
  }
  syncFloorRegionFacade(patchFacade)
  return true
}

/* 地面分区的「铺面 / 深浅」落盘与切分同一条提交链：`pushUndoEntry → 改楼层记录 → markDocumentDirty`。色档是**分区 × 主题**的（同口径）：同一块地面在「默认风格 / 暖阳原木 / 自然木语」下各存一档，切换风格不会互相覆盖。 */

/** 铺面/色档落盘需要的宿主（比点击宿主窄：不需要 point / source）。 */
type FloorRegionCommitHost = {
  activeFloorId: string
  floors: Array<{
    id?: string
    scene?: {
      settings?: { previewFloorGap?: number; exportFloorGap?: number }
      walls?: unknown[]
      doors?: unknown[]
      items?: unknown[]
    }
    floorRegions?: FloorRegion[]
    floorFinishTones?: Partial<Record<FloorToneKind, number>>
  }>
  /** 新分区 id 生成器；只有「第一次给未落盘房间改铺面」时才需要。 */
  createId?: (prefix: string) => string
  pushUndoEntry: () => void
  markDocumentDirty: () => void
  notify: (message: string, kind?: string) => void
}

function commitSelectedFloorRegionFinish(host: FloorRegionCommitHost, finish: FloorFinish): boolean {
  const activeFloor = host.floors.find((floorRecord) => floorRecord.id === host.activeFloorId)
  const selection = state.selection
  if (!activeFloor || !selection) {
    host.notify('请先在平面上点选一块地面。', 'warning')
    return false
  }
  // 选中后切过楼层：几何与 recordId 都属于旧楼层，继续写会把轮廓落到错误的层。
  if (selection.floorId && selection.floorId !== host.activeFloorId) {
    clearFloorRegionSelection()
    host.notify('已切换楼层，请在新楼层重新点选一块地面。', 'warning')
    return false
  }
  const storedRegion = selection.recordId
    ? activeFloor.floorRegions?.find((region) => region.id === selection.recordId)
    : undefined
  if (storedRegion) {
    if (storedRegion.finish === finish) return false
    host.pushUndoEntry()
    storedRegion.finish = finish
    state.selection = { recordId: storedRegion.id, area: storedRegion, floorId: host.activeFloorId }
    host.markDocumentDirty()
    return true
  }
  // 还没落盘的房间：默认铺面就是 theme，再点「原色 / 跟随主题」不必生成一条无意义记录。
  if (finish === 'theme') return false
  if (!host.createId) {
    host.notify('无法创建地面分区，请刷新后重试。', 'error')
    return false
  }
  host.pushUndoEntry()
  const created: FloorRegion = {
    id: host.createId('floor-region'),
    finish,
    outline: selection.area.outline.map((vertex) => ({ x: vertex.x, y: vertex.y })),
    holes: (selection.area.holes || []).map((hole) => hole.map((vertex) => ({ x: vertex.x, y: vertex.y }))),
  }
  activeFloor.floorRegions = [...(activeFloor.floorRegions || []), created]
  state.selection = { recordId: created.id, area: created, floorId: host.activeFloorId }
  // 记录数变了：标题里的 `1/N` 要跟着更新（否则还停在房间序号 / 房间总数）。
  state.display = { index: activeFloor.floorRegions.length - 1, count: activeFloor.floorRegions.length }
  state.interaction = { ...createFloorRegionInteraction(), selectedIndex: state.display.index }
  syncFloorRegionFacade(patchStudioFacadeState)
  host.markDocumentDirty()
  return true
}

/** 设置**选中分区**在当前主题下的色档，范围夹到 ±20。`0` 会从 `tones` 里删掉该主题键：`0` 与缺省等价，写满三键会把文档撑大（与 `normalizeRegionTones` 的读取口径一致）。 */
/** 提交选中分区的地面高差（厘米整数，-300..300；0 归零并删除字段）。 */
function commitFloorRegionLevel(host: FloorRegionCommitHost, levelCm: number): boolean {
  const activeFloor = host.floors.find((floorRecord) => floorRecord.id === host.activeFloorId)
  const selection = state.selection
  if (!activeFloor || !selection) {
    host.notify('请先在平面上点选一块地面。', 'warning')
    return false
  }
  if (selection.floorId && selection.floorId !== host.activeFloorId) {
    clearFloorRegionSelection()
    host.notify('已切换楼层，请在新楼层重新点选一块地面。', 'warning')
    return false
  }
  if (!validFloorLevelCm(levelCm)) {
    host.notify('地面下沉和上抬最多 3 米，最多两位小数。', 'warning')
    return false
  }
  const storedRegion = selection.recordId
    ? activeFloor.floorRegions?.find((region) => region.id === selection.recordId)
    : undefined
  const previousLevel = storedRegion?.levelCm
  if (storedRegion && (storedRegion.levelCm || 0) === levelCm) return false
  const target: FloorRegion = storedRegion
    ? storedRegion
    : {
        id: host.createId ? host.createId('floor-region') : `floor-region-${Date.now()}`,
        finish: selection.area.finish || 'theme',
        outline: selection.area.outline.map((vertex) => ({ x: vertex.x, y: vertex.y })),
        holes: (selection.area.holes || []).map((hole) => hole.map((vertex) => ({ x: vertex.x, y: vertex.y }))),
      }
  if (!storedRegion && !host.createId) {
    host.notify('无法创建地面分区，请刷新后重试。', 'error')
    return false
  }
  const applyLevel = (region: FloorRegion, value: number) => {
    if (value === 0) delete region.levelCm
    else region.levelCm = value
  }
  applyLevel(target, levelCm)
  const candidateRegions = storedRegion ? activeFloor.floorRegions || [] : [...(activeFloor.floorRegions || []), target]
  const conflict = validateLevelsScene(
    candidateRegions,
    activeFloor.scene,
    activeFloor.scene,
    Number((activeFloor.scene as any)?.calibration?.pixelsPerMeter) || 100,
  )
  if (conflict) {
    if (storedRegion) applyLevel(target, previousLevel || 0)
    host.notify(conflict, 'error')
    refreshFloorRegionInspector(host as FloorRegionInspectorHost)
    return false
  }
  host.pushUndoEntry()
  if (!storedRegion) {
    activeFloor.floorRegions = candidateRegions
    state.selection = { recordId: target.id, area: target, floorId: host.activeFloorId }
    state.display = { index: candidateRegions.length - 1, count: candidateRegions.length }
    state.interaction = { ...createFloorRegionInteraction(), selectedIndex: state.display.index }
    syncFloorRegionFacade(patchStudioFacadeState)
  } else {
    state.selection = { recordId: target.id, area: target, floorId: host.activeFloorId }
  }
  host.markDocumentDirty()
  return true
}

function commitFloorRegionTone(host: FloorRegionCommitHost, style: FloorToneStyle, tone: number): boolean {
  const activeFloor = host.floors.find((floorRecord) => floorRecord.id === host.activeFloorId)
  if (!activeFloor) {
    host.notify('没有找到当前楼层，无法调整铺面深浅。', 'warning')
    return false
  }
  const selection = state.selection
  // 未落盘的房间没有 `tones` 可写：深浅只作用在已经选了木地板/瓷砖的分区上（铺面是 `theme` 时深浅由场景风格决定，本来也不允许调）。
  const storedRegion = selection?.recordId
    ? activeFloor.floorRegions?.find((region) => region.id === selection.recordId)
    : undefined
  if (!storedRegion) {
    host.notify('请先为该区域选择木地板或瓷砖，再调整深浅。', 'warning')
    return false
  }
  if (storedRegion.finish !== 'wood' && storedRegion.finish !== 'tile') {
    host.notify('跟随主题的铺面不支持单独调深浅。', 'warning')
    return false
  }
  const nextTones = normalizeRegionTones(storedRegion.tones),
    nextTone = clampFloorTone(tone)
  if (nextTones[style] === nextTone) return false
  host.pushUndoEntry()
  nextTones[style] = nextTone
  if (hasNonZeroTone(nextTones)) storedRegion.tones = compactRegionTones(nextTones)
  else delete storedRegion.tones
  host.markDocumentDirty()
  return true
}

/* 地面分区检查器的 DOM 绑定检查器能显示但按钮是死的，是因为**没人把 DOM 事件接到上面两个 commit**。 */

/** 绑定检查器所需的宿主：落盘所需数据 + 场景风格 + 重绘。 */
type FloorRegionInspectorHost = FloorRegionCommitHost & {
  /** 场景风格（决定铺面文案与瓷砖显隐）。 */
  sceneStyle: () => string
  /** 提交后的重绘（分区板与盘管）。 */
  refresh: () => void
}

/** 已绑定的检查器宿主。 */
let boundInspectorHost: FloorRegionInspectorHost | null = null

/** 选区变化后重画控件（未绑定时是 no-op）。 */
function repaintFloorRegionInspector(): void {
  boundInspectorHost && refreshFloorRegionInspector(boundInspectorHost)
}

/** 当前选中分区的几何。先按 `recordId` 查已存记录；记录不存在（或选中的是未落盘房间）时回落到选择时保存的区域几何 —— 这样「点选房间 → 直接换铺面」在还没有任何分区的新户型上也能用。 */
function selectedFloorRegionOf(host: FloorRegionCommitHost): FloorRegion | null {
  const selection = state.selection
  if (!selection) return null
  const activeFloor = host.floors.find((floorRecord) => floorRecord.id === host.activeFloorId)
  const storedRegion = selection.recordId
    ? activeFloor?.floorRegions?.find((region) => region.id === selection.recordId)
    : undefined
  return storedRegion ?? selection.area
}

/** 把当前状态算成视图（供 `paintFloorRegionInspector` 使用）。 */
function currentFloorRegionInspectorView(
  host: FloorRegionCommitHost & { sceneStyle: () => string },
): ReturnType<typeof floorRegionInspectorView> {
  const activeFloor = host.floors.find((floorRecord) => floorRecord.id === host.activeFloorId),
    region = selectedFloorRegionOf(host),
    sceneStyle = host.sceneStyle(),
    // 色档是分区 × 主题的：面板显示的是「这块地在当前主题下的档位」，旧文档没有分区 `tones` 时由 `regionToneForStyle` 回落到楼层级色档。
    tone = region ? regionToneForStyle(region, sceneStyle, activeFloor?.floorFinishTones ?? {}) : 0
  return floorRegionInspectorView(
    // 未落盘的房间没有 record 可删：此时「移除分区」应禁用（删它等于删空气）。
    region ? { finish: region.finish, canRemove: !!state.selection?.recordId, levelCm: region.levelCm } : null,
    tone,
    sceneStyle,
    {
      floorGap:
        typeof activeFloor?.scene?.settings?.previewFloorGap === 'number'
          ? activeFloor.scene.settings.previewFloorGap
          : typeof activeFloor?.scene?.settings?.exportFloorGap === 'number'
            ? activeFloor.scene.settings.exportFloorGap
            : undefined,
    },
  )
}

/** 重画检查器控件（值 / 文案 / 显隐）。不改容器的 `hidden` —— 那由 facade 决定。 */
function refreshFloorRegionInspector(host: FloorRegionInspectorHost): void {
  paintFloorRegionInspector(document, currentFloorRegionInspectorView(host))
}

/** 绑定检查器的全部交互，返回解绑函数。事件委托到容器上：按钮会被重绘（`textContent` 变化不影响监听），逐元素绑要跟着重建。 */
export function bindFloorRegionInspector(host: FloorRegionInspectorHost): () => void {
  const inspectorSection = document.getElementById('floor-region-inspector')
  if (!inspectorSection) return () => {}
  const commitAndRefresh = (commit: () => boolean) => () => {
    commit() && (host.refresh(), refreshFloorRegionInspector(host))
  }

  const handleClick = (clickEvent: Event) => {
    const clickTarget = clickEvent.target as HTMLElement | null
    if (!clickTarget) return
    const finishButton = clickTarget.closest<HTMLElement>('[data-floor-finish]')
    if (finishButton) {
      const finish = finishButton.dataset.floorFinish as FloorFinish | undefined
      finish === 'theme' || finish === 'wood' || finish === 'tile'
        ? commitAndRefresh(() => commitSelectedFloorRegionFinish(host, finish))()
        : undefined
      return
    }
    if (clickTarget.closest('[data-floor-tone-reset]')) {
      commitAndRefresh(() => commitFloorRegionTone(host, currentFloorRegionToneStyle(host), 0))()
      return
    }
    if (clickTarget.closest('[data-floor-level-reset]')) {
      commitAndRefresh(() => commitFloorRegionLevel(host, 0))()
      return
    }
    if (clickTarget.closest('[data-floor-region-remove]')) {
      const selection = state.selection,
        activeFloor = host.floors.find((floorRecord) => floorRecord.id === host.activeFloorId)
      // 选中未落盘房间时没有记录可删（按钮也已禁用）；这里再兜一次，避免误删邻居。
      if (!selection?.recordId || !activeFloor?.floorRegions) return
      const regionIndex = activeFloor.floorRegions.findIndex((region) => region.id === selection.recordId)
      const nextRegions = regionIndex >= 0 ? removeFloorRegionAt(activeFloor.floorRegions, regionIndex) : null
      if (!nextRegions) return
      host.pushUndoEntry()
      activeFloor.floorRegions = nextRegions
      // 记录按 id 删除，剩余记录的相对顺序不变；清空选中避免面板继续指向已删记录。
      clearFloorRegionSelection()
      host.markDocumentDirty()
      syncFloorRegionFacade(patchStudioFacadeState)
      host.refresh()
      refreshFloorRegionInspector(host)
    }
  }

  /** 深浅输入：`change` 提交（避免每敲一位就写一次撤销栈），Enter 同 `change`。 */
  const commitToneFromInput = () => {
    const toneInput = document.querySelector<HTMLInputElement>('#floor-tone-input')
    if (!toneInput) return
    const parsedTone = Number(toneInput.valueAsNumber)
    if (!Number.isFinite(parsedTone)) {
      // 非法输入（空串 / 只打了负号）：恢复成当前档位，不要拿 NaN 去写文档。
      refreshFloorRegionInspector(host)
      return
    }
    commitAndRefresh(() => commitFloorRegionTone(host, currentFloorRegionToneStyle(host), parsedTone))()
  }

  /** 高差输入：以米显示，内部换算为整数厘米；非法/超限/超过两位小数拒绝并还原。 */
  const commitLevelFromInput = () => {
    const levelInput = document.querySelector<HTMLInputElement>('#floor-level-input')
    if (!levelInput) return
    const raw = levelInput.value.trim()
    if (!/^-?\d+(?:\.\d{1,2})?$/.test(raw)) {
      host.notify('地面下沉和上抬最多 3 米，最多两位小数。', 'warning')
      refreshFloorRegionInspector(host)
      return
    }
    const meters = Number(raw)
    if (!Number.isFinite(meters) || Math.abs(meters) > 3) {
      host.notify('地面下沉和上抬最多 3 米，最多两位小数。', 'warning')
      refreshFloorRegionInspector(host)
      return
    }
    const levelCm = Math.round(meters * 100)
    commitAndRefresh(() => commitFloorRegionLevel(host, levelCm))()
  }

  const handleChange = (changeEvent: Event) => {
    const target = changeEvent.target as HTMLElement | null
    if (target?.id === 'floor-tone-input') commitToneFromInput()
    else if (target?.id === 'floor-level-input') commitLevelFromInput()
  }

  const handleKeydown = (keyEvent: KeyboardEvent) => {
    if (keyEvent.key === 'Escape') {
      const target = keyEvent.target as HTMLElement | null
      if (target?.id === 'floor-level-input') {
        refreshFloorRegionInspector(host)
        target.blur()
        return
      }
      // Esc：画线中放弃第一个点；否则清空选中（与勾选态一致）。
      isAwaitingFloorRegionSplit()
        ? (cancelFloorRegionSplit(), refreshFloorRegionInspector(host), host.refresh())
        : (clearFloorRegionSelection(), syncFloorRegionFacade(patchStudioFacadeState))
      return
    }
    const target = keyEvent.target as HTMLElement | null
    if (keyEvent.key === 'Enter' && target?.id === 'floor-tone-input') commitToneFromInput()
    else if (keyEvent.key === 'Enter' && target?.id === 'floor-level-input') commitLevelFromInput()
  }

  inspectorSection.addEventListener('click', handleClick)
  inspectorSection.addEventListener('change', handleChange)
  inspectorSection.addEventListener('keydown', handleKeydown)
  boundInspectorHost = host
  refreshFloorRegionInspector(host)
  return () => {
    inspectorSection.removeEventListener('click', handleClick)
    inspectorSection.removeEventListener('change', handleChange)
    inspectorSection.removeEventListener('keydown', handleKeydown)
    boundInspectorHost === host && (boundInspectorHost = null)
  }
}

/** 当前深浅该写到哪个主题键（跟随场景风格，未知风格按 `default`）。 */
function currentFloorRegionToneStyle(host: FloorRegionInspectorHost): FloorToneStyle {
  return normalizedToneStyle(host.sceneStyle())
}
