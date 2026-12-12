/** 弹窗定位共享工具。 */

import { currentScale, activeDesignWidth, activeDesignHeight } from '@/kernel/ui/use-scaling'
import {
  getTeleportShellRect,
  getTeleportLiveScale,
  shouldUseTeleportCanvasCoords,
} from '@/kernel/ui/popup/position-dropdown'
import type { PopupPlacementBounds } from '@/kernel/ui/popup-placement'

/**
 * 读取弹窗定位坐标系里的可用尺寸。
 *
 * 关键区分（曾经这里两种坐标系混用，产出过 P1）：
 * - **画布坐标系**（缩放开启，或 teleport 祖先带了包含块属性）：`#teleport-target` 被
 *   `transform` / `contain` 收成固定包含块，锚点矩形已由 `viewportRectToPopupCoords`
 *   换算到画布单位，所以边界要用「壳层尺寸 / 缩放比」；
 * - **视口坐标系**（流式模式）：`fixed` 的包含块就是视口，锚点矩形是视口坐标，
 *   边界必须是 `window.innerWidth/Height`。
 *
 * 旧实现无条件返回 `#teleport-target` 的尺寸：流式模式下壳层有 `max-width`（默认 ≤1680），
 * 于是一旦窗口更宽，夹取上界就变成壳宽，锚点却还在视口右半边 —— 弹窗被拽到左侧、
 * 箭头指向空白。
 */
export function getTeleportContainerSize() {
  const tel = typeof document !== 'undefined' ? document.getElementById('teleport-target') : null
  if (tel && shouldUseTeleportCanvasCoords(tel)) {
    const s = getTeleportLiveScale(tel)
    const cr = tel.getBoundingClientRect()
    if (cr.width > 0 && cr.height > 0) return { cw: cr.width / s, ch: cr.height / s }
  }
  if (tel && typeof window !== 'undefined') return { cw: window.innerWidth, ch: window.innerHeight }
  const s = currentScale.value || 1
  if (s !== 1) {
    return { cw: activeDesignWidth.value, ch: activeDesignHeight.value }
  }
  return {
    cw: typeof window !== 'undefined' ? window.innerWidth : 1920,
    ch: typeof window !== 'undefined' ? window.innerHeight : 1080,
  }
}

/** 视口矩形 → 弹窗 fixed 坐标系 */
function viewportRectToPopupCoords(rect: DOMRectReadOnly) {
  const tel = typeof document !== 'undefined' ? document.getElementById('teleport-target') : null
  if (shouldUseTeleportCanvasCoords(tel)) {
    const cr = getTeleportShellRect(tel)
    if (cr) {
      const s = getTeleportLiveScale(tel)
      return {
        left: (rect.left - cr.left) / s,
        top: (rect.top - cr.top) / s,
        right: (rect.right - cr.left) / s,
        bottom: (rect.bottom - cr.top) / s,
      }
    }
  }
  return {
    left: rect.left,
    top: rect.top,
    right: rect.right,
    bottom: rect.bottom,
  }
}

/**
 * 户型图 / 仪表盘显示区边界（弹窗不应越出）。
 * 优先 `.floorplan-wrapper`，其次 `.floorplan-area`；找不到则退回整容器。
 */
export function getPopupPlacementBounds(): PopupPlacementBounds & { cw: number; ch: number } {
  const { cw, ch } = getTeleportContainerSize()
  const full = { left: 0, top: 0, right: cw, bottom: ch, cw, ch }
  if (typeof document === 'undefined') return full

  const el =
    (document.querySelector('.floorplan-wrapper') as HTMLElement | null) ||
    (document.querySelector('.floorplan-area') as HTMLElement | null)
  if (!el) return full

  const box = viewportRectToPopupCoords(el.getBoundingClientRect())
  const left = Math.max(0, Math.min(box.left, cw))
  const top = Math.max(0, Math.min(box.top, ch))
  const right = Math.max(left + 1, Math.min(box.right, cw))
  const bottom = Math.max(top + 1, Math.min(box.bottom, ch))
  return { left, top, right, bottom, cw, ch }
}

/** 锚点向上收集可滚动祖先（scroll 事件不冒泡，需单独监听） */
export function collectOverflowScrollParents(el: HTMLElement | null) {
  const parents: HTMLElement[] = []
  let node = el?.parentElement ?? null
  while (node) {
    const style = getComputedStyle(node)
    if (/auto|scroll|overlay/.test(style.overflowY) || /auto|scroll|overlay/.test(style.overflowX)) parents.push(node)
    node = node.parentElement
  }
  return parents
}

/** 弹窗数值入参的联合类型（支持数字 / 字符串 / ref / computed / 函数 / { value }） */
export type PopupNumericInput = number | string | null | undefined | (() => unknown) | { value: unknown }

/** 将各种类型的值统一解析为数字（ref / computed / function / 纯数字） */
export function resolvePopupNumeric(v: PopupNumericInput, fallback = 50) {
  if (typeof v === 'function') return Number(v()) || fallback
  if (v != null && typeof v === 'object' && 'value' in v) return Number(v.value) || fallback
  return Number(v) || fallback
}
