/** mountStage handler clusters — wired via explicit host from stage.ts */
import { createMarkerStateIndex } from '../state-update-plan'
import { countMarkerWrite } from '@/core/perf/render-counters'
import { markerVisibilityHint } from './marker-visibility'
import { placeMarker } from './marker-placement'
import { bathHeaterState } from '../../devices/bath-heater/bath-heater'
import { purifierState } from '../../devices/purifier/purifier-state'
import { carState } from '../../devices/vehicle/vehicle'
import { speakerState } from '../../devices/speaker/speaker'
import { lockState as lockStateImpl } from '../../security/security'
import { vacuumQuip } from '../../devices/vacuum/vacuum'
import { vacuumStatusPresentation } from '../../devices/vacuum/vacuum'
import { televisionState } from '../../devices/television/television'
import { isMediaDeviceKind } from '@/studio/bridge/presets'
import { isGenericDeviceKind } from '../../devices/device/device'
import { nasDeviceState } from '../../devices/nas/nas'
import { coverState as coverStateImpl, coverIconIsOn } from '../../devices/cover/cover'
import { climateState as climateStateImpl } from '../../devices/climate/climate'
import { floorHeatingState } from '../../devices/climate/underfloor-heating-state'
import { resolveMarkerIconSize, createStageElement, lampIconSvgMarkup } from './stage-shared'

function resolvedMarkerHeight(marker: any, host: any) {
  if (Number.isFinite(marker.heightOffset)) {
    const model = host.sceneMetadata?.floors?.find((floor: any) => floor.id === marker.floorId)
    const collection = Object.values(model || {}).find(
      (entry) => Array.isArray(entry) && entry.some((item: any) => item.id === marker.modelId),
    ) as any[] | undefined
    const item = collection?.find((entry) => entry.id === marker.modelId)
    return (Number(item?.height) || Number(marker.height) || 0) + Number(marker.heightOffset)
  }
  if (marker.followFloor) {
    const floor = host.sceneMetadata?.floors?.find((entry: any) => entry.id === marker.floorId)
    return (Number(floor?.elevation) || 0) + (Number(marker.height) || 0)
  }
  return marker.height
}
import {
  temperatureHumidityReading as readTemperatureHumidity,
  environmentMetricTone,
  environmentStateTimestampMs,
  temperatureHumidityEntities,
  DEFAULT_LABEL_SIZE as defaultLabelSize,
  DEFAULT_LABEL_ICON_SIZE as defaultLabelIconSize,
  MAX_LABEL_SIZE as maxLabelSize,
  MAX_LABEL_ICON_SIZE as maxLabelIconSize,
  MIN_LABEL_SIZE as minLabelSize,
  MIN_LABEL_ICON_SIZE as minLabelIconSize,
} from '@/studio/bridge/temperature-humidity'
import { createMarkerTouch, nearestMarkerTarget } from '../marker-input'
import { bindMarkerLongPress, type MarkerLongPressHost } from './marker-long-press'
import { buttonIconSize as resolveButtonIconSize } from '@/studio/bridge/presets'
import { CARD_TEXT_SIZE_PX as cardTextSizePx } from '@/studio/bridge/presets'
import {
  securityAlarmReadings,
  overlayEligibleAlarms,
  securityAlarmReading,
  renderSecurityAlarmCard,
} from '../../security/security'
import { updateCarCard } from '../../devices/vehicle/vehicle'
import { cameraOnline, cameraSourceConfigured } from '../../devices/camera/camera'
import { backgroundOpacity as labelBackgroundOpacity } from '../label-appearance'
import {
  ENVIRONMENT_METRICS as environmentMetricNames,
  layoutEnvironmentReadings,
} from '@/studio/bridge/temperature-humidity'
import { DEFAULT_BUTTON_SIZE as defaultButtonSize } from '@/studio/bridge/presets'
import { normalizeSceneStyle } from '@/studio/shared/scene-styles'
import { type StageHandlersHost } from './host'
import { markerDomCache, setMarkerAttr, setMarkerStyle, toggleMarkerClass } from './marker-dom-cache'

