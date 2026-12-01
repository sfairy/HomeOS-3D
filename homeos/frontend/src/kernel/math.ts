/**
 * 跨域共用的**纯数值 / 矩形原语**。
 *
 * ## 为什么这文件是按内容去重建出来的
 *
 * 这些函数此前在多个文件里各有一份**逐字相同**的实现，靠「按目录合并」发现不了 ——
 * 它们分散在不同目录、不同调用方下，只有对函数体做规范化比对才能看出来：
 *
 * | 函数 | 原先的重复位置 |
 * | --- | --- |
 * | {@link readCsrfCookie} | `kernel/http/client.ts`（getCsrfToken）+ `kernel/http/csrf.ts`（csrfToken）|
 * | {@link stepDecimals} | `kernel/settings.ts`（rangeStepDecimals）+ `kernel/ui/progress-bar-gradient.ts`（sliderStepDecimals）|
 * | {@link overlapArea} | `studio/authoring/ui/editor-labels.ts` + `studio/authoring/plan/plan-annotations.ts` |
 *
 * 重复的代价不是行数，而是**改一处漏一处**：三对里有 1 对（`csrfToken`）已经出现了
 * 行为分叉的风险 —— 两处各自维护 `document.cookie` 的正则，任何一处调整解析规则，
 * CSRF 校验就会一边通过一边失败。
 *
 * 本模块只放「与业务无关、可独立断言」的原语。带业务语义的收敛（如枚举映射、
 * 主题色表）不放这里。
 */

/* ------------------------------------------------------------------ *
 * CSRF
 * ------------------------------------------------------------------ */

/**
 * 读取浏览器里的 `csrf_token` Cookie。
 *
 * 无 `document`（SSR / worker / 构建期）时返回空串，调用方按「没有 token」处理。
 */
export function readCsrfCookie(): string {
  if (typeof document === 'undefined') return ''
  const match = document.cookie.match(/(?:^|;\s*)csrf_token=([^;]+)/)
  return match ? decodeURIComponent(match[1]) : ''
}

/* ------------------------------------------------------------------ *
 * 数值
 * ------------------------------------------------------------------ */

/**
 * 步长的小数位数：`0.85` → 2、`1` → 0。
 *
 * 用来把「按 step 吸附后的值」与「展示值」对齐，避免 `0.8500000000000001`
 * 这类浮点尾数出现在界面上。
 */
export function stepDecimals(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 0
  const text = String(step)
  const dot = text.indexOf('.')
  if (dot < 0) return 0
  return text.length - dot - 1
}

/**
 * 把值收敛到 `[min, max]`，非有限数时回退到 `fallback`。
 *
 * 与 `kernel/core/values.ts` 的 `clampNum` 的分工：那个在「非法值」时回退到 `min`，
 * 这个回退到调用方给的 `fallback`（背景位置这类场景需要「非法就保持原值」）。
 */
export function clampNumberWithFallback(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return parsed < min ? min : parsed > max ? max : parsed
}

/* ------------------------------------------------------------------ *
 * 矩形
 * ------------------------------------------------------------------ */

/** 轴对齐矩形的最小形状（`left/right/top/bottom`，各域自己的 Rect 都能传进来）。 */
export interface OverlapRect {
  left: number
  right: number
  top: number
  bottom: number
}

/**
 * 两个矩形的重叠面积；不相交时返回 `0`。
 *
 * 标签避让（plan-annotations）与编辑器标签排版（editor-labels）需要同一口径 ——
 * 两处各写一份时，一边改了容差、另一边没改，就会出现「平面图里不重叠、编辑器里重叠」。
 */
export function overlapArea(first: OverlapRect, second: OverlapRect): number {
  const width = Math.max(0, Math.min(first.right, second.right) - Math.max(first.left, second.left))
  const height = Math.max(0, Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top))
  return width * height
}
