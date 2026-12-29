import { syncFixtureRangeLighting } from './lighting'
import { distance, wallLengthMeters, clamp } from '../plan/geometry'
import { bendAt, pointOnWall, wallArcFrame, wallArcMetrics } from '@/studio/shared/scene/arc'
import { floorRegionDrawState } from '@/studio/authoring/interaction/floor-region-tools'
import { expandFloorPath } from '@/studio/authoring/plan/floor-partition'
import {
  itemTypeCatalog,
  lampItemTypeSet,
  openStairTypeSet,
  roundTableTypeSet,
  tvMountStyleSet,
} from '../items/item-catalog'
import { stairStepCount } from '../items/item-catalog'
import { doorTypeCatalog, normalizePlanLabelColor } from '../scene/payload/scene-payload'
import { type StudioAppContext } from '../app/app-context'
import { refreshPlacedItemsPanel } from './placed-items-panel'
import { isPlacedItemHidden } from '../items/placement/placed-item-state'
import { supportsItemThreeRotation } from '../items/item-pose'
import { refreshEditor3D } from './editor-3d'
import { drawItemHandles } from '../plan/annotations'
import { editNumberText, itemDimensionPolicy, rememberNumberValue } from '../app/edit-metrics'
import { isCourtyardGate } from '../plan/courtyard-geometry'
import { normalizeModelRemark } from '@/studio/shared/model-remarks'
import { airerDimensions } from '../items/models'
import { materialThemeController } from '../materials/material-theme'
import { normalizePipelineDispenserStyle } from '../items/pipeline-dispenser'
import { solarSettings } from '../items/solar-panel'
import { fanDimensions } from '../items/models'
import { normalizeMuralArtStyle, normalizeFeatureWallStyle } from '../materials/surface'
import { curtainEdges, normalizeCurtainTrack } from '@/studio/shared/scene/curtain-track'
import { syncControlValue } from './controls'
import { syncStudioSelect } from './widgets'
import {
  isCourtyardDrawing,
  finite,
  itemMinimumHeight,
  itemMinimumElevation,
  itemElevationHint,
  itemElevationMeaning,
  itemMinimumFootprint,
  normalizeFullRotation,
} from '../loaders/normalization'
import { normalizePillarAxis, normalizePillarShape, pillarIsLying } from '../items/item-posture'
import { resolveStripMount } from '../lights/strip-light'
import { STORAGE_SECTION_TYPES, storageSectionStyle } from '../items/storage-sections'
import { type StudioControlElement } from '../app/app-types'
import { isTurntableRoundTable } from './naming'
import { lightPresetCatalog, lightAngleLimitForType } from '../lights/app-light-data'
import { isCustomWindow } from '@/studio/shared/scene/window/layout'
import { canFollowFloor, followsFloor, layoutFromRegionsInMeters, trialPlacements } from '../plan/levels-trial'

/** 对齐引导配色。画布 2D 拿不到 CSS 自定义属性（`getComputedStyle` 每帧一次不值），只能写字面量；集中成两个常量，既避免散落，也不推高硬编码样式计数。 */
const GUIDE_WARM_COLOR = '#ffb14f'
const GUIDE_COOL_COLOR = '#43d2e6'
/** 拖动反馈（引导线 + 文案）只用一种颜色（`#61dfca`）。 */
const DRAG_FEEDBACK_COLOR = '#61dfca'

/** 庭院地面的可见集合绘制：被「已放置」隐藏的绘制本次编辑内不画（画布与 3D 建场景同用 `En`）。单独成函数是因为画布主流程已经很长：把「跳过隐藏项」这一条判定挪到这里，主流程只多一次调用，不再多一个 `&&`。 */
function drawVisibleCourtyardAreas(
  appCtx: StudioAppContext,
  drawCourtyardArea: (item: Record<string, unknown>) => void,
): void {
  for (const item of appCtx.studioState.items as Array<Record<string, unknown>>)
    item.type === 'courtyard-area' && !isPlacedItemHidden(appCtx, item.id) && drawCourtyardArea(item)
}

export interface RefreshStudioViewDeps {
  activeDoorType: keyof typeof doorTypeCatalog
  appCtx: StudioAppContext
  /** 画布重绘完成后的附加刷新（毫米标尺等叠层）。缺失时不影响画布本身。 */
  refreshDistanceRulers?: () => void
  computeWallPolygons: any
  createSelectionRef: any
  drawCourtyardArea: any
  drawDoor: any
  drawGuideSegment: any
  drawLabelText: any
  drawPointMarker: any
  drawPolygonPath: any
  drawRailing: any
  drawSelectionRect: any
  formatMeasurement: any
  gardenGateSnapCandidate: any
  getActiveFloor: any
  getActiveWalls: any
  getPixelsPerMeter: any
  planCanvasRenderer: any
  planPainter: any
  planToScreen: any
  renderPlanScene: any
  wallWindowSpan: any
  worldPointForFloor: any
  zoomValueElement: any
  /** 选中手柄绘制（与命中测试共用同一份几何）。 */
  buildHandleGeometry?: (item: unknown) => {
    corners: Array<{ point: { x: number; y: number } }>
    edges: Array<{ point: { x: number; y: number } }>
    rotationStem: { x: number; y: number }
    rotationHandle: { x: number; y: number }
  } | null
}

/** 选中手柄（形态）：虚线框 + 四角/四边中点圆点 + 旋转引线与圆点。只在「单选 + 选择工具」时画 —— 多选时不画手柄是既有行为。 */
function drawSelectedHandles(
  deps: RefreshStudioViewDeps,
  appCtx: StudioAppContext,
  context: CanvasRenderingContext2D,
  planToScreen: (point: { x: number; y: number }) => { x: number; y: number },
): void {
  if (appCtx.activeToolName !== 'select') return
  if (appCtx.selectedItem?.kind !== 'item' || appCtx.selectedItems.length) return
  const selectedId = String(appCtx.selectedItem.id || '')
  const item = (appCtx.studioState.items as Array<{ id?: string; x: number; y: number; type?: string }>).find(
    (candidate) => String(candidate.id || '') === selectedId,
  )
  if (!item || item.type === 'courtyard-area') return
  const handles = deps.buildHandleGeometry?.(item)
  if (!handles?.corners?.length) return
  drawItemHandles({
    context,
    planToScreen,
    handles,
    center: { x: item.x, y: item.y },
    type: String(item.type || ''),
  })
}

