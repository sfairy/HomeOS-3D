import { type StudioAppRuntime } from '../runtime/studio-app-runtime'
import { sceneContentBounds as sceneContentBounds2 } from './courtyard-geometry'
import {
  clamp as clamp2,
  clampWindowT as clampWindowT2,
  closedWallFloorPolygons as closedWallFloorPolygons2,
  unclosedWallEndpoints as unclosedWallEndpoints2,
  wallIntersections as wallIntersections2,
  wallJoinExtensions as wallJoinExtensions2,
  nearestWall as nearestWall2,
} from './geometry'
import {
  itemPlanFootprint as itemPlanFootprint2,
  itemPlanFootprintOffset as itemPlanFootprintOffset2,
} from '../items/studio-item-posture'
import { type PlanEditPreviewFlags } from '../studio-app-types'
import * as ns2 from '/static/vendor/three/0.187.0/three.module.min.js'
import { finite as finite2 } from '../loaders/studio-normalization'

/**
 * 绑定 `StudioAppRuntime` 的**平面图运行时门面**。
 *
 * 本文件里的函数都吃一个 `runtime`：坐标换算用它的 `planView`，墙体几何用它的
 * `buildSnapIndex` 缓存。与 `geometry.ts` 的分工是「缓存层 / 纯函数层」：
 *
 * | 本文件（带缓存） | `geometry.ts`（纯函数） |
 * | --- | --- |
 * | `cachedWallPolygons` | `closedWallFloorPolygons` |
 * | `cachedWallIntersections` | `wallIntersections` |
 * | `cachedWallJoinExtensions` | `wallJoinExtensions` |
 *
 * 早先这三个缓存包装沿用了底层函数的名字（`closedWallLoops` / `computeWallIntersections`
 * / `computeSurfaceExclusions`），调用点看不出「这里读的是缓存、底层还有一份纯函数」，
 * 于是同一个几何量在两层各被改过一次。现在 `cached*` 前缀把层次写在名字上。
 */

export function planToScreen(runtime: StudioAppRuntime, planPointInput: any) {
  return {
    x: planPointInput.x * runtime.appCtx.planView.zoom + runtime.appCtx.planView.offsetX,
    y: planPointInput.y * runtime.appCtx.planView.zoom + runtime.appCtx.planView.offsetY,
  }
}

export function screenToPlanPoint(runtime: StudioAppRuntime, screenPointInput: any) {
  const halfViewWidth = runtime.appCtx.planViewWidth / 2,
    halfViewHeight = runtime.appCtx.planViewHeight / 2,
    viewRotationRadians = (-runtime.appCtx.planView.rotation * Math.PI) / 180,
    cos = Math.cos(viewRotationRadians),
    sin = Math.sin(viewRotationRadians),
    centeredX = screenPointInput.x - halfViewWidth,
    centeredY = screenPointInput.y - halfViewHeight
  return {
    x: halfViewWidth + centeredX * cos - centeredY * sin,
    y: halfViewHeight + centeredX * sin + centeredY * cos,
  }
}

export function screenToPlan(runtime: StudioAppRuntime, screenPoint: any) {
  const nl2 = runtime.screenToPlanPoint(screenPoint)
  return {
    x: (nl2.x - runtime.appCtx.planView.offsetX) / runtime.appCtx.planView.zoom,
    y: (nl2.y - runtime.appCtx.planView.offsetY) / runtime.appCtx.planView.zoom,
  }
}

export function eventToLocalPoint(runtime: StudioAppRuntime, pointerEventArg: any) {
  const boundingClientRect = runtime.planCanvasElement.getBoundingClientRect()
  return {
    x: pointerEventArg.clientX - boundingClientRect.left,
    y: pointerEventArg.clientY - boundingClientRect.top,
  }
}

export function getCanvasSize(runtime: StudioAppRuntime) {
  return sceneContentBounds2(runtime.appCtx.studioState)
}

