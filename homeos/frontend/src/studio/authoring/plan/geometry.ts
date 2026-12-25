import { clampOr } from '@homeos/shared/math/clamp'
import { snapEditDelta } from '../app/edit-metrics'
import {
  arcSlice,
  intersectWallArc,
  isArcWall,
  projectWallArc,
  sampleWallArc,
  sameCircle,
  wallArcBounds,
  wallArcFrame,
  wallArcMetrics,
} from '@/studio/shared/scene/arc'

export function clamp(rawValue: unknown, minValue: number, maxValue: number): number {
  return clampOr(rawValue, minValue, maxValue, minValue)
}

/** 平面几何原语：点距、点到线段投影、线段求交、二维向量辅助。 */

export function distance(firstPoint: any, secondPoint: any) {
  return Math.hypot(secondPoint.x - firstPoint.x, secondPoint.y - firstPoint.y)
}
export function projectPointToSegment(point: any, segmentStart: any, segmentEnd: any) {
  const segmentDeltaX = segmentEnd.x - segmentStart.x,
    segmentDeltaY = segmentEnd.y - segmentStart.y,
    segmentLengthSquared = segmentDeltaX * segmentDeltaX + segmentDeltaY * segmentDeltaY
  if (segmentLengthSquared <= 1e-7)
    return {
      point: {
        ...segmentStart,
      },
      t: 0,
      distance: distance(point, segmentStart),
    }
  const projectionRatio = clamp(
      ((point.x - segmentStart.x) * segmentDeltaX + (point.y - segmentStart.y) * segmentDeltaY) / segmentLengthSquared,
      0,
      1,
    ),
    projectedPoint = {
      x: segmentStart.x + segmentDeltaX * projectionRatio,
      y: segmentStart.y + segmentDeltaY * projectionRatio,
    }
  return {
    point: projectedPoint,
    t: projectionRatio,
    distance: distance(point, projectedPoint),
  }
}

export function segmentIntersection(firstStart: any, firstEnd: any, secondStart: any, secondEnd: any) {
  const firstDeltaX = firstEnd.x - firstStart.x,
    firstDeltaY = firstEnd.y - firstStart.y,
    secondDeltaX = secondEnd.x - secondStart.x,
    secondDeltaY = secondEnd.y - secondStart.y,
    crossProduct = firstDeltaX * secondDeltaY - firstDeltaY * secondDeltaX
  if (Math.abs(crossProduct) <= 1e-7) return null
  const startOffsetX = secondStart.x - firstStart.x,
    startOffsetY = secondStart.y - firstStart.y,
    firstParam = (startOffsetX * secondDeltaY - startOffsetY * secondDeltaX) / crossProduct,
    secondParam = (startOffsetX * firstDeltaY - startOffsetY * firstDeltaX) / crossProduct
  return firstParam < -1e-7 || firstParam > 1 + 1e-7 || secondParam < -1e-7 || secondParam > 1 + 1e-7
    ? null
    : {
        x: firstStart.x + firstDeltaX * clamp(firstParam, 0, 1),
        y: firstStart.y + firstDeltaY * clamp(firstParam, 0, 1),
      }
}

function cross2d(firstVector: any, secondVector: any) {
  return firstVector.x * secondVector.y - firstVector.y * secondVector.x
}

function pointDelta(tipPoint: any, originPoint: any) {
  return {
    x: tipPoint.x - originPoint.x,
    y: tipPoint.y - originPoint.y,
  }
}

function lerpPoint(startPoint: any, endPoint: any, ratio: any) {
  return {
    x: startPoint.x + (endPoint.x - startPoint.x) * ratio,
    y: startPoint.y + (endPoint.y - startPoint.y) * ratio,
  }
}

/** 多边形 / 墙体轮廓运算：面积、点在多边形内、布尔（差/并）、墙段闭合面与楼层多边形。 */

export function polygonArea(polygonPoints: any) {
  let areaSum = 0
  for (let vertexIndex = 0; vertexIndex < polygonPoints.length; vertexIndex += 1) {
    const currentVertex = polygonPoints[vertexIndex],
      nextVertex = polygonPoints[(vertexIndex + 1) % polygonPoints.length]
    areaSum += currentVertex.x * nextVertex.y - nextVertex.x * currentVertex.y
  }
  return areaSum / 2
}
export function pointInPolygon(polygonTestPoint: any, polygonVertices: any, edgeTolerance = 1e-7) {
  if (!Array.isArray(polygonVertices) || polygonVertices.length < 3) return false
  const edgeToleranceValue = Math.max(Number(edgeTolerance) || 0, 1e-7)
  let isInside = false
  for (let polygonIndex = 0; polygonIndex < polygonVertices.length; polygonIndex += 1) {
    const segmentStartVertex = polygonVertices[polygonIndex],
      segmentEndVertex = polygonVertices[(polygonIndex + 1) % polygonVertices.length]
    if (projectPointToSegment(polygonTestPoint, segmentStartVertex, segmentEndVertex).distance <= edgeToleranceValue)
      return true
    if (!(segmentStartVertex.y > polygonTestPoint.y != segmentEndVertex.y > polygonTestPoint.y)) continue
    segmentStartVertex.x +
      ((polygonTestPoint.y - segmentStartVertex.y) * (segmentEndVertex.x - segmentStartVertex.x)) /
        (segmentEndVertex.y - segmentStartVertex.y) >
      polygonTestPoint.x && (isInside = !isInside)
  }
  return isInside
}
function pushClampedT(buckets: any, bucketIndex: any, candidateT: any, tolerance: any) {
  candidateT < -tolerance || candidateT > 1 + tolerance || buckets[bucketIndex].push(clamp(candidateT, 0, 1))
}
function clampT(loopPoints: any, distanceTolerance: any) {
  const dedupedPoints = loopPoints.filter(
    (keptPoint: any, pointIndex: any) =>
      pointIndex === 0 || distance(keptPoint, loopPoints[pointIndex - 1]) > distanceTolerance,
  )
  if (
    (dedupedPoints.length > 1 &&
      distance(dedupedPoints[0], dedupedPoints.at(-1)) <= distanceTolerance &&
      dedupedPoints.pop(),
    dedupedPoints.length < 3)
  )
    return []
  let hasRemovedPoint = true
  for (; hasRemovedPoint && dedupedPoints.length >= 3; ) {
    hasRemovedPoint = false
    for (let loopIndex = 0; loopIndex < dedupedPoints.length; loopIndex += 1) {
      const previousPoint = dedupedPoints[(loopIndex - 1 + dedupedPoints.length) % dedupedPoints.length],
        cornerPoint = dedupedPoints[loopIndex],
        followingPoint = dedupedPoints[(loopIndex + 1) % dedupedPoints.length],
        incomingEdge = pointDelta(cornerPoint, previousPoint),
        outgoingEdge = pointDelta(followingPoint, cornerPoint),
        edgeLengthProduct = Math.max(
          Math.hypot(incomingEdge.x, incomingEdge.y) * Math.hypot(outgoingEdge.x, outgoingEdge.y),
          1,
        )
      if (!(Math.abs(cross2d(incomingEdge, outgoingEdge)) > distanceTolerance * edgeLengthProduct)) {
        dedupedPoints.splice(loopIndex, 1)
        hasRemovedPoint = true
        break
      }
    }
  }
  return dedupedPoints
}
export function subtractPolygonLoops(targetLoops: any, holeLoops: any, loopTolerance = 0.000001) {
  return unionPolygonLoops(targetLoops, loopTolerance, holeLoops)
}
function unionPolygonLoops(sourceLoops: any, unionTolerance = 0.000001, additionalLoops: any[] = []) {
  return unionLoops(sourceLoops, unionTolerance, additionalLoops)
}
/** 按分类函数切分多边形并分别追踪闭合外环（`geometry.js#tracePartitionedPolygonLoops`）。返回 `Map<classKey, loops>`，`classKey === null` 的片段被丢弃。 */
export function tracePartitionedPolygonLoops(
  sourceLoops: any,
  classify: (point: { x: number; y: number }) => unknown,
  loopTolerance = 0.000001,
): Map<any, any[]> {
  const epsilon = Math.max(Number(loopTolerance) || 0, 1e-7)
  const primaryLoops = (sourceLoops || [])
    .filter((loopCandidate: any) => Array.isArray(loopCandidate) && loopCandidate.length >= 3)
    .map((loop: any) =>
      loop.map((rawVertex: any) => ({
        x: Number(rawVertex.x) || 0,
        y: Number(rawVertex.y) || 0,
      })),
    )
    .filter((areaLoop: any) => Math.abs(polygonArea(areaLoop)) > epsilon * epsilon)
  const result = new Map<any, any[]>()
  if (!primaryLoops.length) return result
  const edges: any[] = []
  for (const sourceLoop of primaryLoops)
    for (let edgeIndex = 0; edgeIndex < sourceLoop.length; edgeIndex += 1) {
      const edgeStart = sourceLoop[edgeIndex],
        edgeEnd = sourceLoop[(edgeIndex + 1) % sourceLoop.length]
      distance(edgeStart, edgeEnd) > epsilon &&
        edges.push({
          start: edgeStart,
          end: edgeEnd,
        })
    }
  const splitParamsByEdge = edges.map(() => [0, 1])
  for (let firstEdgeIndex = 0; firstEdgeIndex < edges.length; firstEdgeIndex += 1) {
    const firstEdge = edges[firstEdgeIndex],
      firstEdgeVector = pointDelta(firstEdge.end, firstEdge.start),
      firstEdgeLengthSquared = firstEdgeVector.x * firstEdgeVector.x + firstEdgeVector.y * firstEdgeVector.y
    for (let secondEdgeIndex = firstEdgeIndex + 1; secondEdgeIndex < edges.length; secondEdgeIndex += 1) {
      const secondEdge = edges[secondEdgeIndex],
        secondEdgeVector = pointDelta(secondEdge.end, secondEdge.start),
        secondEdgeLengthSquared = secondEdgeVector.x * secondEdgeVector.x + secondEdgeVector.y * secondEdgeVector.y,
        edgeStartDelta = pointDelta(secondEdge.start, firstEdge.start),
        edgeCross = cross2d(firstEdgeVector, secondEdgeVector),
        crossTolerance = epsilon * Math.max(Math.sqrt(firstEdgeLengthSquared * secondEdgeLengthSquared), 1)
      if (Math.abs(edgeCross) > crossTolerance) {
        const secondEdgeSplitT = cross2d(edgeStartDelta, secondEdgeVector) / edgeCross,
          firstEdgeSplitT = cross2d(edgeStartDelta, firstEdgeVector) / edgeCross
        if (
          secondEdgeSplitT < -epsilon ||
          secondEdgeSplitT > 1 + epsilon ||
          firstEdgeSplitT < -epsilon ||
          firstEdgeSplitT > 1 + epsilon
        )
          continue
        pushClampedT(splitParamsByEdge, firstEdgeIndex, secondEdgeSplitT, epsilon)
        pushClampedT(splitParamsByEdge, secondEdgeIndex, firstEdgeSplitT, epsilon)
        continue
      }
      if (Math.abs(cross2d(edgeStartDelta, firstEdgeVector)) > epsilon * Math.max(Math.sqrt(firstEdgeLengthSquared), 1))
        continue
      const firstEdgeProjectionT =
          (edgeStartDelta.x * firstEdgeVector.x + edgeStartDelta.y * firstEdgeVector.y) / firstEdgeLengthSquared,
        secondEdgeEndDelta = pointDelta(secondEdge.end, firstEdge.start),
        firstEdgeEndProjectionT =
          (secondEdgeEndDelta.x * firstEdgeVector.x + secondEdgeEndDelta.y * firstEdgeVector.y) / firstEdgeLengthSquared
      pushClampedT(splitParamsByEdge, firstEdgeIndex, firstEdgeProjectionT, epsilon)
      pushClampedT(splitParamsByEdge, firstEdgeIndex, firstEdgeEndProjectionT, epsilon)
      const firstEdgeStartDelta = pointDelta(firstEdge.start, secondEdge.start),
        secondEdgeProjectionT =
          (firstEdgeStartDelta.x * secondEdgeVector.x + firstEdgeStartDelta.y * secondEdgeVector.y) /
          secondEdgeLengthSquared,
        firstEdgeEndDelta = pointDelta(firstEdge.end, secondEdge.start),
        secondEdgeEndProjectionT =
          (firstEdgeEndDelta.x * secondEdgeVector.x + firstEdgeEndDelta.y * secondEdgeVector.y) /
          secondEdgeLengthSquared
      pushClampedT(splitParamsByEdge, secondEdgeIndex, secondEdgeProjectionT, epsilon)
      pushClampedT(splitParamsByEdge, secondEdgeIndex, secondEdgeEndProjectionT, epsilon)
    }
  }
  const quantizeStep = epsilon * 8,
    quantizedPointMap = new Map(),
    quantizePoint = (inputVertex: any) => {
      const quantizedX = Math.round(inputVertex.x / quantizeStep) * quantizeStep,
        quantizedY = Math.round(inputVertex.y / quantizeStep) * quantizeStep,
        quantizedKey = Math.round(quantizedX / quantizeStep) + ',' + Math.round(quantizedY / quantizeStep)
      if (!quantizedPointMap.has(quantizedKey))
        quantizedPointMap.set(quantizedKey, {
          key: quantizedKey,
          point: {
            x: inputVertex.x,
            y: inputVertex.y,
          },
        })
      return quantizedPointMap.get(quantizedKey)
    },
    edgesByClass = new Map<any, { segments: any[]; keys: Set<string> }>()
  const emitSegment = (classKey: any, startPoint: any, endPoint: any) => {
    if (classKey === null || classKey === undefined) return
    const startPointKey = quantizePoint(startPoint),
      endPointKey = quantizePoint(endPoint)
    if (startPointKey.key === endPointKey.key) return
    let classBucket = edgesByClass.get(classKey)
    if (!classBucket) {
      classBucket = { segments: [], keys: new Set() }
      edgesByClass.set(classKey, classBucket)
    }
    const segmentKey = [startPointKey.key, endPointKey.key].sort().join('|')
    if (classBucket.keys.has(segmentKey)) return
    classBucket.keys.add(segmentKey)
    classBucket.segments.push({ start: startPointKey, end: endPointKey })
  }
  edges.forEach((sourceEdge, sourceEdgeIndex) => {
    const splitParams = [...splitParamsByEdge[sourceEdgeIndex]]
      .sort((leftSplitParam: any, rightSplitParam: any) => leftSplitParam - rightSplitParam)
      .filter(
        (nextSplitParam: any, splitParamIndex: any, splitParamList: any[]) =>
          splitParamIndex === 0 || nextSplitParam - splitParamList[splitParamIndex - 1] > epsilon,
      )
    for (let paramCursor = 0; paramCursor < splitParams.length - 1; paramCursor += 1) {
      const segmentStartPoint = lerpPoint(sourceEdge.start, sourceEdge.end, splitParams[paramCursor]),
        segmentEndPoint = lerpPoint(sourceEdge.start, sourceEdge.end, splitParams[paramCursor + 1]),
        segmentDistance = distance(segmentStartPoint, segmentEndPoint)
      if (segmentDistance <= epsilon) continue
      const edgeNormal = {
          x: (segmentEndPoint.x - segmentStartPoint.x) / segmentDistance,
          y: (segmentEndPoint.y - segmentStartPoint.y) / segmentDistance,
        },
        segmentMidpoint = lerpPoint(segmentStartPoint, segmentEndPoint, 0.5),
        offsetDistance = Math.min(segmentDistance * 0.2, epsilon * 8),
        offsetPointA = {
          x: segmentMidpoint.x - edgeNormal.y * offsetDistance,
          y: segmentMidpoint.y + edgeNormal.x * offsetDistance,
        },
        offsetPointB = {
          x: segmentMidpoint.x + edgeNormal.y * offsetDistance,
          y: segmentMidpoint.y - edgeNormal.x * offsetDistance,
        }
      const classA = classify(offsetPointA),
        classB = classify(offsetPointB)
      if (classA === classB) continue
      emitSegment(classA, segmentStartPoint, segmentEndPoint)
      emitSegment(classB, segmentEndPoint, segmentStartPoint)
    }
  })
  for (const [classKey, { segments: outputEdges }] of edgesByClass) {
    const edgesByStartKey = new Map()
    outputEdges.forEach((outputEdge: any, outputEdgeIndex: any) => {
      if (!edgesByStartKey.has(outputEdge.start.key)) edgesByStartKey.set(outputEdge.start.key, [])
      edgesByStartKey.get(outputEdge.start.key).push(outputEdgeIndex)
    })
    const remainingEdgeIndexSet = new Set(outputEdges.map((_edgeEntry: any, outputIndex: any) => outputIndex)),
      mergedLoops: any[] = []
    while (remainingEdgeIndexSet.size) {
      const startEdgeIndex: any = remainingEdgeIndexSet.values().next().value,
        startEdge = outputEdges[startEdgeIndex],
        chainPoints = [startEdge.start.point]
      let currentIndex = startEdgeIndex,
        isClosed = false
      for (let stepLimit = 0; stepLimit <= outputEdges.length; stepLimit += 1) {
        const currentEdge = outputEdges[currentIndex]
        remainingEdgeIndexSet.delete(currentIndex)
        if (currentEdge.end.key === startEdge.start.key) {
          isClosed = true
          break
        }
        chainPoints.push(currentEdge.end.point)
        const candidateEdges = (edgesByStartKey.get(currentEdge.end.key) || []).filter((candidateEdgeIndex: any) =>
          remainingEdgeIndexSet.has(candidateEdgeIndex),
        )
        if (!candidateEdges.length) break
        if (candidateEdges.length === 1) {
          currentIndex = candidateEdges[0]
          continue
        }
        const currentEdgeVector = pointDelta(currentEdge.end.point, currentEdge.start.point)
        currentIndex = candidateEdges
          .map((turnCandidateIndex: any) => {
            const turnEdge = outputEdges[turnCandidateIndex],
              turnEdgeVector = pointDelta(turnEdge.end.point, turnEdge.start.point)
            return {
              index: turnCandidateIndex,
              turn: Math.atan2(
                cross2d(currentEdgeVector, turnEdgeVector),
                currentEdgeVector.x * turnEdgeVector.x + currentEdgeVector.y * turnEdgeVector.y,
              ),
            }
          })
          .sort(
            (leftTurnCandidate: any, rightTurnCandidate: any) => rightTurnCandidate.turn - leftTurnCandidate.turn,
          )[0].index
      }
      if (!isClosed) return new Map()
      const cleanedLoop = clampT(chainPoints, epsilon * 8)
      cleanedLoop.length >= 3 && Math.abs(polygonArea(cleanedLoop)) > epsilon * epsilon && mergedLoops.push(cleanedLoop)
    }
    mergedLoops.sort(
      (firstAreaLoop, secondAreaLoop) => Math.abs(polygonArea(secondAreaLoop)) - Math.abs(polygonArea(firstAreaLoop)),
    )
    if (mergedLoops.length) result.set(classKey, mergedLoops)
  }
  return result
}

