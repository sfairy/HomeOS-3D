/**
 * 灯光控制核心（无 Vue / DOM）：能力探测、颜色空间转换、服务 data 构建。
 * 栈 A LightControlPopup / 未来栈 C·D 共用，避免同域逻辑多套维护。
 */

/** 灯光能力相关 attributes key（REST 刷新时只 pick 这些字段） */
const LIGHT_CAPABILITY_ATTR_KEYS = [
  'supported_color_modes',
  // HA 新版只用 supported_features 表达灯效 / 过渡等能力，WS 推送常缺这一项
  'supported_features',
  'effect_list',
  'min_color_temp_kelvin',
  'max_color_temp_kelvin',
  'min_mireds',
  'max_mireds',
  'min_mired',
  'max_mired',
] as const

/** HA light supported_features 位掩码（新版只保留 effect / flash / transition，COLOR 位供老集成回退） */
const LIGHT_FEATURE_EFFECT = 0x4
const LIGHT_FEATURE_COLOR = 0x10
const LIGHT_FEATURE_TRANSITION = 0x20

/** 明确表示「只能开关」的颜色模式；其余模式都暗含亮度通道 */
const LIGHT_MODE_ONOFF = 'onoff'

/** 预设颜色调色板（HEX） */
export const LIGHT_COLOR_PRESETS = [
  '#FFFFFF',
  '#FFEAA7',
  '#FDCB6E',
  '#F39C12',
  '#E17055',
  '#FF6B6B',
  '#D63031',
  '#E84393',
  '#FD79A8',
  '#A29BFE',
  '#6C5CE7',
  '#0984E3',
  '#74B9FF',
  '#00CEC9',
  '#55EFC4',
  '#00B894',
  '#636E72',
  '#2D3436',
] as const

export function pickLightCapabilityAttrs(attributes: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!attributes) return {}
  const picked: Record<string, unknown> = {}
  for (const key of LIGHT_CAPABILITY_ATTR_KEYS) {
    if (attributes[key] != null) picked[key] = attributes[key]
  }
  return picked
}

/** 是否支持 RGB/HS/XY 类颜色模式 */
export function lightSupportsRgb(modes: unknown): boolean {
  if (!Array.isArray(modes)) return false
  return modes.some((mode) => mode === 'rgb' || mode === 'hs' || mode === 'xy' || mode === 'rgbw' || mode === 'rgbww')
}

/** 是否支持色温模式 */
export function lightSupportsColorTemp(modes: unknown): boolean {
  if (!Array.isArray(modes)) return false
  return modes.some((mode) => String(mode).includes('color_temp'))
}

/** 归一化 supported_color_modes：去空白、转小写、去重 */
function normalizeColorModes(modes: unknown): string[] {
  if (!Array.isArray(modes)) return []
  const normalized = modes.map((mode) => String(mode).trim().toLowerCase()).filter(Boolean)
  return [...new Set(normalized)]
}

/** 读取第一个有限数值属性；缺失或非法返回 null */
function readNumericAttr(attrs: Record<string, unknown>, ...keys: string[]): number | null {
  for (const key of keys) {
    if (attrs[key] == null || attrs[key] === '') continue
    const numericValue = Number(attrs[key])
    if (Number.isFinite(numericValue)) return numericValue
  }
  return null
}

/**
 * supported_features → 位掩码。
 * 设备从未上报时返回 null，用于区分「上报了 0（没有任何可选能力）」和「不知道」。
 */
export function lightFeatureFlags(attributes: Record<string, unknown> | undefined): number | null {
  const raw = attributes?.supported_features
  if (raw == null || raw === '') return null
  const parsed = Number(raw)
  return Number.isFinite(parsed) ? Math.trunc(parsed) : null
}

/** 灯光实体能力：弹窗按这份结果裁剪功能区块 */
export type LightCapabilities = {
  /** 设备上报的 supported_color_modes（已归一化） */
  colorModes: string[]
  /** 可调亮度 */
  brightness: boolean
  /** 可调色温 */
  colorTemp: boolean
  /** 可调彩色 */
  color: boolean
  /** 支持过渡（渐入） */
  transition: boolean
  /** 可用灯效名列表（不支持时为空） */
  effects: string[]
  /** 纯开关灯：既无亮度也无色温 / 彩色 */
  switchOnly: boolean
}

/**
 * 解析灯光实体能力。
 *
 * 判定优先级：`supported_color_modes` 是 HA 的权威能力声明，只要设备上报了它
 * （哪怕只有一个 `onoff`）就不再猜；只有该字段整体缺失的老旧集成才回退到
 * `supported_features` 位掩码 / 属性探测。
 *
 * 注意亮度不能再依赖 `supported_features & 1`：HA 2022.12 起已废弃该位，
 * 现在「有亮度」= 颜色模式里出现任意非 `onoff` 项。
 */