export function resetView(runtime: StudioAppRuntime) {
  const ey2 = runtime.getCanvasSize(),
    viewPadding = clamp2(Math.min(runtime.appCtx.planViewWidth, runtime.appCtx.planViewHeight) * 0.045, 18, 34),
    availableWidth = Math.max(runtime.appCtx.planViewWidth - viewPadding * 2, 80),
    availableHeight = Math.max(runtime.appCtx.planViewHeight - viewPadding * 2, 80),
    isQuarterTurn = Math.abs(runtime.appCtx.planView.rotation / 90) % 2 === 1,
    height2 = isQuarterTurn ? ey2.height : ey2.width,
    width2 = isQuarterTurn ? ey2.width : ey2.height
  ;(runtime.appCtx.planView.zoom = clamp2(Math.min(availableWidth / height2, availableHeight / width2), 0.03, 8)),
    (runtime.appCtx.planView.offsetX =
      runtime.appCtx.planViewWidth / 2 - (ey2.minX + ey2.width / 2) * runtime.appCtx.planView.zoom),
    (runtime.appCtx.planView.offsetY =
      runtime.appCtx.planViewHeight / 2 - (ey2.minY + ey2.height / 2) * runtime.appCtx.planView.zoom),
    (runtime.appCtx.isAutoFitRequested = true),
    runtime.refreshStudioView()
}

export function zoomByScale(
  runtime: StudioAppRuntime,
  zoomScale: any,
  zoomScreenPoint = {
    x: runtime.appCtx.planViewWidth / 2,
    y: runtime.appCtx.planViewHeight / 2,
  },
) {
  const pr2 = runtime.screenToPlan(zoomScreenPoint),
    nl3 = runtime.screenToPlanPoint(zoomScreenPoint)
  ;(runtime.appCtx.planView.zoom = clamp2(runtime.appCtx.planView.zoom * zoomScale, 0.03, 12)),
    (runtime.appCtx.planView.offsetX = nl3.x - pr2.x * runtime.appCtx.planView.zoom),
    (runtime.appCtx.planView.offsetY = nl3.y - pr2.y * runtime.appCtx.planView.zoom),
    runtime.refreshStudioView()
}

export function rotatePlanView(runtime: StudioAppRuntime) {
  ;(runtime.appCtx.planView.rotation = (runtime.appCtx.planView.rotation + 90) % 360),
    (runtime.appCtx.studioState.settings.planViewRotation = runtime.appCtx.planView.rotation),
    runtime.resetView(),
    runtime.markDocumentDirty()
}

export function resizePlanStage(runtime: StudioAppRuntime) {
  const planStageRect = runtime.planStageElement.getBoundingClientRect()
  ;(runtime.appCtx.planViewWidth = Math.max(Math.round(planStageRect.width), 1)),
    (runtime.appCtx.planViewHeight = Math.max(Math.round(planStageRect.height), 1))
  const min = Math.min(window.devicePixelRatio || 1, 2)
  ;(runtime.planCanvasElement.width = Math.round(runtime.appCtx.planViewWidth * min)),
    (runtime.planCanvasElement.height = Math.round(runtime.appCtx.planViewHeight * min)),
    runtime.planCanvasRenderer.setTransform(min, 0, 0, min, 0, 0),
    runtime.appCtx.isAutoFitRequested ? runtime.refreshStudioView() : runtime.resetView()
}

export function buildSnapIndex(runtime: StudioAppRuntime, snapTolerancePx: any) {
  const snapTolerance = Math.max(1, snapTolerancePx * 0.01),
    join = runtime.appCtx.studioState.walls
      .map(
        (snapWallRecord) =>
          snapWallRecord.id +
          ',' +
          snapWallRecord.start.x +
          ',' +
          snapWallRecord.start.y +
          ',' +
          snapWallRecord.end.x +
          ',' +
          snapWallRecord.end.y +
          ',' +
          snapWallRecord.thickness +
          ',' +
          (snapWallRecord.allowOpenEnd === true ? 1 : 0),
      )
      .join(';')
  let cachedSnapIndex = runtime.wallJoinCacheByWall.get(runtime.appCtx.studioState)
  return (
    (!cachedSnapIndex || cachedSnapIndex.signature !== snapTolerance + '|' + join) &&
      ((cachedSnapIndex = {
        signature: snapTolerance + '|' + join,
        tolerance: snapTolerance,
        floorPolygons: null as any,
        intersections: null as any,
        joinExtensions: null as any,
        unclosedEndpoints: null as any,
      }),
      runtime.wallJoinCacheByWall.set(runtime.appCtx.studioState, cachedSnapIndex)),
    cachedSnapIndex
  )
}

export function cachedWallPolygons(runtime: StudioAppRuntime, wallLoopList: any) {
  const _l2 = runtime.buildSnapIndex(wallLoopList)
  return (
    (_l2.floorPolygons ||= closedWallFloorPolygons2(runtime.appCtx.studioState.walls, _l2.tolerance)), _l2.floorPolygons
  )
}

