import type { RenderPropertyBag } from './contracts'
import {
  iconButtonEffectLightVisualAwaiting,
  iconButtonEffectLightVisualState,
  isClimatePoweredOn,
  isCoverAuthoredActive,
  resolveAirflowMotionKind,
} from './cover-climate-state'
import {
  appendSvgElement,
  clampNumberWithFallback,
  createCameraVisualState,
  normalizeCssColor,
} from './render-primitives'
export { appendSvgElement, clampNumberWithFallback, createCameraVisualState, normalizeCssColor }
import { domElement } from '@/studio/shared/util/dom'
import { effectVariantByAssetId, resolveAssetSource } from '@/kernel/assets/asset-state'
import { registerImageComponent } from './image'
import { registerFloorplanAutoDiagramComponent } from './floorplan-auto-diagram'
import { registerPanelFrameComponent } from './panel-frame'
import { renderEventLogWall } from './event-log-wall'
import { buttonComponentRenderers } from './button-renderers'
import {
  navigationComponentRenderer,
  navigationButtonStaticSignature,
  patchNavigationButtonComponent,
} from './navigation-button'
import { renderPercentageBarControl } from './percentage-bar'

/** 除湿 / 送风没有独立的颜色配置项（两者共用 `airflowOtherColor`）。各定一套语义色，再按档位微调丝缕速度，避免两档画出同一团白雾。 */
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
  effectLayerElement.className =
    'hb-icon-button-effect-layer' +
    (isEffectAuthoredActive ? ' active' : '') +
    (isEffectAwaitingLight ? ' awaiting-light-visual' : '')
  effectLayerElement.style.setProperty(
    '--hb-effect-image-opacity',
    String(clampNumberWithFallback(effectLayerProperties.effectOpacity, 0, 1, 1) * effectLightVisualState.opacity),
  )
  const effectFadeDuration = clampNumberWithFallback(effectLayerProperties.effectFadeDuration, 0, 3, 0.52)
  effectLayerElement.style.setProperty('--hb-effect-fade-duration', effectFadeDuration + 's')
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

/** 组件族 → 动态加载器。 */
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
    staticSignature: navigationButtonStaticSignature,
    patch: patchNavigationButtonComponent,
  })
  registerComponent('percentage-bar', {
    render: renderPercentageBarControl,
  })
}

const loadedFamilies = new Set<string>()
/** 在途加载 Promise：await 完成前占位，避免并发 boot/setDocument 双载同一族 */
const loadingFamilies = new Map<string, Promise<void>>()

/** 并发加载组件族并注册。不传 `families` 时加载全部（编辑器可以插入任意类型，必须全量）； */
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
  // 诊断用：族是按需 chunk，光看 network 看不出「下载的是哪一族」（文件名是 shared-*），所以把实际加载的族打点到 performance 时间线，供性能诊断读取。
  for (const family of loadedNow) markComponentFamily(family)
  return loadedNow
}

/**
 * 空闲分片预取组件族：每次 idle 只加载一个尚未加载 / 在途的族，避免编辑器启动时把 8 个族
 * 同时拉起来争抢首屏带宽与主线程。返回幂等取消句柄。
 */
export function prefetchComponentFamiliesIdle(
  registerComponent: (type: any, def: any) => void,
  families?: Iterable<string>,
  onDone?: () => void,
): () => void {
  const queue = families ? [...new Set(families)] : Object.keys(componentFamilyLoaders)
  let cancelled = false
  let finished = false
  let idleId: number | null = null
  let timeoutId: ReturnType<typeof setTimeout> | null = null

  const finish = () => {
    if (finished) return
    finished = true
    onDone?.()
  }
  const schedule = () => {
    if (cancelled || finished) return
    const nextFamily = queue.find((family) => {
      const loader = componentFamilyLoaders[family]
      return !!loader && !loadedFamilies.has(family) && !loadingFamilies.has(family)
    })
    if (!nextFamily) {
      finish()
      return
    }
    const run = () => {
      idleId = null
      timeoutId = null
      if (cancelled) return
      if (typeof document !== 'undefined' && document.hidden) {
        timeoutId = setTimeout(run, 1500)
        return
      }
      const queueIndex = queue.indexOf(nextFamily)
      if (queueIndex !== -1) queue.splice(queueIndex, 1)
      void loadComponentFamilies(registerComponent, [nextFamily])
        .catch(() => {})
        .then(() => {
          if (!cancelled) schedule()
        })
    }
    if (typeof requestIdleCallback === 'function') {
      idleId = requestIdleCallback(run, { timeout: 2500 })
    } else {
      timeoutId = setTimeout(run, 600)
    }
  }
  schedule()
  return () => {
    if (cancelled) return
    cancelled = true
    if (idleId != null && typeof cancelIdleCallback === 'function') cancelIdleCallback(idleId)
    if (timeoutId != null) clearTimeout(timeoutId)
    idleId = null
    timeoutId = null
  }
}

function markComponentFamily(family: string) {
  typeof performance === 'undefined' || performance.mark?.(`homeos:component-family:${family}`)
}

export {
  componentFamilyByType,
  componentFamiliesForDocument,
  componentFamiliesForTypes,
} from './component-families'
