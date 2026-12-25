/** 渲染循环切片：视图手势（捏合/拖拽）的命中缓存与手势会话（从 render.ts 拆出，行为不变）。 */

import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'
import { clamp } from '../plan/geometry'
import { constrainCameraPosition } from '../scene/camera-constraints'
import { createViewGestureLimit, isViewGestureRaycastHit } from '../scene/view-gesture'
import type { StudioRenderContext } from '../app/app-resources'
import type { StudioAppContext } from '../app/app-context'

export function createViewGestureSession(
  appCtx: StudioAppContext,
  ctx: StudioRenderContext,
  getPreviewFloorMode: () => any,
  retainedLayerKeySet: Set<string>,
  computeSceneBounds: (boundsOptions?: any) => any,
) {
  let viewGestureSceneCache: {
    root: any
    revision: number
    activeFloorId: string
    floorMode: any
    meshes: any[]
    corners: any[]
    limit: (position: any, displacement: any, near: number, layersMask?: number) => number
  } | null = null
  function getViewGestureSceneData() {
    const root = appCtx.sceneRootNode as any
    const revision = appCtx.sceneRevisionCount
    const floorMode = getPreviewFloorMode()
    const activeFloorId = appCtx.activeFloorId
    if (
      viewGestureSceneCache &&
      viewGestureSceneCache.root === root &&
      viewGestureSceneCache.revision === revision &&
      viewGestureSceneCache.floorMode === floorMode &&
      viewGestureSceneCache.activeFloorId === activeFloorId
    )
      return viewGestureSceneCache
    const meshes: any[] = []
    root.updateWorldMatrix(true, true)
    root.traverse((node: any) => {
      if (!node.isMesh || node.userData?.floorPlanGroundShadow || node.userData?.batchedWallContactShadowCount != null)
        return
      for (let ancestor = node; ancestor && ancestor !== root; ancestor = ancestor.parent)
        if (
          ancestor.userData?.environmentEffect ||
          ['background', 'grid', 'light-source-preview'].includes(ancestor.userData?.exportRole)
        )
          return
      meshes.push(node)
    })
    const sceneBounds = computeSceneBounds({ excludeModelLayers: retainedLayerKeySet })
    const corners: any[] = []
    if (sceneBounds && !sceneBounds.isEmpty()) {
      for (const x of [sceneBounds.min.x, sceneBounds.max.x])
        for (const y of [sceneBounds.min.y, sceneBounds.max.y])
          for (const z of [sceneBounds.min.z, sceneBounds.max.z]) corners.push(new THREE.Vector3(x, y, z))
    }
    viewGestureSceneCache = {
      root,
      revision,
      activeFloorId,
      floorMode,
      meshes,
      corners,
      limit: createViewGestureLimit(meshes),
    }
    return viewGestureSceneCache
  }
  function beginViewGesture(
    clientX: number,
    clientY: number,
    { magnification = 1, overviewZoom }: { magnification?: number; overviewZoom?: number } = {},
  ) {
    const canvasElement = appCtx.threeRenderer?.domElement
    if (!canvasElement || ctx.isSnapshotMode || !appCtx.sceneRootNode || !appCtx.threeCamera || !appCtx.orbitControls)
      return null
    const canvasRect = canvasElement.getBoundingClientRect()
    if (!(canvasRect.width > 0 && canvasRect.height > 0)) return null
    const camera = appCtx.threeCamera
    const controls = appCtx.orbitControls
    const sceneRoot = appCtx.sceneRootNode
    const capturedFloorMode = getPreviewFloorMode()
    const capturedActiveFloorId = appCtx.activeFloorId
    const baseZoom = overviewZoom ?? camera.zoom
    const raycaster = new THREE.Raycaster()
    const pointerNdc = new THREE.Vector2()
    raycaster.layers.mask = camera.layers.mask
    const forwardVector = camera.getWorldDirection(new THREE.Vector3())
    const targetPlane = new THREE.Plane()
    const pointerRay = (x: number, y: number) => {
      pointerNdc.set(
        ((x - canvasRect.left) / canvasRect.width) * 2 - 1,
        1 - ((y - canvasRect.top) / canvasRect.height) * 2,
      )
      raycaster.setFromCamera(pointerNdc, camera)
      return raycaster.ray
    }
    const startRay = pointerRay(clientX, clientY)
    const forwardDistanceScratch = new THREE.Vector3()
    const sceneData = getViewGestureSceneData()
    const startHit = raycaster.intersectObjects(sceneData.meshes, false).find((hit: any) => {
      const hitForwardDistance = forwardDistanceScratch.subVectors(hit.point, camera.position).dot(forwardVector)
      return hitForwardDistance > camera.near && hitForwardDistance < camera.far && isViewGestureRaycastHit(hit)
    })
    targetPlane.setFromNormalAndCoplanarPoint(forwardVector, controls.target)
    const anchorPoint = startHit?.point || startRay.intersectPlane(targetPlane, new THREE.Vector3())
    if (!anchorPoint) return null
    targetPlane.setFromNormalAndCoplanarPoint(forwardVector, anchorPoint)
    const cameraRightScratch = new THREE.Vector3()
    const cameraUpScratch = new THREE.Vector3()
    const cameraSpaceScratch = new THREE.Vector3()
    const isSameScene = () =>
      sceneRoot === appCtx.sceneRootNode &&
      capturedActiveFloorId === appCtx.activeFloorId &&
      capturedFloorMode === getPreviewFloorMode()
    const perspectiveLimit = camera.isPerspectiveCamera
      ? (cameraPosition: any, displacement: any) =>
          isSameScene()
            ? getViewGestureSceneData().limit(cameraPosition, displacement, camera.near, camera.layers.mask)
            : 1
      : null
    let currentMagnification = magnification
    controls.dispatchEvent({ type: 'start' })
    return {
      apply(point: { x: number; y: number }, factor: number) {
        if (camera !== appCtx.threeCamera || controls !== appCtx.orbitControls || ctx.isSnapshotMode || !isSameScene())
          return null
        const previousZoom = camera.zoom
        let anchorDistance = 1
        const displacement = new THREE.Vector3()
        if (perspectiveLimit) {
          anchorDistance = forwardDistanceScratch.subVectors(anchorPoint, camera.position).dot(forwardVector)
          const pointerDirection = pointerRay(point.x, point.y).direction
          const directionDotForward = pointerDirection.dot(forwardVector)
          if (anchorDistance <= 1e-8 || directionDotForward <= 1e-8) return null
          const minAnchorDistance = Math.min(anchorDistance, Math.max(0.16, camera.near * 1.3))
          const targetDistance = Math.max(
            minAnchorDistance,
            (anchorDistance * currentMagnification) / Math.max(factor, 1e-8),
          )
          displacement
            .subVectors(anchorPoint, camera.position)
            .addScaledVector(pointerDirection, -targetDistance / directionDotForward)
        } else {
          camera.zoom = baseZoom * factor
          camera.updateProjectionMatrix()
          if (!pointerRay(point.x, point.y).intersectPlane(targetPlane, displacement)) {
            camera.zoom = previousZoom
            camera.updateProjectionMatrix()
            return null
          }
          displacement.subVectors(anchorPoint, displacement)
        }
        const planeOffset = perspectiveLimit ? displacement.dot(forwardVector) : 0
        let minHorizontal = Infinity
        let maxHorizontal = -Infinity
        let minVertical = Infinity
        let maxVertical = -Infinity
        const projectionMatrix = camera.projectionMatrix.elements
        for (const corner of sceneData.corners) {
          cameraSpaceScratch.copy(corner).applyMatrix4(camera.matrixWorldInverse)
          const depth = -cameraSpaceScratch.z - planeOffset
          if (depth <= camera.near) continue
          const scale = perspectiveLimit ? depth : 1
          const halfWidth = (0.85 * scale) / projectionMatrix[0]
          const halfHeight = (0.85 * scale) / projectionMatrix[5]
          minHorizontal = Math.min(minHorizontal, cameraSpaceScratch.x - halfWidth)
          maxHorizontal = Math.max(maxHorizontal, cameraSpaceScratch.x + halfWidth)
          minVertical = Math.min(minVertical, cameraSpaceScratch.y - halfHeight)
          maxVertical = Math.max(maxVertical, cameraSpaceScratch.y + halfHeight)
        }
        if (minHorizontal <= maxHorizontal) {
          cameraRightScratch.setFromMatrixColumn(camera.matrixWorld, 0)
          cameraUpScratch.setFromMatrixColumn(camera.matrixWorld, 1)
          const clampedHorizontal = clamp(displacement.dot(cameraRightScratch), minHorizontal, maxHorizontal)
          const clampedVertical = clamp(displacement.dot(cameraUpScratch), minVertical, maxVertical)
          displacement
            .copy(forwardVector)
            .multiplyScalar(planeOffset)
            .addScaledVector(cameraRightScratch, clampedHorizontal)
            .addScaledVector(cameraUpScratch, clampedVertical)
        }
        if (perspectiveLimit) displacement.multiplyScalar(perspectiveLimit(camera.position, displacement))
        if (previousZoom === camera.zoom && displacement.lengthSq() < 1e-16)
          return perspectiveLimit && factor < currentMagnification ? ((currentMagnification = 1), 1) : null
        let nextMagnification = factor
        if (perspectiveLimit) {
          const distanceRatio = (anchorDistance - displacement.dot(forwardVector)) / anchorDistance
          nextMagnification = clamp(
            currentMagnification / distanceRatio,
            Math.min(currentMagnification, factor),
            Math.max(currentMagnification, factor),
          )
          const nextTargetDistance = Math.max(0.001, camera.position.distanceTo(controls.target) * distanceRatio)
          controls.minDistance = Math.min(controls.minDistance, nextTargetDistance)
          controls.maxDistance = Math.max(controls.maxDistance, nextTargetDistance)
          controls.target.copy(camera.position).addScaledVector(forwardVector, nextTargetDistance)
        } else {
          controls.maxZoom = Math.max(controls.maxZoom, camera.zoom)
        }
        controls.target.add(displacement)
        camera.position.add(displacement)
        if (constrainCameraPosition(camera.position, controls.target)) camera.lookAt(controls.target)
        camera.updateMatrixWorld()
        currentMagnification = nextMagnification <= 1 + 1e-6 ? 1 : nextMagnification
        controls.dispatchEvent({ type: 'change' })
        return currentMagnification
      },
      end() {
        controls === appCtx.orbitControls && !ctx.isSnapshotMode && controls.dispatchEvent({ type: 'end' })
      },
    }
  }
  return { beginViewGesture }
}