export function cachedWallIntersections(runtime: StudioAppRuntime, intersectWallList: any) {
  const _l3 = runtime.buildSnapIndex(intersectWallList)
  return ((_l3.intersections ||= wallIntersections2(runtime.appCtx.studioState.walls)), _l3.intersections)
}

export function cachedWallJoinExtensions(runtime: StudioAppRuntime, exclusionWallList: any) {
  const _l4 = runtime.buildSnapIndex(exclusionWallList)
  return ((_l4.joinExtensions ||= wallJoinExtensions2(runtime.appCtx.studioState.walls)), _l4.joinExtensions)
}

export function computeWallPolygons(runtime: StudioAppRuntime, polygonWallList: any) {
  const _l5 = runtime.buildSnapIndex(polygonWallList)
  return (
    (_l5.unclosedEndpoints ||= unclosedWallEndpoints2(
      runtime.appCtx.studioState.walls,
      _l5.tolerance,
      runtime.cachedWallPolygons(polygonWallList),
    )),
    _l5.unclosedEndpoints
  )
}

export function wallWindowSpan(runtime: StudioAppRuntime, windowRecord: any) {
  const owningWall = runtime.appCtx.studioState.walls.find((wallMatch) => wallMatch.id === windowRecord.wallId)
  if (!owningWall) return null
  const wallDeltaX = owningWall.end.x - owningWall.start.x,
    wallDeltaY = owningWall.end.y - owningWall.start.y,
    hypot = Math.hypot(wallDeltaX, wallDeltaY)
  if (!hypot) return null
  const windowClampT = clampWindowT2(owningWall, windowRecord, runtime.getPixelsPerMeter() || 1),
    windowCenterPoint = {
      x: owningWall.start.x + wallDeltaX * windowClampT,
      y: owningWall.start.y + wallDeltaY * windowClampT,
    },
    windowHalfWidth = Math.min((windowRecord.width * (runtime.getPixelsPerMeter() || 1)) / 2, hypot / 2),
    wallUnitVector = {
      x: wallDeltaX / hypot,
      y: wallDeltaY / hypot,
    }
  return {
    wall: owningWall,
    center: windowCenterPoint,
    start: {
      x: windowCenterPoint.x - wallUnitVector.x * windowHalfWidth,
      y: windowCenterPoint.y - wallUnitVector.y * windowHalfWidth,
    },
    end: {
      x: windowCenterPoint.x + wallUnitVector.x * windowHalfWidth,
      y: windowCenterPoint.y + wallUnitVector.y * windowHalfWidth,
    },
    unit: wallUnitVector,
  }
}

export function drawRailing(runtime: StudioAppRuntime, railingRecord: any, railingView: PlanEditPreviewFlags = {}) {
  const xo2 = runtime.wallWindowSpan(railingRecord)
  if (!xo2) return
  const railingSelected = runtime.createSelectionRef('railing', railingRecord.id),
    railingColor = railingView.preview ? 'rgba(123, 220, 240, .72)' : railingSelected ? '#ffaf46' : '#8bd7e8',
    railingLineWidth = Math.max(
      10,
      xo2.wall.thickness * (runtime.getPixelsPerMeter() || 100) * runtime.appCtx.planView.zoom + 5,
    )
  runtime.drawGuideSegment(xo2.start, xo2.end, {
    color: 'rgba(7, 16, 21, .94)',
    width: railingLineWidth,
    cap: 'butt',
  }),
    runtime.drawGuideSegment(xo2.start, xo2.end, {
      color: railingColor,
      width: railingSelected ? 5 : 3,
      cap: 'butt',
    }),
    runtime.drawGuideSegment(xo2.start, xo2.end, {
      color: 'rgba(224, 250, 255, .72)',
      width: 1,
      cap: 'butt',
    }),
    runtime.drawPointMarker(xo2.start, railingColor, railingSelected ? 3 : 2),
    runtime.drawPointMarker(xo2.end, railingColor, railingSelected ? 3 : 2),
    railingSelected &&
      !railingView.preview &&
      runtime.drawLabelText(xo2.center, '玻璃栏杆 · ' + railingRecord.width.toFixed(2) + ' m', '#8bd7e8')
}

/** 抬亮上限：抬到这个比例还没达标就认了，免得把颜色冲成纯白、丢掉档位辨识度。 */

/** WCAG 口径的相对亮度（sRGB → 线性）。 */

