import { mountDeviceGroundShadow } from '../../core/stage/device-ground-shadow'
import {
  boundedVacuumMapPoint,
  roborockFloorOffset,
  vacuumFloorPoint,
  vacuumMapPoint,
  vacuumPoint,
  type VacuumPoint,
} from './vacuum-coordinates'
import {
  disposeVacuumFrame,
  drawDreameTrace,
  loadDreameTrace,
  loadVacuumFrame,
  type VacuumFrame,
} from './vacuum-map-frame'
import { domElement } from '@/studio/shared/util/dom'
import { createSvgElement as createSvgElementFromFactory } from '@/studio/shared/util/dom'
import { createConfigurationFeedback } from '../../config/configuration-feedback'
import {
  vacuumStatus as resolveVacuumStatus,
  vacuumMapAvailable as N,
  vacuumMapRequestable as R,
  vacuumMapSource as resolveVacuumMapSource,
  createVacuumMapImageLoader,
} from '@/studio/shared/device'
import { isArcWall, wallArcMetrics, wallPlanPoints } from '@/studio/shared/scene/arc'

function planFurniture(
  plan: {
    pixelsPerMeter?: number | string
    items?: {
      id?: string
      name?: string
      type?: string
      color?: string
      x?: number
      y?: number
      width?: number
      depth?: number
      rotation?: number
    }[]
  } = {},
) {
  const pixelsPerMeter = Number(plan.pixelsPerMeter) > 0 ? Number(plan.pixelsPerMeter) : 1,
    excludedFurnitureTypeSet = new Set([
      'downlight',
      'ceilinglight',
      'striplight',
      'camera',
      'presence',
      'flooropening',
      'label',
    ])
  return (plan.items || [])
    .filter(
      (planItem) =>
        !excludedFurnitureTypeSet.has(planItem.type!) &&
        [planItem.x, planItem.y, planItem.width, planItem.depth].every(Number.isFinite) &&
        planItem.width! > 0 &&
        planItem.depth! > 0,
    )
    .map((furniture) => ({
      ...furniture,
      width: furniture.width! * pixelsPerMeter,
      depth: furniture.depth! * pixelsPerMeter,
      rotation: Number(furniture.rotation) || 0,
    }))
}
export function openVacuumMapEditor({
  item: vacuumItem,
  floor: floor,
  onSave: saveHandler,
  getMapState: getMapState = () => null,
  getVacuumState: getVacuumState = () => null,
}: any) {
  const documentRef = window.document,
    createHtmlElement = (tagName: any, textContent = '') => domElement(documentRef, tagName, '', textContent),
    createSvgElement = (svgTagName: any, svgAttributes: Record<string, any> = {}) =>
      createSvgElementFromFactory(svgTagName, svgAttributes, undefined, documentRef),
    walls = floor?.plan?.walls || [],
    furnitureItems = planFurniture(floor?.plan),
    planPoints = [...walls.flatMap((wall: any) => wallPlanPoints(wall)), ...furnitureItems.flatMap(mapCorners)],
    boundsMinX = planPoints.length ? Math.min(...planPoints.map((pointForX) => pointForX.x)) : 0,
    boundsMinY = planPoints.length ? Math.min(...planPoints.map((pointForY) => pointForY.y)) : 0,
    boundsWidth = Math.max(
      100,
      planPoints.length ? Math.max(...planPoints.map((pointForWidth) => pointForWidth.x)) - boundsMinX : 1000,
    ),
    boundsDepth = Math.max(
      100,
      planPoints.length ? Math.max(...planPoints.map((pointForDepth) => pointForDepth.y)) - boundsMinY : 1000,
    ),
    defaultMapConfig = {
      x: boundsMinX + boundsWidth / 2,
      y: boundsMinY + boundsDepth / 2,
      width: boundsWidth,
      depth: boundsDepth,
      rotation: 0,
      opacity: 45,
      visible: true,
    },
    draftState = {
      map: {
        ...defaultMapConfig,
        ...structuredClone(vacuumItem.map || {}),
      },
    },
    inspectMapIdentity = () => {
      const mapState = getMapState()
      return N(mapState) ? vacuumMapIdentity(mapState, getVacuumState()) : ''
    },
    initialMapIdentity = inspectMapIdentity() || draftState.map.sourceMapId || '',
    wasMapSwitchedBeforeOpen = initialMapIdentity !== (draftState.map.sourceMapId || '')
  initialMapIdentity && (draftState.map.sourceMapId = initialMapIdentity)
  const isMapSwitched = () => {
      const currentMapIdentity = inspectMapIdentity()
      return currentMapIdentity ? currentMapIdentity !== initialMapIdentity : !!(initialMapIdentity && N(getMapState()))
    },
    mapSwitchedMessage = '当前地图已切换。请切回原图继续对齐，或关闭后重新打开以对齐新图。',
    dialogElement = createHtmlElement('dialog')
  dialogElement.className = 'i3d-vacuum-map-editor'
  dialogElement.setAttribute('aria-label', '底图对齐')
  const headerElement = createHtmlElement('header'),
    titleElement = createHtmlElement('strong', (floor?.name || '当前楼层') + ' · 底图对齐'),
    statusElement = createHtmlElement('span')
  statusElement.setAttribute('role', 'status')
  // 底图对齐的保存反馈：拖拽 / 缩放 / 改数值都算脏，关闭前拦住未保存的调整。
  const configurationFeedback = createConfigurationFeedback({
    read: () => draftState,
    status: statusElement,
    document: documentRef,
    savedMessage: '已应用到扫地机窗口，请返回并保存配置。',
  })
  let isClosed = false,
    dragState: any = null
  const closeEditor = () => {
      isClosed ||
        ((isClosed = true),
        configurationFeedback.dispose(),
        mapImageLoader.dispose(),
        document.removeEventListener('visibilitychange', syncMapImage),
        resizeObserver.disconnect(),
        dialogElement.close(),
        dialogElement.remove())
    },
    createButton = (buttonLabel: any, onClick: any) => {
      const createdButtonElement = createHtmlElement('button', buttonLabel)
      return (
        (createdButtonElement.type = 'button'),
        createdButtonElement.addEventListener('click', onClick),
        createdButtonElement
      )
    },
    saveButtonElement = createButton('应用底图对齐', () => void acceptMap()),
    canApplyMap = () => isMapSwitched() || (wasMapSwitchedBeforeOpen && !isMapImageLoaded)
  async function acceptMap() {
    if (isClosed || configurationFeedback.saving) return
    if (canApplyMap()) {
      configurationFeedback.message(isMapSwitched() ? mapSwitchedMessage : '请等待地图加载后再应用。', 'error')
      return
    }
    const savedSnapshot = configurationFeedback.capture()
    saveButtonElement.disabled = true
    try {
      await saveHandler(structuredClone(savedSnapshot))
      isClosed || configurationFeedback.saved(savedSnapshot)
    } catch (mapSaveError) {
      isClosed || configurationFeedback.failed(mapSaveError)
    } finally {
      isClosed || (saveButtonElement.disabled = canApplyMap())
    }
  }
  saveButtonElement.className = 'primary'
  const closeButtonElement = createButton('×', () =>
    configurationFeedback.requestClose(closeEditor, async () => acceptMap()),
  )
  closeButtonElement.setAttribute('aria-label', '关闭底图对齐')
  headerElement.append(titleElement, statusElement, saveButtonElement, closeButtonElement)
  const bodyElement = createHtmlElement('div')
  bodyElement.className = 'i3d-vacuum-map-body'
  const planElement = createHtmlElement('div')
  planElement.className = 'i3d-vacuum-plan'
  const planPadding = Math.max(boundsWidth, boundsDepth) * 0.12,
    svgElement = createSvgElement('svg', {
      viewBox:
        boundsMinX -
        planPadding +
        ' ' +
        (boundsMinY - planPadding) +
        ' ' +
        (boundsWidth + planPadding * 2) +
        ' ' +
        (boundsDepth + planPadding * 2),
      role: 'img',
      'aria-label': '户型平面与扫地机地图',
    })
  let viewBoxState = {
    x: boundsMinX - planPadding,
    y: boundsMinY - planPadding,
    width: boundsWidth + planPadding * 2,
    height: boundsDepth + planPadding * 2,
  }
  const applyViewBox = () => {
      svgElement.setAttribute(
        'viewBox',
        viewBoxState.x + ' ' + viewBoxState.y + ' ' + viewBoxState.width + ' ' + viewBoxState.height,
      )
      renderEditor()
    },
    scaleMap = (scaleFactor: any) => {
      const draftMap = draftState.map,
        clampedScale = Math.max(
          0.01 / Math.min(draftMap.width, draftMap.depth),
          Math.min(1000000 / Math.max(draftMap.width, draftMap.depth), scaleFactor),
        )
      draftMap.width *= clampedScale
      draftMap.depth *= clampedScale
      renderEditor()
    },
    zoomView = (zoomFactor: any) => {
      const nextViewWidth = Math.max(boundsWidth * 0.15, Math.min(boundsWidth * 10, viewBoxState.width * zoomFactor)),
        viewScaleRatio = nextViewWidth / viewBoxState.width
      viewBoxState = {
        x: viewBoxState.x + (viewBoxState.width - nextViewWidth) / 2,
        y: viewBoxState.y + (viewBoxState.height * (1 - viewScaleRatio)) / 2,
        width: nextViewWidth,
        height: viewBoxState.height * viewScaleRatio,
      }
      applyViewBox()
    },
    mapImageElement = createSvgElement('image', {
      preserveAspectRatio: 'none',
    }),
    furnitureLayerElement = createSvgElement('g', {
      'pointer-events': 'none',
      'data-layer': 'furniture',
    }),
    wallsLayerElement = createSvgElement('g'),
    handlesLayerElement = createSvgElement('g'),
    furnitureLabels: any = []
  for (const furnitureEntry of furnitureItems) {
    const furnitureWidth = furnitureEntry.width,
      furnitureDepth = furnitureEntry.depth,
      furnitureGroupElement = createSvgElement('g', {
        transform:
          'translate(' + furnitureEntry.x + ' ' + furnitureEntry.y + ') rotate(' + furnitureEntry.rotation + ')',
        'data-furniture-id': furnitureEntry.id,
        fill: /^#[0-9a-f]{6}$/i.test(furnitureEntry.color || '') ? furnitureEntry.color : '#91a4b5',
        'fill-opacity': 0.28,
        stroke: '#d0dae3',
        'stroke-width': 1,
        'stroke-opacity': 0.8,
      }),
      appendFurnitureShape = (shapeTagName: any, shapeAttributes: any) =>
        furnitureGroupElement.append(
          createSvgElement(shapeTagName, {
            ...shapeAttributes,
            'vector-effect': 'non-scaling-stroke',
          }),
        ),
      isRoundFurniture = ['plant', 'robotvacuum', 'roundtable', 'stool'].includes(furnitureEntry.type!)
    if (
      (appendFurnitureShape(
        isRoundFurniture ? 'ellipse' : 'rect',
        isRoundFurniture
          ? {
              cx: 0,
              cy: 0,
              rx: furnitureWidth / 2,
              ry: furnitureDepth / 2,
            }
          : {
              x: -furnitureWidth / 2,
              y: -furnitureDepth / 2,
              width: furnitureWidth,
              height: furnitureDepth,
              rx: Math.min(furnitureWidth, furnitureDepth) * 0.06,
            },
      ),
      furnitureEntry.type === 'bed'
        ? (appendFurnitureShape('rect', {
            x: -furnitureWidth * 0.42,
            y: -furnitureDepth * 0.43,
            width: furnitureWidth * 0.36,
            height: furnitureDepth * 0.2,
            rx: furnitureDepth * 0.03,
          }),
          appendFurnitureShape('rect', {
            x: furnitureWidth * 0.06,
            y: -furnitureDepth * 0.43,
            width: furnitureWidth * 0.36,
            height: furnitureDepth * 0.2,
            rx: furnitureDepth * 0.03,
          }),
          appendFurnitureShape('line', {
            x1: -furnitureWidth / 2,
            x2: furnitureWidth / 2,
            y1: -furnitureDepth * 0.12,
            y2: -furnitureDepth * 0.12,
          }))
        : furnitureEntry.type === 'sofa' &&
          (appendFurnitureShape('rect', {
            x: -furnitureWidth * 0.38,
            y: -furnitureDepth * 0.26,
            width: furnitureWidth * 0.76,
            height: furnitureDepth * 0.65,
            rx: furnitureDepth * 0.04,
          }),
          appendFurnitureShape('line', {
            x1: 0,
            x2: 0,
            y1: -furnitureDepth * 0.26,
            y2: furnitureDepth * 0.39,
          })),
      furnitureLayerElement.append(furnitureGroupElement),
      furnitureEntry.name)
    ) {
      const furnitureLabelElement = createSvgElement('text', {
        x: furnitureEntry.x,
        y: furnitureEntry.y,
        fill: '#e0e7ed',
        'text-anchor': 'middle',
        'dominant-baseline': 'central',
        stroke: '#17212d',
        'stroke-width': 2.5,
        'paint-order': 'stroke',
        'vector-effect': 'non-scaling-stroke',
      })
      furnitureLabelElement.textContent = furnitureEntry.name
      furnitureLayerElement.append(furnitureLabelElement)
      furnitureLabels.push({
        label: furnitureLabelElement,
        item: furnitureEntry,
      })
    }
  }
  for (const wallSegment of walls)
    if (isArcWall(wallSegment)) {
      const { start, end, radius, theta } = wallArcMetrics(wallSegment)
      wallsLayerElement.append(
        createSvgElement('path', {
          d: `M ${start.x} ${start.y} A ${radius} ${radius} 0 0 ${theta > 0 ? 1 : 0} ${end.x} ${end.y}`,
          fill: 'none',
          stroke: '#9fa9bc',
          'stroke-width': Math.max(2, wallSegment.thickness || boundsWidth * 0.006),
          'vector-effect': 'non-scaling-stroke',
        }),
      )
    } else
      wallsLayerElement.append(
        createSvgElement('line', {
          x1: wallSegment.start.x,
          y1: wallSegment.start.y,
          x2: wallSegment.end.x,
          y2: wallSegment.end.y,
          stroke: '#9fa9bc',
          'stroke-width': Math.max(2, wallSegment.thickness || boundsWidth * 0.006),
          'vector-effect': 'non-scaling-stroke',
          'pointer-events': 'none',
        }),
      )
  svgElement.append(mapImageElement, furnitureLayerElement, wallsLayerElement, handlesLayerElement)
  planElement.append(svgElement)
  const viewToolsElement = createHtmlElement('div')
  viewToolsElement.className = 'i3d-vacuum-view-tools'
  viewToolsElement.append(
    createButton('地图 −', () => scaleMap(1 / 1.1)),
    createButton('地图 +', () => scaleMap(1.1)),
    createButton('视图 −', () => zoomView(1.2)),
    createButton('视图 +', () => zoomView(1 / 1.2)),
    createButton('显示全部', () => {
      const visiblePoints = [...planPoints, ...mapCorners(draftState.map)],
        viewPadding = Math.max(boundsWidth, boundsDepth) * 0.15,
        viewMinX = Math.min(...visiblePoints.map((pointForViewMinX) => pointForViewMinX.x)),
        viewMinY = Math.min(...visiblePoints.map((pointForViewMinY) => pointForViewMinY.y))
      ;(viewBoxState = {
        x: viewMinX - viewPadding,
        y: viewMinY - viewPadding,
        width: Math.max(...visiblePoints.map((pointForViewMaxX) => pointForViewMaxX.x)) - viewMinX + viewPadding * 2,
        height: Math.max(...visiblePoints.map((pointForViewMaxY) => pointForViewMaxY.y)) - viewMinY + viewPadding * 2,
      }),
        applyViewBox()
    }),
  )
  planElement.append(viewToolsElement)
  svgElement.addEventListener(
    'wheel',
    (wheelEvent: any) => {
      wheelEvent.preventDefault(),
        wheelEvent.target.closest('[data-drag]')
          ? scaleMap(wheelEvent.deltaY > 0 ? 1 / 1.08 : 1.08)
          : zoomView(wheelEvent.deltaY > 0 ? 1.12 : 1 / 1.12)
    },
    {
      passive: false,
    },
  )
  const sidebarElement = createHtmlElement('aside'),
    hintElement = createHtmlElement(
      'p',
      '拖动地图移动，拖角点缩放，拖圆点旋转；Shift 等比缩放。地图上滚轮或双指缩放地图，空白处滚轮缩放视图。',
    )
  hintElement.className = 'i3d-note'
  sidebarElement.append(hintElement)
  const createNumberField = (
      labelText: any,
      boundObject: any,
      boundKey: any,
      minValue: any,
      maxValue: any,
      stepValue = 1,
      fieldContainer = sidebarElement,
    ) => {
      const fieldLabelElement = createHtmlElement('label'),
        labelTextElement = createHtmlElement('span', labelText),
        inputElement = createHtmlElement('input')
      return (
        Object.assign(inputElement, {
          type: 'number',
          min: minValue,
          max: maxValue,
          step: 'any',
          value: boundObject[boundKey],
        }),
        (inputElement.dataset.numberStep = String(stepValue)),
        inputElement.setAttribute('aria-label', labelText),
        inputElement.addEventListener('change', () => {
          const inputValue = Number(inputElement.value)
          if (!Number.isFinite(inputValue) || inputElement.value.trim() === '') {
            inputElement.value = boundObject[boundKey]
            return
          }
          boundObject[boundKey] = Math.max(minValue, Math.min(maxValue, inputValue))
          inputElement.value = boundObject[boundKey]
          configurationFeedback.changed()
          renderEditor()
        }),
        fieldLabelElement.append(labelTextElement, inputElement),
        fieldContainer.append(fieldLabelElement),
        inputElement
      )
    },
    fieldsByProperty = new Map()
  for (const [fieldLabel, propertyKey, minValueLimit, maxValueLimit] of [
    ['位置 X', 'x', -1000000, 1000000],
    ['位置 Y', 'y', -1000000, 1000000],
    ['宽度', 'width', 0.01, 1000000],
    ['高度', 'depth', 0.01, 1000000],
    ['旋转角度', 'rotation', -360, 360],
    ['地图显示强度（%）', 'opacity', 0, 100],
  ])
    fieldsByProperty.set(
      propertyKey,
      createNumberField(
        fieldLabel,
        draftState.map,
        propertyKey,
        minValueLimit,
        maxValueLimit,
        propertyKey === 'rotation' ? 0.5 : 1,
      ),
    )
  const visibilityToggleLabelElement = createHtmlElement('label'),
    visibilityToggleElement = createHtmlElement('input')
  visibilityToggleLabelElement.className = 'i3d-setting-toggle'
  visibilityToggleElement.type = 'checkbox'
  visibilityToggleElement.checked = draftState.map.visible
  visibilityToggleElement.setAttribute('aria-label', '显示地图')
  visibilityToggleElement.addEventListener('change', () => {
    ;(draftState.map.visible = visibilityToggleElement.checked), configurationFeedback.changed(), renderEditor()
  })
  visibilityToggleLabelElement.append(createHtmlElement('span', '显示地图'), visibilityToggleElement)
  sidebarElement.append(visibilityToggleLabelElement)
  const furnitureToggleLabelElement = createHtmlElement('label'),
    furnitureToggleElement = createHtmlElement('input')
  furnitureToggleLabelElement.className = 'i3d-setting-toggle'
  furnitureToggleElement.type = 'checkbox'
  furnitureToggleElement.checked = true
  furnitureToggleElement.setAttribute('aria-label', '显示家具参照')
  furnitureToggleElement.addEventListener('change', () => {
    furnitureLayerElement.style.display = furnitureToggleElement.checked ? '' : 'none'
  })
  furnitureToggleLabelElement.append(createHtmlElement('span', '显示家具参照'), furnitureToggleElement)
  sidebarElement.append(furnitureToggleLabelElement)
  sidebarElement.append(
    createButton('重置地图位置', () => {
      Object.assign(draftState.map, defaultMapConfig),
        (visibilityToggleElement.checked = true),
        configurationFeedback.changed(),
        renderEditor()
    }),
  )
  const mapNoteElement = createHtmlElement('p')
  mapNoteElement.className = 'i3d-note'
  sidebarElement.append(mapNoteElement)
  let isMapImageLoaded = false
  const mapImageLoader = createVacuumMapImageLoader({
      entityId: draftState.map.entityId,
      getState: getMapState,
      isActive: () => !isClosed && !!draftState.map.entityId && !document.hidden && !isMapSwitched(),
      onFrame(frame: any) {
        isMapImageLoaded = true
        saveButtonElement.disabled = configurationFeedback.saving || canApplyMap()
        mapImageElement.setAttribute('href', frame.src)
        mapNoteElement.textContent = ''
        renderEditor()
      },
      onUnavailable() {
        isMapImageLoaded = false
        saveButtonElement.disabled = configurationFeedback.saving || canApplyMap()
        mapImageElement.removeAttribute('href')
        mapNoteElement.textContent = isMapSwitched()
          ? mapSwitchedMessage
          : draftState.map.entityId
            ? '地图暂时不可用，已隐藏；已保存的位置会保留，恢复后自动显示。'
            : '尚未选择地图；仍可放置房间快捷按钮。'
        renderEditor()
      },
    }),
    syncMapImage = () => mapImageLoader.sync()
  document.addEventListener('visibilitychange', syncMapImage)
  let lastLabelScale: any = null
  function renderEditor() {
    const currentMap = draftState.map,
      unitsPerPixel = 1 / Math.max(0.001, svgElement.getScreenCTM()?.a || 1)
    for (const [fieldPropertyKey, fieldInputElement] of fieldsByProperty)
      documentRef.activeElement !== fieldInputElement &&
        (fieldInputElement.value = Number(currentMap[fieldPropertyKey].toFixed(2)))
    if (unitsPerPixel !== lastLabelScale) {
      lastLabelScale = unitsPerPixel
      for (const { label: labelElement, item: labelItem } of furnitureLabels) {
        labelElement.setAttribute(
          'font-size',
          Math.min(11 * unitsPerPixel, (labelItem.width * 0.85) / Math.max(1, [...labelItem.name].length)),
        )
        labelElement.style.display = Math.min(labelItem.width, labelItem.depth) / unitsPerPixel < 25 ? 'none' : ''
      }
    }
    for (const [imageAttributeName, imageAttributeValue] of Object.entries({
      x: currentMap.x - currentMap.width / 2,
      y: currentMap.y - currentMap.depth / 2,
      width: currentMap.width,
      height: currentMap.depth,
      opacity: currentMap.opacity / 100,
      transform: 'rotate(' + currentMap.rotation + ' ' + currentMap.x + ' ' + currentMap.y + ')',
    }))
      mapImageElement.setAttribute(imageAttributeName, imageAttributeValue)
    mapImageElement.style.display = currentMap.visible === false || !isMapImageLoaded ? 'none' : ''
    handlesLayerElement.replaceChildren()
    const mapCornerPoints = mapCorners(currentMap)
    handlesLayerElement.append(
      createSvgElement('polygon', {
        points: mapCornerPoints.map((cornerPoint) => cornerPoint.x + ',' + cornerPoint.y).join(' '),
        fill: 'transparent',
        stroke: '#73b3ff',
        'stroke-width': 1.5,
        'vector-effect': 'non-scaling-stroke',
        'data-drag': 'map',
      }),
    )
    mapCornerPoints.forEach((draggedCorner, cornerIndex) =>
      handlesLayerElement.append(
        createSvgElement('circle', {
          cx: draggedCorner.x,
          cy: draggedCorner.y,
          r: 8 * unitsPerPixel,
          fill: '#73b3ff',
          'data-drag': 'corner:' + cornerIndex,
        }),
      ),
    )
    const rotationRad = (currentMap.rotation * Math.PI) / 180,
      rotateHandleDistance = currentMap.depth / 2 + Math.max(boundsWidth, boundsDepth) * 0.055
    handlesLayerElement.append(
      createSvgElement('circle', {
        cx: currentMap.x + Math.sin(rotationRad) * rotateHandleDistance,
        cy: currentMap.y - Math.cos(rotationRad) * rotateHandleDistance,
        r: 10 * unitsPerPixel,
        fill: '#b8e77b',
        'data-drag': 'rotate',
      }),
    )
  }
  const toSvgPoint = (pointerEvent: any) => {
      const svgPoint = svgElement.createSVGPoint()
      return (
        (svgPoint.x = pointerEvent.clientX),
        (svgPoint.y = pointerEvent.clientY),
        svgPoint.matrixTransform(svgElement.getScreenCTM().inverse())
      )
    },
    pointersById = new Map()
  let pinchState: any = null
  svgElement.addEventListener('pointerdown', (downEvent: any) => {
    if (
      (pointersById.set(downEvent.pointerId, {
        x: downEvent.clientX,
        y: downEvent.clientY,
      }),
      pointersById.size === 2)
    ) {
      downEvent.preventDefault()
      const [pinchPointerA, pinchPointerB] = [...pointersById.values()]
      ;(pinchState = {
        distance: Math.max(1, Math.hypot(pinchPointerA.x - pinchPointerB.x, pinchPointerA.y - pinchPointerB.y)),
        width: draftState.map.width,
        depth: draftState.map.depth,
      }),
        (dragState = null),
        configurationFeedback.changed(),
        svgElement.setPointerCapture(downEvent.pointerId)
      return
    }
    const dragKind = downEvent.target.closest('[data-drag]')?.getAttribute('data-drag')
    downEvent.button === 0 &&
      (downEvent.preventDefault(),
      (dragState = {
        kind: dragKind || 'pan',
        start: toSvgPoint(downEvent),
        viewBox: {
          ...viewBoxState,
        },
        clientX: downEvent.clientX,
        clientY: downEvent.clientY,
        map: {
          ...draftState.map,
        },
      }),
      (dragKind || 'pan') !== 'pan' && configurationFeedback.changed(),
      svgElement.setPointerCapture(downEvent.pointerId))
  })
  svgElement.addEventListener('pointermove', (moveEvent: any) => {
    if (
      (pointersById.has(moveEvent.pointerId) &&
        pointersById.set(moveEvent.pointerId, {
          x: moveEvent.clientX,
          y: moveEvent.clientY,
        }),
      pinchState && pointersById.size === 2)
    ) {
      const [activePointerA, activePointerB] = [...pointersById.values()],
        pinchScale = Math.max(
          0.01 / Math.min(pinchState.width, pinchState.depth),
          Math.min(
            1000000 / Math.max(pinchState.width, pinchState.depth),
            Math.hypot(activePointerA.x - activePointerB.x, activePointerA.y - activePointerB.y) / pinchState.distance,
          ),
        )
      ;(draftState.map.width = pinchState.width * pinchScale),
        (draftState.map.depth = pinchState.depth * pinchScale),
        renderEditor()
      return
    }
    if (!dragState) return
    const pointerPoint = toSvgPoint(moveEvent),
      dragDeltaX = pointerPoint.x - dragState.start.x,
      dragDeltaY = pointerPoint.y - dragState.start.y,
      dragMap = draftState.map,
      dragStartMap = dragState.map
    if (dragState.kind === 'pan') {
      const screenScale = svgElement.getScreenCTM().a
      ;(viewBoxState = {
        ...dragState.viewBox,
        x: dragState.viewBox.x - (moveEvent.clientX - dragState.clientX) / screenScale,
        y: dragState.viewBox.y - (moveEvent.clientY - dragState.clientY) / screenScale,
      }),
        applyViewBox()
      return
    }
    if (dragState.kind === 'map') (dragMap.x = dragStartMap.x + dragDeltaX), (dragMap.y = dragStartMap.y + dragDeltaY)
    else {
      if (dragState.kind === 'rotate')
        dragMap.rotation =
          (Math.atan2(pointerPoint.x - dragStartMap.x, dragStartMap.y - pointerPoint.y) * 180) / Math.PI
      else {
        const cornerHandleIndex = Number(dragState.kind.split(':')[1]),
          cornerSigns = [
            [-1, -1],
            [1, -1],
            [1, 1],
            [-1, 1],
          ][cornerHandleIndex],
          dragRotationRad = (dragStartMap.rotation * Math.PI) / 180,
          cosRotation = Math.cos(dragRotationRad),
          sinRotation = Math.sin(dragRotationRad)
        let nextWidth = Math.max(
            0.01,
            dragStartMap.width + (dragDeltaX * cosRotation + dragDeltaY * sinRotation) * cornerSigns[0],
          ),
          nextDepth = Math.max(
            0.01,
            dragStartMap.depth + (-dragDeltaX * sinRotation + dragDeltaY * cosRotation) * cornerSigns[1],
          )
        if (moveEvent.shiftKey) {
          const uniformScale = Math.max(nextWidth / dragStartMap.width, nextDepth / dragStartMap.depth)
          ;(nextWidth = dragStartMap.width * uniformScale), (nextDepth = dragStartMap.depth * uniformScale)
        }
        ;(dragMap.width = nextWidth),
          (dragMap.depth = nextDepth),
          (dragMap.x =
            dragStartMap.x +
            ((nextWidth - dragStartMap.width) * cornerSigns[0] * cosRotation -
              (nextDepth - dragStartMap.depth) * cornerSigns[1] * sinRotation) /
              2),
          (dragMap.y =
            dragStartMap.y +
            ((nextWidth - dragStartMap.width) * cornerSigns[0] * sinRotation +
              (nextDepth - dragStartMap.depth) * cornerSigns[1] * cosRotation) /
              2)
      }
    }
    renderEditor()
  })
  for (const releaseEventName of ['pointerup', 'pointercancel'])
    svgElement.addEventListener(releaseEventName, (releaseEvent: any) => {
      pointersById.delete(releaseEvent.pointerId)
      pinchState = null
      dragState = null
    })
  const resizeObserver = new ResizeObserver(() => {
    isClosed || renderEditor()
  })
  return (
    bodyElement.append(planElement, sidebarElement),
    dialogElement.append(headerElement, bodyElement),
    documentRef.body.append(dialogElement),
    dialogElement.addEventListener('cancel', (cancelEvent: any) => {
      cancelEvent.preventDefault()
      configurationFeedback.requestClose(closeEditor, async () => acceptMap())
    }),
    dialogElement.showModal(),
    viewToolsElement.lastElementChild.click(),
    resizeObserver.observe(svgElement),
    syncMapImage(),
    {
      close: closeEditor,
      syncMap: syncMapImage,
    }
  )
}

