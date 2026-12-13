/**
 * 数值收敛工具：studio 侧的「夹取区间」与「非有限数兜底」口径。
 *
 * 与 `kernel/format/numeric.ts` 的 `clampNumberWithFallback` 分工不同：那个带 fallback 参数，
 * 非有限输入退回调用方给的值；本文件的 `clampNumber` **没有** fallback，它把 ±Infinity 也当数值
 * 夹到区间端点（`Math.max/min` 的原生行为），NaN 则原样透出。
 * 正因为这层差异，`clampNumber` 不能改写成 `clampNumberWithFallback` 的薄封装 —— 那会把几何换算里
 * 除零得到的 ±Infinity 变成 fallback / NaN，直接污染尺寸计算。
 */

/** 把数值夹到 `[lowerBound, upperBound]`； */
export function clampNumber(sourceNumber: number, lowerBound: number, upperBound: number): number {
  return Math.max(lowerBound, Math.min(upperBound, sourceNumber))
}

/** 非有限数（NaN / ±Infinity / 非 number 类型）时退回 `fallbackValue`。 */
export function finiteNumberOr(candidateValue: unknown, fallbackValue: number): number
export function finiteNumberOr(candidateValue: unknown, fallbackValue: any): any
export function finiteNumberOr(candidateValue: unknown, fallbackValue: any): any {
  return Number.isFinite(candidateValue) ? (candidateValue as number) : fallbackValue
}

/**
 * 先 `Number(...)` 再判有限：用于「可能来自 JSON 的字符串」输入（`"0.4"` → `0.4`）。
 * 与 {@link finiteNumberOr} 的差别是它会接受可转成数字的字符串。
 */
export function finiteNumberOrCoerced(candidateValue: unknown, fallbackValue: number): number
export function finiteNumberOrCoerced(candidateValue: unknown, fallbackValue: any): any
export function finiteNumberOrCoerced(candidateValue: unknown, fallbackValue: any): any {
  const numericValue = Number(candidateValue)
  return Number.isFinite(numericValue) ? numericValue : fallbackValue
}
