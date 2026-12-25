/** 地面分区高差几何引擎（对齐 0.9.8 `studio-levels-trial.js`）。 */

import {
  clampWindowT,
  closedWallFloorPolygons,
  closedWallRoomPolygons,
  defaultDoorOpening,
  doorLeafSpec,
  pointInPolygon,
  polygonArea,
  projectPointToSegment,
  tracePartitionedPolygonLoops,
} from './geometry'
import { floorFinishLayers, floorRegionVoids, type FloorPoint, type FloorRegion } from './floor-finish'
import { resolveFloorEdges } from './floor-partition'
import { itemTypeCatalog } from '../items/item-catalog'
import { canSitOnSurface, canSupportItems } from '../items/placement/surface-snap'
import { hasItemThreeTilt } from '../items/item-pose'
import { TV_FLOOR_STAND } from '../items/models'

export const FLOOR_LEVEL_LIMIT_CM = 300
const EPSILON = 1e-6

function resolveFloorEdgesSafe(regions: ReadonlyArray<any>, walls: ReadonlyArray<any>, pixelsPerMeter: number) {
  try {
    return resolveFloorEdges(regions as FloorRegion[], [...walls], pixelsPerMeter)
  } catch {
    return [...regions]
  }
}

/** 会按落地面积判定高差/跨界的落地类物件（`studio-levels-trial.js` 的 V 表）。 */
const FLOOR_STANDING_TYPES = new Set(
  (
    'chair fan rug round-rug sofa sofa-l sofa-single robotvacuum bed floorlamp washer dryer fridge floorac ' +
    'airpurifier toilet bathtub wardrobe smallcar suv scooter office-chair bookcase floor-washer loft-bed-circle ' +
    'arched-glass-console double-open-wardrobe tower-speaker round-double-bed single-glass-cabinet magazine-rack ' +
    'shoe-bench umbrella-stand folding-screen suitcase rice-bin tatami bed-end-bench bed-storage-chest shower-stool ' +
    'mop-sink foot-spa paper-shredder building-block-table kids-tent kids-slide kids-swing ball-pit play-kitchen ' +
    'doll-shelf pet-fountain pet-feeder litter-tray smart-litter-box pet-pen dog-crate cat-scratcher pet-steps ' +
    'pet-stroller floor-sculpture spin-bike rowing-machine weight-bench barbell-rack punching-bag pilates-reformer ' +
    'foosball-table air-hockey-table racing-cockpit plant-monstera plant-snake plant-palm plant-rubber pet-bed-bowls ' +
    'storage-box storage-cart cat-tree pet-dryer drying-rack single-rail-rack laundry-basket bar-stool ' +
    'home-network-cabinet full-length-mirror coat-rack trash-bin guitar-stand rocking-chair baby-crib ' +
    'child-highchair rocking-horse drum-kit keyboard-stand yoga-set treadmill easel-board elliptical bicycle-rack ' +
    'mahjong-table ping-pong-table arcade-machine dumbbell-rack cello-stand drawer-chest dehumidifier heater bunk-bed ' +
    'pool-table aquarium glasscabinet shelf kitchensink kitchencooktop tea_bar_machine dishwasher speaker plant piano ' +
    'squattoilet glasspartition basin'
  ).split(/\s+/),
)

/** 圆形占地类型（按归一化圆面积计算）。 */
const ROUND_TYPES = new Set(['round-rug', 'rounddiningtable', 'rounddiningtableturntable'])

export type LevelCap = {
  regionId?: string
  loops: FloorPoint[][]
  offset: number
  finish?: string
  kind?: string
}

export type LevelSide = {
  u: FloorPoint
  v: FloorPoint
  offset: number
  bottom: number
}

export type TrialSupportPlacement = {
  offset: number
  cross: boolean
  missing: boolean
  via?: string
  rise?: number | null
}

export type TrialLayout = {
  caps: LevelCap[]
  base: number
  top: number
  sides: LevelSide[]
  support: (
    descriptor: { width: number; depth: number; rotation?: number; type?: string },
    center: { x: number; z: number },
    preferMin?: boolean,
  ) => TrialSupportPlacement
  at: (x: number, y: number, fallback?: number | null) => number | null
}

export type TrialLayoutSource = Pick<FloorRegion, 'id' | 'outline' | 'holes'> & { levelCm?: number }

export type LevelItem = {
  id?: string
  x?: number
  y?: number
  elevation?: number
  height?: number
  width?: number
  depth?: number
  rotation?: number
  type?: string
  tvMountStyle?: string
  trialSupport?: string | null
  heightBase?: 'floor' | 'fixed'
  surfaceRatio?: number
  verticalRotation?: number
  rollRotation?: number
}

const HEIGHT_FIXED_TYPES = new Set([
  'slim-recessed-cabinet',
  'entryway-niche-cabinet',
  'electric-fireplace',
  'water-purifier',
  'disinfection-cabinet',
  'module-steps',
  'user-decoration',
  'planlabel',
])
const HEIGHT_NO_FOLLOW_TYPES = new Set([
  'beam',
  'pillar',
  'flooropening',
  'exhaust-fan',
  'airer',
  'downlight',
  'ceilinglight',
  'striplight',
  'elevator',
  'ceiling-fan',
  'bath-heater',
])

export function canFollowFloor(item: { type?: string }) {
  return !HEIGHT_NO_FOLLOW_TYPES.has(String(item.type || '')) && !/^(garden|courtyard)-/.test(String(item.type || ''))
}

function floorStanding(item: LevelItem) {
  return (
    FLOOR_STANDING_TYPES.has(String(item.type || '')) ||
    (item.type === 'tv' && [TV_FLOOR_STAND, 'mobile'].includes(String(item.tvMountStyle)))
  )
}

export function defaultHeightBase(item: LevelItem) {
  return floorStanding(item) ||
    HEIGHT_FIXED_TYPES.has(String(item.type || '')) ||
    canSitOnSurface(item) ||
    (item.type === 'tv' && item.tvMountStyle === 'tabletop')
    ? 'floor'
    : 'fixed'
}

export function followsFloor(item: LevelItem) {
  return item.heightBase
    ? item.heightBase === 'floor' && canFollowFloor(item)
    : floorStanding(item) || (canSitOnSurface(item) && !item.elevation && !item.trialSupport)
}

