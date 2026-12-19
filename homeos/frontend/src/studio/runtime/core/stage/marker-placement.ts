const legacyPlacement =
  typeof location !== 'undefined' && new URLSearchParams(location.search).get('marker-position') === 'legacy'

interface PlacedMarkerState {
  x: number
  y: number
  anchorBottom: boolean
}

const placedAt = new WeakMap<HTMLElement, PlacedMarkerState>()

export function placeMarker(element: HTMLElement, x: number, y: number): void {
  // 底部锚定的卡片（告警卡 / 温湿度卡）与普通圆形标记使用不同的 Y 锚点。
  const anchorBottom =
    element.classList.contains('is-alarm-card') || element.classList.contains('is-temperature-humidity')
  const cached = placedAt.get(element)
  // 亚像素阈值：相机缓慢移动时 <0.25px 的变化不重写 transform，减少样式重算。
  if (cached && cached.anchorBottom === anchorBottom && Math.abs(cached.x - x) < 0.25 && Math.abs(cached.y - y) < 0.25)
    return
  placedAt.set(element, { x, y, anchorBottom })
  const roundedX = Math.round(x * 100) / 100
  const roundedY = Math.round(y * 100) / 100
  if (legacyPlacement) {
    element.style.left = roundedX + 'px'
    element.style.top = roundedY + 'px'
    return
  }
  // 直接写 transform（样式属性不经过 CSS 自定义属性中转），避免改写变量引发子树样式重算。
  element.style.transform =
    'translate3d(' + roundedX + 'px,' + roundedY + 'px,0) translate(-50%,' + (anchorBottom ? '-100%' : '-50%') + ')'
}
