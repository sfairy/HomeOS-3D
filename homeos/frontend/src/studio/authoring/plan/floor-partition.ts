/** 地面多点划分：直线 / 弧线路径、圈出或分割区域、wallEdge 绑定。 */

import {
  bendAt,
  isArcWall,
  projectWallArc,
  sampleWallArc,
  wallArcFrame,
  wallArcMetrics,
} from '@/studio/shared/scene/arc'
import { distance, pointInPolygon, polygonArea, projectPointToSegment, segmentIntersection } from './geometry'
import { validHole, validLoop } from './courtyard-geometry'
import type { FloorPoint, FloorRegion, FloorWallEdge } from './floor-finish'

const MAX_REGIONS = 64
const MAX_POINTS = 1024
const MAX_RING = 128
const MAX_HOLES = 16
const EPS = 1e-5
const TOL = EPS * 8

export type FloorDrawPoint = FloorPoint & { mode?: 'line' | 'arc'; bulge?: number }

const pointNearHole = (point: FloorPoint, holes: FloorPoint[][]) =>
  holes.some((hole) => pointInPolygon(point, hole, EPS))
const insideArea = (point: FloorPoint, area: Pick<FloorRegion, 'outline' | 'holes'>) =>
  pointInPolygon(point, area.outline, EPS) && !pointNearHole(point, area.holes)

export function nearestOnRing(point: FloorPoint, ring: FloorPoint[], tolerance: number) {
  let best: { point: FloorPoint; distance: number; position: number; t: number } | null = null
  for (const [index, start] of ring.entries()) {
    const end = ring[(index + 1) % ring.length]!
    const hit = projectPointToSegment(point, start, end)
    if (hit.distance <= tolerance && (!best || hit.distance < best.distance))
      best = { ...hit, position: (index + hit.t) % ring.length }
  }
  return best
}

function walkRing(
  ring: FloorPoint[],
  from: { point: FloorPoint; position: number },
  to: { point: FloorPoint; position: number },
) {
  const end = to.position < from.position ? to.position + ring.length : to.position
  const points: FloorPoint[] = []
  for (let index = Math.floor(from.position); index < end; index += 1) {
    const vertex = ring[index % ring.length]!
    const start = index <= from.position ? { x: from.point.x, y: from.point.y } : { x: vertex.x, y: vertex.y }
    const next: FloorPoint = { ...start }
    if (vertex.wallEdge) {
      const edge = vertex.wallEdge
      const at = (t: number) => edge.startT + (edge.endT - edge.startT) * t
      next.wallEdge = {
        ...edge,
        startT: at(Math.max(0, from.position - index)),
        endT: at(Math.min(1, end - index)),
      }
    }
    points.push(next)
  }
  return points
}

export function floorArcPoints(start: FloorPoint, end: FloorPoint, bulge: number, pixelsPerMeter: number) {
  const metrics = wallArcMetrics({ start, end, arcBulge: bulge })
  return [
    ...sampleWallArc(metrics, 0.012 * pixelsPerMeter)
      .slice(1, -1)
      .map((frame) => frame.point),
    end,
  ]
}

export function expandFloorPath(points: FloorDrawPoint[], pixelsPerMeter: number) {
  if (points.length < 2) return points.map(({ x, y }) => ({ x, y }))
  const expanded: FloorPoint[] = [{ x: points[0]!.x, y: points[0]!.y }]
  for (let index = 1; index < points.length; index += 1) {
    const from = points[index - 1]!
    const to = points[index]!
    if (to.mode === 'arc' && to.bulge) expanded.push(...floorArcPoints(from, to, to.bulge, pixelsPerMeter))
    else expanded.push({ x: to.x, y: to.y })
  }
  return expanded
}

export function floorBudgetError(regions: Array<Pick<FloorRegion, 'outline' | 'holes'>>) {
  if (regions.length > MAX_REGIONS) return '每层最多 64 个地面分区。'
  if (regions.some((region) => region.holes.length > MAX_HOLES)) return '单个分区最多 16 个孔洞。'
  const rings = regions.flatMap((region) => [region.outline, ...region.holes])
  if (rings.some((ring) => ring.length > MAX_RING)) return '单环最多 128 点，请减少折点或弧段。'
  return rings.reduce((sum, ring) => sum + ring.length, 0) > MAX_POINTS ? '每层分区总计最多 1024 点。' : ''
}

function crosses(a: FloorPoint, b: FloorPoint, c: FloorPoint, d: FloorPoint) {
  const hit = segmentIntersection(a, b, c, d)
  return Boolean(
    hit && distance(hit, a) > EPS && distance(hit, b) > EPS && distance(hit, c) > EPS && distance(hit, d) > EPS,
  )
}

