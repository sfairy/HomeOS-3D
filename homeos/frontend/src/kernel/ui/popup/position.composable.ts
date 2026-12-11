/**
 * 本文件由 2 个同特征族模块合并而成（判据见 STRUCTURE-DECISIONS.md §7.3，簇清单见 §8.2）。
 *
 * 合并依据：这些文件的**调用方集合完全相同**，且文件名共享同一特征前缀，
 * 属于同一职责的多个切面，而不是「主题相近」。原文件：
 *   - position-fixed.composable.ts
 *   - position-percent.composable.ts
 */
import { clampNum as clamp } from '@/kernel/format/values'
import { pickPopupPlacementDirection } from '@/kernel/ui/popup-placement'
import {
  getPopupPlacementBounds,
  getTeleportContainerSize,
  resolvePopupNumeric,
  type PopupNumericInput,
} from '@/kernel/ui/popup/bounds'
import { scalingEnabled } from '@/kernel/ui/use-scaling'
import { computed } from 'vue'

/* ===== 以下来自 position-fixed.composable.ts ===== */
/* ── 原 弹窗位置自适应 Composable（固定像素锚点模式） 的实现 ── */

/** 箭头填充色（与弹窗背景深色保持一致） */
const ARROW_FILL = 'rgba(18, 18, 26, 0.9)'

/**
 * 弹窗位置自适应 Composable（固定像素锚点模式）
 */
export function useFixedPopupPosition(
  anchorX: PopupNumericInput,
  anchorY: PopupNumericInput,
  pw: PopupNumericInput,
  ph: PopupNumericInput,
  margin = 16,
) {
  const resolveBounds = () => {
    if (typeof document !== 'undefined') {
      return getPopupPlacementBounds()
    }
    const { cw, ch } = getTeleportContainerSize()
    return { left: 0, top: 0, right: cw, bottom: ch, cw, ch }
  }

  const direction = computed(() => {
    const cx = resolvePopupNumeric(anchorX)
    const cy = resolvePopupNumeric(anchorY)
    const w = resolvePopupNumeric(pw)
    const h = resolvePopupNumeric(ph)
    const bounds = resolveBounds()
    return pickPopupPlacementDirection(cx, cy, w, h, bounds, margin)
  })

  const fixedStyle = computed(() => {
    const cx = resolvePopupNumeric(anchorX)
    const cy = resolvePopupNumeric(anchorY)
    const w = resolvePopupNumeric(pw)
    const h = resolvePopupNumeric(ph)
    const bounds = resolveBounds()
    const { cw, ch, left: bL, top: bT, right: bR, bottom: bB } = bounds
    const { position, alignment } = direction.value
    const style: Record<string, string> = { position: 'fixed', width: w + 'px' }
    const edge = 4

    // 上下展开：水平可调，垂直用 top/bottom 贴热点（不依赖声明高度推算）
    if (position === 'top' || position === 'bottom') {
      if (alignment === 'center') style.left = cx - w / 2 + 'px'
      else if (alignment === 'left') style.left = cx - margin + 'px'
      else style.right = cw - cx - margin + 'px'
    }

    if (position === 'bottom') {
      style.top = cy + margin + 'px'
    } else if (position === 'top') {
      // 底部贴在热点上方：真实内容高度变化时锚点仍正确
      style.bottom = ch - cy + margin + 'px'
    } else if (position === 'right') {
      style.left = cx + margin + 'px'
      if (alignment === 'center') style.top = cy - h / 2 + 'px'
      else if (alignment === 'top') style.top = cy - margin + 'px'
      else style.bottom = ch - cy - margin + 'px'
    } else {
      // left：右侧贴热点
      style.right = cw - cx + margin + 'px'
      if (alignment === 'center') style.top = cy - h / 2 + 'px'
      else if (alignment === 'top') style.top = cy - margin + 'px'
      else style.bottom = ch - cy - margin + 'px'
    }

    // 仅夹取「非贴锚」轴，避免拉开与热点的间距
    const minL = Math.max(edge, bL + edge)
    const maxL = Math.min(cw - w - edge, Math.max(minL, bR - w - edge))
    const minT = Math.max(edge, bT + edge)
    const maxT = Math.min(ch - h - edge, Math.max(minT, bB - h - edge))

    if (position === 'top' || position === 'bottom') {
      let left = 0
      if (style.left != null && style.left !== '') left = parseFloat(style.left)
      else if (style.right != null && style.right !== '') left = cw - w - parseFloat(style.right)
      left = Math.max(minL, Math.min(left, maxL))
      style.left = left + 'px'
      delete style.right
    } else if (style.top != null && style.top !== '') {
      // left/right + top 对齐：只夹垂直，保持 left/right 贴热点
      let top = parseFloat(style.top)
      if (Number.isFinite(top)) {
        style.top = Math.max(minT, Math.min(top, maxT)) + 'px'
        delete style.bottom
      }
    }

    // 整壳左右兜底（贴 right 时先换成 left 再夹）
    if (style.left == null && style.right != null) {
      const left = cw - w - parseFloat(style.right)
      if (Number.isFinite(left)) {
        style.left = Math.max(edge, Math.min(left, cw - w - edge)) + 'px'
        delete style.right
      }
    } else if (style.left != null) {
      const left = parseFloat(style.left)
      if (Number.isFinite(left)) {
        style.left = Math.max(edge, Math.min(left, cw - w - edge)) + 'px'
      }
    }

    return style
  })

  const boxOrigin = () => {
    const w = resolvePopupNumeric(pw)
    const h = resolvePopupNumeric(ph)
    const { cw, ch } = resolveBounds()
    const fs = fixedStyle.value
    let left = 0
    if (fs.left != null && fs.left !== '') left = parseFloat(fs.left)
    else if (fs.right != null && fs.right !== '') left = cw - w - parseFloat(fs.right)
    let top = 0
    if (fs.top != null && fs.top !== '') top = parseFloat(fs.top)
    else if (fs.bottom != null && fs.bottom !== '') top = ch - h - parseFloat(fs.bottom)
    return { left, top, w, h }
  }

  const arrowStyle = computed(() => {
    const cx = resolvePopupNumeric(anchorX)
    const cy = resolvePopupNumeric(anchorY)
    const { left, top, w, h } = boxOrigin()
    const { position } = direction.value
    const m = margin
    const half = m / 2
    const edge = 12
    const base: Record<string, string> = {
      position: 'absolute',
      width: '0',
      height: '0',
      background: 'transparent',
      borderStyle: 'solid',
      margin: '0',
      padding: '0',
      transform: 'none',
      clipPath: 'none',
      pointerEvents: 'none',
      zIndex: '2',
    }
    if (position === 'bottom') {
      return {
        ...base,
        top: `-${m}px`,
        left: `${clamp(cx - left - half, edge, w - edge - m)}px`,
        borderWidth: `0 ${half}px ${m}px ${half}px`,
        borderColor: `transparent transparent ${ARROW_FILL} transparent`,
      }
    }
    if (position === 'top') {
      return {
        ...base,
        bottom: `-${m}px`,
        top: 'auto',
        left: `${clamp(cx - left - half, edge, w - edge - m)}px`,
        borderWidth: `${m}px ${half}px 0 ${half}px`,
        borderColor: `${ARROW_FILL} transparent transparent transparent`,
      }
    }
    if (position === 'right') {
      return {
        ...base,
        left: `-${m}px`,
        top: `${clamp(cy - top - half, edge, h - edge - m)}px`,
        borderWidth: `${half}px ${m}px ${half}px 0`,
        borderColor: `transparent ${ARROW_FILL} transparent transparent`,
      }
    }
    return {
      ...base,
      right: `-${m}px`,
      left: 'auto',
      top: `${clamp(cy - top - half, edge, h - edge - m)}px`,
      borderWidth: `${half}px 0 ${half}px ${m}px`,
      borderColor: `transparent transparent transparent ${ARROW_FILL}`,
    }
  })

  const popupClassArray = computed(() => [`popup--${direction.value.position}`, `popup--${direction.value.alignment}`])
  return { direction, fixedStyle, arrowStyle, popupClassArray }
}

