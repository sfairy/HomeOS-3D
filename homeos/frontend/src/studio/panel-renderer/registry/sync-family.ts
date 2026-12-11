import {
  iconButtonEffectLightVisualAwaiting,
  iconButtonEffectLightVisualState,
  isClimatePoweredOn,
  isCoverAuthoredActive,
  resolveAirflowMotionKind,
} from './cover-climate-state'
import { domElement } from '@/studio/shared/util/dom'
import { effectVariantByAssetId, resolveAssetSource } from '@/kernel/assets/asset-state'
import { registerImageComponent } from './image'
import { registerFloorplanAutoDiagramComponent } from './floorplan-auto-diagram'
import { registerPanelFrameComponent } from './panel-frame'
import { renderEventLogWall } from './event-log-wall'
import { buttonComponentRenderers } from './button-renderers'
import { navigationComponentRenderer } from './navigation-button'
import { renderPercentageBarControl } from './percentage-bar'
import { clampNumber as clampNumberCore, finiteNumberOrCoerced } from '../../shared/util/number'
import { formatLineChartValue } from '../controls/line-chart-runtime'
import { doorWindowPerspectiveMatrix } from '../controls/door-window-runtime'

/**
 * 除湿 / 送风没有独立的颜色配置项（两者共用 `airflowOtherColor`）。
 * 各定一套语义色，再按档位微调丝缕速度，避免两档画出同一团白雾。
 */
const airflowModePresets = {
  dry: { color: '#63d2c3', speed: 0.6 },
  fan: { color: '#dfeaf2', speed: 1.35 },
} as const

