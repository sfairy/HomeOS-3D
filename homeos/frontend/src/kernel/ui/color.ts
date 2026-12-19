/** HEX 颜色工具（全局唯一实现） */
import { normalizeHexColor } from '@homeos/shared/utils/color'

/** RGB 通道值对象 */
interface Rgb {
  r: number
  g: number
  b: number
}

/** 将十六进制颜色字符串解析为 RGB 对象。仅接受 6 位 HEX（# 前缀可选）；长度不为 6 或解析失败时返回 null。 */
export function hexToRgb(hex: string | undefined | null): Rgb | null {
  const h = (hex || '').replace('#', '')
  if (h.length !== 6) return null
  const n = parseInt(h, 16)
  if (Number.isNaN(n)) return null
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }
}

/** HEX（3/6 位）→ RGB 分量，**永不返回 null**：非法输入回落黑。 */
export function hexToRgbOrBlack(hex: string | undefined | null): Rgb {
  return hexToRgb(normalizeHexColor(hex) ?? hex ?? '') ?? { r: 0, g: 0, b: 0 }
}

/** 把 HEX 转为 CSS `r, g, b` 通道串，供 `--accent-rgb` 使用。 */
export function hexToRgbChannels(hex: string | null | undefined, fallback = '148, 163, 184'): string {
  const rgb = hexToRgb(normalizeHexColor(hex) || hex || '')
  if (!rgb) return fallback
  return `${rgb.r}, ${rgb.g}, ${rgb.b}`
}

/** `#RRGGBB` 颜色的 WCAG 相对亮度；非法输入返回 null。 */
function relativeLuminance(hex: string | null | undefined): number | null {
  const rgb = hexToRgb(normalizeHexColor(hex) || hex || '')
  if (!rgb) return null
  const channel = (value: number) => {
    const c = value / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b)
}

/** 两个 `#RRGGBB` 颜色的 WCAG 对比度（1–21）；任一非法输入返回 null。 */
function contrastRatio(foreground: string | null | undefined, background: string | null | undefined): number | null {
  const a = relativeLuminance(foreground)
  const b = relativeLuminance(background)
  if (a === null || b === null) return null
  const [light, dark] = a > b ? [a, b] : [b, a]
  return (light + 0.05) / (dark + 0.05)
}

/** 强调色在深色画布上的最低对比度（非文本控件 / 焦点环，WCAG）。 */
const ACCENT_MIN_SURFACE_CONTRAST = 3
/** 强调色本身作为文字、或强调底上的文字所需的最低对比度（WCAG）。 */
const ACCENT_MIN_TEXT_CONTRAST = 4.5

/** 把后台 `ui.accentColor` 收敛到可读范围。强调色同时被用作深色画布上的文字/边框和按钮底色（按钮文字是 `--hos-fg-on-accent`），单一颜色必须同时满足两侧对比度；否则导航高亮、选中态和主按钮会不可读。 */
export function resolveReadableAccent(
  accent: string | null | undefined,
  fallback = '#f2a20d',
  canvas = '#0a0f14',
  onAccent = '#171204',
): string {
  const normalized = normalizeHexColor(accent)
  if (!normalized) return normalizeHexColor(fallback) ?? fallback
  const surface = contrastRatio(normalized, canvas)
  const text = contrastRatio(normalized, onAccent)
  if (surface === null || text === null) return normalizeHexColor(fallback) ?? fallback
  if (surface < ACCENT_MIN_SURFACE_CONTRAST || text < ACCENT_MIN_TEXT_CONTRAST) {
    return normalizeHexColor(fallback) ?? fallback
  }
  return normalized
}

/** 十六进制色 → rgba 字符串（供渐变 colorStops 使用）。仅接受 6 位 HEX（# 前缀可选，允许首尾空白）；非法时原样返回输入。 */
export function hexWithOpacity(hex: string, opacity: number): string {
  const match = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim())
  if (!match) return hex
  return `rgba(${parseInt(match[1], 16)}, ${parseInt(match[2], 16)}, ${parseInt(match[3], 16)}, ${opacity})`
}