/* ===== 以下来自 position-percent.composable.ts ===== */
/** - 根据锚点百分比坐标（0-100）与弹窗尺寸，计算弹窗的方向 class 与百分比定位样式。 */

/**
 * 弹窗位置自适应 Composable（百分比锚点模式）
 *
 * 锚点坐标以百分比（0-100）形式传入，方向选择时再换算为像素。
 * 弹窗本身使用百分比 left/top 定位，跟随容器尺寸自适应。
 *
 * @param xPct - 锚点 X 坐标（百分比 0-100）
 * @param yPct - 锚点 Y 坐标（百分比 0-100）
 * @param pw - 弹窗宽度（像素）
 * @param ph - 弹窗高度（像素）
 * @param margin - 弹窗与视口边缘的最小间距（像素），默认 16
 * @returns direction - 方向（position + alignment）；popupStyle - 百分比定位样式；popupClassArray - 方向 class 数组
 */
export function usePopupPosition(
  xPct: PopupNumericInput,
  yPct: PopupNumericInput,
  pw: PopupNumericInput,
  ph: PopupNumericInput,
  margin = 16,
) {
  /** 方向（position + alignment）：将百分比锚点换算为像素后调用方向选择算法 */
  const direction = computed(() => {
    const x = resolvePopupNumeric(xPct)
    const y = resolvePopupNumeric(yPct)
    const w = resolvePopupNumeric(pw)
    const h = resolvePopupNumeric(ph)
    const bounds = scalingEnabled.value
      ? getPopupPlacementBounds()
      : (() => {
          const cw = typeof window !== 'undefined' ? window.innerWidth : 1920
          const ch = typeof window !== 'undefined' ? window.innerHeight : 1080
          return { left: 0, top: 0, right: cw, bottom: ch, cw, ch }
        })()
    const { cw: ww, ch: wh } = bounds
    // 百分比坐标换算为像素坐标（相对整壳）；空间判断用户型图 bounds
    const cx = (x / 100) * ww
    const cy = (y / 100) * wh
    return pickPopupPlacementDirection(cx, cy, w, h, bounds, margin)
  })

  /** 弹窗百分比定位样式：直接使用百分比 left/top，跟随容器尺寸自适应 */
  const popupStyle = computed(() => ({
    left: resolvePopupNumeric(xPct) + '%',
    top: resolvePopupNumeric(yPct) + '%',
  }))

  /** 弹窗方向 class 数组，用于模板中绑定 popup--top/popup--center 等 class */
  const popupClassArray = computed(() => [`popup--${direction.value.position}`, `popup--${direction.value.alignment}`])
  return { direction, popupStyle, popupClassArray }
}
