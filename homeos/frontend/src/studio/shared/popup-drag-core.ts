/** 弹窗直接拖动的共享核心：可起拖区域判定、百分比换算与夹取。 */

/** 弹窗内不可起拖的交互控件（两套弹窗共用；差异项通过附加选择器传入）。 */
export const POPUP_DRAG_BLOCKED_SELECTOR = [
  'button',
  'input',
  'select',
  'textarea',
  'a',
  'label',
  'canvas',
  'video',
  'audio',
  'details',
  'summary',
  '[contenteditable="true"]',
  '[role="button"]',
  '[role="slider"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="tab"]',
  '[role="combobox"]',
  '[role="listbox"]',
  '[role="option"]',
  '[role="menu"]',
  '[role="menuitem"]',
  '[role="menuitemradio"]',
  '[role="menuitemcheckbox"]',
  '[role="textbox"]',
  '[role="spinbutton"]',
  '[data-no-popup-drag]',
  '.i3d-light-controls',
  '.i3d-popup-extras',
].join(', ')

export const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value))
export const clampPercent = (value: number) => clamp(Math.round(value), 0, 100)

export interface PopupLayoutMetricsLike {
  width: number
  height: number
  margin: number
  scaledWidth: number
  scaledHeight: number
}

/** 由弹窗左上角逻辑坐标反算 `x / y` 百分比（与 `popupPlacement` 的映射互逆）。 */
export function popupPercentFromLayout(metrics: PopupLayoutMetricsLike, left: number, top: number) {
  const availableWidth = Math.max(0, metrics.width - metrics.margin * 2 - metrics.scaledWidth)
  const availableHeight = Math.max(0, metrics.height - metrics.margin * 2 - metrics.scaledHeight)
  return {
    x: availableWidth > 0 ? clampPercent(((left - metrics.margin) / availableWidth) * 100) : 0,
    y: availableHeight > 0 ? clampPercent(((top - metrics.margin) / availableHeight) * 100) : 0,
  }
}

export function popupDragTargetAllowed(
  target: EventTarget | null,
  blockedSelector = POPUP_DRAG_BLOCKED_SELECTOR,
): boolean {
  if (!(target instanceof Element)) return false
  return !target.closest(blockedSelector)
}