export function surfaceLink(support: LevelItem | null | undefined, items: ReadonlyArray<LevelItem>) {
  const host = items.find((item) => item.id === support?.trialSupport)
  if (!host || !canSupportItems(host) || !(Number(host.height) > 0)) return {}
  const ratio = ((Number(support?.elevation) || 0) - (Number(host.elevation) || 0)) / Number(host.height)
  return !Number.isFinite(ratio) || ratio < 0 || ratio > 1.01
    ? {}
    : { heightBase: 'floor' as const, trialSupport: host.id, surfaceRatio: ratio }
}

function itemCenterMeters(item: LevelItem, pixelsPerMeter = 100) {
  const scale = Number(pixelsPerMeter) || 100
  return { x: (Number(item.x) || 0) / scale, z: (Number(item.y) || 0) / scale }
}

export function fitsOnSupport(
  support: LevelItem,
  item: LevelItem,
  centerOf: ItemCenterOf = (entry) => itemCenterMeters(entry),
) {
  const itemCenter = centerOf(item),
    supportCenter = centerOf(support),
    supportRotation = ((Number(support.rotation) || 0) * Math.PI) / 180,
    cos = Math.cos(supportRotation),
    sin = Math.sin(supportRotation),
    relativeRotation = ((Number(item.rotation) || 0) * Math.PI) / 180 - supportRotation
  if (support.type && ROUND_TYPES.has(support.type)) {
    const localX = (itemCenter.x - supportCenter.x) * cos + (itemCenter.z - supportCenter.z) * sin,
      localZ = -(itemCenter.x - supportCenter.x) * sin + (itemCenter.z - supportCenter.z) * cos
    for (const offsetX of [-(Number(item.width) || 0) / 2, (Number(item.width) || 0) / 2])
      for (const offsetZ of [-(Number(item.depth) || 0) / 2, (Number(item.depth) || 0) / 2])
        if (
          Math.hypot(
            (2 * (localX + offsetX * Math.cos(relativeRotation) - offsetZ * Math.sin(relativeRotation))) /
              (Number(support.width) || 1),
            (2 * (localZ + offsetX * Math.sin(relativeRotation) + offsetZ * Math.cos(relativeRotation))) /
              (Number(support.depth) || 1),
          ) >
          1 + EPSILON
        )
          return false
    return true
  }
  const rotatedWidth =
      Math.abs(Math.cos(relativeRotation)) * (Number(item.width) || 0) +
      Math.abs(Math.sin(relativeRotation)) * (Number(item.depth) || 0),
    rotatedDepth =
      Math.abs(Math.sin(relativeRotation)) * (Number(item.width) || 0) +
      Math.abs(Math.cos(relativeRotation)) * (Number(item.depth) || 0)
  return (
    Math.abs((itemCenter.x - supportCenter.x) * cos + (itemCenter.z - supportCenter.z) * sin) * 2 + rotatedWidth <=
      (Number(support.width) || 0) + EPSILON &&
    Math.abs(-(itemCenter.x - supportCenter.x) * sin + (itemCenter.z - supportCenter.z) * cos) * 2 + rotatedDepth <=
      (Number(support.depth) || 0) + EPSILON
  )
}

export function unlinkSurface(item: LevelItem) {
  delete item.trialSupport
  delete item.surfaceRatio
}

export function legacySurface(
  item: LevelItem,
  items: ReadonlyArray<LevelItem>,
  centerOf: ItemCenterOf = (entry) => itemCenterMeters(entry),
) {
  if (item.heightBase || (!item.trialSupport && !item.elevation) || !canSitOnSurface(item) || hasItemThreeTilt(item))
    return null
  const matches = items.filter(
    (support) =>
      canSupportItems(support) &&
      !hasItemThreeTilt(support) &&
      (!item.trialSupport || item.trialSupport === support.id) &&
      Math.abs((Number(item.elevation) || 0) - (Number(support.elevation) || 0) - (Number(support.height) || 0)) <
        0.005 &&
      fitsOnSupport(support, item, centerOf),
  )
  return matches.length === 1 ? matches[0] : null
}

function sceneItemList(scene: { items?: LevelItem[] } | ReadonlyArray<LevelItem>): LevelItem[] {
  if (Array.isArray(scene)) return [...scene]
  return Array.isArray((scene as { items?: LevelItem[] }).items)
    ? [...((scene as { items?: LevelItem[] }).items || [])]
    : []
}

export function syncSurfaceHeights(
  previousScene: { items?: LevelItem[] } | ReadonlyArray<LevelItem>,
  nextScene: { items?: LevelItem[] } | LevelItem[],
  pixelsPerMeter = 100,
  isLocked: (item: LevelItem) => boolean = () => false,
) {
  const previousItems = sceneItemList(previousScene)
  const nextItems = sceneItemList(nextScene)
  if (!nextItems.some((item) => canSitOnSurface(item))) return ''
  const previousById = new Map(previousItems.map((item) => [item.id, item]))
  const supports = new Map(nextItems.filter((item) => canSupportItems(item)).map((item) => [item.id, item]))
  const centerOf: ItemCenterOf = (item) => itemCenterMeters(item, pixelsPerMeter)
  const keys = ['x', 'y', 'rotation', 'height', 'elevation'] as const
  const movedSupports = [...supports.values()].filter((item) => {
    const previous = previousById.get(item.id)
    return previous && !hasItemThreeTilt(item) && keys.some((key) => item[key] !== previous[key])
  })
  const previousSupports = movedSupports.length ? previousItems.filter((item) => canSupportItems(item)) : []
  for (const item of nextItems) {
    const previous = previousById.get(item.id)
    let linked = false
    if (!Number.isFinite(item.surfaceRatio)) {
      if (!previousSupports.length || !previous || item.heightBase || !canSitOnSurface(item)) continue
      const support = legacySurface(previous, previousSupports, centerOf)
      if (!support || !movedSupports.some((entry) => entry.id === support.id)) continue
      Object.assign(item, { heightBase: 'floor', trialSupport: support.id, surfaceRatio: 1 })
      linked = true
    }
    const support = item.trialSupport ? supports.get(item.trialSupport) : undefined
    const previousSupport = support ? previousById.get(support.id) : undefined
    const sameLink =
      linked ||
      (previousSupport && previous?.trialSupport === support?.id && previous?.surfaceRatio === item.surfaceRatio)
    if (!support || !canSitOnSurface(item) || hasItemThreeTilt(item) || hasItemThreeTilt(support)) {
      unlinkSurface(item)
      continue
    }
    if (
      sameLink &&
      previous &&
      item.x === previous.x &&
      item.y === previous.y &&
      item.rotation === previous.rotation &&
      previousSupport &&
      (support.x !== previousSupport.x ||
        support.y !== previousSupport.y ||
        support.rotation !== previousSupport.rotation)
    ) {
      if (isLocked(item)) return '台面上的物件已锁定，请先解锁。'
      const delta = (Number(support.rotation) || 0) - (Number(previousSupport.rotation) || 0)
      const angle = (delta * Math.PI) / 180
      const offsetX = (Number(item.x) || 0) - (Number(previousSupport.x) || 0)
      const offsetY = (Number(item.y) || 0) - (Number(previousSupport.y) || 0)
      item.x = (Number(support.x) || 0) + offsetX * Math.cos(angle) - offsetY * Math.sin(angle)
      item.y = (Number(support.y) || 0) + offsetX * Math.sin(angle) + offsetY * Math.cos(angle)
      delta && (item.rotation = ((Number(item.rotation) || 0) + delta + 360) % 360)
    }
    if (!fitsOnSupport(support, item, centerOf)) {
      unlinkSurface(item)
      continue
    }
    if (!sameLink) continue
    const rise =
      (Number(support.elevation) || 0) -
      (Number(previousSupport?.elevation) || 0) +
      ((Number(support.height) || 0) - (Number(previousSupport?.height) || 0)) * Number(item.surfaceRatio)
    if (!rise) continue
    if (isLocked(item)) return '台面上的物件已锁定，请先解锁。'
    const nextElevation = (Number(item.elevation) || 0) + rise
    if (nextElevation < -6 - EPSILON || nextElevation > 6 + EPSILON) return '调整后台面物件超出可用高度，请先移开物件。'
    item.elevation = Math.max(-6, Math.min(6, nextElevation))
  }
  return ''
}