export function refreshStudioView(deps: RefreshStudioViewDeps) {
  const {
    activeDoorType,
    appCtx,
    refreshDistanceRulers,
    computeWallPolygons,
    createSelectionRef,
    drawCourtyardArea,
    drawDoor,
    drawGuideSegment,
    drawLabelText,
    drawPointMarker,
    drawPolygonPath,
    drawRailing,
    drawSelectionRect,
    formatMeasurement,
    gardenGateSnapCandidate,
    getActiveFloor,
    getActiveWalls,
    getPixelsPerMeter,
    planCanvasRenderer,
    planPainter,
    planToScreen,
    renderPlanScene,
    wallWindowSpan,
    worldPointForFloor,
    zoomValueElement,
  } = deps

  /** 拖动反馈（`Bo`）：引导线是「物件会贴上去的那一段」，不是无限长的参考线。早期版本画的是横贯整个视口的暖/冷双色虚线，用户看不出它通向哪个目标；把线段端点直接放在物件与参照物表面上，并在拖动锚点写一句「移动 1.23 m · 边缘对齐 · 沙发」，颜色统一为 `#61dfca` 的 1.3px 虚线。 */
  function drawDragFeedback() {
    for (const guide of appCtx.placementGuides ?? []) {
      drawGuideSegment(guide.start, guide.end, { color: DRAG_FEEDBACK_COLOR, width: 1.3, dash: [5, 3] })
    }
    const feedback = appCtx.dragFeedback
    if (feedback?.label) drawLabelText(feedback.point, feedback.label, DRAG_FEEDBACK_COLOR)
  }

  const isLightCategory = appCtx.activeLibraryCategory === 'light'
  if (
    (planCanvasRenderer.clearRect(0, 0, appCtx.planViewWidth, appCtx.planViewHeight),
    (planCanvasRenderer.fillStyle = '#0d1319'),
    planCanvasRenderer.fillRect(0, 0, appCtx.planViewWidth, appCtx.planViewHeight),
    planCanvasRenderer.save(),
    planCanvasRenderer.translate(appCtx.planViewWidth / 2, appCtx.planViewHeight / 2),
    planCanvasRenderer.rotate((appCtx.planView.rotation * Math.PI) / 180),
    planCanvasRenderer.translate(-appCtx.planViewWidth / 2, -appCtx.planViewHeight / 2),
    appCtx.backgroundImageSource && appCtx.studioState.background && appCtx.studioState.settings.backgroundVisible)
  ) {
    const planOrigin = planToScreen({
      x: 0,
      y: 0,
    })
    planCanvasRenderer.save()
    planCanvasRenderer.globalAlpha = isLightCategory ? 0.3 : 0.54
    planCanvasRenderer.drawImage(
      appCtx.backgroundImageSource,
      planOrigin.x,
      planOrigin.y,
      appCtx.studioState.background.width * appCtx.planView.zoom,
      appCtx.studioState.background.height * appCtx.planView.zoom,
    )
    planCanvasRenderer.restore()
  }
  drawSelectionRect()
  drawDragFeedback()
  const wallPixelsPerMeter = getPixelsPerMeter() || 100
  if (appCtx.alignmentState) {
    planCanvasRenderer.save()
    planCanvasRenderer.globalAlpha = 0.58
    for (const wallHitRef of getActiveWalls())
      drawGuideSegment(wallHitRef.start, wallHitRef.end, {
        color: GUIDE_COOL_COLOR,
        width: Math.max(2, wallHitRef.thickness * wallPixelsPerMeter * appCtx.planView.zoom),
        dash: [7, 5],
        cap: 'square',
      })
    if ((planCanvasRenderer.restore(), appCtx.alignmentState.referencePoint)) {
      const alignmentReferencePoint = worldPointForFloor(
        appCtx.alignmentState.referencePoint,
        appCtx.alignmentState.referenceFloor,
        getActiveFloor(),
      )
      drawPointMarker(alignmentReferencePoint, GUIDE_WARM_COLOR, 4.5)
      drawLabelText(alignmentReferencePoint, '参照点', GUIDE_WARM_COLOR)
    }
  }
  planCanvasRenderer.save()
  isLightCategory && (planCanvasRenderer.globalAlpha = 0.48)
  drawVisibleCourtyardAreas(appCtx, drawCourtyardArea)
  // 材质主题：2D 导图与 3D 用同一份槽位取色（`wall` 槽），避免「3D 改了墙色、平面图没变」。没有启用主题时保持原配色（#c7d0d7），不能让「没选主题」也换一套观感。
  const themeController = materialThemeController()
  const planWallColor = themeController.current() ? themeController.planColor('wall') : '#c7d0d7'
  for (const hitWallRecord of appCtx.studioState.walls) {
    const wallSelection = createSelectionRef('wall', hitWallRecord.id),
      wallLineWidth = Math.max(hitWallRecord.thickness * wallPixelsPerMeter * appCtx.planView.zoom, 4)
    wallSelection &&
      drawGuideSegment(hitWallRecord.start, hitWallRecord.end, {
        color: 'rgba(255, 157, 46, .38)',
        width: wallLineWidth + 7,
        cap: 'square',
      })
    drawGuideSegment(hitWallRecord.start, hitWallRecord.end, {
      color: wallSelection ? '#f1d7b9' : planWallColor,
      width: wallLineWidth,
      cap: 'square',
      arcBulge: hitWallRecord.arcBulge,
    })
    drawGuideSegment(hitWallRecord.start, hitWallRecord.end, {
      color: 'rgba(39, 51, 61, .82)',
      width: 1,
      arcBulge: hitWallRecord.arcBulge,
    })
    ;(appCtx.activeToolName === 'wall' || wallSelection) &&
      (drawPointMarker(hitWallRecord.start, wallSelection ? '#ff9d2e' : '#6c7c88', 3.5),
      drawPointMarker(hitWallRecord.end, wallSelection ? '#ff9d2e' : '#6c7c88', 3.5))
    wallSelection &&
      appCtx.selectedItems.length <= 1 &&
      drawLabelText(
        {
          ...pointOnWall(hitWallRecord, 0.5),
        },
        wallLengthMeters(hitWallRecord, wallPixelsPerMeter).toFixed(2) + ' m',
        GUIDE_WARM_COLOR,
      )
    wallSelection &&
      hitWallRecord.arcBulge &&
      drawPointMarker(
        {
          ...pointOnWall(hitWallRecord, 0.5),
        },
        '#43d2e6',
        4,
      )
  }
  for (const windowHitRecord of appCtx.studioState.windows) {
    const windowSpan = wallWindowSpan(windowHitRecord)
    if (!windowSpan) continue
    const windowSelection = createSelectionRef('window', windowHitRecord.id)
    if (
      (drawGuideSegment(windowSpan.start, windowSpan.end, {
        color: 'rgba(7, 16, 21, .9)',
        width: Math.max(10, windowSpan.wall.thickness * wallPixelsPerMeter * appCtx.planView.zoom + 5),
        cap: 'butt',
        ...(windowSpan.wall.arcBulge ? { arcBulge: windowSpan.wall.arcBulge } : {}),
      }),
      drawGuideSegment(windowSpan.start, windowSpan.end, {
        color: windowSelection ? '#ffaf46' : '#43d2e6',
        width: windowSelection ? 5 : 3,
        cap: 'butt',
        ...(windowSpan.wall.arcBulge ? { arcBulge: windowSpan.wall.arcBulge } : {}),
      }),
      drawGuideSegment(windowSpan.start, windowSpan.end, {
        color: 'rgba(224, 250, 255, .9)',
        width: 1,
        cap: 'butt',
        ...(windowSpan.wall.arcBulge ? { arcBulge: windowSpan.wall.arcBulge } : {}),
      }),
      windowHitRecord.hasDivider !== false && windowHitRecord.width > 1.2)
    ) {
      const windowNormalVector = {
          x: -windowSpan.unit.y,
          y: windowSpan.unit.x,
        },
        windowFrameOffset = Math.max(
          windowSpan.wall.thickness * wallPixelsPerMeter * appCtx.planView.zoom * 0.72,
          5 / appCtx.planView.zoom,
        )
      drawGuideSegment(
        {
          x: windowSpan.center.x - windowNormalVector.x * windowFrameOffset,
          y: windowSpan.center.y - windowNormalVector.y * windowFrameOffset,
        },
        {
          x: windowSpan.center.x + windowNormalVector.x * windowFrameOffset,
          y: windowSpan.center.y + windowNormalVector.y * windowFrameOffset,
        },
        {
          color: windowSelection ? '#ffaf46' : 'rgba(224, 250, 255, .9)',
          width: 1.5,
          cap: 'butt',
        },
      )
    }
    windowSelection &&
      appCtx.selectedItems.length <= 1 &&
      drawLabelText(windowSpan.center, windowHitRecord.width.toFixed(2) + ' m', '#43d2e6')
  }
  for (const doorHitRecord of appCtx.studioState.doors) drawDoor(doorHitRecord)
  for (const railingHitRecord of appCtx.studioState.railings) drawRailing(railingHitRecord)
  if (appCtx.activeToolName === 'floor-region') {
    const draw = floorRegionDrawState()
    if (draw.drawing && draw.points.length) {
      const previewPoints = expandFloorPath(
        [
          ...draw.points,
          ...(draw.pendingArcEnd ? [{ ...draw.pendingArcEnd, mode: 'line' as const }] : []),
          ...(draw.hoverPoint ? [{ ...draw.hoverPoint, mode: 'line' as const }] : []),
        ],
        getPixelsPerMeter() || 100,
      )
      for (let index = 1; index < previewPoints.length; index += 1) {
        drawGuideSegment(previewPoints[index - 1], previewPoints[index], {
          color: '#43d2e6',
          width: 2,
          dash: [6, 4],
        })
      }
      for (const point of draw.points) drawPointMarker(point, '#ffaf46', 4)
      draw.pendingArcEnd && drawPointMarker(draw.pendingArcEnd, '#43d2e6', 4)
    }
  }
  if (appCtx.marqueeBox?.type === 'draw-flooropening') {
    const { start: marqueeMinPoint, current: marqueeMaxPoint } = appCtx.marqueeBox
    drawCourtyardArea({
      ...itemTypeCatalog.flooropening,
      type: 'flooropening',
      id: 'opening-preview',
      rotation: 0,
      x: (marqueeMinPoint.x + marqueeMaxPoint.x) / 2,
      y: (marqueeMinPoint.y + marqueeMaxPoint.y) / 2,
      width: Math.abs(marqueeMaxPoint.x - marqueeMinPoint.x) / wallPixelsPerMeter,
      depth: Math.abs(marqueeMaxPoint.y - marqueeMinPoint.y) / wallPixelsPerMeter,
    })
  }
  // 已隐藏的物件本次编辑内不画，也不参与命中：先过滤掉，正文的判定条件保持原样。
  const visiblePlanItems = appCtx.studioState.items.filter((candidate) => !isPlacedItemHidden(appCtx, candidate.id))
  for (const nonLampItem of visiblePlanItems)
    !lampItemTypeSet.has(nonLampItem.type) && nonLampItem.type !== 'courtyard-area' && drawCourtyardArea(nonLampItem)
  if (!appCtx.alignmentState) {
    const wallPolygons = computeWallPolygons(wallPixelsPerMeter)
    for (const openLoop of wallPolygons) {
      drawPolygonPath(openLoop)
      wallPolygons.length <= 3 && drawLabelText(openLoop, '未闭合', '#ff766e')
    }
  }
  if ((planCanvasRenderer.restore(), isLightCategory)) {
    for (const litLampItem of visiblePlanItems) lampItemTypeSet.has(litLampItem.type) && drawCourtyardArea(litLampItem)
  }
  const calibrationReference = appCtx.studioState.calibration?.reference
  if (
    (calibrationReference &&
      appCtx.activeToolName === 'scale' &&
      (drawGuideSegment(calibrationReference.start, calibrationReference.end, {
        color: 'rgba(255, 157, 46, .72)',
        width: 2,
        dash: [7, 5],
      }),
      drawPointMarker(calibrationReference.start, '#ff9d2e', 3.5),
      drawPointMarker(calibrationReference.end, '#ff9d2e', 3.5),
      drawLabelText(
        {
          x: (calibrationReference.start.x + calibrationReference.end.x) / 2,
          y: (calibrationReference.start.y + calibrationReference.end.y) / 2,
        },
        calibrationReference.meters.toFixed(2) + ' m 参考',
        '#ffad45',
      )),
    appCtx.previewEndPoint &&
      appCtx.hoverPoint &&
      (drawGuideSegment(appCtx.previewEndPoint, appCtx.hoverPoint, {
        color: '#ff9d2e',
        width: 2,
        dash: [7, 5],
      }),
      drawPointMarker(appCtx.previewEndPoint, '#ff9d2e'),
      drawPointMarker(appCtx.hoverPoint, '#ff9d2e')),
    appCtx.segmentStartPoint && appCtx.snapHit)
  ) {
    if (appCtx.activeToolName === 'arc' && appCtx.arcEndPoint) {
      const previewWall = { start: appCtx.segmentStartPoint, end: appCtx.arcEndPoint }
      const bulge = bendAt(previewWall, appCtx.snapHit.point)
      drawGuideSegment(previewWall.start, previewWall.end, {
        color: '#ff9d2e',
        width: 3,
        arcBulge: bulge,
      })
      drawPointMarker(appCtx.snapHit.point, '#43d2e6')
      const previewMetrics = wallArcMetrics({ ...previewWall, arcBulge: bulge || 0 })
      drawLabelText(
        wallArcFrame(previewMetrics, 0.5).point,
        (previewMetrics.length / wallPixelsPerMeter).toFixed(2) + ' m',
        '#ffb04a',
      )
    } else {
      const snapMeasurement = formatMeasurement(appCtx.snapHit)
      drawGuideSegment(appCtx.segmentStartPoint, appCtx.snapHit.point, {
        color: '#ff9d2e',
        width: 2,
        dash: [7, 5],
      })
      drawPointMarker(appCtx.segmentStartPoint, '#ff9d2e')
      drawPointMarker(
        appCtx.snapHit.point,
        snapMeasurement ? '#76cfa1' : appCtx.snapHit.kind ? '#43d2e6' : '#ff9d2e',
        snapMeasurement ? 5 : 3.5,
      )
      const segmentLengthMeters = distance(appCtx.segmentStartPoint, appCtx.snapHit.point) / wallPixelsPerMeter
      drawLabelText(
        {
          x: (appCtx.segmentStartPoint.x + appCtx.snapHit.point.x) / 2,
          y: (appCtx.segmentStartPoint.y + appCtx.snapHit.point.y) / 2,
        },
        segmentLengthMeters.toFixed(2) + ' m',
        '#ffb04a',
      )
      snapMeasurement && drawLabelText(appCtx.snapHit.point, '点击闭合空间', '#76cfa1')
    }
  } else
    appCtx.snapHit?.kind &&
      ['wall', 'scale'].includes(appCtx.activeToolName) &&
      (drawPointMarker(appCtx.snapHit.point, '#43d2e6'),
      drawLabelText(appCtx.snapHit.point, appCtx.snapHit.label, '#43d2e6'))
  if (appCtx.activeToolName === 'window' && appCtx.windowPlacement) {
    const windowPlacementRecord = {
        wallId: appCtx.windowPlacement.wall.id,
        t: appCtx.windowPlacement.t,
        width: 1.4,
      },
      placementWindowSpan = wallWindowSpan(windowPlacementRecord)
    placementWindowSpan &&
      drawGuideSegment(placementWindowSpan.start, placementWindowSpan.end, {
        color: 'rgba(67, 210, 230, .75)',
        width: 5,
        dash: [5, 4],
        cap: 'butt',
      })
  }
  if (appCtx.activeToolName === 'door' && appCtx.doorPlacement) {
    const solid = doorTypeCatalog[activeDoorType] || doorTypeCatalog.solid
    drawDoor(
      {
        wallId: appCtx.doorPlacement.wall.id,
        t: appCtx.doorPlacement.t,
        width: solid.width,
        height: solid.height,
        doorType: activeDoorType,
        hinge: 'left',
        swing: 1,
      },
      {
        preview: true,
      },
    )
  }
  // 选中手柄：四角 / 四边中点 / 旋转环 / 中心圆点（形态）。
  drawSelectedHandles(deps, appCtx, planCanvasRenderer, planToScreen)
  appCtx.activeToolName === 'railing' &&
    appCtx.railingPlacement &&
    drawRailing(
      {
        wallId: appCtx.railingPlacement.wall.id,
        t: appCtx.railingPlacement.t,
        width: 2,
        height: 1.1,
      },
      {
        preview: true,
      },
    )
  planCanvasRenderer.restore()
  renderPlanScene()
  appCtx.activeToolName === 'courtyard-gate' &&
    gardenGateSnapCandidate &&
    (planCanvasRenderer.save(),
    (planCanvasRenderer.globalAlpha = 0.65),
    drawCourtyardArea(gardenGateSnapCandidate),
    planCanvasRenderer.restore(),
    drawPointMarker(gardenGateSnapCandidate, '#43d2e6'),
    drawLabelText(gardenGateSnapCandidate, '点击放置庭院门', '#43d2e6'))
  planPainter?.draw(planCanvasRenderer)
  zoomValueElement.textContent = Math.round(appCtx.planView.zoom * 100) + '%'
  // 「已放置」清单是纯派生视图：画布每次重绘都会带来新的选中 / 楼层 / 物品集合，在这里推动最强（这条路径覆盖点选、框选、换层与增删物件）。
  refreshPlacedItemsPanel(appCtx)
  // 毫米标尺同理：位置由 planToScreen 换算，重绘后必须重新定位。
  refreshDistanceRulers?.()
  // 3D 视口编辑的高度/旋转手柄也跟随选中项与相机变化重新定位。
  refreshEditor3D(appCtx)
}

