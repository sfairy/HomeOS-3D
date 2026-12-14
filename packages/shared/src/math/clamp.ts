/** 数值夹取原语（前端各层共用）：`clamp` 保留原生 NaN / Infinity 语义，`clampOr` 为非有限输入提供 fallback。 */

/**
 * 把数值夹到 `[min, max]`。
 *
 * 语义与 `Math.min(max, Math.max(min, value))` 一致：NaN 原样透出，±Infinity 落到端点。
 * 需要「非有限数回退默认值」时用 {@link clampOr}，不要在这里悄悄替换输入。
 */
export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * 把值夹到 `[min, max]`；无法转成有限数时返回 `fallback`。
 *
 * 与 `clamp` 的差别只在非有限输入：`Number(value)` 为 NaN / ±Infinity 时直接返回
 * `fallback`，不再夹取。
 */
export function clampOr(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return clamp(parsed, min, max)
}