/** 分区高差（米）。非整数/越界按 0 处理，避免坏草稿把几何抬到天上。 */
export function regionLevel(region: Pick<FloorRegion, 'levelCm'> | null | undefined): number {
  const cm = region?.levelCm
  if (typeof cm !== 'number' || !Number.isFinite(cm) || Math.abs(cm) > FLOOR_LEVEL_LIMIT_CM) return 0
  return cm / 100
}

export function validFloorLevelCm(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && Math.abs(value) <= FLOOR_LEVEL_LIMIT_CM
}

export type WallContactLayer = Map<number, FloorPoint[][]>

/** 支撑物关系重映射（上游 `remapSupports`）：旧数组 → 新数组逐项对齐 id。 */
export function remapSupports(sourceItems: readonly LevelItem[], targetItems: LevelItem[]): void {
  const idMap = new Map((sourceItems || []).map((item, index) => [item.id, targetItems[index]?.id]))
  for (const item of targetItems || []) {
    if (!item?.trialSupport) continue
    const mappedId = idMap.get(item.trialSupport)
    if (mappedId && mappedId !== item.id) item.trialSupport = mappedId
    else unlinkSurface(item)
  }
}

/** 圆形/圆角类物件的占地角积分（归一化单位圆）。 */
function circularFootprintAngle(unitLoop: Array<{ x: number; y: number }>): number {
  let angleSum = 0
  for (let index = 0; index < unitLoop.length; index += 1) {
    const start = unitLoop[index]!,
      end = unitLoop[(index + 1) % unitLoop.length]!,
      dx = end.x - start.x,
      dy = end.y - start.y,
      lengthSquared = dx * dx + dy * dy
    if (!lengthSquared) continue
    const projectionT = -(start.x * dx + start.y * dy) / lengthSquared,
      cross = start.x * dy - start.y * dx,
      discriminant = Math.sqrt(Math.max(0, lengthSquared - cross * cross)) / lengthSquared,
      breakParams = [0, projectionT - discriminant, projectionT + discriminant, 1].filter((t) => t >= 0 && t <= 1)
    for (let segmentIndex = 1; segmentIndex < breakParams.length; segmentIndex += 1) {
      const previousT = breakParams[segmentIndex - 1]!,
        currentT = breakParams[segmentIndex]!,
        midT = (previousT + currentT) / 2,
        startX = start.x + dx * previousT,
        startY = start.y + dy * previousT,
        endX = start.x + dx * currentT,
        endY = start.y + dy * currentT,
        segmentCross = startX * endY - startY * endX
      angleSum +=
        Math.hypot(start.x + dx * midT, start.y + dy * midT) <= 1
          ? segmentCross
          : Math.atan2(segmentCross, startX * endX + startY * endY)
    }
  }
  return angleSum / 2
}

/** 用轴对齐半平面裁剪多边形（Sutherland–Hodgman）。 */
function clipPolygonHalfPlane(
  polygon: Array<{ x: number; y: number }>,
  axis: 'x' | 'y',
  sign: number,
  limit: number,
): Array<{ x: number; y: number }> {
  const clipped: Array<{ x: number; y: number }> = []
  for (let index = 0; index < polygon.length; index += 1) {
    const current = polygon[index]!,
      next = polygon[(index + 1) % polygon.length]!,
      currentDistance = sign * current[axis] - limit,
      nextDistance = sign * next[axis] - limit
    currentDistance <= 0 && clipped.push(current)
    if (currentDistance > 0 !== nextDistance > 0)
      clipped.push({
        x: current.x + ((next.x - current.x) * currentDistance) / (currentDistance - nextDistance),
        y: current.y + ((next.y - current.y) * currentDistance) / (currentDistance - nextDistance),
      })
  }
  return clipped
}

/** 物件占地与给定分区块的相交面积（`studio-levels-trial.js` 的 G）。 */
function footprintArea(
  worldLoop: FloorPoint[],
  center: { x: number; z: number },
  descriptor: { width: number; depth: number; rotation?: number; type?: string },
): number {
  const rotationRad = ((descriptor.rotation || 0) * Math.PI) / 180,
    cos = Math.cos(rotationRad),
    sin = Math.sin(rotationRad)
  let localLoop = worldLoop.map(({ x: pointX, y: pointY }) => ({
    x: (pointX - center.x) * cos + (pointY - center.z) * sin,
    y: -(pointX - center.x) * sin + (pointY - center.z) * cos,
  }))
  if (descriptor.type && ROUND_TYPES.has(descriptor.type))
    return (
      (circularFootprintAngle(
        localLoop.map(({ x: pointX, y: pointY }) => ({
          x: (2 * pointX) / descriptor.width,
          y: (2 * pointY) / descriptor.depth,
        })),
      ) *
        descriptor.width *
        descriptor.depth) /
      4
    )
  for (const sign of [-1, 1]) {
    localLoop = clipPolygonHalfPlane(localLoop, 'x', sign, descriptor.width / 2)
    localLoop = clipPolygonHalfPlane(localLoop, 'y', sign, descriptor.depth / 2)
  }
  return polygonArea(localLoop)
}