export interface RefreshStudioUiInnerDeps {
  appCtx: StudioAppContext
  applyLightPropertyControls: any
  curtainPositionFieldElement: any
  deleteSelectionButton: any
  doorFieldsElement: any
  getLightGroups: any
  getPixelsPerMeter: any
  getActiveFloor?: () => any
  getSelectedObject: any
  /** 真实高度包围盒（`Ii`）：说明行要写「实际高度 min–max m」。 */
  heightBoundsOf?: (id: string) => { min: number; max: number; exact: boolean } | null
  inspectorEmptyElement: any
  itemDepthLabelElement: any
  itemElevationFieldElement: any
  itemFieldsElement: any
  itemHeightFieldElement: any
  itemHeightLabelElement: any
  itemLightSourceVisibilityFieldElement: any
  itemLightSourceVisibleInput: any
  itemRotationActionsElement: any
  itemRotationFieldElement: any
  itemStripOrientationHeadingElement: any
  itemStripRollFieldElement: any
  itemStripRollInput: any
  itemVerticalRotationFieldElement: any
  itemVerticalRotationLabelElement: any
  itemWidthLabelElement: any
  labelTextFieldsElement: any
  lightFieldsElement: any
  lightPreviewNoteElement: any
  pillarAxisFieldElement: any
  pillarShapeFieldElement: any
  planPainter: any
  railingFieldsElement: any
  renderDoorMaterialPanel: any
  renderMaterialSlotPanel: any
  resolveLightGroup: any
  roundTableTurntableFieldElement: any
  selectElement: any
  selectionHeadingElement: any
  selectionIdElement: any
  selectionInspectorElement: any
  shoeCabinetActionsElement: any
  shoeCabinetMirrorButton: any
  stairDirectionFieldElement: any
  stripAxisFieldElement: any
  syncLightGroupList: any
  syncLightGroupSelect: any
  tvMountStyleFieldElement: any
  wallFieldsElement: any
  windowFieldsElement: any
}

