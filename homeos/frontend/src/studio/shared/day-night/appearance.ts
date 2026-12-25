/** 日夜外观副本：主外观、备用外观与弹窗主题解析。 */

import { SCENE_STYLES, normalizeSceneStyle, normalizeNaturalPhase } from '@/studio/shared/scene-styles'
import { enabledDayNight, type DayNightPhase } from './schema'

/** 3D 控件换主题时，把当前主题光照写进对应风格槽，其它风格沿用已存配置。 */
export function baseLightingProfilesForThemeChange(properties: any, nextStyle: unknown) {
  const sceneStyle = normalizeSceneStyle(properties?.sceneStyle)
  const lighting = properties?.baseLighting
  const byTheme = properties?.baseLightingByTheme
  if (sceneStyle === normalizeSceneStyle(nextStyle) || !lighting || !Object.keys(lighting).length) return null
  return Object.fromEntries(
    SCENE_STYLES.map(([style]) => [style, byTheme?.[style] ?? (style === sceneStyle ? { ...lighting } : {})]),
  )
}

const POPUP_THEMES = [
  ['default', '默认'],
  ['warm-wood', '暖木'],
  ['natural-wood', '原木'],
] as const

function lightCanvas(color: unknown) {
  if (typeof color !== 'string' || !/^#(?:[a-f\d]{3}|[a-f\d]{6})$/i.test(color)) return null
  const hex = color.length === 4 ? color.slice(1).replace(/./g, '$&$&') : color.slice(1)
  const [r, g, b] = hex.match(/../g)!.map((part) => parseInt(part, 16))
  return 0.299 * r! + 0.587 * g! + 0.114 * b! >= 150
}

function inferredPhase(component: any): DayNightPhase | null {
  const props = component?.properties || {}
  if (component?.type === 'interaction3d')
    return normalizeSceneStyle(props.sceneStyle) === 'default' || props.warmBackgroundTheme === 'warm-dusk'
      ? 'night'
      : 'day'
  if (props.backgroundSource === 'image')
    return props.backgroundTone === 'light' ? 'day' : props.backgroundTone === 'dark' ? 'night' : null
  return props.preset?.endsWith('/warm-sunlight') ? 'day' : 'night'
}

export function appearanceItems(document: any) {
  const items: Array<{ item: any; page: string }> = []
  const walk = (list: any[], page: string) => {
    for (const item of list || []) {
      if (item.type === 'interaction3d' || item.type === 'page-background') items.push({ item, page })
      walk(item.children, page)
    }
  }
  walk(document?.sharedComponents, '共享控件')
  for (const page of document?.pages || []) walk(page.components, page.name)
  return items
}

export function primaryAppearance(
  document: any,
  page: any,
  type = 'interaction3d',
  includeHiddenPages = true,
  predicate: (item: any) => boolean = () => true,
) {
  const shared = new Map((document?.sharedComponents || []).map((item: any) => [item.id, item]))
  const flatten = (list: any[]): any[] =>
    (list || []).flatMap((item) => (item.style?.visible === false ? [] : [item, ...flatten(item.children)]))
  const pick = (list: any[]) =>
    flatten(list)
      .filter((item) => item.type === type && predicate(item))
      .sort(
        (left, right) =>
          +(right.properties?.layoutMode === 'fill') - +(left.properties?.layoutMode === 'fill') ||
          Number(right.position?.width || 0) * Number(right.position?.height || 0) -
            Number(left.position?.width || 0) * Number(left.position?.height || 0),
      )[0]
  const local = [
    ...(page?.components || []),
    ...(page?.sharedComponentIds || []).map((id: string) => shared.get(id)).filter(Boolean),
  ]
  return (
    pick(local) ||
    (includeHiddenPages
      ? pick([
          ...(document?.sharedComponents || []),
          ...(document?.pages || []).flatMap((item: any) => item.components || []),
        ])
      : null)
  )
}

export function inferBasePhase(document: any): DayNightPhase {
  const page = document.pages?.find((item: any) => item.path === document.defaultPagePath) || document.pages?.[0]
  const appearance = primaryAppearance(document, page) || primaryAppearance(document, page, 'page-background')
  const phase = appearance && inferredPhase(appearance)
  return phase || (lightCanvas(document.canvas?.background?.color) ? 'day' : 'night')
}

export function defaultAlternate(component: any, basePhase: DayNightPhase) {
  return component.type === 'interaction3d'
    ? {
        sceneStyle: normalizeSceneStyle(component.properties?.sceneStyle) === 'default' ? 'natural-wood' : 'default',
        materialThemeId: '',
        backgroundTheme: 'grid',
        warmBackgroundTheme: 'warm-sunlight',
      }
    : {
        backgroundSource: 'preset',
        preset: (inferredPhase(component) ?? basePhase) === 'night' ? 'natural-wood/warm-sunlight' : 'default/grid',
      }
}

export function enableDayNight(document: any) {
  document.dayNight = {
    schemaVersion: 1,
    mode: 'sun',
    dayStart: '07:00',
    nightStart: '19:00',
    basePhase: inferBasePhase(document),
    ...document.dayNight,
    enabled: true,
  }
  for (const { item } of appearanceItems(document)) {
    const props = (item.properties ??= {})
    const key = item.type === 'interaction3d' ? 'alternateAppearance' : 'alternateBackground'
    props[key] ??= defaultAlternate(item, document.dayNight.basePhase)
    item.type === 'page-background' &&
      props.backgroundSource === 'image' &&
      (props.backgroundTone ??= document.dayNight.basePhase === 'day' ? 'light' : 'dark')
  }
}

export function effectiveAppearance(component: any, config: any, phase: string | null) {
  if (!component || !enabledDayNight(config) || !phase || phase === config.basePhase) return component
  const props = component.properties || {}
  if (component.type === 'interaction3d' && props.alternateAppearance) {
    const next = props.alternateAppearance
    const sceneStyle = normalizeSceneStyle(next.sceneStyle)
    const lighting = baseLightingProfilesForThemeChange(props, sceneStyle)
    const merged = {
      ...props,
      sceneStyle,
      backgroundTheme: next.backgroundTheme === 'dots' ? 'dots' : 'grid',
      warmBackgroundTheme: normalizeNaturalPhase(next.warmBackgroundTheme),
    }
    lighting && (merged.baseLightingByTheme = lighting)
    next.materialThemeId ? (merged.materialThemeId = next.materialThemeId) : delete merged.materialThemeId
    return { ...component, properties: merged }
  }
  if (component.type === 'page-background' && props.alternateBackground) {
    const { backgroundSource, preset, assetId, backgroundTone } = props.alternateBackground
    return { ...component, properties: { ...props, backgroundSource, preset, assetId, backgroundTone } }
  }
  return component
}

export function appearanceKey(component: any) {
  const props = component.properties || {}
  if (component.type === 'page-background')
    return props.backgroundSource === 'image' ? props.assetId : props.preset || 'default/grid'
  const sceneStyle = normalizeSceneStyle(props.sceneStyle)
  const background =
    sceneStyle === 'default' ? props.backgroundTheme || 'grid' : normalizeNaturalPhase(props.warmBackgroundTheme)
  return [sceneStyle, props.materialThemeId || '', props.backgroundVisible === false ? '' : background].join('|')
}

const PRESETS: Record<string, ['light' | 'dark', string]> = {
  'default/grid': ['dark', '#161a23'],
  'default/dots': ['dark', '#1b2632'],
  'warm-wood/warm-sunlight': ['light', '#dbd8d0'],
  'warm-wood/warm-dusk': ['light', '#b1ada7'],
  'natural-wood/warm-sunlight': ['light', '#f1ede1'],
  'natural-wood/warm-dusk': ['dark', '#405247'],
}

export function backgroundAppearance(component: any) {
  const props = component?.properties || {}
  if (component?.type === 'page-background' && props.backgroundSource === 'image') {
    const light = props.backgroundTone === 'light'
    return {
      polarity: light ? 'light' : 'dark',
      color: light ? '#e5e0d7' : '#283038',
      theme: light ? 'natural-wood' : 'default',
    }
  }
  const sceneStyle = normalizeSceneStyle(props.sceneStyle)
  const preset =
    component?.type === 'page-background'
      ? props.preset
      : sceneStyle === 'default'
        ? 'default/' + (props.backgroundTheme || 'grid')
        : sceneStyle + '/' + normalizeNaturalPhase(props.warmBackgroundTheme)
  const [polarity, color] = Object.hasOwn(PRESETS, preset) ? PRESETS[preset]! : PRESETS['default/grid']!
  return { polarity, color, theme: polarity === 'dark' ? 'default' : String(preset).split('/')[0] }
}

export function paintedAppearance(component: any, config: any, phase: string | null, painted?: Map<string, any>) {
  if (component?.type === 'page-background' && painted?.has(component.id)) return painted.get(component.id)
  const next = effectiveAppearance(component, config, phase)
  return next !== component && appearanceKey(component) === appearanceKey(next) ? component : next
}

export function effectivePopupTheme(document: any, page: any, phase: string | null, painted?: Map<string, any>) {
  if (POPUP_THEMES.some(([id]) => id === document?.popupTheme)) return document.popupTheme
  const appearance =
    primaryAppearance(document, page, 'interaction3d', false) ||
    primaryAppearance(document, page, 'page-background', false, (item) => item.properties?.opacity !== 0)
  if (appearance) return backgroundAppearance(paintedAppearance(appearance, document?.dayNight, phase, painted)).theme
  const background = document?.canvas?.background
  const light = background?.type === 'color' ? lightCanvas(background.color) : null
  return light !== null
    ? light
      ? 'natural-wood'
      : 'default'
    : enabledDayNight(document?.dayNight)
      ? 'default'
      : backgroundAppearance(primaryAppearance(document, page)).theme
}

export function dashboardColor(document: any, page: any, phase: string | null, painted?: Map<string, any>) {
  const color = document.canvas?.background?.type === 'color' ? document.canvas.background.color || '#0b1116' : ''
  if (!phase || (phase === document.dayNight?.basePhase && !painted?.size)) return color
  const appearance =
    primaryAppearance(document, page, 'page-background', false) ||
    primaryAppearance(document, page, 'interaction3d', false)
  if (!appearance) return color
  const paintedItem = paintedAppearance(appearance, document.dayNight, phase, painted)
  return appearance === paintedItem ||
    appearance.properties?.layoutMode !== 'fill' ||
    appearance.properties?.backgroundVisible === false ||
    appearance.properties?.opacity === 0 ||
    backgroundAppearance(appearance).polarity === backgroundAppearance(paintedItem).polarity
    ? color
    : backgroundAppearance(paintedItem).polarity === 'light'
      ? '#f4efe4'
      : '#10151a'
}
