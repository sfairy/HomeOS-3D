/**
 * 弧墙几何。`arcBulge` 为有符号弓高比 `b = tan(θ/4)`。
 * 移植自 1.0.0 `studio-wall-arc.js`。
 */

import { arcDoorError } from './door-arc'
import { arcWindowError } from './window/arc'

export const ARC_STRAIGHTEN_THRESHOLD = 0.02

export type PlanPoint = { x: number; y: number }

export function normalizeArcBulge(raw: unknown = 0) {
  const bulge = Number(raw) || 0
  if (!Number.isFinite(bulge) || Math.abs(bulge) > 0.95) throw new RangeError('弧墙曲率无效')
  return Math.abs(bulge) < 1e-6 ? 0 : bulge
}

export function isArcWall(wall: any) {
  if (!wall || wall.arcBulge === undefined || wall.arcBulge === null || wall.arcBulge === '') return false
  try {
    return normalizeArcBulge(wall.arcBulge) !== 0
  } catch {
    return false
  }
}

export function storedArcBulge(raw: unknown) {
  try {
    const bulge = normalizeArcBulge(raw ?? 0)
    return Math.abs(bulge) < ARC_STRAIGHTEN_THRESHOLD ? 0 : bulge
  } catch {
    return 0
  }
}

export function reverseWall(wall: any) {
  const { arcBulge, ...rest } = wall,
    bulge = normalizeArcBulge(arcBulge)
  return { ...rest, start: wall.end, end: wall.start, ...(bulge ? { arcBulge: -bulge } : {}) }
}

const dot = (a: PlanPoint, b: PlanPoint) => a.x * b.x + a.y * b.y
const sub = (a: PlanPoint, b: PlanPoint) => ({ x: a.x - b.x, y: a.y - b.y })
const addScaled = (origin: PlanPoint, direction: PlanPoint, scale: number) => ({
  x: origin.x + direction.x * scale,
  y: origin.y + direction.y * scale,
})
const perp = (vector: PlanPoint) => ({ x: -vector.y, y: vector.x })
const hypot2 = (vector: PlanPoint) => Math.hypot(vector.x, vector.y)
function unit(vector: PlanPoint) {
  const length = hypot2(vector)
  return { x: vector.x / length, y: vector.y / length }
}

export function wallArcMetrics({ start, end, arcBulge }: { start: PlanPoint; end: PlanPoint; arcBulge?: unknown }) {
  const bulge = normalizeArcBulge(arcBulge)
  if (![start?.x, start?.y, end?.x, end?.y].every(Number.isFinite)) throw new RangeError('墙端点无效')
  const chordVector = sub(end, start),
    chord = hypot2(chordVector)
  if (!Number.isFinite(chord) || !chord) throw new RangeError('墙端点重合或超出范围')
  const tangent = unit(chordVector),
    normal = perp(tangent),
    theta = 4 * Math.atan(bulge),
    signedRadius = bulge ? chord * ((1 + bulge * bulge) / (4 * bulge)) : 1 / 0,
    radius = Math.abs(signedRadius),
    length = bulge ? theta * signedRadius : chord,
    mid = addScaled(start, tangent, chord / 2),
    offset = bulge ? chord * ((1 - bulge * bulge) / (4 * bulge)) : 0,
    center = bulge ? addScaled(mid, normal, offset) : null
  if (!Number.isFinite(length) || (bulge && center && ![center.x, center.y].every(Number.isFinite)))
    throw new RangeError('墙尺寸超出范围')
  return {
    start,
    end,
    b: bulge,
    theta,
    chord,
    length,
    radius,
    signedRadius,
    center,
    u: tangent,
    v: normal,
    mid,
    offset,
  }
}

export function validateWallArc(wall: any, pixelsPerMeter = 100, clearance = 0.001) {
  const bulge = normalizeArcBulge(wall.arcBulge)
  if (!bulge) return 0
  const { radius, chord } = wallArcMetrics(wall),
    thickness = wall.thickness === undefined ? 0.12 : wall.thickness
  if (
    ![pixelsPerMeter, thickness, clearance].every(Number.isFinite) ||
    pixelsPerMeter <= 0 ||
    pixelsPerMeter > 1e5 ||
    thickness < 0.01 ||
    thickness > 3 ||
    clearance < 0 ||
    chord <= 0.1 ||
    radius <= (thickness / 2 + clearance) * pixelsPerMeter
  )
    throw new RangeError('弧墙内半径或尺寸无效')
  return bulge
}

