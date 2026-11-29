const legacyPlacement =
  typeof location !== 'undefined' && new URLSearchParams(location.search).get('marker-position') === 'legacy'
const placedAt = new WeakMap<HTMLElement, string>()

export function placeMarker(element: HTMLElement, x: number, y: number): void {
  const left = x + 'px'
  const top = y + 'px'
  const key = left + ',' + top
  if (placedAt.get(element) === key) return
  placedAt.set(element, key)
  if (legacyPlacement) {
    element.style.left = left
    element.style.top = top
    return
  }
  if (element.style.left !== '0px') element.style.left = element.style.top = '0px'
  element.style.setProperty('--i3d-mx', left)
  element.style.setProperty('--i3d-my', top)
}
