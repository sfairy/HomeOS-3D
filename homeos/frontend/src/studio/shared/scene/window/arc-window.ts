/** 弧墙上的窗框几何：把矩形窗件沿弧切片。移植自 1.0.0 `Rm` / `Im` / `E7`。 */

import { mergeGeometries } from '/static/vendor/three/0.188.0/BufferGeometryUtils.js'
import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'

import { isArcWall, pointOnWall, wallArcBand, wallArcFrame, wallArcMetrics } from '../arc'
import { arcPose } from './arc'

export function createArcStripGeometry(
  inner: Array<{ x: number; y: number }>,
  outer: Array<{ x: number; y: number }>,
  bottom: number,
  top: number,
  open = false,
) {
  const positions: number[] = []
  const uvs: number[] = []
  const corner = (loop: Array<{ x: number; y: number }>, index: number, y: number) => [
    loop[index]!.x,
    y,
    loop[index]!.y,
  ]
  const quad = (a: number[], b: number[], c: number[], d: number[]) => {
    positions.push(...a, ...b, ...c, ...a, ...c, ...d)
    uvs.push(0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1)
  }
  for (let index = 0; index < inner.length; index += 1) {
    const next = (index + 1) % inner.length
    const [innerBottom, outerBottom] = [corner(inner, index, bottom), corner(outer, index, bottom)]
    const [innerTop, outerTop] = [corner(inner, index, top), corner(outer, index, top)]
    if (!open && !index) quad(innerBottom, outerBottom, outerTop, innerTop)
    if (!open && !next) {
      quad(innerBottom, innerTop, outerTop, outerBottom)
      break
    }
    const [nextInnerBottom, nextOuterBottom] = [corner(inner, next, bottom), corner(outer, next, bottom)]
    const [nextInnerTop, nextOuterTop] = [corner(inner, next, top), corner(outer, next, top)]
    quad(innerBottom, innerTop, nextInnerTop, nextInnerBottom)
    quad(outerBottom, nextOuterBottom, nextOuterTop, outerTop)
    quad(innerTop, outerTop, nextOuterTop, nextInnerTop)
    quad(innerBottom, nextInnerBottom, nextOuterBottom, outerBottom)
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geometry.computeVertexNormals()
  return geometry
}

export type ArcWindowFactory = {
  radius: number
  thickness: number
  point: { x: number; y: number }
  yaw: number
  geometry: (parts: number[][], lane?: number, skipSplits?: boolean) => any
}

export function createArcWindowFactory(
  wall: any,
  pixelsPerMeter: number,
  centerT: number,
  wallDirection: 1 | -1 = 1,
): ArcWindowFactory | null {
  if (!isArcWall(wall)) return null
  const metrics = wallArcMetrics(wall)
  const frame = wallArcFrame(metrics, centerT)
  const radius = (wallDirection * metrics.signedRadius) / pixelsPerMeter
  const thickness = wall.thickness ?? 0.16
  const splits = wallArcBand(metrics, (thickness * pixelsPerMeter) / 2, 0.008 * pixelsPerMeter, wall.grid?.forced || [])
    .frames.map((entry) => (wallDirection * (entry.t - centerT) * metrics.length) / pixelsPerMeter)
    .sort((left, right) => left - right)

  const geometry = (parts: number[][], lane = 0, skipSplits = false) => {
    const pieces = parts.map(([width, height, depth, x, y, z]) => {
      const start = x - width / 2
      const end = x + width / 2
      const cuts = skipSplits ? [] : splits.filter((value) => value > start + 1e-8 && value < end - 1e-8)
      const samples = [start]
      for (const cut of [...cuts, end]) {
        const previous = samples.at(-1)!
        const steps = Math.max(1, Math.ceil((cut - previous) / Math.sqrt(0.004 * Math.abs(radius))))
        for (let step = 1; step <= steps; step += 1) samples.push(previous + ((cut - previous) * step) / steps)
      }
      const loop = (side: number) =>
        samples.map((along) => {
          const pose = arcPose(radius, along, lane + z + (side * depth) / 2)
          return { x: pose.x, y: pose.z }
        })
      return createArcStripGeometry(loop(-1), loop(1), y - height / 2, y + height / 2)
    })
    const merged = pieces.length === 1 ? pieces[0] : mergeGeometries(pieces)
    for (const piece of pieces) if (piece !== merged) piece.dispose()
    return merged
  }

  return {
    radius,
    thickness,
    point: frame.point,
    yaw: -Math.atan2(frame.tangent.y, frame.tangent.x),
    geometry,
  }
}

export function mapOrdinaryWindowOnArc(
  wall: any,
  pixelsPerMeter: number,
  centerT: number,
  parts: number[][],
  toWorld: (point: { x: number; y: number }) => { x: number; z: number },
) {
  const metrics = wallArcMetrics(wall)
  const lengthMeters = metrics.length / pixelsPerMeter
  const band = wallArcBand(
    metrics,
    (wall.thickness * pixelsPerMeter) / 2,
    0.008 * pixelsPerMeter,
    wall.grid?.forced || [],
  )
  const pieces = parts.map(([width, height, depth, along, y]) => {
    const center = centerT + along / lengthMeters
    const half = width / 2 / lengthMeters
    if (width < 0.15) {
      const frame = wallArcFrame(metrics, center)
      const world = toWorld(frame.point)
      return new THREE.BoxGeometry(width, height, depth)
        .toNonIndexed()
        .rotateY(-Math.atan2(frame.tangent.y, frame.tangent.x))
        .translate(world.x, y, world.z)
    }
    const samples = [
      center - half,
      ...band.frames.map((entry) => entry.t).filter((t) => t > center - half + 1e-7 && t < center + half - 1e-7),
      center + half,
    ]
    const loop = (side: number) =>
      samples.map((t) => {
        const frame = wallArcFrame(metrics, t)
        const world = toWorld(frame.point)
        return {
          x: world.x + (side * frame.normal.x * depth) / 2,
          y: world.z + (side * frame.normal.y * depth) / 2,
        }
      })
    return createArcStripGeometry(loop(-1), loop(1), y - height / 2, y + height / 2)
  })
  const merged = pieces.length === 1 ? pieces[0] : mergeGeometries(pieces)
  for (const piece of pieces) if (piece !== merged) piece.dispose()
  return merged
}

export { pointOnWall }
