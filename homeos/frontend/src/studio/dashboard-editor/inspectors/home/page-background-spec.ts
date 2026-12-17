/** 页面背景的**检查器字段表**—— 主页面检查器与侧边栏设置共用。 */

import {
  PAGE_BACKGROUND_LABEL_LIMIT,
  normalizePageBackground,
  normalizePageBackgroundOpacity,
  type PageBackground,
  type PageBackgroundPosition,
} from '@/studio/shared/page-background'

import { clampNumberWithFallback } from '@/kernel/format/numeric'

/** 位置四格的分组名（检查器按「布局与位置」分区显示）。 */
const PAGE_BACKGROUND_POSITION_FIELDS = ['x', 'y', 'width', 'height'] as const
export type PageBackgroundPositionAxis = (typeof PAGE_BACKGROUND_POSITION_FIELDS)[number]

/** 画布尺寸（缺省与渲染器一致：2778×1940）。 */
type PageBackgroundCanvas = { width?: number; height?: number }

/** 一次编辑：字段名 + 新值。 */
type PageBackgroundEdit = {
  key: string
  value: unknown
}

/** 位置四格的百分比：x/y 是中心点，width/height 是尺寸（与检查器一致）。 */
export function pageBackgroundPositionPercentages(
  position: PageBackgroundPosition | undefined,
  canvas?: PageBackgroundCanvas,
): Record<PageBackgroundPositionAxis, number> {
  const box = position ?? { x: 0, y: 0, width: 100, height: 100 }
  const canvasWidth = Number(canvas?.width || 2778)
  const canvasHeight = Number(canvas?.height || 1940)
  return {
    x: roundPercent(((box.x + box.width / 2) / canvasWidth) * 100),
    y: roundPercent(((box.y + box.height / 2) / canvasHeight) * 100),
    width: roundPercent((box.width / canvasWidth) * 100),
    height: roundPercent((box.height / canvasHeight) * 100),
  }
}

/** 把一格百分比换算成组件 `position` 的 px 值（与检查器一致）。 */
export function pageBackgroundPositionAxisValue(
  axis: PageBackgroundPositionAxis,
  percent: unknown,
  position: PageBackgroundPosition | undefined,
  canvas?: PageBackgroundCanvas,
): number {
  const isHorizontal = axis === 'x' || axis === 'width'
  const canvasSize = Number((isHorizontal ? canvas?.width : canvas?.height) || (isHorizontal ? 2778 : 1940))
  const box = position ?? { x: 0, y: 0, width: 100, height: 100 }
  const clamped = clampNumberWithFallback(percent, axis === 'width' || axis === 'height' ? 0.1 : 0, 100, 0)
  if (axis === 'width' || axis === 'height') return (canvasSize * clamped) / 100
  const offset = axis === 'x' ? box.width / 2 : box.height / 2
  return (canvasSize * clamped) / 100 - offset
}

export function pageBackgroundLegacyBox(
  background: PageBackground,
  canvas?: PageBackgroundCanvas,
): PageBackgroundPosition | undefined {
  const legacy = background.legacyPosition
  if (!legacy) return undefined
  const canvasWidth = Number(canvas?.width || 2778)
  const canvasHeight = Number(canvas?.height || 1940)
  return {
    x: (canvasWidth * legacy.x) / 100,
    y: (canvasHeight * legacy.y) / 100,
    width: (canvasWidth * legacy.width) / 100,
    height: (canvasHeight * legacy.height) / 100,
  }
}

/** 单字段编辑（位置四格除外）。查表而不是 switch：新字段只加一行，主函数不增长。 */
const SIMPLE_EDITORS: Record<string, (background: PageBackground, value: unknown) => PageBackground> = {
  // `source` 是旧字段名，保留别名让旧调用点不至于静默失败。
  backgroundSource: (background, value) => ({
    ...background,
    backgroundSource: value === 'image' ? 'image' : 'preset',
  }),
  source: (background, value) => ({
    ...background,
    backgroundSource: value === 'image' ? 'image' : 'preset',
  }),
  layoutMode: (background, value) => ({ ...background, layoutMode: value === 'free' ? 'free' : 'fill' }),
  preset: (background, value) => ({ ...background, preset: String(value ?? '') }),
  assetId: (background, value) => ({ ...background, assetId: String(value ?? '') }),
  // UI 输入的是 0–100，文档存 0–1；两者都接受，>1 视为百分数。
  opacity: (background, value) => ({ ...background, opacity: normalizePageBackgroundOpacity(value) }),
  label: (background, value) => ({
    ...background,
    label: String(value ?? '').slice(0, PAGE_BACKGROUND_LABEL_LIMIT),
  }),
}

/** 把一次编辑合并进配置，返回**归一化后**的新对象。只改当前编辑的字段，其余交给 `normalizePageBackground` 统一夹取 —— 两处各写一套范围正是两个宿主会分叉的根因。 */
export function applyPageBackgroundEdit(background: unknown, edit: PageBackgroundEdit): PageBackground {
  const current = normalizePageBackground(background)
  const editor = SIMPLE_EDITORS[edit.key]
  return editor ? normalizePageBackground(editor(current, edit.value)) : current
}

function roundPercent(value: number): number {
  return Math.round(value * 10) / 10
}
