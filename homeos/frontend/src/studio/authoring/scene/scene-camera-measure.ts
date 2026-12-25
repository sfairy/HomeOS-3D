import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'
import { StudioAppRuntime } from '../app/runtime/contract'
import { UpdateCameraViewOptions } from '../app/app-types'
import {
  axisLockedPoint as axisLockedPointImpl,
  clamp,
  closedWallRoomPolygons,
  distance as distanceImpl,
  polygonArea,
  snapPoint,
  subtractPolygonLoops,
} from '../plan/geometry'
import { finite } from '../loaders/normalization'
import { enclosedDrawing, outerPerimeterLine } from '../plan/courtyard-geometry'
import { courtyardFootprintLoops as courtyardFootprintLoopsImpl } from '../plan/courtyard-geometry'
import { buildFloorEdgeOutline } from './scene-geometry'
import { minPointDistance } from './payload/scene-payload'
import { isWarmSceneStyle } from '@/studio/shared/scene-styles'
import { createWallContactShadowGeometry as createWallContactShadowGeometryCore } from './walls'
import { sceneFloorStructureForRuntime } from './scene-floor-structure'

export function isDescendantOfRoot(runtime: StudioAppRuntime, ancestorStartNode: any, ancestorStopSet: any) {
  for (
    let isDescendantOfRootAncestorNode = ancestorStartNode;
    isDescendantOfRootAncestorNode && isDescendantOfRootAncestorNode !== runtime.appCtx.sceneRootNode;
    isDescendantOfRootAncestorNode = isDescendantOfRootAncestorNode.parent
  )
    if (ancestorStopSet.has(isDescendantOfRootAncestorNode.userData?.modelLayer)) return true
  return false
}

export function computeSceneBounds(
  runtime: StudioAppRuntime,
  { excludeModelLayers: excludeModelLayers = null }: any = {},
) {
  const sceneBoundsBox = new THREE.Box3()
  return (
    runtime.appCtx.sceneRootNode.updateWorldMatrix(true, true),
    runtime.appCtx.sceneRootNode.traverse((boundsMeshNode: any) => {
      if (
        !(
          !boundsMeshNode.isMesh ||
          ['background', 'grid', 'light-source-preview'].includes(boundsMeshNode.userData?.exportRole)
        ) &&
        !(excludeModelLayers && runtime.isDescendantOfRoot(boundsMeshNode, excludeModelLayers))
      ) {
        if (boundsMeshNode.isInstancedMesh) {
          boundsMeshNode.computeBoundingBox()
          boundsMeshNode.boundingBox &&
            sceneBoundsBox.union(boundsMeshNode.boundingBox.clone().applyMatrix4(boundsMeshNode.matrixWorld))
          return
        }
        boundsMeshNode.geometry.computeBoundingBox()
        boundsMeshNode.geometry.boundingBox &&
          sceneBoundsBox.union(boundsMeshNode.geometry.boundingBox.clone().applyMatrix4(boundsMeshNode.matrixWorld))
      }
    }),
    sceneBoundsBox
  )
}