export function floorPathError(
  area: Pick<FloorRegion, 'outline' | 'holes'>,
  path: FloorPoint[],
  voids: FloorPoint[][],
  closed: boolean,
  finishing: boolean,
) {
  const holes = [...area.holes, ...voids]
  const message = '分割线须在所选区域内，避开边界、洞口和庭院。'
  if (path.length > MAX_RING + Number(closed && finishing)) return '单环最多 128 点。'
  for (const [index, point] of path.entries()) {
    const boundary = !closed && (!index || (finishing && index === path.length - 1))
    if (
      pointNearHole(point, holes) ||
      (!boundary && (!insideArea(point, area) || nearestOnRing(point, area.outline, EPS)))
    )
      return message
    if (!index) continue
    const previous = path[index - 1]!
    if (distance(previous, point) < EPS) return '请拉开相邻点。'
    if (index > 1 && (distance(point, path[index - 2]!) <= EPS || distance(path[index - 2]!, previous) <= EPS))
      return '分割线不能折返重叠。'
    const mid = { x: (previous.x + point.x) / 2, y: (previous.y + point.y) / 2 }
    if (!insideArea(mid, area) || pointNearHole(mid, holes) || nearestOnRing(mid, area.outline, EPS)) return message
    for (const ring of [area.outline, ...holes])
      for (const [ringIndex, start] of ring.entries()) {
        const end = ring[(ringIndex + 1) % ring.length]!
        if (ring !== area.outline && (distance(previous, start) <= EPS || distance(point, start) <= EPS)) return message
        const hit = segmentIntersection(previous, point, start, end)
        for (const probe of [hit, start])
          if (
            probe &&
            distance(probe, previous) > EPS &&
            distance(probe, point) > EPS &&
            projectPointToSegment(probe, previous, point).distance <= EPS
          )
            return message
      }
    for (let earlier = 1; earlier < index - 1; earlier += 1)
      if (
        !(closed && finishing && index === path.length - 1 && earlier === 1) &&
        crosses(previous, point, path[earlier - 1]!, path[earlier]!)
      )
        return '分割线不能自交或重叠。'
  }
  return ''
}

function validWallEdge(edge: FloorWallEdge | undefined) {
  return Boolean(
    edge &&
      typeof edge.wallId === 'string' &&
      edge.wallId &&
      [-1, 0, 1].includes(edge.side) &&
      [edge.startT, edge.endT].every((value) => Number.isFinite(value) && value >= 0 && value <= 1) &&
      edge.startT !== edge.endT,
  )
}

export function linkFloorEdges(
  regions: Array<Pick<FloorRegion, 'outline' | 'holes'>>,
  walls: any[],
  pixelsPerMeter: number,
  compact = true,
) {
  if (!regions.length || !walls.length) return
  const prepared = walls.map((wall) => ({
    wall,
    metrics: wallArcMetrics({ ...wall, arcBulge: wall.arcBulge || 0 }),
    half: ((wall.thickness || 0.12) * pixelsPerMeter) / 2,
  }))
  for (const region of regions)
    for (const ring of [region.outline, ...(region.holes || [])]) {
      ring.forEach((point, index) => {
        const next = ring[(index + 1) % ring.length]!
        if (point.wallEdge || (point as any).cutEdge) return
        const candidates: FloorWallEdge[] = []
        for (const { wall, metrics, half } of prepared) {
          const startHit = isArcWall(wall)
            ? projectWallArc(point, metrics)
            : projectPointToSegment(point, wall.start, wall.end)
          const endHit = isArcWall(wall)
            ? projectWallArc(next, metrics)
            : projectPointToSegment(next, wall.start, wall.end)
          if (Math.abs(startHit.t - endHit.t) < 1e-8) continue
          for (const side of [0, -1, 1] as const) {
            const onSide = (probe: FloorPoint, t: number) => {
              const frame = wallArcFrame(metrics, t)
              return (
                Math.hypot(
                  probe.x - frame.point.x - side * half * frame.normal.x,
                  probe.y - frame.point.y - side * half * frame.normal.y,
                ) < 1e-4
              )
            }
            onSide(point, startHit.t) &&
              onSide(next, endHit.t) &&
              (!metrics.b ||
                metrics.radius * (1 - Math.cos((metrics.theta * (startHit.t - endHit.t)) / 2)) <=
                  0.01 * pixelsPerMeter) &&
              candidates.push({ wallId: wall.id, startT: startHit.t, endT: endHit.t, side })
          }
        }
        candidates.length === 1 && (point.wallEdge = candidates[0])
      })
      if (!compact) continue
      for (let index = ring.length - 1; index >= 0 && ring.length > 3; index -= 1) {
        const previous = ring.at(index - 1)?.wallEdge
        const current = ring[index]?.wallEdge
        if (
          !previous ||
          !current ||
          previous.wallId !== current.wallId ||
          previous.side !== current.side ||
          Math.abs(previous.endT - current.startT) > 1e-7 ||
          (previous.endT - previous.startT) * (current.endT - current.startT) <= 0
        )
          continue
        const rest = ring.filter((_, ringIndex) => ringIndex !== index)
        validLoop(rest) && ((previous.endT = current.endT), ring.splice(index, 1))
      }
    }
}