function buildLevelLayout(caps: LevelCap[], strictNonZero: boolean): TrialLayout | null {
  const normalizedCaps = caps
    .filter((cap) => Array.isArray(cap.loops) && cap.loops.length > 0)
    .map((cap) => ({
      ...cap,
      offset: Number.isFinite(cap.offset) ? cap.offset : 0,
    }))
  if (strictNonZero && !normalizedCaps.some((cap) => cap.offset)) return null
  const allLoops = normalizedCaps.flatMap((cap) => cap.loops.flat())
  const pointKey = (point: FloorPoint) => Math.round(point.x / EPSILON) + ',' + Math.round(point.y / EPSILON)
  const edgeInstances = new Map<string, Array<{ u: FloorPoint; v: FloorPoint; offset: number }>>()
  for (const { offset, loops } of normalizedCaps)
    for (const loop of loops)
      loop.forEach((startPoint, pointIndex) => {
        const endPoint = loop[(pointIndex + 1) % loop.length]!,
          splits: Array<{ point: FloorPoint; t: number }> = [
            { point: startPoint, t: 0 },
            { point: endPoint, t: 1 },
          ]
        for (const probePoint of allLoops) {
          const projection = projectPointToSegment(probePoint, startPoint, endPoint)
          projection.distance < EPSILON && projection.t > 0 && projection.t < 1 && splits.push(projection)
        }
        splits.sort((left, right) => left.t - right.t)
        for (let splitIndex = 1; splitIndex < splits.length; splitIndex += 1) {
          const segmentStart = splits[splitIndex - 1]!.point,
            segmentEnd = splits[splitIndex]!.point
          if (pointKey(segmentStart) === pointKey(segmentEnd)) continue
          const edgeKey = [pointKey(segmentStart), pointKey(segmentEnd)].sort().join('|')
          if (!edgeInstances.has(edgeKey)) edgeInstances.set(edgeKey, [])
          edgeInstances.get(edgeKey)!.push({ u: segmentStart, v: segmentEnd, offset })
        }
      })
  const sides: LevelSide[] = []
  for (const instances of edgeInstances.values()) {
    if (instances.length > 2 || (instances.length === 2 && pointKey(instances[0]!.u) !== pointKey(instances[1]!.v)))
      throw new Error('ambiguous level boundary')
    const [higher, lower] = instances.sort((left, right) => right.offset - left.offset)
    const bottomOffset = lower?.offset ?? Math.min(0, ...normalizedCaps.map((cap) => cap.offset))
    if (higher!.offset !== bottomOffset) sides.push({ ...higher!, bottom: bottomOffset })
  }
  const base = Math.min(0, ...normalizedCaps.map((cap) => cap.offset))
  const top = Math.max(0, ...normalizedCaps.map((cap) => cap.offset))

  function support(
    descriptor: { width: number; depth: number; rotation?: number; type?: string },
    center: { x: number; z: number },
    preferMin = false,
  ): TrialSupportPlacement {
    const matchedOffsets = new Set<number>()
    let coveredArea = 0
    const radius = Math.hypot(descriptor.width, descriptor.depth) / 2
    for (const { offset, loops } of normalizedCaps) {
      let loopArea = 0
      for (const loop of loops)
        if (
          !(
            loop.every((point) => point.x < center.x - radius) ||
            loop.every((point) => point.x > center.x + radius) ||
            loop.every((point) => point.y < center.z - radius) ||
            loop.every((point) => point.y > center.z + radius)
          )
        )
          loopArea += footprintArea(loop, center, descriptor)
      if (loopArea > 1e-9) {
        coveredArea += loopArea
        matchedOffsets.add(offset)
      }
    }
    const expectedArea =
      descriptor.width * descriptor.depth * (descriptor.type && ROUND_TYPES.has(descriptor.type) ? Math.PI / 4 : 1)
    const missing = coveredArea < expectedArea - 1e-7
    return {
      offset: matchedOffsets.size ? (preferMin ? Math.min(...matchedOffsets) : Math.max(...matchedOffsets)) : 0,
      cross: matchedOffsets.size > 1,
      missing,
    }
  }

  const sortedCaps = normalizedCaps
    .map(({ offset, loops }) => {
      const points = loops.flat(),
        xs = points.map((point) => point.x),
        ys = points.map((point) => point.y)
      return {
        offset,
        loops,
        x0: Math.min(...xs),
        x1: Math.max(...xs),
        y0: Math.min(...ys),
        y1: Math.max(...ys),
      }
    })
    .sort((left, right) => right.offset - left.offset)

  function at(pointX: number, pointY: number, fallback: number | null = 0): number | null {
    for (const cap of sortedCaps) {
      if (pointX < cap.x0 || pointX > cap.x1 || pointY < cap.y0 || pointY > cap.y1) continue
      let inside = false
      for (const loop of cap.loops) pointInPolygon({ x: pointX, y: pointY }, loop) && (inside = !inside)
      if (inside) return cap.offset
    }
    return fallback
  }

  return { caps: normalizedCaps, base, top, sides, support, at }
}

/** 分区记录 → 高差布局（把所有分区轮廓当作高差 cap；严格模式无有效分区时返回 null）。 */
export function layoutFromRegions(
  floorRegions: ReadonlyArray<TrialLayoutSource> | null | undefined,
  requireNonZero = false,
): TrialLayout | null {
  const caps: LevelCap[] = []
  for (const region of floorRegions || []) {
    if (!region?.id || !Array.isArray(region.outline) || region.outline.length < 3) continue
    const loops: FloorPoint[][] = [region.outline.map((point) => ({ x: point.x, y: point.y }))]
    for (const hole of region.holes || [])
      if (Array.isArray(hole) && hole.length >= 3) loops.push(hole.map((point) => ({ x: point.x, y: point.y })))
    caps.push({ regionId: String(region.id), loops, offset: regionLevel(region as Pick<FloorRegion, 'levelCm'>) })
  }
  return buildLevelLayout(caps, requireNonZero)
}

/** 平面坐标分区 → 米制高差布局（平面 px / 像素比例尺）。 */
export function layoutFromRegionsInMeters(
  floorRegions: ReadonlyArray<TrialLayoutSource> | null | undefined,
  pixelsPerMeter: number,
): TrialLayout {
  const scale = Number(pixelsPerMeter) || 100
  const meterRegions = (floorRegions || []).map((region) => ({
    ...region,
    outline: (region.outline || []).map((point) => ({ x: point.x / scale, y: point.y / scale })),
    holes: (region.holes || []).map((hole) => hole.map((point) => ({ x: point.x / scale, y: point.y / scale }))),
  }))
  return layoutFromRegions(meterRegions, false) || buildLevelLayout([], false)!
}

