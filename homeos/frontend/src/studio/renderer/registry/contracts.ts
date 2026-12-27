/** registry 共享绘制原语与类型（叶子模块：不反向依赖注册编排，避免 registry 子模块形成环）。 */
import {
  appendSvgElement,
  clampNumberWithFallback,
  createCameraVisualState,
  normalizeCssColor,
} from './render-primitives'
export { appendSvgElement, clampNumberWithFallback, createCameraVisualState, normalizeCssColor }
import { domElement } from '@/studio/shared/util/dom'
export { resolveMdiIconUrl } from '@homeos/shared/utils/mdi-icon'
import { doorWindowPerspectiveMatrix } from '../controls/door-window-runtime'
import { presenceSensorStateClassNames } from '../controls/presence-runtime'
import { formatLineChartValue, parseChartNumeric } from '../controls/line-chart-runtime'

/** registry 内部共享的低级工具函数：供主文件与各子模块复用。此处不依赖任何模块级可变状态。 */

/** 面板渲染器的**共用绘制原语**：数值收敛、CSS 颜色归一、文字描边、SVG/MDI 图标、内联折线图与相机视觉状态。 */

export function applyTextOutline(textElement: any, fontWeightInput: any, fontSizeInput: any) {
  const numericWeight = Number(fontWeightInput),
    strokeRatio =
      Number.isFinite(numericWeight) && numericWeight > 1
        ? clampNumberWithFallback((numericWeight - 1) / 899, 0, 1, 0.4)
        : clampNumberWithFallback(numericWeight, 0, 1, 0.4),
    fontSizePixels = Math.max(1, Number(fontSizeInput || 16)),
    strokeWidthPixels = strokeRatio * fontSizePixels * 0.05
  textElement.style.fontWeight = '100'
  textElement.style.webkitTextStroke = strokeWidthPixels.toFixed(3) + 'px currentColor'
  textElement.style.paintOrder = 'stroke fill'
}
export function isActiveStateText(statePayload: any) {
  const stateText = String(statePayload?.state ?? statePayload?.newState?.state ?? '')
    .trim()
    .toLowerCase()
  return ['on', 'open', 'true', 'home'].includes(stateText)
}
export function resolveStatePayload(rawStatePayload: any) {
  return rawStatePayload?.newState || rawStatePayload || null
}

