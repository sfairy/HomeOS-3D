/** 舞台标记的 DOM 差分缓存：避免每次状态同步重复写入同值样式 / class / 属性。 */
interface MarkerDomCache {
  styles: Map<string, string>
  classes: Map<string, boolean>
  attrs: Map<string, string | null>
  tempMeasureKey: string
  tempMeasureHeight: number
  vacuumMeasureKey: string
  vacuumMeasureHeight: number
  vacuumMeasureWidth: number
  securityMeasureKey: string
  securityMeasureWidth: number
  securityMeasureHeight: number
}
const markerDomCaches = new WeakMap<HTMLElement, MarkerDomCache>()
export function markerDomCache(element: HTMLElement): MarkerDomCache {
  let cache = markerDomCaches.get(element)
  if (!cache) {
    cache = {
      styles: new Map(),
      classes: new Map(),
      attrs: new Map(),
      tempMeasureKey: '',
      tempMeasureHeight: 0,
      vacuumMeasureKey: '',
      vacuumMeasureHeight: 0,
      vacuumMeasureWidth: 0,
      securityMeasureKey: '',
      securityMeasureWidth: 0,
      securityMeasureHeight: 0,
    }
    markerDomCaches.set(element, cache)
  }
  return cache
}
export function setMarkerStyle(element: HTMLElement, property: string, value: string) {
  const cache = markerDomCache(element)
  if (cache.styles.get(property) === value) return
  cache.styles.set(property, value)
  if (property.startsWith('--')) element.style.setProperty(property, value)
  else (element.style as unknown as Record<string, string>)[property] = value
}
export function toggleMarkerClass(element: HTMLElement, className: string, active: boolean) {
  const normalized = !!active,
    cache = markerDomCache(element)
  if (cache.classes.get(className) === normalized) return
  cache.classes.set(className, normalized)
  element.classList.toggle(className, normalized)
}
export function setMarkerAttr(element: HTMLElement, name: string, value: string | null) {
  const cache = markerDomCache(element)
  if (cache.attrs.get(name) === value) return
  cache.attrs.set(name, value)
  if (value === null) element.removeAttribute(name)
  else element.setAttribute(name, value)
}