export function computeSceneExtent(runtime: StudioAppRuntime) {
  if (
    !runtime.appCtx.isGroundShadowEnabled ||
    !runtime.appCtx.mainDirectionalLight?.shadow?.camera ||
    !runtime.appCtx.sceneRootNode
  )
    return false
  const sceneBounds = runtime.computeSceneBounds()
  if (sceneBounds.isEmpty()) return false
  runtime.appCtx.sceneRootNode.updateWorldMatrix(true, true)
  runtime.appCtx.mainDirectionalLight.updateWorldMatrix(true, false)
  runtime.appCtx.mainDirectionalLight.target.updateWorldMatrix(true, false)
  const shadowCamera = runtime.appCtx.mainDirectionalLight.shadow.camera,
    setFromMatrixPosition = new THREE.Vector3().setFromMatrixPosition(runtime.appCtx.mainDirectionalLight.matrixWorld),
    shadowTarget = new THREE.Vector3().setFromMatrixPosition(runtime.appCtx.mainDirectionalLight.target.matrixWorld)
  shadowCamera.position.copy(setFromMatrixPosition)
  shadowCamera.lookAt(shadowTarget)
  shadowCamera.updateMatrixWorld(true)
  const sceneMinPoint = new THREE.Vector3(Infinity, Infinity, Infinity),
    sceneMaxPoint = new THREE.Vector3(-Infinity, -Infinity, -Infinity)
  for (const sceneBoundsX of [sceneBounds.min.x, sceneBounds.max.x])
    for (const sceneBoundsY of [sceneBounds.min.y, sceneBounds.max.y])
      for (const sceneBoundsZ of [sceneBounds.min.z, sceneBounds.max.z]) {
        const sceneCornerPoint = new THREE.Vector3(sceneBoundsX, sceneBoundsY, sceneBoundsZ).applyMatrix4(
          shadowCamera.matrixWorldInverse,
        )
        sceneMinPoint.min(sceneCornerPoint)
        sceneMaxPoint.max(sceneCornerPoint)
      }
  const sceneSpan = Math.max(sceneMaxPoint.x - sceneMinPoint.x, sceneMaxPoint.y - sceneMinPoint.y, 1),
    groundExtent = Math.max(minPointDistance, sceneSpan * 0.05),
    sceneMinDepth = -sceneMaxPoint.z,
    sceneMaxDepth = -sceneMinPoint.z,
    shadowExtent = Math.max(minPointDistance, (sceneMaxDepth - sceneMinDepth) * 0.08)
  return (
    (shadowCamera.left = sceneMinPoint.x - groundExtent),
    (shadowCamera.right = sceneMaxPoint.x + groundExtent),
    (shadowCamera.bottom = sceneMinPoint.y - groundExtent),
    (shadowCamera.top = sceneMaxPoint.y + groundExtent),
    (shadowCamera.near = Math.max(0.1, sceneMinDepth - shadowExtent)),
    (shadowCamera.far = Math.max(shadowCamera.near + 1, sceneMaxDepth + shadowExtent)),
    shadowCamera.updateProjectionMatrix(),
    (runtime.appCtx.mainDirectionalLight.shadow.needsUpdate = true),
    true
  )
}

export function updateCameraView(runtime: StudioAppRuntime, cameraViewOptions: UpdateCameraViewOptions = {}) {
  if (!runtime.appCtx.threeCamera || !runtime.appCtx.orbitControls) return
  const viewMode =
      cameraViewOptions.view === 'top' ? 'top' : cameraViewOptions.view === 'free' ? 'free' : runtime.getCameraView(),
    cameraTopRotation = runtime.getCameraTopRotation(),
    isShowingAllFloors = runtime.getPreviewFloorMode() === 'all',
    cameraViewPpm = runtime.getPixelsPerMeter() || 100,
    contentBounds = runtime.getSceneContentBounds(),
    courtyardBounds = runtime.computeCourtyardBounds(),
    sceneBounds =
      courtyardBounds ||
      runtime.computeSceneBounds({
        excludeModelLayers: new Set(['items', 'lights']),
      }),
    sceneSize =
      (isShowingAllFloors || courtyardBounds) && !sceneBounds.isEmpty()
        ? sceneBounds.getSize(new THREE.Vector3())
        : null,
    sceneCenterVector = sceneBounds.isEmpty() ? null : sceneBounds.getCenter(new THREE.Vector3()),
    cameraTargetRadius = sceneSize
      ? clamp(Math.max(sceneSize.x, sceneSize.z), 5, 100)
      : clamp(Math.max(contentBounds.width, contentBounds.height) / cameraViewPpm, 5, 35),
    sceneHeight = sceneSize
      ? sceneSize.y
      : Math.max(0, ...runtime.appCtx.studioState.walls.map((viewWall) => viewWall.height || 0)),
    cameraViewOptionsCameraDistance = Math.max(cameraTargetRadius * 1.18, cameraTargetRadius + sceneHeight * 0.32)
  runtime.appCtx.threeCamera.userData.frameSize = cameraViewOptionsCameraDistance
  runtime.appCtx.threeCamera.userData.cameraView = viewMode
  runtime.appCtx.threeCamera.userData.topRotation = cameraTopRotation
  const cameraTarget = sceneCenterVector
    ? new THREE.Vector3(sceneCenterVector.x, sceneCenterVector.y, sceneCenterVector.z)
    : new THREE.Vector3(0, Math.min(0.78, cameraTargetRadius * 0.055), 0)
  let cameraDistanceResult
  if (runtime.appCtx.threeCamera.isPerspectiveCamera) {
    runtime.appCtx.threeCamera.aspect = runtime.appCtx.threeCamera.userData.viewportAspect || 1
    runtime.applyCameraFocalLength()
    const cameraFovDistance =
      cameraViewOptionsCameraDistance /
      (2 * Math.tan(THREE.MathUtils.degToRad(runtime.appCtx.threeCamera.getEffectiveFOV()) / 2))
    cameraDistanceResult = Math.max(cameraFovDistance * 1.04, cameraTargetRadius * 1.65, 8)
  } else {
    runtime.applyOrthoFrame(cameraViewOptionsCameraDistance, runtime.appCtx.threeCamera.userData.viewportAspect || 1)
    cameraDistanceResult = Math.max(cameraTargetRadius * 3.2, 18)
  }
  if (viewMode === 'top') {
    runtime.appCtx.threeCamera.up.copy(runtime.buildCameraUpVector(cameraTopRotation))
    runtime.appCtx.threeCamera.position.set(cameraTarget.x, cameraTarget.y + cameraDistanceResult, cameraTarget.z)
  } else {
    runtime.appCtx.threeCamera.up.set(0, 1, 0)
    const cameraDirectionUnit = new THREE.Vector3(1.08, 1.7, 1.12).normalize()
    runtime.appCtx.threeCamera.position.copy(cameraTarget).addScaledVector(cameraDirectionUnit, cameraDistanceResult)
  }
  runtime.updateCameraPlanes(runtime.appCtx.threeCamera, cameraTarget)
  runtime.appCtx.threeCamera.zoom = 1
  runtime.appCtx.threeCamera.lookAt(cameraTarget)
  runtime.appCtx.threeCamera.updateProjectionMatrix()
  runtime.appCtx.orbitControls.target.copy(cameraTarget)
  runtime.requestStudioRender()
  runtime.appCtx.orbitControls.update()
}