export function buildHistorySeries(historySource: any, historyEntityId: any, liveValue: any, hoursWindow = 24) {
  const historyPoints = (
      Array.isArray(historySource.history?.get(historyEntityId)?.points)
        ? historySource.history.get(historyEntityId).points
        : []
    )
      .map((historyPointEntry: any) => ({
        timestamp: Date.parse(historyPointEntry.timestamp),
        value: parseChartNumeric(historyPointEntry.value),
      }))
      .filter(
        (validHistoryPoint: any) =>
          Number.isFinite(validHistoryPoint.timestamp) && Number.isFinite(validHistoryPoint.value),
      ),
    nowTimestamp = Date.now()
  Number.isFinite(liveValue) &&
    historyPoints.push({
      timestamp: nowTimestamp,
      value: liveValue,
    })
  historyPoints.sort((previousPoint: any, currentPoint: any) => previousPoint.timestamp - currentPoint.timestamp)
  const dedupedPoints = historyPoints.filter(
    (candidateHistoryPoint: any, candidatePointIndex: any) =>
      candidatePointIndex === 0 ||
      candidateHistoryPoint.timestamp !== historyPoints[candidatePointIndex - 1].timestamp ||
      candidateHistoryPoint.value !== historyPoints[candidatePointIndex - 1].value,
  )
  if (!dedupedPoints.length) return []
  const requestedHours = Math.round(clampNumberWithFallback(hoursWindow, 1, 168, 24)),
    HOUR_IN_MILLISECONDS = 3600 * 1000,
    windowStartTimestamp = nowTimestamp - requestedHours * HOUR_IN_MILLISECONDS,
    seriesPoints: any[] = []
  let historyCursor = 0,
    lastPointBeforeWindow: any = null
  for (let hourOffset = 0; hourOffset <= requestedHours; hourOffset += 1) {
    const sampleTimestamp =
      hourOffset === requestedHours ? nowTimestamp : windowStartTimestamp + hourOffset * HOUR_IN_MILLISECONDS
    for (; historyCursor < dedupedPoints.length && dedupedPoints[historyCursor].timestamp <= sampleTimestamp; ) {
      lastPointBeforeWindow = dedupedPoints[historyCursor]
      historyCursor += 1
    }
    // 窗口起点之前没有任何历史点时不再拿未来点回填，避免把「未来才出现的值」画成整段平线。
    if (!lastPointBeforeWindow) continue
    seriesPoints.push({
      timestamp: sampleTimestamp,
      value: lastPointBeforeWindow.value,
    })
  }
  return seriesPoints
}
const TIMESTAMP_FORMAT_WITH_DATE = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})
const TIMESTAMP_FORMAT_TIME_ONLY = new Intl.DateTimeFormat('zh-CN', {
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})
export function formatTimestamp(timestampInput: any, hasTimeComponent = true) {
  const formatter = hasTimeComponent ? TIMESTAMP_FORMAT_WITH_DATE : TIMESTAMP_FORMAT_TIME_ONLY
  return formatter.format(new Date(timestampInput)).replace(/\//g, '-')
}
/** 点集是否按时间升序（同一份 geometry.points 只判一次，WeakMap 随数组一起回收）。 */
const ascendingPointsCache = new WeakMap<any[], boolean>()
function pointsAreAscending(points: any[]) {
  const cached = ascendingPointsCache.get(points)
  if (cached !== undefined) return cached
  let ascending = true
  for (let index = 1; index < points.length; index += 1) {
    if (Number(points[index].timestamp) < Number(points[index - 1].timestamp)) {
      ascending = false
      break
    }
  }
  ascendingPointsCache.set(points, ascending)
  return ascending
}
/** 找最接近 timestamp 的点。升序点集走二分（距离相等时同样取更早的那个），非升序时退回线性扫描保证结果不变。 */
function findNearestSeriesPoint(points: any[], timestamp: number) {
  if (!points?.length) return points?.[0]
  if (points.length > 8 && pointsAreAscending(points)) {
    let low = 0,
      high = points.length - 1
    while (low < high) {
      const middle = (low + high) >> 1
      if (Number(points[middle].timestamp) < timestamp) low = middle + 1
      else high = middle
    }
    if (low === 0) return points[0]
    const after = points[low],
      before = points[low - 1]
    return Math.abs(Number(after.timestamp) - timestamp) < Math.abs(Number(before.timestamp) - timestamp)
      ? after
      : before
  }
  return points.reduce((closestPoint: any, candidatePoint: any) =>
    Math.abs(candidatePoint.timestamp - timestamp) < Math.abs(closestPoint.timestamp - timestamp)
      ? candidatePoint
      : closestPoint,
  )
}
export function createHoverLineChart(
  chartContainer: any,
  tooltipHostElement: any,
  seriesRecord: any,
  valueSuffix: any,
  pointToPercent: any,
  valueFormat = 'auto',
  windowRange = {
    start: 0,
    end: 1,
  },
  tooltipMountElement = document.body,
) {
  const tooltipElement = document.createElement('span')
  tooltipElement.className = 'hb-line-chart-tooltip'
  tooltipMountElement === tooltipHostElement && tooltipElement.classList.add('hb-line-chart-details-tooltip')
  tooltipElement.hidden = true
  const hoverGuideElement = document.createElement('i')
  hoverGuideElement.className = 'hb-line-chart-hover-guide'
  hoverGuideElement.hidden = true
  const hoverDotElement = document.createElement('i')
  hoverDotElement.className = 'hb-line-chart-hover-dot'
  hoverDotElement.hidden = true
  tooltipHostElement.append(hoverGuideElement, hoverDotElement)
  tooltipMountElement.append(tooltipElement)
  // 悬停重算合并到每帧一次：pointermove 在高刷屏/触控板上可一帧触发多次，而每次都要读多份 rect（读布局会强制同步布局）并重算 tooltip 位置。
  let hoverFrame: number | null = null,
    pendingHoverEvent: any = null,
    currentSeriesRecord = seriesRecord,
    currentValueSuffix = valueSuffix,
    currentWindowRange = windowRange
  const applyChartPointerMove = (pointerEvent: any) => {
    const dialogLayerElement =
      tooltipMountElement === tooltipHostElement
        ? tooltipHostElement.closest('.hb-renderer-runtime-dialog-layer')
        : null
    dialogLayerElement &&
      tooltipElement.parentElement !== dialogLayerElement &&
      dialogLayerElement.append(tooltipElement)
    const chartBounds = chartContainer.getBoundingClientRect()
    if (!chartBounds.width) return
    const pointerRatioX = (pointerEvent.clientX - chartBounds.left) / chartBounds.width,
      windowRatio = clampNumberWithFallback(
        (pointerRatioX - currentWindowRange.start) / Math.max(0.001, currentWindowRange.end - currentWindowRange.start),
        0,
        1,
        0,
      ),
      pointerTimestamp =
        currentSeriesRecord.firstTime + windowRatio * (currentSeriesRecord.lastTime - currentSeriesRecord.firstTime),
      nearestPoint = findNearestSeriesPoint(currentSeriesRecord.points, pointerTimestamp),
      projectedPoint = pointToPercent(nearestPoint),
      hostBounds = tooltipHostElement.getBoundingClientRect(),
      localOffsetX = chartBounds.left - hostBounds.left + (projectedPoint.x / 100) * chartBounds.width,
      localOffsetY = chartBounds.top - hostBounds.top + (projectedPoint.y / 100) * chartBounds.height,
      absoluteLeft = hostBounds.left + localOffsetX,
      absoluteTop = hostBounds.top + localOffsetY,
      guideLeftPercent = (localOffsetX / Math.max(1, hostBounds.width)) * 100,
      guideTopPercent = (localOffsetY / Math.max(1, hostBounds.height)) * 100,
      isTooltipOnHost = tooltipElement.parentElement === tooltipHostElement,
      isTooltipOnDialogLayer = dialogLayerElement && tooltipElement.parentElement === dialogLayerElement,
      dialogLayerBounds = isTooltipOnDialogLayer ? dialogLayerElement.getBoundingClientRect() : null,
      tooltipScale =
        tooltipMountElement === tooltipHostElement
          ? chartBounds.width / Math.max(1, chartContainer.viewBox?.baseVal.width || chartContainer.clientWidth)
          : hostBounds.width / Math.max(1, tooltipHostElement.offsetWidth),
      positionContainerElement = isTooltipOnHost
        ? tooltipHostElement
        : isTooltipOnDialogLayer
          ? dialogLayerElement
          : null,
      positionContainerBounds = isTooltipOnHost ? hostBounds : dialogLayerBounds,
      horizontalScale = positionContainerElement
        ? positionContainerBounds.width / Math.max(1, positionContainerElement.offsetWidth)
        : 1,
      verticalScale = positionContainerElement
        ? positionContainerBounds.height / Math.max(1, positionContainerElement.offsetHeight)
        : 1,
      dialogLocalLeft = isTooltipOnDialogLayer
        ? (absoluteLeft - dialogLayerBounds.left) / horizontalScale
        : absoluteLeft,
      dialogLocalTop = isTooltipOnDialogLayer ? (absoluteTop - dialogLayerBounds.top) / verticalScale : absoluteTop
    tooltipElement.textContent =
      formatTimestamp(nearestPoint.timestamp) +
      '  ' +
      formatLineChartValue(nearestPoint.value, valueFormat) +
      currentValueSuffix
    tooltipElement.style.position = isTooltipOnHost || isTooltipOnDialogLayer ? 'absolute' : 'fixed'
    tooltipElement.style.left = (isTooltipOnHost ? localOffsetX / horizontalScale : dialogLocalLeft) + 'px'
    tooltipElement.style.top = (isTooltipOnHost ? localOffsetY / verticalScale : dialogLocalTop) + 'px'
    tooltipElement.style.transformOrigin = '0 0'
    tooltipElement.hidden = false
    const tooltipPixelWidth = tooltipElement.offsetWidth * tooltipScale,
      containerLeftEdge = positionContainerBounds?.left ?? 0,
      containerRightEdge = positionContainerBounds?.right ?? window.innerWidth,
      tooltipTranslateX =
        absoluteLeft - tooltipPixelWidth / 2 < containerLeftEdge
          ? '0'
          : absoluteLeft + tooltipPixelWidth / 2 > containerRightEdge
            ? '-100%'
            : '-50%'
    tooltipElement.style.transform =
      'scale(' +
      tooltipScale / horizontalScale +
      ', ' +
      tooltipScale / verticalScale +
      ') translate(' +
      tooltipTranslateX +
      ', calc(-100% - 9px))'
    hoverGuideElement.style.left = guideLeftPercent + '%'
    hoverDotElement.style.left = guideLeftPercent + '%'
    hoverDotElement.style.top = guideTopPercent + '%'
    tooltipElement.hidden = false
    hoverGuideElement.hidden = false
    hoverDotElement.hidden = false
  }
  const handleChartPointerMove = (pointerEvent: any) => {
    pendingHoverEvent = pointerEvent
    if (hoverFrame !== null) return
    hoverFrame = requestAnimationFrame(() => {
      hoverFrame = null
      const latestEvent = pendingHoverEvent
      pendingHoverEvent = null
      if (latestEvent) applyChartPointerMove(latestEvent)
    })
  }
  const handleChartPointerLeave = () => {
    // 离开时丢掉还没落地的那一帧，避免 tooltip 隐藏后又被补画一次。
    if (hoverFrame !== null) {
      cancelAnimationFrame(hoverFrame)
      hoverFrame = null
    }
    pendingHoverEvent = null
    tooltipElement.hidden = true
    hoverGuideElement.hidden = true
    hoverDotElement.hidden = true
  }
  const cleanup = () => {
    if (hoverFrame !== null) {
      cancelAnimationFrame(hoverFrame)
      hoverFrame = null
    }
    pendingHoverEvent = null
    chartContainer.removeEventListener('pointermove', handleChartPointerMove)
    chartContainer.removeEventListener('pointerleave', handleChartPointerLeave)
    tooltipElement.remove()
  }
  // 历史数据刷新时只替换数据引用，保留现有监听器与 DOM。
  ;(cleanup as any).update = (
    nextSeriesRecord: any,
    nextValueSuffix?: any,
    nextWindowRange?: { start: number; end: number },
  ) => {
    currentSeriesRecord = nextSeriesRecord
    if (nextValueSuffix !== undefined) currentValueSuffix = nextValueSuffix
    if (nextWindowRange) currentWindowRange = nextWindowRange
  }
  chartContainer.addEventListener('pointermove', handleChartPointerMove)
  chartContainer.addEventListener('pointerleave', handleChartPointerLeave)
  return cleanup as (() => void) & {
    update: (seriesRecord: any, valueSuffix?: any, windowRange?: { start: number; end: number }) => void
  }
}

/* 原 types.ts：2D 面板渲染器的共享类型（原从 register-all.ts 抽出） */

export type RenderPropertyBag = any
export type ComponentControllerHooks = {
  syncFloorplanAutoDiagramState?: () => void
  hbSyncVacuumMap?: () => void
  syncLineChartState?: (...stateArgs: any[]) => any
  /** 历史序列刷新时就地更新 path / 渐变 / 悬停几何；返回 false 表示结构变化需要整块重建。 */
  syncLineChartHistory?: () => boolean
  cleanupLineChartHover?: () => void
  pushEvent?: (...eventArgs: any[]) => any
}

/* 原 content-units.ts：画布单位 → px 的换算 */
export function componentContentUnitsPx(unitsComponent: any, unitsRenderEnvironment: any) {
  const unitsComponentScale = Math.max(0.01, Number(unitsRenderEnvironment?.document?.canvas?.componentScale || 1))
  return {
    width: Math.max(1, Number(unitsComponent?.position?.width || 100)) / unitsComponentScale / 100,
    height: Math.max(1, Number(unitsComponent?.position?.height || 100)) / unitsComponentScale / 100,
  }
}
export function navigationContentUnitPx(navigationUnitsComponent: any, navigationUnitsRenderEnvironment: any) {
  return (componentContentUnitsPx(navigationUnitsComponent, navigationUnitsRenderEnvironment).height * 100) / 64.36
}

/* ── 原 entity-state-active.ts：实体是否处于「活跃」态 ── 注意与上面的 isActiveStateText() **不是同一个判定**：isActiveStateText 收「状态载荷」，活跃集合是 on/open/true/home；本函数收「实体 id + 环境」，活跃集合是 on/true/1/open/opening/active/playing。两者口径来自不同调用方，合并成一个会让其中一侧行为改变。 */
export function isEntityStateActive(stateEntityId: any, stateLookupEnvironment: any) {
  if (!stateEntityId) return false
  const entityStateRecord = stateLookupEnvironment?.states?.get?.(String(stateEntityId)),
    entityStateText = String(entityStateRecord?.newState?.state ?? entityStateRecord?.state ?? '').toLowerCase()
  return ['on', 'true', '1', 'open', 'opening', 'active', 'playing'].includes(entityStateText)
}

export function createPresenceSpaceElement(ownerDocument: Document = document) {
  const spaceElement = domElement(ownerDocument, 'span', 'hb-presence-sensor-space')
  for (let spaceLayerIndex = 0; spaceLayerIndex < 3; spaceLayerIndex += 1)
    spaceElement.append(ownerDocument.createElement('i'))
  return spaceElement
}
export function createPresencePersonElement(ownerDocument: Document = document) {
  const personElement = domElement(ownerDocument, 'span', 'hb-presence-sensor-person'),
    headElement = ownerDocument.createElement('i'),
    torsoElement = ownerDocument.createElement('b'),
    leftArmElement = ownerDocument.createElement('span'),
    rightArmElement = domElement(ownerDocument, 'span', 'arm right'),
    leftLegElement = domElement(ownerDocument, 'span', 'leg left'),
    rightLegElement = ownerDocument.createElement('span')
  leftArmElement.className = 'arm left'
  rightLegElement.className = 'leg right'
  personElement.append(headElement, torsoElement, leftArmElement, rightArmElement, leftLegElement, rightLegElement)
  return personElement
}
export function createPresenceFloorElement(ownerDocument: Document = document) {
  return domElement(ownerDocument, 'span', 'hb-presence-sensor-floor')
}
/** 仅在用户显式覆盖过默认配色时写入自定义属性，否则沿用全局语义令牌。 */
function applySensorAccentOverride(
  sensorElement: HTMLElement,
  propertyName: string,
  configuredColor: unknown,
  legacyDefaults: string[],
) {
  const accentColor = normalizeCssColor(configuredColor, '')
  if (!accentColor || legacyDefaults.includes(accentColor.toLowerCase())) return
  sensorElement.style.setProperty(propertyName, accentColor)
}
export function createDoorWindowSensorView(
  sensorComponent: any,
  doorWindowProperties: any,
  sensorState: any,
  sensorRenderEnvironment: any,
) {
  const isDoorWindowOpen = sensorState.key === 'occupied',
    sensorStateLabel = isDoorWindowOpen
      ? '打开'
      : sensorState.key === 'clear'
        ? '关闭'
        : sensorState.key === 'unavailable'
          ? '离线'
          : '未知',
    doorWindowSensorElement = document.createElement('div')
  doorWindowSensorElement.className = 'hb-door-window-sensor is-' + (isDoorWindowOpen ? 'open' : sensorState.key)
  doorWindowSensorElement.dataset.sensorState = isDoorWindowOpen ? 'open' : sensorState.key
  applySensorAccentOverride(
    doorWindowSensorElement,
    '--hb-door-window-accent',
    doorWindowProperties.iconOnColor || doorWindowProperties.occupiedColor,
    ['#ffffff', '#fff'],
  )
  doorWindowSensorElement.setAttribute('role', 'img')
  doorWindowSensorElement.setAttribute('aria-label', '门窗传感器：' + sensorStateLabel)
  const doorWindowVisualElement = domElement(document, 'div', 'hb-door-window-visual')
  const componentScale = Math.max(0.01, Number(sensorRenderEnvironment.document?.canvas?.componentScale || 1)),
    visualWidth = Math.max(1, Number(sensorComponent.position?.width || 100) / componentScale),
    visualHeight = Math.max(1, Number(sensorComponent.position?.height || 100) / componentScale)
  doorWindowVisualElement.style.transform = doorWindowPerspectiveMatrix(
    visualWidth,
    visualHeight,
    doorWindowProperties.perspectiveCorners,
  )
  const doorWindowFrameElement = domElement(document, 'span', 'hb-door-window-frame')
  const leftPanelElement = domElement(document, 'span', 'hb-door-window-panel left')
  const rightPanelElement = document.createElement('span')
  rightPanelElement.className = 'hb-door-window-panel right'
  leftPanelElement.append(document.createElement('i'))
  rightPanelElement.append(document.createElement('i'))
  doorWindowFrameElement.append(leftPanelElement, rightPanelElement)
  const airflowElement = domElement(document, 'span', 'hb-door-window-airflow')
  for (let airflowDotIndex = 0; airflowDotIndex < 3; airflowDotIndex += 1)
    airflowElement.append(document.createElement('i'))
  return (
    doorWindowVisualElement.append(doorWindowFrameElement, airflowElement),
    doorWindowSensorElement.append(doorWindowVisualElement),
    doorWindowSensorElement
  )
}
export function createWaterLeakSensorView(waterLeakProperties: any, waterLeakState: any) {
  const isWaterLeakWet = waterLeakState.key === 'occupied',
    waterLeakStateLabel = isWaterLeakWet
      ? '检测到水浸'
      : waterLeakState.key === 'clear'
        ? '正常'
        : waterLeakState.key === 'unavailable'
          ? '离线'
          : '未知',
    waterLeakSensorElement = document.createElement('div')
  waterLeakSensorElement.className = 'hb-water-leak-sensor is-' + (isWaterLeakWet ? 'wet' : waterLeakState.key)
  waterLeakSensorElement.dataset.sensorState = isWaterLeakWet ? 'wet' : waterLeakState.key
  applySensorAccentOverride(waterLeakSensorElement, '--hb-water-leak-accent', waterLeakProperties.waterLeakColor, [
    '#42c8ff',
  ])
  waterLeakSensorElement.setAttribute('role', 'img')
  waterLeakSensorElement.setAttribute('aria-label', '水浸传感器：' + waterLeakStateLabel)
  const waterLeakVisualElement = domElement(document, 'div', 'hb-water-leak-visual')
  const puddleElement = domElement(document, 'span', 'hb-water-leak-puddle')
  const ripplesElement = domElement(document, 'span', 'hb-water-leak-ripples')
  for (let rippleIndex = 0; rippleIndex < 3; rippleIndex += 1) ripplesElement.append(document.createElement('i'))
  const svgUrl = 'http://www.w3.org/2000/svg',
    dropletSvgElement = document.createElementNS(svgUrl, 'svg')
  dropletSvgElement.setAttribute('class', 'hb-water-leak-droplet')
  dropletSvgElement.setAttribute('viewBox', '0 0 48 64')
  dropletSvgElement.setAttribute('aria-hidden', 'true')
  const dropletBodyPathElement = document.createElementNS(svgUrl, 'path')
  dropletBodyPathElement.setAttribute('class', 'body')
  dropletBodyPathElement.setAttribute('d', 'M24 3C20 10 6 27 6 40c0 11 8 20 18 20s18-9 18-20C42 27 28 10 24 3Z')
  const dropletHighlightPathElement = document.createElementNS(svgUrl, 'path')
  return (
    dropletHighlightPathElement.setAttribute('class', 'highlight'),
    dropletHighlightPathElement.setAttribute('d', 'M15 40c0-6 3-12 8-18'),
    dropletSvgElement.append(dropletBodyPathElement, dropletHighlightPathElement),
    waterLeakVisualElement.append(puddleElement, ripplesElement, dropletSvgElement),
    waterLeakSensorElement.append(waterLeakVisualElement),
    waterLeakSensorElement
  )
}
export function createSmokeSensorView(smokeProperties: any, smokeState: any) {
  const smokePresentationKey = smokeState?.key === 'occupied' ? 'alert' : String(smokeState?.key || 'unknown'),
    normalizedSmokeState = {
      ...smokeState,
      key: smokePresentationKey,
    },
    isSmokeAlert = smokePresentationKey === 'alert',
    smokeStateLabel = String(
      smokeState?.label ||
        (isSmokeAlert
          ? '检测到烟雾'
          : smokePresentationKey === 'clear'
            ? '正常'
            : smokePresentationKey === 'unavailable'
              ? '离线'
              : '未知'),
    ),
    smokeSensorElement = document.createElement('div')
  smokeSensorElement.className = [
    'hb-smoke-sensor',
    ...presenceSensorStateClassNames('smoke', normalizedSmokeState),
  ].join(' ')
  smokeSensorElement.dataset.sensorState = smokePresentationKey
  smokeSensorElement.dataset.sensorTone =
    smokeState?.tone || (isSmokeAlert ? 'danger' : smokePresentationKey === 'clear' ? 'positive' : 'muted')
  applySensorAccentOverride(smokeSensorElement, '--hb-smoke-accent', smokeProperties.smokeColor, ['#ffffff', '#fff'])
  smokeSensorElement.setAttribute('role', 'img')
  smokeSensorElement.setAttribute('aria-label', '烟雾传感器：' + smokeStateLabel)
  const smokeVisualElement = domElement(document, 'span', 'hb-smoke-visual')
  const smokeGroundElement = domElement(document, 'span', 'hb-smoke-ground')
  const smokeSvgUrl = 'http://www.w3.org/2000/svg',
    smokeWispsSvgElement = document.createElementNS(smokeSvgUrl, 'svg')
  smokeWispsSvgElement.setAttribute('class', 'hb-smoke-wisps')
  smokeWispsSvgElement.setAttribute('viewBox', '0 0 100 100')
  smokeWispsSvgElement.setAttribute('aria-hidden', 'true')
  for (const wispPathDefinition of [
    'M27 94C12 76 41 67 27 49C13 32 38 22 30 7',
    'M50 97C34 79 65 69 49 50C35 33 61 21 52 3',
    'M73 93C60 77 86 66 72 48C59 32 83 22 75 8',
  ]) {
    const wispPathElement = document.createElementNS(smokeSvgUrl, 'path')
    wispPathElement.setAttribute('d', wispPathDefinition)
    smokeWispsSvgElement.append(wispPathElement)
  }
  return (
    smokeVisualElement.append(smokeGroundElement, smokeWispsSvgElement),
    smokeSensorElement.append(smokeVisualElement),
    smokeSensorElement
  )
}
function naturalGasPresentationLabel(naturalGasState: any) {
  const rawState = String(naturalGasState?.raw?.state ?? naturalGasState?.state ?? naturalGasState?.label ?? '').trim()
  const token = rawState.toLowerCase()
  const xiaomiLabels: Record<string, string> = {
    preheat: '预热',
    preheating: '预热',
    预热: '预热',
    monitoring: '监测正常',
    normal: '监测正常',
    监测正常: '监测正常',
    self_check: '自检',
    selfcheck: '自检',
    自检: '自检',
    sensor_expired: '传感器寿命到期',
    lifetime_expired: '传感器寿命到期',
    传感器寿命到期: '传感器寿命到期',
    fault: '设备故障',
    failure: '设备故障',
    设备故障: '设备故障',
    gas_leak: '天然气泄漏报警',
    leak: '天然气泄漏报警',
    天然气泄漏报警: '天然气泄漏报警',
  }
  if (xiaomiLabels[token]) return xiaomiLabels[token]
  if (xiaomiLabels[rawState]) return xiaomiLabels[rawState]
  if (naturalGasState.key === 'occupied') return '天然气泄漏报警'
  if (naturalGasState.key === 'clear') return '监测正常'
  if (naturalGasState.key === 'unavailable') return '离线'
  return rawState || '未知'
}
export function createNaturalGasSensorView(naturalGasProperties: any, naturalGasState: any) {
  const naturalGasStateLabel = naturalGasPresentationLabel(naturalGasState),
    isNaturalGasAlert =
      naturalGasState?.key === 'alert' ||
      naturalGasState?.key === 'occupied' ||
      naturalGasState?.alert === true ||
      naturalGasStateLabel === '天然气泄漏报警',
    naturalGasPresentationKey = isNaturalGasAlert ? 'alert' : String(naturalGasState?.key || 'unknown'),
    normalizedNaturalGasState = {
      ...naturalGasState,
      key: naturalGasPresentationKey,
      alert: isNaturalGasAlert,
    },
    naturalGasSensorElement = document.createElement('div')
  naturalGasSensorElement.className = [
    'hb-natural-gas-sensor',
    ...presenceSensorStateClassNames('natural-gas', normalizedNaturalGasState),
  ].join(' ')
  naturalGasSensorElement.dataset.sensorState = naturalGasPresentationKey
  naturalGasSensorElement.dataset.sensorTone =
    naturalGasState?.tone ||
    (isNaturalGasAlert ? 'warning' : naturalGasPresentationKey === 'clear' ? 'positive' : 'muted')
  applySensorAccentOverride(naturalGasSensorElement, '--hb-natural-gas-accent', naturalGasProperties.naturalGasColor, [
    '#ffb347',
  ])
  naturalGasSensorElement.setAttribute('role', 'img')
  naturalGasSensorElement.setAttribute('aria-label', '天然气传感器：' + naturalGasStateLabel)
  const naturalGasVisualElement = domElement(document, 'span', 'hb-natural-gas-visual')
  const naturalGasHazeElement = domElement(document, 'span', 'hb-natural-gas-haze')
  const naturalGasSvgUrl = 'http://www.w3.org/2000/svg',
    naturalGasSvgElement = document.createElementNS(naturalGasSvgUrl, 'svg')
  naturalGasSvgElement.setAttribute('class', 'hb-natural-gas-currents')
  naturalGasSvgElement.setAttribute('viewBox', '0 0 120 80')
  naturalGasSvgElement.setAttribute('aria-hidden', 'true')
  for (const currentPathDefinition of [
    'M3 19C23 5 38 32 58 18C78 4 94 29 117 13',
    'M0 40C20 26 35 53 55 39C76 24 94 54 120 35',
    'M5 62C26 47 42 74 64 58C85 43 101 67 117 54',
  ]) {
    const currentPathElement = document.createElementNS(naturalGasSvgUrl, 'path')
    currentPathElement.setAttribute('d', currentPathDefinition)
    naturalGasSvgElement.append(currentPathElement)
  }
  return (
    naturalGasVisualElement.append(naturalGasHazeElement, naturalGasSvgElement),
    naturalGasSensorElement.append(naturalGasVisualElement),
    naturalGasSensorElement
  )
}