function unionLoops(firstLoopSet: any, mergeDistance: any, extraLoops: any[] = [], shouldSkipUnion = false) {
  const epsilon = Math.max(Number(mergeDistance) || 0, 1e-7),
    primaryLoops = (firstLoopSet || [])
      .filter((loopCandidate: any) => Array.isArray(loopCandidate) && loopCandidate.length >= 3)
      .map((loop: any) =>
        loop.map((rawVertex: any) => ({
          x: Number(rawVertex.x) || 0,
          y: Number(rawVertex.y) || 0,
        })),
      )
      .filter((areaLoop: any) => Math.abs(polygonArea(areaLoop)) > epsilon * epsilon)
  if (!primaryLoops.length) return []
  const variantLoops = extraLoops.filter(
      (variantLoop) =>
        Array.isArray(variantLoop) &&
        variantLoop.length >= 3 &&
        variantLoop.every((finiteVertex: any) => Number.isFinite(finiteVertex.x) && Number.isFinite(finiteVertex.y)) &&
        Math.abs(polygonArea(variantLoop)) > epsilon * epsilon,
    ),
    edges: any[] = []
  for (const sourceLoop of [...primaryLoops, ...variantLoops])
    for (let edgeIndex = 0; edgeIndex < sourceLoop.length; edgeIndex += 1) {
      const edgeStart = sourceLoop[edgeIndex],
        edgeEnd = sourceLoop[(edgeIndex + 1) % sourceLoop.length]
      distance(edgeStart, edgeEnd) > epsilon &&
        edges.push({
          start: edgeStart,
          end: edgeEnd,
        })
    }
  const splitParamsByEdge = edges.map(() => [0, 1])
  for (let firstEdgeIndex = 0; firstEdgeIndex < edges.length; firstEdgeIndex += 1) {
    const firstEdge = edges[firstEdgeIndex],
      firstEdgeVector = pointDelta(firstEdge.end, firstEdge.start),
      firstEdgeLengthSquared = firstEdgeVector.x * firstEdgeVector.x + firstEdgeVector.y * firstEdgeVector.y
    for (let secondEdgeIndex = firstEdgeIndex + 1; secondEdgeIndex < edges.length; secondEdgeIndex += 1) {
      const secondEdge = edges[secondEdgeIndex],
        secondEdgeVector = pointDelta(secondEdge.end, secondEdge.start),
        secondEdgeLengthSquared = secondEdgeVector.x * secondEdgeVector.x + secondEdgeVector.y * secondEdgeVector.y,
        edgeStartDelta = pointDelta(secondEdge.start, firstEdge.start),
        edgeCross = cross2d(firstEdgeVector, secondEdgeVector),
        crossTolerance = epsilon * Math.max(Math.sqrt(firstEdgeLengthSquared * secondEdgeLengthSquared), 1)
      if (Math.abs(edgeCross) > crossTolerance) {
        const secondEdgeSplitT = cross2d(edgeStartDelta, secondEdgeVector) / edgeCross,
          firstEdgeSplitT = cross2d(edgeStartDelta, firstEdgeVector) / edgeCross
        if (
          secondEdgeSplitT < -epsilon ||
          secondEdgeSplitT > 1 + epsilon ||
          firstEdgeSplitT < -epsilon ||
          firstEdgeSplitT > 1 + epsilon
        )
          continue
        pushClampedT(splitParamsByEdge, firstEdgeIndex, secondEdgeSplitT, epsilon)
        pushClampedT(splitParamsByEdge, secondEdgeIndex, firstEdgeSplitT, epsilon)
        continue
      }
      if (Math.abs(cross2d(edgeStartDelta, firstEdgeVector)) > epsilon * Math.max(Math.sqrt(firstEdgeLengthSquared), 1))
        continue
      const firstEdgeProjectionT =
          (edgeStartDelta.x * firstEdgeVector.x + edgeStartDelta.y * firstEdgeVector.y) / firstEdgeLengthSquared,
        secondEdgeEndDelta = pointDelta(secondEdge.end, firstEdge.start),
        firstEdgeEndProjectionT =
          (secondEdgeEndDelta.x * firstEdgeVector.x + secondEdgeEndDelta.y * firstEdgeVector.y) / firstEdgeLengthSquared
      pushClampedT(splitParamsByEdge, firstEdgeIndex, firstEdgeProjectionT, epsilon)
      pushClampedT(splitParamsByEdge, firstEdgeIndex, firstEdgeEndProjectionT, epsilon)
      const firstEdgeStartDelta = pointDelta(firstEdge.start, secondEdge.start),
        secondEdgeProjectionT =
          (firstEdgeStartDelta.x * secondEdgeVector.x + firstEdgeStartDelta.y * secondEdgeVector.y) /
          secondEdgeLengthSquared,
        firstEdgeEndDelta = pointDelta(firstEdge.end, secondEdge.start),
        secondEdgeEndProjectionT =
          (firstEdgeEndDelta.x * secondEdgeVector.x + firstEdgeEndDelta.y * secondEdgeVector.y) /
          secondEdgeLengthSquared
      pushClampedT(splitParamsByEdge, secondEdgeIndex, secondEdgeProjectionT, epsilon)
      pushClampedT(splitParamsByEdge, secondEdgeIndex, secondEdgeEndProjectionT, epsilon)
    }
  }
  const isInsidePrimaryLoop = (candidatePoint: any) =>
      primaryLoops.some((primaryLoop: any) => pointInPolygon(candidatePoint, primaryLoop, epsilon)) &&
      !variantLoops.some((exclusionLoop) => pointInPolygon(candidatePoint, exclusionLoop, epsilon)),
    quantizeStep = epsilon * 8,
    quantizedPointMap = new Map(),
    quantizePoint = (inputVertex: any) => {
      const quantizedX = Math.round(inputVertex.x / quantizeStep) * quantizeStep,
        quantizedY = Math.round(inputVertex.y / quantizeStep) * quantizeStep,
        quantizedKey = Math.round(quantizedX / quantizeStep) + ',' + Math.round(quantizedY / quantizeStep)
      return (
        quantizedPointMap.has(quantizedKey) ||
          quantizedPointMap.set(quantizedKey, {
            key: quantizedKey,
            point: {
              x: quantizedX,
              y: quantizedY,
            },
          }),
        quantizedPointMap.get(quantizedKey)
      )
    },
    outputEdges: any = [],
    emittedPointKeySet = new Set()
  edges.forEach((sourceEdge, sourceEdgeIndex) => {
    const splitParams = [...splitParamsByEdge[sourceEdgeIndex]]
      .sort((leftSplitParam, rightSplitParam) => leftSplitParam - rightSplitParam)
      .filter(
        (nextSplitParam, splitParamIndex, splitParamList) =>
          splitParamIndex === 0 || nextSplitParam - splitParamList[splitParamIndex - 1] > epsilon,
      )
    for (let paramCursor = 0; paramCursor < splitParams.length - 1; paramCursor += 1) {
      const segmentStartPoint = lerpPoint(sourceEdge.start, sourceEdge.end, splitParams[paramCursor]),
        segmentEndPoint = lerpPoint(sourceEdge.start, sourceEdge.end, splitParams[paramCursor + 1]),
        segmentDistance = distance(segmentStartPoint, segmentEndPoint)
      if (segmentDistance <= epsilon) continue
      const edgeNormal = {
          x: (segmentEndPoint.x - segmentStartPoint.x) / segmentDistance,
          y: (segmentEndPoint.y - segmentStartPoint.y) / segmentDistance,
        },
        segmentMidpoint = lerpPoint(segmentStartPoint, segmentEndPoint, 0.5),
        offsetDistance = Math.min(segmentDistance * 0.2, epsilon * 8),
        offsetPointA = {
          x: segmentMidpoint.x - edgeNormal.y * offsetDistance,
          y: segmentMidpoint.y + edgeNormal.x * offsetDistance,
        },
        offsetPointB = {
          x: segmentMidpoint.x + edgeNormal.y * offsetDistance,
          y: segmentMidpoint.y - edgeNormal.x * offsetDistance,
        },
        isFirstOffsetInside = isInsidePrimaryLoop(offsetPointA),
        isSecondOffsetInside = isInsidePrimaryLoop(offsetPointB)
      if (isFirstOffsetInside === isSecondOffsetInside) continue
      const entryPoint = quantizePoint(isFirstOffsetInside ? segmentStartPoint : segmentEndPoint),
        exitPoint = quantizePoint(isFirstOffsetInside ? segmentEndPoint : segmentStartPoint)
      if (entryPoint.key === exitPoint.key) continue
      const edgeKey = [entryPoint.key, exitPoint.key].sort().join('|')
      emittedPointKeySet.has(edgeKey) ||
        (emittedPointKeySet.add(edgeKey),
        outputEdges.push({
          start: entryPoint,
          end: exitPoint,
        }))
    }
  })
  const edgesByStartKey = new Map()
  outputEdges.forEach((outputEdge: any, outputEdgeIndex: any) => {
    edgesByStartKey.has(outputEdge.start.key) || edgesByStartKey.set(outputEdge.start.key, [])
    edgesByStartKey.get(outputEdge.start.key).push(outputEdgeIndex)
  })
  const remainingEdgeIndexSet = new Set(outputEdges.map((_edgeEntry: any, outputIndex: any) => outputIndex)),
    mergedLoops: any[] = []
  for (; remainingEdgeIndexSet.size; ) {
    const startEdgeIndex: any = remainingEdgeIndexSet.values().next().value,
      startEdge = outputEdges[startEdgeIndex],
      chainPoints = [startEdge.start.point]
    let currentIndex = startEdgeIndex,
      isClosed = false
    for (let stepLimit = 0; stepLimit <= outputEdges.length; stepLimit += 1) {
      const currentEdge = outputEdges[currentIndex]
      if ((remainingEdgeIndexSet.delete(currentIndex), currentEdge.end.key === startEdge.start.key)) {
        isClosed = true
        break
      }
      chainPoints.push(currentEdge.end.point)
      const candidateEdges = (edgesByStartKey.get(currentEdge.end.key) || []).filter((candidateEdgeIndex: any) =>
        remainingEdgeIndexSet.has(candidateEdgeIndex),
      )
      if (!candidateEdges.length) break
      if (candidateEdges.length === 1) {
        currentIndex = candidateEdges[0]
        continue
      }
      const currentEdgeVector = pointDelta(currentEdge.end.point, currentEdge.start.point)
      currentIndex = candidateEdges
        .map((turnCandidateIndex: any) => {
          const turnEdge = outputEdges[turnCandidateIndex],
            turnEdgeVector = pointDelta(turnEdge.end.point, turnEdge.start.point)
          return {
            index: turnCandidateIndex,
            turn: Math.atan2(
              cross2d(currentEdgeVector, turnEdgeVector),
              currentEdgeVector.x * turnEdgeVector.x + currentEdgeVector.y * turnEdgeVector.y,
            ),
          }
        })
        .sort(
          (leftTurnCandidate: any, rightTurnCandidate: any) => rightTurnCandidate.turn - leftTurnCandidate.turn,
        )[0].index
    }
    if (!isClosed) {
      if (shouldSkipUnion) return []
      continue
    }
    const cleanedLoop = clampT(chainPoints, epsilon * 8)
    cleanedLoop.length >= 3 && Math.abs(polygonArea(cleanedLoop)) > epsilon * epsilon && mergedLoops.push(cleanedLoop)
  }
  return mergedLoops.sort(
    (firstAreaLoop, secondAreaLoop) => Math.abs(polygonArea(secondAreaLoop)) - Math.abs(polygonArea(firstAreaLoop)),
  )
}
export function validatedUnionPolygonLoops(rawLoops: any, validationTolerance = 0.000001) {
  const loopAreaTolerance = Math.max(Number(validationTolerance) || 0, 1e-7),
    acceptedLoops = (rawLoops || [])
      .filter((wellFormedLoop: any) => Array.isArray(wellFormedLoop) && wellFormedLoop.length >= 3)
      .filter((sizedLoop: any) => Math.abs(polygonArea(sizedLoop)) > loopAreaTolerance * loopAreaTolerance)
  if (!acceptedLoops.length) return []
  const unionedLoops = unionLoops(acceptedLoops, loopAreaTolerance, [], true)
  if (!unionedLoops.length) return []
  const rawLoopAreaSum = acceptedLoops.reduce(
      (loopAreaTotal: any, measuredLoop: any) => loopAreaTotal + Math.abs(polygonArea(measuredLoop)),
      0,
    ),
    unionedLoopArea = unionedLoops.reduce(
      (unionedAreaTotal, unionedLoop) => unionedAreaTotal + polygonArea(unionedLoop),
      0,
    ),
    areaMismatchTolerance = Math.max(rawLoopAreaSum * 0.001, loopAreaTolerance * loopAreaTolerance * 1024)
  return unionedLoopArea <= areaMismatchTolerance || unionedLoopArea > rawLoopAreaSum + areaMismatchTolerance
    ? []
    : unionedLoops
}
function buildSegmentGrid(sourceSegments: any, cellSize: any) {
  const nodePoints: any = [],
    nodeSegments: any = [],
    nodeIndicesByCell = new Map(),
    nodeIndexForPoint = (gridPoint: any) => {
      const cellX = Math.floor(gridPoint.x / cellSize),
        cellY = Math.floor(gridPoint.y / cellSize)
      let nearestNodeIndex = -1
      for (let cellOffsetX = -1; cellOffsetX <= 1; cellOffsetX += 1)
        for (let cellOffsetY = -1; cellOffsetY <= 1; cellOffsetY += 1)
          for (const candidateNodeIndex of nodeIndicesByCell.get(cellX + cellOffsetX + ',' + (cellY + cellOffsetY)) ||
            [])
            (nearestNodeIndex < 0 || candidateNodeIndex < nearestNodeIndex) &&
              distance(nodePoints[candidateNodeIndex], gridPoint) <= cellSize &&
              (nearestNodeIndex = candidateNodeIndex)
      if (nearestNodeIndex >= 0) return nearestNodeIndex
      const newNodeIndex = nodePoints.length
      nodePoints.push({
        x: gridPoint.x,
        y: gridPoint.y,
      })
      nodeSegments.push([])
      const cellKey = cellX + ',' + cellY
      return (
        nodeIndicesByCell.has(cellKey) || nodeIndicesByCell.set(cellKey, []),
        nodeIndicesByCell.get(cellKey).push(newNodeIndex),
        newNodeIndex
      )
    },
    orderedPairKey = (leftNodeIndex: any, rightNodeIndex: any) =>
      leftNodeIndex < rightNodeIndex ? leftNodeIndex + ',' + rightNodeIndex : rightNodeIndex + ',' + leftNodeIndex,
    segmentBoxes: any[] = [],
    seenPairKeySet = new Set()
  for (const segment of sourceSegments || []) {
    if (![segment?.start?.x, segment?.start?.y, segment?.end?.x, segment?.end?.y].every(Number.isFinite)) continue
    const segmentStartNode = nodeIndexForPoint(segment.start),
      segmentEndNode = nodeIndexForPoint(segment.end)
    if (segmentStartNode === segmentEndNode) continue
    nodeSegments[segmentStartNode].push(segment)
    nodeSegments[segmentEndNode].push(segment)
    const segmentKey =
      orderedPairKey(segmentStartNode, segmentEndNode) +
      (isArcWall(segment)
        ? '/' + (segmentStartNode < segmentEndNode ? segment.arcBulge : -segment.arcBulge)
        : '')
    if (seenPairKeySet.has(segmentKey)) continue
    seenPairKeySet.add(segmentKey)
    const startNodePoint = nodePoints[segmentStartNode],
      endNodePoint = nodePoints[segmentEndNode]
    if (isArcWall(segment)) {
      const arcMetrics = wallArcMetrics({
        start: startNodePoint,
        end: endNodePoint,
        arcBulge: segment.arcBulge,
      })
      segmentBoxes.push({
        start: segmentStartNode,
        end: segmentEndNode,
        arc: arcMetrics,
        grid: segment.grid,
        ...wallArcBounds(arcMetrics),
        cuts: [
          { t: 0, node: segmentStartNode },
          { t: 1, node: segmentEndNode },
        ],
      })
      continue
    }
    segmentBoxes.push({
      start: segmentStartNode,
      end: segmentEndNode,
      minX: Math.min(startNodePoint.x, endNodePoint.x),
      maxX: Math.max(startNodePoint.x, endNodePoint.x),
      minY: Math.min(startNodePoint.y, endNodePoint.y),
      maxY: Math.max(startNodePoint.y, endNodePoint.y),
      cuts: [
        {
          t: 0,
          node: segmentStartNode,
        },
        {
          t: 1,
          node: segmentEndNode,
        },
      ],
    })
  }
  const addSegmentCut = (boxedSegment: any, cutNodeIndex: any) => {
    if (cutNodeIndex === boxedSegment.start || cutNodeIndex === boxedSegment.end) return
    const projectedHit = boxedSegment.arc
      ? projectWallArc(nodePoints[cutNodeIndex], boxedSegment.arc)
      : projectPointToSegment(
          nodePoints[cutNodeIndex],
          nodePoints[boxedSegment.start],
          nodePoints[boxedSegment.end],
        )
    projectedHit.t > 0 &&
      projectedHit.t < 1 &&
      projectedHit.distance <= cellSize &&
      boxedSegment.cuts.push({
        t: projectedHit.t,
        node: cutNodeIndex,
      })
  }
  segmentBoxes.sort((leftBox, rightBox) => leftBox.minX - rightBox.minX)
  for (let outerBoxIndex = 0; outerBoxIndex < segmentBoxes.length; outerBoxIndex += 1) {
    const outerSegmentBox = segmentBoxes[outerBoxIndex]
    for (let innerBoxIndex = outerBoxIndex + 1; innerBoxIndex < segmentBoxes.length; innerBoxIndex += 1) {
      const innerSegmentBox = segmentBoxes[innerBoxIndex]
      if (innerSegmentBox.minX > outerSegmentBox.maxX + cellSize) break
      if (
        innerSegmentBox.minY > outerSegmentBox.maxY + cellSize ||
        innerSegmentBox.maxY < outerSegmentBox.minY - cellSize
      )
        continue
      addSegmentCut(outerSegmentBox, innerSegmentBox.start)
      addSegmentCut(outerSegmentBox, innerSegmentBox.end)
      addSegmentCut(innerSegmentBox, outerSegmentBox.start)
      addSegmentCut(innerSegmentBox, outerSegmentBox.end)
      if (outerSegmentBox.arc || innerSegmentBox.arc) {
        const asWall = (box: any) => ({
          start: nodePoints[box.start],
          end: nodePoints[box.end],
          arcBulge: box.arc?.b,
        })
        for (const hit of intersectWallArc(asWall(outerSegmentBox), asWall(innerSegmentBox))) {
          const crossingNodeIndex = nodeIndexForPoint(hit)
          addSegmentCut(outerSegmentBox, crossingNodeIndex)
          addSegmentCut(innerSegmentBox, crossingNodeIndex)
        }
        continue
      }
      const segmentCrossingPoint = segmentIntersection(
        nodePoints[outerSegmentBox.start],
        nodePoints[outerSegmentBox.end],
        nodePoints[innerSegmentBox.start],
        nodePoints[innerSegmentBox.end],
      )
      if (segmentCrossingPoint) {
        const crossingNodeIndex = nodeIndexForPoint(segmentCrossingPoint)
        addSegmentCut(outerSegmentBox, crossingNodeIndex)
        addSegmentCut(innerSegmentBox, crossingNodeIndex)
      }
    }
  }
  const nodeEdges: any[] = [],
    seenEdgeKeySet = new Set(),
    edgeTangents = new Map()
  for (const cutSegmentBox of segmentBoxes) {
    if (cutSegmentBox.arc) {
      const arcMetrics = cutSegmentBox.arc,
        uniqueCuts = [...new Map(cutSegmentBox.cuts.map((cut: any) => [cut.node, cut])).values()].sort(
          (left: any, right: any) => left.t - right.t,
        ),
        samples = sampleWallArc(
          arcMetrics,
          cutSegmentBox.grid?.error ?? cellSize * 0.8,
          [...uniqueCuts.map((cut: any) => cut.t), ...(cutSegmentBox.grid?.forced || [])],
          cutSegmentBox.grid?.half || 0,
        )
      let sampleIndex = 0
      for (let cutIndex = 1; cutIndex < uniqueCuts.length; cutIndex += 1) {
        const startCut = uniqueCuts[cutIndex - 1] as { t: number; node: any },
          endCut = uniqueCuts[cutIndex] as { t: number; node: any }
        if (startCut.t >= endCut.t) continue
        const midPoint = wallArcFrame(arcMetrics, (startCut.t + endCut.t) / 2).point,
          arcEdgeKey =
            orderedPairKey(startCut.node, endCut.node) +
            '/' +
            Math.round(midPoint.x / 1e-7) +
            '/' +
            Math.round(midPoint.y / 1e-7)
        if (seenEdgeKeySet.has(arcEdgeKey)) continue
        seenEdgeKeySet.add(arcEdgeKey)
        const firstEdgeIndex = nodeEdges.length
        let walkNode = startCut.node
        const pushArcNode = (point: any) => {
          const nextIndex = nodePoints.push(point) - 1
          nodeSegments.push([])
          nodeEdges.push({ start: walkNode, end: nextIndex })
          walkNode = nextIndex
        }
        for (; sampleIndex < samples.length && samples[sampleIndex].t < endCut.t; ) {
          const sample = samples[sampleIndex++]
          sample.t > startCut.t && pushArcNode(sample.point)
        }
        walkNode === startCut.node && pushArcNode(midPoint)
        nodeEdges.push({ start: walkNode, end: endCut.node })
        const startTangent = wallArcFrame(arcMetrics, startCut.t).tangent,
          endTangent = wallArcFrame(arcMetrics, endCut.t).tangent
        edgeTangents.set(firstEdgeIndex * 2, {
          angle: Math.atan2(startTangent.y, startTangent.x),
          curvature: 1 / arcMetrics.signedRadius,
        })
        edgeTangents.set(nodeEdges.length * 2 - 1, {
          angle: Math.atan2(-endTangent.y, -endTangent.x),
          curvature: -1 / arcMetrics.signedRadius,
        })
      }
      continue
    }
    cutSegmentBox.cuts.sort((firstCut: any, secondCut: any) => firstCut.t - secondCut.t)
    let previousNodeIndex = cutSegmentBox.cuts[0].node
    for (const nextCut of cutSegmentBox.cuts.slice(1)) {
      const nextNodeIndex = nextCut.node,
        faceEdgeKey = orderedPairKey(previousNodeIndex, nextNodeIndex)
      previousNodeIndex !== nextNodeIndex &&
        !seenEdgeKeySet.has(faceEdgeKey) &&
        (seenEdgeKeySet.add(faceEdgeKey),
        nodeEdges.push({
          start: previousNodeIndex,
          end: nextNodeIndex,
        }))
      previousNodeIndex = nextNodeIndex
    }
  }
  return {
    nodes: nodePoints,
    edges: nodeEdges,
    endpointWalls: nodeSegments,
    tangents: edgeTangents,
  }
}
function wallPolygonFaces(polygonWalls: any, faceTolerance: any) {
  const { nodes: polygonNodes, edges: polygonEdges, tangents: edgeTangents } = buildSegmentGrid(
      polygonWalls,
      faceTolerance,
    ),
    nodeEdgeIndices = Array.from(
      {
        length: polygonNodes.length,
      },
      () => [] as any[],
    ),
    edgeRecords: any = []
  for (const edgeRecord of polygonEdges) {
    const edgeRecordIndex = edgeRecords.length
    edgeRecords.push(
      {
        start: edgeRecord.start,
        end: edgeRecord.end,
      },
      {
        start: edgeRecord.end,
        end: edgeRecord.start,
      },
    )
    nodeEdgeIndices[edgeRecord.start].push(edgeRecordIndex)
    nodeEdgeIndices[edgeRecord.end].push(edgeRecordIndex + 1)
  }
  const pairedEdgeIndex = new Int32Array(edgeRecords.length)
  nodeEdgeIndices.forEach((edgeIndicesAtNode, edgeNodeIndex) => {
    const edgeAngleAtNode = (slotEdgeIndex: any) =>
      Math.atan2(
        polygonNodes[edgeRecords[slotEdgeIndex].end].y - polygonNodes[edgeNodeIndex].y,
        polygonNodes[edgeRecords[slotEdgeIndex].end].x - polygonNodes[edgeNodeIndex].x,
      )
    if (!edgeTangents?.size) {
      edgeIndicesAtNode.sort(
        (leftEdgeSlot, rightEdgeSlot) => edgeAngleAtNode(leftEdgeSlot) - edgeAngleAtNode(rightEdgeSlot),
      )
    } else {
      const tangentOf = (slot: any) => edgeTangents.get(slot) || { angle: edgeAngleAtNode(slot), curvature: 0 },
        wrapAngle = (angle: number) => (Math.abs(Math.abs(angle) - Math.PI) < 1e-12 ? Math.PI : angle)
      edgeIndicesAtNode.sort((leftSlot, rightSlot) => {
        const left = tangentOf(leftSlot),
          right = tangentOf(rightSlot),
          angleDelta = wrapAngle(left.angle) - wrapAngle(right.angle)
        return Math.abs(angleDelta) < 1e-12 ? left.curvature - right.curvature : angleDelta
      })
    }
    edgeIndicesAtNode.forEach((edgeSlot, orderedPosition) => {
      pairedEdgeIndex[edgeSlot] = orderedPosition
    })
  })
  const nextSlotByEdge = edgeRecords.map((traversedEdge: any, edgeSlotIndex: any) => {
      const edgeIndicesAtEnd = nodeEdgeIndices[traversedEdge.end]
      return edgeIndicesAtEnd[
        (pairedEdgeIndex[edgeSlotIndex ^ 1] + edgeIndicesAtEnd.length - 1) % edgeIndicesAtEnd.length
      ]
    }),
    visitedEdgeSlots = new Uint8Array(edgeRecords.length),
    faceByKey = new Map(),
    recordFaceLoop = (loopNodeIndices: any) => {
      if (loopNodeIndices.length < 3) return
      const loopVertices = loopNodeIndices.map((loopNodeIndex: any) => polygonNodes[loopNodeIndex]),
        loopAnchorPoint = loopVertices[0],
        signedLoopArea = polygonArea(loopVertices.map((loopPoint: any) => pointDelta(loopPoint, loopAnchorPoint)))
      if (Math.abs(signedLoopArea) <= faceTolerance * faceTolerance) return
      const orientedLoop = signedLoopArea > 0 ? loopNodeIndices : [...loopNodeIndices].reverse()
      let minimumIndex = 0
      for (let loopVertexIndex = 1; loopVertexIndex < orientedLoop.length; loopVertexIndex += 1)
        orientedLoop[loopVertexIndex] < orientedLoop[minimumIndex] && (minimumIndex = loopVertexIndex)
      const canonicalLoopKey = [...orientedLoop.slice(minimumIndex), ...orientedLoop.slice(0, minimumIndex)].join(','),
        existingFace = faceByKey.get(canonicalLoopKey)
      if (existingFace) {
        existingFace.outer ||= signedLoopArea < 0
        existingFace.room ||= signedLoopArea > 0
        return
      }
      const simplifiedLoop = clampT(
        orientedLoop.map((mappedNodeIndex: any) => ({
          ...polygonNodes[mappedNodeIndex],
        })),
        1e-7,
      )
      simplifiedLoop.length >= 3 &&
        faceByKey.set(canonicalLoopKey, {
          polygon: simplifiedLoop,
          area: Math.abs(signedLoopArea),
          outer: signedLoopArea < 0,
          room: signedLoopArea > 0,
        })
    }
  for (let seedEdgeSlot = 0; seedEdgeSlot < edgeRecords.length; seedEdgeSlot += 1) {
    if (visitedEdgeSlots[seedEdgeSlot]) continue
    const pendingNodeIndices: any = [],
      stackIndexByNode = new Map()
    let walkNodeIndex = seedEdgeSlot
    const traverseFaceLoop = (startNodeIndex: any) => {
      const stackPosition = stackIndexByNode.get(startNodeIndex)
      if (stackPosition !== undefined) {
        for (recordFaceLoop(pendingNodeIndices.slice(stackPosition)); pendingNodeIndices.length > stackPosition + 1; )
          stackIndexByNode.delete(pendingNodeIndices.pop())
      } else {
        stackIndexByNode.set(startNodeIndex, pendingNodeIndices.length)
        pendingNodeIndices.push(startNodeIndex)
      }
    }
    for (; !visitedEdgeSlots[walkNodeIndex]; ) {
      visitedEdgeSlots[walkNodeIndex] = 1
      traverseFaceLoop(edgeRecords[walkNodeIndex].start)
      walkNodeIndex = nextSlotByEdge[walkNodeIndex]
    }
    walkNodeIndex === seedEdgeSlot && traverseFaceLoop(edgeRecords[seedEdgeSlot].start)
  }
  return [...faceByKey.values()].sort((faceA, faceB) => faceB.area - faceA.area)
}
export function closedWallRoomPolygons(closedWalls: any, closedTolerance = 1) {
  const closedWallTolerance = Math.max(Number(closedTolerance) || 0, 1e-7)
  return wallPolygonFaces(closedWalls, closedWallTolerance)
    .filter((face) => face.room)
    .map((face) => face.polygon)
}
export function closedWallPolygons(closedWalls: any, closedTolerance = 1) {
  const closedWallTolerance = Math.max(Number(closedTolerance) || 0, 1e-7)
  return wallPolygonFaces(closedWalls, closedWallTolerance).map((face) => face.polygon)
}
function wallEndpointNodes(endpointSourceWalls: any, wallEndpointTolerance = 1) {
  const endpointWallTolerance = Math.max(Number(wallEndpointTolerance) || 0, 1e-7),
    {
      nodes: endpointNodes,
      edges: endpointEdgeList,
      endpointWalls: endpointWalls,
    } = buildSegmentGrid(endpointSourceWalls, endpointWallTolerance),
    nodeDegreeCounts = new Uint32Array(endpointNodes.length)
  for (const countedEdge of endpointEdgeList) {
    nodeDegreeCounts[countedEdge.start] += 1
    nodeDegreeCounts[countedEdge.end] += 1
  }
  return endpointNodes.flatMap((node: any, nodeIndex: any) =>
    nodeDegreeCounts[nodeIndex] === 1
      ? [
          {
            point: node,
            walls: endpointWalls[nodeIndex],
          },
        ]
      : [],
  )
}