export function axisLockedDistance(
  runtime: StudioAppRuntime,
  dragStartPoint: any,
  dragEndPoint: any,
  isShiftPressed = false,
) {
  const measurePpm = runtime.getPixelsPerMeter() || 100
  if (!runtime.isSnapEnabled()) {
    if (isShiftPressed && dragEndPoint) {
      const axisLockedPoint = axisLockedPointImpl(dragStartPoint, dragEndPoint)
      return {
        ...axisLockedPoint,
        kind: 'axis',
        distance: distanceImpl(dragStartPoint, axisLockedPoint.point),
      }
    }
    return {
      point: {
        ...dragStartPoint,
      },
      kind: null as any,
      label: '',
      distance: 0,
    }
  }
  const settings = runtime.appCtx.studioState.settings
  return snapPoint(dragStartPoint, runtime.appCtx.studioState.walls, {
    zoom: runtime.appCtx.planView.zoom,
    screenTolerance: clamp(Math.round(finite(settings.snapTolerance, 13)), 6, 24),
    anchor: dragEndPoint,
    forceOrthogonalAxis: isShiftPressed,
    preferVerticalAxis: settings.snapOrthogonal !== false,
    angleStepDegrees: 15,
    gridSize: measurePpm * 0.1,
    intersections: settings.snapIntersections === false ? [] : runtime.cachedWallIntersections(measurePpm),
    snapEndpoints: settings.snapEndpoints !== false,
    snapIntersections: settings.snapIntersections !== false,
    snapSegments: settings.snapSegments !== false,
    snapOrthogonal: settings.snapOrthogonal !== false,
    snapAngles: settings.snapAngles !== false,
    snapGrid: settings.snapGrid !== false,
  })
}

export function formatMeasurement(runtime: StudioAppRuntime, measurementRecord = runtime.appCtx.snapHit) {
  if (!runtime.appCtx.snapEndpointPoint || runtime.appCtx.wallSegmentCount < 2 || !measurementRecord?.point)
    return false
  const measurementTolerance = Math.max(1, (runtime.getPixelsPerMeter() || 100) * 0.01)
  return (
    measurementRecord.kind === 'endpoint' &&
    distanceImpl(measurementRecord.point, runtime.appCtx.snapEndpointPoint) <= measurementTolerance
  )
}