/** 上游签名：`trialLayout(caps, floorRegions)`。 */
export function trialLayout(
  caps: ReadonlyArray<{ regionId?: string; loops: FloorPoint[][]; finish?: string; kind?: string }> | null | undefined,
  floorRegions: ReadonlyArray<TrialLayoutSource & { levelCm?: number }> | null | undefined,
): TrialLayout | null {
  const offsets = new Map((floorRegions || []).map((region) => [region.id, regionLevel(region)]))
  return buildLevelLayout(
    (caps || []).map((cap) => ({
      regionId: cap.regionId == null ? undefined : String(cap.regionId),
      loops: cap.loops || [],
      offset: offsets.get(cap.regionId == null ? '' : String(cap.regionId)) || 0,
      finish: cap.finish,
      kind: cap.kind ?? cap.finish,
    })),
    true,
  )
}

export type SceneFloorFinishLayer = {
  kind: string
  regionId?: string
  loops: FloorPoint[][]
}

export type SceneFloorFinishLayersResult = {
  caps: SceneFloorFinishLayer[]
  rooms: FloorPoint[][]
  openings: FloorPoint[][]
  courtyards: FloorPoint[][]
}

/** 场景级铺面裁切层（上游 `FD` 的 `Zc` + `floorFinishLayers` + `toWorld`）：把墙体楼板轮廓、房间、洞口、庭院与分区记录一起裁成最终 cap 轮廓，并换算到目标坐标空间（场景装配传世界米制 `toWorld`，冲突校验传像素→米 `point / ppm`）。 */
export function sceneFloorFinishLayers(options: {
  floorPolygons: ReadonlyArray<FloorPoint[]>
  walls: ReadonlyArray<any>
  items: ReadonlyArray<any>
  floorRegions: ReadonlyArray<any>
  ppm: number
  toWorld?: (point: FloorPoint) => { x: number; y: number }
}): SceneFloorFinishLayersResult {
  const ppm = Number(options.ppm) || 100,
    tolerance = Math.max(1, ppm * 0.01),
    rooms = closedWallRoomPolygons(options.walls || [], tolerance),
    voids = floorRegionVoids(options.items || [], rooms, ppm),
    toWorld = options.toWorld || ((point) => ({ x: point.x, y: point.y })),
    layers =
      Array.isArray(options.floorRegions) && options.floorRegions.length && options.floorPolygons?.length
        ? floorFinishLayers(
            options.floorPolygons,
            {
              rooms,
              openings: voids.openings,
              courtyards: voids.courtyards,
            },
            resolveFloorEdgesSafe(options.floorRegions, options.walls, ppm),
          )
        : []
  return {
    caps: layers.map((layer) => ({
      kind: layer.kind,
      regionId: layer.regionId,
      loops: layer.loops.map((loop) =>
        loop.map((point) => {
          const world = toWorld(point)
          return { x: world.x, y: world.y }
        }),
      ),
    })),
    rooms,
    openings: voids.openings,
    courtyards: voids.courtyards,
  }
}

/** 物件描述 → 支撑/占地判定用的尺寸与旋转描述。 */
function itemDescriptor(item: LevelItem) {
  return {
    width: Number(item.width) || 0,
    depth: Number(item.depth) || 0,
    rotation: Number(item.rotation) || 0,
    type: item.type,
  }
}

export type ItemCenterOf = (item: LevelItem) => { x: number; z: number }

export function stepPlacement(
  layout: TrialLayout,
  item: LevelItem,
  center: { x: number; z: number },
): TrialSupportPlacement {
  const angle = ((Number(item.rotation) || 0) * Math.PI) / 180
  const strip = Math.min(0.01, (Number(item.depth) || 0) / 8)
  const sample = (along: number) =>
    layout.support(
      { width: Number(item.width) || 0, depth: strip, rotation: Number(item.rotation) || 0 },
      { x: center.x - along * Math.sin(angle), z: center.z + along * Math.cos(angle) },
    )
  const front = sample(((Number(item.depth) || 0) - strip) / 2)
  const back = sample(-((Number(item.depth) || 0) - strip) / 2)
  const beyond = sample(-((Number(item.depth) || 0) + strip) / 2)
  const high = back.offset > front.offset ? back : beyond
  const body = layout.support(itemDescriptor(item), center)
  const minBody = layout.support(itemDescriptor(item), center, true)
  const cross =
    front.cross ||
    (body.cross &&
      (back.cross || back.offset !== body.offset || minBody.offset !== front.offset || body.offset <= front.offset))
  const riseReady =
    !cross &&
    !front.missing &&
    !body.missing &&
    !high.cross &&
    !high.missing &&
    high.offset > front.offset &&
    !hasItemThreeTilt(item)
  return {
    offset: front.offset,
    cross,
    missing: body.missing || front.missing,
    rise: riseReady ? Math.round((high.offset - front.offset) * 100) / 100 : null,
  }
}

/** 物件高差归属：返回 id → `{offset,cross,missing,via?}`（对齐 `trialPlacements`）。 */
export function trialPlacements(
  layout: TrialLayout,
  items: ReadonlyArray<LevelItem>,
  centerOf: ItemCenterOf = (item) => ({ x: Number(item.x) || 0, z: Number(item.y) || 0 }),
): Map<string, TrialSupportPlacement> {
  const placements = new Map<string, TrialSupportPlacement>()
  const supportItems = (items || []).filter((item) => canSupportItems(item) && !hasItemThreeTilt(item))
  const supportsById = new Map(supportItems.map((item) => [item.id, item]))
  for (const item of items || []) {
    if (!item?.id || !followsFloor(item)) continue
    const center = centerOf(item)
    if (item.type === 'planlabel') {
      placements.set(item.id, { offset: layout.at(center.x, center.z) || 0, cross: false, missing: false })
      continue
    }
    placements.set(
      item.id,
      item.type === 'module-steps' ? stepPlacement(layout, item, center) : layout.support(itemDescriptor(item), center),
    )
  }
  for (const item of items || []) {
    if (!item?.id || !canSitOnSurface(item) || hasItemThreeTilt(item)) continue
    if (item.heightBase) {
      if (item.heightBase !== 'floor') continue
      const support = item.trialSupport ? supportsById.get(item.trialSupport) : undefined
      if (support && Number.isFinite(item.surfaceRatio) && fitsOnSupport(support, item, centerOf))
        placements.set(item.id, {
          ...(placements.get(support.id!) || { offset: 0, cross: false, missing: false }),
          via: support.id,
        })
      continue
    }
    const support = legacySurface(item, supportItems, centerOf)
    support?.id &&
      placements.set(item.id, {
        ...(placements.get(support.id) || { offset: 0, cross: false, missing: false }),
        via: support.id,
      })
  }
  return placements
}