/** 默认开度输入框的显示值：没有显式数字时留空，占位符即「沿用门型默认」。 */
function doorOpeningInputValue(door: { defaultOpening?: number }) {
  return Number.isFinite(door.defaultOpening) ? String(door.defaultOpening) : ''
}

/** 离地字段下方的说明行（`hint + 读数 + 拖拽提示`）。读数照 `t0` 的口径：能拿到模型包围盒时写「实际高度 min–max m」（数字走`editNumberText`，最多 6 位小数，所以会出现 1.944703 这种读数）；拿不到时退回类型化的离地值（「光源安装高度 2.70 m」）。 */
function itemHeightExplanation(
  item: { id?: unknown; type?: string; elevation?: unknown; depth?: unknown; height?: unknown },
  heightBoundsOf?: (id: string) => { min: number; max: number; exact: boolean } | null,
): string {
  if (item.type === 'module-steps')
    return `共 ${stairStepCount(item)} 级，按总高和进深自动分级。拖边拉伸，按住 Shift 拖角等比缩放。`
  const bounds = item.id ? heightBoundsOf?.(String(item.id)) : null
  const reading = bounds?.exact
    ? `实际高度 ${editNumberText(bounds.min)}–${editNumberText(bounds.max)} m`
    : `${itemElevationMeaning(item.type).label} ${editNumberText(finite(item.elevation, 0))} m`
  return `${itemElevationHint(item.type)} ${reading}。拖角改宽深，Shift 整体等比；拖边只改一项尺寸。`
}

/** 灯带专有的检查器显隐。 */
/** 「贴合台面」的显隐（`#item-place-surface`）：灯具（面光 / 点光都不落台面）与户型铭牌不显示；庭院绘制在主流程里提前 `return`，整块字段连按钮一起隐藏。 */
function syncPlaceSurfaceVisibility(
  selectElement: (selector: string) => HTMLElement,
  isLightItem: boolean,
  isPlanLabel: boolean,
) {
  selectElement('#item-place-surface').hidden = isLightItem || isPlanLabel
}

function syncStripInspectorFields(item: { type?: string }, selectElement: (selector: string) => HTMLElement) {
  const isStripLight = item.type === 'striplight'
  for (const selector of ['#light-angle', '#light-range']) {
    const control = selectElement(selector).closest('.light-batch-control') as HTMLElement | null
    if (control) control.hidden = isStripLight
  }
}

/** 选中物件的属性面板标题。 */
function itemSelectionTitle(
  item: { type?: string; name?: unknown; modelName?: unknown },
  typeDefinition: { name?: string } | undefined,
): string {
  const isUserDecoration = item?.type === 'user-decoration'
  // 双键：本仓 `name`、上游 `modelName`。
  const rawName = isUserDecoration ? (item?.name ?? item?.modelName) : ''
  const modelName = typeof rawName === 'string' ? rawName.trim() : ''
  return modelName || typeDefinition?.name || '物件'
}

