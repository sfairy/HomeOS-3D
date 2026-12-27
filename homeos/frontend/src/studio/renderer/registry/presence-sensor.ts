/** 人在传感器渲染器（从 register-all 拆出，按组件族懒加载）。 */
import { clampNumberWithFallback, normalizeCssColor } from './contracts'
import {
  presenceAnimationPhase,
  presenceHistoryBuckets,
  presenceMotionEventConfig,
  presenceSensorPresentation,
  presenceSensorStateClassNames,
  presenceStateTimestamp,
} from '../controls/presence-runtime'
import {
  createDoorWindowSensorView,
  createWaterLeakSensorView,
  createSmokeSensorView,
  createNaturalGasSensorView,
  createPresenceSpaceElement,
  createPresencePersonElement,
  createPresenceFloorElement,
} from './contracts'
import { componentContentUnitsPx } from './contracts'

import { domElement } from '@/studio/shared/util/dom'

function presencePresentationConfigLabel(sensorProperties: any): string {
  const labels: Record<string, string> = {
    'door-window': '门窗传感器',
    'water-leak': '水浸传感器',
    smoke: '烟雾传感器',
    'natural-gas': '燃气传感器',
  }
  return labels[String(sensorProperties?.sensorKind || '')] || '人在传感器'
}

function createPresenceTrendElements(
  renderEnvironment: any,
  entityId: string,
  entityState: any,
  sensorProperties: any,
  motionConfig: any,
  presentation: any,
): HTMLElement[] | null {
  if (renderEnvironment.editable) return null
  const historyPoints = renderEnvironment.history?.get?.(entityId)?.points
  if (!Array.isArray(historyPoints) || !historyPoints.length) return null
  const historyHours = Math.max(1, Math.min(168, Number(sensorProperties?.historyHours || 24))),
    buckets = presenceHistoryBuckets(historyPoints, entityState, Date.now(), historyHours, 24, motionConfig),
    knownBuckets = buckets.filter((bucket) => bucket === 'occupied' || bucket === 'clear')
  if (!knownBuckets.length) return null
  const occupiedCount = buckets.filter((bucket) => bucket === 'occupied').length,
    occupiedPercent = Math.round((occupiedCount / Math.max(1, buckets.length)) * 100)
  let transitions = 0
  let previousOccupied: boolean | null = null
  for (const bucket of buckets) {
    if (bucket !== 'occupied' && bucket !== 'clear') continue
    const isOccupied = bucket === 'occupied'
    if (previousOccupied !== null && isOccupied !== previousOccupied) transitions += 1
    previousOccupied = isOccupied
  }
  const summary =
    '过去 ' +
    historyHours +
    ' 小时有人时段约 ' +
    occupiedPercent +
    '%，状态切换 ' +
    transitions +
    ' 次，当前' +
    String(presentation?.label || '未知')
  const trendElement = document.createElement('div')
  trendElement.className = 'hb-presence-sensor-trend'
  trendElement.setAttribute('role', 'img')
  trendElement.setAttribute('tabindex', '0')
  trendElement.setAttribute('aria-label', '存在历史趋势：' + summary)
  trendElement.title = summary
  const svgElement = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svgElement.setAttribute('viewBox', '0 0 100 14')
  svgElement.setAttribute('preserveAspectRatio', 'none')
  svgElement.setAttribute('aria-hidden', 'true')
  let pathData = ''
  let penDown = false
  const bucketCount = Math.max(1, buckets.length)
  buckets.forEach((bucket, bucketIndex) => {
    if (bucket !== 'occupied' && bucket !== 'clear') {
      penDown = false
      return
    }
    const pointX = bucketCount === 1 ? 100 : (bucketIndex / (bucketCount - 1)) * 100,
      pointY = bucket === 'occupied' ? 2.5 : 11.5
    pathData += (penDown ? ' L' : ' M') + pointX.toFixed(2) + ' ' + pointY
    penDown = true
  })
  if (!pathData.trim()) return null
  const pathElement = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  pathElement.setAttribute('d', pathData.trim())
  pathElement.setAttribute('class', 'hb-presence-sensor-trend-line')
  pathElement.setAttribute('vector-effect', 'non-scaling-stroke')
  svgElement.append(pathElement)
  trendElement.append(svgElement)
  const liveElement = document.createElement('span')
  liveElement.className = 'hb-presence-sensor-live'
  liveElement.setAttribute('aria-live', 'polite')
  liveElement.textContent = String(presentation?.label || '') + '，' + summary
  return [trendElement, liveElement]
}