function isPointWithinPolygon(samplePoint: any, boundaryPolygon: any, insideTolerance: any) {
  return pointInPolygon(samplePoint, boundaryPolygon, insideTolerance)
    ? boundaryPolygon.every(
        (edgeVertex: any, edgeVertexIndex: any) =>
          projectPointToSegment(
            samplePoint,
            edgeVertex,
            boundaryPolygon[(edgeVertexIndex + 1) % boundaryPolygon.length],
          ).distance > insideTolerance,
      )
    : false
}
export function unclosedWallEndpoints(unclosedWalls: any, unclosedTolerance = 1, knownFloorPolygons: any = null) {
  const unclosedWallTolerance = Math.max(Number(unclosedTolerance) || 0, 1e-7),
    floorPolygonList = Array.isArray(knownFloorPolygons)
      ? knownFloorPolygons
      : closedWallFloorPolygons(unclosedWalls, unclosedWallTolerance)
  return wallEndpointNodes(unclosedWalls, unclosedWallTolerance)
    .filter(
      (openEndpoint: any) =>
        !openEndpoint.walls.length ||
        openEndpoint.walls.some((endpointWall: any) => endpointWall.allowOpenEnd !== true),
    )
    .filter(
      (candidateEndpoint: any) =>
        !floorPolygonList.some((floorPolygon: any) =>
          isPointWithinPolygon(candidateEndpoint.point, floorPolygon, unclosedWallTolerance),
        ),
    )
    .map((acceptedEndpoint: any) => ({
      ...acceptedEndpoint.point,
    }))
}
function isPolygonInsidePolygon(innerPolygon: any, outerPolygon: any, containmentTolerance: any) {
  const toleranceSquared = containmentTolerance * containmentTolerance,
    polygonAreaMagnitude = (areaPolygon: any) =>
      Math.abs(polygonArea(areaPolygon.map((areaVertex: any) => pointDelta(areaVertex, areaPolygon[0]))))
  return polygonAreaMagnitude(outerPolygon) <= polygonAreaMagnitude(innerPolygon) + toleranceSquared
    ? false
    : innerPolygon.every((containedVertex: any, containedVertexIndex: any) => {
        if (!pointInPolygon(containedVertex, outerPolygon, containmentTolerance)) return false
        const followingVertex = innerPolygon[(containedVertexIndex + 1) % innerPolygon.length],
          midpoint = {
            x: (containedVertex.x + followingVertex.x) / 2,
            y: (containedVertex.y + followingVertex.y) / 2,
          }
        return pointInPolygon(midpoint, outerPolygon, containmentTolerance)
      })
}
export function closedWallFloorPolygons(floorSourceWalls: any, floorTolerance = 1) {
  const floorWallTolerance = Math.max(Number(floorTolerance) || 0, 1e-7),
    keptFloorPolygons: any = []
  for (const { polygon: polygon, outer: outer } of wallPolygonFaces(floorSourceWalls, floorWallTolerance))
    !outer ||
      keptFloorPolygons.some((existingPolygon: any) =>
        isPolygonInsidePolygon(polygon, existingPolygon, floorWallTolerance),
      ) ||
      keptFloorPolygons.push(polygon)
  return keptFloorPolygons
}