function buildAirflowSvg(airflowProperties: RenderPropertyBag = {}, airflowModeKind = 'other') {
  const airflowModePreset = (airflowModePresets as any)[airflowModeKind],
    airflowModeSpeed = airflowModePreset?.speed ?? 1,
    airflowMotionKind = airflowProperties.airflowMotion === 'static' ? 'static' : 'dynamic',
    airflowColor =
      airflowModeKind === 'cool'
        ? normalizeCssColor(airflowProperties.airflowCoolColor, '#73c8ff')
        : airflowModeKind === 'heat'
          ? normalizeCssColor(airflowProperties.airflowHeatColor, '#ff8a65')
          : normalizeCssColor(airflowModePreset?.color || airflowProperties.airflowOtherColor, '#ffffff'),
    airflowAngleDegrees = clampNumberWithFallback(airflowProperties.airflowAngle, -360, 360, 7),
    airflowLengthRatio = clampNumberWithFallback(airflowProperties.airflowLength, 10, 300, 200) / 100,
    airflowFadeRatio = clampNumberWithFallback(airflowProperties.airflowFadePosition, 15, 100, 50) / 100,
    airflowSpreadValue = clampNumberWithFallback(airflowProperties.airflowSpread, 10, 300, 100),
    airflowCurveFactor = Math.tanh(clampNumberWithFallback(airflowProperties.airflowCurve, -200, 200, 20) / 140),
    airflowDensityRatio = clampNumberWithFallback(airflowProperties.airflowDensity, 20, 200, 60) / 100,
    airflowIrregularityRatio = clampNumberWithFallback(airflowProperties.airflowIrregularity, 0, 200, 50) / 100,
    airflowThicknessRatio = clampNumberWithFallback(airflowProperties.airflowThickness, 5, 300, 40) / 100,
    airflowStrengthRatio = clampNumberWithFallback(airflowProperties.airflowStrength, 0, 500, 200) / 100,
    airflowBlurValue = clampNumberWithFallback(airflowProperties.airflowBlur, 0, 30, 6),
    airflowSpeedValue = clampNumberWithFallback(airflowProperties.airflowSpeed, 0.3, 12, 1),
    streamBaseOffset = 6,
    streamFarOffset = streamBaseOffset + (228 - streamBaseOffset) * airflowFadeRatio,
    streamMidOffset = streamBaseOffset + (streamFarOffset - streamBaseOffset) * 0.63,
    streamNearOffset = streamMidOffset + (streamFarOffset - streamMidOffset) * 0.56,
    streamSwayAmplitude = Math.min(70, 44 * Math.sqrt(airflowSpreadValue / 100)),
    pseudoRandom = (randomSeed: any) => {
      const rawRandomValue = Math.sin(randomSeed * 12.9898) * 43758.5453
      return rawRandomValue - Math.floor(rawRandomValue)
    },
    bedPathCount = Math.max(3, Math.min(12, Math.round(8 * airflowDensityRatio))),
    wispStrandCount = Math.max(2, Math.min(4, Math.round(1.5 + 1.2 * airflowDensityRatio))),
    bedPathOffsets = Array.from(
      {
        length: bedPathCount,
      },
      (_pathSlotElement, pathOffsetIndex) => {
        const pathRatio = bedPathCount === 1 ? 0.5 : pathOffsetIndex / (bedPathCount - 1),
          lateralJitter = (pseudoRandom(pathOffsetIndex + 3) - 0.5) * 10 * airflowIrregularityRatio
        return Math.max(10, Math.min(170, 90 + (pathRatio - 0.5) * streamSwayAmplitude * 2 + lateralJitter))
      },
    ),
    minPathOffset = Math.min(...bedPathOffsets),
    maxPathOffset = Math.max(...bedPathOffsets),
    tipOffset = airflowCurveFactor >= 0 ? 168 - maxPathOffset : minPathOffset - 12,
    tipDriftAmount = airflowCurveFactor * Math.max(0, tipOffset),
    bedPathStrings = bedPathOffsets.map((pathOffset) => {
      const pathEndOffset = pathOffset + tipDriftAmount,
        pathQuarterOffset = pathOffset + tipDriftAmount * 0.42
      return (
        'M' +
        pathOffset.toFixed(2) +
        ' ' +
        streamBaseOffset +
        'L' +
        pathOffset.toFixed(2) +
        ' ' +
        streamMidOffset.toFixed(2) +
        'C' +
        pathOffset.toFixed(2) +
        ' ' +
        streamNearOffset.toFixed(2) +
        ' ' +
        pathQuarterOffset.toFixed(2) +
        ' ' +
        streamFarOffset.toFixed(2) +
        ' ' +
        pathEndOffset.toFixed(2) +
        ' ' +
        streamFarOffset.toFixed(2)
      )
    }),
    wispRectMarkupList = bedPathStrings.flatMap((bedPathString, bedPathIndex) =>
      Array.from(
        {
          length: wispStrandCount,
        },
        (_strandSlotElement, strandSlotIndex) => {
          const wispSeed = bedPathIndex * 41 + strandSlotIndex * 67 + 11,
            wispWidth = Math.max(
              8,
              Math.min(
                112,
                (34 + pseudoRandom(wispSeed) * 42 * (0.7 + airflowIrregularityRatio * 0.3)) * airflowLengthRatio,
              ),
            ),
            wispHeight = Math.max(0.2, Math.min(14, (1.5 + pseudoRandom(wispSeed + 7) * 2.9) * airflowThicknessRatio)),
            wispVelocity =
              airflowSpeedValue *
              airflowModeSpeed *
              (0.8 + pseudoRandom(wispSeed + 13) * 0.42 * (0.55 + airflowIrregularityRatio * 0.45)),
            wispPhase =
              (strandSlotIndex / wispStrandCount +
                bedPathIndex * 0.067 +
                (pseudoRandom(wispSeed + 19) - 0.5) * 0.08 * airflowIrregularityRatio +
                1) %
              1,
            wispOpacity = Math.min(1, airflowStrengthRatio * (0.62 + pseudoRandom(wispSeed + 29) * 0.5)),
            wispRectMarkup =
              '<rect x="' +
              (-wispWidth / 2).toFixed(2) +
              '" y="' +
              (-wispHeight * 1.3).toFixed(2) +
              '" width="' +
              wispWidth.toFixed(2) +
              '" height="' +
              (wispHeight * 2.6).toFixed(2) +
              '" rx="' +
              (wispHeight * 1.3).toFixed(2) +
              '" fill="url(#wisp)" filter="url(#glow)"/><rect x="' +
              (-wispWidth * 0.42).toFixed(2) +
              '" y="' +
              (-wispHeight * 0.22).toFixed(2) +
              '" width="' +
              (wispWidth * 0.82).toFixed(2) +
              '" height="' +
              (wispHeight * 0.44).toFixed(2) +
              '" rx="' +
              (wispHeight * 0.22).toFixed(2) +
              '" fill="url(#core)"/>'
          return airflowMotionKind === 'static'
            ? '<g opacity="' +
                wispOpacity.toFixed(3) +
                '">' +
                wispRectMarkup +
                '<animateMotion path="' +
                bedPathString +
                '" dur="0.001s" keyPoints="' +
                wispPhase.toFixed(4) +
                ';' +
                wispPhase.toFixed(4) +
                '" keyTimes="0;1" fill="freeze" rotate="auto"/></g>'
            : '<g opacity="0">' +
                wispRectMarkup +
                '<animate attributeName="opacity" values="0;' +
                wispOpacity.toFixed(3) +
                ';' +
                wispOpacity.toFixed(3) +
                ';0" keyTimes="0;.06;.78;1" dur="' +
                wispVelocity.toFixed(3) +
                's" begin="' +
                (-wispVelocity * wispPhase).toFixed(3) +
                's" repeatCount="indefinite"/><animateMotion path="' +
                bedPathString +
                '" dur="' +
                wispVelocity.toFixed(3) +
                's" begin="' +
                (-wispVelocity * wispPhase).toFixed(3) +
                's" rotate="auto" repeatCount="indefinite"/></g>'
        },
      ),
    ),
    airflowSvgMarkup =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 180 240" preserveAspectRatio="none"><defs><linearGradient id="bed" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="' +
      airflowColor +
      '" stop-opacity="0"/><stop offset=".22" stop-color="' +
      airflowColor +
      '" stop-opacity=".25"/><stop offset=".58" stop-color="' +
      airflowColor +
      '" stop-opacity=".8"/><stop offset="1" stop-color="' +
      airflowColor +
      '" stop-opacity="0"/></linearGradient><linearGradient id="wisp"><stop offset="0" stop-color="' +
      airflowColor +
      '" stop-opacity="0"/><stop offset=".2" stop-color="' +
      airflowColor +
      '" stop-opacity=".18"/><stop offset=".52" stop-color="' +
      airflowColor +
      '"/><stop offset=".78" stop-color="' +
      airflowColor +
      '" stop-opacity=".52"/><stop offset="1" stop-color="' +
      airflowColor +
      '" stop-opacity="0"/></linearGradient><linearGradient id="core"><stop offset="0" stop-color="' +
      airflowColor +
      '" stop-opacity="0"/><stop offset=".34" stop-color="' +
      airflowColor +
      '" stop-opacity=".12"/><stop offset=".58" stop-color="' +
      airflowColor +
      '"/><stop offset=".82" stop-color="' +
      airflowColor +
      '" stop-opacity=".28"/><stop offset="1" stop-color="' +
      airflowColor +
      '" stop-opacity="0"/></linearGradient><filter id="glow" x="-120%" y="-240%" width="340%" height="580%"><feGaussianBlur stdDeviation="' +
      Math.max(0.2, airflowBlurValue * 1.35) +
      '"/><feComponentTransfer><feFuncA type="linear" slope="' +
      (airflowStrengthRatio <= 1 ? 1 : 1 + (airflowStrengthRatio - 1) * 0.9).toFixed(3) +
      '"/></feComponentTransfer></filter></defs><g transform="rotate(' +
      airflowAngleDegrees +
      ' 90 120)">' +
      bedPathStrings
        .map(
          (bedPathOutline) =>
            '<path d="' +
            bedPathOutline +
            '" fill="none" stroke="url(#bed)" stroke-width="1.2" stroke-linecap="round" opacity="' +
            Math.min(1, airflowStrengthRatio * 0.075).toFixed(3) +
            '"/>',
        )
        .join('') +
      wispRectMarkupList.join('') +
      '</g></svg>'
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(airflowSvgMarkup)
}
export function renderAirConditionerAirflowLayer(airflowLayerComponent: any, airflowLayerRenderEnvironment: any) {
  const airflowLayerProperties = airflowLayerComponent.properties || {}
  if (
    airflowLayerProperties.airflowVisible === false ||
    !isClimatePoweredOn(airflowLayerComponent, airflowLayerRenderEnvironment)
  )
    return null
  const airflowLayerElement = domElement(document, 'div', 'hb-air-conditioner-airflow-layer')
  const airflowImageElement = document.createElement('img')
  return (
    (airflowImageElement.src = buildAirflowSvg(
      airflowLayerProperties,
      resolveAirflowMotionKind(airflowLayerComponent, airflowLayerRenderEnvironment),
    )),
    (airflowImageElement.alt = ''),
    (airflowImageElement.draggable = false),
    airflowLayerElement.append(airflowImageElement),
    airflowLayerElement
  )
}