/** 平面图这扇门用哪块料代表（取「最占视线」的部件； */

/** 平面图门色：**与 3D 同一条取色链**（档位配方 → 主题键 → 逐门覆盖色）。 */
export function rotateLocalPoint(_runtime: StudioAppRuntime, originPoint: any, localOffsetX: any, localOffsetY: any) {
  const rotationRad = ((Number(originPoint.rotation) || 0) * Math.PI) / 180
  return {
    x: originPoint.x + localOffsetX * Math.cos(rotationRad) - localOffsetY * Math.sin(rotationRad),
    y: originPoint.y + localOffsetX * Math.sin(rotationRad) + localOffsetY * Math.cos(rotationRad),
  }
}

export function buildHandleGeometry(runtime: StudioAppRuntime, geometryItem: any) {
  const handlePixelsPerMeter = runtime.getPixelsPerMeter() || 100,
    handleFootprint = itemPlanFootprint2(geometryItem),
    /** 占位盒中心相对锚点的局部偏移（米 → 像素）：半圆柱 / 四分之一圆柱的锚点在圆弧圆心。 */
    handleFootprintOffset = itemPlanFootprintOffset2(geometryItem),
    handleCenterX = handleFootprintOffset.x * handlePixelsPerMeter,
    handleCenterY = handleFootprintOffset.y * handlePixelsPerMeter,
    halfItemWidth = (handleFootprint.width * handlePixelsPerMeter) / 2,
    halfItemDepth = (handleFootprint.depth * handlePixelsPerMeter) / 2
  return {
    corners: [
      {
        x: -1,
        y: -1,
      },
      {
        x: 1,
        y: -1,
      },
      {
        x: 1,
        y: 1,
      },
      {
        x: -1,
        y: 1,
      },
    ].map((handleDirections) => ({
      ...handleDirections,
      point: runtime.rotateLocalPoint(
        geometryItem,
        handleCenterX + handleDirections.x * halfItemWidth,
        handleCenterY + handleDirections.y * halfItemDepth,
      ),
      opposite: runtime.rotateLocalPoint(
        geometryItem,
        handleCenterX - handleDirections.x * halfItemWidth,
        handleCenterY - handleDirections.y * halfItemDepth,
      ),
    })),
    // 四条边的中点手柄（只改一个维度），与四角手柄并存。
    edges: [
      { x: 0, y: -1 },
      { x: 1, y: 0 },
      { x: 0, y: 1 },
      { x: -1, y: 0 },
    ].map((edgeDirections) => ({
      ...edgeDirections,
      point: runtime.rotateLocalPoint(
        geometryItem,
        handleCenterX + edgeDirections.x * halfItemWidth,
        handleCenterY + edgeDirections.y * halfItemDepth,
      ),
      opposite: runtime.rotateLocalPoint(
        geometryItem,
        handleCenterX - edgeDirections.x * halfItemWidth,
        handleCenterY - edgeDirections.y * halfItemDepth,
      ),
    })),
    // `rotationControlLocal`：出风口（airoutlet）的旋转手柄横置在右侧，
    // 其余物件放在上方 —— 出风口的「方向」是水平出风，竖着放会被机身挡住。
    rotationStem:
      geometryItem.type === 'airoutlet'
        ? runtime.rotateLocalPoint(geometryItem, handleCenterX + halfItemWidth, handleCenterY)
        : runtime.rotateLocalPoint(geometryItem, handleCenterX, handleCenterY - halfItemDepth),
    rotationHandle:
      geometryItem.type === 'airoutlet'
        ? runtime.rotateLocalPoint(
            geometryItem,
            handleCenterX + halfItemWidth + 17 / Math.max(runtime.appCtx.planView.zoom, 0.01),
            handleCenterY,
          )
        : runtime.rotateLocalPoint(
            geometryItem,
            handleCenterX,
            handleCenterY - halfItemDepth - 17 / Math.max(runtime.appCtx.planView.zoom, 0.01),
          ),
  }
}