/** 灯光 / 阴影预算：按灯类型与设备能力决定「渲染多少、用多大阴影贴图」。 */

/** 亮度响应顶端的软膝位置：85% 以下逐字线性（平方曲线不动），越往上越压。 */
const BRIGHTNESS_KNEE = 0.85

/** 顶端软膝：与区域光的 `plan2HighlightShoulder` 同一族（斜率连续、单调、有上界 1）。只在 `> BRIGHTNESS_KNEE` 生效，因此 0–85% 的所有档位**逐字不变**，画质调优不会动到用户已经调好的中低亮度。 */
function brightnessTopKnee(normalizedBrightness: number) {
  if (normalizedBrightness <= BRIGHTNESS_KNEE) return normalizedBrightness
  const room = Math.max(1 - BRIGHTNESS_KNEE, 1e-6),
    over = Math.min(normalizedBrightness, 1) - BRIGHTNESS_KNEE
  return BRIGHTNESS_KNEE + (room * over) / (over + room)
}

export function spotLightBrightnessResponse(lightType = 'downlight', rawBrightness = 0) {
  // 先压顶端再平方：平方会把 100% 精确送到 1.0，而压过之后是 0.918（约 -8%）。
  const normalizedBrightness = brightnessTopKnee(clamp(Number(rawBrightness) || 0, 0, 1)),
    squaredBrightness = normalizedBrightness * normalizedBrightness
  if (lightType !== 'ceilinglight' || normalizedBrightness <= 0 || normalizedBrightness >= 0.35)
    return squaredBrightness
  const spillLight = 0.08 * normalizedBrightness * (1 - normalizedBrightness / 0.35)
  return squaredBrightness + spillLight
}

export function adaptiveLightRenderCost(lights: any[] = []) {
  return lights.reduce(
    (accumulatedCost, light) =>
      light?.enabled === false || Math.max(0, Number(light?.brightness) || 0) <= 0
        ? accumulatedCost
        : light?.type === 'striplight'
          ? accumulatedCost + 0.3
          : light?.type === 'ceilinglight'
            ? accumulatedCost + (Number(light?.angle) >= 140 ? 1.65 : 1.1)
            : light?.type === 'downlight'
              ? accumulatedCost + 1
              : accumulatedCost,
    0,
  )
}

export function adaptiveDeviceLightBudget({ hardwareConcurrency = 4, deviceMemory = 8, previewPixels = 500000 } = {}) {
  const concurrencyCount = clamp(Number(hardwareConcurrency) || 4, 2, 24),
    memoryGb = clamp(Number(deviceMemory) || 8, 2, 32),
    previewPixelCount = clamp(Number(previewPixels) || 500000, 120000, 4000000),
    baseFrameCost = 4.5 + Math.min(concurrencyCount, 16) * 0.55,
    memoryFactor = memoryGb <= 4 ? 0.78 : memoryGb < 8 ? 0.88 : memoryGb >= 16 ? 1.1 : 1,
    resolutionFactor = clamp(Math.sqrt(500000 / previewPixelCount), 0.72, 1.2)
  return clamp(baseFrameCost * memoryFactor * resolutionFactor, 4, 16)
}

export function assessAdaptiveRenderFrames(frameTimes: any[] = []) {
  const validFrameTimes = frameTimes
    .map(Number)
    .filter((frameTimeMs) => Number.isFinite(frameTimeMs) && frameTimeMs >= 8 && frameTimeMs <= 120)
  if (validFrameTimes.length < 12)
    return {
      sufficient: false,
      sampleCount: validFrameTimes.length,
    }
  const sortedFrameTimes = [...validFrameTimes].sort((leftFrameMs, rightFrameMs) => leftFrameMs - rightFrameMs),
    sampleAtQuantile = (quantile: any) =>
      sortedFrameTimes[Math.min(Math.floor((sortedFrameTimes.length - 1) * quantile), sortedFrameTimes.length - 1)],
    averageFrameMs =
      validFrameTimes.reduce((runningTotal, frameMs) => runningTotal + frameMs, 0) / validFrameTimes.length,
    p75FrameMs = sampleAtQuantile(0.75),
    p90FrameMs = sampleAtQuantile(0.9)
  return {
    sufficient: true,
    sampleCount: validFrameTimes.length,
    averageFrameMs: averageFrameMs,
    p75FrameMs: p75FrameMs,
    p90FrameMs: p90FrameMs,
    fps: 1000 / averageFrameMs,
    severe: averageFrameMs >= 45 || p75FrameMs >= 50 || p90FrameMs >= 68,
    slow: averageFrameMs >= 34 || p75FrameMs >= 38 || p90FrameMs >= 55,
    smooth: averageFrameMs <= 24 && p90FrameMs <= 32,
  }
}

export function planLabelProjectionMetrics(planWidthPx: any, planHeightPx: any, baselineRatio = 0.86) {
  const widthPx = Math.max(0, Number(planWidthPx) || 0),
    heightPx = Math.max(0, Number(planHeightPx) || 0),
    clampedBaselineRatio = clamp(Number.isFinite(Number(baselineRatio)) ? Number(baselineRatio) : 0.86, 0.3, 1)
  return {
    titleStartX: -widthPx * (0.5 - 115 / 2048),
    titleY: heightPx * (130 / 640 - 0.5),
    titleFontSize: (heightPx * 184) / 640,
    titleMaxWidth: (widthPx * 1340) / 2048,
    iconX: widthPx * (1580 / 2048 - 0.5),
    iconY: heightPx * (130 / 640 - 0.5),
    iconSize: (heightPx * 170) / 640,
    subtitleStartX: -widthPx * (0.5 - 72 / 2048),
    subtitleY: heightPx * (410 / 640 - 0.5),
    subtitleFontSize: (heightPx * 310) / 640,
    subtitleMaxWidth: (widthPx * 1880) / 2048,
    baselineY: heightPx * (590 / 640 - 0.5),
    baselineStartX: -widthPx * (0.5 - 74 / 2048),
    baselineLength: ((widthPx * 1880) / 2048) * clampedBaselineRatio,
    baselineLineWidth: (heightPx * 16) / 640,
    baselineCapHalfHeight: (heightPx * 24) / 640,
  }
}

export function selectShadowCastingLightIds(lightEntries: any[] = [], maxLightCount = 8) {
  const lightLimit = Math.max(0, Math.floor(Number(maxLightCount) || 0))
  if (lightLimit === 0) return []
  const normalizedLights = lightEntries
    .map((sourceLight, lightIndex) => ({
      id: String(sourceLight?.id || ''),
      groupId: String(sourceLight?.groupId || ''),
      type: String(sourceLight?.type || ''),
      brightness: Math.max(0, Number(sourceLight?.brightness) || 0),
      enabled: sourceLight?.enabled !== false,
      index: lightIndex,
    }))
    .filter(
      (isShadowCastingLight) =>
        isShadowCastingLight.id &&
        isShadowCastingLight.enabled &&
        isShadowCastingLight.brightness > 0 &&
        isShadowCastingLight.type !== 'striplight',
    )
    .map((scoredLight) => ({
      ...scoredLight,
      score: scoredLight.brightness * (scoredLight.type === 'ceilinglight' ? 1.08 : 1),
    }))
  if (normalizedLights.length <= lightLimit) return normalizedLights.map((mappedLight) => mappedLight.id)
  const compareLights = (leftLight: any, rightLight: any) =>
      rightLight.score - leftLight.score || leftLight.index - rightLight.index,
    bestLightByGroup = new Map()
  for (const groupLight of normalizedLights) {
    const groupKey = groupLight.groupId || '__ungrouped-' + groupLight.index,
      currentBestLight = bestLightByGroup.get(groupKey)
    ;(!currentBestLight || compareLights(groupLight, currentBestLight) < 0) &&
      bestLightByGroup.set(groupKey, groupLight)
  }
  const selectedLights = [...bestLightByGroup.values()].sort(compareLights).slice(0, lightLimit)
  if (selectedLights.length < lightLimit) {
    const selectedLightIdSet = new Set(selectedLights.map((pickedLight) => pickedLight.id)),
      remainingLights = normalizedLights
        .filter((remainingLight) => !selectedLightIdSet.has(remainingLight.id))
        .sort(compareLights)
    selectedLights.push(...remainingLights.slice(0, lightLimit - selectedLights.length))
  }
  return selectedLights.map((selectedLight) => selectedLight.id)
}

export function spotShadowTextureUnitLimit({
  maxTextureUnits = 16,
  materialTextureUnits = 0,
  nonSpotShadowTextureUnits = 1,
  rectAreaLightTextureUnits = 0,
  reservedTextureUnits = 1,
  hardLimit = 8,
} = {}) {
  const availableTextureUnits = Math.max(0, Math.floor(Number(maxTextureUnits) || 0)),
    reservedTextureUnitTotal = [
      materialTextureUnits,
      nonSpotShadowTextureUnits,
      rectAreaLightTextureUnits,
      reservedTextureUnits,
    ].reduce(
      (textureUnitTotal, textureUnitCount) => textureUnitTotal + Math.max(0, Math.floor(Number(textureUnitCount) || 0)),
      0,
    ),
    hardLimitValue = Math.max(0, Math.floor(Number(hardLimit) || 0)),
    softTextureLimit = availableTextureUnits <= 16 ? 3 : availableTextureUnits <= 24 ? 6 : hardLimitValue
  return Math.min(hardLimitValue, softTextureLimit, Math.max(0, availableTextureUnits - reservedTextureUnitTotal))
}

export function localSpotShadowSettings(fixtureType = 'downlight', shadowRangeMeters = 3.5, spotAngleDeg = 90) {
  const shadowRange = clamp(Number.isFinite(Number(shadowRangeMeters)) ? Number(shadowRangeMeters) : 3.5, 0.5, 10),
    clampedAngleDeg = clamp(Number.isFinite(Number(spotAngleDeg)) ? Number(spotAngleDeg) : 90, 15, 180),
    usesWideShadowMap = fixtureType === 'ceilinglight' && clampedAngleDeg >= 140
  return {
    mapSize: usesWideShadowMap ? 512 : 256,
    radius: usesWideShadowMap ? 2 : 1.75,
    blurSamples: usesWideShadowMap ? 12 : 12,
    normalBias: 0.018,
    wideCeilingLight: usesWideShadowMap,
    range: shadowRange,
    angle: clampedAngleDeg,
  }
}