export function renderIconButtonEffectLayer(effectLayerComponent: any, effectLayerRenderEnvironment: any) {
  const effectLayerProperties = effectLayerComponent.properties || {},
    effectAssetOverride = effectLayerRenderEnvironment.editable
      ? null
      : effectVariantByAssetId.get(String(effectLayerProperties.effectAssetId || '')),
    effectAssetUrl = effectAssetOverride?.url || resolveAssetSource(effectLayerProperties.effectAssetId)
  if (!effectAssetUrl || effectLayerProperties.effectVisible === false) return null
  const isEffectAuthoredActive = isCoverAuthoredActive(effectLayerComponent, effectLayerRenderEnvironment),
    effectLightVisualState = iconButtonEffectLightVisualState(effectLayerComponent, effectLayerRenderEnvironment),
    isEffectAwaitingLight = iconButtonEffectLightVisualAwaiting(effectLayerComponent, effectLayerRenderEnvironment),
    effectLayerElement = document.createElement('div')
  ;(effectLayerElement.className =
    'hb-icon-button-effect-layer' +
    (isEffectAuthoredActive ? ' active' : '') +
    (isEffectAwaitingLight ? ' awaiting-light-visual' : '')),
    effectLayerElement.style.setProperty(
      '--hb-effect-image-opacity',
      String(clampNumberWithFallback(effectLayerProperties.effectOpacity, 0, 1, 1) * effectLightVisualState.opacity),
    )
  const effectFadeDuration = clampNumberWithFallback(effectLayerProperties.effectFadeDuration, 0, 3, 0.52)
  effectLayerElement.style.setProperty('--hb-effect-fade-duration', effectFadeDuration + 's'),
    effectLayerElement.style.setProperty(
      '--hb-effect-visual-transition-duration',
      Math.max(0.45, effectFadeDuration) + 's',
    )
  const effectImageElement = document.createElement('img')
  return (
    effectAssetOverride
      ? (effectImageElement.dataset.effectSource = effectAssetUrl)
      : (effectImageElement.src = effectAssetUrl),
    (effectImageElement.alt = ''),
    (effectImageElement.draggable = false),
    (effectImageElement.decoding = 'async'),
    (effectImageElement.style.objectFit = 'contain'),
    (effectImageElement.style.mixBlendMode = 'normal'),
    (effectImageElement.style.filter = effectLightVisualState.filter),
    effectAssetOverride &&
      ((effectImageElement.dataset.effectOriginalWidth = String(effectAssetOverride.originalWidth)),
      (effectImageElement.dataset.effectOriginalHeight = String(effectAssetOverride.originalHeight)),
      (effectImageElement.dataset.effectCropX = String(effectAssetOverride.cropX)),
      (effectImageElement.dataset.effectCropY = String(effectAssetOverride.cropY)),
      (effectImageElement.dataset.effectCropWidth = String(effectAssetOverride.width)),
      (effectImageElement.dataset.effectCropHeight = String(effectAssetOverride.height))),
    effectLayerElement.append(effectImageElement),
    effectLayerElement
  )
}

