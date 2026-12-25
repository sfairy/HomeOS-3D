/** 弧墙采样与 3D 弧带足迹。移植自 1.0.0 `studio-arc-structure.js`。 */

import { clampWindowT } from '@/studio/authoring/plan/geometry'
import {
  intersectWallArc,
  isArcWall,
  projectWallArc,
  sampleWallArc,
  wallArcBand,
  wallArcFrame,
  wallArcMetrics,
} from './arc'

export const samplingProfile = ['arc-1b', 0.008] as const

const toPlan = (world: any) => ({ x: world.x, y: world.z })
const dist = (a: any, b: any) => Math.hypot(a.x - b.x, a.y - b.y)

export function sampledWalls(scene: any, pixelsPerMeter: number) {
  const openings = [...(scene.doors || []), ...(scene.railings || []), ...(scene.windows || [])]
  return (scene.walls || []).map((wall: any) => {
    if (!isArcWall(wall)) return wall
    const metrics = wallArcMetrics(wall),
      half = (wall.thickness * pixelsPerMeter) / 2,
      forced: number[] = []
    for (const region of scene.floorRegions || [])
      for (const ring of [region.outline, ...(region.holes || [])])
        for (const point of ring || [])
          point.wallEdge?.wallId === wall.id && forced.push(point.wallEdge.startT, point.wallEdge.endT)
    for (const opening of openings)
      if (opening.wallId === wall.id) {
        const t = clampWindowT(wall, opening, pixelsPerMeter),
          halfT = Math.min(0.5, (opening.width * pixelsPerMeter) / 2 / metrics.length)
        forced.push(Math.max(0, t - halfT), Math.min(1, t + halfT))
      }
    return { ...wall, grid: { forced, half, error: pixelsPerMeter * samplingProfile[1] } }
  })
}

export function curvedWallFootprint(
  wall: any,
  span: { start: number; end: number },
  pixelsPerMeter: number,
  worldFromPlan: (point: any) => any,
) {
  const metrics = wallArcMetrics(wall),
    startT = Math.max(0, (span.start * pixelsPerMeter) / metrics.length),
    endT = Math.min(1, (span.end * pixelsPerMeter) / metrics.length),
    band = wallArcBand(metrics, (wall.thickness * pixelsPerMeter) / 2, 0.008 * pixelsPerMeter, [
      ...(wall.grid?.forced || []),
      startT,
      endT,
    ]),
    samples: { t: number; left: any; right: any }[] = []
  band.frames.forEach(({ t }, index) => {
    t < startT ||
      t > endT ||
      (samples.length && ((t - samples.at(-1)!.t) * metrics.length) / pixelsPerMeter < 1e-7) ||
      samples.push({
        t,
        left: toPlan(worldFromPlan(band.left[index])),
        right: toPlan(worldFromPlan(band.right[index])),
      })
  })
  if (samples.length < 2) return null
  return samples.map((sample) => sample.right).concat(samples.map((sample) => sample.left).reverse())
}

export function arcWallHitDistance(point: any, wall: any) {
  if (!isArcWall(wall)) return null
  return projectWallArc(point, wallArcMetrics(wall)).distance
}

export function arcOpeningFrame(wall: any, t: number) {
  const metrics = wallArcMetrics(wall),
    frame = wallArcFrame(metrics, t)
  return {
    point: frame.point,
    tangent: frame.tangent,
    normal: frame.normal,
    yaw: Math.atan2(frame.tangent.y, frame.tangent.x),
    signedRadius: metrics.signedRadius,
  }
}

/** 弧墙带顶点：靠近弧墙的点写入弧长 UV（米），其余写 x=-1，供 HB_ARC_SURFACE 识别。 */
export function assignArcWallBandUVs(THREE: any, geometry: any, walls: any[] = [], pixelsPerMeter = 100) {
  const position = geometry?.attributes?.position
  if (!position || !THREE?.Float32BufferAttribute) return false
  const arcs = (walls || [])
    .filter((wall) => isArcWall(wall))
    .map((wall) => ({
      metrics: wallArcMetrics(wall),
      half: (((wall.thickness ?? 0.12) * pixelsPerMeter) / 2) + 2,
    }))
  if (!arcs.length) return false
  const values = new Float32Array(position.count * 2)
  let curved = false
  for (let index = 0; index < position.count; index += 1) {
    const point = { x: position.getX(index), y: position.getY(index) }
    let best: { t: number; distance: number; length: number } | null = null
    for (const arc of arcs) {
      const hit = projectWallArc(point, arc.metrics)
      if (hit.distance <= arc.half && (!best || hit.distance < best.distance))
        best = { t: hit.t, distance: hit.distance, length: arc.metrics.length }
    }
    if (best) {
      values[index * 2] = (best.t * best.length) / (pixelsPerMeter || 100)
      values[index * 2 + 1] = position.getZ(index)
      curved = true
    } else {
      values[index * 2] = -1
      values[index * 2 + 1] = position.getZ(index)
    }
  }
  geometry.setAttribute('hbArcUV', new THREE.Float32BufferAttribute(values, 2))
  if (curved && geometry.attributes.uv) geometry.attributes.uv.name = 'hb-wall-arc-length'
  return curved
}

export { dist as arcDistance, sampleWallArc, intersectWallArc }