export function buildCourtyardFoundation(
  runtime: StudioAppRuntime,
  { ppm: courtyardPixelsPerMeter, toWorld: courtyardToWorld, levels: courtyardLevels }: any,
) {
  const floorEdgeIndoorLoops = runtime.appCtx.sceneRootNode.userData.floorEdgeIndoorLoops
  if (!floorEdgeIndoorLoops) return
  const resolvedLevels =
      courtyardLevels === undefined
        ? sceneFloorStructureForRuntime(
            runtime.appCtx,
            courtyardPixelsPerMeter,
            courtyardToWorld,
            runtime.getActiveFloor()?.floorRegions,
          ).levels
        : courtyardLevels,
    roomLoops = closedWallRoomPolygons(runtime.appCtx.studioState.walls, Math.max(1, courtyardPixelsPerMeter * 0.01)),
    courtyardDrawingList = runtime.appCtx.studioState.items.filter(
      (courtyardDrawingItem) =>
        (courtyardDrawingItem.type === 'courtyard-area' || courtyardDrawingItem.type === 'courtyard-fence') &&
        !enclosedDrawing(courtyardDrawingItem, roomLoops, courtyardPixelsPerMeter),
    ),
    floorEdge = runtime.backgroundSettings().floorEdge,
    courtyardSignature = JSON.stringify([
      floorEdgeIndoorLoops,
      courtyardDrawingList.map((courtyardDrawingEntry) => [
        courtyardDrawingEntry.type,
        courtyardDrawingEntry.x,
        courtyardDrawingEntry.y,
        courtyardDrawingEntry.width,
        courtyardDrawingEntry.depth,
        courtyardDrawingEntry.rotation,
        courtyardDrawingEntry.drawing.points,
        courtyardDrawingEntry.drawing.holes,
        courtyardDrawingEntry.drawing.closed,
        courtyardDrawingEntry.drawing.thickness,
        courtyardDrawingEntry.drawing.style,
      ]),
      courtyardPixelsPerMeter,
      floorEdge,
      runtime.appCtx.studioState.settings.floorEdgeVisible,
      resolvedLevels?.base,
    ])
  if (runtime.appCtx.sceneRootNode.userData.floorEdgeKey === courtyardSignature) return
  for (const foundationChildObject of [...runtime.appCtx.sceneRootNode.children])
    (foundationChildObject.userData.exportRole === 'outline' || foundationChildObject.userData.courtyardFoundation) &&
      (runtime.appCtx.sceneRootNode.remove(foundationChildObject), runtime.disposeObjectTree(foundationChildObject))
  runtime.appCtx.sceneRootNode.userData.floorEdgeKey = courtyardSignature
  const courtyardFootprintLoops = courtyardDrawingList.length
      ? courtyardFootprintLoopsImpl(
          floorEdgeIndoorLoops,
          courtyardDrawingList,
          courtyardPixelsPerMeter,
          courtyardToWorld,
          runtime.appCtx.studioState.walls,
        )
      : floorEdgeIndoorLoops.map((indoorLoopGroup: any) =>
          indoorLoopGroup.map((indoorLoopPoint: any) => ({
            x: indoorLoopPoint.x,
            y: indoorLoopPoint.z,
          })),
        ),
    outerFootprintLoops = courtyardFootprintLoops.filter((footprintLoop: any) => polygonArea(footprintLoop) > 0)
  runtime.appCtx.sceneRootNode.userData.courtyardBaseLoops = []
  if (courtyardDrawingList.length && outerFootprintLoops.length) {
    const cutoutLoops = [
        ...floorEdgeIndoorLoops.map((cutoutIndoorLoopGroup: any) =>
          cutoutIndoorLoopGroup.map((cutoutIndoorPoint: any) => ({
            x: cutoutIndoorPoint.x,
            y: cutoutIndoorPoint.z,
          })),
        ),
        ...courtyardFootprintLoops.filter((holeFootprintLoop: any) => polygonArea(holeFootprintLoop) < 0),
        ...(runtime.appCtx.sceneRootNode.userData.floorEdgeOpenings || []),
      ],
      holedFootprintLoops = subtractPolygonLoops(outerFootprintLoops, cutoutLoops, 0.00001),
      holedFootprintShapes = runtime.buildShapesWithHoles(holedFootprintLoops)
    if (holedFootprintShapes.length) {
      const foundationMesh = new THREE.Mesh(
        new THREE.ExtrudeGeometry(holedFootprintShapes, {
          depth: 0.16,
          bevelEnabled: false,
          steps: 1,
        }),
        runtime.createFloorMaterial('wallTop'),
      )
      foundationMesh.rotation.x = Math.PI / 2
      foundationMesh.position.y = -0.008
      foundationMesh.receiveShadow = true
      Object.assign(foundationMesh.userData, {
        courtyardFoundation: true,
        exportRole: 'plan',
        regionReceiverKind: 'floor',
        regionFloorId: runtime.appCtx.activeFloorId,
      })
      runtime.backgroundSettings().naturalWood && (foundationMesh.userData.architectureSharedMaterial = true)
      runtime.appCtx.sceneRootNode.userData.courtyardBaseLoops = holedFootprintLoops
      runtime.appCtx.sceneRootNode.add(foundationMesh)
    }
  }
  if (resolvedLevels) {
    const contactShadowMesh = runtime.appCtx.sceneRootNode.children.find(
      (childObject: any) => childObject.userData?.levelContactPolygons,
    )
    if (contactShadowMesh) {
      const previousContactGeometry = contactShadowMesh.geometry
      contactShadowMesh.geometry = createWallContactShadowGeometryCore(
        runtime.studioWallsDeps(),
        contactShadowMesh.userData.levelContactPolygons,
        contactShadowMesh.userData.contactY,
        resolvedLevels,
      )
      previousContactGeometry?.dispose?.()
    }
  }
  if (runtime.appCtx.studioState.settings.floorEdgeVisible !== false) {
    if (!courtyardDrawingList.length && resolvedLevels?.base) {
      for (const closedFootprintLoop of outerFootprintLoops)
        buildFloorEdgeOutline(
          runtime.appCtx,
          closedFootprintLoop.map((perimeterPoint: any) => ({
            x: perimeterPoint.x,
            z: perimeterPoint.y,
          })),
          floorEdge,
          resolvedLevels.base - 0.168,
        )
      return
    }
    for (const closedFootprintLoop of outerFootprintLoops)
      buildFloorEdgeOutline(
        runtime.appCtx,
        courtyardDrawingList.length
          ? outerPerimeterLine(closedFootprintLoop)
          : closedFootprintLoop.map((perimeterPoint: any) => ({
              x: perimeterPoint.x,
              z: perimeterPoint.y,
            })),
        floorEdge,
        -0.168,
      )
  }
}