export function register(registerComponent: (type: any, def: any) => void) {
  registerComponent('presence-sensor', {
    render(sensorViewComponent: any, sensorViewRenderEnvironment: any) {
      const sensorProperties = sensorViewComponent.properties || {},
        sensorEntityId = sensorViewComponent.bindings?.entity?.entityId || '',
        sensorEntityState = sensorViewRenderEnvironment.states?.get(sensorEntityId),
        presenceMotionConfig = presenceMotionEventConfig(
          sensorEntityId,
          sensorEntityState,
          sensorViewRenderEnvironment.entityMetadata,
          sensorViewRenderEnvironment.states,
          sensorProperties,
        ),
        presencePresentation = presenceSensorPresentation(
          sensorEntityState,
          sensorViewRenderEnvironment.editable ? sensorViewRenderEnvironment.previewState : 'auto',
          {
            ...presenceMotionConfig,
            sensorKind: sensorProperties.sensorKind || 'presence',
          },
        )
      if (sensorProperties.sensorKind === 'door-window')
        return createDoorWindowSensorView(
          sensorViewComponent,
          sensorProperties,
          presencePresentation,
          sensorViewRenderEnvironment,
        )
      if (sensorProperties.sensorKind === 'water-leak')
        return createWaterLeakSensorView(sensorProperties, presencePresentation)
      if (sensorProperties.sensorKind === 'smoke') return createSmokeSensorView(sensorProperties, presencePresentation)
      if (sensorProperties.sensorKind === 'natural-gas')
        return createNaturalGasSensorView(sensorProperties, presencePresentation)
      const occupiedAccentColor = normalizeCssColor(sensorProperties.iconOnColor || sensorProperties.occupiedColor, ''),
        clearAccentColor = normalizeCssColor(sensorProperties.iconColor || sensorProperties.clearColor, ''),
        contentUnits = componentContentUnitsPx(sensorViewComponent, sensorViewRenderEnvironment),
        contentUnit = Math.min(contentUnits.width, contentUnits.height),
        presenceSensorElement = document.createElement('div')
      presenceSensorElement.className = [
        'hb-presence-sensor',
        ...presenceSensorStateClassNames('presence', presencePresentation),
      ].join(' ')
      presenceSensorElement.classList.toggle('is-halo-hidden', sensorProperties.haloVisible === false)
      presenceSensorElement.classList.toggle('is-person-hidden', sensorProperties.personVisible === false)
      presenceSensorElement.dataset.presenceState = presencePresentation.key
      presenceSensorElement.dataset.sensorTone = presencePresentation.tone
      if (occupiedAccentColor && !['#ffffff', '#fff'].includes(occupiedAccentColor.toLowerCase()))
        presenceSensorElement.style.setProperty('--hb-presence-occupied', occupiedAccentColor)
      if (clearAccentColor && !['#758189'].includes(clearAccentColor.toLowerCase()))
        presenceSensorElement.style.setProperty('--hb-presence-clear', clearAccentColor)
      const animationStrength = clampNumberWithFallback(sensorProperties.animationStrength, 0, 1, 0.72),
        haloScale = clampNumberWithFallback(sensorProperties.haloScale, 0.2, 3, 1),
        haloScaleX = clampNumberWithFallback(sensorProperties.haloScaleX, 0.2, 3, haloScale),
        haloScaleY = clampNumberWithFallback(sensorProperties.haloScaleY, 0.2, 3, haloScale),
        haloRotation = clampNumberWithFallback(sensorProperties.haloRotation, -360, 360, 0),
        haloOpacity = clampNumberWithFallback(sensorProperties.haloOpacity, 0, 1, 1),
        personScale = clampNumberWithFallback(sensorProperties.personScale, 0.2, 3, 1),
        personRotation = clampNumberWithFallback(sensorProperties.personRotation, -360, 360, 0),
        personOpacity = clampNumberWithFallback(sensorProperties.personOpacity, 0, 1, 1),
        orbitDuration = clampNumberWithFallback(sensorProperties.orbitDuration, 2, 60, 8)
      presenceSensorElement.style.setProperty('--hb-presence-motion', String(animationStrength))
      const waveDurationSeconds = Number((3.2 - animationStrength * 0.8).toFixed(2))
      if (
        (presenceSensorElement.style.setProperty('--hb-presence-wave-duration', waveDurationSeconds + 's'),
        presenceSensorElement.style.setProperty('--hb-presence-halo-scale-x', String(haloScaleX)),
        presenceSensorElement.style.setProperty('--hb-presence-halo-scale-y', String(haloScaleY)),
        presenceSensorElement.style.setProperty('--hb-presence-halo-rotation', haloRotation + 'deg'),
        presenceSensorElement.style.setProperty('--hb-presence-halo-opacity', String(haloOpacity)),
        presenceSensorElement.style.setProperty('--hb-presence-person-scale', String(personScale)),
        presenceSensorElement.style.setProperty('--hb-presence-person-rotation', personRotation + 'deg'),
        presenceSensorElement.style.setProperty('--hb-presence-person-opacity', String(personOpacity)),
        presenceSensorElement.style.setProperty('--hb-presence-orbit-duration', orbitDuration + 's'),
        presencePresentation.key === 'occupied')
      ) {
        const animationPhase = presenceAnimationPhase(sensorEntityState, {
          orbit: orbitDuration,
          wave: waveDurationSeconds,
        })
        presenceSensorElement.style.setProperty('--hb-presence-orbit-delay', animationPhase.orbitDelay)
        presenceSensorElement.style.setProperty('--hb-presence-wave-delay', animationPhase.waveDelay)
        presenceSensorElement.style.setProperty('--hb-presence-floor-delay', animationPhase.floorDelay)
        presenceSensorElement.style.setProperty('--hb-presence-step-delay', animationPhase.stepDelay)
      }
      const orbitOffsetX = 32 * haloScaleX * contentUnits.width,
        orbitOffsetY = 13 * haloScaleY * contentUnits.height
      presenceSensorElement.style.setProperty('--hb-presence-orbit-x', orbitOffsetX.toFixed(4) + 'px')
      presenceSensorElement.style.setProperty('--hb-presence-orbit-x-negative', (-orbitOffsetX).toFixed(4) + 'px')
      presenceSensorElement.style.setProperty('--hb-presence-orbit-y', orbitOffsetY.toFixed(4) + 'px')
      presenceSensorElement.style.setProperty('--hb-presence-orbit-y-negative', (-orbitOffsetY).toFixed(4) + 'px')
      presenceSensorElement.style.setProperty(
        '--hb-presence-orbit-x-diagonal',
        (orbitOffsetX * 0.707).toFixed(4) + 'px',
      )
      presenceSensorElement.style.setProperty(
        '--hb-presence-orbit-x-diagonal-negative',
        (-orbitOffsetX * 0.707).toFixed(4) + 'px',
      )
      presenceSensorElement.style.setProperty(
        '--hb-presence-orbit-y-diagonal',
        (orbitOffsetY * 0.707).toFixed(4) + 'px',
      )
      presenceSensorElement.style.setProperty(
        '--hb-presence-orbit-y-diagonal-negative',
        (-orbitOffsetY * 0.707).toFixed(4) + 'px',
      )
      presenceSensorElement.style.setProperty(
        '--hb-presence-orbit-x-shallow',
        (orbitOffsetX * 0.382683).toFixed(4) + 'px',
      )
      presenceSensorElement.style.setProperty(
        '--hb-presence-orbit-x-shallow-negative',
        (-orbitOffsetX * 0.382683).toFixed(4) + 'px',
      )
      presenceSensorElement.style.setProperty('--hb-presence-orbit-x-steep', (orbitOffsetX * 0.92388).toFixed(4) + 'px')
      presenceSensorElement.style.setProperty(
        '--hb-presence-orbit-x-steep-negative',
        (-orbitOffsetX * 0.92388).toFixed(4) + 'px',
      )
      presenceSensorElement.style.setProperty(
        '--hb-presence-orbit-y-shallow',
        (orbitOffsetY * 0.382683).toFixed(4) + 'px',
      )
      presenceSensorElement.style.setProperty(
        '--hb-presence-orbit-y-shallow-negative',
        (-orbitOffsetY * 0.382683).toFixed(4) + 'px',
      )
      presenceSensorElement.style.setProperty('--hb-presence-orbit-y-steep', (orbitOffsetY * 0.92388).toFixed(4) + 'px')
      presenceSensorElement.style.setProperty(
        '--hb-presence-orbit-y-steep-negative',
        (-orbitOffsetY * 0.92388).toFixed(4) + 'px',
      )
      presenceSensorElement.style.setProperty('--hb-presence-person-width', 22 * contentUnit + 'px')
      presenceSensorElement.style.setProperty('--hb-presence-person-height', 62 * contentUnit + 'px')
      presenceSensorElement.style.setProperty('--hb-presence-copy-gap', 7 * contentUnit + 'px')
      presenceSensorElement.style.setProperty('--hb-presence-copy-main-size', 20 * contentUnit + 'px')
      presenceSensorElement.style.setProperty('--hb-presence-copy-secondary-size', 10 * contentUnit + 'px')
      presenceSensorElement.setAttribute('role', 'img')
      presenceSensorElement.setAttribute(
        'aria-label',
        presencePresentationConfigLabel(sensorProperties) + '：' + presencePresentation.label,
      )
      const presenceVisualElement = domElement(document, 'div', 'hb-presence-sensor-visual')
      const presenceHaloElement = domElement(document, 'span', 'hb-presence-sensor-halo')
      const presenceSpaceElement = createPresenceSpaceElement(document)
      const presencePersonElement = createPresencePersonElement(document)
      const presenceFloorElement = createPresenceFloorElement(document)
      presenceHaloElement.append(presenceSpaceElement, presenceFloorElement)
      const presenceOrbitElement = domElement(document, 'span', 'hb-presence-sensor-orbit')
      const presenceTravelerElement = document.createElement('span')
      presenceTravelerElement.className = 'hb-presence-sensor-traveler'
      presenceTravelerElement.append(presencePersonElement)
      presenceOrbitElement.append(presenceTravelerElement)
      presenceVisualElement.append(presenceHaloElement, presenceOrbitElement)
      presenceSensorElement.append(presenceVisualElement)
      const presenceTrendElements = createPresenceTrendElements(
        sensorViewRenderEnvironment,
        sensorEntityId,
        sensorEntityState,
        sensorProperties,
        presenceMotionConfig,
        presencePresentation,
      )
      if (presenceTrendElements) presenceSensorElement.append(...presenceTrendElements)
      if (
        !sensorViewRenderEnvironment.editable &&
        presenceMotionConfig.motionEvent &&
        presencePresentation.key === 'occupied'
      ) {
        const motionTimeoutSeconds = presenceMotionConfig.motionTimeoutSeconds ?? 0,
          stateTimestamp = presenceStateTimestamp(sensorEntityState),
          motionTimeoutRemainingMs = Number.isFinite(stateTimestamp)
            ? motionTimeoutSeconds * 1000 - (Date.now() - stateTimestamp!)
            : 0
        if (motionTimeoutRemainingMs > 0) {
          const motionTimeoutHandle = window.setTimeout(
            () => sensorViewRenderEnvironment.invalidate?.(),
            motionTimeoutRemainingMs + 80,
          )
          sensorViewRenderEnvironment.cleanup(() => window.clearTimeout(motionTimeoutHandle))
        }
      }
      return presenceSensorElement
    },
  })
}

export default register