export function wallArcFrame(metrics: ReturnType<typeof wallArcMetrics>, t: number) {
  const angle = metrics.theta * (t - 0.5),
    tangent = addScaled(
      { x: metrics.u.x * Math.cos(angle), y: metrics.u.y * Math.cos(angle) },
      metrics.v,
      Math.sin(angle),
    ),
    point =
      t === 0
        ? { ...metrics.start }
        : t === 1
          ? { ...metrics.end }
          : metrics.b
            ? addScaled(
                addScaled(metrics.mid, metrics.u, metrics.signedRadius * Math.sin(angle)),
                metrics.v,
                -2 *
                  metrics.signedRadius *
                  Math.sin((metrics.theta * t) / 2) *
                  Math.sin((metrics.theta * (1 - t)) / 2),
              )
            : addScaled(metrics.start, metrics.u, t * metrics.chord)
  return { t, point, tangent, normal: perp(tangent), s: t * metrics.length }
}

export function projectWallArc(point: PlanPoint, metrics: ReturnType<typeof wallArcMetrics>) {
  const fromMid = sub(point, metrics.mid),
    along = dot(fromMid, metrics.u),
    across = dot(fromMid, metrics.v),
    sign = Math.sign(metrics.b)
  let t = metrics.b
    ? 0.5 + Math.atan2(sign * along, sign * (metrics.offset - across)) / metrics.theta
    : 0.5 + along / metrics.chord
  if (t < 0 || t > 1) t = along < 0 ? 0 : 1
  const { point: projected } = wallArcFrame(metrics, t)
  return { t, point: projected, distance: hypot2(sub(point, projected)) }
}

export function wallArcBounds(metrics: ReturnType<typeof wallArcMetrics>) {
  const points = [metrics.start, metrics.end],
    chordAngle = Math.atan2(metrics.u.y, metrics.u.x)
  for (let quadrant = -3; quadrant <= 3 && metrics.b; quadrant += 1) {
    const t = 0.5 + ((quadrant * Math.PI) / 2 - chordAngle) / metrics.theta
    t > 0 && t < 1 && points.push(wallArcFrame(metrics, t).point)
  }
  const xs = points.map((point) => point.x),
    ys = points.map((point) => point.y)
  return { minX: Math.min(...xs), maxX: Math.max(...xs), minY: Math.min(...ys), maxY: Math.max(...ys) }
}

export function sampleWallArc(
  metrics: ReturnType<typeof wallArcMetrics>,
  error: number,
  forced: number[] = [],
  halfThickness = 0,
) {
  if (
    !Number.isFinite(error) ||
    error <= 0 ||
    !Number.isFinite(halfThickness) ||
    halfThickness < 0 ||
    halfThickness >= metrics.radius ||
    forced.some((t) => !Number.isFinite(t) || t < 0 || t > 1)
  )
    throw new RangeError('弧墙采样参数无效')
  const step = 4 * Math.asin(Math.sqrt(Math.min(1, error / (2 * (metrics.radius + halfThickness))))),
    count = metrics.b ? Math.max(2, Math.ceil(Math.abs(metrics.theta) / step)) : 1
  if (count > 65536) throw new RangeError('弧墙采样过密')
  const samples = new Set(forced)
  for (let index = 0; index <= count; index += 1) samples.add(index / count)
  return [...samples].sort((a, b) => a - b).map((t) => wallArcFrame(metrics, t))
}