/** 一族的注册入口：拿到 `registerComponent` 后把该族所有类型注册进去。 */
type ComponentFamilyRegister = (registerComponent: (type: any, def: any) => void) => void

/**
 * 组件族 → 动态加载器。键是「族」，值是 `import()`，模块默认导出一个注册函数。
 * 每个族一个 chunk：不用的族不会下载、不会执行。
 */
const componentFamilyLoaders: Record<string, () => Promise<{ default: ComponentFamilyRegister }>> = {
  'presence-sensor': () => import('./presence-sensor'),
  climate: () => import('./climate'),
  camera: () => import('./camera'),
  'vacuum-map': () => import('./vacuum-map'),
  clock: () => import('./clock'),
  weather: () => import('./weather'),
  'line-chart': () => import('./line-chart'),
  'scene-mode': () => import('./scene-mode'),
}

/** 体积极小、几乎每个场景都用的注册（留在同步路径上，避免为几行代码多一次往返）。 */
export function installRegistryComponents(registerComponent: (type: any, def: any) => void) {
  registerImageComponent(registerComponent)
  registerFloorplanAutoDiagramComponent(registerComponent)
  registerPanelFrameComponent(registerComponent)
  registerComponent('event-log-wall', {
    render: renderEventLogWall,
  })
  registerComponent('icon-button', buttonComponentRenderers)
  registerComponent('device-button', buttonComponentRenderers)
  registerComponent('navigation-button', {
    render: navigationComponentRenderer,
  })
  registerComponent('percentage-bar', {
    render: renderPercentageBarControl,
  })
}

const loadedFamilies = new Set<string>()
/** 在途加载 Promise：await 完成前占位，避免并发 boot/setDocument 双载同一族 */
const loadingFamilies = new Map<string, Promise<void>>()

/**
 * 并发加载组件族并注册。
 *
 * - 不传 `families` 时加载全部（编辑器可以插入任意类型，必须全量）；
 * - 传了就只加载这些族（展示端可以按草稿里实际出现的类型裁剪）；
 * - 同一个族只会加载/注册一次。
 *
 * 返回**本次真正新加载**的族：调用方据此判断「要不要补一次渲染」，
 * 已经就绪的重复调用不会带来额外重排。
 */
export async function loadComponentFamilies(
  registerComponent: (type: any, def: any) => void,
  families?: Iterable<string>,
): Promise<string[]> {
  const requested = families ? [...new Set(families)] : Object.keys(componentFamilyLoaders)
  const loadedNow: string[] = []
  await Promise.all(
    requested.map(async (family) => {
      const loader = componentFamilyLoaders[family]
      if (!loader || loadedFamilies.has(family)) return
      let inflight = loadingFamilies.get(family)
      if (!inflight) {
        inflight = (async () => {
          const registerFamily = (await loader()).default
          registerFamily(registerComponent)
          loadedFamilies.add(family)
        })().finally(() => {
          loadingFamilies.delete(family)
        })
        loadingFamilies.set(family, inflight)
        await inflight
        loadedNow.push(family)
        return
      }
      await inflight
    }),
  )
  // 诊断用：族是按需 chunk，光看 network 看不出「下载的是哪一族」（文件名是 shared-*），
  // 所以把实际加载的族打点到 performance 时间线，供性能诊断读取。
  for (const family of loadedNow) markComponentFamily(family)
  return loadedNow
}