export function createRenderMarkerPositions(host: StageHandlersHost) {
  // 相机矩阵逐 float 比对缓存，避免每帧把 32 个矩阵元素拼接成字符串。
  const lastCameraElements = new Float32Array(32)
  let lastMarkerWidth = 0,
    lastMarkerHeight = 0,
    lastUniformOverviewStack = false,
    hasCameraMatrixSignature = false,
    lastMarkerMotionActive = false
  let markerMotionIdleTimer: ReturnType<typeof setTimeout> | null = null
  function setMarkerMotionActive(active: boolean) {
    if (markerMotionIdleTimer !== null) {
      clearTimeout(markerMotionIdleTimer)
      markerMotionIdleTimer = null
    }
    if (!active) {
      if (lastMarkerMotionActive) {
        lastMarkerMotionActive = false
        host.markerLayerElement.classList.remove('has-marker-motion')
      }
      return
    }
    if (!lastMarkerMotionActive) {
      lastMarkerMotionActive = true
      host.markerLayerElement.classList.add('has-marker-motion')
    }
    // 惯性/跟拍等运动结束不一定会再回调一帧：用短尾定时器兜底移除 will-change，避免常驻合成层。
    markerMotionIdleTimer = setTimeout(() => {
      markerMotionIdleTimer = null
      if (!lastMarkerMotionActive) return
      lastMarkerMotionActive = false
      host.markerLayerElement.classList.remove('has-marker-motion')
    }, 180)
  }
  return function renderMarkerPositions(isForced = false) {
    if (host.isRangeEditorOpen || host.isCameraMoving || host.isControlBusy) return
    ;(host.mountOptions.floorTransitionActive || host.cameraMotionSnapshot) && host.screenOutlines.pause()
    host.screenOutlines.update()
    host.editorSelectionOutlines.update()
    const isConcealGraceElapsed = host.lastInteractionMs !== null && performance.now() - host.lastInteractionMs >= 240
    if (isConcealGraceElapsed && !host.vacuumWorkingLayerElement.childElementCount) {
      host.lastRenderSignature = ''
      setMarkerMotionActive(false)
      return
    }
    host.mountOptions.camera.updateMatrixWorld()
    ;(host.cachedDocumentSource !== host.mountOptions.document ||
      host.cachedDocumentFloorId !== host.selectedFloorId) &&
      (host.sceneCacheByKey.clear(),
      (host.cachedDocumentSource = host.mountOptions.document),
      (host.cachedDocumentFloorId = host.selectedFloorId))
    const renderCanvasRect = host.containerViewportSize || host.element.getBoundingClientRect(),
      markerViewportWidth = (host.hasStageRect() && host.mediaViewportSize?.width) || renderCanvasRect.width,
      markerViewportHeight = (host.hasStageRect() && host.mediaViewportSize?.height) || renderCanvasRect.height
    if (host.outgoingGhostAnimation && host.mountOptions.presentationPoint)
      for (const outgoingMarker of host.outgoingGhostAnimation.outgoing) {
        if (!outgoingMarker.node) continue
        const presentationPoint = host.mountOptions.presentationPoint(
          outgoingMarker.floorId,
          outgoingMarker.x,
          outgoingMarker.y,
          outgoingMarker.height,
        )
        if (!presentationPoint) {
          outgoingMarker.node.hidden = true
          continue
        }
        const project = presentationPoint.project(host.mountOptions.camera)
        outgoingMarker.node.hidden =
          project.z < -1 || project.z > 1 || Math.abs(project.x) > 1.05 || Math.abs(project.y) > 1.05
        placeMarker(
          outgoingMarker.node,
          ((project.x + 1) * markerViewportWidth) / 2,
          ((1 - project.y) * markerViewportHeight) / 2,
        )
      }
    const isUniformOverviewStack =
      host.selectedFloorId === 'all' && host.mountOptions.document.uniformOverviewStack === true
    const worldElements = host.mountOptions.camera.matrixWorld.elements,
      projectionElements = host.mountOptions.camera.projectionMatrix.elements
    let isMatrixChanged = !hasCameraMatrixSignature
    if (!isMatrixChanged) {
      for (let matrixIndex = 0; matrixIndex < 16; matrixIndex++) {
        if (lastCameraElements[matrixIndex] !== worldElements[matrixIndex]) {
          isMatrixChanged = true
          break
        }
      }
      if (!isMatrixChanged)
        for (let matrixIndex = 0; matrixIndex < 16; matrixIndex++) {
          if (lastCameraElements[16 + matrixIndex] !== projectionElements[matrixIndex]) {
            isMatrixChanged = true
            break
          }
        }
    }
    const renderSignatureChanged =
      host.lastRenderSignature === '' ||
      markerViewportWidth !== lastMarkerWidth ||
      markerViewportHeight !== lastMarkerHeight ||
      isUniformOverviewStack !== lastUniformOverviewStack ||
      isMatrixChanged
    if (isForced === true || host.mountOptions.floorTransitionActive || renderSignatureChanged) {
      host.lastRenderSignature = 'rendered'
      setMarkerMotionActive(!!host.mountOptions.floorTransitionActive || !!host.cameraMotionSnapshot || isMatrixChanged)
      lastMarkerWidth = markerViewportWidth
      lastMarkerHeight = markerViewportHeight
      lastUniformOverviewStack = isUniformOverviewStack
      if (isMatrixChanged) {
        for (let matrixIndex = 0; matrixIndex < 16; matrixIndex++) {
          lastCameraElements[matrixIndex] = worldElements[matrixIndex]
          lastCameraElements[16 + matrixIndex] = projectionElements[matrixIndex]
        }
        hasCameraMatrixSignature = true
      }
      for (const layoutMarkerItem of host.markerBindings()) {
        const layoutMarkerSnapshot =
            host.activePointerDrag?.id === layoutMarkerItem.id
              ? {
                  ...layoutMarkerItem,
                  ...host.activePointerDrag.point,
                  ...(layoutMarkerItem.securityAlarm === true && layoutMarkerItem.positionMode === 'fixed'
                    ? {
                        fixedX: host.activePointerDrag.point.x,
                        fixedY: host.activePointerDrag.point.y,
                      }
                    : {}),
                }
              : layoutMarkerItem,
          layoutMarkerId = layoutMarkerSnapshot.id,
          layoutMarkerElement = host.map.get(layoutMarkerId)
        if (
          !layoutMarkerElement ||
          (isConcealGraceElapsed && layoutMarkerElement.parentElement === host.markerLayerElement)
        )
          continue
        // 告警标签：`hidden` 永不显示，`alarm` 只在报警态出现；编辑态照常显示。
        const alarmLabelVisible =
            !layoutMarkerSnapshot.securityAlarm ||
            (layoutMarkerSnapshot.labelMode !== 'hidden' &&
              (layoutMarkerSnapshot.labelMode !== 'alarm' ||
                securityAlarmReading(layoutMarkerSnapshot, host.deviceStates).on)),
          isMarkerVisible =
            (host.isEditing || alarmLabelVisible) &&
            (host.isEditing || layoutMarkerSnapshot.deviceKind !== 'presence') &&
            (host.isEditing || layoutMarkerSnapshot.visible !== false) &&
            (host.isEditing || layoutMarkerSnapshot.buttonHidden !== true) &&
            layoutMarkerSnapshot.modelAvailable !== false &&
            (host.selectedFloorId === 'all' || layoutMarkerSnapshot.floorId === host.selectedFloorId)
        // 固定位置告警标签：不跟随户型，直接按画面百分比（fixedX/fixedY 0–100）落点。
        if (layoutMarkerSnapshot.securityAlarm === true && layoutMarkerSnapshot.positionMode === 'fixed') {
          layoutMarkerElement.hidden = !isMarkerVisible
          if (isMarkerVisible) {
            const at = (percent: unknown, size: number) =>
              ((Number.isFinite(Number(percent)) ? Math.max(0, Math.min(100, Number(percent))) : 50) / 100) * size
            placeMarker(
              layoutMarkerElement,
              at(layoutMarkerSnapshot.fixedX, markerViewportWidth),
              at(layoutMarkerSnapshot.fixedY, markerViewportHeight),
            )
          }
          continue
        }
        let cachedWorldPoint = host.sceneCacheByKey.get(layoutMarkerId)
        isMarkerVisible &&
          (!cachedWorldPoint ||
            cachedWorldPoint.floorId !== layoutMarkerSnapshot.floorId ||
            cachedWorldPoint.x !== layoutMarkerSnapshot.x ||
            cachedWorldPoint.y !== layoutMarkerSnapshot.y ||
            cachedWorldPoint.height !== resolvedMarkerHeight(layoutMarkerSnapshot, host) ||
            cachedWorldPoint.heightOffset !== layoutMarkerSnapshot.heightOffset ||
            cachedWorldPoint.followFloor !== layoutMarkerSnapshot.followFloor) &&
          ((cachedWorldPoint = {
            floorId: layoutMarkerSnapshot.floorId,
            x: layoutMarkerSnapshot.x,
            y: layoutMarkerSnapshot.y,
            height: resolvedMarkerHeight(layoutMarkerSnapshot, host),
            heightOffset: layoutMarkerSnapshot.heightOffset,
            followFloor: layoutMarkerSnapshot.followFloor,
            point: host.mountOptions.worldPoint(
              layoutMarkerSnapshot.floorId,
              layoutMarkerSnapshot.x,
              layoutMarkerSnapshot.y,
              resolvedMarkerHeight(layoutMarkerSnapshot, host),
            ),
          }),
          host.sceneCacheByKey.set(layoutMarkerId, cachedWorldPoint))
        const markerPresentationPoint =
          isMarkerVisible &&
          ((host.mountOptions.floorTransitionActive || isUniformOverviewStack) && host.mountOptions.presentationPoint
            ? host.mountOptions.presentationPoint(
                layoutMarkerSnapshot.floorId,
                layoutMarkerSnapshot.x,
                layoutMarkerSnapshot.y,
                resolvedMarkerHeight(layoutMarkerSnapshot, host),
              )
            : cachedWorldPoint?.point)
        if (!markerPresentationPoint) {
          layoutMarkerElement.hidden = true
          continue
        }
        const projectedPoint = host.scratchVector.copy(markerPresentationPoint).project(host.mountOptions.camera)
        layoutMarkerElement.hidden =
          projectedPoint.z < -1 ||
          projectedPoint.z > 1 ||
          Math.abs(projectedPoint.x) > 1.05 ||
          Math.abs(projectedPoint.y) > 1.05
        placeMarker(
          layoutMarkerElement,
          ((projectedPoint.x + 1) * markerViewportWidth) / 2,
          ((1 - projectedPoint.y) * markerViewportHeight) / 2,
        )
      }
    }
    // 胎压标签自己算投影（锚点来自车模包围盒），每帧都要走，不受上方签名缓存影响。
    host.carTires.project({
      width: markerViewportWidth,
      height: markerViewportHeight,
      camera: host.mountOptions.camera,
    })
  }
}

export function createPickMarkerAtPoint(host: StageHandlersHost) {
  return function pickMarkerAtPoint(pickPointerEvent: any, fallbackMarkerId: any) {
    if (host.isEditing) return fallbackMarkerId
    const pointerX = pickPointerEvent.clientX,
      pointerY = pickPointerEvent.clientY
    // 读阶段：一次性收集候选矩形，先按包含关系裁剪，避免对全部标记逐个 getComputedStyle。
    const rectCandidates: Array<{
      id: any
      element: any
      rect: DOMRect
      offsetWidth: number
      offsetHeight: number
    }> = []
    for (const [candidateMarkerId, candidateMarkerElement] of host.map) {
      if (candidateMarkerElement.hidden || candidateMarkerElement.disabled || candidateMarkerElement.closest('[inert]'))
        continue
      const candidateMarkerRect = candidateMarkerElement.getBoundingClientRect()
      if (candidateMarkerRect.width <= 0 || candidateMarkerRect.height <= 0) continue
      if (
        pointerX < candidateMarkerRect.left ||
        pointerX > candidateMarkerRect.right ||
        pointerY < candidateMarkerRect.top ||
        pointerY > candidateMarkerRect.bottom
      )
        continue
      rectCandidates.push({
        id: candidateMarkerId,
        element: candidateMarkerElement,
        rect: candidateMarkerRect,
        offsetWidth: candidateMarkerElement.offsetWidth,
        offsetHeight: candidateMarkerElement.offsetHeight,
      })
    }
    if (!rectCandidates.length) return fallbackMarkerId
    const hitCandidates: any[] = []
    for (const candidate of rectCandidates) {
      const computedStyle2 = window.getComputedStyle(candidate.element)
      if (computedStyle2.pointerEvents === 'none' || computedStyle2.visibility === 'hidden') continue
      if (!(candidate.offsetWidth > 0 && candidate.offsetHeight > 0)) continue
      const candidateMarkerRect = candidate.rect
      hitCandidates.push({
        id: candidate.id,
        rect: candidateMarkerRect,
        width:
          ((parseFloat(candidate.element.style.width) || candidate.offsetWidth) * candidateMarkerRect.width) /
          candidate.offsetWidth,
        height:
          ((parseFloat(candidate.element.style.height) || candidate.offsetHeight) * candidateMarkerRect.height) /
          candidate.offsetHeight,
      })
    }
    return nearestMarkerTarget(hitCandidates, pointerX, pointerY) || fallbackMarkerId
  }
}

function applyEnvironmentToneClass(element: Element | null, tone: ReturnType<typeof environmentMetricTone>) {
  if (!element) return
  element.classList.toggle('is-tone-good', tone === 'good')
  element.classList.toggle('is-tone-warn', tone === 'warn')
  element.classList.toggle('is-tone-bad', tone === 'bad')
  element.classList.toggle('is-tone-unknown', tone === 'unknown')
}

type EnvironmentSample = { timestamp: number; value: number }
const environmentSamplesByHost = new WeakMap<object, Map<string, EnvironmentSample[]>>()