/** 相邻高差边界立板（BufferGeometry）。 */
export function trialRisers(THREE: any, sides: ReadonlyArray<LevelSide>): any {
  const positions: number[] = []
  for (const { u, v, offset, bottom } of sides || [])
    positions.push(
      u.x,
      bottom,
      u.y,
      u.x,
      offset,
      u.y,
      v.x,
      offset,
      v.y,
      u.x,
      bottom,
      u.y,
      v.x,
      offset,
      v.y,
      v.x,
      bottom,
      v.y,
    )
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.computeVertexNormals()
  return geometry
}

/** 门洞地面高差：按门洞中心矩形覆盖的分区取支撑 offset（缺块时不能落到负值以下）。 */
export function threshold(
  layout: TrialLayout | null | undefined,
  wall: any,
  door: any,
  pixelsPerMeter: number,
  toWorld: (point: FloorPoint) => { x: number; z: number } = (point) => ({ x: point.x, z: point.y }),
): number {
  if (!layout) return 0
  const centerT = clampWindowT(wall, door, pixelsPerMeter),
    dx = wall.end.x - wall.start.x,
    dy = wall.end.y - wall.start.y,
    center = toWorld({ x: wall.start.x + centerT * dx, y: wall.start.y + centerT * dy }),
    placement = layout.support(
      {
        width: Math.min(door.width, Math.hypot(dx, dy) / pixelsPerMeter),
        depth: (wall.thickness || 0.15) + 0.04,
        rotation: (Math.atan2(dy, dx) * 180) / Math.PI,
      },
      center,
    )
  return placement.missing ? Math.max(placement.offset, 0) : placement.offset
}

/** 地暖盘管跨高差切段（返回每段中心线点列，点带 `offset` 高差）。 */
export function levelPipes(
  polylines: ReadonlyArray<ReadonlyArray<FloorPoint>>,
  layout: TrialLayout | null | undefined,
  clearance = 0.006,
): Array<Array<FloorPoint & { offset: number }>> {
  if (!layout) return polylines.map((points) => points.map((point) => ({ ...point, offset: 0 })))
  const result: Array<Array<FloorPoint & { offset: number }>> = []
  for (const polyline of polylines || []) {
    let activeRun: Array<FloorPoint & { offset: number }> | null = null
    for (let pointIndex = 1; pointIndex < polyline.length; pointIndex += 1) {
      const start = polyline[pointIndex - 1]!,
        end = polyline[pointIndex]!,
        dx = end.x - start.x,
        dy = end.y - start.y,
        segmentLength = Math.hypot(dx, dy)
      if (segmentLength < EPSILON) continue
      const splitParams = [0, 1]
      for (const side of layout.sides) {
        const sideDx = side.v.x - side.u.x,
          sideDy = side.v.y - side.u.y,
          denominator = dx * sideDy - dy * sideDx
        if (Math.abs(denominator) < 1e-10) continue
        const segmentT = ((side.u.x - start.x) * sideDy - (side.u.y - start.y) * sideDx) / denominator,
          sideT = ((side.u.x - start.x) * dy - (side.u.y - start.y) * dx) / denominator
        segmentT > EPSILON &&
          segmentT < 1 - EPSILON &&
          sideT >= -EPSILON &&
          sideT <= 1 + EPSILON &&
          splitParams.push(segmentT)
      }
      splitParams.sort((left, right) => left - right)
      for (let splitIndex = 1; splitIndex < splitParams.length; splitIndex += 1) {
        const previousT = splitParams[splitIndex - 1]!,
          currentT = splitParams[splitIndex]!,
          midT = (previousT + currentT) / 2
        if (currentT - previousT < EPSILON) continue
        const offset = layout.at(start.x + dx * midT, start.y + dy * midT) ?? 0,
          trimmedStartT = previousT + (previousT > 0 ? clearance / segmentLength : 0),
          trimmedEndT = currentT - (currentT < 1 ? clearance / segmentLength : 0)
        if (trimmedEndT <= trimmedStartT) {
          activeRun = null
          continue
        }
        if (!activeRun || activeRun[0]!.offset !== offset || previousT > 0) {
          activeRun = [{ x: start.x + dx * trimmedStartT, y: start.y + dy * trimmedStartT, offset }]
          result.push(activeRun)
        }
        activeRun.push({ x: start.x + dx * trimmedEndT, y: start.y + dy * trimmedEndT, offset })
        if (currentT < 1) activeRun = null
      }
    }
  }
  return result
}

/** 把墙体等轮廓按高差分区切分（返回 高度 → 闭合环列表）。 */
export function wallContactLayers(
  wallLoops: ReadonlyArray<FloorPoint[]>,
  layout: TrialLayout,
  courtyardLoops: ReadonlyArray<FloorPoint[]> = [],
): WallContactLayer {
  return tracePartitionedPolygonLoops(
    [...wallLoops, ...layout.caps.flatMap((cap) => cap.loops), ...courtyardLoops],
    (point) => {
      if (!wallLoops.some((loop) => pointInPolygon(point, loop))) return null
      const level = layout.at(point.x, point.y, null)
      if (level !== null) return level
      let insideCourtyard = false
      for (const courtyardLoop of courtyardLoops)
        pointInPolygon(point, courtyardLoop) && (insideCourtyard = !insideCourtyard)
      return insideCourtyard ? 0 : null
    },
  )
}

/** 墙底最低高差：墙要落到所跨分区里最低的那块楼面，不能悬空漏缝。 */
export function wallBottom(
  layout: TrialLayout | null | undefined,
  wall: any,
  pixelsPerMeter: number,
  toWorld: (point: FloorPoint) => { x: number; z: number } = (point) => ({ x: point.x, z: point.y }),
): number {
  if (!layout || !layout.base) return 0
  const dx = wall.end.x - wall.start.x,
    dy = wall.end.y - wall.start.y,
    center = toWorld({ x: wall.start.x + dx / 2, y: wall.start.y + dy / 2 }),
    placement = layout.support(
      {
        width: Math.hypot(dx, dy) / pixelsPerMeter,
        depth: wall.thickness || 0.15,
        rotation: (Math.atan2(dy, dx) * 180) / Math.PI,
      },
      center,
      true,
    )
  return Math.min(0, placement.offset)
}

