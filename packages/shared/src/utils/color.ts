/** 把 3/6 位 HEX 归一为小写 `#rrggbb`；非字符串或非法格式返回 null。 */
export function normalizeHexColor(input: unknown): string | null {
  if (typeof input !== 'string') return null
  const value = input.trim().replace(/^#/, '').toLowerCase()
  if (/^[0-9a-f]{3}$/.test(value)) {
    return `#${value[0]}${value[0]}${value[1]}${value[1]}${value[2]}${value[2]}`
  }
  return /^[0-9a-f]{6}$/.test(value) ? `#${value}` : null
}