function recordEnvironmentSample(host: object, entityId: string, value: number): EnvironmentSample[] {
  if (!entityId || !Number.isFinite(value)) return []
  let samplesByEntity = environmentSamplesByHost.get(host)
  if (!samplesByEntity) {
    samplesByEntity = new Map()
    environmentSamplesByHost.set(host, samplesByEntity)
  }
  let samples = samplesByEntity.get(entityId)
  if (!samples) {
    samples = []
    samplesByEntity.set(entityId, samples)
  }
  const now = Date.now()
  const lastSample = samples[samples.length - 1]
  if (!lastSample) samples.push({ timestamp: now, value })
  else if (lastSample.value === value) {
    if (now - lastSample.timestamp >= 10 * 60 * 1000) {
      samples.push({ timestamp: now, value })
      if (samples.length > 48) samples.splice(0, samples.length - 48)
    }
  } else if (now - lastSample.timestamp < 2000 && samples.length > 1) {
    lastSample.value = value
    lastSample.timestamp = now
  } else {
    samples.push({ timestamp: now, value })
    if (samples.length > 48) samples.splice(0, samples.length - 48)
  }
  return samples
}

function environmentTrendDirection(samples: EnvironmentSample[]): string {
  if (samples.length < 2) return ''
  const firstValue = samples[0].value,
    lastValue = samples[samples.length - 1].value,
    threshold = Math.max(Math.abs(firstValue) * 0.01, 0.1)
  if (lastValue > firstValue + threshold) return '上升'
  if (lastValue < firstValue - threshold) return '下降'
  return '平稳'
}

function updateEnvironmentSparkline(
  host: object,
  entityId: string,
  rowElement: Element | null,
  numericValue: number,
  available: boolean,
): string {
  if (!rowElement) return ''
  if (!available || !Number.isFinite(numericValue)) {
    rowElement.querySelector('.i3d-meter-sparkline')?.setAttribute('hidden', '')
    return ''
  }
  const samples = recordEnvironmentSample(host, entityId, numericValue)
  let sparklineElement = rowElement.querySelector('.i3d-meter-sparkline') as SVGElement | null
  if (!sparklineElement) {
    sparklineElement = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
    sparklineElement.setAttribute('class', 'i3d-meter-sparkline')
    sparklineElement.setAttribute('viewBox', '0 0 100 12')
    sparklineElement.setAttribute('preserveAspectRatio', 'none')
    sparklineElement.setAttribute('aria-hidden', 'true')
    const pathElement = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    pathElement.setAttribute('vector-effect', 'non-scaling-stroke')
    sparklineElement.append(pathElement)
    rowElement.append(sparklineElement)
  }
  if (samples.length < 2) {
    sparklineElement.setAttribute('hidden', '')
    return ''
  }
  const values = samples.map((sample) => sample.value),
    minValue = Math.min(...values),
    maxValue = Math.max(...values),
    span = Math.max(0.0001, maxValue - minValue),
    pathElement = sparklineElement.querySelector('path')
  if (pathElement) {
    const pointCount = samples.length
    pathElement.setAttribute(
      'd',
      samples
        .map((sample, index) => {
          const x = pointCount === 1 ? 50 : (index / (pointCount - 1)) * 100,
            y = 10 - ((sample.value - minValue) / span) * 8
          return (index === 0 ? 'M' : 'L') + x.toFixed(2) + ' ' + y.toFixed(2)
        })
        .join(' '),
    )
  }
  sparklineElement.removeAttribute('hidden')
  return environmentTrendDirection(samples)
}