/** 玻璃推拉门的**展示开度**（0 = 两扇对齐合拢，1 = 活动扇完全叠到固定扇上）。 */
const SLIDING_DOOR_DISPLAY_OPEN_RATIO = 0.8

export function slidingDoorPanelCenters(
  doorWidth: any,
  slideDirection = -1,
  openRatio = SLIDING_DOOR_DISPLAY_OPEN_RATIO,
) {
  const fixedPanelCenter = (slideDirection >= 0 ? 1 : -1) * doorWidth * 0.23,
    movingPanelCenter = -fixedPanelCenter
  return {
    fixed: fixedPanelCenter,
    moving: movingPanelCenter + (fixedPanelCenter - movingPanelCenter) * clamp(openRatio, 0, 1),
  }
}
export function wallIntersections(walls: any) {
  const intersectionPoints: any = []
  for (let firstWallIndex = 0; firstWallIndex < walls.length; firstWallIndex += 1)
    for (let secondWallIndex = firstWallIndex + 1; secondWallIndex < walls.length; secondWallIndex += 1) {
      if (isArcWall(walls[firstWallIndex]) || isArcWall(walls[secondWallIndex])) {
        for (const hit of intersectWallArc(walls[firstWallIndex], walls[secondWallIndex]))
          intersectionPoints.some((existingPoint: any) => distance(existingPoint, hit) <= 1e-7) ||
            intersectionPoints.push(hit)
        continue
      }
      const wallIntersectionPoint = segmentIntersection(
        walls[firstWallIndex].start,
        walls[firstWallIndex].end,
        walls[secondWallIndex].start,
        walls[secondWallIndex].end,
      )
      !wallIntersectionPoint ||
        intersectionPoints.some((existingPoint: any) => distance(existingPoint, wallIntersectionPoint) <= 1e-7) ||
        intersectionPoints.push(wallIntersectionPoint)
    }
  return intersectionPoints
}
export function splitWallSegments(wallSegments: any, minSplitGap = 0.000001) {
  const splitGap = Math.max(Number(minSplitGap) || 0, 1e-7),
    wallSplitParams = wallSegments.map(() => [0, 1])
  for (let wallIndex = 0; wallIndex < wallSegments.length; wallIndex += 1)
    for (let otherWallIndex = wallIndex + 1; otherWallIndex < wallSegments.length; otherWallIndex += 1) {
      const currentWall = wallSegments[wallIndex],
        otherWall = wallSegments[otherWallIndex]
      if (isArcWall(currentWall) || isArcWall(otherWall)) {
        for (const hit of intersectWallArc(currentWall, otherWall))
          for (const splitIndex of [wallIndex, otherWallIndex]) {
            const { t } = projectWall(hit, wallSegments[splitIndex])
            t > splitGap && t < 1 - splitGap && wallSplitParams[splitIndex].push(t)
          }
        continue
      }
      const wallCrossingPoint = segmentIntersection(currentWall.start, currentWall.end, otherWall.start, otherWall.end)
      if (!wallCrossingPoint) continue
      const currentProjection = projectPointToSegment(wallCrossingPoint, currentWall.start, currentWall.end),
        otherProjection = projectPointToSegment(wallCrossingPoint, otherWall.start, otherWall.end)
      currentProjection.t > splitGap &&
        currentProjection.t < 1 - splitGap &&
        wallSplitParams[wallIndex].push(currentProjection.t)
      otherProjection.t > splitGap &&
        otherProjection.t < 1 - splitGap &&
        wallSplitParams[otherWallIndex].push(otherProjection.t)
    }
  const wallSegmentPieces: any = []
  return (
    wallSegments.forEach((wallItem: any, sourceWallIndex: any) => {
      const wallDeltaX = wallItem.end.x - wallItem.start.x,
        wallDeltaY = wallItem.end.y - wallItem.start.y,
        sortedSplitParams = [...wallSplitParams[sourceWallIndex]]
          .sort((leftParam, rightParam) => leftParam - rightParam)
          .filter(
            (splitParam, paramIndex, paramList) =>
              paramIndex === 0 || splitParam - paramList[paramIndex - 1] > splitGap,
          )
      for (let splitIndex = 0; splitIndex < sortedSplitParams.length - 1; splitIndex += 1) {
        const startT = sortedSplitParams[splitIndex],
          endT = sortedSplitParams[splitIndex + 1]
        endT - startT <= splitGap ||
          (isArcWall(wallItem)
            ? wallSegmentPieces.push({
                sourceWall: wallItem,
                sourceIndex: sourceWallIndex,
                pieceIndex: splitIndex,
                pieceCount: sortedSplitParams.length - 1,
                startT: startT,
                endT: endT,
                ...arcSlice(wallArcMetrics(wallItem), startT, endT),
              })
            : wallSegmentPieces.push({
                sourceWall: wallItem,
                sourceIndex: sourceWallIndex,
                pieceIndex: splitIndex,
                pieceCount: sortedSplitParams.length - 1,
                startT: startT,
                endT: endT,
                start: {
                  x: wallItem.start.x + wallDeltaX * startT,
                  y: wallItem.start.y + wallDeltaY * startT,
                },
                end: {
                  x: wallItem.start.x + wallDeltaX * endT,
                  y: wallItem.start.y + wallDeltaY * endT,
                },
              }))
      }
    }),
    wallSegmentPieces
  )
}
export function uncoveredCollinearWallSegments(wallSegment: any, coveredSegments: any, collinearTolerance = 0.001) {
  if (!wallSegment?.start || !wallSegment?.end) return []
  const toleranceValue = Math.max(Number(collinearTolerance) || 0, 1e-7),
    wallVectorX = wallSegment.end.x - wallSegment.start.x,
    wallVectorY = wallSegment.end.y - wallSegment.start.y,
    arcMetrics = isArcWall(wallSegment) ? wallArcMetrics(wallSegment) : null,
    wallLength = arcMetrics ? arcMetrics.length : Math.hypot(wallVectorX, wallVectorY)
  if (wallLength <= toleranceValue) return []
  const wallUnitVector = {
      x: wallVectorX / (Math.hypot(wallVectorX, wallVectorY) || 1),
      y: wallVectorY / (Math.hypot(wallVectorX, wallVectorY) || 1),
    },
    normalizedTolerance = toleranceValue / wallLength,
    coveredRanges: any[] = []
  for (const coveredSegment of coveredSegments || []) {
    if (!coveredSegment?.start || !coveredSegment?.end || coveredSegment.id === wallSegment.id) continue
    if (arcMetrics || isArcWall(coveredSegment)) {
      if (!arcMetrics || !isArcWall(coveredSegment) || !sameCircle(arcMetrics, wallArcMetrics(coveredSegment), 1e-7))
        continue
      const overlap = intersectWallArc(wallSegment, coveredSegment)
        .map((hit) => projectWallArc(hit, arcMetrics).t)
        .sort((left, right) => left - right)
      overlap.length >= 2 &&
        overlap.at(-1)! - overlap[0] > normalizedTolerance &&
        coveredRanges.push([overlap[0], overlap.at(-1)])
      continue
    }
    const coveredDeltaX = coveredSegment.end.x - coveredSegment.start.x,
      coveredDeltaY = coveredSegment.end.y - coveredSegment.start.y,
      coveredLength = Math.hypot(coveredDeltaX, coveredDeltaY)
    if (
      coveredLength <= toleranceValue ||
      Math.abs(
        (wallUnitVector.x * coveredDeltaY) / coveredLength - (wallUnitVector.y * coveredDeltaX) / coveredLength,
      ) > normalizedTolerance
    )
      continue
    const coveredStartVector = {
        x: coveredSegment.start.x - wallSegment.start.x,
        y: coveredSegment.start.y - wallSegment.start.y,
      },
      coveredEndVector = {
        x: coveredSegment.end.x - wallSegment.start.x,
        y: coveredSegment.end.y - wallSegment.start.y,
      },
      startOffsetCross = Math.abs(coveredStartVector.x * wallUnitVector.y - coveredStartVector.y * wallUnitVector.x),
      endOffsetCross = Math.abs(coveredEndVector.x * wallUnitVector.y - coveredEndVector.y * wallUnitVector.x)
    if (Math.max(startOffsetCross, endOffsetCross) > toleranceValue) continue
    const startProjection =
        (coveredStartVector.x * wallUnitVector.x + coveredStartVector.y * wallUnitVector.y) / wallLength,
      endProjection = (coveredEndVector.x * wallUnitVector.x + coveredEndVector.y * wallUnitVector.y) / wallLength,
      rangeStart = clamp(Math.min(startProjection, endProjection), 0, 1),
      rangeEnd = clamp(Math.max(startProjection, endProjection), 0, 1)
    rangeEnd - rangeStart > normalizedTolerance && coveredRanges.push([rangeStart, rangeEnd])
  }
  if (!coveredRanges.length)
    return [
      arcMetrics
        ? arcSlice(arcMetrics, 0, 1)
        : {
            start: {
              ...wallSegment.start,
            },
            end: {
              ...wallSegment.end,
            },
          },
    ]
  coveredRanges.sort((leftRange, rightRange) => leftRange[0] - rightRange[0])
  const mergedRanges: any = []
  for (const rangeEntry of coveredRanges) {
    const lastMergedRange = mergedRanges.at(-1)
    lastMergedRange && rangeEntry[0] <= lastMergedRange[1] + normalizedTolerance
      ? (lastMergedRange[1] = Math.max(lastMergedRange[1], rangeEntry[1]))
      : mergedRanges.push([...rangeEntry])
  }
  const gapRanges: any[] = []
  let gapStart = 0
  for (const [mergedStart, mergedEnd] of mergedRanges) {
    mergedStart - gapStart > normalizedTolerance && gapRanges.push([gapStart, mergedStart])
    gapStart = Math.max(gapStart, mergedEnd)
  }
  return (
    1 - gapStart > normalizedTolerance && gapRanges.push([gapStart, 1]),
    gapRanges.map(([gapStartT, gapEndT]) =>
      arcMetrics
        ? arcSlice(arcMetrics, gapStartT, gapEndT)
        : {
            start: {
              x: wallSegment.start.x + wallVectorX * gapStartT,
              y: wallSegment.start.y + wallVectorY * gapStartT,
            },
            end: {
              x: wallSegment.start.x + wallVectorX * gapEndT,
              y: wallSegment.start.y + wallVectorY * gapEndT,
            },
          },
    )
  )
}
export function canonicalPolygonKey(points: any, precision = 5) {
  if (!Array.isArray(points) || !points.length) return ''
  const precisionDigits = clamp(Math.round(Number(precision) || 0), 0, 12),
    normalizedPoints = points.map((polygonPoint) => {
      const normalizedX =
          Math.abs(Number(polygonPoint?.x) || 0) < 10 ** -precisionDigits / 2 ? 0 : Number(polygonPoint?.x) || 0,
        normalizedY =
          Math.abs(Number(polygonPoint?.y) || 0) < 10 ** -precisionDigits / 2 ? 0 : Number(polygonPoint?.y) || 0
      return normalizedX.toFixed(precisionDigits) + ',' + normalizedY.toFixed(precisionDigits)
    }),
    rotationKeys: any[] = []
  for (const pointSequence of [normalizedPoints, [...normalizedPoints].reverse()])
    for (let rotationOffset = 0; rotationOffset < pointSequence.length; rotationOffset += 1)
      rotationKeys.push([...pointSequence.slice(rotationOffset), ...pointSequence.slice(0, rotationOffset)].join(';'))
  return rotationKeys.sort()[0]
}
function findSharedCorner(cornerMapA: any, cornerMapB: any, matchTolerance: any) {
  const matchedPairs = [
    {
      firstKey: 'start',
      secondKey: 'start',
    },
    {
      firstKey: 'start',
      secondKey: 'end',
    },
    {
      firstKey: 'end',
      secondKey: 'start',
    },
    {
      firstKey: 'end',
      secondKey: 'end',
    },
  ].filter(
    ({ firstKey: firstKey, secondKey: secondKey }) =>
      distance(cornerMapA[firstKey], cornerMapB[secondKey]) <= matchTolerance,
  )
  if (matchedPairs.length !== 1) return null
  const matchedPair = matchedPairs[0]
  return {
    point: {
      x: (cornerMapA[matchedPair.firstKey].x + cornerMapB[matchedPair.secondKey].x) / 2,
      y: (cornerMapA[matchedPair.firstKey].y + cornerMapB[matchedPair.secondKey].y) / 2,
    },
    firstKey: matchedPair.firstKey,
    secondKey: matchedPair.secondKey,
    firstOuter: cornerMapA[matchedPair.firstKey === 'start' ? 'end' : 'start'],
    secondOuter: cornerMapB[matchedPair.secondKey === 'start' ? 'end' : 'start'],
  }
}
function isSameWallAppearance(wallAppearanceA: any, wallAppearanceB: any, appearanceTolerance: any) {
  const opacityA =
      wallAppearanceA.opacity === null || wallAppearanceA.opacity === undefined
        ? null
        : Number(wallAppearanceA.opacity),
    opacityB =
      wallAppearanceB.opacity === null || wallAppearanceB.opacity === undefined
        ? null
        : Number(wallAppearanceB.opacity),
    isMatchingProfile =
      opacityA === null || opacityB === null
        ? opacityA === opacityB
        : Math.abs(opacityA - opacityB) <= appearanceTolerance
  return (
    Math.abs((Number(wallAppearanceA.height) || 0) - (Number(wallAppearanceB.height) || 0)) <= appearanceTolerance &&
    Math.abs((Number(wallAppearanceA.thickness) || 0) - (Number(wallAppearanceB.thickness) || 0)) <=
      appearanceTolerance &&
    isMatchingProfile &&
    (wallAppearanceA.allowOpenEnd === true) == (wallAppearanceB.allowOpenEnd === true)
  )
}
function countNearbyWallEndpoints(wallList: any, queryPoint: any, proximityTolerance: any) {
  return wallList.reduce(
    (matchCount: any, wallEntry: any) =>
      matchCount +
      (distance(wallEntry.wall.start, queryPoint) <= proximityTolerance ? 1 : 0) +
      (distance(wallEntry.wall.end, queryPoint) <= proximityTolerance ? 1 : 0),
    0,
  )
}
function isCornerAngleValid(corner: any, cornerTolerance: any) {
  const firstOuterVector = pointDelta(corner.firstOuter, corner.point),
    secondOuterVector = pointDelta(corner.secondOuter, corner.point),
    firstOuterLength = Math.hypot(firstOuterVector.x, firstOuterVector.y),
    secondOuterLength = Math.hypot(secondOuterVector.x, secondOuterVector.y)
  if (firstOuterLength <= cornerTolerance || secondOuterLength <= cornerTolerance) return false
  const outerCrossMagnitude = Math.abs(cross2d(firstOuterVector, secondOuterVector))
  return (
    firstOuterVector.x * secondOuterVector.x + firstOuterVector.y * secondOuterVector.y < 0 &&
    outerCrossMagnitude <= cornerTolerance * Math.max(firstOuterLength, secondOuterLength, 1)
  )
}
export function mergeCollinearWallSegments(wallEntries: any, mergeTolerance = 0.000001) {
  const mergeGap = Math.max(Number(mergeTolerance) || 0, 1e-7),
    filteredWalls = (wallEntries || [])
      .filter(
        (wallCandidate: any) =>
          wallCandidate?.start && wallCandidate?.end && distance(wallCandidate.start, wallCandidate.end) > mergeGap,
      )
      .map((normalizedWall: any) => ({
        wall: {
          ...normalizedWall,
          start: {
            ...normalizedWall.start,
          },
          end: {
            ...normalizedWall.end,
          },
        },
        sourceIds: new Set([normalizedWall.id]),
      }))
  let hasMerged = true
  for (; hasMerged; ) {
    hasMerged = false
    for (let firstIndex = 0; firstIndex < filteredWalls.length && !hasMerged; firstIndex += 1)
      for (let secondIndex = firstIndex + 1; secondIndex < filteredWalls.length; secondIndex += 1) {
        const firstEntry = filteredWalls[firstIndex],
          secondEntry = filteredWalls[secondIndex]
        if (isArcWall(firstEntry.wall) || isArcWall(secondEntry.wall)) continue
        if (!isSameWallAppearance(firstEntry.wall, secondEntry.wall, mergeGap)) continue
        const sharedCorner = findSharedCorner(firstEntry.wall, secondEntry.wall, mergeGap)
        if (
          !sharedCorner ||
          countNearbyWallEndpoints(filteredWalls, sharedCorner.point, mergeGap) !== 2 ||
          !isCornerAngleValid(sharedCorner, mergeGap)
        )
          continue
        const mergedWall = {
          ...firstEntry.wall,
          start:
            sharedCorner.firstKey === 'end'
              ? {
                  ...sharedCorner.firstOuter,
                }
              : {
                  ...sharedCorner.secondOuter,
                },
          end:
            sharedCorner.firstKey === 'end'
              ? {
                  ...sharedCorner.secondOuter,
                }
              : {
                  ...sharedCorner.firstOuter,
                },
        }
        filteredWalls[firstIndex] = {
          wall: mergedWall,
          sourceIds: new Set([...firstEntry.sourceIds, ...secondEntry.sourceIds]),
        }
        filteredWalls.splice(secondIndex, 1)
        hasMerged = true
        break
      }
  }
  const wallIdBySourceId = new Map()
  for (const mergedWallEntry of filteredWalls)
    for (const sourceId of mergedWallEntry.sourceIds) wallIdBySourceId.set(sourceId, mergedWallEntry.wall.id)
  return {
    walls: filteredWalls.map((entry: any) => entry.wall),
    wallIdMap: wallIdBySourceId,
  }
}
export function remapWallAttachment(attachment: any, sourceWall: any, targetWall: any) {
  if (!attachment || !sourceWall || !targetWall) return attachment
  const attachmentT = clamp(Number(attachment.t) || 0, 0, 1),
    remappedPoint = isArcWall(sourceWall)
      ? wallArcFrame(wallArcMetrics(sourceWall), attachmentT).point
      : lerpPoint(sourceWall.start, sourceWall.end, attachmentT)
  return {
    ...attachment,
    wallId: targetWall.id,
    t: clamp(projectWall(remappedPoint, targetWall).t, 0, 1),
  }
}
function findClosestAnchor(probePoint: any, anchorCandidates: any, maxAnchorDistance: any) {
  let bestAnchor: any = null
  for (const anchorCandidate of anchorCandidates) {
    const anchorDistance = distance(probePoint, anchorCandidate.point)
    anchorDistance > maxAnchorDistance ||
      (bestAnchor && anchorDistance >= bestAnchor.distance) ||
      (bestAnchor = {
        ...anchorCandidate,
        distance: anchorDistance,
      })
  }
  return bestAnchor
}
export function axisLockedPoint(inputPoint: any, lockedReferencePoint: any) {
  const axisDeltaX = inputPoint.x - lockedReferencePoint.x,
    axisDeltaY = inputPoint.y - lockedReferencePoint.y
  return Math.abs(axisDeltaX) > Math.abs(axisDeltaY)
    ? {
        point: {
          x: inputPoint.x,
          y: lockedReferencePoint.y,
        },
        axis: 'horizontal',
        label: '水平轴',
      }
    : {
        point: {
          x: lockedReferencePoint.x,
          y: inputPoint.y,
        },
        axis: 'vertical',
        label: '垂直轴',
      }
}
function findNearestSegmentHit(
  originProbePoint: any,
  axisAnchorPoint: any,
  segmentCandidates: any,
  maxHitDistance: any,
  lockAxis: any,
) {
  let bestHit: any = null
  for (const segmentCandidate of segmentCandidates) {
    const axisKey = lockAxis === 'vertical' ? 'x' : 'y',
      crossAxisKey = lockAxis === 'vertical' ? 'y' : 'x',
      segmentSpan = segmentCandidate.end[axisKey] - segmentCandidate.start[axisKey]
    if (isArcWall(segmentCandidate) || Math.abs(segmentSpan) <= 1e-7) {
      if (!isArcWall(segmentCandidate) && Math.abs(segmentCandidate.start[axisKey] - axisAnchorPoint[axisKey]) > 1e-7)
        continue
      const projectionHit = projectWall(originProbePoint, segmentCandidate)
      if (projectionHit.distance > maxHitDistance || (bestHit && projectionHit.distance >= bestHit.distance)) continue
      bestHit = {
        point: {
          ...projectionHit.point,
          [axisKey]: axisAnchorPoint[axisKey],
        },
        kind: 'segment',
        targetId: segmentCandidate.id,
        label: (lockAxis === 'vertical' ? '垂直' : '水平') + ' · 墙线',
        distance: projectionHit.distance,
      }
      continue
    }
    const spanRatio = (axisAnchorPoint[axisKey] - segmentCandidate.start[axisKey]) / segmentSpan
    if (spanRatio < -1e-7 || spanRatio > 1 + 1e-7) continue
    const hitPoint = {
      ...axisAnchorPoint,
    }
    hitPoint[crossAxisKey] =
      segmentCandidate.start[crossAxisKey] +
      (segmentCandidate.end[crossAxisKey] - segmentCandidate.start[crossAxisKey]) * clamp(spanRatio, 0, 1)
    const hitDistance = distance(originProbePoint, hitPoint)
    hitDistance > maxHitDistance ||
      (bestHit && hitDistance >= bestHit.distance) ||
      (bestHit = {
        point: hitPoint,
        kind: 'segment',
        targetId: segmentCandidate.id,
        label: (lockAxis === 'vertical' ? '垂直' : '水平') + ' · 墙线',
        distance: hitDistance,
      })
  }
  return bestHit
}
function findAlignedSegmentHit(
  alignedProbePoint: any,
  alignmentAnchor: any,
  alignedSegmentCandidates: any,
  alignmentTolerance: any,
) {
  if (!alignmentAnchor || Math.abs(alignedProbePoint.x - alignmentAnchor.x) > alignmentTolerance) return null
  const verticalHit = findNearestSegmentHit(
    alignedProbePoint,
    alignmentAnchor,
    alignedSegmentCandidates,
    alignmentTolerance,
    'vertical',
  )
  return (
    verticalHit || {
      point: {
        x: alignmentAnchor.x,
        y: alignedProbePoint.y,
      },
      kind: 'axis',
      label: '垂直轴',
      distance: Math.abs(alignedProbePoint.x - alignmentAnchor.x),
    }
  )
}
function resolveWallAttachment(
  sourcePoint: any,
  anchorPoint: any,
  wallSegmentsForHit: any,
  endpointTolerance: any,
  precomputedIntersections = wallIntersections(wallSegmentsForHit),
  snapOptions: PointSnapOptions = {},
) {
  const axisLock = axisLockedPoint(sourcePoint, anchorPoint),
    axisCoordinateKey = axisLock.axis === 'vertical' ? 'x' : 'y',
    filterTolerance = Math.max(1e-7, endpointTolerance * 0.000001),
    axisLabel = axisLock.axis === 'vertical' ? '垂直' : '水平',
    endpointCandidates = [
      ...(snapOptions.snapEndpoints === false
        ? []
        : wallSegmentsForHit.flatMap((sourceWallSegment: any) => [
            {
              point: sourceWallSegment.start,
              kind: 'endpoint',
              targetId: sourceWallSegment.id,
              label: axisLabel + ' · 端点',
            },
            {
              point: sourceWallSegment.end,
              kind: 'endpoint',
              targetId: sourceWallSegment.id,
              label: axisLabel + ' · 端点',
            },
          ])),
      ...(snapOptions.snapIntersections === false
        ? []
        : precomputedIntersections.map((intersectionPoint: any) => ({
            point: intersectionPoint,
            kind: 'intersection',
            label: axisLabel + ' · 交点',
          }))),
    ].filter(
      (endpointCandidate) =>
        Math.abs(endpointCandidate.point[axisCoordinateKey] - anchorPoint[axisCoordinateKey]) <= filterTolerance,
    ),
    snappedEndpoint = findClosestAnchor(sourcePoint, endpointCandidates, endpointTolerance)
  if (snappedEndpoint) return snappedEndpoint
  if (snapOptions.snapSegments !== false) {
    const snappedHit = findNearestSegmentHit(
      sourcePoint,
      anchorPoint,
      wallSegmentsForHit,
      endpointTolerance,
      axisLock.axis,
    )
    if (snappedHit) return snappedHit
  }
  return {
    ...axisLock,
    kind: 'axis',
    distance: distance(sourcePoint, axisLock.point),
  }
}
export function snapPoint(rawPoint: any, targetWalls: any, pointSnapOptions: PointSnapOptions = {}) {
  const snapOptions: PointSnapOptions = pointSnapOptions || {},
    zoomScale = Math.max(Number(snapOptions.zoom) || 1, 1e-7),
    worldTolerance = (Number(snapOptions.screenTolerance) || 12) / zoomScale,
    providedIntersections = Array.isArray(snapOptions.intersections) ? snapOptions.intersections : null
  if (snapOptions.forceOrthogonalAxis === true && snapOptions.anchor) {
    const resolvedIntersections =
      snapOptions.snapIntersections === false ? [] : providedIntersections || wallIntersections(targetWalls)
    return resolveWallAttachment(
      rawPoint,
      snapOptions.anchor,
      targetWalls,
      worldTolerance,
      resolvedIntersections,
      snapOptions,
    )
  }
  const endpointEntries: any[] = []
  if (snapOptions.snapEndpoints !== false) {
    for (const targetWallItem of targetWalls)
      endpointEntries.push(
        {
          point: targetWallItem.start,
          kind: 'endpoint',
          targetId: targetWallItem.id,
          label: '端点',
        },
        {
          point: targetWallItem.end,
          kind: 'endpoint',
          targetId: targetWallItem.id,
          label: '端点',
        },
      )
  }
  const snappedEndpointHit = findClosestAnchor(rawPoint, endpointEntries, worldTolerance)
  if (snappedEndpointHit) return snappedEndpointHit
  if (snapOptions.snapIntersections !== false) {
    const closestAnchorHit = findClosestAnchor(
      rawPoint,
      (providedIntersections || wallIntersections(targetWalls)).map((intersectionEndpoint: any) => ({
        point: intersectionEndpoint,
        kind: 'intersection',
        label: '交点',
      })),
      worldTolerance,
    )
    if (closestAnchorHit) return closestAnchorHit
  }
  if (snapOptions.preferVerticalAxis === true && snapOptions.snapOrthogonal !== false && snapOptions.anchor) {
    const alignedSegmentHit = findAlignedSegmentHit(rawPoint, snapOptions.anchor, targetWalls, worldTolerance)
    if (alignedSegmentHit) return alignedSegmentHit
  }
  if (snapOptions.snapSegments !== false) {
    const bestTargetWallHit = targetWalls
      .map((targetWallEntry: any) => {
        const segmentProjection = projectWall(rawPoint, targetWallEntry)
        return {
          point: segmentProjection.point,
          kind: 'segment',
          targetId: targetWallEntry.id,
          label: '墙线',
          distance: segmentProjection.distance,
        }
      })
      .filter((projectionEntry: any) => projectionEntry.distance <= worldTolerance)
      .sort((leftProjection: any, rightProjection: any) => leftProjection.distance - rightProjection.distance)[0]
    if (bestTargetWallHit) return bestTargetWallHit
  }
  if (snapOptions.snapAngles !== false && snapOptions.anchor) {
    const anchorOffsetX = rawPoint.x - snapOptions.anchor.x,
      anchorOffsetY = rawPoint.y - snapOptions.anchor.y,
      anchorOffsetLength = Math.hypot(anchorOffsetX, anchorOffsetY)
    if (anchorOffsetLength > 1e-7) {
      const snapAngleStepRadians = ((Number(snapOptions.angleStepDegrees) || 15) * Math.PI) / 180,
        rawAnchorAngle = Math.atan2(anchorOffsetY, anchorOffsetX),
        snappedAnchorAngle = Math.round(rawAnchorAngle / snapAngleStepRadians) * snapAngleStepRadians,
        rotatedAnchorPoint = {
          x: snapOptions.anchor.x + Math.cos(snappedAnchorAngle) * anchorOffsetLength,
          y: snapOptions.anchor.y + Math.sin(snappedAnchorAngle) * anchorOffsetLength,
        },
        rotatedAnchorDistance = distance(rawPoint, rotatedAnchorPoint)
      if (rotatedAnchorDistance <= worldTolerance) {
        const rotatedAngleDegrees = ((snappedAnchorAngle * 180) / Math.PI + 360) % 360
        return {
          point: rotatedAnchorPoint,
          kind: 'angle',
          label: Math.round(rotatedAngleDegrees) + '°',
          distance: rotatedAnchorDistance,
        }
      }
    }
  }
  const gridStep = Number(snapOptions.gridSize) || 0
  if (snapOptions.snapGrid !== false && gridStep > 1e-7) {
    const gridSnappedPoint = {
        x: Math.round(rawPoint.x / gridStep) * gridStep,
        y: Math.round(rawPoint.y / gridStep) * gridStep,
      },
      gridSnappedDistance = distance(rawPoint, gridSnappedPoint)
    if (gridSnappedDistance <= worldTolerance)
      return {
        point: gridSnappedPoint,
        kind: 'grid',
        label: '网格',
        distance: gridSnappedDistance,
      }
  }
  return {
    point: {
      ...rawPoint,
    },
    kind: null as any,
    label: '',
    distance: 0,
  }
}
export function projectWall(wallQueryPoint: any, wall: any) {
  return isArcWall(wall)
    ? projectWallArc(wallQueryPoint, wallArcMetrics(wall))
    : projectPointToSegment(wallQueryPoint, wall.start, wall.end)
}
export function nearestWall(wallQueryPoint: any, wallCandidates: any, distanceLimit = Infinity) {
  let nearestWallResult: any = null
  for (const candidateWall of wallCandidates) {
    const wallProjection = projectWall(wallQueryPoint, candidateWall)
    wallProjection.distance > distanceLimit ||
      (nearestWallResult && wallProjection.distance >= nearestWallResult.distance) ||
      (nearestWallResult = {
        wall: candidateWall,
        ...wallProjection,
      })
  }
  return nearestWallResult
}
export function wallLengthMeters(measuredWall: any, sceneUnitScale: any) {
  return (
    (isArcWall(measuredWall) ? wallArcMetrics(measuredWall).length : distance(measuredWall.start, measuredWall.end)) /
    Math.max(Number(sceneUnitScale) || 1, 1e-7)
  )
}
export function clampWindowT(windowWall: any, windowOpening: any, openingUnitScale: any) {
  const measuredWallLength = wallLengthMeters(windowWall, openingUnitScale)
  if (measuredWallLength <= 1e-7) return 0.5
  const marginT = Math.min(Math.max(Number(windowOpening.width) || 0, 0) / 2, measuredWallLength / 2)
  return clamp(Number(windowOpening.t) || 0, marginT / measuredWallLength, 1 - marginT / measuredWallLength)
}
export function doorLeafRotation(doorLeaf: any, swingRadians = Math.PI / 2) {
  return -(doorLeaf?.swing === -1 ? -1 : 1) * swingRadians
}

