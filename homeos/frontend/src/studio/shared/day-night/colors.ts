/** 桌面控件随背景明暗自适应配色。正文对比度 4.5，图形 3.0。 */

import { percentageBarSeries } from '@/studio/shared/percentage-bar-model'
import { enabledDayNight } from './schema'
import { backgroundAppearance, effectiveAppearance, paintedAppearance } from './appearance'
import { componentHostZIndex } from '@/studio/renderer/geometry/effect-geometry'

const MUTED = { mainColor: '#c7c8cb', secondaryColor: '#75777d' }
const LIGHT_NAV = {
  mainColor: '#e9edf0',
  secondaryColor: '#e9edf0',
  iconColor: '#e9edf0',
  frameColor: '#d9e0e6',
  glowColor: '#f2f6fa',
}

const ADAPTABLE: Record<string, Record<string, string>> = {
  time: { color: '#248eb2' },
  date: { primaryColor: '#8d9296', lunarColor: '#7f878c' },
  weather: { temperatureColor: '#aeb3b7', secondaryColor: '#8d9296' },
  'title-button': {
    mainColor: '#b9bbc0',
    secondaryColor: '#70737b',
    iconColor: '#b9bbc0',
    markerColor: '#f2a20d',
    frameColor: '#60636a',
  },
  'light-statistics': {
    iconColor: '#8b9298',
    iconActiveColor: '#f2a20d',
    titleColor: '#b9bbc0',
    countColor: '#b9bbc0',
    countActiveColor: '#f2a20d',
  },
  'panel-frame': {
    edgeColor: '#d4d4d4',
    glowColor: '#ffffff',
    mainColor: '#ffffff',
    secondaryColor: '#ffffff',
  },
  'icon-button': {
    ...MUTED,
    iconColor: '#d7d8da',
    frameColor: '#ffffff',
    softLightColor: '#ffffff',
    glowColor: '#ffffff',
  },
  'device-button': { ...MUTED, iconColor: '#d7d8da', iconOnColor: '#379bff', badgeColor: '#5b5e66' },
  'icon-button-effect': {
    frameColor: '#dcebf2',
    glowColor: '#43c8f0',
    buttonOnColor: '#1f91b8',
    buttonOffColor: '#17242d',
  },
  'presence-sensor': {
    occupiedColor: '#ffffff',
    clearColor: '#758189',
    waterLeakColor: '#42c8ff',
    smokeColor: '#ffffff',
    naturalGasColor: '#ffb347',
  },
  'air-conditioner': {
    ...MUTED,
    badgeColor: '#5b5e66',
    iconOnColor: '#73c8ff',
    iconOffColor: '#9aa5ad',
    airflowOtherColor: '#ffffff',
    airflowCoolColor: '#73c8ff',
    airflowHeatColor: '#ff8a65',
  },
  'navigation-button': LIGHT_NAV,
  'scene-mode': LIGHT_NAV,
  'line-chart': { valueColor: '#dce1e5' },
  'percentage-bar': { valueColor: '#dce1e5', labelColor: '#94a5b3', color: '#f2a20d' },
  'flow-line': { color: '#42d9ef', headColor: '#efffff', baseColor: '#42d9ef' },
}

export function adaptable(component: any) {
  return Boolean(
    component &&
      Object.hasOwn(ADAPTABLE, component.type) &&
      !(component.type === 'icon-button-effect' && component.properties?.effectAssetId),
  )
}

/** 选中控件（含组合内子控件）里会随日夜自动变色的目标。 */
export function colorTargets(components: any[]) {
  const targets = new Set<any>()
  const walk = (item: any) => {
    if (item?.type === 'group') item.children?.forEach(walk)
    else if (adaptable(item)) targets.add(item)
  }
  for (const item of components || []) walk(item)
  return [...targets]
}

const clampByte = (value: number) => Math.max(0, Math.min(255, Math.round(value)))
const toHex = (rgb: number[]) => '#' + rgb.map((channel) => clampByte(channel).toString(16).padStart(2, '0')).join('')
const mixRgb = (from: number[], to: number[], ratio: number) =>
  from.map((channel, index) => clampByte(channel + (to[index]! - channel) * ratio))