export function buildGroundShadow(
  runtime: StudioAppRuntime,
  groundShadowLoopList: any,
  groundShadowHeight: any,
  groundShadowHoles: any[] = [],
) {
  if (!Array.isArray(groundShadowLoopList) || groundShadowLoopList.length < 3) return
  const groundShadowPoints = groundShadowLoopList.map((groundShadowLoopPoint) => ({
    x: groundShadowLoopPoint.x,
    y: groundShadowLoopPoint.z,
  }))
  ;[
    {
      spread: 0.035,
      offsetX: 0.13,
      offsetY: -0.1,
      opacity: 0.12,
    },
    {
      spread: 0.13,
      offsetX: 0.18,
      offsetY: -0.14,
      opacity: 0.055,
    },
    {
      spread: 0.3,
      offsetX: 0.24,
      offsetY: -0.19,
      opacity: 0.018,
    },
  ].forEach((shadowLayerConfig, shadowLayerIndex) => {
    const shadowLayerPoints = runtime
        .expandPolygonOutward(groundShadowPoints, shadowLayerConfig.spread)
        .map((shadowLayerPoint: any) => ({
          x: shadowLayerPoint.x + shadowLayerConfig.offsetX,
          y: shadowLayerPoint.y + shadowLayerConfig.offsetY,
        })),
      groundShadowHoleCount = groundShadowHoles.length
        ? runtime.buildShapesWithHoles(subtractPolygonLoops([shadowLayerPoints], groundShadowHoles))
        : runtime.createOutlinePath(THREE.Shape, shadowLayerPoints),
      groundShadowMesh = new THREE.Mesh(
        new THREE.ShapeGeometry(groundShadowHoleCount, 1),
        new THREE.MeshBasicMaterial({
          color: 329482,
          transparent: true,
          opacity: shadowLayerConfig.opacity,
          depthWrite: false,
          toneMapped: false,
          side: THREE.DoubleSide,
          forceSinglePass: runtime.isEmbeddedStage,
        }),
      )
    groundShadowMesh.rotation.x = Math.PI / 2
    groundShadowMesh.position.y = groundShadowHeight + 0.001 + shadowLayerIndex * 0.00015
    groundShadowMesh.userData.floorPlanGroundShadow = true
    groundShadowMesh.userData.exportRole = 'background'
    groundShadowMesh.visible = !isWarmSceneStyle(runtime.appCtx.sceneStyle)
    groundShadowMesh.renderOrder = 1 + shadowLayerIndex
    runtime.appCtx.sceneRootNode.add(groundShadowMesh)
  })
}