function markComponentFamily(family: string) {
  typeof performance === 'undefined' || performance.mark?.(`homeos:component-family:${family}`)
}

export {
  componentFamilyByType,
  componentFamiliesForDocument,
  componentFamiliesForTypes,
} from './component-families'

/** registry 内部共享的低级工具函数：供主文件与各子模块复用。此处不依赖任何模块级可变状态。 */

/** 带 fallback 的夹取：非有限输入先落到 fallback，再夹到区间（口径统一到 app/utils/number）。 */
/**
 * 面板渲染器的**共用绘制原语**：数值收敛、CSS 颜色归一、文字描边、SVG/MDI 图标、
 * 内联折线图与相机视觉状态。
 *
 * 原名 `registry-shared.ts` —— `-shared` 是读不出职责的后缀（「和谁共享？共享什么？」）。
 * 它服务的是 `registry/` 下所有面板渲染器，内容是「画任何一个面板都要用到的东西」，
 * 所以按 `render-primitives` 命名。
 */

export function clampNumberWithFallback(rawNumber: any, lowerBound: any, upperBound: any, fallbackNumber: any) {
  return clampNumberCore(finiteNumberOrCoerced(rawNumber, fallbackNumber), lowerBound, upperBound)
}
export function normalizeCssColor(colorInput: any, fallbackColor: any) {
  const trimmedColor = String(colorInput || '').trim()
  return /^(#[\da-f]{3,8}|rgba?\([\d\s.,%]+\)|hsla?\([\d\s.,%]+\))$/i.test(trimmedColor) ? trimmedColor : fallbackColor
}
export function applyTextOutline(textElement: any, fontWeightInput: any, fontSizeInput: any) {
  const numericWeight = Number(fontWeightInput),
    strokeRatio =
      Number.isFinite(numericWeight) && numericWeight > 1
        ? clampNumberWithFallback((numericWeight - 1) / 899, 0, 1, 0.4)
        : clampNumberWithFallback(numericWeight, 0, 1, 0.4),
    fontSizePixels = Math.max(1, Number(fontSizeInput || 16)),
    strokeWidthPixels = strokeRatio * fontSizePixels * 0.05
  ;(textElement.style.fontWeight = '100'),
    (textElement.style.webkitTextStroke = strokeWidthPixels.toFixed(3) + 'px currentColor'),
    (textElement.style.paintOrder = 'stroke fill')
}
export function resolveMdiIconUrl(iconName: any) {
  const normalizedIconName = String(iconName || '')
    .trim()
    .replace(/^mdi:/, '')
  return /^[a-z0-9-]+$/.test(normalizedIconName) ? '/static/vendor/mdi/7.4.47/svg/' + normalizedIconName + '.svg' : ''
}
export function isActiveStateText(statePayload: any) {
  const stateText = String(statePayload?.state ?? statePayload?.newState?.state ?? '')
    .trim()
    .toLowerCase()
  return ['on', 'open', 'true', 'home'].includes(stateText)
}
export function appendSvgElement(svgParentElement: any, svgTagName: any, svgAttributes: Record<string, any> = {}) {
  const createdSvgElement = document.createElementNS('http://www.w3.org/2000/svg', svgTagName)
  for (const [svgAttributeName, svgAttributeValue] of Object.entries(svgAttributes))
    createdSvgElement.setAttribute(svgAttributeName, String(svgAttributeValue))
  return (svgParentElement.append(createdSvgElement), createdSvgElement)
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
        value: Number(historyPointEntry.value),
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
    }),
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
    for (; historyCursor < dedupedPoints.length && dedupedPoints[historyCursor].timestamp <= sampleTimestamp; )
      (lastPointBeforeWindow = dedupedPoints[historyCursor]), (historyCursor += 1)
    const samplePoint = lastPointBeforeWindow || dedupedPoints[historyCursor] || dedupedPoints[0]
    samplePoint &&
      seriesPoints.push({
        timestamp: sampleTimestamp,
        value: samplePoint.value,
      })
  }
  return seriesPoints
}
export function formatTimestamp(timestampInput: any, hasTimeComponent = true) {
  const dateTimeFormatOptions: Intl.DateTimeFormatOptions = hasTimeComponent
    ? {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }
    : {
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }
  return new Intl.DateTimeFormat('zh-CN', dateTimeFormatOptions).format(new Date(timestampInput)).replace(/\//g, '-')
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
/**
 * 找最接近 timestamp 的点。升序点集走二分（距离相等时同样取更早的那个），
 * 非升序时退回线性扫描保证结果不变。
 */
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
  ;(tooltipElement.className = 'hb-line-chart-tooltip'),
    tooltipMountElement === tooltipHostElement && tooltipElement.classList.add('hb-line-chart-details-tooltip'),
    (tooltipElement.hidden = true)
  const hoverGuideElement = document.createElement('i')
  ;(hoverGuideElement.className = 'hb-line-chart-hover-guide'), (hoverGuideElement.hidden = true)
  const hoverDotElement = document.createElement('i')
  ;(hoverDotElement.className = 'hb-line-chart-hover-dot'),
    (hoverDotElement.hidden = true),
    tooltipHostElement.append(hoverGuideElement, hoverDotElement),
    tooltipMountElement.append(tooltipElement)
  // 悬停重算合并到每帧一次：pointermove 在高刷屏/触控板上可一帧触发多次，
  // 而每次都要读多份 rect（读布局会强制同步布局）并重算 tooltip 位置。
  let hoverFrame: number | null = null,
    pendingHoverEvent: any = null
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
        (pointerRatioX - windowRange.start) / Math.max(0.001, windowRange.end - windowRange.start),
        0,
        1,
        0,
      ),
      pointerTimestamp = seriesRecord.firstTime + windowRatio * (seriesRecord.lastTime - seriesRecord.firstTime),
      nearestPoint = findNearestSeriesPoint(seriesRecord.points, pointerTimestamp),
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
    ;(tooltipElement.textContent =
      formatTimestamp(nearestPoint.timestamp) +
      '  ' +
      formatLineChartValue(nearestPoint.value, valueFormat) +
      valueSuffix),
      (tooltipElement.style.position = isTooltipOnHost || isTooltipOnDialogLayer ? 'absolute' : 'fixed'),
      (tooltipElement.style.left = (isTooltipOnHost ? localOffsetX / horizontalScale : dialogLocalLeft) + 'px'),
      (tooltipElement.style.top = (isTooltipOnHost ? localOffsetY / verticalScale : dialogLocalTop) + 'px'),
      (tooltipElement.style.transformOrigin = '0 0'),
      (tooltipElement.hidden = false)
    const tooltipPixelWidth = tooltipElement.offsetWidth * tooltipScale,
      containerLeftEdge = positionContainerBounds?.left ?? 0,
      containerRightEdge = positionContainerBounds?.right ?? window.innerWidth,
      tooltipTranslateX =
        absoluteLeft - tooltipPixelWidth / 2 < containerLeftEdge
          ? '0'
          : absoluteLeft + tooltipPixelWidth / 2 > containerRightEdge
            ? '-100%'
            : '-50%'
    ;(tooltipElement.style.transform =
      'scale(' +
      tooltipScale / horizontalScale +
      ', ' +
      tooltipScale / verticalScale +
      ') translate(' +
      tooltipTranslateX +
      ', calc(-100% - 9px))'),
      (hoverGuideElement.style.left = guideLeftPercent + '%'),
      (hoverDotElement.style.left = guideLeftPercent + '%'),
      (hoverDotElement.style.top = guideTopPercent + '%'),
      (tooltipElement.hidden = false),
      (hoverGuideElement.hidden = false),
      (hoverDotElement.hidden = false)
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
    ;(tooltipElement.hidden = true), (hoverGuideElement.hidden = true), (hoverDotElement.hidden = true)
  }
  return (
    chartContainer.addEventListener('pointermove', handleChartPointerMove),
    chartContainer.addEventListener('pointerleave', handleChartPointerLeave),
    () => {
      chartContainer.removeEventListener('pointermove', handleChartPointerMove),
        chartContainer.removeEventListener('pointerleave', handleChartPointerLeave),
        tooltipElement.remove()
    }
  )
}