function segmentHitsRotatedDoorBox(
  segmentStart: { x: number; y: number },
  segmentEnd: { x: number; y: number },
  boxHalfLength: number,
  sinAngle: number,
  cosAngle: number,
  boxHalfThickness: number,
): boolean {
  let minT = 0,
    maxT = 1
  const slabPairs: Array<[number, number]> = [
    [segmentStart.y + boxHalfThickness, segmentEnd.y + boxHalfThickness],
    [
      sinAngle * segmentStart.x - cosAngle * segmentStart.y + boxHalfThickness,
      sinAngle * segmentEnd.x - cosAngle * segmentEnd.y + boxHalfThickness,
    ],
    [segmentStart.x, segmentEnd.x],
  ]
  for (const [startCoordinate, endCoordinate] of slabPairs) {
    if (startCoordinate < 0 && endCoordinate < 0) return false
    if (startCoordinate < 0) minT = Math.max(minT, startCoordinate / (startCoordinate - endCoordinate))
    if (endCoordinate < 0) maxT = Math.min(maxT, startCoordinate / (startCoordinate - endCoordinate))
    if (maxT < minT) return false
  }
  const dx = segmentEnd.x - segmentStart.x,
    dy = segmentEnd.y - segmentStart.y,
    nearestT = Math.max(minT, Math.min(maxT, -(segmentStart.x * dx + segmentStart.y * dy) / (dx * dx + dy * dy || 1)))
  return (
    Math.hypot(segmentStart.x + dx * nearestT, segmentStart.y + dy * nearestT) <
    Math.hypot(boxHalfLength, boxHalfThickness) - EPSILON
  )
}

/** 门扇扫掠碰撞（上游 `doorSweepConflict`）：平开/双开/入户/玻璃门在打开到默认开度时，门扇矩形是否切进任一高于当前门槛 1.1cm 的地面分区。 */
export function doorSweepConflict(
  layout: TrialLayout | null | undefined,
  wall: any,
  door: any,
  pixelsPerMeter: number,
  toWorld: (point: FloorPoint) => { x: number; z: number },
  floorOffset = 0,
): boolean {
  if (!layout || !['solid', 'glass', 'entry', 'double'].includes(String(door?.doorType || 'solid'))) return false
  const openRatio = defaultDoorOpening(door) / 100
  if (openRatio <= 0) return false
  const startWorld = toWorld(wall.start),
    endWorld = toWorld(wall.end),
    wallWorldDx = endWorld.x - startWorld.x,
    wallWorldDz = endWorld.z - startWorld.z,
    wallWorldLength = Math.hypot(wallWorldDx, wallWorldDz)
  if (wallWorldLength < EPSILON) return false
  const leaf = doorLeafSpec(door, Math.min(door.width, wallWorldLength)),
    dirX = wallWorldDx / wallWorldLength,
    dirZ = wallWorldDz / wallWorldLength,
    alongWall = clampWindowT(wall, door, pixelsPerMeter) * wallWorldLength,
    swingAngle = Math.abs(leaf.angle) * openRatio,
    sinAngle = Math.sin(swingAngle),
    cosAngle = Math.cos(swingAngle)
  for (const sideSign of leaf.double ? [-1, 1] : [door?.hinge === 'right' ? 1 : -1]) {
    const pivotDistance = alongWall + sideSign * leaf.pivot,
      swingSign = leaf.double ? -Math.sign(leaf.angle) : sideSign * Math.sign(leaf.angle),
      toDoorLocal = (point: FloorPoint) => ({
        x: -sideSign * ((point.x - startWorld.x) * dirX + (point.y - startWorld.z) * dirZ - pivotDistance),
        y: swingSign * ((point.y - startWorld.z) * dirX - (point.x - startWorld.x) * dirZ),
      })
    for (const { loops, offset } of layout.caps) {
      if (!(offset - floorOffset > 0.011 + EPSILON)) continue
      for (const loop of loops) {
        let previousLocal = toDoorLocal(loop[loop.length - 1]!)
        for (const point of loop) {
          const currentLocal = toDoorLocal(point)
          if (
            segmentHitsRotatedDoorBox(previousLocal, currentLocal, leaf.length, sinAngle, cosAngle, leaf.thickness / 2)
          )
            return true
          previousLocal = currentLocal
        }
      }
    }
  }
  return false
}

type Point4 = [FloorPoint, FloorPoint, FloorPoint, FloorPoint]

/** 地面板按各高差 cap 生成 UV 范围（上游 `mapOnLevels`）：把每个 cap 的 3D 平面轮廓投到 4 个平面控制点构成的矩形上，输出 `{uv,index,offsets}`。 */
export function mapOnLevels(
  THREE: any,
  layout: TrialLayout,
  toWorld: (point: FloorPoint) => { x: number; z: number },
  planePoints: Point4,
  shapesOfLoops: (loops: FloorPoint[][]) => any[],
): { uv: number[]; index: number[]; offsets: number[] } | null {
  const [firstPoint, secondPoint, , fourthPoint] = planePoints.map(toWorld),
    dx = secondPoint.x - firstPoint.x,
    dz = secondPoint.z - firstPoint.z,
    vx = fourthPoint.x - firstPoint.x,
    vz = fourthPoint.z - firstPoint.z,
    determinant = dx * vz - dz * vx
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-10) return null
  const uv: number[] = [],
    index: number[] = [],
    offsets: number[] = []
  for (const cap of layout.caps)
    for (const shape of shapesOfLoops(cap.loops)) {
      const { shape: contour, holes } = shape.extractPoints(1),
        triangles = THREE.ShapeUtils.triangulateShape(contour, holes),
        flattened = contour.concat(...holes).map((point: any) => ({
          x: ((point.x - firstPoint.x) * vz - (point.y - firstPoint.z) * vx) / determinant - 0.5,
          y: ((point.y - firstPoint.z) * dx - (point.x - firstPoint.x) * dz) / determinant - 0.5,
        }))
      for (const triangle of triangles) {
        let clipped = triangle.map((vertexIndex: number) => flattened[vertexIndex])
        for (const sign of [-1, 1]) {
          clipped = clipPolygonHalfPlane(clipped, 'x', sign, 0.5)
          clipped = clipPolygonHalfPlane(clipped, 'y', sign, 0.5)
        }
        if (clipped.length < 3 || Math.abs(polygonArea(clipped)) < 1e-12) continue
        const baseIndex = offsets.length
        for (const point of clipped) {
          uv.push(point.x + 0.5, 0.5 - point.y)
          offsets.push(cap.offset)
        }
        for (let vertexIndex = 1; vertexIndex < clipped.length - 1; vertexIndex += 1)
          index.push(baseIndex, baseIndex + vertexIndex + 1, baseIndex + vertexIndex)
      }
    }
  return { uv, index, offsets }
}