const CORNER_OPENING_GAP_TOLERANCE = 0.005,
  CORNER_ENDPOINT_TOLERANCE = 0.001

export interface CornerWallOpeningCut {
  wallId: string
  width: number
  t: number
  sill: number
  height: number
}

/** 转角洞口补切（`cornerWallOpeningCuts`）。与上游 `mt` / `cn` 一致：只配正交墙对、两端同一节点、且该节点不能是其它墙的端点。 */
export function cornerWallOpeningCuts(scene: any, pixelsPerMeter: number): Map<string, CornerWallOpeningCut[]> {
  const windows = scene?.windows || [],
    railings = scene?.railings || []
  if (windows.length + railings.length < 2) return new Map()
  const walls = scene?.walls || [],
    wallById = new Map<string, any>(walls.map((wall: any) => [wall.id, wall])),
    endpointCandidates: Array<{
      key: string
      wall: any
      end: 'start' | 'end'
      gap: number
      length: number
      angle: number
      bottom: number
      top: number
    }> = []
  for (const openingCollectionKey of ['windows', 'railings'] as const)
    for (const openingEntry of scene?.[openingCollectionKey] || []) {
      const openingWall = wallById.get(openingEntry?.wallId)
      if (!openingWall) continue
      const wallLength = wallLengthMeters(openingWall, pixelsPerMeter)
      if (!(wallLength > 1e-7)) continue
      const openingWidth = Math.min(Number(openingEntry.width) || 0, wallLength)
      if (!(openingWidth > 0)) continue
      const openingCenter = clampWindowT(openingWall, openingEntry, pixelsPerMeter) * wallLength,
        openingAngle = Math.atan2(openingWall.end.y - openingWall.start.y, openingWall.end.x - openingWall.start.x),
        openingWallHeight = Number(openingWall.height) || Number(scene?.settings?.wallHeight) || 2.8,
        openingBottom = openingCollectionKey === 'windows' ? Math.max(0, Number(openingEntry.sill) || 0) : 0,
        openingTop =
          openingCollectionKey === 'windows'
            ? Math.min(openingWallHeight, openingBottom + (Number(openingEntry.height) || 0))
            : openingWallHeight
      if (!(openingTop > openingBottom)) continue
      for (const openingEnd of ['start', 'end'] as const) {
        const cornerGap = Math.max(
          0,
          (openingEnd === 'start' ? openingCenter : wallLength - openingCenter) - openingWidth / 2,
        )
        cornerGap <= CORNER_OPENING_GAP_TOLERANCE &&
          endpointCandidates.push({
            key: `${openingCollectionKey}:${openingEntry.id}`,
            wall: openingWall,
            end: openingEnd,
            gap: cornerGap,
            length: wallLength,
            angle: openingAngle,
            bottom: openingBottom,
            top: openingTop,
          })
      }
    }
  if (endpointCandidates.length < 2) return new Map()
  const samePlanPoint = (firstPoint: any, secondPoint: any) =>
      Math.hypot(firstPoint.x - secondPoint.x, firstPoint.y - secondPoint.y) <= CORNER_ENDPOINT_TOLERANCE,
    cornerPairs: Array<{
      a: (typeof endpointCandidates)[number]
      b: (typeof endpointCandidates)[number]
      bottom: number
      top: number
    }> = []
  for (let firstIndex = 0; firstIndex < endpointCandidates.length; firstIndex += 1)
    for (let secondIndex = firstIndex + 1; secondIndex < endpointCandidates.length; secondIndex += 1) {
      const firstCandidate = endpointCandidates[firstIndex]!,
        secondCandidate = endpointCandidates[secondIndex]!,
        cornerPoint = firstCandidate.wall[firstCandidate.end]
      if (
        firstCandidate.wall === secondCandidate.wall ||
        !samePlanPoint(cornerPoint, secondCandidate.wall[secondCandidate.end]) ||
        Math.abs(Math.sin(firstCandidate.angle - secondCandidate.angle)) < 0.5 - 1e-8 ||
        walls.some(
          (otherWall: any) =>
            otherWall !== firstCandidate.wall &&
            otherWall !== secondCandidate.wall &&
            (samePlanPoint(cornerPoint, otherWall.start) || samePlanPoint(cornerPoint, otherWall.end)),
        )
      )
        continue
      const sharedBottom = Math.max(firstCandidate.bottom, secondCandidate.bottom),
        sharedTop = Math.min(firstCandidate.top, secondCandidate.top)
      sharedTop > sharedBottom + 1e-7 &&
        cornerPairs.push({ a: firstCandidate, b: secondCandidate, bottom: sharedBottom, top: sharedTop })
    }
  const cutsByWall = new Map<string, CornerWallOpeningCut[]>()
  for (const { a: firstCandidate, b: secondCandidate, bottom, top } of cornerPairs)
    for (const cutCandidate of [firstCandidate, secondCandidate]) {
      if (cutCandidate.gap <= 1e-7) continue
      const cutWallId = cutCandidate.wall.id,
        cutOffsetT = cutCandidate.gap / (2 * cutCandidate.length)
      cutsByWall.has(cutWallId) || cutsByWall.set(cutWallId, [])
      cutsByWall.get(cutWallId)!.push({
        wallId: cutWallId,
        width: cutCandidate.gap,
        t: cutCandidate.end === 'start' ? cutOffsetT : 1 - cutOffsetT,
        sill: bottom,
        height: top - bottom,
      })
    }
  return cutsByWall
}