/**
 * 摄像机舞台的视觉状态机。
 *
 * 单一来源：状态写进 `dataset.cameraVisualState`，同时切换 `is-connecting` / `is-ready` /
 * `is-unavailable` / `is-suspended` 与 `aria-busy`，样式全在 `renderer.css` 里（增量补齐）。
 * 扫描线元素（`.hb-camera-preview-scan-line`）缺失时在这里补齐，负责创建的那一份负责移除。
 */
export function createCameraVisualState(
  cameraPreviewStageElement: HTMLElement,
  onVisualStateChange: (visualState: string) => void = () => {},
) {
  let createdScanLineElement: HTMLElement | null = null
  if (!cameraPreviewStageElement.querySelector?.('.hb-camera-preview-scan-line')) {
    createdScanLineElement = document.createElement('i')
    createdScanLineElement.className = 'hb-camera-preview-scan-line'
    createdScanLineElement.setAttribute('aria-hidden', 'true')
    cameraPreviewStageElement.appendChild(createdScanLineElement)
  }
  return {
    setState(visualState: string) {
      cameraPreviewStageElement.dataset.cameraVisualState = visualState
      for (const [visualStateClass, isStateActive] of [
        ['is-connecting', ['connecting', 'reconnecting'].includes(visualState)],
        ['is-ready', visualState === 'ready'],
        ['is-unavailable', visualState === 'unavailable'],
        ['is-suspended', visualState === 'suspended'],
      ] as Array<[string, boolean]>)
        cameraPreviewStageElement.classList?.toggle(visualStateClass, isStateActive)
      cameraPreviewStageElement.setAttribute?.(
        'aria-busy',
        String(['connecting', 'reconnecting'].includes(visualState)),
      )
      onVisualStateChange(visualState)
    },
    dispose() {
      createdScanLineElement?.remove()
      createdScanLineElement = null
    },
  }
}