function parseColor(value: unknown): number[] | null {
  const text = String(value || '').trim()
  if (/^#([\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(text)) {
    const hex = (text.length < 6 ? text.slice(1).replace(/./g, '$&$&') : text.slice(1)).slice(0, 6)
    return hex.match(/../g)!.map((part) => parseInt(part, 16))
  }
  const match = text.match(/^(rgb|hsl)a?\(([\d\s.,%]+)\)$/i)
  if (!match) return null
  const parts = match[2]!.split(',').map((part) => part.trim())
  if (parts.length < 3 || !parts.every((part) => Number.isFinite(parseFloat(part)))) return null
  if (match[1]!.toLowerCase() === 'rgb')
    return parts.slice(0, 3).map((part) => clampByte(parseFloat(part) * (part.endsWith('%') ? 2.55 : 1)))
  const [hue, saturation, lightness] = parts.map(parseFloat)
  const chroma = (saturation! / 100) * Math.min(lightness!, 100 - lightness!)
  return [0, 8, 4].map((offset) => {
    const k = (offset + hue! / 30) % 12
    return clampByte(2.55 * (lightness! - chroma * Math.max(-1, Math.min(k - 3, 9 - k, 1))))
  })
}

function relativeLuminance(rgb: number[]) {
  const [r, g, b] = rgb
    .map((channel) => channel / 255)
    .map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

const contrastOf = (left: number, right: number) => (Math.max(left, right) + 0.05) / (Math.min(left, right) + 0.05)

export const contrastRatio = (foreground: unknown, background: unknown) => {
  const fg = parseColor(foreground)
  const bg = parseColor(background)
  if (!fg || !bg) return 1
  return contrastOf(relativeLuminance(fg), relativeLuminance(bg))
}

export function contrastColor(color: unknown, surface: unknown, target = 3, preferDark?: boolean) {
  if (!surface) return String(color || '')
  const rgb = parseColor(color)
  const surfaceRgb = parseColor(surface)
  if (!rgb || !surfaceRgb) return String(color || '')
  const surfaceLum = relativeLuminance(surfaceRgb)
  if (contrastOf(relativeLuminance(rgb), surfaceLum) >= target) return toHex(rgb)
  const toward = (preferDark ?? surfaceLum > 0.179) ? [0, 0, 0] : [255, 255, 255]
  let low = 0
  let high = 1
  for (let step = 0; step < 10; step += 1) {
    const mid = (low + high) / 2
    contrastOf(relativeLuminance(mixRgb(rgb, toward, mid)), surfaceLum) >= target ? (high = mid) : (low = mid)
  }
  return toHex(mixRgb(rgb, toward, high))
}

function adaptAgainstSurface(color: string, surface: string, target: number) {
  const rgb = parseColor(color)
  const surfaceRgb = parseColor(surface)
  if (
    rgb &&
    surfaceRgb &&
    Math.max(...rgb) - Math.min(...rgb) < 32 &&
    relativeLuminance(rgb) > 0.179 === relativeLuminance(surfaceRgb) > 0.179
  ) {
    const shift = 255 - Math.max(...rgb) - Math.min(...rgb)
    color = toHex(rgb.map((channel) => channel + shift * 0.9))
  }
  return contrastColor(color, surface, target)
}

function separatePair(props: Record<string, any>, leftKey: string, rightKey: string, surface: string, target: number) {
  if (contrastRatio(props[leftKey], props[rightKey]) >= 1.5) return
  const lightSurface = relativeLuminance(parseColor(surface) || [0, 0, 0]) > 0.179
  const fallback = lightSurface ? '#000000' : '#ffffff'
  contrastRatio(props[leftKey], fallback) < 1.5 &&
    (props[leftKey] = contrastColor(
      toHex(
        mixRgb(
          parseColor(props[leftKey]) || [0, 0, 0],
          parseColor(lightSurface ? '#ffffff' : '#000000') || [255, 255, 255],
          0.8,
        ),
      ),
      surface,
      target,
    ))
  props[rightKey] = contrastColor(props[rightKey], props[leftKey], 1.5, lightSurface)
  contrastRatio(props[rightKey], surface) < target && (props[rightKey] = fallback)
}

function raiseOpacity(props: Record<string, any>, key: string, color: string, surface: string, target: number) {
  let opacity = Number(props[key] ?? 1)
  if (opacity <= 0 || opacity >= 1) return
  const surfaceRgb = parseColor(surface)
  const colorRgb = parseColor(color)
  if (!surfaceRgb || !colorRgb) return
  while (
    opacity < 1 &&
    contrastOf(relativeLuminance(mixRgb(surfaceRgb, colorRgb, opacity)), relativeLuminance(surfaceRgb)) < target
  )
    opacity = Math.min(1, opacity + 0.02)
  props[key] = opacity
}

function boxOf(component: any, parent: any, canvas: any) {
  const position = component.position || {}
  const fill = !parent && component.properties?.layoutMode === 'fill'
  const width = (fill ? canvas.width : position.width) || 100
  const height = (fill ? canvas.height : position.height) || 100
  const scale = fill ? 1 : Math.max(0.01, Math.min(5, component.style?.scale || 1))
  const rotation = ((fill ? 0 : position.rotation || 0) * Math.PI) / 180
  let x = (fill ? 0 : position.x || 0) + width / 2
  let y = (fill ? 0 : position.y || 0) + height / 2
  if (parent) {
    const localX = x - parent.width / 2
    const localY = y - parent.height / 2
    x = parent.x + parent.scale * (localX * parent.cos - localY * parent.sin)
    y = parent.y + parent.scale * (localX * parent.sin + localY * parent.cos)
  }
  const totalRotation = rotation + (parent?.rotation || 0)
  return {
    x,
    y,
    width,
    height,
    rotation: totalRotation,
    scale: scale * (parent?.scale || 1),
    cos: Math.cos(totalRotation),
    sin: Math.sin(totalRotation),
  }
}

function containsCenter(box: any, child: any) {
  const dx = child.x - box.x
  const dy = child.y - box.y
  return (
    Math.abs(dx * box.cos + dy * box.sin) <= (box.width * box.scale) / 2 &&
    Math.abs(dy * box.cos - dx * box.sin) <= (box.height * box.scale) / 2
  )
}

export function desktopBackgrounds(document: any, page: any, phase: string | null, painted?: Map<string, any>) {
  const surfaces = new Map<string, string>()
  if (
    !enabledDayNight(document?.dayNight) ||
    !page ||
    !phase ||
    (phase === document.dayNight.basePhase && !painted?.size)
  )
    return surfaces
  const backgrounds: Array<{ box: any; color: string | null }> = []
  const shared = new Map((document.sharedComponents || []).map((item: any) => [item.id, item]))
  const wrap = (item: any, sharedLayer: boolean, pageLayer: boolean) => ({
    item,
    z: componentHostZIndex(item, Number(item.position?.zIndex ?? 1) + (sharedLayer ? 1e5 : 0), pageLayer, sharedLayer),
  })
  const walk = (entries: any[], parent: any) => {
    for (const { item } of entries.sort((left, right) => left.z - right.z)) {
      if (item.style?.visible === false) continue
      const box = boxOf(item, parent, document.canvas || {})
      if (
        item.type === 'page-background'
          ? Number(item.properties?.opacity ?? 1) > 0
          : item.type === 'interaction3d' && item.properties?.backgroundVisible !== false
      ) {
        const before = backgroundAppearance(item)
        const after = backgroundAppearance(paintedAppearance(item, document.dayNight, phase, painted))
        backgrounds.push({ box, color: before.polarity === after.polarity ? null : after.color })
      } else if (adaptable(item) && item.style?.dayNightLockOriginal !== true) {
        const host = backgrounds.findLast((entry) => containsCenter(entry.box, box))
        host?.color && surfaces.set(item.id, host.color)
      }
      item.children?.length &&
        walk(
          item.children.map((child: any) => wrap(child, false, false)),
          box,
        )
    }
  }
  walk(
    [
      ...(page.components || []).map((item: any) => wrap(item, false, true)),
      ...(page.sharedComponentIds || [])
        .map((id: string) => shared.get(id))
        .filter(Boolean)
        .map((item: any) => wrap(item, true, true)),
    ],
    null,
  )
  return surfaces
}

export const desktopSurface = Symbol.for('homeos.desktop-surface')

export function desktopColors(component: any, surface?: string | null) {
  if (!surface || !adaptable(component) || component.style?.dayNightLockOriginal === true) return component
  const type = component.type
  const source = component.properties || {}
  const props = { ...source }
  if (type === 'device-button' || type === 'icon-button')
    for (const key of ['main', 'secondary', 'icon'])
      props[key + 'Color'] ||= source[key + 'OffColor'] || source[key + 'OnColor']
  if (type === 'presence-sensor') {
    props.occupiedColor = source.iconOnColor || source.occupiedColor
    props.clearColor = source.iconColor || source.clearColor
  }
  for (const [key, fallback] of Object.entries(ADAPTABLE[type] || {})) {
    const largeTime = type === 'time' && (props.fontSize ?? 89) >= 24
    const textLike = /^(main|secondary|primary|lunar|temperature|title|count|label|value)/.test(key) || type === 'time'
    props[key] = adaptAgainstSurface(
      parseColor(props[key]) ? props[key] : fallback,
      surface,
      textLike && !largeTime ? 4.5 : 3,
    )
  }
  if (type === 'icon-button') {
    props.onFillColor = contrastColor(parseColor(source.onFillColor) ? source.onFillColor : '#dfb64f', surface, 1.6)
    const fillRgb = parseColor(props.onFillColor) || [223, 182, 79]
    const fillStrength = props.onFillVisible === false ? 0 : Number(props.onFillStrength ?? 1)
    const onSurface = toHex(mixRgb(parseColor(surface) || [0, 0, 0], fillRgb, fillStrength))
    for (const key of ['icon', 'main', 'secondary']) {
      const colorKey = key + 'Color'
      const target = key === 'icon' ? 3 : 4.5
      props[key + 'OffColor'] = props[colorKey]
      props[key + 'OnColor'] = adaptAgainstSurface(
        parseColor(source[key + 'OnColor']) ? source[key + 'OnColor'] : props[colorKey],
        onSurface,
        target,
      )
      contrastRatio(onSurface, surface) < 1.5 &&
        (separatePair(props, key + 'OffColor', key + 'OnColor', surface, target),
        (props[key + 'OnColor'] = contrastColor(props[key + 'OnColor'], onSurface, target)))
      raiseOpacity(props, key + 'OffOpacity', props[key + 'OffColor'], surface, target)
      raiseOpacity(props, key + 'OnOpacity', props[key + 'OnColor'], onSurface, target)
    }
  }
  if (type === 'device-button' || type === 'air-conditioner') {
    const offKey = type === 'device-button' ? 'iconColor' : 'iconOffColor'
    props.badgeColor = toHex(
      mixRgb(parseColor(surface) || [0, 0, 0], parseColor(props.badgeColor) || [91, 94, 102], 0.22),
    )
    const badgeSurface = toHex(
      mixRgb(
        parseColor(surface) || [0, 0, 0],
        parseColor(props.badgeColor) || [91, 94, 102],
        props.badgeOpacity ?? 0.58,
      ),
    )
    for (const key of [offKey, 'iconOnColor']) props[key] = contrastColor(props[key], badgeSurface)
    separatePair(props, offKey, 'iconOnColor', badgeSurface, 3)
  }
  type === 'light-statistics' &&
    (separatePair(props, 'iconColor', 'iconActiveColor', surface, 3),
    separatePair(props, 'countColor', 'countActiveColor', surface, 4.5))
  type === 'presence-sensor' &&
    (separatePair(props, 'clearColor', 'occupiedColor', surface, 3),
    (props.iconOnColor = props.occupiedColor),
    (props.iconColor = props.clearColor))
  if (type === 'icon-button-effect') {
    separatePair(props, 'buttonOffColor', 'buttonOnColor', surface, 3)
    for (const side of ['Off', 'On']) {
      const buttonSurface = toHex(
        mixRgb(
          parseColor(surface) || [0, 0, 0],
          parseColor(props['button' + side + 'Color']) || [0, 0, 0],
          props.buttonOpacity ?? 0.92,
        ),
      )
      props['icon' + side + 'Color'] = adaptAgainstSurface(
        parseColor(source['icon' + side + 'Color']) ? source['icon' + side + 'Color'] : '#ffffff',
        buttonSurface,
        3,
      )
    }
  }
  if (['date', 'weather', 'time'].includes(type))
    for (const key of Object.keys(ADAPTABLE[type] || {}))
      raiseOpacity(props, 'opacity', props[key], surface, type === 'time' && (props.fontSize ?? 89) >= 24 ? 3 : 4.5)
  if (type === 'panel-frame') {
    props.mainOpacity ??= 0.72
    props.secondaryOpacity ??= 0.36
    for (const key of ['main', 'secondary']) raiseOpacity(props, key + 'Opacity', props[key + 'Color'], surface, 4.5)
  }
  if (type === 'navigation-button' || type === 'scene-mode') {
    props.glowColor = toHex(
      mixRgb(parseColor(surface) || [0, 0, 0], parseColor(props.glowColor) || [242, 246, 250], 0.2),
    )
    for (const side of ['Idle', 'Active']) {
      const textKey = 'text' + side + 'Opacity'
      const iconKey = 'icon' + side + 'Opacity'
      props[textKey] ??= props[side.toLowerCase() + 'Opacity'] ?? (side === 'Idle' ? 0.3 : 0.96)
      props[iconKey] ??= props[side.toLowerCase() + 'Opacity'] ?? (side === 'Idle' ? 0.3 : 0.96)
      raiseOpacity(props, textKey, props.mainColor, surface, 4.5)
      raiseOpacity(props, textKey, props.secondaryColor, surface, 4.5)
      raiseOpacity(props, iconKey, props.iconColor, surface, 3)
    }
  }
  type === 'percentage-bar' &&
    (props.series = percentageBarSeries(component).map((series: any) => ({
      ...series,
      color: contrastColor(series.color || props.color, surface),
    })))
  return { ...component, properties: props, [desktopSurface]: surface }
}

export { effectiveAppearance }