/** 门扇几何规格（`geometry.js#doorLeafSpec`）：门框宽、门扇长/枢轴、是否双开、默认开角和厚度。高差校验里的门扇扫掠碰撞直接复用这套尺寸，避免和门模型画出两套门。 */
export function doorLeafSpec(doorLeaf: any, doorWidth: number) {
  const doorType = doorLeaf?.doorType || 'solid'
  const frame = 0.065
  const isDouble = doorType === 'double'
  const length = isDouble
    ? Math.max((doorWidth - frame) / 2 - 0.003, 0.25)
    : Math.max(doorWidth - frame - 0.006, doorType === 'entry' ? 0.4 : 0.2)
  const pivot = isDouble ? (doorWidth - frame) / 2 : length / 2
  return {
    frame,
    length,
    pivot,
    double: isDouble,
    angle: doorLeafRotation(doorLeaf, Math.PI * 0.42),
    thickness: doorType === 'entry' ? 0.065 : doorType === 'glass' ? 0.045 : 0.04,
  }
}

/** 门的展示开度（0–100）。显式值优先；否则玻璃推拉门常开 200/3，入户/卷帘/仅门框常闭，其余全开。 */
export function defaultDoorOpening(door: { defaultOpening?: number; doorType?: string }, closedWhenUnbound = false) {
  if (Number.isFinite(door?.defaultOpening)) return clamp(door.defaultOpening as number, 0, 100)
  if (door?.doorType === 'sliding-glass') return closedWhenUnbound ? 0 : 200 / 3
  if (door?.doorType === 'entry' || door?.doorType === 'roller-shutter' || door?.doorType === 'frame-only') return 0
  return 100
}

/** 门扇的展示角：按开度比例收放；比例为 0 时明确落到关闭位（`0 * 角` 的 `-0` 归零）。 */
export function doorDisplayRotation(rotation: number, openRatio: number) {
  return rotation * openRatio || 0
}
export function wallJoinExtensions(joinWalls: any, endpointEpsilon = 0.001, maxExtensionRatio = 4) {
  const endpointEpsilonValue = Math.max(Number(endpointEpsilon) || 0, 1e-7),
    extensionRatio = Math.max(Number(maxExtensionRatio) || 0, 1),
    endpointsByWallId = Object.fromEntries(
      (joinWalls || []).map((joinWall: any) => [
        joinWall.id,
        {
          start: 0,
          end: 0,
        },
      ]),
    ),
    junctionGroups: any = [],
    junctionAt = (junctionPoint: any) => {
      let existingJunction = junctionGroups.find(
        (candidateJunction: any) => distance(candidateJunction.point, junctionPoint) <= endpointEpsilonValue,
      )
      return (
        existingJunction ||
          ((existingJunction = {
            point: {
              ...junctionPoint,
            },
            incidents: [] as any[],
          }),
          junctionGroups.push(existingJunction)),
        existingJunction
      )
    }
  for (const solidWall of joinWalls || []) {
    const solidWallDeltaX = solidWall.end.x - solidWall.start.x,
      solidWallDeltaY = solidWall.end.y - solidWall.start.y,
      solidWallSpan = Math.hypot(solidWallDeltaX, solidWallDeltaY)
    if (solidWallSpan <= endpointEpsilonValue) continue
    const halfThickness = Math.max(Number(solidWall.thickness) || 0, 0) / 2
    junctionAt(solidWall.start).incidents.push({
      wallId: solidWall.id,
      endpoint: 'start',
      x: solidWallDeltaX / solidWallSpan,
      y: solidWallDeltaY / solidWallSpan,
      halfThickness: halfThickness,
    })
    junctionAt(solidWall.end).incidents.push({
      wallId: solidWall.id,
      endpoint: 'end',
      x: -solidWallDeltaX / solidWallSpan,
      y: -solidWallDeltaY / solidWallSpan,
      halfThickness: halfThickness,
    })
  }
  const ANGLE_EPSILON = 0.0001
  for (const junctionGroup of junctionGroups) {
    if (junctionGroup.incidents.length < 2) continue
    const junctionIncidents = junctionGroup.incidents
      .map((incidentVector: any) => ({
        ...incidentVector,
        angle: Math.atan2(incidentVector.y, incidentVector.x),
      }))
      .sort((leftIncident: any, rightIncident: any) => leftIncident.angle - rightIncident.angle)
    for (let incidentIndex = 0; incidentIndex < junctionIncidents.length; incidentIndex += 1) {
      const currentIncident = junctionIncidents[incidentIndex],
        nextIncident = junctionIncidents[(incidentIndex + 1) % junctionIncidents.length],
        incidentAngleGap = (nextIncident.angle - currentIncident.angle + Math.PI * 2) % (Math.PI * 2)
      if (incidentAngleGap <= ANGLE_EPSILON || incidentAngleGap >= Math.PI - ANGLE_EPSILON) continue
      const gapSine = Math.sin(incidentAngleGap),
        gapCosine = Math.cos(incidentAngleGap)
      if (gapSine <= ANGLE_EPSILON) continue
      const joinOffsetBase =
          Math.max(currentIncident.halfThickness, nextIncident.halfThickness, 0.000001) * extensionRatio,
        startJoinOffset = clamp(
          (nextIncident.halfThickness + currentIncident.halfThickness * gapCosine) / gapSine,
          0,
          joinOffsetBase,
        ),
        endJoinOffset = clamp(
          (currentIncident.halfThickness + nextIncident.halfThickness * gapCosine) / gapSine,
          0,
          joinOffsetBase,
        )
      endpointsByWallId[currentIncident.wallId][currentIncident.endpoint] = Math.max(
        endpointsByWallId[currentIncident.wallId][currentIncident.endpoint],
        startJoinOffset,
      )
      endpointsByWallId[nextIncident.wallId][nextIncident.endpoint] = Math.max(
        endpointsByWallId[nextIncident.wallId][nextIncident.endpoint],
        endJoinOffset,
      )
    }
  }
  return endpointsByWallId
}
export function wallSolidPieces(solidTargetWall: any, wallSegmentList: any, wallUnitScale: any, wallHeight: any) {
  const targetWallLength = wallLengthMeters(solidTargetWall, wallUnitScale),
    wallHeightValue = Math.max(Number(wallHeight) || 0, 0)
  if (targetWallLength <= 1e-7 || wallHeightValue <= 1e-7) return []
  const filteredSegments = wallSegmentList
      .filter((segmentEntry: any) => segmentEntry.wallId === solidTargetWall.id)
      .map((opening: any) => {
        const openingWidth = clamp(Number(opening.width) || 0, 0, targetWallLength),
          openingCenter = clampWindowT(solidTargetWall, opening, wallUnitScale) * targetWallLength,
          openingBottom = clamp(Number(opening.sill) || 0, 0, wallHeightValue),
          openingTop = clamp(openingBottom + Math.max(Number(opening.height) || 0, 0), openingBottom, wallHeightValue)
        return {
          start: clamp(openingCenter - openingWidth / 2, 0, targetWallLength),
          end: clamp(openingCenter + openingWidth / 2, 0, targetWallLength),
          bottom: openingBottom,
          top: openingTop,
        }
      })
      .filter(
        (openingPiece: any) =>
          openingPiece.end - openingPiece.start > 1e-7 && openingPiece.top - openingPiece.bottom > 1e-7,
      ),
    splitPositions = [
      ...new Set([
        0,
        targetWallLength,
        ...filteredSegments.flatMap((solidSegment: any) => [solidSegment.start, solidSegment.end]),
      ]),
    ].sort((leftPosition, rightPosition) => leftPosition - rightPosition),
    solidPieces: any[] = []
  for (let positionIndex = 0; positionIndex < splitPositions.length - 1; positionIndex += 1) {
    const currentPosition = splitPositions[positionIndex],
      nextPosition = splitPositions[positionIndex + 1]
    if (nextPosition - currentPosition <= 1e-7) continue
    const positionMidpoint = (currentPosition + nextPosition) / 2,
      coveringSegments = filteredSegments
        .filter(
          (coveringSegment: any) =>
            positionMidpoint > coveringSegment.start - 1e-7 && positionMidpoint < coveringSegment.end + 1e-7,
        )
        .map((openingSpan: any) => [openingSpan.bottom, openingSpan.top])
        .sort((leftSpan: any, rightSpan: any) => leftSpan[0] - rightSpan[0])
    if (!coveringSegments.length) {
      solidPieces.push({
        start: currentPosition,
        end: nextPosition,
        bottom: 0,
        top: wallHeightValue,
      })
      continue
    }
    const mergedSpans: any = []
    for (const currentSpan of coveringSegments) {
      const lastSpan = mergedSpans.at(-1)
      lastSpan && currentSpan[0] <= lastSpan[1] + 1e-7
        ? (lastSpan[1] = Math.max(lastSpan[1], currentSpan[1]))
        : mergedSpans.push([...currentSpan])
    }
    let cursorBottom = 0
    for (const [spanStart, spanEnd] of mergedSpans) {
      spanStart - cursorBottom > 1e-7 &&
        solidPieces.push({
          start: currentPosition,
          end: nextPosition,
          bottom: cursorBottom,
          top: spanStart,
        })
      cursorBottom = Math.max(cursorBottom, spanEnd)
    }
    wallHeightValue - cursorBottom > 1e-7 &&
      solidPieces.push({
        start: currentPosition,
        end: nextPosition,
        bottom: cursorBottom,
        top: wallHeightValue,
      })
  }
  return solidPieces
}
/** 点吸附选项。 */
type PointSnapOptions = {
  /** 端点吸附，默认开。 */
  snapEndpoints?: boolean
  /** 交点吸附，默认开。 */
  snapIntersections?: boolean
  /** 投影到已有墙线上，默认开。 */
  snapSegments?: boolean
  /** 角度吸附，默认开（需要 anchor）。 */
  snapAngles?: boolean
  /** 栅格吸附，默认开（需要 gridSize）。 */
  snapGrid?: boolean
  /** 正交吸附，默认开。 */
  snapOrthogonal?: boolean
  /** 优先吸附到垂直轴。 */
  preferVerticalAxis?: boolean
  /** 强制走轴锁定 + 贴墙分支。 */
  forceOrthogonalAxis?: boolean
  /** 当前缩放，用于把 screenTolerance 换算成世界容差。 */
  zoom?: number
  /** 屏幕像素容差，默认 12px。 */
  screenTolerance?: number
  /** 角度吸附步长（度），默认 15。 */
  angleStepDegrees?: number
  /** 栅格尺寸（世界单位）。 */
  gridSize?: number
  /** 吸附锚点。 */
  anchor?: any
  /** 预计算好的墙线交点，避免重复求交。 */
  intersections?: any[] | null
}