export function planToWorldPoint(_runtime: StudioAppRuntime, calibrationFloor: any, planPoint: any) {
  const pixelsPerMeter = calibrationFloor?.scene?.calibration?.pixelsPerMeter || 1,
    localX = (planPoint.x - finite2(calibrationFloor?.originX, 0)) / pixelsPerMeter,
    localY = (planPoint.y - finite2(calibrationFloor?.originY, 0)) / pixelsPerMeter,
    rotationRadians = -ns2.MathUtils.degToRad(finite2(calibrationFloor?.rotation, 0))
  return {
    x: finite2(calibrationFloor?.offsetX, 0) + Math.cos(rotationRadians) * localX + Math.sin(rotationRadians) * localY,
    z: finite2(calibrationFloor?.offsetZ, 0) - Math.sin(rotationRadians) * localX + Math.cos(rotationRadians) * localY,
  }
}

export function worldToPlanPoint(_runtime: StudioAppRuntime, calibrationSourceFloor: any, worldAnchorPoint: any) {
  const inversePixelsPerMeter = calibrationSourceFloor?.scene?.calibration?.pixelsPerMeter || 1,
    inverseRotation = -ns2.MathUtils.degToRad(finite2(calibrationSourceFloor?.rotation, 0)),
    relativeX = worldAnchorPoint.x - finite2(calibrationSourceFloor?.offsetX, 0),
    relativeZ = worldAnchorPoint.z - finite2(calibrationSourceFloor?.offsetZ, 0)
  return {
    x:
      finite2(calibrationSourceFloor?.originX, 0) +
      (Math.cos(inverseRotation) * relativeX - Math.sin(inverseRotation) * relativeZ) * inversePixelsPerMeter,
    y:
      finite2(calibrationSourceFloor?.originY, 0) +
      (Math.sin(inverseRotation) * relativeX + Math.cos(inverseRotation) * relativeZ) * inversePixelsPerMeter,
  }
}

export function worldPointForFloor(
  runtime: StudioAppRuntime,
  sourcePoint: any,
  sourceFloorArg: any,
  calibratedFloor: any,
) {
  return runtime.worldToPlanPoint(calibratedFloor, runtime.planToWorldPoint(sourceFloorArg, sourcePoint))
}

export function getActiveWalls(runtime: StudioAppRuntime) {
  if (!runtime.appCtx.alignmentState) return []
  const ae3 = runtime.getActiveFloor()
  return runtime.appCtx.alignmentState.referenceFloor.scene.walls.map((segmentRecord: any) => ({
    ...segmentRecord,
    start: runtime.worldPointForFloor(segmentRecord.start, runtime.appCtx.alignmentState.referenceFloor, ae3),
    end: runtime.worldPointForFloor(segmentRecord.end, runtime.appCtx.alignmentState.referenceFloor, ae3),
  }))
}

export function startFloorAlign(runtime: StudioAppRuntime) {
  const ae4 = runtime.getActiveFloor(),
    activeFloorSequenceIndex =
      runtime.appCtx.studioProject?.floors.findIndex((activeFloorLookup: any) => activeFloorLookup.id === ae4?.id) ??
      -1,
    previousFloor =
      activeFloorSequenceIndex > 0 ? runtime.appCtx.studioProject.floors[activeFloorSequenceIndex - 1] : null
  if (!(!ae4 || !previousFloor)) {
    if (!ae4.scene.calibration || !previousFloor.scene.calibration) {
      runtime.showToast('当前层和参照层都需要先完成比例校准。', 'error')
      return
    }
    ;(runtime.appCtx.alignmentState = {
      floorId: ae4.id,
      referenceFloor: previousFloor,
      stage: 'reference',
      referencePoint: null as any,
    }),
      runtime.refreshSelection(),
      runtime.selectStudioTool('select'),
      (runtime.planCanvasElement.style.cursor = 'crosshair'),
      runtime.renderFloorList(),
      runtime.refreshStudioView(),
      runtime.showToast('先在半透明的' + previousFloor.name + '上点击一个参照点。')
  }
}

export function cancelFloorAlign(runtime: StudioAppRuntime) {
  runtime.appCtx.alignmentState &&
    ((runtime.appCtx.alignmentState = null),
    (runtime.planCanvasElement.style.cursor = ''),
    runtime.selectStudioTool('select'),
    runtime.renderFloorList(),
    runtime.refreshStudioView(),
    runtime.showToast('已取消楼层对齐。', 'success'))
}