/* ── 原 types.ts：2D 面板渲染器的共享类型（原从 register-all.ts 抽出）── */

export type RenderPropertyBag = any
export type ComponentControllerHooks = {
  syncFloorplanAutoDiagramState?: () => void
  hbSyncVacuumMap?: () => void
  syncLineChartState?: (...stateArgs: any[]) => any
  cleanupLineChartHover?: () => void
  pushEvent?: (...eventArgs: any[]) => any
}

/* ── 原 content-units.ts：画布单位 → px 的换算 ── */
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

/* ── 原 entity-state-active.ts：实体是否处于「活跃」态 ──
   注意与上面的 isActiveStateText() **不是同一个判定**：
   isActiveStateText 收「状态载荷」，活跃集合是 on/open/true/home；
   本函数收「实体 id + 环境」，活跃集合是 on/true/1/open/opening/active/playing。
   两者口径来自不同调用方，合并成一个会让其中一侧行为改变。 */
export function isEntityStateActive(stateEntityId: any, stateLookupEnvironment: any) {
  if (!stateEntityId) return false
  const entityStateRecord = stateLookupEnvironment?.states?.get?.(String(stateEntityId)),
    entityStateText = String(entityStateRecord?.newState?.state ?? entityStateRecord?.state ?? '').toLowerCase()
  return ['on', 'true', '1', 'open', 'opening', 'active', 'playing'].includes(entityStateText)
}