export function wallArcBand(
  metrics: ReturnType<typeof wallArcMetrics>,
  halfThickness: number,
  error: number,
  forced: number[] = [],
) {
  if (!(halfThickness > 0)) throw new RangeError('墙厚无效')
  const frames = sampleWallArc(metrics, error, forced, halfThickness),
    offset = (sign: number) => frames.map((frame) => addScaled(frame.point, frame.normal, sign)),
    left = offset(halfThickness),
    right = offset(-halfThickness),
    quads = right.slice(1).map((point, index) => [right[index], point, left[index + 1], left[index]])
  return { frames, left, right, contour: right.concat([...left].reverse()), quads }
}

export function arcSlice(metrics: ReturnType<typeof wallArcMetrics>, startT: number, endT: number) {
  const bulge =
    startT === 0 && endT === 1 ? metrics.b : normalizeArcBulge(Math.tan((metrics.theta * (endT - startT)) / 4))
  return {
    start: wallArcFrame(metrics, startT).point,
    end: wallArcFrame(metrics, endT).point,
    ...(bulge ? { arcBulge: bulge } : {}),
  }
}

export function sameCircle(
  first: ReturnType<typeof wallArcMetrics>,
  second: ReturnType<typeof wallArcMetrics>,
  tolerance: number,
) {
  return (
    first.b &&
    second.b &&
    first.center &&
    second.center &&
    hypot2(sub(first.center, second.center)) <= tolerance &&
    Math.abs(first.radius - second.radius) <= tolerance
  )
}

export function intersectWallArc(firstWall: any, secondWall: any, tolerance = 1e-7) {
  let left = firstWall,
    right = secondWall
  if (!normalizeArcBulge(left.arcBulge)) [left, right] = [right, left]
  if (!normalizeArcBulge(left.arcBulge)) throw new RangeError('求交需要至少一条弧墙')
  const metrics = wallArcMetrics(left),
    centerFromStart = sub(metrics.center!, metrics.start)
  let origin = sub(right.start, metrics.start),
    direction: PlanPoint
  const other = normalizeArcBulge(right.arcBulge) ? wallArcMetrics(right) : null
  if (other) {
    if (sameCircle(metrics, other, tolerance)) {
      const hits: PlanPoint[] = []
      for (const candidate of [metrics.start, metrics.end, other.start, other.end])
        projectWallArc(candidate, metrics).distance <= tolerance &&
          projectWallArc(candidate, other).distance <= tolerance &&
          !hits.some((existing) => hypot2(sub(candidate, existing)) <= tolerance) &&
          hits.push(candidate)
      return hits
    }
    const between = sub(other.center!, metrics.center!)
    if (!hypot2(between)) return []
    const axis = unit(between),
      radical =
        dot(origin, origin) + 2 * dot(sub(other.center!, other.start), origin)
    origin = addScaled({ x: 0, y: 0 }, axis, radical / (2 * hypot2(between)))
    direction = perp(axis)
  } else {
    const chord = sub(right.end, right.start)
    if (!hypot2(chord)) return []
    direction = unit(chord)
    origin = addScaled(origin, direction, -dot(origin, direction))
  }
  const linear = dot(sub(centerFromStart, origin), direction),
    constant = dot(origin, origin) - 2 * dot(origin, centerFromStart),
    discriminant = linear * linear - constant,
    epsilon =
      32 * Number.EPSILON * (linear * linear + Math.abs(constant) + metrics.radius * hypot2(origin))
  if (discriminant < -epsilon) return []
  const root = linear + (linear < 0 ? -1 : 1) * Math.sqrt(Math.max(0, discriminant)),
    roots = discriminant <= epsilon ? [linear] : [root, constant / root],
    hits: PlanPoint[] = []
  for (const parameter of roots) {
    const hit = addScaled(metrics.start, addScaled(origin, direction, parameter), 1)
    if (!(projectWallArc(hit, metrics).distance > tolerance)) {
      if (other) {
        if (projectWallArc(hit, other).distance > tolerance) continue
      } else if (
        dot(sub(hit, right.start), direction) < -tolerance ||
        dot(sub(hit, right.end), direction) > tolerance
      )
        continue
      hits.some((existing) => hypot2(sub(hit, existing)) <= tolerance) || hits.push(hit)
    }
  }
  return hits
}