export function isSameAlignmentFloor(runtime: StudioAppRuntime, clickedPlanPoint: any) {
  if (!runtime.appCtx.alignmentState) return false
  const ae5 = runtime.getActiveFloor()
  if (!ae5 || ae5.id !== runtime.appCtx.alignmentState.floorId) return (runtime.cancelFloorAlign(), true)
  if (runtime.appCtx.alignmentState.stage === 'reference') {
    const activeWallList = runtime.getActiveWalls(),
      snappedPoint =
        nearestWall2(clickedPlanPoint, activeWallList, 18 / runtime.appCtx.planView.zoom)?.point || clickedPlanPoint
    return (
      (runtime.appCtx.alignmentState.referencePoint = runtime.worldPointForFloor(
        snappedPoint,
        ae5,
        runtime.appCtx.alignmentState.referenceFloor,
      )),
      (runtime.appCtx.alignmentState.stage = 'current'),
      runtime.renderFloorList(),
      runtime.refreshStudioView(),
      runtime.showToast('现在点击' + ae5.name + '上的同一个位置。'),
      true
    )
  }
  const vector =
      nearestWall2(clickedPlanPoint, ae5.scene.walls, 18 / runtime.appCtx.planView.zoom)?.point || clickedPlanPoint,
    $a2 = runtime.planToWorldPoint(
      runtime.appCtx.alignmentState.referenceFloor,
      runtime.appCtx.alignmentState.referencePoint,
    )
  return (
    (ae5.originX = vector.x),
    (ae5.originY = vector.y),
    (ae5.originInitialized = true),
    (ae5.offsetX = $a2.x),
    (ae5.offsetZ = $a2.z),
    (ae5.rotation = runtime.appCtx.alignmentState.referenceFloor.rotation || 0),
    (ae5.aligned = true),
    (ae5.alignmentPending = false),
    (ae5.alignment = {
      referenceFloorId: runtime.appCtx.alignmentState.referenceFloor.id,
      referencePoint: {
        ...runtime.appCtx.alignmentState.referencePoint,
      },
      currentPoint: {
        ...vector,
      },
    }),
    (runtime.appCtx.alignmentState = null),
    (runtime.planCanvasElement.style.cursor = ''),
    runtime.selectStudioTool('select'),
    runtime.syncGlobalControls(),
    runtime.refreshStudioView(),
    runtime.requestSceneRebuild({
      force: true,
    }),
    runtime.markDocumentDirty(),
    runtime.showToast(ae5.name + '已与下层参照点对齐。', 'success'),
    true
  )
}

export function updatePreviewFloorGap(runtime: StudioAppRuntime) {
  const previewFloorGapSize = clamp2(
    finite2(runtime.previewFloorGapInput.value, runtime.appCtx.studioProject?.previewFloorGap || 3),
    0,
    20,
  )
  Math.abs(previewFloorGapSize - finite2(runtime.appCtx.studioProject?.previewFloorGap, 3)) < 0.000001 ||
    ((runtime.appCtx.studioProject.previewFloorGap = previewFloorGapSize),
    (runtime.previewFloorGapInput.value = previewFloorGapSize.toFixed(1)),
    runtime.rebuildFloorLayers(),
    runtime.markDocumentDirty())
}

export function updateUniformOverviewStack(runtime: StudioAppRuntime) {
  ;(runtime.appCtx.studioProject.uniformOverviewStack = runtime.previewFloorUniformInput.checked),
    runtime.refreshSceneRender({
      scene: true,
    }),
    runtime.markDocumentDirty()
}

export function updateExportFloorGap(runtime: StudioAppRuntime) {
  const exportFloorGap = clamp2(
    finite2(runtime.exportFloorGapInput.value, runtime.appCtx.studioProject?.exportFloorGap || 3),
    0,
    20,
  )
  Math.abs(exportFloorGap - finite2(runtime.appCtx.studioProject?.exportFloorGap, 3)) < 0.000001 ||
    ((runtime.appCtx.studioProject.exportFloorGap = exportFloorGap),
    (runtime.exportFloorGapInput.value = exportFloorGap.toFixed(1)),
    runtime.rebuildFloorLayers(),
    (runtime.exportStatusElement.textContent = '全楼层间距已设为 ' + exportFloorGap.toFixed(1) + ' m'),
    runtime.markDocumentDirty())
}

export function floorElevationFor(runtime: StudioAppRuntime, elevationFloorRef: any) {
  if (runtime.getPreviewFloorMode() !== 'all') return 0
  const elevationFloorIndex = runtime.appCtx.studioProject.floors.findIndex(
    (elevationFloorMatch: any) => elevationFloorMatch.id === elevationFloorRef?.id,
  )
  return Math.max(elevationFloorIndex, 0) * finite2(runtime.appCtx.studioProject.exportFloorGap, 3)
}