/** 尺寸缩放限制（resizeRotatedItemFromCorner）。 */
type ResizeSizeLimits = {
  /** 最小边长，默认 0.1。 */
  minimumDimension?: number
  /** 最大边长，默认 8（与场景载荷对普通物件的收敛上限一致）。 */
  maximumDimension?: number
  /** 最小缩放比，默认 0。 */
  minimum?: number
  /** 最大缩放比，默认正无穷。 */
  maximum?: number
  /** 宽度吸附粒度（米）；0 / 缺省表示不吸附。 */
  widthStep?: number
  /** 深度吸附粒度（米）；0 / 缺省表示不吸附。 */
  depthStep?: number
}

/** resizeRotatedItemFromCorner 的结果矩形； */
type ResizedRectangle = {
  x: number
  y: number
  width: number
  depth: number
  height?: number
}

export function pointInRotatedRectangle(testPoint: any, rotatedRectangle: any, sizeScale: any) {
  const rotationRadians = (-(Number(rotatedRectangle.rotation) || 0) * Math.PI) / 180,
    localDeltaX = testPoint.x - rotatedRectangle.x,
    localDeltaY = testPoint.y - rotatedRectangle.y,
    rotatedX = localDeltaX * Math.cos(rotationRadians) - localDeltaY * Math.sin(rotationRadians),
    rotatedY = localDeltaX * Math.sin(rotationRadians) + localDeltaY * Math.cos(rotationRadians),
    halfWidth = (Math.max(Number(rotatedRectangle.width) || 0, 0) * sizeScale) / 2,
    halfDepth = (Math.max(Number(rotatedRectangle.depth) || 0, 0) * sizeScale) / 2
  return Math.abs(rotatedX) <= halfWidth && Math.abs(rotatedY) <= halfDepth
}
/** 鼠标拖动的位移（平面像素）。 */
export function planDragDelta(
  startPoint: { x: number; y: number },
  currentPoint: { x: number; y: number },
  lockAxis = false,
) {
  const dragDeltaX = roundPlanLength(Number(currentPoint?.x) - Number(startPoint?.x)),
    dragDeltaY = roundPlanLength(Number(currentPoint?.y) - Number(startPoint?.y))
  if (!lockAxis) return { x: dragDeltaX, y: dragDeltaY }
  return Math.abs(dragDeltaX) >= Math.abs(dragDeltaY) ? { x: dragDeltaX, y: 0 } : { x: 0, y: dragDeltaY }
}

/** 平面长度的浮点去尾巴精度：1e-6 像素（远细于一个像素，但足以洗掉 13.370000000000005）。 */
const PLAN_LENGTH_PRECISION = 1e6
function roundPlanLength(rawLength: number) {
  return Number.isFinite(rawLength)
    ? Math.round(rawLength * PLAN_LENGTH_PRECISION) / PLAN_LENGTH_PRECISION + 0
    : rawLength
}

/** 缩放结果的取值精度：1 微米。 */
const RESIZE_LENGTH_PRECISION = 1e6
function roundResizeLength(rawLength: number) {
  return Number.isFinite(rawLength)
    ? Math.round(rawLength * RESIZE_LENGTH_PRECISION) / RESIZE_LENGTH_PRECISION
    : rawLength
}

/** 由「相对锚点的半宽 / 半深」反算旋转后的中心点（角手柄与边手柄共用）。 */
function rotatedCenterFromSpan(
  anchorPosition: { x: number; y: number },
  halfWidthSpan: number,
  halfDepthSpan: number,
  rotationDegrees: number | undefined,
): { x: number; y: number } {
  const radians = ((Number(rotationDegrees) || 0) * Math.PI) / 180
  return {
    x: anchorPosition.x + halfWidthSpan * Math.cos(radians) - halfDepthSpan * Math.sin(radians),
    y: anchorPosition.y + halfWidthSpan * Math.sin(radians) + halfDepthSpan * Math.cos(radians),
  }
}

/** 边手柄缩放（`resizeItemFromEdge`）：只改拖的那一个方向，另一个维度保持。 */
interface PlanResizePoint {
  x: number
  y: number
}

/** 边手柄某一维度的取值：未拖的那一维保持原值。 */
function edgeResizeDimension(
  enabled: boolean,
  localDelta: number,
  referenceSpan: number,
  originalValue: number,
  minimum: number,
  maximum: number,
  step: number,
): number {
  if (!enabled) return Math.max(originalValue, minimum)
  return clamp(roundResizeLength(snapEditDelta(Math.abs(localDelta) / referenceSpan, step)), minimum, maximum)
}

/** 把「锚点 → 指针」换算到物件本地坐标（绕 Z 反向旋转）。 */
function edgeLocalDelta(
  rotationDegrees: number | undefined,
  anchorPosition: PlanResizePoint,
  targetPosition: PlanResizePoint,
): PlanResizePoint {
  const radians = (-Number(rotationDegrees || 0) * Math.PI) / 180
  const deltaX = targetPosition.x - anchorPosition.x
  const deltaY = targetPosition.y - anchorPosition.y
  return {
    x: deltaX * Math.cos(radians) - deltaY * Math.sin(radians),
    y: deltaX * Math.sin(radians) + deltaY * Math.cos(radians),
  }
}

/** 尺寸上下限（未配置时给与角手柄一致的默认值）。 */
function resizeBoundsOf(sizeLimits: ResizeSizeLimits): { minimum: number; maximum: number } {
  const minimum = Math.max(Number(sizeLimits.minimumDimension) || 0.1, 1e-7)
  return { minimum, maximum: Math.max(Number(sizeLimits.maximumDimension) || 8, minimum) }
}

export function resizeRotatedItemFromEdge(
  sourceRectangle: ResizedRectangle & { rotation?: number },
  directionVector: PlanResizePoint,
  anchorPosition: PlanResizePoint,
  targetPosition: PlanResizePoint,
  referenceDistance: number,
  sizeLimits: ResizeSizeLimits = {},
) {
  const referenceSpan = Math.max(Number(referenceDistance) || 0, 1e-7)
  const directionSignX = Math.sign(Number(directionVector?.x) || 0)
  const directionSignY = Math.sign(Number(directionVector?.y) || 0)
  const localDelta = edgeLocalDelta(sourceRectangle.rotation, anchorPosition, targetPosition)
  const { minimum: minimumDimension, maximum: maximumDimension } = resizeBoundsOf(sizeLimits)
  const scaledWidth = edgeResizeDimension(
    directionSignX !== 0,
    localDelta.x,
    referenceSpan,
    Number(sourceRectangle.width) || minimumDimension,
    minimumDimension,
    maximumDimension,
    Number(sizeLimits.widthStep) || 0,
  )
  const scaledDepth = edgeResizeDimension(
    directionSignY !== 0,
    localDelta.y,
    referenceSpan,
    Number(sourceRectangle.depth) || minimumDimension,
    minimumDimension,
    maximumDimension,
    Number(sizeLimits.depthStep) || 0,
  )
  const center = rotatedCenterFromSpan(
    anchorPosition,
    (directionSignX * scaledWidth * referenceSpan) / 2,
    (directionSignY * scaledDepth * referenceSpan) / 2,
    sourceRectangle.rotation,
  )
  return { ...center, width: scaledWidth, depth: scaledDepth }
}

export function resizeRotatedItemFromCorner(
  sourceRectangle: any,
  directionVector: any,
  anchorPosition: any,
  targetPosition: any,
  referenceDistance: any,
  shouldScaleHeight = false,
  sizeLimits: ResizeSizeLimits = {},
) {
  const referenceSpan = Math.max(Number(referenceDistance) || 0, 1e-7),
    directionSignX = directionVector?.x < 0 ? -1 : 1,
    directionSignY = directionVector?.y < 0 ? -1 : 1,
    sourceRotationRadians = (-(Number(sourceRectangle.rotation) || 0) * Math.PI) / 180,
    targetDeltaX = targetPosition.x - anchorPosition.x,
    targetDeltaY = targetPosition.y - anchorPosition.y,
    sourceDeltaX = targetDeltaX * Math.cos(sourceRotationRadians) - targetDeltaY * Math.sin(sourceRotationRadians),
    sourceDeltaY = targetDeltaX * Math.sin(sourceRotationRadians) + targetDeltaY * Math.cos(sourceRotationRadians),
    ratioX = (directionSignX * sourceDeltaX) / referenceSpan,
    ratioY = (directionSignY * sourceDeltaY) / referenceSpan,
    minimumDimension = Math.max(Number(sizeLimits.minimumDimension) || 0.1, 1e-7),
    maximumDimension = Math.max(Number(sizeLimits.maximumDimension) || 8, minimumDimension),
    rectangleWidth = Math.max(Number(sourceRectangle.width) || minimumDimension, minimumDimension),
    rectangleDepth = Math.max(Number(sourceRectangle.depth) || minimumDimension, minimumDimension),
    rectangleHeight = Number(sourceRectangle.height),
    // 步进由调用方决定：鼠标拖拽默认不吸附（任意尺寸），按 Alt 才按家具步进取整。
    snappedWidth = rectangleWidth + snapEditDelta(ratioX - rectangleWidth, Number(sizeLimits.widthStep) || 0),
    snappedDepth = rectangleDepth + snapEditDelta(ratioY - rectangleDepth, Number(sizeLimits.depthStep) || 0)
  let scaledWidth = clamp(snappedWidth, minimumDimension, maximumDimension),
    scaledDepth = clamp(snappedDepth, minimumDimension, maximumDimension),
    dimensionScale = 1
  if (shouldScaleHeight) {
    const minimumScale = Math.max(Number(sizeLimits.minimum) || 0, 1e-7),
      maximumScale = Math.max(Number(sizeLimits.maximum) || Number.POSITIVE_INFINITY, minimumScale)
    dimensionScale = clamp(
      ratioX / rectangleWidth >= ratioY / rectangleDepth
        ? snappedWidth / rectangleWidth
        : snappedDepth / rectangleDepth,
      minimumScale,
      maximumScale,
    )
    scaledWidth = rectangleWidth * dimensionScale
    scaledDepth = rectangleDepth * dimensionScale
  }
  // 像素 → 米的换算会留下一串浮点尾巴，去尾巴但不量化：任意尺寸仍然任意，只是不会把垃圾位数写进属性面板和草稿。
  scaledWidth = roundResizeLength(scaledWidth)
  scaledDepth = roundResizeLength(scaledDepth)
  const snappedRectangle: ResizedRectangle = {
    ...rotatedCenterFromSpan(
      anchorPosition,
      (directionSignX * scaledWidth * referenceSpan) / 2,
      (directionSignY * scaledDepth * referenceSpan) / 2,
      sourceRectangle.rotation,
    ),
    width: scaledWidth,
    depth: scaledDepth,
  }
  return (
    Number.isFinite(rectangleHeight) &&
      rectangleHeight > 0 &&
      (snappedRectangle.height = roundResizeLength(
        shouldScaleHeight ? rectangleHeight * dimensionScale : rectangleHeight,
      )),
    snappedRectangle
  )
}
export function itemRotationFromPointers(
  initialRotation: any,
  referencePoint: any,
  firstPointer: any,
  secondPointer: any,
  angleStepDegrees = 0,
) {
  const firstPointerAngle = Math.atan2(firstPointer.y - referencePoint.y, firstPointer.x - referencePoint.x),
    secondPointerAngle = Math.atan2(secondPointer.y - referencePoint.y, secondPointer.x - referencePoint.x)
  let rotationDegrees = (Number(initialRotation) || 0) + ((secondPointerAngle - firstPointerAngle) * 180) / Math.PI
  const angleStepValue = Math.max(Number(angleStepDegrees) || 0, 0)
  return (
    angleStepValue > 0 && (rotationDegrees = Math.round(rotationDegrees / angleStepValue) * angleStepValue),
    ((rotationDegrees % 360) + 360) % 360
  )
}
export function modelBounds(model: any) {
  const boundsPoints: any[] = []
  model.background?.width &&
    model.background?.height &&
    boundsPoints.push(
      {
        x: 0,
        y: 0,
      },
      {
        x: model.background.width,
        y: model.background.height,
      },
    )
  for (const modelWall of model.walls || []) boundsPoints.push(modelWall.start, modelWall.end)
  for (const item of model.items || [])
    boundsPoints.push({
      x: item.x,
      y: item.y,
    })
  if (!boundsPoints.length)
    return {
      minX: 0,
      minY: 0,
      maxX: 1200,
      maxY: 800,
      width: 1200,
      height: 800,
    }
  const minX = Math.min(...boundsPoints.map((minXPoint) => minXPoint.x)),
    minY = Math.min(...boundsPoints.map((minYPoint) => minYPoint.y)),
    maxX = Math.max(...boundsPoints.map((maxXPoint) => maxXPoint.x)),
    maxY = Math.max(...boundsPoints.map((maxYPoint) => maxYPoint.y))
  return {
    minX: minX,
    minY: minY,
    maxX: Math.max(maxX, minX + 1),
    maxY: Math.max(maxY, minY + 1),
    width: Math.max(maxX - minX, 1),
    height: Math.max(maxY - minY, 1),
  }
}

/** 门扇朝室内的一侧（`doorInteriorSide`）：贴着门洞中心往墙体法线两侧各探一点，落在楼层闭合多边形里的一侧就是室内。`lock-motion` 用它和铰链侧一起决定开门转向，所以它必须来自几何而不是 `swing`：`swing` 只是「内外翻转」的美术开关，和这面墙到底哪边是屋里没有关系。 */
export function doorInteriorSide(
  wall:
    | {
        start: { x: number; y: number }
        end: { x: number; y: number }
        thickness?: number
      }
    | null
    | undefined,
  door: { t?: number; width?: number } | null | undefined,
  floorPolygons: Array<Array<{ x: number; y: number }>> | null | undefined,
  pixelsPerMeter = 1,
) {
  if (!wall) return 0
  const wallDeltaX = wall.end.x - wall.start.x,
    wallDeltaY = wall.end.y - wall.start.y,
    wallSpan = Math.hypot(wallDeltaX, wallDeltaY)
  if (!(wallSpan > 1e-7) || !floorPolygons?.length) return 0
  const doorCenterT = clampWindowT(wall, door, pixelsPerMeter),
    doorCenter = {
      x: wall.start.x + wallDeltaX * doorCenterT,
      y: wall.start.y + wallDeltaY * doorCenterT,
    },
    probeDistance = (Math.max(0, Number(wall.thickness) || 0) / 2 + 0.1) * Math.max(Number(pixelsPerMeter) || 1, 1e-7),
    probePoint = (direction: number) => ({
      x: doorCenter.x - (wallDeltaY / wallSpan) * probeDistance * direction,
      y: doorCenter.y + (wallDeltaX / wallSpan) * probeDistance * direction,
    }),
    positiveSideInside = floorPolygons.some((polygon) => pointInPolygon(probePoint(1), polygon)),
    negativeSideInside = floorPolygons.some((polygon) => pointInPolygon(probePoint(-1), polygon))
  return positiveSideInside === negativeSideInside ? 0 : positiveSideInside ? 1 : -1
}

/** 门铰链的横向位置与镜像系数（`hingeX` / `hingeScaleX`）。右铰门的枢纽在 +x、左铰门在 -x；`hingeScaleX` 用 ±1 表示门扇是否镜像，供 `lock-motion` 在不重算几何的情况下把铰链链到正确一侧。 */
export function doorHingePlacement(door: { hinge?: string } | null | undefined, leafWidth: number) {
  const hingeSign = door?.hinge === 'right' ? 1 : -1
  return {
    hingeX: (hingeSign * Math.abs(Number(leafWidth) || 0)) / 2,
    hingeScaleX: hingeSign,
  }
}
