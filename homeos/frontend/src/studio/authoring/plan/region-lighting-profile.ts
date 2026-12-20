/** 「轻量柔光 / 清亮柔光」的主题系数表（`studio-region-lighting-profile.js`，）。`REGION_LIGHT_PROGRAM` 是程序/烘焙的版本戳：它参与 `customProgramCacheKey`：系数或采样约定一变就必须抬版本，否则浏览器侧命中的还是上一轮编译的程序 —— 表现是「改了参数但画面没变」。 */
import { naturalWoodPhase } from '@/studio/shared/scene/natural-wood-render-profile'

/** 烘焙面/查找表的程序版本戳。改变采样约定或系数分组时同步抬版本。 */
export const REGION_LIGHT_PROGRAM = 'plan2-baked-surface-v29-compact-lookup'

/** 主题键。`natural-wood-evening` 不是用户可选风格，而是自然木语在傍晚时段的分档。 */
type RegionLightingTheme = 'default' | 'warm-wood' | 'natural-wood' | 'natural-wood-evening'

/** 单个受光面的增益三元组（地面 / 墙面 / 家具）。 */
const receiverGain = (floor = 1, wall = 1, furniture = 1) => Object.freeze({ floor, wall, furniture })

/** 冷色主题的暗部/接触阴影着色（灰蓝）。 */
const COOL_TINT = Object.freeze([0.82, 0.85, 0.91])
/** 暖木主题的暗部着色（偏暖灰）。 */
const WARM_TINT = Object.freeze([0.98, 0.944, 0.89])

/** 一套主题的完整系数。字段名与上游逐项一致，便于排障时对照。 */
type RegionLightingProfile = {
  /** 总光强。 */
  gain: number
  /** 地面反照率抬升。 */
  albedoLift: number
  /** 墙面反照率抬升（比地面保守，否则墙会发灰）。 */
  wallAlbedoLift: number
  /** 高光强度。 */
  specular: number
  /** 各受光面的增益。 */
  receiverGain: { floor: number; wall: number; furniture: number }
  /** 暗部着色（线性 RGB）。 */
  darkTint: readonly number[]
  /** 接触阴影对比度。 */
  contactContrast: number
  /** 接触阴影着色（线性 RGB）。 */
  contactTint: readonly number[]
  /** 地面阴影增益。 */
  groundShadowGain: number
}

/** 四档 profile，数值与上游逐字段一致。 */
const PROFILES: Readonly<Record<RegionLightingTheme, RegionLightingProfile>> = Object.freeze({
  default: Object.freeze({
    gain: 1.22,
    // 注意：`albedoLift` 用的是**本仓库标定过的值**，不是上游那组 0.08/0.045/0.015。
    albedoLift: 0.6,
    wallAlbedoLift: 0.065,
    specular: 0.021,
    receiverGain: receiverGain(),
    darkTint: COOL_TINT,
    contactContrast: 0.2,
    contactTint: Object.freeze([0.045, 0.065, 0.096]),
    groundShadowGain: 1,
  }),
  'warm-wood': Object.freeze({
    gain: 1.24,
    albedoLift: 0,
    wallAlbedoLift: 0.045,
    specular: 0.025,
    receiverGain: receiverGain(),
    darkTint: WARM_TINT,
    contactContrast: 0.36,
    contactTint: Object.freeze([0.112, 0.088, 0.058]),
    groundShadowGain: 1,
  }),
  'natural-wood': Object.freeze({
    gain: 0.91,
    albedoLift: 0.6,
    wallAlbedoLift: 0.025,
    specular: 0.135,
    // 自然木语整体偏暗：地面与墙面各抬一点，避免家具像贴在灰底上。
    receiverGain: receiverGain(1.14, 1.12),
    darkTint: COOL_TINT,
    contactContrast: 0.38,
    contactTint: Object.freeze([0.095, 0.078, 0.06]),
    groundShadowGain: 1.13,
  }),
  'natural-wood-evening': Object.freeze({
    gain: 1.08,
    albedoLift: 0.6,
    wallAlbedoLift: 0.03,
    specular: 0.115,
    receiverGain: receiverGain(),
    darkTint: COOL_TINT,
    contactContrast: 0.34,
    contactTint: Object.freeze([0.095, 0.075, 0.07]),
    groundShadowGain: 1.1,
  }),
})

/** 取某主题的 profile。`phase` 只对自然木语有意义：傍晚（`evening`）用另一档，避免日落时整屋过亮。 */
export function regionLightingProfile(sceneStyle: string, phase?: string): RegionLightingProfile {
  if (sceneStyle === 'natural-wood' && naturalWoodPhase(phase) === 'evening') return PROFILES['natural-wood-evening']
  return PROFILES[sceneStyle as RegionLightingTheme] ?? PROFILES.default
}

/** 高光肩部：把灯芯的线性亮度压弯，避免 100% 亮度时核心区直接顶到白。为什么必须有这一段：每盏灯贡献的是 ``clamp(intensity / fullIntensity, 0, 1.5)`` 的线性值，再乘albedo 与 ``plan2Gain``。 */
export const REGION_LIGHT_HIGHLIGHTS = Object.freeze({
  /** 线性段上界。低于它的亮度逐字保留（暗部/中段不动）。 */
  knee: 0.55,
  /** 渐近上限。严格小于 1，留出基底照明的余量。 */
  ceiling: 0.95,
})