export function createDoorWindowSensorView(
  sensorComponent: any,
  doorWindowProperties: any,
  sensorState: any,
  sensorRenderEnvironment: any,
) {
  const sensorAccentColor = normalizeCssColor(
      doorWindowProperties.iconOnColor || doorWindowProperties.occupiedColor,
      '#ffffff',
    ),
    isDoorWindowOpen = sensorState.key === 'occupied',
    sensorStateLabel = isDoorWindowOpen
      ? '打开'
      : sensorState.key === 'clear'
        ? '关闭'
        : sensorState.key === 'unavailable'
          ? '离线'
          : '未知',
    doorWindowSensorElement = document.createElement('div')
  ;(doorWindowSensorElement.className = 'hb-door-window-sensor is-' + (isDoorWindowOpen ? 'open' : sensorState.key)),
    (doorWindowSensorElement.dataset.sensorState = isDoorWindowOpen ? 'open' : sensorState.key),
    doorWindowSensorElement.style.setProperty('--hb-door-window-accent', sensorAccentColor),
    doorWindowSensorElement.setAttribute('role', 'img'),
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
  ;(rightPanelElement.className = 'hb-door-window-panel right'),
    leftPanelElement.append(document.createElement('i')),
    rightPanelElement.append(document.createElement('i')),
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
  const waterLeakColor = normalizeCssColor(waterLeakProperties.waterLeakColor, '#42c8ff'),
    isWaterLeakWet = waterLeakState.key === 'occupied',
    waterLeakStateLabel = isWaterLeakWet
      ? '检测到水浸'
      : waterLeakState.key === 'clear'
        ? '正常'
        : waterLeakState.key === 'unavailable'
          ? '离线'
          : '未知',
    waterLeakSensorElement = document.createElement('div')
  ;(waterLeakSensorElement.className = 'hb-water-leak-sensor is-' + (isWaterLeakWet ? 'wet' : waterLeakState.key)),
    (waterLeakSensorElement.dataset.sensorState = isWaterLeakWet ? 'wet' : waterLeakState.key),
    waterLeakSensorElement.style.setProperty('--hb-water-leak-accent', waterLeakColor),
    waterLeakSensorElement.setAttribute('role', 'img'),
    waterLeakSensorElement.setAttribute('aria-label', '水浸传感器：' + waterLeakStateLabel)
  const waterLeakVisualElement = domElement(document, 'div', 'hb-water-leak-visual')
  const puddleElement = domElement(document, 'span', 'hb-water-leak-puddle')
  const ripplesElement = domElement(document, 'span', 'hb-water-leak-ripples')
  for (let rippleIndex = 0; rippleIndex < 3; rippleIndex += 1) ripplesElement.append(document.createElement('i'))
  const svgUrl = 'http://www.w3.org/2000/svg',
    dropletSvgElement = document.createElementNS(svgUrl, 'svg')
  dropletSvgElement.setAttribute('class', 'hb-water-leak-droplet'),
    dropletSvgElement.setAttribute('viewBox', '0 0 48 64'),
    dropletSvgElement.setAttribute('aria-hidden', 'true')
  const dropletBodyPathElement = document.createElementNS(svgUrl, 'path')
  dropletBodyPathElement.setAttribute('class', 'body'),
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
  const smokeColor = normalizeCssColor(smokeProperties.smokeColor, '#ffffff'),
    isSmokeAlert = smokeState.key === 'occupied',
    smokeStateLabel = isSmokeAlert
      ? '检测到烟雾'
      : smokeState.key === 'clear'
        ? '正常'
        : smokeState.key === 'unavailable'
          ? '离线'
          : '未知',
    smokeSensorElement = document.createElement('div')
  ;(smokeSensorElement.className = 'hb-smoke-sensor is-' + (isSmokeAlert ? 'alert' : smokeState.key)),
    (smokeSensorElement.dataset.sensorState = isSmokeAlert ? 'alert' : smokeState.key),
    smokeSensorElement.style.setProperty('--hb-smoke-accent', smokeColor),
    smokeSensorElement.setAttribute('role', 'img'),
    smokeSensorElement.setAttribute('aria-label', '烟雾传感器：' + smokeStateLabel)
  const smokeVisualElement = domElement(document, 'span', 'hb-smoke-visual')
  const smokeGroundElement = domElement(document, 'span', 'hb-smoke-ground')
  const smokeSvgUrl = 'http://www.w3.org/2000/svg',
    smokeWispsSvgElement = document.createElementNS(smokeSvgUrl, 'svg')
  smokeWispsSvgElement.setAttribute('class', 'hb-smoke-wisps'),
    smokeWispsSvgElement.setAttribute('viewBox', '0 0 100 100'),
    smokeWispsSvgElement.setAttribute('aria-hidden', 'true')
  for (const wispPathDefinition of [
    'M27 94C12 76 41 67 27 49C13 32 38 22 30 7',
    'M50 97C34 79 65 69 49 50C35 33 61 21 52 3',
    'M73 93C60 77 86 66 72 48C59 32 83 22 75 8',
  ]) {
    const wispPathElement = document.createElementNS(smokeSvgUrl, 'path')
    wispPathElement.setAttribute('d', wispPathDefinition), smokeWispsSvgElement.append(wispPathElement)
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
  const naturalGasColor = normalizeCssColor(naturalGasProperties.naturalGasColor, '#ffb347'),
    isNaturalGasAlert =
      naturalGasState.key === 'occupied' || naturalGasPresentationLabel(naturalGasState) === '天然气泄漏报警',
    naturalGasStateLabel = naturalGasPresentationLabel(naturalGasState),
    naturalGasSensorElement = document.createElement('div')
  ;(naturalGasSensorElement.className =
    'hb-natural-gas-sensor is-' + (isNaturalGasAlert ? 'alert' : naturalGasState.key)),
    (naturalGasSensorElement.dataset.sensorState = isNaturalGasAlert ? 'alert' : naturalGasState.key),
    naturalGasSensorElement.style.setProperty('--hb-natural-gas-accent', naturalGasColor),
    naturalGasSensorElement.setAttribute('role', 'img'),
    naturalGasSensorElement.setAttribute('aria-label', '天然气传感器：' + naturalGasStateLabel)
  const naturalGasVisualElement = domElement(document, 'span', 'hb-natural-gas-visual')
  const naturalGasHazeElement = domElement(document, 'span', 'hb-natural-gas-haze')
  const naturalGasSvgUrl = 'http://www.w3.org/2000/svg',
    naturalGasSvgElement = document.createElementNS(naturalGasSvgUrl, 'svg')
  naturalGasSvgElement.setAttribute('class', 'hb-natural-gas-currents'),
    naturalGasSvgElement.setAttribute('viewBox', '0 0 120 80'),
    naturalGasSvgElement.setAttribute('aria-hidden', 'true')
  for (const currentPathDefinition of [
    'M3 19C23 5 38 32 58 18C78 4 94 29 117 13',
    'M0 40C20 26 35 53 55 39C76 24 94 54 120 35',
    'M5 62C26 47 42 74 64 58C85 43 101 67 117 54',
  ]) {
    const currentPathElement = document.createElementNS(naturalGasSvgUrl, 'path')
    currentPathElement.setAttribute('d', currentPathDefinition), naturalGasSvgElement.append(currentPathElement)
  }
  return (
    naturalGasVisualElement.append(naturalGasHazeElement, naturalGasSvgElement),
    naturalGasSensorElement.append(naturalGasVisualElement),
    naturalGasSensorElement
  )
}
