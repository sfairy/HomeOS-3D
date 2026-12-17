/** 天气层的配色：按**场景风格**取降水与云的颜色。为什么必须跟着风格走：天气层是一张透明画布，颜色是画在「当前的 3D 背景」上的。 */

export type WeatherPalette = {
  /** 雨丝主色（`#rrggbb`）。 */
  rain: string
  /** 雪花主色（`#rrggbb`）。 */
  snow: string
  /** 云体主色（`r,g,b` 片段，供 `rgba()` 拼接）。 */
  cloudTint: string
  /** 云体底色（`r,g,b` 片段）。 */
  cloudBottom: string
  /** 云层不透明度系数：浅底图上要压低，否则云会盖住户型。 */
  cloudAlphaScale: number
}

/** 深色底（默认 / 暖阳原木）：沿用之前的暖白。 */
const DARK_PALETTE: WeatherPalette = Object.freeze({
  rain: '#fff6dd',
  snow: '#fff6dd',
  cloudTint: '196,202,214',
  cloudBottom: '122,130,148',
  cloudAlphaScale: 1,
})

/** 浅色底（自然木语）：雨用冷灰、雪用近白。 */
const LIGHT_PALETTE: WeatherPalette = Object.freeze({
  rain: '#4a5560',
  snow: '#ffffff',
  cloudTint: '226,232,238',
  cloudBottom: '176,186,198',
  cloudAlphaScale: 0.72,
})

/** 风格 → 配色。未知风格按深色底处理（与既有默认一致，不会突然变大白点）。 */
export function weatherPalette(sceneStyle: unknown): WeatherPalette {
  return sceneStyle === 'natural-wood' ? LIGHT_PALETTE : DARK_PALETTE
}