/** 边界轮廓跨高差路线（上游 `routeOnLevels`）：返回逐段采样点 + 高差抬升 2.5cm。 */
export function routeOnLevels<T>(
  layout: TrialLayout,
  toWorld: (point: FloorPoint) => { x: number; z: number },
  outline: FloorPoint[],
  scale: number,
  mapPoint: (x: number, z: number, elevation: number) => T,
): T[] {
  const origin = toWorld({ x: 0, y: 0 }),
    closedPlan: FloorPoint[] = [...outline, outline[0]!].map((point) => {
      const world = toWorld(point)
      return { x: world.x, y: world.z }
    }),
    route: T[] = []
  for (const run of levelPipes([closedPlan], layout, 0))
    for (let pointIndex = 1; pointIndex < run.length; pointIndex += 1)
      for (const point of [run[pointIndex - 1]!, run[pointIndex]!])
        route.push(mapPoint((point.x - origin.x) * scale, (point.y - origin.z) * scale, point.offset + 0.025))
  return route
}

/** 场景高差冲突校验（对齐上游 `zf`）：以「候选分区 / 基线分区」的冲突键集合做差，只拦截本次编辑新引入的门洞净高、门扇扫掠、物件跨越高差与边界裁切错误。单参数 `validateLevelsScene(scene)`：按全量候选错误返回第一条（兼容旧调用）。 */
export function validateLevelsScene(
  regionsOrScene: any,
  baselineScene?: any,
  currentScene?: any,
  pixelsPerMeter?: number,
): string | null {
  const candidateRegions: any[] = Array.isArray(regionsOrScene)
      ? regionsOrScene
      : Array.isArray(regionsOrScene?.floorRegions)
        ? regionsOrScene.floorRegions
        : [],
    singleArgument = baselineScene === undefined && currentScene === undefined,
    current: any = currentScene ?? (Array.isArray(regionsOrScene) ? baselineScene : regionsOrScene) ?? {},
    baseline: any = baselineScene ?? (singleArgument ? {} : current),
    currentPpm =
      Number(pixelsPerMeter) || Number(current?.calibration?.pixelsPerMeter) || Number(current?.pixelsPerMeter) || 100

  function collectErrors(scene: any, rawRegions: any[], ppm: number): Map<string, string> {
    const errors = new Map<string, string>()
    if (!rawRegions?.some((region) => region?.levelCm)) return errors
    const scale = Number(ppm) || 100,
      walls: any[] = Array.isArray(scene?.walls) ? scene.walls : [],
      items: any[] = Array.isArray(scene?.items) ? scene.items : [],
      tolerance = Math.max(1, scale * 0.01),
      floorPolygons = closedWallFloorPolygons(walls, tolerance),
      finishLayers = sceneFloorFinishLayers({
        floorPolygons,
        walls,
        items,
        floorRegions: rawRegions,
        ppm: scale,
        toWorld: (point) => ({ x: point.x / scale, y: point.y / scale }),
      }),
      caps = finishLayers.caps
    if (!caps.length) {
      const boundaryKey = JSON.stringify([
        rawRegions,
        floorPolygons,
        finishLayers.rooms,
        finishLayers.openings,
        finishLayers.courtyards,
      ])
      errors.set('boundary:' + boundaryKey, '地面边界无法闭合，请检查分割线。')
      return errors
    }
    let layout: TrialLayout | null = null
    try {
      layout = trialLayout(caps, rawRegions)
    } catch {
      const boundaryKey = JSON.stringify([
        rawRegions,
        floorPolygons,
        finishLayers.rooms,
        finishLayers.openings,
        finishLayers.courtyards,
      ])
      errors.set('boundary:' + boundaryKey, '地面边界无法闭合，请检查分割线。')
      return errors
    }
    if (!layout) return errors
    const toMeter = (point: FloorPoint) => ({ x: point.x / scale, z: point.y / scale })
    for (const door of Array.isArray(scene?.doors) ? scene.doors : []) {
      const wall = walls.find((candidate) => candidate.id === door?.wallId)
      if (!wall) continue
      const thresholdLevel = threshold(layout, wall, door, scale, toMeter),
        doorHeadClearance = thresholdLevel + (Number(door.height) || 0) - (Number(wall.height) || 0)
      if (doorHeadClearance > 1e-4)
        errors.set(`head:${door.id}:${doorHeadClearance}`, '地面抬高后门洞高度不足，请调整门高或地面。')
      if (doorSweepConflict(layout, wall, door, scale, toMeter, thresholdLevel))
        errors.set(`swing:${door.id}`, '门扇开启时会碰到较高地面，请调整开门方向或分界。')
    }
    const placements = trialPlacements(layout, items, (item) => ({
      x: (Number(item.x) || 0) / scale,
      z: (Number(item.y) || 0) / scale,
    }))
    for (const item of items) {
      const placement = placements.get(item?.id)
      if (!placement?.cross && !(placement?.missing && placement.offset)) continue
      const supportKey = JSON.stringify([
        item.id,
        item.x,
        item.y,
        item.width,
        item.depth,
        item.rotation,
        placement.cross,
        placement.missing,
      ])
      const itemName = (itemTypeCatalog as any)?.[item.type]?.name || '物件'
      errors.set('support:' + supportKey, `${itemName}跨越高差或洞口，请先将它移到同一平面。`)
    }
    return errors
  }

  const candidateErrors = collectErrors(current, candidateRegions, currentPpm)
  if (!candidateErrors.size) return null
  if (singleArgument) return candidateErrors.values().next().value ?? null
  const baselinePpm = Number(baseline?.calibration?.pixelsPerMeter) || Number(baseline?.pixelsPerMeter) || 100
  const baselineErrors = collectErrors(
    baseline,
    Array.isArray(baseline?.floorRegions) ? baseline.floorRegions : [],
    baselinePpm,
  )
  for (const [key, message] of candidateErrors) if (!baselineErrors.has(key)) return message
  return null
}