export function bendAt(wall: any, point: PlanPoint, deadZone = 0) {
  const metrics = wallArcMetrics({ ...wall, arcBulge: wall.arcBulge || 0 }),
    offset = dot(sub(point, metrics.mid), metrics.v)
  return Math.abs(offset) <= deadZone ? 0 : Math.max(-0.95, Math.min(0.95, (-2 * offset) / metrics.chord))
}

export function bendWall(scene: any, wall: any, bulge: number, pixelsPerMeter: number) {
  const nextBulge = validateWallArc({ ...wall, arcBulge: bulge }, pixelsPerMeter),
    metrics = wallArcMetrics({ ...wall, arcBulge: nextBulge }),
    lengthMeters = metrics.length / pixelsPerMeter
  for (const windowRecord of scene.windows || [])
    if (windowRecord.wallId === wall.id) {
      if (windowRecord.width > lengthMeters + 1e-6) throw Error('调整后的墙长不足，请先调整窗宽。')
      const error =
        nextBulge &&
        arcWindowError(windowRecord, {
          radius: metrics.signedRadius / pixelsPerMeter,
          thickness: wall.thickness ?? 0.16,
        })
      if (error) throw Error(error)
    }
  if ([...(scene.railings || []), ...(scene.doors || [])].some((opening) => opening.wallId === wall.id && opening.width > lengthMeters + 1e-6))
    throw Error('调整后的墙长不足，请先调整洞口宽度。')
  if (nextBulge) {
    for (const door of scene.doors || [])
      if (door.wallId === wall.id) {
        const error = arcDoorError(
          door,
          metrics.signedRadius / pixelsPerMeter,
          wall.thickness ?? 0.12,
          lengthMeters,
        )
        if (error) throw Error(error)
      }
  }
  nextBulge ? (wall.arcBulge = nextBulge) : delete wall.arcBulge
}

export function wallPlanPoints(wall: any, pixelsPerMeter = 100) {
  if (!wall?.start || !wall?.end) return []
  if (!isArcWall(wall)) return [wall.start, wall.end]
  try {
    const chords = wallChords(wall, pixelsPerMeter)
    return chords.length ? [chords[0].start, ...chords.map((chord: any) => chord.end)] : [wall.start, wall.end]
  } catch {
    return [wall.start, wall.end]
  }
}

export function wallExtentPoints(wall: any) {
  if (!isArcWall(wall)) return [wall.start, wall.end]
  const bounds = wallArcBounds(wallArcMetrics(wall))
  return [
    { x: bounds.minX, y: bounds.minY },
    { x: bounds.maxX, y: bounds.maxY },
  ]
}

export function wallChords(wall: any, pixelsPerMeter: number, error = 0.008, forced: number[] = []) {
  if (!isArcWall(wall)) return [wall]
  const metrics = wallArcMetrics(wall),
    samples = sampleWallArc(metrics, error * pixelsPerMeter, forced, ((wall.thickness || 0.12) * pixelsPerMeter) / 2)
  return samples.slice(1).map((frame, index) => ({
    ...wall,
    arcBulge: 0,
    start: samples[index].point,
    end: frame.point,
    from: samples[index].t,
    to: frame.t,
    sag: 2 * metrics.radius * Math.sin((metrics.theta * (frame.t - samples[index].t)) / 4) ** 2,
  }))
}

export function projectWall(point: PlanPoint, wall: any) {
  return isArcWall(wall) ? projectWallArc(point, wallArcMetrics(wall)) : null
}

export function pointOnWall(wall: any, t: number) {
  if (!isArcWall(wall))
    return {
      x: wall.start.x + (wall.end.x - wall.start.x) * t,
      y: wall.start.y + (wall.end.y - wall.start.y) * t,
    }
  return wallArcFrame(wallArcMetrics(wall), t).point
}

export function wallTangentAt(wall: any, t: number) {
  if (!isArcWall(wall)) {
    const dx = wall.end.x - wall.start.x,
      dy = wall.end.y - wall.start.y,
      length = Math.hypot(dx, dy) || 1
    return { x: dx / length, y: dy / length }
  }
  return wallArcFrame(wallArcMetrics(wall), t).tangent
}