export function createSyncMarkers(host: StageHandlersHost) {
  return function syncMarkers(markerChange: any = null) {
    if (host.isCameraMoving) return
    markerChange || (host.stateUpdatePlanner.invalidate(), host.stageModelIndex.invalidate())
    host.wakeSceneBackground()
    host.markerLayerElement.classList.toggle('is-editing', host.isEditing)
    const syncMarkerItems = host
        .markerBindings()
        .filter((filteredMarkerItem: any) => host.isEditing || filteredMarkerItem.deviceKind !== 'presence'),
      visibleMarkerIdSet = new Set(syncMarkerItems.map((visibleMarkerItem: any) => visibleMarkerItem.id))
    let hasMarkerChange = false
    for (const [existingMarkerId, existingMarkerElement] of host.map)
      visibleMarkerIdSet.has(existingMarkerId) ||
        (existingMarkerElement.remove(),
        host.map.delete(existingMarkerId),
        host.sceneCacheByKey.delete(existingMarkerId),
        (hasMarkerChange = true))
    const changedEntityIds =
      markerChange && markerChange.changed instanceof Set ? (markerChange.changed as Set<string>) : null
    const affectedMarkerIds = changedEntityIds?.size
      ? new Set(createMarkerStateIndex(syncMarkerItems).affectedBy(changedEntityIds))
      : null
    // 常驻计数：本帧真正进入写块的 marker 数量。有了它，「批量帧退化成全量重写」这种回退才能被 perf-baseline 断言，而不是只能靠肉眼看卡顿。
    let writtenMarkerCount = 0
    for (const syncMarkerItem of syncMarkerItems) {
      let syncMarkerElement = host.map.get(syncMarkerItem.id)
      if (syncMarkerElement && markerChange) {
        const isDirectlyAffected = affectedMarkerIds?.has(syncMarkerItem.id) === true
        if (!isDirectlyAffected && !markerChange.affects(syncMarkerItem)) continue
      }
      writtenMarkerCount += 1
      if (((hasMarkerChange = true), !syncMarkerElement)) {
        syncMarkerElement = createStageElement(
          syncMarkerItem.passiveSensor ||
            syncMarkerItem.securityAlarm ||
            ['temperature-humidity', 'smallcar', 'lock'].includes(syncMarkerItem.deviceKind)
            ? 'div'
            : 'button',
          'i3d-marker',
        )
        syncMarkerElement.type = 'button'
        const markerTouch = createMarkerTouch((markerHitEvent: any) =>
          host.pickMarkerAtPoint(markerHitEvent, syncMarkerItem.id),
        )
        syncMarkerElement.addEventListener('pointerdown', (dragDownEvent: any) => {
          host.isEditing || markerTouch.down(dragDownEvent)
        })
        // 逐灯「长按打开弹窗」（判定与计时见 `marker-long-press.ts`）。
        bindMarkerLongPress(host as unknown as MarkerLongPressHost, syncMarkerElement, syncMarkerItem.id)
        syncMarkerElement.addEventListener('pointermove', (dragMoveEvent: any) => markerTouch.move(dragMoveEvent))
        syncMarkerElement.addEventListener('pointerup', (dragUpEvent: any) => markerTouch.up(dragUpEvent))
        syncMarkerElement.addEventListener('pointercancel', () => markerTouch.cancel())
        syncMarkerElement.addEventListener('click', (markerClickEvent: any) => {
          if ((markerClickEvent.stopPropagation(), syncMarkerElement.dataset.previewReference === 'true')) {
            host.selectPreviewReference(syncMarkerItem.id)
            return
          }
          if (
            (host.findBindingById(syncMarkerItem.id)?.passiveSensor &&
              syncMarkerItem.deviceKind !== 'temperature-humidity') ||
            host.isCameraMoving ||
            host.isAwaitingFloorViewAdjust ||
            host.panelDisplayMode === 'edit' ||
            (!host.isEditing && host.findBindingById(syncMarkerItem.id)?.buttonHidden === true)
          )
            return
          if (syncMarkerElement.dataset.dragged === 'true') {
            syncMarkerElement.dataset.dragged = ''
            return
          }
          const clickedMarkerId =
              !host.isEditing && markerClickEvent.detail > 0
                ? host.pickMarkerAtPoint(markerClickEvent, syncMarkerItem.id)
                : syncMarkerItem.id,
            target = host.isEditing ? syncMarkerItem.id : markerTouch.target(markerClickEvent, clickedMarkerId)
          target && host.activateMarker(target, true)
        })
        syncMarkerElement.addEventListener('keydown', (markerKeyEvent: any) => {
          if (!['Enter', ' '].includes(markerKeyEvent.key)) return
          if (syncMarkerElement.tagName === 'BUTTON' && !host.isEditing) return
          if (!host.isEditing && !['temperature-humidity', 'smallcar'].includes(syncMarkerItem.deviceKind)) return
          markerKeyEvent.preventDefault()
          if (syncMarkerElement.dataset.previewReference === 'true') host.selectPreviewReference(syncMarkerItem.id)
          else host.activateMarker(syncMarkerItem.id, true)
        })
        syncMarkerElement.addEventListener('pointerdown', (markerDragEvent: any) => {
          syncMarkerElement.dataset.previewReference === 'true' ||
            host.beginMarkerDrag(markerDragEvent, syncMarkerItem.id)
        })
        syncMarkerElement.addEventListener('pointermove', host.moveMarkerDrag)
        syncMarkerElement.addEventListener('pointerup', host.endMarkerDrag)
        syncMarkerElement.addEventListener('pointercancel', host.cancelMarkerDrag)
        host.markerLayerElement.append(syncMarkerElement)
        host.map.set(syncMarkerItem.id, syncMarkerElement)
      }
      const markerIcon = /^mdi:[a-z0-9-]+$/.test(syncMarkerItem.icon || '') ? syncMarkerItem.icon : '',
        isVacuumDevice = syncMarkerItem.deviceKind === 'vacuum',
        isVacuumRoomDevice = syncMarkerItem.deviceKind === 'vacuum-room'
      if (syncMarkerItem.isCurtainGroup) {
        const memberIconList = syncMarkerItem.memberItems.map((memberIconItem: any) =>
            /^mdi:[a-z0-9-]+$/.test(memberIconItem.icon || '') ? memberIconItem.icon : 'mdi:curtains',
          ),
          join = memberIconList.join('|')
        syncMarkerElement.dataset.groupIcons !== join &&
          ((syncMarkerElement.dataset.groupIcons = join),
          syncMarkerElement.replaceChildren(
            ...memberIconList.map((memberIconName: any) => {
              const groupIconElement = createStageElement('span', 'i3d-marker-icon i3d-curtain-group-icon'),
                groupIconMaskUrl = 'url("/api/v1/icons/asset/' + memberIconName.slice(4) + '.svg")'
              return (
                groupIconElement.style.setProperty('mask-image', groupIconMaskUrl),
                groupIconElement.style.setProperty('-webkit-mask-image', groupIconMaskUrl),
                groupIconElement
              )
            }),
          ))
      } else {
        if (
          !isVacuumDevice &&
          !syncMarkerItem.securityAlarm &&
          syncMarkerItem.deviceKind !== 'smallcar' &&
          syncMarkerItem.deviceKind !== 'temperature-humidity' &&
          syncMarkerElement.dataset.icon !== markerIcon
        ) {
          if (((syncMarkerElement.dataset.icon = markerIcon), markerIcon)) {
            const markerIconElement = createStageElement('span', 'i3d-marker-icon')
            markerIconElement.setAttribute('aria-hidden', 'true')
            const markerIconMaskUrl = 'url("/api/v1/icons/asset/' + markerIcon.slice(4) + '.svg")'
            markerIconElement.style.setProperty('mask-image', markerIconMaskUrl)
            markerIconElement.style.setProperty('-webkit-mask-image', markerIconMaskUrl)
            syncMarkerElement.replaceChildren(markerIconElement)
          } else syncMarkerElement.innerHTML = lampIconSvgMarkup
        }
      }
      const markerPresentationState = syncMarkerItem.isLightCombination
          ? {
              available: syncMarkerItem.memberItems.some(
                (member: any) => host.readLightState(member.entityId).available,
              ),
              on: syncMarkerItem.memberItems.some((member: any) => host.readLightState(member.entityId).on),
            }
          : syncMarkerItem.isCurtainGroup
            ? {
                available: syncMarkerItem.memberItems.some(
                  (coverAvailabilityMember: any) =>
                    coverStateImpl(
                      coverAvailabilityMember.entityId,
                      (host.deviceStates as any)[coverAvailabilityMember.entityId],
                      coverAvailabilityMember,
                    ).available,
                ),
                on: syncMarkerItem.memberItems.some((coverIconMember: any) =>
                  coverIconIsOn(
                    coverIconMember,
                    coverStateImpl(
                      coverIconMember.entityId,
                      (host.deviceStates as any)[coverIconMember.entityId],
                      coverIconMember,
                    ),
                  ),
                ),
              }
            : syncMarkerItem.deviceKind === 'temperature-humidity'
              ? {
                  available: temperatureHumidityEntities([syncMarkerItem]).some(
                    ({ entityId: humidityEntityId }) =>
                      readTemperatureHumidity(host.deviceStates[humidityEntityId]).available,
                  ),
                  on: false,
                }
              : syncMarkerItem.deviceKind?.startsWith('vacuum')
                ? {
                    available: !!(
                      (host.deviceStates as any)[syncMarkerItem.entityId] &&
                      !['unknown', 'unavailable'].includes((host.deviceStates as any)[syncMarkerItem.entityId].state)
                    ),
                    on: (host.deviceStates as any)[syncMarkerItem.entityId]?.state === 'cleaning',
                  }
                : syncMarkerItem.deviceKind === 'lock'
                  ? (() => {
                      const lockState = lockStateImpl(syncMarkerItem, host.deviceStates)
                      return {
                        available: lockState.available,
                        on: lockState.state === 'unlocked' || lockState.state === 'open',
                        name: syncMarkerItem.label || '门',
                        lock: lockState,
                      }
                    })()
                  : syncMarkerItem.deviceKind === 'speaker'
                    ? speakerState(syncMarkerItem, host.deviceStates)
                    : isMediaDeviceKind(syncMarkerItem.deviceKind)
                      ? televisionState(syncMarkerItem, host.deviceStates)
                      : syncMarkerItem.deviceKind === 'smallcar'
                        ? carState(syncMarkerItem, host.deviceStates)
                        : isGenericDeviceKind(syncMarkerItem.deviceKind)
                          ? host.readDeviceStatus(syncMarkerItem, host.deviceStates)
                          : syncMarkerItem.deviceKind === 'nas'
                            ? nasDeviceState(syncMarkerItem, host.deviceStates)
                            : syncMarkerItem.deviceKind === 'cover'
                              ? coverStateImpl(
                                  syncMarkerItem.entityId,
                                  (host.deviceStates as any)[syncMarkerItem.entityId],
                                  syncMarkerItem,
                                )
                              : syncMarkerItem.modelId
                                ? syncMarkerItem.heatingBoiler &&
                                  !syncMarkerItem.entityId &&
                                  syncMarkerItem.floorHeating
                                  ? floorHeatingState(syncMarkerItem, host.deviceStates)
                                  : (syncMarkerItem.waterHeater || syncMarkerItem.heatingBoiler) &&
                                      !syncMarkerItem.entityId
                                    ? host.readDeviceStatus(syncMarkerItem, host.deviceStates)
                                    : syncMarkerItem.airPurifier
                                      ? purifierState(syncMarkerItem, host.deviceStates)
                                      : syncMarkerItem.climateType === 'bath-heater'
                                        ? bathHeaterState(syncMarkerItem, host.deviceStates)
                                        : climateStateImpl(
                                            syncMarkerItem.entityId,
                                            (host.deviceStates as any)[syncMarkerItem.entityId],
                                          )
                                : host.readLightState(syncMarkerItem.entityId),
        size =
          Number.isFinite(syncMarkerItem.size) && syncMarkerItem.size > 0 ? syncMarkerItem.size : defaultButtonSize,
        iconSize = resolveMarkerIconSize(syncMarkerItem, size, isVacuumDevice, resolveButtonIconSize),
        hitSize =
          Number.isFinite(syncMarkerItem.hitSize) && syncMarkerItem.hitSize > 0
            ? syncMarkerItem.hitSize
            : Math.max(defaultButtonSize, size),
        scaleXFactor = 1,
        scaleYFactor = 1,
        baseScaleFactor = scaleXFactor,
        scaledSizeX = size * scaleXFactor,
        scaledSizeY = size * scaleYFactor,
        scaledIconSizeX = iconSize * scaleXFactor,
        scaledIconSizeY = iconSize * scaleYFactor,
        scaledHitSizeX = hitSize * scaleXFactor,
        scaledHitSizeY = hitSize * scaleYFactor
      let finalMarkerWidth = scaledHitSizeX,
        finalMarkerHeight = scaledHitSizeY
      if (syncMarkerItem.isCurtainGroup) {
        finalMarkerWidth = Math.max(
          scaledHitSizeX,
          scaledSizeX * 2 + 4 * scaleXFactor,
          scaledIconSizeX * 2 + 12 * scaleXFactor,
        )
        finalMarkerHeight = Math.max(scaledHitSizeY, scaledSizeY, scaledIconSizeY + 8 * scaleYFactor)
      }
      toggleMarkerClass(syncMarkerElement, 'is-vacuum-status', isVacuumDevice)
      toggleMarkerClass(syncMarkerElement, 'is-curtain-group', syncMarkerItem.isCurtainGroup === true)
      toggleMarkerClass(syncMarkerElement, 'is-overview-quip', syncMarkerItem.overviewQuip === true)
      setMarkerStyle(
        syncMarkerElement,
        'pointerEvents',
        syncMarkerItem.overviewQuip ||
          (syncMarkerItem.passiveSensor && syncMarkerItem.deviceKind !== 'temperature-humidity')
          ? 'none'
          : '',
      )
      toggleMarkerClass(
        syncMarkerElement,
        'is-presence-wave',
        syncMarkerItem.passiveSensor === true && syncMarkerItem.deviceKind !== 'temperature-humidity',
      )
      toggleMarkerClass(
        syncMarkerElement,
        'is-security-label',
        syncMarkerItem.deviceKind === 'lock' ||
          syncMarkerItem.deviceKind === 'camera' ||
          syncMarkerItem.deviceKind === 'presence',
      )
      toggleMarkerClass(syncMarkerElement, 'is-lock-label', syncMarkerItem.deviceKind === 'lock')
      toggleMarkerClass(
        syncMarkerElement,
        'is-temperature-humidity',
        syncMarkerItem.deviceKind === 'temperature-humidity',
      )
      toggleMarkerClass(
        syncMarkerElement,
        'is-editable-temperature-humidity',
        syncMarkerItem.deviceKind === 'temperature-humidity' && host.isEditing,
      )
      if (syncMarkerItem.deviceKind === 'temperature-humidity') {
        let selector = syncMarkerElement.querySelector('.i3d-temperature-humidity-card')
        if (!selector) {
          selector = createStageElement('span', 'i3d-temperature-humidity-card')
          const environmentHeaderElement = createStageElement('span', 'i3d-environment-header'),
            batteryRowElement = createStageElement('span', 'i3d-environment-battery'),
            batteryIconElement = createStageElement('i', 'i3d-meter-icon'),
            freshnessBadgeElement = createStageElement('span', 'i3d-environment-badge')
          freshnessBadgeElement.hidden = true
          batteryIconElement.setAttribute('aria-hidden', 'true')
          const batteryIconMaskUrl = "url('/api/v1/icons/asset/battery.svg')"
          batteryIconElement.style.setProperty('mask-image', batteryIconMaskUrl)
          batteryIconElement.style.setProperty('-webkit-mask-image', batteryIconMaskUrl)
          batteryRowElement.append(
            batteryIconElement,
            createStageElement('span', 'i3d-meter-label', '电量'),
            createStageElement('span', 'i3d-meter-number'),
            createStageElement('span', 'i3d-meter-unit'),
          )
          environmentHeaderElement.append(
            createStageElement('strong', 'i3d-temperature-humidity-title'),
            batteryRowElement,
            freshnessBadgeElement,
          )
          const environmentValuesElement = createStageElement('span', 'i3d-temperature-humidity-values'),
            environmentLiveElement = createStageElement('span', 'i3d-environment-live')
          environmentLiveElement.setAttribute('aria-live', 'polite')
          selector.append(environmentHeaderElement, environmentValuesElement, environmentLiveElement)
          for (const { key: metricKey, label: metricLabelText, icon: metricIconName } of environmentMetricNames) {
            const metricReadingElement = createStageElement('span', 'i3d-meter-reading is-' + metricKey),
              metricReadingIconElement = createStageElement('i', 'i3d-meter-icon')
            metricReadingIconElement.setAttribute('aria-hidden', 'true')
            const metricIconMaskUrl = "url('/api/v1/icons/asset/" + metricIconName + ".svg')"
            metricReadingIconElement.style.setProperty('mask-image', metricIconMaskUrl)
            metricReadingIconElement.style.setProperty('-webkit-mask-image', metricIconMaskUrl)
            metricReadingElement.setAttribute('aria-label', metricLabelText)
            metricReadingElement.title = metricLabelText
            metricReadingElement.append(
              metricReadingIconElement,
              createStageElement('span', 'i3d-meter-label', metricLabelText),
              createStageElement('span', 'i3d-meter-number'),
              createStageElement('span', 'i3d-meter-unit'),
            )
            environmentValuesElement.append(metricReadingElement)
          }
          syncMarkerElement.replaceChildren(selector)
        }
        const humidityTitleElement = selector.querySelector('.i3d-temperature-humidity-title')
        humidityTitleElement.textContent = syncMarkerItem.label ?? '环境标签'
        humidityTitleElement.title = humidityTitleElement.textContent
        humidityTitleElement.hidden = !humidityTitleElement.textContent
        const isMetricNamesVisible = syncMarkerItem.showMetricNames !== false
        selector.classList.toggle('is-metric-names-hidden', !isMetricNamesVisible)
        const numberFormats = host.numberFormats || {},
          batteryRawState = syncMarkerItem.batteryEntityId
            ? (host.deviceStates as any)[syncMarkerItem.batteryEntityId]
            : null,
          batteryPanelElement = selector.querySelector('.i3d-environment-battery'),
          batteryReading = readTemperatureHumidity(batteryRawState, numberFormats[syncMarkerItem.batteryEntityId])
        const batteryUnitText = batteryReading.available ? batteryReading.unit || '%' : ''
        batteryPanelElement.hidden = !syncMarkerItem.batteryEntityId
        batteryPanelElement.querySelector('.i3d-meter-label').hidden = !isMetricNamesVisible
        batteryPanelElement.classList.toggle('is-unavailable', !batteryReading.available)
        const batteryValueText = '' + batteryReading.value + batteryUnitText
        batteryPanelElement.querySelector('.i3d-meter-number').textContent = batteryReading.value
        const batteryUnitElement = batteryPanelElement.querySelector('.i3d-meter-unit')
        batteryUnitElement.textContent = batteryUnitText
        batteryUnitElement.hidden = !batteryUnitText
        batteryPanelElement.setAttribute('aria-label', '电量 ' + batteryValueText)
        applyEnvironmentToneClass(
          batteryPanelElement,
          batteryReading.available
            ? environmentMetricTone(
                'battery',
                Number.parseFloat(String((batteryRawState?.newState || batteryRawState)?.state)),
                batteryUnitText,
              )
            : 'unknown',
        )
        const batteryStateEntry = { available: batteryReading.available, rawState: batteryRawState as any },
          metricConfiguredStates: Array<{ available: boolean; rawState: any }> = [],
          ariaMetricParts = batteryPanelElement.hidden ? [] : ['电量 ' + batteryValueText],
          hasEnvironmentMetricEntities = environmentMetricNames.some(
            ({ key: metricEntitySuffix }) => syncMarkerItem[metricEntitySuffix + 'EntityId'],
          )
        selector.querySelector('.i3d-temperature-humidity-values').hidden = !hasEnvironmentMetricEntities
        for (const { key: metricLoopKey, label: metricLabelText } of environmentMetricNames) {
          const metricEntityId = syncMarkerItem[metricLoopKey + 'EntityId'],
            metricRawState = metricEntityId ? (host.deviceStates as any)[metricEntityId] : null,
            metricReading = readTemperatureHumidity(metricRawState, numberFormats[metricEntityId]),
            metricRowElement = selector.querySelector('.is-' + metricLoopKey)
          metricRowElement.hidden = !metricEntityId
          metricRowElement.querySelector('.i3d-meter-label').hidden = !isMetricNamesVisible
          metricRowElement.classList.toggle('is-unavailable', !metricReading.available)
          metricRowElement.querySelector('.i3d-meter-number').textContent = metricReading.value
          const metricUnitElement = metricRowElement.querySelector('.i3d-meter-unit')
          metricUnitElement.textContent = metricReading.unit
          metricUnitElement.hidden = !metricReading.unit
          const metricNumericValue = Number.parseFloat(String((metricRawState?.newState || metricRawState)?.state)),
            metricTrendDirection = updateEnvironmentSparkline(
              host,
              metricEntityId || '',
              metricRowElement,
              metricNumericValue,
              metricReading.available,
            )
          applyEnvironmentToneClass(
            metricRowElement,
            metricReading.available
              ? environmentMetricTone(metricLoopKey, metricNumericValue, metricReading.unit)
              : 'unknown',
          )
          if (metricEntityId) {
            metricConfiguredStates.push({ available: metricReading.available, rawState: metricRawState })
            if (!metricRowElement.hidden)
              ariaMetricParts.push(
                metricLabelText +
                  ' ' +
                  metricReading.value +
                  metricReading.unit +
                  (metricTrendDirection ? '，近期' + metricTrendDirection : ''),
              )
          }
        }
        const environmentLiveElement = selector.querySelector('.i3d-environment-live')
        if (environmentLiveElement) {
          const liveSummary = ariaMetricParts.join('，')
          if (environmentLiveElement.textContent !== liveSummary) environmentLiveElement.textContent = liveSummary
        }
        // 电池电量不参与离线/过期统计：只有环境指标全部未配置时，才用电池状态兜底判断新鲜度。
        const effectiveFreshnessStates =
            metricConfiguredStates.length > 0
              ? metricConfiguredStates
              : syncMarkerItem.batteryEntityId
                ? [batteryStateEntry]
                : [],
          staleThresholdMs = 30 * 60 * 1000,
          nowTimestamp = Date.now()
        let unavailableCount = 0,
          staleCount = 0
        for (const configuredStateEntry of effectiveFreshnessStates) {
          if (!configuredStateEntry.available) {
            unavailableCount += 1
            continue
          }
          const stateTimestamp = environmentStateTimestampMs(configuredStateEntry.rawState)
          if (stateTimestamp !== null && nowTimestamp - stateTimestamp > staleThresholdMs) staleCount += 1
        }
        const freshnessBadgeElement = selector.querySelector('.i3d-environment-badge')
        let freshnessBadgeText = ''
        if (effectiveFreshnessStates.length > 0) {
          if (unavailableCount === effectiveFreshnessStates.length) freshnessBadgeText = '离线'
          else if (unavailableCount > 0) freshnessBadgeText = '部分离线'
          else if (staleCount > 0) freshnessBadgeText = '数据过期'
        }
        if (freshnessBadgeElement) {
          freshnessBadgeElement.textContent = freshnessBadgeText
          freshnessBadgeElement.hidden = !freshnessBadgeText
          freshnessBadgeElement.classList.toggle(
            'is-offline',
            unavailableCount === effectiveFreshnessStates.length && effectiveFreshnessStates.length > 0,
          )
          freshnessBadgeElement.classList.toggle(
            'is-warn',
            unavailableCount > 0 && unavailableCount < effectiveFreshnessStates.length,
          )
          freshnessBadgeElement.classList.toggle('is-stale', staleCount > 0 && unavailableCount === 0)
        }
        selector.classList.toggle(
          'is-env-offline',
          effectiveFreshnessStates.length > 0 && unavailableCount === effectiveFreshnessStates.length,
        )
        selector.classList.toggle(
          'is-env-stale',
          staleCount > 0 && unavailableCount === 0 && effectiveFreshnessStates.length > 0,
        )
        selector.querySelector('.i3d-environment-header').hidden =
          humidityTitleElement.hidden && batteryPanelElement.hidden && !freshnessBadgeText

        const min = Math.min(maxLabelSize, Math.max(minLabelSize, Number(syncMarkerItem.size) || defaultLabelSize))
        setMarkerStyle(
          selector as HTMLElement,
          'fontSize',
          Math.min(
            maxLabelIconSize,
            Math.max(minLabelIconSize, Number(syncMarkerItem.iconSize) || defaultLabelIconSize),
          ) + 'px',
        )
        setMarkerStyle(
          selector as HTMLElement,
          '--meter-background-opacity',
          String(Number.isFinite(syncMarkerItem.opacity) ? Math.min(1, Math.max(0, syncMarkerItem.opacity)) : 1),
        )
        setMarkerStyle(selector as HTMLElement, 'width', min + 'px')
        let environmentLayoutWidth = Math.max(
          min,
          Number(layoutEnvironmentReadings(selector, syncMarkerItem.columns)) || 0,
        )
        if (environmentLayoutWidth > min + 0.5) {
          setMarkerStyle(selector as HTMLElement, 'width', environmentLayoutWidth + 'px')
          environmentLayoutWidth = Math.max(
            environmentLayoutWidth,
            Number(layoutEnvironmentReadings(selector, syncMarkerItem.columns)) || 0,
          )
        }
        setMarkerStyle(selector as HTMLElement, 'transformOrigin', 'top left')
        setMarkerStyle(selector as HTMLElement, 'transform', 'scale(' + scaleXFactor + ', ' + scaleYFactor + ')')
        finalMarkerWidth = environmentLayoutWidth * scaleXFactor
        const tempMeasureKey = [
            environmentLayoutWidth,
            min,
            iconSize,
            scaleXFactor,
            scaleYFactor,
            syncMarkerItem.showMetricNames !== false,
            syncMarkerItem.columns,
            selector.clientWidth,
            selector.dataset?.meterLayout || '',
            (selector.textContent || '').length,
            ariaMetricParts.length,
          ].join('|'),
          markerCache = markerDomCache(syncMarkerElement)
        if (markerCache.tempMeasureKey !== tempMeasureKey) {
          markerCache.tempMeasureKey = tempMeasureKey
          markerCache.tempMeasureHeight = Math.max(44, selector.offsetHeight || 48)
        }
        finalMarkerHeight = markerCache.tempMeasureHeight * scaleYFactor
        const environmentAriaSummary = [
            humidityTitleElement.hidden ? '' : humidityTitleElement.textContent,
            ...ariaMetricParts,
            freshnessBadgeText,
          ]
            .filter(Boolean)
            .join('，'),
          isEnvironmentInteractive = host.isEditing || (host.isControlReady && syncMarkerItem.clickAction !== 'none')
        setMarkerStyle(syncMarkerElement, 'pointerEvents', isEnvironmentInteractive ? '' : 'none')
        setMarkerStyle(
          syncMarkerElement,
          'cursor',
          isEnvironmentInteractive ? (host.isEditing ? 'move' : 'pointer') : '',
        )
        setMarkerAttr(syncMarkerElement, 'role', isEnvironmentInteractive ? 'button' : 'group')
        setMarkerAttr(syncMarkerElement, 'tabindex', isEnvironmentInteractive ? '0' : null)
        setMarkerAttr(syncMarkerElement, 'aria-label', environmentAriaSummary)
        setMarkerAttr(syncMarkerElement, 'title', environmentAriaSummary)
      }
      toggleMarkerClass(syncMarkerElement, 'is-car-status', syncMarkerItem.deviceKind === 'smallcar')
      /** 车辆：标签与车模共用 `clickAction`；未开启交互时保持穿透，别抢 3D 拾取。 */
      if (syncMarkerItem.deviceKind === 'smallcar') {
        updateCarCard(syncMarkerElement, syncMarkerItem, host.deviceStates)
        const isCarInteractive = host.isEditing || (host.isControlReady && syncMarkerItem.clickAction !== 'none')
        setMarkerStyle(syncMarkerElement, 'pointerEvents', isCarInteractive ? '' : 'none')
        setMarkerStyle(syncMarkerElement, 'cursor', isCarInteractive ? 'pointer' : '')
        setMarkerAttr(syncMarkerElement, 'role', isCarInteractive ? 'button' : 'group')
        setMarkerAttr(syncMarkerElement, 'tabindex', isCarInteractive ? '0' : null)
      }
      if (isVacuumDevice) {
        setMarkerStyle(
          syncMarkerElement,
          '--label-background-opacity',
          String(labelBackgroundOpacity(syncMarkerItem.backgroundOpacity)),
        )
        let vacuumStatusElement = syncMarkerElement.querySelector('.i3d-vacuum-status')
        const needsVacuumRebuild =
          !vacuumStatusElement ||
          vacuumStatusElement.dataset.compact !== String(syncMarkerItem.overviewQuip === true) ||
          (!syncMarkerItem.overviewQuip && !vacuumStatusElement.querySelector('.i3d-vacuum-status-head'))
        if (needsVacuumRebuild) {
          vacuumStatusElement = createStageElement('span', 'i3d-vacuum-status')
          vacuumStatusElement.dataset.compact = String(syncMarkerItem.overviewQuip === true)
          if (!syncMarkerItem.overviewQuip) {
            const headElement = createStageElement('span', 'i3d-vacuum-status-head'),
              detailElement = createStageElement('span', 'i3d-vacuum-status-detail')
            headElement.append(
              createStageElement('strong', 'i3d-vacuum-status-name'),
              createStageElement('span', 'i3d-vacuum-status-battery'),
            )
            detailElement.append(createStageElement('span', 'i3d-vacuum-status-text'))
            vacuumStatusElement.append(headElement, detailElement)
          }
          vacuumStatusElement.append(createStageElement('span', 'i3d-vacuum-quip'))
          if (syncMarkerItem.overviewQuip) {
            Object.assign(vacuumStatusElement.style, {
              opacity: '.55',
              pointerEvents: 'none',
              background: 'none',
              border: 'none',
              boxShadow: 'none',
              backdropFilter: 'none',
              webkitBackdropFilter: 'none',
            })
            vacuumStatusElement.lastElementChild.style.pointerEvents = 'none'
          }
          syncMarkerElement.replaceChildren(vacuumStatusElement)
        }
        const vacuumPresentation = vacuumStatusPresentation(syncMarkerItem, host.deviceStates),
          vacuumScaleX = scaledSizeX / 44,
          vacuumScaleY = scaledSizeY / 44
        if (!syncMarkerItem.overviewQuip) {
          const batteryElement = vacuumStatusElement.querySelector('.i3d-vacuum-status-battery'),
            batteryPercent = vacuumPresentation.batteryPercent
          vacuumStatusElement.querySelector('.i3d-vacuum-status-name').textContent =
            syncMarkerItem.label || '扫地机器人'
          vacuumStatusElement.querySelector('.i3d-vacuum-status-text').textContent = vacuumPresentation.status
          batteryElement.textContent = vacuumPresentation.battery
          if (batteryPercent === null) batteryElement.dataset.level = 'unknown'
          else batteryElement.dataset.level = batteryPercent <= 20 ? 'low' : 'ok'
          vacuumStatusElement.classList.toggle('is-working', !!vacuumPresentation.active)
          vacuumStatusElement.classList.toggle('is-docked', !!vacuumPresentation.docked && !vacuumPresentation.active)
          vacuumStatusElement.classList.toggle('is-returning', !!vacuumPresentation.returning)
          vacuumStatusElement.classList.toggle('is-paused', !!vacuumPresentation.paused)
          vacuumStatusElement.classList.toggle('is-unavailable', !vacuumPresentation.available)
        }
        const vacuumQuipElement = vacuumStatusElement.querySelector('.i3d-vacuum-quip')
        vacuumQuipElement.textContent = vacuumPresentation.active
          ? vacuumQuip(syncMarkerItem, host.deviceStates, performance.now())
          : ''
        vacuumQuipElement.hidden = !vacuumQuipElement.textContent
        setMarkerStyle(
          vacuumStatusElement as HTMLElement,
          'transform',
          'translate(-50%,-50%) scale(' + vacuumScaleX + ',' + vacuumScaleY + ')',
        )
        // 字号不再夹到 8px 以上：图标放多大，标签就跟着多大。
        // 缩放中心必须保持 center：卡片先 translate(-50%,-50%) 再 scale，改成 top left 会让卡片整体偏离锚点。
        setMarkerStyle(vacuumStatusElement as HTMLElement, 'fontSize', iconSize / 2 + 'px')
        const vacuumMeasureKey =
            (syncMarkerItem.overviewQuip ? '1' : '0') +
            '|' +
            iconSize +
            '|' +
            (syncMarkerItem.label || '扫地机器人') +
            '|' +
            vacuumPresentation.status +
            '|' +
            vacuumPresentation.battery,
          markerCache = markerDomCache(syncMarkerElement)
        if (markerCache.vacuumMeasureKey !== vacuumMeasureKey) {
          markerCache.vacuumMeasureKey = vacuumMeasureKey
          markerCache.vacuumMeasureHeight = Math.max(
            syncMarkerItem.overviewQuip ? 28 : 50,
            vacuumStatusElement.offsetHeight,
          )
        }
        const vacuumCardHeight = markerCache.vacuumMeasureHeight
        finalMarkerWidth = Math.max(scaledHitSizeX, 160 * vacuumScaleX)
        finalMarkerHeight = Math.max(scaledHitSizeY, vacuumCardHeight * vacuumScaleY)
        setMarkerAttr(syncMarkerElement, 'data-status', vacuumPresentation.status)
        setMarkerAttr(
          syncMarkerElement,
          'title',
          (syncMarkerItem.label || '扫地机器人') +
            ' · ' +
            vacuumPresentation.status +
            ' · 电量 ' +
            vacuumPresentation.battery,
        )
        markerPresentationState.on = vacuumPresentation.active
        markerPresentationState.available = vacuumPresentation.available
      }
      if (syncMarkerItem.securityAlarm) {
        const alarmReading = securityAlarmReading(syncMarkerItem, host.deviceStates)
        toggleMarkerClass(syncMarkerElement, 'is-alarm-card', true)
        toggleMarkerClass(syncMarkerElement, 'is-editable-alarm-card', host.isEditing)
        setMarkerStyle(syncMarkerElement, 'pointerEvents', host.isEditing ? 'auto' : 'none')
        renderSecurityAlarmCard(syncMarkerElement, syncMarkerItem, host.deviceStates)
        markerPresentationState.available = alarmReading.available || alarmReading.status === 'unbound'
        markerPresentationState.on = alarmReading.on
        setMarkerAttr(syncMarkerElement, 'title', alarmReading.label + ' · ' + alarmReading.detail)
      }
      if (
        syncMarkerItem.deviceKind === 'lock' ||
        syncMarkerItem.deviceKind === 'camera' ||
        syncMarkerItem.deviceKind === 'presence'
      ) {
        const securityDeviceState =
            (host.deviceStates as any)[syncMarkerItem.entityId]?.newState ||
            (host.deviceStates as any)[syncMarkerItem.entityId],
          lock = syncMarkerItem.deviceKind === 'lock' ? markerPresentationState.lock : null,
          markerAvailable =
            syncMarkerItem.deviceKind === 'lock'
              ? lock.available
              : syncMarkerItem.deviceKind === 'camera'
                ? // go2rtc 来源没有 HA 实体状态可查，判据换成「地址填了没」。
                  syncMarkerItem.cameraSource === 'go2rtc'
                  ? cameraSourceConfigured(syncMarkerItem)
                  : cameraOnline(securityDeviceState)
                : securityDeviceState?.available !== false &&
                  !!securityDeviceState?.state &&
                  !['unknown', 'unavailable'].includes(securityDeviceState.state)
        if (
          ((markerPresentationState.available = markerAvailable),
          (markerPresentationState.on =
            syncMarkerItem.deviceKind === 'lock'
              ? lock.state === 'unlocked' || lock.state === 'open'
              : syncMarkerItem.deviceKind === 'camera'
                ? securityDeviceState?.state === 'recording'
                : securityDeviceState?.state === 'on'),
          syncMarkerItem.passiveSensor)
        ) {
          syncMarkerElement.querySelector('.i3d-sensor-wave') ||
            syncMarkerElement.replaceChildren(...[0, 1, 2].map(() => createStageElement('span', 'i3d-sensor-wave')))
          syncMarkerElement.hidden = !markerAvailable
          setMarkerAttr(syncMarkerElement, 'aria-hidden', 'true')
          toggleMarkerClass(syncMarkerElement, 'is-inactive', !markerAvailable)
        } else {
          const isPresenceChoice = syncMarkerItem.deviceKind === 'presence' && host.isEditing
          toggleMarkerClass(syncMarkerElement, 'is-sensor-choice', isPresenceChoice)
          let securityLabelElement = syncMarkerElement.querySelector('.i3d-security-label')
          securityLabelElement ||
            ((securityLabelElement = createStageElement('span', 'i3d-security-label')),
            securityLabelElement.append(createStageElement('strong'), createStageElement('span')),
            syncMarkerElement.append(securityLabelElement))
          securityLabelElement.children[0].textContent =
            syncMarkerItem.label ||
            (syncMarkerItem.deviceKind === 'lock'
              ? '门'
              : syncMarkerItem.deviceKind === 'camera'
                ? '摄像头'
                : '人体传感器')
          const lockBoundEntityId =
            syncMarkerItem.deviceKind === 'lock' &&
            (syncMarkerItem.doorEntityId ||
              syncMarkerItem.doorEventEntityId ||
              syncMarkerItem.doorOpenEntityId ||
              syncMarkerItem.doorCloseEntityId ||
              syncMarkerItem.batteryEntityId ||
              syncMarkerItem.battery2EntityId ||
              syncMarkerItem.entityId)
          if (
            ((securityLabelElement.children[1].textContent =
              host.isEditing &&
              // go2rtc 来源没有实体可绑，编辑态也不该提示「未绑定实体」。
              syncMarkerItem.cameraSource !== 'go2rtc' &&
              !(syncMarkerItem.deviceKind === 'lock' ? lockBoundEntityId : syncMarkerItem.entityId)
                ? '未绑定实体'
                : markerAvailable
                  ? syncMarkerItem.deviceKind === 'lock'
                    ? '' +
                      (lock.doorOpenLabel ||
                        (lock.doorOpen === true ? '门已打开' : lock.doorOpen === false ? '门已关闭' : '门状态未知')) +
                      (syncMarkerItem.batteryEntityId && lock.battery !== '—' ? '\n锂电池: ' + lock.battery : '') +
                      (syncMarkerItem.battery2EntityId && lock.battery2 !== '—' ? '\n干电池: ' + lock.battery2 : '')
                    : syncMarkerItem.deviceKind === 'presence'
                      ? securityDeviceState.state === 'on'
                        ? '有人'
                        : '检测中'
                      : syncMarkerItem.deviceKind === 'camera' && syncMarkerItem.cameraSource === 'go2rtc'
                        ? '点击查看'
                        : '在线'
                  : syncMarkerItem.deviceKind === 'camera' && syncMarkerItem.cameraSource === 'go2rtc'
                    ? '未填写地址'
                    : '离线'),
            (securityLabelElement.children[1].hidden = isPresenceChoice),
            // 门锁：门磁 / 锂电池 / 干电池 各占一行（"\n" 分行）；用 pre 而不是 pre-line，因为 pre-line 在分行之外还允许按空格折行，会把「锂电池 94%」拆成两行。其余设备仍是单行状态，所以这里按类型切换空白处理方式。
            setMarkerStyle(
              securityLabelElement.children[1] as HTMLElement,
              'whiteSpace',
              syncMarkerItem.deviceKind === 'lock' ? 'pre' : '',
            ),
            toggleMarkerClass(securityLabelElement, 'is-camera-status', syncMarkerItem.deviceKind === 'camera'),
            toggleMarkerClass(securityLabelElement, 'is-lock-status', syncMarkerItem.deviceKind === 'lock'),
            toggleMarkerClass(securityLabelElement, 'is-camera-offline', !markerAvailable),
            (securityLabelElement.hidden = !host.isLockLabelShown(syncMarkerItem, lock)),
            setMarkerStyle(
              securityLabelElement as HTMLElement,
              'fontSize',
              (syncMarkerItem.fontSize || cardTextSizePx) + 'px',
            ),
            setMarkerStyle(
              securityLabelElement as HTMLElement,
              '--label-background-opacity',
              String(labelBackgroundOpacity(syncMarkerItem.backgroundOpacity)),
            ),
            syncMarkerItem.deviceKind === 'camera' || syncMarkerItem.deviceKind === 'lock')
          ) {
            const securityMarkerIconElement = syncMarkerElement.querySelector('.i3d-marker-icon')
            securityMarkerIconElement &&
              securityMarkerIconElement.parentNode !== securityLabelElement &&
              securityLabelElement.append(securityMarkerIconElement)
            setMarkerStyle(securityLabelElement as HTMLElement, '--i3d-marker-icon-size', iconSize + 'px')
          }
          // 安防标签自行维护可读摘要，末尾通用 aria/title 写入会跳过这类标记。
          const securityAriaText = [
            securityLabelElement.children[0]?.textContent,
            securityLabelElement.children[1]?.hidden ? '' : securityLabelElement.children[1]?.textContent,
          ]
            .filter(Boolean)
            .join('，')
          if (securityAriaText) {
            setMarkerAttr(syncMarkerElement, 'aria-label', securityAriaText)
            setMarkerAttr(syncMarkerElement, 'title', securityAriaText)
          }
          let securityBaseWidth = 180,
            securityBaseHeight = 58
          if (isPresenceChoice) {
            securityBaseWidth = 120
            securityBaseHeight = 32
          } else if (syncMarkerItem.deviceKind === 'camera') {
            const markerCache = markerDomCache(syncMarkerElement),
              securityMeasureKey =
                (securityLabelElement.textContent || '') +
                '|' +
                (host.isLockLabelShown(syncMarkerItem, lock) ? '1' : '0') +
                '|' +
                (syncMarkerItem.fontSize || cardTextSizePx) +
                '|' +
                iconSize +
                '|' +
                (markerAvailable ? '1' : '0')
            if (markerCache.securityMeasureKey !== securityMeasureKey) {
              markerCache.securityMeasureKey = securityMeasureKey
              markerCache.securityMeasureWidth = securityLabelElement.offsetWidth || 0
              markerCache.securityMeasureHeight = securityLabelElement.offsetHeight || 0
            }
            securityBaseWidth = markerCache.securityMeasureWidth
            securityBaseHeight = markerCache.securityMeasureHeight
          }
          setMarkerStyle(syncMarkerElement, '--i3d-security-scale', String(scaledSizeX / 44))
          setMarkerStyle(syncMarkerElement, '--i3d-security-scale-y', String(scaledSizeY / 44))
          finalMarkerWidth = Math.max(scaledHitSizeX, (securityBaseWidth * scaledSizeX) / 44)
          finalMarkerHeight = Math.max(scaledHitSizeY, (securityBaseHeight * scaledSizeY) / 44)
        }
      }
      toggleMarkerClass(syncMarkerElement, 'i3d-vacuum-room', isVacuumRoomDevice)
      toggleMarkerClass(syncMarkerElement, 'is-icon-hidden', isVacuumRoomDevice && syncMarkerItem.iconHidden === true)
      if (isVacuumRoomDevice) {
        let vacuumRoomLabelElement = syncMarkerElement.querySelector('.i3d-room-label')
        vacuumRoomLabelElement ||
          ((vacuumRoomLabelElement = createStageElement('span', 'i3d-room-label')),
          syncMarkerElement.append(vacuumRoomLabelElement))
        vacuumRoomLabelElement.textContent = syncMarkerItem.label || '清扫'
        vacuumRoomLabelElement.hidden = syncMarkerItem.labelHidden === true
        setMarkerStyle(
          vacuumRoomLabelElement as HTMLElement,
          'fontSize',
          (syncMarkerItem.fontSize || cardTextSizePx) * baseScaleFactor + 'px',
        )
      }
      setMarkerStyle(syncMarkerElement, 'width', finalMarkerWidth + 'px')
      setMarkerStyle(syncMarkerElement, 'height', finalMarkerHeight + 'px')
      setMarkerStyle(syncMarkerElement, '--i3d-marker-size', scaledSizeX + 'px')
      setMarkerStyle(syncMarkerElement, '--i3d-marker-size-y', scaledSizeY + 'px')
      setMarkerStyle(syncMarkerElement, '--i3d-marker-icon-size', scaledIconSizeX + 'px')
      setMarkerStyle(syncMarkerElement, '--i3d-marker-icon-size-y', scaledIconSizeY + 'px')
      const ownsOwnMarkerAria =
          syncMarkerItem.deviceKind === 'temperature-humidity' ||
          syncMarkerItem.deviceKind === 'smallcar' ||
          syncMarkerItem.securityAlarm === true ||
          ['lock', 'camera', 'presence'].includes(syncMarkerItem.deviceKind) ||
          syncMarkerItem.passiveSensor === true,
        genericMarkerAriaText = syncMarkerItem.overviewQuip
          ? vacuumQuip(syncMarkerItem, host.deviceStates, performance.now())
          : syncMarkerItem.label || markerPresentationState.name || '灯光'
      !ownsOwnMarkerAria && setMarkerAttr(syncMarkerElement, 'aria-label', genericMarkerAriaText)
      !isVacuumDevice && !ownsOwnMarkerAria && setMarkerAttr(syncMarkerElement, 'title', genericMarkerAriaText)
      const playing =
        syncMarkerItem.deviceKind === 'speaker'
          ? markerPresentationState.available && markerPresentationState.playing
          : syncMarkerItem.deviceKind === 'cover'
            ? coverIconIsOn(syncMarkerItem, markerPresentationState)
            : markerPresentationState.on
      toggleMarkerClass(
        syncMarkerElement,
        'is-on',
        !isVacuumDevice && syncMarkerItem.deviceKind !== 'smallcar' && playing,
      )
      toggleMarkerClass(syncMarkerElement, 'is-offline', !host.isEditing && !markerPresentationState.available)
      toggleMarkerClass(syncMarkerElement, 'is-nas', syncMarkerItem.deviceKind === 'nas')
      const isMarkerSelected = host.isEditing && host.text === syncMarkerItem.id
      toggleMarkerClass(syncMarkerElement, 'is-selected', isMarkerSelected)
      // 「显示本类全部标签」追加的条目：只当"可点击的预览引用"，不参与拖动。
      setMarkerAttr(syncMarkerElement, 'data-preview-reference', String(syncMarkerItem.previewReference === true))
      syncMarkerElement.tagName !== 'BUTTON' &&
        !ownsOwnMarkerAria &&
        (syncMarkerItem.previewSelection
          ? (setMarkerAttr(syncMarkerElement, 'role', 'button'), setMarkerAttr(syncMarkerElement, 'tabindex', '0'))
          : (setMarkerAttr(syncMarkerElement, 'role', null), setMarkerAttr(syncMarkerElement, 'tabindex', null)))
      // 编辑态给"当前正在编辑"的标记挂一个角标（`i3d-marker-editing-badge`）。
      let editingBadge = syncMarkerElement.querySelector('.i3d-marker-editing-badge')
      if (
        isMarkerSelected &&
        syncMarkerElement.tagName !== 'BUTTON' &&
        !['temperature-humidity', 'smallcar'].includes(syncMarkerItem.deviceKind)
      ) {
        if (!editingBadge) {
          editingBadge = createStageElement('span', 'i3d-marker-editing-badge')
          editingBadge.setAttribute('aria-hidden', 'true')
          syncMarkerElement.append(editingBadge)
        }
        editingBadge.textContent = '当前'
      } else editingBadge?.remove()
      // 选中标记时挂一个运行时可见性摘要（`i3d-marker-visibility-hint`）。
      let visibilityHint = syncMarkerElement.querySelector('.i3d-marker-visibility-hint')
      const markerVisibilityText = isMarkerSelected ? markerVisibilityHint(syncMarkerItem) : ''
      if (markerVisibilityText) {
        visibilityHint ||
          ((visibilityHint = createStageElement('span', 'i3d-marker-visibility-hint')),
          syncMarkerElement.append(visibilityHint))
        visibilityHint.textContent = markerVisibilityText
        syncMarkerElement.setAttribute('aria-description', markerVisibilityText)
      } else {
        visibilityHint?.remove()
        syncMarkerElement.removeAttribute('aria-description')
      }
    }
    writtenMarkerCount && countMarkerWrite(writtenMarkerCount)
    // 四轮胎压：标签跟车模包围盒走，独立于 `i3d-marker` 的坐标点表。
    host.carTires.sync({
      root: host.mountOptions.modelRoot,
      revision: host.mountOptions.environmentRevision ?? host.mountOptions.sceneRevision,
      bindings: host.options.devices?.cars || [],
      states: host.deviceStates,
      formats: host.numberFormats,
    }) && (hasMarkerChange = true)
    // 全屏报警由父页 runtime 挂到 document.body；iframe 内仅保留卡片，避免只盖住 3D 区域。
    host.securityAlarmOverlay.update(
      securityAlarmReadings(overlayEligibleAlarms(host.options.security?.alarms || []), host.deviceStates),
      false,
      normalizeSceneStyle(host.options.sceneStyle),
    )
    ;(!markerChange || markerChange.lighting) && host.applyLightStates(undefined, markerChange)
    ;(!markerChange || markerChange.environment) && host.refreshStageUi()
    const isPanelAffected = !markerChange || !!(host.focusedItemId && markerChange.affects(host.getFocusedEntry()))
    // 相机在动（自动旋转 / 拖拽 / 楼层过渡 / 跟随扫地机）时，帧循环每帧自己会重算一遍标记位置；这里再同步强制算一次，等于在消息任务里多做一遍投影 + 样式写入 + 强制布局，正好插在旋转的两帧之间，表现就是「状态一变卡一下」。
    const isCameraMotionActive =
      !!host.cameraMotionSnapshot ||
      host.isIdleRotationRunning === true ||
      host.isCameraMoving === true ||
      host.set?.size > 0 ||
      host.isPointerHeld === true ||
      !!host.followVacuumId
    isPanelAffected && (host.updateDevicePanel(), host.syncLayoutMetrics())
    ;(!markerChange || hasMarkerChange || isPanelAffected) &&
      (host.syncStageVisibility(),
      isCameraMotionActive
        ? ((host.lastRenderSignature = ''), host.wakeSceneBackground())
        : host.renderMarkerPositions(true))
  }
}