export function resolveLightCapabilities(attributes: Record<string, unknown> | undefined): LightCapabilities {
  const attrs = attributes ?? {}
  const colorModes = normalizeColorModes(attrs.supported_color_modes)
  const flags = lightFeatureFlags(attrs)
  const hasModes = colorModes.length > 0
  const hasColorFeature = flags != null && (flags & LIGHT_FEATURE_COLOR) !== 0

  // 上报了 modes → 以 modes 为准；否则保持亮度条（未知能力时退回旧行为，避免误删功能）
  const brightness = hasModes ? colorModes.some((mode) => mode !== LIGHT_MODE_ONOFF) : true
  // 色温：modes 含 color_temp，或老集成只给了 Kelvin / mireds 上下限
  const colorTemp = hasModes
    ? lightSupportsColorTemp(colorModes)
    : readNumericAttr(attrs, 'color_temp_kelvin', 'color_temp', 'min_color_temp_kelvin', 'max_color_temp_kelvin') !=
      null
  // 彩色：modes 含 rgb/hs/xy/rgbw/rgbww；老集成看 supported_features 位或已有颜色属性
  const color = hasModes
    ? lightSupportsRgb(colorModes)
    : hasColorFeature || Array.isArray(attrs.rgb_color) || Array.isArray(attrs.hs_color)

  // 过渡：设备上报了 supported_features 却置不上 32 位时不显示（部分设备确实忽略 transition）
  const transition = flags == null ? true : (flags & LIGHT_FEATURE_TRANSITION) !== 0
  // 灯效：effect_list 才是能下发的具体名字；报了 EFFECT 位却没有名单则无从展示
  const effectNames = Array.isArray(attrs.effect_list)
    ? attrs.effect_list.map((name) => String(name)).filter(Boolean)
    : []
  const supportsEffect = flags == null || (flags & LIGHT_FEATURE_EFFECT) !== 0

  return {
    colorModes,
    brightness,
    colorTemp,
    color,
    transition,
    effects: supportsEffect ? effectNames : [],
    switchOnly: !brightness && !colorTemp && !color,
  }
}

export function brightnessToPercent(brightness: unknown): number | null {
  const value = Number(brightness)
  if (!Number.isFinite(value)) return null
  return Math.round((Math.min(255, Math.max(0, value)) / 255) * 100)
}

/** brightness 0–255 → 百分比；关灯且无 brightness 时返回 1（避免滑块归零） */
export function lightBrightnessPct(state: string | undefined, brightness: unknown): number {
  if (brightness != null) return brightnessToPercent(brightness) ?? 0
  return state === 'on' ? 100 : 1
}

/** 百分比 → HA brightness（1–255） */
export function lightBrightnessFromPct(pct: number): number {
  return Math.max(1, Math.min(255, Math.round((pct / 100) * 255)))
}

/**
 * HSV → RGB（亮度取满 V=1）。
 *
 * 注意：HA 的 `hs_color` / 取色盘用的都是 **HSV**（饱和度 = d/max），不是 HSL。
 * 公式是 HSV（c = s·v、m = v − c），调用方不要按 HSL 解释。
 */
export function hsvToRgb(h: number, saturation: number): { r: number; g: number; b: number } {
  const chroma = saturation / 100
  const x = chroma * (1 - Math.abs(((h / 60) % 2) - 1))
  const minValue = 1 - chroma
  let red = 0,
    green = 0,
    blue = 0
  if (h < 60) {
    red = chroma
    green = x
  } else if (h < 120) {
    red = x
    green = chroma
  } else if (h < 180) {
    green = chroma
    blue = x
  } else if (h < 240) {
    green = x
    blue = chroma
  } else if (h < 300) {
    red = x
    blue = chroma
  } else {
    red = chroma
    blue = x
  }
  return {
    r: Math.round((red + minValue) * 255),
    g: Math.round((green + minValue) * 255),
    b: Math.round((blue + minValue) * 255),
  }
}

/**
 * RGB → HSV（对齐 HA `hs_color`：hue 0-360、saturation 0-100、亮度取满 V=1）。
 *
 * 饱和度必须走 HSV 公式（`d/(max+min)`）而非 HSL（`l > 0.5 ? d/(2-max-min) : …`）：
 * 后者与 hsvToRgb 不互逆，非纯色（如 rgb(200,100,100)）回显饱和度偏小，
 * 取色盘位置与实体实际颜色对不上。
 */
export function rgbToHs(red: number, green: number, blue: number): { h: number; s: number } {
  red /= 255
  green /= 255
  blue /= 255
  const max = Math.max(red, green, blue),
    min = Math.min(red, green, blue)
  let h = 0,
    saturation = 0
  const delta = max - min
  if (delta !== 0) {
    // HSV 饱和度：d / max（HSL 是 d / (1 - |2l - 1|)，两者仅在纯色下相等）
    saturation = max === 0 ? 0 : delta / max
    if (max === red) h = ((green - blue) / delta + (green < blue ? 6 : 0)) * 60
    else if (max === green) h = ((blue - red) / delta + 2) * 60
    else h = ((red - green) / delta + 4) * 60
  }
  return { h: Math.round(h), s: Math.round(saturation * 100) }
}

/** 构建 light.turn_on 的 data（亮度百分比可选） */
export function buildLightTurnOnData(options: {
  brightnessPct?: number
  hsColor?: [number, number]
  rgbColor?: [number, number, number]
  colorTempKelvin?: number
  colorTempMireds?: number
  transition?: number
}): Record<string, unknown> {
  const data: Record<string, unknown> = {}
  if (options.brightnessPct != null) {
    data.brightness = lightBrightnessFromPct(options.brightnessPct)
  }
  if (options.hsColor) data.hs_color = options.hsColor
  if (options.rgbColor) data.rgb_color = options.rgbColor
  if (options.colorTempKelvin != null) data.color_temp_kelvin = options.colorTempKelvin
  if (options.colorTempMireds != null) data.color_temp = options.colorTempMireds
  if (options.transition != null && options.transition > 0) {
    data.transition = options.transition
  }
  return data
}