export function resolveFloorEdges(regions: FloorRegion[], walls: any[], pixelsPerMeter: number) {
  if (
    !regions.length ||
    !regions.some((region) => [region.outline, ...region.holes].some((ring) => ring.some((point) => point.wallEdge)))
  )
    return regions
  const byId = new Map(walls.map((wall) => [wall.id, wall]))
  const resolveRing = (ring: FloorPoint[]) => {
    const samples = ring.map((point) => {
      const edge = point.wallEdge
      const wall = byId.get(edge?.wallId || '')
      if (!wall || !validWallEdge(edge)) return null
      const { startT, endT, side } = edge!
      const metrics = wallArcMetrics({ ...wall, arcBulge: wall.arcBulge || 0 })
      const half = (wall.thickness * pixelsPerMeter) / 2
      const frames = sampleWallArc(metrics, 0.008 * pixelsPerMeter, [startT, endT], half).filter(
        (frame) => frame.t >= Math.min(startT, endT) && frame.t <= Math.max(startT, endT),
      )
      startT > endT && frames.reverse()
      return frames.map((frame) => ({
        x: frame.point.x + side * half * frame.normal.x,
        y: frame.point.y + side * half * frame.normal.y,
      }))
    })
    return ring.flatMap(
      (point, index) =>
        samples[index]?.slice(0, -1) || [samples[(index + ring.length - 1) % ring.length]?.at(-1) || point],
    )
  }
  return regions.map((region) => ({
    ...region,
    outline: resolveRing(region.outline),
    holes: region.holes.map(resolveRing),
  }))
}

export function partitionFloor(
  area: Pick<FloorRegion, 'outline' | 'holes' | 'tones'>,
  rawPoints: FloorDrawPoint[],
  closed: boolean,
  voids: FloorPoint[][],
  pixelsPerMeter: number,
  walls: any[] = [],
) {
  if (rawPoints.length < 2) return { error: '请继续添加分割点。' }
  const path = expandFloorPath(rawPoints, pixelsPerMeter).map(({ x, y }) => ({ x, y }))
  const outline = structuredClone(area.outline)
  const startHit = nearestOnRing(path[0]!, outline, TOL)
  const endHit = nearestOnRing(path.at(-1)!, outline, TOL)
  if (closed) {
    if (path.length < 3) return { error: '请至少画出三个点再闭合。' }
    path.push(path[0]!)
  } else {
    if (!startHit || !endHit || distance(startHit.point, endHit.point) < Math.max(EPS * 8, pixelsPerMeter * 0.02))
      return { error: '请选择两个不同的边界点。' }
    path[0] = startHit.point
    path[path.length - 1] = endHit.point
  }
  const pathError = floorPathError(area, path, voids, closed, true)
  if (pathError) return { error: pathError }
  walls.length && linkFloorEdges([{ outline, holes: [] }], walls, pixelsPerMeter, false)
  const cut = (points: FloorPoint[]) => points.map(({ x, y }) => ({ x, y, cutEdge: true }))
  const interior = cut(path.slice(0, -1)) as FloorPoint[]
  const parts = closed
    ? [
        { outline, holes: [interior] },
        { outline: structuredClone(interior), holes: [] as FloorPoint[][] },
      ]
    : [
        { outline: [...walkRing(outline, endHit!, startHit!), ...interior], holes: [] as FloorPoint[][] },
        {
          outline: [...walkRing(outline, startHit!, endHit!), ...cut([...path.slice(1)].reverse())],
          holes: [] as FloorPoint[][],
        },
      ]
  for (const hole of area.holes)
    (pointInPolygon(hole[0]!, parts[1]!.outline, EPS) ? parts[1]! : parts[0]!).holes.push(structuredClone(hole))
  const areaOf = (part: { outline: FloorPoint[]; holes: FloorPoint[][] }) =>
    Math.abs(polygonArea(part.outline)) - part.holes.reduce((sum, hole) => sum + Math.abs(polygonArea(hole)), 0)
  if (parts.some((part) => areaOf(part) < pixelsPerMeter * pixelsPerMeter * 0.015))
    return { error: '分割后每块地面至少需要 0.015 平方米。' }
  walls.length && linkFloorEdges(parts, walls, pixelsPerMeter)
  const budget = floorBudgetError(parts)
  if (budget) return { error: budget }
  for (const part of parts) {
    if (
      !validLoop(part.outline) ||
      !part.holes.every((hole, index) => validHole(hole, part.outline, part.holes.slice(0, index)))
    )
      return { error: '分区边界自交或与孔洞相交，请调整路径。' }
    area.tones && ((part as any).tones = { ...area.tones })
  }
  return { parts }
}

export function splitFloorRegion(
  area: Pick<FloorRegion, 'outline' | 'holes'>,
  start: FloorPoint,
  end: FloorPoint,
  voids: FloorPoint[][],
  pixelsPerMeter: number,
) {
  return start && end ? partitionFloor(area, [start, end], false, voids, pixelsPerMeter).parts || null : null
}

export function snapFloorRegionEdge(point: FloorPoint, outline: FloorPoint[], tolerance: number) {
  return nearestOnRing(point, outline, tolerance)?.point || null
}

export { bendAt }