export { N as vacuumMapAvailable, R as vacuumMapRequestable, createVacuumMapImageLoader }
export function vacuumMapIdentity(mapEntityEntry: any, vacuumEntityEntry: any) {
  const mapIdentityAttributes = (mapEntityEntry?.newState || mapEntityEntry)?.attributes || {},
    vacuumIdentityAttributes = (vacuumEntityEntry?.newState || vacuumEntityEntry)?.attributes || {},
    isUsableIdValue = (idValue: any) =>
      (typeof idValue == 'string' && idValue) || (typeof idValue == 'number' && Number.isFinite(idValue))
  for (const savedMapIdCandidate of [
    mapIdentityAttributes.saved_map_id,
    mapIdentityAttributes.selected_map_id,
    vacuumIdentityAttributes.selected_map_id,
  ])
    if (isUsableIdValue(savedMapIdCandidate)) return 'saved:' + savedMapIdCandidate
  if (isUsableIdValue(mapIdentityAttributes.map_index)) return 'index:' + mapIdentityAttributes.map_index
  for (const mapIdKey of ['map_id', 'current_map_id', 'map_index', 'selected_map_id']) {
    const mapIdValue = mapIdentityAttributes[mapIdKey]
    if ((typeof mapIdValue == 'string' && mapIdValue) || (typeof mapIdValue == 'number' && Number.isFinite(mapIdValue)))
      return String(mapIdValue)
  }
  return typeof mapIdentityAttributes.map_name === 'string' &&
    mapIdentityAttributes.map_name &&
    mapIdentityAttributes.map_name.length <= 123
    ? 'name:' + mapIdentityAttributes.map_name
    : ''
}
export function vacuumMapAttributes(stateEntry: any) {
  return ((stateEntry && Object.hasOwn(stateEntry, 'newState') ? stateEntry.newState : stateEntry)?.attributes ||
    {}) as Record<string, any>
}
export function vacuumMapCapability(binding: any, mapState: any) {
  const mapAttributes = vacuumMapAttributes(mapState),
    mapEntityId = String(binding.map?.entityId || ''),
    isImageMap = mapEntityId.startsWith('image.'),
    isCameraMap = mapEntityId.startsWith('camera.'),
    standard = Array.isArray(mapAttributes.calibration_points) && N(mapState)
  return {
    standard,
    ecovacs: isImageMap && binding.mapPlatform === 'ecovacs',
    roborock: isImageMap && binding.mapPlatform === 'roborock',
    dreame: isCameraMap && (binding.mapPlatform === 'dreame_vacuum' || (!binding.mapPlatform && standard)),
  }
}
export function vacuumBindingsForMap(bindings: any, statesByEntityId: any) {
  return bindings.flatMap((binding: any) => {
    const mapEntityState = statesByEntityId[binding.map?.entityId],
      vacuumEntityState = statesByEntityId[binding.entityId],
      mapAttributes = (mapEntityState?.newState || mapEntityState)?.attributes || {},
      vacuumStateAttributes = (vacuumEntityState?.newState || vacuumEntityState)?.attributes || {},
      mapIdentity = vacuumMapIdentity(mapEntityState, vacuumEntityState),
      sourceMapId = binding.map?.sourceMapId,
      hasSiblingBinding = bindings.some(
        (sibling: any) =>
          sibling !== binding &&
          sibling.floorId !== binding.floorId &&
          sibling.entityId === binding.entityId &&
          sibling.map?.entityId === binding.map?.entityId,
      )
    if (!sourceMapId) return hasSiblingBinding ? [] : [binding]
    if (sourceMapId === mapIdentity) return [binding]
    const isPlainSourceMapId = !sourceMapId.includes(':')
    return isPlainSourceMapId && String(mapAttributes.map_id ?? mapAttributes.current_map_id ?? '') === sourceMapId
      ? [binding]
      : isPlainSourceMapId &&
          !hasSiblingBinding &&
          vacuumStateAttributes.multi_floor_map === false &&
          mapIdentity.startsWith('saved:')
        ? [
            {
              ...binding,
              map: {
                ...binding.map,
                sourceMapId: mapIdentity,
              },
            },
          ]
        : []
  })
}
function mapCorners(mapConfig: any) {
  const rotationRad = ((mapConfig.rotation || 0) * Math.PI) / 180,
    cosRotation = Math.cos(rotationRad),
    sinRotation = Math.sin(rotationRad)
  return [
    [-0.5, -0.5],
    [0.5, -0.5],
    [0.5, 0.5],
    [-0.5, 0.5],
  ].map(([unitX, unitY]) => ({
    x: mapConfig.x + unitX * mapConfig.width * cosRotation - unitY * mapConfig.depth * sinRotation,
    y: mapConfig.y + unitX * mapConfig.width * sinRotation + unitY * mapConfig.depth * cosRotation,
  }))
}
function mapSource(entityId: any, cacheBustTimestamp = Date.now()) {
  return resolveVacuumMapSource(entityId, cacheBustTimestamp)
}
export function createVacuumMaps(
  sceneHost: any,
  requestRender: any,
  onFrame: (entityId: string, frame: VacuumFrame | null) => void = () => {},
) {
  const { THREE } = sceneHost,
    renderedEntries = new Map(),
    frameEntries = new Map()
  let isActive = false,
    isDisposed = false,
    selectionKey = '',
    session = ''
  const prefersReducedMotion = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true,
    isAlive = () => !isDisposed && !document.hidden
  function hideAndReleaseTexture(entry: any) {
    entry.mesh.visible = false
    entry.fading = false
    entry.mesh.material.map?.dispose()
    entry.mesh.material.map = null
    entry.mesh.material.needsUpdate = true
  }
  function disposeMapEntry(entry: any) {
    hideAndReleaseTexture(entry)
    entry.mesh.removeFromParent()
    entry.mesh.geometry.dispose()
    entry.mesh.material.dispose()
  }
  function positionMesh(entry: any) {
    const worldCorners = mapCorners(entry.map).map((corner: any) =>
      sceneHost.worldPoint(entry.floorId, corner.x, corner.y, entry.height),
    )
    if (worldCorners.some((corner: any) => !corner)) return false
    const positionAttribute = entry.mesh.geometry.attributes.position
    worldCorners.forEach((corner: any, cornerIndex: number) =>
      positionAttribute.setXYZ(cornerIndex, corner.x, corner.y, corner.z),
    )
    positionAttribute.needsUpdate = true
    entry.mesh.geometry.computeBoundingBox()
    entry.mesh.geometry.computeBoundingSphere()
    return true
  }
  function applyFrame(entry: any, frame: VacuumFrame | null) {
    const source = (entry.map.traceOnly === true && frame?.trace) || frame?.image
    if (!source) {
      hideAndReleaseTexture(entry)
      return
    }
    if (entry.mesh.material.map?.image === source) return
    const hasExistingMap = !!entry.mesh.material.map
    entry.mesh.material.map?.dispose()
    const texture = new THREE.Texture(source)
    texture.colorSpace = THREE.SRGBColorSpace
    texture.needsUpdate = true
    entry.mesh.material.map = texture
    entry.mesh.material.needsUpdate = true
    entry.mesh.visible = isActive && entry.positioned
    if (entry.mesh.visible && !hasExistingMap) {
      entry.mesh.material.opacity = prefersReducedMotion() ? entry.opacity : 0
      entry.fadeStart = null
      entry.fading = entry.mesh.material.opacity < entry.opacity
    }
  }
  function stopFrameEntry(entry: any) {
    clearTimeout(entry.timer)
    clearTimeout(entry.timeout)
    entry.controller?.abort()
    for (const rendered of renderedEntries.values()) rendered.entityId === entry.id && hideAndReleaseTexture(rendered)
    disposeVacuumFrame(entry.frame)
    frameEntries.delete(entry.id)
  }
  function deliverFrame(entry: any, frame: VacuumFrame | null) {
    const previousFrame = entry.frame
    entry.frame = frame
    if (!entry.lazy) {
      for (const rendered of renderedEntries.values()) rendered.entityId === entry.id && applyFrame(rendered, frame)
      onFrame(entry.id, frame)
      requestRender()
    }
    disposeVacuumFrame(previousFrame)
  }
  function schedule(entry: any, delayMs: number) {
    if (!isAlive() || frameEntries.get(entry.id) !== entry) return
    const dueAt = performance.now() + delayMs
    ;(entry.timer != null && entry.due <= dueAt) ||
      (clearTimeout(entry.timer),
      (entry.due = dueAt),
      (entry.timer = setTimeout(() => ((entry.timer = null), loadFrame(entry)), delayMs)))
  }
  const refreshSoon = (entry: any) => schedule(entry, Math.max(0, 1000 - (performance.now() - entry.lastRefresh)))
  function loadFrame(entry: any) {
    if (!isAlive() || frameEntries.get(entry.id) !== entry || entry.controller) return
    const controller = new AbortController(),
      { signal } = controller,
      { id, attributes, wantDreame, wantOriginal } = entry,
      revision = entry.revision,
      calibrationKey = entry.calibrationKey
    entry.controller = controller
    entry.lastRefresh = performance.now()
    const isCurrent = () =>
      isAlive() && frameEntries.get(id) === entry && entry.controller === controller && !signal.aborted
    const finish = (loadedFrame: VacuumFrame | null, reference?: VacuumFrame | null) => {
      if (!isCurrent()) {
        disposeVacuumFrame(loadedFrame)
        return
      }
      clearTimeout(entry.timeout)
      entry.controller = null
      const changed = revision !== entry.revision || calibrationKey !== entry.calibrationKey
      if (changed && entry.frame) {
        disposeVacuumFrame(loadedFrame)
        refreshSoon(entry)
        return
      }
      entry.failures = loadedFrame ? 0 : entry.failures + 1
      if (loadedFrame && !loadedFrame.unchanged) loadedFrame.calibrationKey = calibrationKey
      if (reference) entry.reference = reference
      if (!loadedFrame?.unchanged) deliverFrame(entry, loadedFrame)
      changed
        ? refreshSoon(entry)
        : entry.lazy || !loadedFrame
          ? schedule(entry, Math.min(30000, 1000 * 2 ** Math.min(Math.max(0, entry.failures - 1), 5)))
          : entry.periodic && schedule(entry, entry.interval)
    }
    const fail = () => {
      finish(null)
      controller.abort()
    }
    entry.timeout = setTimeout(fail, 15000)
    const loadBase = (done: (frame: VacuumFrame) => void) =>
      loadVacuumFrame(
        mapSource(id),
        {
          signal,
          inspectImage: entry.inspectImage,
          ecovacs: entry.ecovacs,
          previous: entry.frame?.calibrationKey === calibrationKey ? entry.frame : null,
          trace: entry.wantTrace,
          overlay: entry.overlay,
          wantOriginal,
        },
        done,
        () => finish(null),
      )
    const shouldLoadDreame = wantDreame && performance.now() >= (entry.retryTraceAt || 0)
    const handleLoaded = (loadedFrame: VacuumFrame) => {
      if (loadedFrame.unchanged) {
        finish(loadedFrame)
        return
      }
      const { dimensions } = loadedFrame
      finish(loadedFrame, dimensions.width > 0 && dimensions.height > 0 ? { calibrationKey, dimensions } : null)
    }
    if (shouldLoadDreame) {
      void (async () => {
        let traceResult: { unsupported?: boolean; paths: number[][] | null; geometry?: string } | undefined
        try {
          traceResult = await loadDreameTrace(id, attributes, signal)
          if (isCurrent() && traceResult.unsupported) entry.retryTraceAt = performance.now() + 60000
        } catch {
          // 轨迹接口异常时退回原始底图。
        }
        if (!isCurrent()) return
        if (!traceResult?.paths) {
          loadBase(handleLoaded)
          return
        }
        const finishTrace = (dimensions: any, baseFrame?: VacuumFrame) => {
          if (!isCurrent()) {
            disposeVacuumFrame(baseFrame || null)
            return
          }
          const traceCanvas = drawDreameTrace(traceResult!.paths, attributes.calibration_points, dimensions)
          if (traceCanvas) {
            if (wantOriginal) disposeVacuumFrame(baseFrame || null)
            finish(
              {
                image: wantOriginal ? baseFrame?.image || null : null,
                dimensions,
                trace: traceCanvas,
              },
              { dimensions, calibrationKey, geometry: traceResult!.geometry },
            )
          } else if (baseFrame) handleLoaded(baseFrame)
          else loadBase(handleLoaded)
        }
        const reference = entry.reference
        if (
          !wantOriginal &&
          reference?.calibrationKey === calibrationKey &&
          reference.geometry === traceResult.geometry
        )
          finishTrace(reference.dimensions)
        else loadBase((baseFrame: VacuumFrame) => finishTrace(baseFrame.dimensions, baseFrame))
      })()
    } else loadBase(handleLoaded)
    ;(entry.periodic || entry.lazy) && schedule(entry, entry.interval)
  }
  function syncEntries(visibleItems: any[], floorFilter: any, repositionOnly: boolean) {
    const nextSelectionKey = JSON.stringify([
      sceneHost.sceneRevision,
      floorFilter,
      visibleItems.map((item: any) => [item.id, item.floorId, item.map]),
    ])
    if (nextSelectionKey === selectionKey) {
      if (repositionOnly) {
        for (const rendered of renderedEntries.values()) rendered.positioned = positionMesh(rendered)
      }
      return
    }
    for (const rendered of renderedEntries.values()) disposeMapEntry(rendered)
    renderedEntries.clear()
    selectionKey = nextSelectionKey
    visibleItems.forEach((item: any, itemIndex: number) => {
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(12), 3))
      geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, 1, 1, 1, 0, 0, 0], 2))
      geometry.setIndex([0, 2, 1, 0, 3, 2])
      const material = new THREE.MeshBasicMaterial({
          transparent: true,
          opacity: 0,
          depthWrite: false,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
          toneMapped: false,
        }),
        mesh = new THREE.Mesh(geometry, material)
      mesh.name = 'vacuum-map-overlay'
      mesh.userData.environmentEffect = true
      mesh.raycast = () => {}
      mesh.visible = false
      sceneHost.overlayScene.add(mesh)
      const rendered = {
        mesh,
        entityId: item.map.entityId,
        floorId: item.floorId,
        map: item.map,
        height: 0.025 + itemIndex * 0.001,
        opacity: (item.map.opacity ?? 45) / 100,
        fading: false,
        fadeStart: null as number | null,
        positioned: false,
      }
      rendered.positioned = positionMesh(rendered)
      renderedEntries.set(item.id, rendered)
      applyFrame(rendered, frameEntries.get(rendered.entityId)?.frame)
    })
    requestRender()
  }
  return {
    frameFor(binding: any) {
      const entry = frameEntries.get(binding.map?.entityId),
        frame = entry?.frame
      return frame && frame.calibrationKey === entry.calibrationKey ? frame : null
    },
    diagnostics() {
      let mapPixels = 0,
        mapTextures = 0
      for (const rendered of renderedEntries.values()) {
        const entryImage = rendered.mesh.material.map?.image
        if (entryImage) {
          mapTextures++
          mapPixels +=
            (entryImage.naturalWidth || entryImage.width || 0) * (entryImage.naturalHeight || entryImage.height || 0)
        }
      }
      return { mapPixels, mapTextures }
    },
    sync(
      items: any,
      isEnabled: boolean,
      floorFilter: any,
      syncStates: Record<string, any> = {},
      { tracking = false, session: nextSession = '' }: { tracking?: boolean; session?: string } = {},
    ) {
      const canLoad = isAlive(),
        shouldShow = !!(canLoad && isEnabled),
        frameVisibleChanged = shouldShow && !isActive
      if (session !== nextSession) {
        for (const entry of [...frameEntries.values()]) stopFrameEntry(entry)
        session = nextSession
      }
      if (!shouldShow && isActive) {
        for (const rendered of renderedEntries.values()) hideAndReleaseTexture(rendered)
        requestRender()
      }
      isActive = shouldShow
      const visibleItems: any[] = [],
        nextFrameEntries = new Map()
      if (canLoad && (isEnabled || tracking))
        for (const item of items) {
          const mapEntityId = item.map?.entityId,
            mapState = syncStates[mapEntityId]
          if (
            item.visible === false ||
            item.modelAvailable === false ||
            (floorFilter !== 'all' && item.floorId !== floorFilter) ||
            !mapSource(mapEntityId, 0) ||
            !R(mapState) ||
            !(item.map.width > 0 && item.map.depth > 0)
          )
            continue
          const showOnMap = isActive && item.map.visible !== false,
            lazy = !N(mapState),
            capability = vacuumMapCapability(item, mapState),
            isImageMap = !!mapEntityId?.startsWith('image.'),
            inspectImage = isImageMap && (capability.ecovacs || (!item.mapPlatform && typeof DOMParser === 'function')),
            trackMotion = tracking && item.motionEnabled !== false
          if (!showOnMap && !(trackMotion && (inspectImage || capability.standard || lazy))) continue
          if (showOnMap && !lazy) visibleItems.push(item)
          const mapEntity = mapState?.newState || mapState,
            attributes = vacuumMapAttributes(mapState)
          let frameEntry = nextFrameEntries.get(mapEntityId)
          if (!frameEntry) {
            const revision = JSON.stringify(
              isImageMap
                ? [mapEntity.state, attributes.image_last_updated, attributes.entity_picture]
                : [
                    mapEntity.state,
                    mapEntity.updatedAt,
                    mapEntity.last_updated,
                    attributes.frame_id,
                    attributes.vacuum_position,
                    attributes.robot_position,
                    attributes.charger_position,
                  ],
            )
            frameEntry = {
              id: mapEntityId,
              lazy,
              attributes,
              revision,
              inspectImage,
              ...capability,
              overlay: false,
              wantTrace: false,
              wantDreame: false,
              wantOriginal: false,
              interval: 5000,
              calibrationKey: JSON.stringify(attributes.calibration_points ?? null),
              identity: vacuumMapIdentity(mapState, syncStates[item.entityId]),
            }
            nextFrameEntries.set(mapEntityId, frameEntry)
          }
          const traceOnly = showOnMap && !lazy && item.map.traceOnly === true
          frameEntry.overlay ||= showOnMap && !lazy
          frameEntry.wantTrace ||= traceOnly && inspectImage
          frameEntry.wantDreame ||= traceOnly && capability.dreame
          frameEntry.wantOriginal ||= showOnMap && !traceOnly
          frameEntry.periodic ||= showOnMap || inspectImage
          if (!isImageMap && showOnMap && !lazy && vacuumStatusPresentation(item, syncStates).active)
            frameEntry.interval = 1000
        }
      isActive && syncEntries(visibleItems, floorFilter, frameVisibleChanged)
      for (const entry of [...frameEntries.values()]) !nextFrameEntries.has(entry.id) && stopFrameEntry(entry)
      for (const entry of nextFrameEntries.values()) {
        const { id } = entry
        entry.signature = JSON.stringify([
          entry.lazy,
          entry.identity,
          entry.inspectImage,
          entry.ecovacs,
          entry.overlay,
          entry.wantTrace,
          entry.wantDreame,
          entry.wantOriginal,
        ])
        let existing: any = frameEntries.get(id)
        if (existing && existing.signature !== entry.signature) {
          stopFrameEntry(existing)
          existing = null
        }
        if (!existing) {
          existing = { ...entry, timer: null, timeout: null, controller: null, failures: 0, frame: null }
          frameEntries.set(id, existing)
          loadFrame(existing)
        } else {
          const shouldRefresh =
            entry.calibrationKey !== existing.calibrationKey ||
            (entry.periodic && (entry.revision !== existing.revision || entry.interval < existing.interval))
          Object.assign(existing, entry)
          shouldRefresh && !existing.controller && refreshSoon(existing)
        }
      }
    },
    tick(timestampMs: any) {
      if (!isActive || isDisposed) return false
      let isFading = false,
        hasFaded = false
      for (const fadingEntry of renderedEntries.values())
        if (fadingEntry.fading) {
          fadingEntry.fadeStart === null && (fadingEntry.fadeStart = timestampMs)
          const fadeRatio = prefersReducedMotion()
              ? 1
              : Math.max(0, Math.min(1, (timestampMs - fadingEntry.fadeStart) / 280)),
            fadeOpacity = fadingEntry.opacity * fadeRatio * fadeRatio * (3 - 2 * fadeRatio)
          hasFaded ||= fadingEntry.mesh.material.opacity !== fadeOpacity
          fadingEntry.mesh.material.opacity = fadeOpacity
          fadingEntry.fading = fadeRatio < 1
          isFading ||= fadingEntry.fading
        }
      return (hasFaded && requestRender(), isFading)
    },
    dispose() {
      isDisposed = true
      isActive = false
      for (const entry of [...frameEntries.values()]) stopFrameEntry(entry)
      for (const rendered of renderedEntries.values()) disposeMapEntry(rendered)
      renderedEntries.clear()
    },
  }
}
export function vacuumStatusPresentation(statusBinding: any, statusStates: Record<string, any> = {}) {
  const resolveEntityState = (entityEntry: any) => entityEntry?.newState || entityEntry || null,
    vacuumStateEntry = resolveEntityState((statusStates as any)[statusBinding.entityId]),
    vacuumAttributes = vacuumStateEntry?.attributes || {},
    statusRelatedEntities = (statusBinding.relatedEntityIds || []).map((statusEntityId: any) => ({
      entityId: statusEntityId,
      role: statusBinding.statusEntityRoles ? statusBinding.statusEntityRoles[statusEntityId] || '' : undefined,
      state: (statusStates as any)[statusEntityId],
    })),
    statusPresentation = resolveVacuumStatus(vacuumStateEntry, statusRelatedEntities, statusBinding.vacuumPlatform),
    { available: isAvailable } = statusPresentation,
    relatedSensors = (statusBinding.relatedEntityIds || [])
      .filter((relatedEntityId: any) => relatedEntityId.startsWith('sensor.'))
      .map((sensorEntityId: any) => ({
        id: sensorEntityId,
        state: resolveEntityState((statusStates as any)[sensorEntityId]),
      })),
    batterySensor =
      relatedSensors.find((batteryCandidate: any) => batteryCandidate.state?.attributes?.device_class === 'battery') ||
      relatedSensors.find(
        (batteryNameCandidate: any) =>
          /(?:^|[._])battery(?:_|$)/.test(batteryNameCandidate.id) &&
          !/filter|brush|mop|life|consumable/.test(batteryNameCandidate.id),
      ),
    parseBatteryPercent = (rawBatteryValue: any) =>
      rawBatteryValue == null || String(rawBatteryValue).trim() === '' || !Number.isFinite(parseFloat(rawBatteryValue))
        ? null
        : Math.max(0, Math.min(100, parseFloat(rawBatteryValue))),
    batteryPercent = isAvailable
      ? ([
          vacuumAttributes.battery_level,
          vacuumAttributes.battery_percentage,
          vacuumAttributes.battery,
          batterySensor?.state?.state,
        ]
          .map(parseBatteryPercent)
          .find((percentValue) => percentValue !== null) ?? null)
      : null
  return {
    ...statusPresentation,
    battery: batteryPercent === null ? '—' : Math.round(batteryPercent) + '%',
    batteryPercent: batteryPercent === null ? null : Math.round(batteryPercent),
  }
}