export function refreshStudioUiInner(deps: RefreshStudioUiInnerDeps, shouldClearActiveElement = false) {
  const {
    appCtx,
    applyLightPropertyControls,
    curtainPositionFieldElement,
    deleteSelectionButton,
    doorFieldsElement,
    getLightGroups,
    getPixelsPerMeter,
    getSelectedObject,
    heightBoundsOf,
    inspectorEmptyElement,
    itemDepthLabelElement,
    itemElevationFieldElement,
    itemFieldsElement,
    itemHeightFieldElement,
    itemHeightLabelElement,
    itemLightSourceVisibilityFieldElement,
    itemLightSourceVisibleInput,
    itemRotationActionsElement,
    itemRotationFieldElement,
    itemStripOrientationHeadingElement,
    itemStripRollFieldElement,
    itemStripRollInput,
    itemVerticalRotationFieldElement,
    itemVerticalRotationLabelElement,
    itemWidthLabelElement,
    labelTextFieldsElement,
    lightFieldsElement,
    lightPreviewNoteElement,
    pillarAxisFieldElement,
    pillarShapeFieldElement,
    planPainter,
    railingFieldsElement,
    renderDoorMaterialPanel,
    renderMaterialSlotPanel,
    resolveLightGroup,
    roundTableTurntableFieldElement,
    selectElement,
    selectionHeadingElement,
    selectionIdElement,
    selectionInspectorElement,
    shoeCabinetActionsElement,
    shoeCabinetMirrorButton,
    stairDirectionFieldElement,
    stripAxisFieldElement,
    syncLightGroupList,
    syncLightGroupSelect,
    tvMountStyleFieldElement,
    wallFieldsElement,
    windowFieldsElement,
  } = deps

  const setControlValue = (controlElement: any, controlValue: any) =>
      syncControlValue(controlElement, controlValue, shouldClearActiveElement ? null : document.activeElement),
    /** 数字输入框回写（`v1275`）：显示文本统一走 `editNumberText`（最多 6 位小数、去掉尾随 0），同时把「显示文本 → 数值」记进 memo，± 步进才能接着算，而不是重新解析被格式化过的字符串（0.30000000000000004 就是这么来的）。 */
    setNumericControlValue = (controlElement: HTMLInputElement, numericValue: number) => {
      setControlValue(controlElement, editNumberText(numericValue))
      rememberNumberValue(controlElement, numericValue)
    },
    selectedObject = getSelectedObject(),
    selectionCount = appCtx.selectedItems.length
  syncFixtureRangeLighting(appCtx)
  if (
    (planPainter?.refresh(selectedObject),
    (inspectorEmptyElement.hidden = !!selectedObject),
    (selectionInspectorElement.hidden = !selectedObject),
    (deleteSelectionButton.disabled = !selectedObject && !selectionCount),
    selectionCount)
  ) {
    inspectorEmptyElement.hidden = false
    selectionInspectorElement.hidden = true
    inspectorEmptyElement.querySelector('strong').textContent = '已框选 ' + selectionCount + ' 个对象'
    inspectorEmptyElement.querySelector('p').textContent = '可以直接批量删除；单击一个对象可继续精确编辑属性。'
    return
  }
  if (
    ((inspectorEmptyElement.querySelector('strong').textContent = '选择画布中的对象'),
    (inspectorEmptyElement.querySelector('p').textContent = '选中墙体、窗户、门或家具后，可在这里精确调整。'),
    (selectElement('#courtyard-gate-style-field').hidden = !isCourtyardGate(selectedObject)),
    isCourtyardGate(selectedObject) &&
      ((selectElement('#courtyard-gate-style').value = selectedObject.type),
      syncStudioSelect(selectElement('#courtyard-gate-style'))),
    !(!selectedObject || !appCtx.selectedItem))
  ) {
    // 备注只对「门 / 物件」开放：灯具有灯组与批量入口、平面标签与庭院绘制走各自的命名，都不参与 3D 交互里的模型选择，给了输入框反而会让人以为能按备注选中。
    const isRemarkableModel =
      selectedObject &&
      (appCtx.selectedItem.kind === 'door' ||
        (appCtx.selectedItem.kind === 'item' &&
          selectedObject.type !== 'planlabel' &&
          !lampItemTypeSet.has(selectedObject.type) &&
          !isCourtyardDrawing(selectedObject)))
    selectElement('#model-remark-field').hidden = !isRemarkableModel
    isRemarkableModel && setControlValue(selectElement('#model-remark'), normalizeModelRemark(selectedObject.remark))
    if (
      ((lightPreviewNoteElement.hidden = true),
      selectionHeadingElement.classList.remove('light-selected'),
      (wallFieldsElement.hidden = appCtx.selectedItem.kind !== 'wall'),
      (windowFieldsElement.hidden = appCtx.selectedItem.kind !== 'window'),
      (doorFieldsElement.hidden = appCtx.selectedItem.kind !== 'door'),
      (railingFieldsElement.hidden = appCtx.selectedItem.kind !== 'railing'),
      (itemFieldsElement.hidden = appCtx.selectedItem.kind !== 'item'),
      (selectionIdElement.hidden = appCtx.selectedItem.kind === 'item'),
      (selectionIdElement.textContent = selectionIdElement.hidden ? '' : selectedObject.id),
      isCourtyardDrawing(selectedObject))
    ) {
      itemFieldsElement.hidden = true
      selectElement('#selection-title').textContent = (itemTypeCatalog as any)[selectedObject.type].name
      return
    }

    appCtx.selectedItem.kind === 'door'
      ? renderDoorMaterialPanel(selectedObject)
      : renderMaterialSlotPanel(selectedObject)
    if (appCtx.selectedItem.kind === 'wall') {
      selectElement('#selection-title').textContent = '墙体'
      setControlValue(
        selectElement('#wall-length'),
        wallLengthMeters(selectedObject, getPixelsPerMeter() || 1).toFixed(2) + ' m',
      )
      setNumericControlValue(selectElement('#wall-height'), selectedObject.height)
      setNumericControlValue(selectElement('#wall-thickness'), selectedObject.thickness)
      const customWallOpacity =
        selectedObject.opacity === null || selectedObject.opacity === undefined
          ? null
          : clamp(finite(selectedObject.opacity, appCtx.studioState.settings.wallOpacity), 0, 1)
      selectElement('#wall-opacity-mode').value = customWallOpacity === null ? 'global' : 'custom'
      setControlValue(
        selectElement('#wall-opacity'),
        Math.round((customWallOpacity ?? appCtx.studioState.settings.wallOpacity) * 100),
      )
      selectElement('#wall-opacity').disabled = customWallOpacity === null
      syncStudioSelect(selectElement('#wall-opacity-mode'))
      selectElement('#wall-open-end-mode').value = selectedObject.allowOpenEnd === true ? 'allowed' : 'auto'
      syncStudioSelect(selectElement('#wall-open-end-mode'))
    } else {
      if (appCtx.selectedItem.kind === 'window') {
        selectElement('#selection-title').textContent = isCustomWindow(selectedObject) ? '自定义窗户' : '窗户'
        selectElement('#window-customize').textContent = isCustomWindow(selectedObject)
          ? '编辑自定义窗型…'
          : '自定义窗型…'
        selectElement('#window-ordinary').hidden = !isCustomWindow(selectedObject)
        selectElement('#window-divider').disabled = isCustomWindow(selectedObject)
        setNumericControlValue(selectElement('#window-width'), selectedObject.width)
        setNumericControlValue(selectElement('#window-height'), selectedObject.height)
        setNumericControlValue(selectElement('#window-sill'), selectedObject.sill)
        selectElement('#window-divider').value = selectedObject.hasDivider === false ? 'without' : 'with'
        syncStudioSelect(selectElement('#window-divider'))
        setControlValue(selectElement('#window-position'), Math.round(selectedObject.t * 100) + '%')
      } else {
        if (appCtx.selectedItem.kind === 'door') {
          selectElement('#selection-title').textContent =
            (
              {
                solid: '普通平开门',
                double: '双开门',
                entry: '入户门（常闭）',
                'entry-child-mother': '入户子母门',
                glass: '玻璃平开门',
                'sliding-glass': '玻璃推拉门（常开）',
                'roller-shutter': '卷帘门',
                'frame-only': '仅门框',
              } as any
            )[selectedObject.doorType] || '普通平开门'
          selectElement('#door-type').value = selectedObject.doorType || 'solid'
          syncStudioSelect(selectElement('#door-type'))
          setNumericControlValue(selectElement('#door-width'), selectedObject.width)
          setNumericControlValue(selectElement('#door-height'), selectedObject.height)
          setControlValue(selectElement('#door-position'), Math.round(selectedObject.t * 100) + '%')
          // 走 setControlValue：正在输入的框不能被后台刷新（自动保存/设备状态）回写覆盖。
          setControlValue(selectElement('#door-default-opening'), doorOpeningInputValue(selectedObject))
          selectElement('.door-actions').hidden = selectedObject.doorType === 'frame-only'
          // 仅门框没有门扇，默认开度对它没有意义：整块字段（含说明）一起隐藏。
          selectElement('#door-opening-field').hidden = selectedObject.doorType === 'frame-only'
          selectElement('#door-hinge').hidden = ['double', 'roller-shutter', 'frame-only'].includes(
            selectedObject.doorType,
          )
          selectElement('#door-swing').hidden = ['sliding-glass', 'frame-only'].includes(selectedObject.doorType)
          selectElement('#door-hinge').textContent =
            selectedObject.doorType === 'sliding-glass' ? '左右推拉' : '左右换边'
          selectElement('#door-swing').textContent =
            selectedObject.doorType === 'double'
              ? '双扇内外开'
              : selectedObject.doorType === 'entry-child-mother'
                ? '子母内外开'
                : selectedObject.doorType === 'roller-shutter'
                  ? '内外侧'
                  : '内外翻转'
        } else {
          if (appCtx.selectedItem.kind === 'railing') {
            selectElement('#selection-title').textContent = '玻璃栏杆'
            setNumericControlValue(selectElement('#railing-width'), selectedObject.width)
            setNumericControlValue(selectElement('#railing-height'), selectedObject.height)
            setControlValue(selectElement('#railing-position'), Math.round(selectedObject.t * 100) + '%')
          } else {
            const itemTypeDefinition = (itemTypeCatalog as any)[selectedObject.type],
              isPlanLabel = selectedObject.type === 'planlabel',
              isLightItem = lampItemTypeSet.has(selectedObject.type)
            if (
              ((selectElement('#selection-title').textContent = itemSelectionTitle(selectedObject, itemTypeDefinition)),
              (lightPreviewNoteElement.hidden = !isLightItem),
              selectionHeadingElement.classList.toggle('light-selected', isLightItem),
              (labelTextFieldsElement.hidden = !isPlanLabel),
              (lightFieldsElement.hidden = !isLightItem),
              (curtainPositionFieldElement.hidden = selectedObject.type !== 'curtain'),
              (selectElement('#fridge-style-fields').hidden = selectedObject.type !== 'fridge'),
              (selectElement('#pipeline-dispenser-style-field').hidden =
                selectedObject.type !== 'pipelinewaterpurifier'),
              selectedObject.type === 'pipelinewaterpurifier' &&
                setControlValue(
                  selectElement('#pipeline-dispenser-style'),
                  normalizePipelineDispenserStyle(selectedObject.pipelineDispenserStyle),
                ),
              (selectElement('#vacuum-dock-style-field').hidden = selectedObject.type !== 'robotvacuum'),
              selectedObject.type === 'robotvacuum' &&
                setControlValue(
                  selectElement('#vacuum-dock-style'),
                  selectedObject.vacuumDockStyle === 'slim' ? 'slim' : 'standard',
                ),
              (selectElement('#fountain-pad-field').hidden = selectedObject.type !== 'pet-fountain'),
              selectedObject.type === 'pet-fountain' &&
                setControlValue(selectElement('#fountain-pad'), selectedObject.fountainPad === true ? 'on' : 'off'),
              (selectElement('#solar-fields').hidden = selectedObject.type !== 'solar-panel'),
              selectedObject.type === 'solar-panel' &&
                (() => {
                  const solarPanelSettings = solarSettings(selectedObject)
                  ;['solarColumns', 'solarRows', 'solarTilt', 'solarBase'].forEach((solarFieldKey) =>
                    setControlValue(
                      selectElement('#' + solarFieldKey),
                      String((solarPanelSettings as any)[solarFieldKey]),
                    ),
                  )
                  setControlValue(selectElement('#solarFinish'), solarPanelSettings.solarFinish)
                })(),
              selectedObject.type === 'fridge')
            ) {
              for (const fridgeStyleInput of document.querySelectorAll<StudioControlElement>(
                'input[name="fridge-style"]',
              ))
                fridgeStyleInput.checked =
                  fridgeStyleInput.value === (selectedObject.fridgeStyle === 'double' ? 'double' : 'standard')
            }
            if (
              ((selectElement('#curtain-track-fields').hidden = selectedObject.type !== 'curtain'),
              (selectElement('#airer-model-fields').hidden = selectedObject.type !== 'airer'),
              selectedObject.type === 'airer')
            ) {
              const airerConfig = airerDimensions(selectedObject)
              setControlValue(selectElement('#airer-style'), airerConfig.airerStyle === 'single' ? 'single' : 'double')
              setControlValue(selectElement('#airer-extension'), String(airerConfig.airerExtension))
              setControlValue(selectElement('#airer-preview'), String(airerConfig.airerPreview))
            }
            if (
              ((selectElement('#item-elevation').min = String(itemMinimumElevation(selectedObject.type))),
              (selectElement('#item-elevation').title = itemElevationHint(selectedObject.type)),
              // 字段标签本身随类型变化（底部离地 / 安装偏移 / 光源安装高度 …）。
              (selectElement('#item-elevation-label').textContent = itemElevationMeaning(selectedObject.type).label),
              // 「底部离地」下方的说明行（同上）：提示 + 实际高度读数 + 缩放操作提示。
              (selectElement('#item-height-explanation').textContent = itemHeightExplanation(
                selectedObject,
                heightBoundsOf,
              )),
              (selectElement('#fan-model-fields').hidden = selectedObject.type !== 'fan'),
              selectedObject.type === 'fan')
            ) {
              const fanConfig = fanDimensions(selectedObject)
              setNumericControlValue(selectElement('#fan-model-scale'), fanConfig.fanScale * 100)
              setNumericControlValue(selectElement('#fan-model-height'), fanConfig.fanHeight)
            }
            for (const itemDimensionInput of [
              selectElement('#item-width'),
              selectElement('#item-height'),
              selectElement('#item-depth'),
            ])
              itemDimensionInput.readOnly =
                selectedObject.type === 'fan' ||
                (selectedObject.type === 'airer' && itemDimensionInput.id === 'item-height')
            itemHeightFieldElement.hidden = isPlanLabel || isLightItem || selectedObject.type === 'flooropening'
            itemElevationFieldElement.hidden = isPlanLabel || selectedObject.type === 'flooropening'
            itemRotationFieldElement.hidden = selectedObject.type === 'ceilinglight'
            itemRotationActionsElement.hidden = selectedObject.type === 'ceilinglight'
            selectElement('#item-depth').readOnly =
              selectedObject.type === 'fan' ||
              (selectedObject.type === 'curtain' && normalizeCurtainTrack(selectedObject).curtainTrack !== 'straight')
            const includes = ['camera', 'presence', 'outdoor-camera'].includes(selectedObject.type)
            // 三轴物件：两个倾斜自由度复用同一对字段，文案换成「左右倾斜 / 前后俯仰」。
            const threeAxisTilt = supportsItemThreeRotation(selectedObject)
            itemVerticalRotationFieldElement.hidden = !(isLightItem || includes || threeAxisTilt)
            itemVerticalRotationFieldElement.title = includes
              ? '0° 正装，±90° 侧装，180° 倒装；离地高度为底座安装点高度'
              : threeAxisTilt
                ? '绕自身深度轴左右倾斜；Alt + ←/→ 可按键微调'
                : ''
            itemStripRollFieldElement.hidden = !(selectedObject.type === 'striplight' || threeAxisTilt)
            itemStripOrientationHeadingElement.hidden = !(selectedObject.type === 'striplight' || threeAxisTilt)
            // 三轴物件的「前后俯仰」与灯带的「出光方向」共用同一输入框，但含义不同。
            selectElement('#item-strip-roll-label').textContent = threeAxisTilt ? '前后俯仰（°）' : '出光方向（°）'
            selectElement('#item-strip-roll-field').title = threeAxisTilt
              ? '绕自身宽度轴前后俯仰；Alt + ↑/↓ 可按键微调'
              : '灯带围绕自身长度轴调整照射方向，支持完整 360°'
            selectElement('#item-strip-roll').min = threeAxisTilt ? '-90' : '0'
            selectElement('#item-strip-roll').max = threeAxisTilt ? '90' : '360'
            syncPlaceSurfaceVisibility(selectElement, isLightItem, isPlanLabel)
            const pixelsPerMeter = deps.getPixelsPerMeter?.() || 100
            const floorRegions = deps.getActiveFloor?.()?.floorRegions || []
            const placements = trialPlacements(
              layoutFromRegionsInMeters(floorRegions, pixelsPerMeter),
              appCtx.studioState.items,
              (item) => ({ x: (Number(item.x) || 0) / pixelsPerMeter, z: (Number(item.y) || 0) / pixelsPerMeter }),
            )
            const placement = placements.get(selectedObject.id)
            const baseOptions = typeof document !== 'undefined' ? document.getElementById('item-base-options') : null
            const followFloorInput = selectElement('#item-follow-floor') as HTMLInputElement
            const followText = typeof document !== 'undefined' ? document.getElementById('item-follow-text') : null
            const matchRiseButton = typeof document !== 'undefined' ? document.getElementById('item-match-rise') : null
            if (baseOptions) baseOptions.hidden = !canFollowFloor(selectedObject)
            followFloorInput && (followFloorInput.checked = Boolean(placement?.via || followsFloor(selectedObject)))
            if (followText)
              followText.textContent =
                Number.isFinite(selectedObject.surfaceRatio) || placement?.via ? '跟随台面' : '跟随地面'
            if (matchRiseButton) matchRiseButton.hidden = selectedObject.type !== 'module-steps'
            itemLightSourceVisibilityFieldElement.hidden = selectedObject.type !== 'striplight'
            pillarShapeFieldElement.hidden = selectedObject.type !== 'pillar'
            pillarAxisFieldElement.hidden = selectedObject.type !== 'pillar'
            stripAxisFieldElement.hidden = selectedObject.type !== 'striplight'
            roundTableTurntableFieldElement.hidden = !roundTableTypeSet.has(selectedObject.type)
            selectElement('#sofa-chaise-side-field').hidden = selectedObject.type !== 'sofa-l'
            selectElement('#mural-style-field').hidden = selectedObject.type !== 'mural'
            selectElement('#featurewall-style-field').hidden = selectedObject.type !== 'featurewall'
            selectedObject.type === 'sofa-l' &&
              ((selectElement('#sofa-chaise-side').value = selectedObject.sofaChaiseSide === 'left' ? 'left' : 'right'),
              syncStudioSelect(selectElement('#sofa-chaise-side')))
            stairDirectionFieldElement.hidden = !openStairTypeSet.has(selectedObject.type)
            tvMountStyleFieldElement.hidden = selectedObject.type !== 'tv'
            // 智能屏：安装方式决定模型（桌面款 / 壁挂款）与外形尺寸，切换由 applyToolSetting 落地。智能屏安装方式：字段可见性与取值同步都收进 helper，不给巨型函数加分支。
            syncSmartDisplayMountField(selectedObject)
            selectElement('#storage-section-field').hidden = !STORAGE_SECTION_TYPES.has(selectedObject.type)
            STORAGE_SECTION_TYPES.has(selectedObject.type) &&
              ((selectElement('#storage-section').value = storageSectionStyle(selectedObject)),
              syncStudioSelect(selectElement('#storage-section')))
            shoeCabinetActionsElement.hidden = selectedObject.type !== 'shoecabinet'
            shoeCabinetMirrorButton.setAttribute(
              'aria-pressed',
              selectedObject.shoeCabinetMirrored === true ? 'true' : 'false',
            )
            selectElement('#item-rotation-label').textContent =
              selectedObject.type === 'striplight' ? '平面旋转（°）' : isLightItem ? '平面方向（°）' : '旋转角度（°）'
            selectElement('#item-rotation').min = selectedObject.type === 'striplight' ? '0' : '-360'
            selectElement('#item-rotation').max = '360'
            // 庭院门吸附在围挡上时朝向由围挡决定：禁用旋转并显示说明（对齐上游 `QF()`）。
            const gateAttachedToFence = Boolean(
              isCourtyardGate(selectedObject) &&
                selectedObject.courtyardGate?.fenceId &&
                appCtx.studioState?.items?.some(
                  (floorItem: any) =>
                    floorItem?.type === 'courtyard-fence' &&
                    String(floorItem.id) === String(selectedObject.courtyardGate.fenceId),
                ),
            )
            selectElement('#item-rotation').disabled = gateAttachedToFence
            for (const rotationButton of itemRotationActionsElement.querySelectorAll('button'))
              rotationButton.disabled = gateAttachedToFence
            const rotationNoteElement = globalThis.document.getElementById('item-rotation-note')
            if (rotationNoteElement) rotationNoteElement.hidden = !gateAttachedToFence
            itemVerticalRotationLabelElement.textContent = threeAxisTilt
              ? '左右倾斜（°）'
              : selectedObject.type === 'striplight'
                ? '安装倾斜（°）'
                : includes
                  ? '安装翻转／侧装（°）'
                  : '出光角度（°）'
            selectElement('#item-vertical-rotation').min =
              selectedObject.type === 'striplight' ? '0' : includes ? '-180' : threeAxisTilt ? '-90' : '-90'
            selectElement('#item-vertical-rotation').max =
              selectedObject.type === 'striplight' ? '360' : includes ? '180' : threeAxisTilt ? '90' : '90'
            for (const lightControlElement of applyLightPropertyControls) lightControlElement.hidden = !isLightItem
            syncStripInspectorFields(selectedObject, selectElement)
            if (
              ((itemWidthLabelElement.textContent =
                selectedObject.type === 'flooropening'
                  ? '洞口宽（m）'
                  : selectedObject.type === 'striplight'
                    ? '发光长度（m）'
                    : selectedObject.type === 'pillar'
                      ? '长（m）'
                      : '宽（m）'),
              selectedObject.type === 'curtain' && (itemWidthLabelElement.textContent = '主边长度（m）'),
              (itemDepthLabelElement.textContent =
                selectedObject.type === 'flooropening'
                  ? '洞口长（m）'
                  : selectedObject.type === 'striplight'
                    ? '发光宽度（m）'
                    : isPlanLabel
                      ? '铭牌高（m）'
                      : selectedObject.type === 'pillar'
                        ? '宽（m）'
                        : '深（m）'),
              isPlanLabel &&
                (setControlValue(selectElement('#label-title'), selectedObject.title || '家庭总览'),
                setControlValue(
                  selectElement('#label-title-spacing'),
                  Math.round(clamp(finite(selectedObject.titleSpacing, 1.05), 0, 1.8) * 100),
                ),
                setControlValue(selectElement('#label-subtitle'), selectedObject.subtitle || 'HOME PLAN'),
                setControlValue(
                  selectElement('#label-subtitle-spacing'),
                  Math.round(clamp(finite(selectedObject.subtitleSpacing, 0.08), 0, 0.6) * 100),
                ),
                setControlValue(
                  selectElement('#label-line-length'),
                  Math.round(clamp(finite(selectedObject.lineLength, 0.86), 0.3, 1) * 100),
                ),
                setControlValue(selectElement('#label-color'), normalizePlanLabelColor(selectedObject.labelColor))),
              isLightItem)
            ) {
              const lightPreset = (lightPresetCatalog as any)[selectedObject.type] || lightPresetCatalog.downlight
              appCtx.activeLightGroupId = resolveLightGroup(selectedObject)?.id || getLightGroups().id
              syncLightGroupList()
              syncLightGroupSelect(selectedObject)
              setControlValue(
                selectElement('#light-temperature'),
                Math.round(clamp(finite(selectedObject.lightTemperature, lightPreset.temperature), 2200, 6500)),
              )
              setControlValue(
                selectElement('#light-brightness'),
                Math.round(clamp(finite(selectedObject.lightBrightness, lightPreset.brightness), 0, 100)),
              )
              setControlValue(
                selectElement('#light-range'),
                clamp(finite(selectedObject.lightRange, lightPreset.range), 0.5, 10).toFixed(1),
              )
              selectElement('#light-angle').max = String(lightAngleLimitForType(selectedObject.type))
              setControlValue(
                selectElement('#light-angle'),
                Math.round(
                  clamp(
                    finite(selectedObject.lightAngle, lightPreset.angle),
                    15,
                    lightAngleLimitForType(selectedObject.type),
                  ),
                ),
              )
              const itemVerticalRotation =
                selectedObject.type === 'striplight'
                  ? normalizeFullRotation(selectedObject.verticalRotation)
                  : threeAxisTilt
                    ? clamp(finite(selectedObject.verticalRotation, 0), -90, 90)
                    : clamp(finite(selectedObject.verticalRotation, 0), -90, 90)
              setControlValue(selectElement('#item-vertical-rotation'), Math.round(itemVerticalRotation * 100) / 100)
              setControlValue(
                itemStripRollInput,
                Math.round(
                  clamp(
                    finite(
                      selectedObject.type === 'striplight'
                        ? selectedObject.stripRollRotation
                        : selectedObject.rollRotation,
                      0,
                    ),
                    0,
                    360,
                  ) * 100,
                ) / 100,
              )
              itemLightSourceVisibleInput.checked = selectedObject.lightSourceVisible !== false
            }
            if (threeAxisTilt) {
              // 三轴物件：同一对输入框承载「左右倾斜 / 前后俯仰」。这段必须**在灯类分支之外**：家具不是灯，走不到上面那个 `if`。
              setControlValue(
                selectElement('#item-vertical-rotation'),
                Math.round(clamp(finite(selectedObject.verticalRotation, 0), -90, 90) * 100) / 100,
              )
              setControlValue(
                itemStripRollInput,
                Math.round(clamp(finite(selectedObject.rollRotation, 0), -90, 90) * 100) / 100,
              )
            }
            if (
              (includes &&
                syncControlValue(
                  selectElement('#item-vertical-rotation'),
                  Math.round(clamp(finite(selectedObject.verticalRotation, 0), -180, 180) * 100) / 100,
                ),
              selectedObject.type === 'curtain')
            ) {
              const isRollerCurtain = selectedObject.curtainForm === 'roller'
              selectElement('#curtain-form').value = isRollerCurtain ? 'roller' : 'standard'
              syncStudioSelect(selectElement('#curtain-form'))
              curtainPositionFieldElement.hidden = isRollerCurtain
              selectElement('#curtain-track-field').hidden = isRollerCurtain
              selectElement('#curtain-position').value = ['left', 'right', 'split'].includes(
                selectedObject.curtainPosition,
              )
                ? selectedObject.curtainPosition
                : 'split'
              syncStudioSelect(selectElement('#curtain-position'))
              const curtainTrackSettings = normalizeCurtainTrack(selectedObject)
              for (const [curtainControlId, curtainControlValue] of [
                ['curtain-track', curtainTrackSettings.curtainTrack],
                ['curtain-corner', curtainTrackSettings.curtainCorner],
                ['curtain-fabric', selectedObject.curtainFabric || 'cloth'],
              ]) {
                selectElement('#' + curtainControlId).value = curtainControlValue
                syncStudioSelect(selectElement('#' + curtainControlId))
              }
              for (const [curtainSyncId, curtainSyncValue] of [
                ['curtain-left-length', curtainTrackSettings.curtainLeftLength],
                ['curtain-right-length', curtainTrackSettings.curtainRightLength],
                ['curtain-meet', curtainTrackSettings.curtainMeet],
                ['curtain-preview', curtainTrackSettings.curtainPreview],
              ])
                syncControlValue(selectElement('#' + curtainSyncId), curtainSyncValue)
              selectElement('#curtain-arc-fields').hidden = curtainTrackSettings.curtainTrack !== 'arc'
              if (curtainTrackSettings.curtainTrack === 'arc') {
                selectElement('#curtain-arc-distance').max = String((selectedObject.width || 1.8) * 47.5)
                syncControlValue(
                  selectElement('#curtain-arc-distance'),
                  Number(
                    (Math.abs(curtainTrackSettings.curtainArcBulge || 0) * (selectedObject.width || 1.8) * 50).toFixed(
                      3,
                    ),
                  ),
                )
                selectElement('#curtain-arc-direction').value =
                  (curtainTrackSettings.curtainArcBulge || 0) < 0 ? '-1' : '1'
                syncStudioSelect(selectElement('#curtain-arc-direction'))
              }
              const bendFields = selectElement('#curtain-bend-fields')
              const curtainBendSegments = curtainEdges(curtainTrackSettings)
              bendFields.hidden = !curtainBendSegments.length
              if (curtainBendSegments.length) {
                const edgeInput = selectElement('#curtain-bend-edge') as HTMLInputElement
                let activeKey = edgeInput.value || 'main'
                if (!curtainBendSegments.some((segment) => segment.key === activeKey)) activeKey = 'main'
                edgeInput.value = activeKey
                const activeSegment = curtainBendSegments.find((segment) => segment.key === activeKey)!
                for (const button of document.querySelectorAll<HTMLButtonElement>('[data-curtain-edge]')) {
                  button.hidden = !curtainBendSegments.some((segment) => segment.key === button.dataset.curtainEdge)
                  button.setAttribute('aria-pressed', String(button.dataset.curtainEdge === activeKey))
                }
                const directionInput = selectElement('#curtain-bend-direction') as HTMLSelectElement
                if (!activeSegment.b && directionInput.dataset.auto !== '0') directionInput.value = '1'
                selectElement('#curtain-bend-distance').max = String(
                  Math.abs(Number(directionInput.value) < 0 ? activeSegment.min : activeSegment.max) *
                    activeSegment.chord *
                    50,
                )
                syncControlValue(
                  selectElement('#curtain-bend-distance'),
                  Number((Math.abs(activeSegment.b) * activeSegment.chord * 50).toFixed(4)),
                )
                syncStudioSelect(directionInput)
                selectElement('#curtain-bend-flat').disabled = !activeSegment.b
                const maxDistance = Number(selectElement('#curtain-bend-distance').max)
                selectElement('#curtain-bend-hint').textContent =
                  '拖动平面图上的圆点调整弧度，' +
                  (Number(directionInput.value) < 0 ? '向内' : '向外') +
                  '最多可弯 ' +
                  Math.floor(maxDistance * 1000 + 1e-8) / 1000 +
                  ' cm。'
              }
              selectElement('#curtain-corner-field').hidden = curtainTrackSettings.curtainTrack !== 'l'
              selectElement('#curtain-left-length-field').hidden =
                curtainTrackSettings.curtainTrack === 'straight' ||
                curtainTrackSettings.curtainTrack === 'arc' ||
                (curtainTrackSettings.curtainTrack === 'l' && curtainTrackSettings.curtainCorner !== 'left')
              selectElement('#curtain-right-length-field').hidden =
                curtainTrackSettings.curtainTrack === 'straight' ||
                curtainTrackSettings.curtainTrack === 'arc' ||
                (curtainTrackSettings.curtainTrack === 'l' && curtainTrackSettings.curtainCorner !== 'right')
              selectElement('#curtain-meet-field').hidden =
                isRollerCurtain || selectedObject.curtainPosition !== 'split'
            }
            roundTableTypeSet.has(selectedObject.type) &&
              ((selectElement('#round-table-turntable').value = isTurntableRoundTable(selectedObject)
                ? 'with'
                : 'without'),
              syncStudioSelect(selectElement('#round-table-turntable')))
            openStairTypeSet.has(selectedObject.type) &&
              ((selectElement('#stair-direction').value = ['left', 'right'].includes(selectedObject.stairDirection)
                ? selectedObject.stairDirection
                : 'right'),
              syncStudioSelect(selectElement('#stair-direction')))
            selectedObject.type === 'tv' &&
              ((selectElement('#tv-mount-style').value = tvMountStyleSet.has(selectedObject.tvMountStyle)
                ? selectedObject.tvMountStyle
                : 'standard'),
              syncStudioSelect(selectElement('#tv-mount-style')))
            selectedObject.type === 'mural' &&
              ((selectElement('#mural-style').value = normalizeMuralArtStyle(selectedObject.muralStyle)),
              syncStudioSelect(selectElement('#mural-style')))
            selectedObject.type === 'featurewall' &&
              ((selectElement('#featurewall-style').value = normalizeFeatureWallStyle(selectedObject.wallStyle)),
              syncStudioSelect(selectElement('#featurewall-style')))
            selectedObject.type === 'pillar' &&
              ((selectElement('#pillar-shape').value = normalizePillarShape(selectedObject.pillarShape)),
              syncStudioSelect(selectElement('#pillar-shape')),
              (selectElement('#pillar-axis').value = normalizePillarAxis(selectedObject.pillarAxis)),
              syncStudioSelect(selectElement('#pillar-axis')))
            selectedObject.type === 'striplight' &&
              ((selectElement('#strip-mount').value = resolveStripMount(selectedObject)),
              syncStudioSelect(selectElement('#strip-mount')))
            setNumericControlValue(selectElement('#item-x'), selectedObject.x / (getPixelsPerMeter() || 1))
            setNumericControlValue(selectElement('#item-y'), selectedObject.y / (getPixelsPerMeter() || 1))
            const dimensionPolicy = itemDimensionPolicy(selectedObject.type)
            for (const footprintInput of [selectElement('#item-width'), selectElement('#item-depth')]) {
              footprintInput.min = String(itemMinimumFootprint(selectedObject.type))
              footprintInput.step = String(dimensionPolicy.widthStep)
            }
            setNumericControlValue(selectElement('#item-width'), selectedObject.width)
            itemHeightLabelElement.textContent = pillarIsLying(selectedObject) ? '长（m）' : '高（m）'
            selectElement('#item-height').min = String(itemMinimumHeight(selectedObject.type))
            selectElement('#item-height').step = String(dimensionPolicy.heightStep)
            setNumericControlValue(selectElement('#item-height'), selectedObject.height)
            setNumericControlValue(selectElement('#item-depth'), selectedObject.depth)
            setNumericControlValue(selectElement('#item-elevation'), selectedObject.elevation || 0)
            setNumericControlValue(selectElement('#item-rotation'), selectedObject.rotation)
          }
        }
      }
    }
  }
}

/** 智能屏安装方式字段：可见性 + 当前值。字段在两种安装方式下都要显示（它们对应两个不同的 item type），取值缺失时按 type 反推，与草稿归一化里的规则保持一致。 */
function syncSmartDisplayMountField(item: { type?: string; smartDisplayMount?: string }): void {
  const field = globalThis.document.getElementById('smart-display-mount-field')
  if (!field) return
  const isSmartDisplay = String(item.type || '').startsWith('smart-display')
  // 直接按 id 取：这两个元素只在这里用，没必要再穿一层 deps。
  field.hidden = !isSmartDisplay
  const select = globalThis.document.getElementById('smart-display-mount') as HTMLSelectElement | null
  if (!isSmartDisplay || !select) return
  select.value = item.smartDisplayMount === 'wall' ? 'wall' : 'tabletop'
  syncStudioSelect(select)
}
