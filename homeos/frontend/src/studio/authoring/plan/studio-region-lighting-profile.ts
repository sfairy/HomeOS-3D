/**
 * 「轻量柔光 / 清亮柔光」的主题系数表（`studio-region-lighting-profile.js`，0.9.1 新增）。
 *
 * ## 为什么单独一张表
 *
 * 0.9.0 里「某主题要多亮、暗部什么颜色、接触阴影多强」散在三处：`setSceneStyle`
 * 里的三元表达式、接触阴影模块里的 `surfaceOpacity`、墙面材质里的魔数。结果是
 * 同一种风格在不同模块里落成不同亮度，观感只能逐个试。
 *
 * 0.9.1 收敛成「按主题分档的一份 profile」。本模块只保留**本仓库真正消费**的部分：
 * profile 表 + `regionLightingProfile` 选择器 + 程序版本戳。
 *
 * ## 刻意不搬的部分
 *
 * 上游同模块还导出了受光面积分参数（`REGION_LIGHT_RECEIVERS` / `OVERLAP` / `PEAK` /
 * `HIGHLIGHTS` / `FURNITURE_SHADING` / `WALL_SHADING`）与 `regionFixtureGain`。
 * 那些是**上游着色器**的输入；本项目的区域光照 shader 有自己一套已经调好的常量
 * 与几何作用域（`studio-plan2-region.ts` 的 GLSL 片段）。只搬数字不接线等于死常量，
 * 反而会造成「以为已经对齐」的错觉 —— 本项目一直按「零引用即删」清理这类东西。
 * 需要时按 profile 的字段名逐个接，而不是整块复制。
 *
 * ## `REGION_LIGHT_PROGRAM` 是程序/烘焙的版本戳
 *
 * 它参与 `customProgramCacheKey`：系数或采样约定一变就必须抬版本，否则浏览器侧
 * 命中的还是上一轮编译的程序 —— 表现是「改了参数但画面没变」。
 * 这是**契约**，由 `baked_surface_program_selftest` 把守。
 */

/** 烘焙面/查找表的程序版本戳。改变采样约定或系数分组时同步抬版本。 */
export const REGION_LIGHT_PROGRAM = 'plan2-baked-surface-v29-compact-lookup'

/** 主题键。`natural-wood-evening` 不是用户可选风格，而是自然木语在傍晚时段的分档。 */
export type RegionLightingTheme = 'default' | 'warm-wood' | 'natural-wood' | 'natural-wood-evening'

/** 单个受光面的增益三元组（地面 / 墙面 / 家具）。 */
const receiverGain = (floor = 1, wall = 1, furniture = 1) => Object.freeze({ floor, wall, furniture })

/** 冷色主题的暗部/接触阴影着色（灰蓝）。 */
const COOL_TINT = Object.freeze([0.82, 0.85, 0.91])
/** 暖木主题的暗部着色（偏暖灰）。 */
const WARM_TINT = Object.freeze([0.98, 0.944, 0.89])

/** 一套主题的完整系数。字段名与上游逐项一致，便于排障时对照。 */
export type RegionLightingProfile = {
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
    // 上游的抬升是相对它自己「基底已压到 2」的配方；本项目的基底走 `diffuseColor`
    // 直出，历史上非暖木用 0.6、暖木用 0（见 `setSceneStyle` 的旧实现）。
    // 直接搬上游小值会把非暖木受光面压暗约 17%，那是观感回归而不是对齐。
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

/**
 * 取某主题的 profile。
 *
 * `phase` 只对自然木语有意义：傍晚（`evening`）用另一档，避免日落时整屋过亮。
 * 未知风格回落到 `default`（与「未知风格按默认渲染」的既有口径一致）。
 */
export function regionLightingProfile(sceneStyle: string, phase?: string): RegionLightingProfile {
  if (sceneStyle === 'natural-wood' && phase === 'evening') return PROFILES['natural-wood-evening']
  return PROFILES[sceneStyle as RegionLightingTheme] ?? PROFILES.default
}

/**
 * 高光肩部：把灯芯的线性亮度压弯，避免 100% 亮度时核心区直接顶到白。
 *
 * ## 为什么必须有这一段
 *
 * 每盏灯贡献的是 ``clamp(intensity / fullIntensity, 0, 1.5)`` 的线性值，再乘
 * albedo 与 ``plan2Gain``。亮度调到 100% 时，灯芯 1.0 × 受光色 0.55 × 增益 0.68
 * 已经接近显示上限，再叠加基底照明就整片压进 tone mapping 的压缩段 ——
 * 表现就是「核心一圈同一个白值，光斑内部没有层次」，也就是过曝。
 *
 * 一条**斜率连续**的软膝（下面这个有理式）比单纯 ``clamp`` 好在：
 *
 * - ``v <= knee`` 时完全线性，暗部与中段一点不动；
 * - 越过膝点后导数从 1 连续衰减到 0，渐近 ``ceiling``，不会在膝点画出折痕；
 * - 上界严格小于 1，给基底照明留出余量，「亮而不白」。
 *
 * ``knee`` 取 0.55：家用照度下灯芯本来就在 0.5–0.8 区间，膝点再高就压不住了。
 */
export const REGION_LIGHT_HIGHLIGHTS = Object.freeze({
  /** 线性段上界。低于它的亮度逐字保留（暗部/中段不动）。 */
  knee: 0.55,
  /** 渐近上限。严格小于 1，留出基底照明的余量。 */
  ceiling: 0.95,
})

/**
 * 高光肩部（CPU 版，与着色器里那几行逐字对应）。
 *
 * 存在的意义是让「膝点在哪、上界是多少、斜率是否连续」可以被断言，
 * 而不是只能靠肉眼看。
 */
export function regionHighlightShoulder(value: number, knee = REGION_LIGHT_HIGHLIGHTS.knee): number {
  if (!Number.isFinite(value) || value <= knee) return Number.isFinite(value) ? Math.max(0, value) : 0
  const ceiling = REGION_LIGHT_HIGHLIGHTS.ceiling
  const room = Math.max(ceiling - knee, 1e-6)
  return knee + (room * (value - knee)) / (value - knee + room)
}