const normalizeVacuumAngle = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle))
type VacuumAdapterResult = {
  position: VacuumPoint | null
  anchor: VacuumPoint | null
  angle?: number | null
  dockHeading?: number | null
  adapter: string
} | null
function standardVacuumAdapter(binding: any, mapAttributes: any, pixelSize: any): VacuumAdapterResult {
  const projectPoint = (point: any) => vacuumMapPoint(point, mapAttributes.calibration_points, pixelSize, binding.map),
    chargerPoint = vacuumPoint(mapAttributes.charger_position),
    posePoint = vacuumPoint(mapAttributes.vacuum_position) || vacuumPoint(mapAttributes.robot_position),
    pointHeading = (source: any) => {
      if (!Number.isFinite(source?.a)) return null
      const headingRad = (source.a * Math.PI) / 180,
        originPoint = projectPoint(source),
        targetPoint = projectPoint({
          x: source.x + 100 * Math.cos(headingRad),
          y: source.y + 100 * Math.sin(headingRad),
        })
      return originPoint && targetPoint
        ? Math.atan2(targetPoint.y - originPoint.y, targetPoint.x - originPoint.x)
        : null
    },
    position = projectPoint(posePoint),
    anchor = projectPoint(chargerPoint)
  return position || anchor
    ? {
        position,
        anchor,
        angle: pointHeading(posePoint),
        dockHeading: pointHeading(chargerPoint),
        adapter: 'standard',
      }
    : null
}
function ecovacsVacuumAdapter(
  binding: any,
  frame: any,
  restPoint: any,
  lastEcovacsPosition: any,
  docked: boolean,
): VacuumAdapterResult {
  if (!frame?.svg) return null
  const toFloorPoint = (point: any) => {
    const normalized = boundedVacuumMapPoint(point)
    return normalized && vacuumFloorPoint(normalized.x, normalized.y, binding.map)
  }
  let position = toFloorPoint(frame.svg.robot)
  if (lastEcovacsPosition && !docked) {
    if (position) lastEcovacsPosition.point = position
    else position = lastEcovacsPosition.point
  }
  const dockPoint = toFloorPoint(frame.svg.dock)
  return position || dockPoint || docked ? { position, anchor: restPoint || dockPoint, adapter: 'ecovacs' } : null
}
function roborockVacuumAdapter(
  binding: any,
  roborockPosition: any,
  pixelsPerMeter: number,
  status: any,
): VacuumAdapterResult {
  return binding.roborockPolling !== true || binding.vacuumPlatform !== 'roborock'
    ? null
    : {
        position: status.moving
          ? roborockFloorOffset(roborockPosition, binding.map, pixelsPerMeter, binding.roborockYDown)
          : null,
        anchor: { x: 0, y: 0 },
        adapter: 'roborock',
      }
}
function vacuumTelemetry(
  binding: any,
  statesByEntityId: any,
  frame: any,
  options: {
    restPoint?: any
    restHeading?: number
    heading?: any
    pixelsPerMeter?: number
    roborockPosition?: any
    lastEcovacsPosition?: any
  } = {},
) {
  if (binding.map?.sourceMapId && !vacuumBindingsForMap([binding], statesByEntityId).length) return null
  const {
      restPoint = { x: binding.map?.x || 0, y: binding.map?.y || 0 },
      restHeading = 0,
      heading,
      pixelsPerMeter = 1,
      roborockPosition,
      lastEcovacsPosition,
    } = options,
    status = vacuumStatusPresentation(binding, statesByEntityId)
  if (!status.available || ['error', 'charging_problem'].includes(status.key)) return null
  if (status.docked && lastEcovacsPosition) lastEcovacsPosition.point = null
  const mapAttributes = vacuumMapAttributes(statesByEntityId[binding.map?.entityId]),
    adapterResult =
      standardVacuumAdapter(binding, mapAttributes, frame?.dimensions ?? frame) ||
      ecovacsVacuumAdapter(binding, frame, options.restPoint, lastEcovacsPosition, status.docked) ||
      roborockVacuumAdapter(binding, roborockPosition, pixelsPerMeter, status)
  if (!adapterResult) {
    if (!status.docked || !heading) return null
    heading.anchor = heading.angle = heading.adapter = null
    return { x: 0, y: 0, angle: 0, docked: true, paused: false, active: status.active }
  }
  const { anchor, angle: explicitAngle, dockHeading, adapter } = adapterResult,
    position = adapterResult.position,
    basePoint = anchor || restPoint,
    offsetPosition = status.docked
      ? { x: 0, y: 0 }
      : position && { x: position.x - basePoint.x, y: position.y - basePoint.y }
  if (!offsetPosition) return null
  let targetAngle = explicitAngle ?? null
  if (heading) {
    if (heading.adapter !== adapter || status.docked) heading.anchor = heading.angle = null
    heading.adapter = adapter
    if (position && !status.docked && !status.paused) {
      const headingAnchor = heading.anchor
      if (!headingAnchor) heading.anchor = position
      else {
        const deltaX = position.x - headingAnchor.x,
          deltaY = position.y - headingAnchor.y
        Math.hypot(deltaX, deltaY) >= 0.04 * pixelsPerMeter &&
          ((heading.angle = Math.atan2(deltaY, deltaX)), (heading.anchor = position))
      }
      if (explicitAngle != null) heading.angle = explicitAngle
      targetAngle ??= heading.angle
    }
  }
  return {
    ...offsetPosition,
    angle: status.docked || targetAngle == null ? 0 : normalizeVacuumAngle(targetAngle - (dockHeading ?? restHeading)),
    docked: status.docked,
    paused: status.paused,
    active: status.active,
  }
}
const VACUUM_CHAT = {
  working: [
    '我真勤快！',
    '主人真懒，还好有我。',
    '好累啊，再坚持一小会儿。',
    '灰尘别跑，我来啦！',
    '今天也在认真营业。',
    '这一片，交给我！',
  ],
  returning: ['电量告急，回家吃饭！', '打工结束，回窝充电。', '基站，我回来啦！'],
  washing: ['洗个拖布，继续加油。', '爱干净，也要洗洗自己。'],
}
export function vacuumQuip(quipComponent: any, quipStates: any, timestampMs: any) {
  if (quipComponent.funMessages === false) return ''
  const quipStatusPresentation = vacuumStatusPresentation(quipComponent, quipStates)
  if (!quipStatusPresentation.active) return ''
  const quipMessages =
    quipStatusPresentation.key === 'returning_to_wash' || quipStatusPresentation.key === 'washing'
      ? VACUUM_CHAT.washing
      : ['returning', 'intelligent_recharging'].includes(quipStatusPresentation.key)
        ? VACUUM_CHAT.returning
        : quipStatusPresentation.returning
          ? ['基站，我回来啦！']
          : quipStatusPresentation.stationWorking
            ? ['基站维护中，稍等我一下。']
            : VACUUM_CHAT.working
  return quipMessages[Math.floor(timestampMs / 7000) % quipMessages.length]
}
function vacuumGroundDelta(sceneHost: any, item: any, x: number, y: number) {
  const floor = sceneHost.mountOptions?.document?.floors?.find((entry: any) => entry.id === item.floorId)
  const regions = floor?.scene?.floorRegions || floor?.floorRegions || []
  const ppm = Number(floor?.scene?.calibration?.pixelsPerMeter) || 100
  const point = { x: x * ppm, y: y * ppm }
  for (const region of regions) {
    if (!region?.outline) continue
    const inside =
      region.outline.length >= 3 &&
      region.outline.reduce((hit: boolean, vertex: any, index: number) => {
        const next = region.outline[(index + 1) % region.outline.length]
        return vertex.y > point.y !== next.y > point.y &&
          point.x < ((next.x - vertex.x) * (point.y - vertex.y)) / (next.y - vertex.y || 1e-9) + vertex.x
          ? !hit
          : hit
      }, false)
    if (inside) return (Number(region.levelCm) || 0) / 100
  }
  return 0
}

