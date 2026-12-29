/** 地面反射参数的归一化，以及「清晰度档 → 反射通道开销策略」的唯一出处。 */

const GROUND_REFLECTION_MODES = ['off', 'inside', 'outside', 'all'] as const
const GROUND_REFLECTION_RESOLUTIONS = [256, 512, 768, 1024] as const

type GroundReflectionMode = (typeof GROUND_REFLECTION_MODES)[number]
type GroundReflectionResolution = (typeof GROUND_REFLECTION_RESOLUTIONS)[number]

type GroundReflectionSettings = {
  mode: GroundReflectionMode
  resolution: GroundReflectionResolution
  strength: number
}

const DEFAULT_MODE: GroundReflectionMode = 'off'
const DEFAULT_RESOLUTION: GroundReflectionResolution = 512

const MAX_STRENGTH = 0.45
const DEFAULT_STRENGTH = 0.18

/** 倒影「离地高度截断」阈值（米）。 */
export const GROUND_REFLECTION_FADE_HEIGHT = 0

type GroundReflectionQualityPreset = {
  /** 倒影贴图再走一趟双向高斯模糊。 */
  blur: boolean
  /** 允许使用反射专用简化几何（detail）的清晰度上限（像素宽）。 */
  detailMaxResolution: number
}

/** 清晰度档 → 反射通道开销策略（含视口自适应可能返回的 128 档）。 */
const GROUND_REFLECTION_QUALITY: Record<number, GroundReflectionQualityPreset> = {
  // 所有档位都不再做捕获后高斯模糊：清晰度交给锐利采样 + mipmap/各向异性；
  // 高分辨率档改用反射专用简化几何（覆盖到最高档），用更低的顶点/绘制开销换取更高的捕获分辨率。
  128: { blur: false, detailMaxResolution: 128 },
  256: { blur: false, detailMaxResolution: 256 },
  512: { blur: false, detailMaxResolution: 512 },
  768: { blur: false, detailMaxResolution: 768 },
  1024: { blur: false, detailMaxResolution: 1024 },
}

/** 把任意外部输入收敛成合法且完整的反射参数。 */
export function normalizeGroundReflection(settings: unknown = {}): GroundReflectionSettings {
  const source = settings && typeof settings == 'object' ? (settings as Record<string, unknown>) : {}
  return {
    mode: GROUND_REFLECTION_MODES.includes(source.mode as GroundReflectionMode)
      ? (source.mode as GroundReflectionMode)
      : DEFAULT_MODE,
    resolution: GROUND_REFLECTION_RESOLUTIONS.includes(source.resolution as GroundReflectionResolution)
      ? (source.resolution as GroundReflectionResolution)
      : DEFAULT_RESOLUTION,
    strength: Number.isFinite(source.strength)
      ? Math.max(0, Math.min(MAX_STRENGTH, Number(source.strength)))
      : DEFAULT_STRENGTH,
  }
}

/** 取某一清晰度档对应的反射通道开销策略；未知档位回落到最近的已知档，避免渲染期空指针。 */
export function groundReflectionQuality(resolution: number): GroundReflectionQualityPreset {
  const exact = GROUND_REFLECTION_QUALITY[resolution]
  if (exact) return exact
  const known = Object.keys(GROUND_REFLECTION_QUALITY)
    .map(Number)
    .sort((a, b) => a - b)
  const target = Number.isFinite(resolution) ? resolution : 512
  let nearest = known[0]
  for (const candidate of known) {
    if (Math.abs(candidate - target) < Math.abs(nearest - target)) nearest = candidate
  }
  return GROUND_REFLECTION_QUALITY[nearest]
}
