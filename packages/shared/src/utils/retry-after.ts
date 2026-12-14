/** 解析 RFC 9110 `Retry-After`：非负整数秒或 HTTP-date，无法解析返回 0。 */
export function parseRetryAfterSeconds(raw: string | null | undefined, nowMs: number = Date.now()): number {
  const text = (raw ?? '').trim()
  if (!text) return 0
  if (/^\d+$/.test(text)) return Number(text)
  const at = Date.parse(text)
  if (Number.isNaN(at)) return 0
  return Math.max(0, Math.ceil((at - nowMs) / 1000))
}