export function createVacuumMotion(
  sceneHost: any,
  requestRender: any,
  frameProvider: (binding: any) => VacuumFrame | null = () => null,
) {
  const { THREE: three } = sceneHost,
    motionEntriesByItemId = new Map()
  let motionItems: any = [],
    entityStates: Record<string, any> = {},
    roborockPositions: Record<string, any> = {},
    isMotionEnabled = false,
    isDisposed = false,
    trackingRevision = 0,
    // 位置/朝向每发生实际变化都要推进该代际：绑定表缓存（collectVacuumBindings）依赖 offset(x/y)。
    poseRevision = 0
  const publishDynamicRenderObjects = () =>
    sceneHost.setDynamicRenderObjects?.(
      'vacuum',
      [...motionEntriesByItemId.values()].map((motionEntry: any) => motionEntry.mobile),
    )
  function computeRestPose(motionEntry: any, motionItem: any) {
    const floorOrigin = sceneHost.worldPoint(motionItem.floorId, 0, 0, 0),
      floorAxisX = sceneHost.worldPoint(motionItem.floorId, 1, 0, 0),
      floorAxisY = sceneHost.worldPoint(motionItem.floorId, 0, 1, 0)
    if (!floorOrigin || !floorAxisX || !floorAxisY) return {}
    floorAxisX.sub(floorOrigin)
    floorAxisY.sub(floorOrigin)
    const projectToFloor = (worldVector: any) => ({
      x: worldVector.dot(floorAxisX) / floorAxisX.lengthSq(),
      y: worldVector.dot(floorAxisY) / floorAxisY.lengthSq(),
    })
    motionEntry.model.updateWorldMatrix(true, false)
    const restWorldPosition = motionEntry.model.localToWorld(motionEntry.rest.clone()),
      forwardWorldVector = motionEntry.model
        .localToWorld(motionEntry.rest.clone().add(new three.Vector3(0, 0, 1)))
        .sub(restWorldPosition),
      projectedForward = projectToFloor(forwardWorldVector)
    return {
      restPoint: projectToFloor(restWorldPosition.sub(floorOrigin)),
      restHeading: Math.atan2(projectedForward.y, projectedForward.x),
    }
  }
  const findModelObject = (lookupItem: any) => {
    let foundObject
    return (
      sceneHost.modelRoot?.traverse((childObject: any) => {
        childObject.userData?.environmentFloorId === lookupItem.floorId &&
          childObject.userData?.environmentModelId === lookupItem.modelId &&
          (foundObject = childObject)
      }),
      foundObject
    )
  }

  /* ── 透明清扫轨迹机器人走过的点攒成一条半透明折线，画在 `overlayScene` 里（与地图贴片同一个层，不吃光照、不写深度）。**只在真的移动时记点**：`>= 2 cm` 才追加，否则一秒 60 帧会把缓冲区灌满； */
  const TRAIL_MAX_POINTS = 600
  const TRAIL_MIN_STEP = 0.02
  const trailByItemId = new Map<string, { line: any; points: number[]; lastX: number; lastY: number }>()

  function ensureTrailEntry(trailItem: any) {
    const existing = trailByItemId.get(trailItem.id)
    if (existing) return existing
    if (!sceneHost.overlayScene || !sceneHost.THREE) return null
    const THREE = sceneHost.THREE
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(TRAIL_MAX_POINTS * 3), 3))
    geometry.setDrawRange(0, 0)
    const material = new THREE.LineBasicMaterial({
      color: 0x6fd3ff,
      transparent: true,
      // 「透明轨迹」：低不透明度，压在墙地之间也不抢戏。
      opacity: 0.38,
      depthWrite: false,
      toneMapped: false,
    })
    const line = new THREE.Line(geometry, material)
    line.name = 'vacuum-cleaning-trail'
    line.userData.environmentEffect = true
    line.frustumCulled = false
    line.raycast = () => {}
    line.visible = false
    sceneHost.overlayScene.add(line)
    const entry = { line, points: [] as number[], lastX: Number.NaN, lastY: Number.NaN }
    trailByItemId.set(trailItem.id, entry)
    return entry
  }

  function appendTrailPoint(trailItem: any, planX: number, planY: number) {
    const entry = ensureTrailEntry(trailItem)
    if (!entry) return
    if (Number.isFinite(entry.lastX) && Math.hypot(planX - entry.lastX, planY - entry.lastY) < TRAIL_MIN_STEP) return
    const world = sceneHost.worldPoint(trailItem.floorId, planX, planY, 0.032)
    if (!world) return
    entry.lastX = planX
    entry.lastY = planY
    entry.points.push(world.x, world.y, world.z)
    // 超长时从头部丢一整段（保留最近的路）。
    if (entry.points.length > TRAIL_MAX_POINTS * 3) entry.points.splice(0, (TRAIL_MAX_POINTS * 3) / 3)
    const attribute = entry.line.geometry.getAttribute('position')
    const count = entry.points.length / 3
    for (let pointIndex = 0; pointIndex < count; pointIndex += 1) {
      attribute.setXYZ(
        pointIndex,
        entry.points[pointIndex * 3],
        entry.points[pointIndex * 3 + 1],
        entry.points[pointIndex * 3 + 2],
      )
    }
    attribute.needsUpdate = true
    entry.line.geometry.setDrawRange(0, count)
    entry.line.visible = count > 1
    entry.line.geometry.computeBoundingSphere()
  }

  function disposeTrail(trailItemId: string) {
    const entry = trailByItemId.get(trailItemId)
    if (!entry) return
    entry.line.removeFromParent()
    entry.line.geometry.dispose()
    entry.line.material.dispose()
    trailByItemId.delete(trailItemId)
  }
  function createMotionEntry(modelRoot: any, motionItem: any) {
    modelRoot.updateWorldMatrix(true, true)
    const inverseWorldMatrix = modelRoot.matrixWorld.clone().invert(),
      floorMeshes: any = [],
      floorItem = sceneHost.document.floors
        .find((floor: any) => floor.id === motionItem.floorId)
        ?.scene.items.find((sceneItem: any) => sceneItem.id === motionItem.modelId),
      modelHeight = floorItem?.height || 0.85,
      modelDepth = floorItem?.depth || 0.5
    let robotPart: any = null
    if (
      (modelRoot.traverse((partCandidate: any) => {
        partCandidate.userData?.vacuumPart === 'robot' && (robotPart = partCandidate)
      }),
      robotPart
        ? robotPart.traverse((partMesh: any) => {
            partMesh.isMesh && partMesh.geometry && !partMesh.userData?.environmentEffect && floorMeshes.push(partMesh)
          })
        : modelRoot.traverse((mesh: any) => {
            if (!mesh.isMesh || !mesh.geometry || mesh.userData?.environmentEffect) return
            mesh.geometry.computeBoundingBox()
            const meshBounds = mesh.geometry.boundingBox
              ?.clone()
              .applyMatrix4(inverseWorldMatrix.clone().multiply(mesh.matrixWorld))
            meshBounds &&
              meshBounds.max.y < modelHeight * 0.3 &&
              meshBounds.getCenter(new three.Vector3()).z > modelDepth * 0.05 &&
              floorMeshes.push(mesh)
          }),
      !floorMeshes.length)
    )
      return null
    const combinedBounds = new three.Box3()
    floorMeshes.forEach((floorMesh: any) => combinedBounds.expandByObject(floorMesh))
    const centerPoint = modelRoot.worldToLocal(
      robotPart ? robotPart.getWorldPosition(new three.Vector3()) : combinedBounds.getCenter(new three.Vector3()),
    )
    centerPoint.y = 0
    const bodyGroup = new three.Group()
    bodyGroup.name = 'vacuum-mobile-body'
    bodyGroup.position.copy(centerPoint)
    modelRoot.add(bodyGroup)
    modelRoot.updateWorldMatrix(true, true)
    const originalTransforms = floorMeshes.map((sourceMesh: any) => ({
      mesh: sourceMesh,
      parent: sourceMesh.parent,
      position: sourceMesh.position.clone(),
      quaternion: sourceMesh.quaternion.clone(),
      scale: sourceMesh.scale.clone(),
    }))
    const bodyBounds = new three.Box3()
    floorMeshes.forEach((bodyMesh: any) => {
      bodyMesh.geometry.computeBoundingBox()
      bodyMesh.geometry.boundingBox &&
        bodyBounds.union(new three.Box3().copy(bodyMesh.geometry.boundingBox).applyMatrix4(bodyMesh.matrix))
    })
    floorMeshes.forEach((bodyMesh: any) => bodyGroup.attach(bodyMesh))
    bodyGroup.updateMatrix()
    bodyGroup.userData.contactShadowRestMatrix = bodyGroup.matrix.toArray()
    const restPosition = bodyGroup.position.clone()
    return (
      (modelRoot.userData.vacuumMobileRoot = bodyGroup),
      {
        model: modelRoot,
        mobile: bodyGroup,
        rest: restPosition,
        originals: originalTransforms,
        x: 0,
        y: 0,
        angle: 0,
        target: null as any,
        initialized: false,
        heading: {},
        lastEcovacsPosition: { point: null as any },
        regionLighting: false,
        removeShadow: null as any,
        bodyBounds,
      }
    )
  }
  function toggleVacuumShadow(motionEntry: any, isAway: boolean) {
    if (isAway === !!motionEntry.removeShadow) return
    const { mobile } = motionEntry
    if (isAway) {
      const size = motionEntry.bodyBounds.getSize(new three.Vector3()),
        center = motionEntry.bodyBounds.getCenter(new three.Vector3())
      motionEntry.removeShadow = mountDeviceGroundShadow(three, mobile, size.x, size.z, center.x, center.z)
      mobile.userData.vacuumAway = true
    } else {
      motionEntry.removeShadow?.()
      motionEntry.removeShadow = null
      delete mobile.userData.vacuumAway
      sceneHost.refreshDeviceContactShadow?.(motionEntry.item.floorId)
    }
  }
  function disposeMotionEntry(motionEntry: any) {
    toggleVacuumShadow(motionEntry, false)
    for (const transform of motionEntry.originals) {
      transform.parent.add(transform.mesh)
      transform.mesh.position.copy(transform.position)
      transform.mesh.quaternion.copy(transform.quaternion)
      transform.mesh.scale.copy(transform.scale)
    }
    motionEntry.mobile.removeFromParent()
    delete motionEntry.model.userData.vacuumMobileRoot
    // 机器人被移走/换模型时轨迹也要一起收掉，否则地上留一条无主的线。
    disposeTrail(motionEntry.item.id)
    sceneHost.invalidateReflections?.([motionEntry.item.floorId])
    sceneHost.setVacuumMoving?.(true)
    sceneHost.requestRender?.()
  }
  function updateMotionEntries() {
    for (const trackedItem of motionItems) {
      let trackedEntry: any = motionEntriesByItemId.get(trackedItem.id),
        matchedModel = findModelObject(trackedItem)
      if (trackedEntry && trackedEntry.model !== matchedModel) {
        disposeMotionEntry(trackedEntry)
        motionEntriesByItemId.delete(trackedItem.id)
        trackingRevision += 1
        poseRevision += 1
        trackedEntry = null
      }
      if (!matchedModel) continue
      const mapFrame = frameProvider(trackedItem),
        roborockPosition = roborockPositions[trackedItem.id],
        pixelsPerMeter =
          sceneHost.document?.floors?.find((floor: any) => floor.id === trackedItem.floorId)?.scene?.calibration
            ?.pixelsPerMeter || 1
      if (!trackedEntry) {
        if (!vacuumTelemetry(trackedItem, entityStates, mapFrame, { roborockPosition, pixelsPerMeter })) continue
        trackedEntry = createMotionEntry(matchedModel, trackedItem)
        if (!trackedEntry) continue
        motionEntriesByItemId.set(trackedItem.id, trackedEntry)
        trackingRevision += 1
        poseRevision += 1
      }
      trackedEntry.item = trackedItem
      const nextRegionLighting = !!sceneHost.regionLighting
      trackedEntry.regionLighting !== nextRegionLighting &&
        ((trackedEntry.regionLighting = nextRegionLighting), (trackedEntry.dirty = true))
      const telemetry = vacuumTelemetry(trackedItem, entityStates, mapFrame, {
        ...computeRestPose(trackedEntry, trackedItem),
        heading: trackedEntry.heading,
        roborockPosition,
        pixelsPerMeter,
        lastEcovacsPosition: trackedEntry.lastEcovacsPosition,
      })
      if (!telemetry) {
        trackedEntry.target = null
        continue
      }
      if (!trackedEntry.initialized) {
        trackedEntry.x = telemetry.x
        trackedEntry.y = telemetry.y
        trackedEntry.angle = telemetry.angle
        trackedEntry.initialized = true
        trackedEntry.dirty = true
        poseRevision += 1
      }
      trackedEntry.target = telemetry.paused ? null : telemetry
    }
    publishDynamicRenderObjects()
    requestRender()
  }
  return {
    sync(items: any, syncStates: any, enabled: any, nextRoborockPositions: Record<string, any> = {}, session = '') {
      motionItems = items
      entityStates = syncStates
      roborockPositions = nextRoborockPositions
      isMotionEnabled = enabled && !isDisposed
      const trackedItems = isMotionEnabled
          ? items.filter((item: any) => item.motionEnabled !== false && item.visible !== false)
          : [],
        identityByItemId = new Map(
          trackedItems.map((item: any) => [
            item.id,
            JSON.stringify([
              session,
              item.entityId,
              item.map,
              item.roborockPolling,
              item.vacuumPlatform,
              item.mapPlatform,
              vacuumMapIdentity(syncStates[item.map?.entityId], syncStates[item.entityId]),
            ]),
          ]),
        )
      for (const [itemId, entry] of motionEntriesByItemId)
        (!identityByItemId.has(itemId) || identityByItemId.get(itemId) !== entry.identity) &&
          (disposeMotionEntry(entry),
          motionEntriesByItemId.delete(itemId),
          (trackingRevision += 1),
          (poseRevision += 1))
      if (isMotionEnabled) {
        updateMotionEntries()
        for (const [itemId, entry] of motionEntriesByItemId) entry.identity = identityByItemId.get(itemId)
      } else {
        publishDynamicRenderObjects()
        sceneHost.setVacuumMoving?.(false)
      }
    },
    offset(offsetEntityId: any) {
      const offsetEntry = motionEntriesByItemId.get(offsetEntityId.replace(/^vacuum:/, ''))
      return offsetEntry
        ? {
            x: offsetEntry.x,
            y: offsetEntry.y,
          }
        : null
    },
    groundDelta(groundEntityId: any) {
      return motionEntriesByItemId.get(String(groundEntityId).replace(/^vacuum:/, ''))?.groundDelta ?? 0
    },
    trackedModel(trackedEntityId: any) {
      return motionEntriesByItemId.get(trackedEntityId)?.model
    },
    focusRadius(focusEntityId: any, focusLift: number) {
      const focusEntry = motionEntriesByItemId.get(String(focusEntityId).replace(/^vacuum:/, ''))
      if (!focusEntry) return null
      if (focusEntry.focusLift !== focusLift) {
        const worldMatrix = focusEntry.model.matrixWorld,
          [axisX, axisY, axisZ] = [0, 1, 2].map((axisIndex) =>
            new three.Vector3().setFromMatrixColumn(worldMatrix, axisIndex),
          ),
          quadraticScale =
            (axisX.lengthSq() +
              axisZ.lengthSq() +
              Math.hypot(axisX.lengthSq() - axisZ.lengthSq(), 2 * axisX.dot(axisZ))) /
            2,
          point = new three.Vector3(),
          liftedY = new three.Vector3()
        let radius = 0
        for (const { mesh: partMesh } of focusEntry.originals) {
          const positions = partMesh.geometry.attributes.position
          for (let vertexIndex = 0; vertexIndex < positions.count; vertexIndex += 1) {
            point.fromBufferAttribute(positions, vertexIndex).applyMatrix4(partMesh.matrix)
            const radialDistance = Math.hypot(point.x, point.z)
            liftedY.copy(axisY).multiplyScalar(point.y)
            liftedY.y -= focusLift
            radius = Math.max(
              radius,
              Math.sqrt(
                quadraticScale * radialDistance * radialDistance +
                  liftedY.lengthSq() +
                  2 * radialDistance * Math.hypot(liftedY.dot(axisX), liftedY.dot(axisZ)),
              ),
            )
          }
        }
        focusEntry.focusRadius = radius
        focusEntry.focusLift = focusLift
      }
      return focusEntry.focusRadius
    },
    worldPosition(worldEntityId: any) {
      const worldEntry = motionEntriesByItemId.get(worldEntityId.replace(/^vacuum:/, ''))
      return worldEntry ? worldEntry.mobile.getWorldPosition(new three.Vector3()) : null
    },
    tick(deltaSeconds: any) {
      if (!isMotionEnabled) return false
      let isMoving = false,
        hasUpdated = false
      for (const animatedEntry of motionEntriesByItemId.values()) {
        const target =
          animatedEntry.target ||
          (animatedEntry.dirty
            ? {
                x: animatedEntry.x,
                y: animatedEntry.y,
                angle: animatedEntry.angle,
              }
            : null)
        if (!target) continue
        let deltaX = target.x - animatedEntry.x,
          deltaY = target.y - animatedEntry.y,
          distance = Math.hypot(deltaX, deltaY)
        sceneHost
          .worldPoint(animatedEntry.item.floorId, target.x, target.y, 0)
          ?.distanceTo(sceneHost.worldPoint(animatedEntry.item.floorId, animatedEntry.x, animatedEntry.y, 0)) > 2.5 &&
          ((animatedEntry.x = target.x),
          (animatedEntry.y = target.y),
          (deltaX = deltaY = distance = 0),
          (animatedEntry.dirty = true))
        const smoothingFactor = 1 - Math.exp(-Math.min(deltaSeconds, 0.1) * 5)
        animatedEntry.x += deltaX * smoothingFactor
        animatedEntry.y += deltaY * smoothingFactor
        let angleDelta = Math.atan2(
          Math.sin(target.angle - animatedEntry.angle),
          Math.cos(target.angle - animatedEntry.angle),
        )
        if (
          ((animatedEntry.angle += angleDelta * smoothingFactor),
          distance > 0.02 || Math.abs(angleDelta) > 0.002
            ? (isMoving = true)
            : ((animatedEntry.x = target.x), (animatedEntry.y = target.y), (animatedEntry.angle = target.angle)),
          distance < 0.000001 && Math.abs(angleDelta) < 0.000001 && !animatedEntry.dirty)
        )
          continue
        animatedEntry.dirty = false
        hasUpdated = true
        const floorOrigin = sceneHost.worldPoint(animatedEntry.item.floorId, 0, 0, 0),
          floorTarget = sceneHost.worldPoint(animatedEntry.item.floorId, animatedEntry.x, animatedEntry.y, 0)
        if (!floorOrigin || !floorTarget) continue
        animatedEntry.model.updateWorldMatrix(true, false)
        const restWorldPosition = animatedEntry.model.localToWorld(animatedEntry.rest.clone()),
          targetWorldPosition = restWorldPosition.add(floorTarget.sub(floorOrigin)),
          groundDelta = vacuumGroundDelta(sceneHost, animatedEntry.item, animatedEntry.x, animatedEntry.y)
        animatedEntry.groundDelta = groundDelta
        targetWorldPosition.y += groundDelta
        animatedEntry.mobile.position.copy(animatedEntry.model.worldToLocal(targetWorldPosition))
        animatedEntry.mobile.rotation.y = -animatedEntry.angle
        toggleVacuumShadow(
          animatedEntry,
          animatedEntry.regionLighting && (animatedEntry.x !== 0 || animatedEntry.y !== 0 || animatedEntry.angle !== 0),
        )
        animatedEntry.mobile.updateWorldMatrix(true, true)
        sceneHost.invalidateReflections?.([animatedEntry.item.floorId])
        // 走过一段就记一个点：只在「正在清扫」时记，回充路上不留痕。
        !animatedEntry.item.traceOnlyTrailDisabled &&
          appendTrailPoint(animatedEntry.item, animatedEntry.x, animatedEntry.y)
      }
      hasUpdated && (poseRevision += 1)
      return (
        sceneHost.setVacuumMoving?.(isMoving || hasUpdated),
        hasUpdated && (sceneHost.requestDynamicRender ? sceneHost.requestDynamicRender() : sceneHost.requestRender?.()),
        isMoving || hasUpdated
      )
    },
    get trackingRevision() {
      return trackingRevision
    },
    get poseRevision() {
      return poseRevision
    },
    hasTracking(trackedEntityId: any) {
      return motionEntriesByItemId.has(trackedEntityId.replace(/^vacuum:/, ''))
    },
    dispose() {
      isDisposed = true
      for (const disposedEntry of motionEntriesByItemId.values()) disposeMotionEntry(disposedEntry)
      for (const trailItemId of [...trailByItemId.keys()]) disposeTrail(trailItemId)
      motionEntriesByItemId.clear()
      trackingRevision += 1
      poseRevision += 1
      publishDynamicRenderObjects()
      sceneHost.setVacuumMoving?.(false)
    },
  }
}
export function vacuumBirdCamera(camera: any, focusPoint: any) {
  const offsetX = (camera?.position?.[0] || 0) - (camera?.target?.[0] || 0),
    offsetZ = (camera?.position?.[2] || 1) - (camera?.target?.[2] || 0),
    horizontalDistance = Math.hypot(offsetX, offsetZ) || 1
  return {
    ...camera,
    mode: 'perspective',
    position: [
      focusPoint[0] + (offsetX / horizontalDistance) * 2.5,
      focusPoint[1] + 6,
      focusPoint[2] + (offsetZ / horizontalDistance) * 2.5,
    ],
    target: [...focusPoint],
    up: [0, 1, 0],
    zoom: 1,
    focalLength: 40,
    frameSize: 5,
  }
}
export function vacuumFollowPose(sourceCamera: any, followTarget: any) {
  return {
    ...sourceCamera,
    target: [...followTarget],
    position: sourceCamera.position.map(
      (componentValue: any, axisIndex: any) =>
        followTarget[axisIndex] + componentValue - sourceCamera.target[axisIndex],
    ),
  }
}
export function createVacuumFollowCamera(cameraThree: any) {
  const raycaster = new cameraThree.Raycaster(),
    hiddenMaterialsByMesh = new Map<any, { original: any; clones: any[]; replacement: any }>()
  let cachedModelRoot: any = null,
    cachedSceneRevision: any = null,
    cachedOccluderKey = '',
    occluderMeshes: any = []
  function collectOccluders(occluderSceneHost: any, occlusionItem: any) {
    const occluderKey = JSON.stringify([occlusionItem.floorId, occlusionItem.modelId])
    ;(cachedModelRoot === occluderSceneHost.modelRoot &&
      cachedSceneRevision === occluderSceneHost.sceneRevision &&
      cachedOccluderKey === occluderKey) ||
      (restoreHiddenMaterials(),
      (cachedModelRoot = occluderSceneHost.modelRoot),
      (cachedSceneRevision = occluderSceneHost.sceneRevision),
      (cachedOccluderKey = occluderKey),
      (occluderMeshes = []),
      cachedModelRoot?.traverse((traversedObject: any) => {
        if (!(!traversedObject.isMesh || !traversedObject.geometry)) {
          for (let ancestorObject = traversedObject; ancestorObject; ancestorObject = ancestorObject.parent)
            if (
              ancestorObject.userData?.environmentEffect ||
              (ancestorObject.userData?.environmentFloorId === occlusionItem.floorId &&
                ancestorObject.userData?.environmentModelId === occlusionItem.modelId)
            )
              return
          occluderMeshes.push(traversedObject)
        }
      }))
  }
  function restoreHiddenMaterials() {
    for (const [occluderMesh, hiddenMaterialEntry] of hiddenMaterialsByMesh) {
      occluderMesh.material === hiddenMaterialEntry.replacement &&
        (occluderMesh.material = hiddenMaterialEntry.original)
      hiddenMaterialEntry.clones.forEach((disposedClone) => disposedClone.dispose())
    }
    hiddenMaterialsByMesh.clear()
  }
  function revealFurniture(revealSceneHost: any, revealItem: any, revealFocus: any, cameraPosition: any) {
    collectOccluders(revealSceneHost, revealItem)
    const visibleMeshSet = new Set<any>()
    for (const [sampleOffsetX, sampleOffsetZ] of [
      [0, 0],
      [0.18, 0],
      [-0.18, 0],
      [0, 0.18],
      [0, -0.18],
    ]) {
      const samplePoint = revealFocus.clone().add(new cameraThree.Vector3(sampleOffsetX, 0, sampleOffsetZ)),
        rayDirection = samplePoint.sub(cameraPosition),
        rayDistance = rayDirection.length()
      raycaster.set(cameraPosition, rayDirection.normalize())
      raycaster.near = 0
      raycaster.far = Math.max(0, rayDistance - 0.015)
      for (const intersection of raycaster.intersectObjects(occluderMeshes, false)) {
        let isVisible = true
        for (let visibleAncestor = intersection.object; visibleAncestor; visibleAncestor = visibleAncestor.parent)
          visibleAncestor.visible || (isVisible = false)
        isVisible && visibleMeshSet.add(intersection.object)
      }
    }
    for (const [hiddenMesh, staleMaterialEntry] of hiddenMaterialsByMesh)
      visibleMeshSet.has(hiddenMesh) ||
        (hiddenMesh.material === staleMaterialEntry.replacement && (hiddenMesh.material = staleMaterialEntry.original),
        staleMaterialEntry.clones.forEach((staleClone) => staleClone.dispose()),
        hiddenMaterialsByMesh.delete(hiddenMesh))
    for (const visibleMesh of visibleMeshSet) {
      let materialEntry = hiddenMaterialsByMesh.get(visibleMesh)
      if (!materialEntry) {
        const originalMaterial = visibleMesh.material,
          materialList = Array.isArray(originalMaterial) ? originalMaterial : [originalMaterial],
          clonedMaterials = materialList.map((material) => material.clone())
        materialEntry = {
          original: originalMaterial,
          clones: clonedMaterials,
          replacement: Array.isArray(originalMaterial) ? clonedMaterials : clonedMaterials[0],
        }
        hiddenMaterialsByMesh.set(visibleMesh, materialEntry)
        visibleMesh.material = materialEntry.replacement
      }
      const originalMaterials = Array.isArray(materialEntry.original)
        ? materialEntry.original
        : [materialEntry.original]
      materialEntry.clones.forEach((materialClone, materialIndex) => {
        materialClone.copy(originalMaterials[materialIndex])
        materialClone.transparent = true
        materialClone.opacity = Math.min(originalMaterials[materialIndex].opacity, 0.1)
        materialClone.depthWrite = false
      })
    }
  }
  return {
    reset: restoreHiddenMaterials,
    reveal: revealFurniture,
  }
}
