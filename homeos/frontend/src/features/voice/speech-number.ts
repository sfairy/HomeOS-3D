/**
 * 语音草稿里的**带符号数字**解析：只取开头的 `[+-]?\d+(?:\.\d+)?`，四舍五入取整。
 *
 * 为什么单独成模块：`use-speech-preview`（语音预览）与 `use-daily-advisor-greeting`
 * （每日问候）各有一份逐字相同的实现。语音输入的数字可能带单位或噪声（"25.6度"、
 * "负3"），两处口径必须一致，否则同一个草稿在两处算出不同的值。
 */
export function parseSignedNumber(raw: unknown): number {
  const matched = String(raw ?? '').match(/^[+-]?\d+(?:\.\d+)?/)
  if (!matched) return 0
  const value = Number(matched[0])
  return Number.isFinite(value) ? Math.round(value) : 0
}
