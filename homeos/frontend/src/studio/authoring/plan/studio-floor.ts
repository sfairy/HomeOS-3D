import { buildUnderfloorHeatingPaths } from '../scene/studio-underfloor-heating'

/**
 * 地面铺面的**材质参数**（`studio-floor-finish.js`）。
 *
 * 三层数据，刻意分开：
 *
 * 1. **铺面类型**（`theme` / `wood` / `tile`）—— 决定用哪套贴图与明度基线；
 * 2. **色档**（`-20..20`）—— 同层同 `toneKind` 的分区共用一个档位（见 `studio-floor-regions.ts`）；
 * 3. **主题**（`default` / `warm-wood` / `natural-wood`）—— `theme` 铺面跟随它。
 *
 * 深浅的实现不是换贴图，而是在**同一张贴图上调明度**：换贴图会让相邻分区出现
 * 纹理错位（木纹对不上），而明度调整在视觉上等价于「同一批木料的不同深浅」。
 *
 * 本模块只产出**数值**（明度偏移、粗糙度、砖缝参数），不碰 three —— 这样
 * 「±5 档到底差多少」「哪种铺面支持调深浅」可以直接断言。
 */

/** 一档色档对应的明度偏移（相对 1.0 的乘数）。±5 档 → 约 ±30%。 */
export const FLOOR_TONE_STEP = 0.06

/** 每种铺面的基线参数。`theme` 没有自己的基线：它由场景风格决定。 */
export type FloorFinishProfile = {
  /** 贴图资源 id（由资源层解析成 URL；这里是稳定键）。 */
  texture: string
  /** 纹理在 1m × 1m 内的重复次数（木地板条 vs 瓷砖）。 */
  tileRepeat: number
  /** 基线粗糙度（木地板更哑光，瓷砖更亮）。 */
  roughness: number
  /** 基线明度乘数。 */
  brightness: number
}

/** 木地板与瓷砖的基线。 */
export const FLOOR_FINISH_PROFILES: Readonly<Record<FloorToneKind, FloorFinishProfile>> = Object.freeze({
  wood: { texture: 'floor-wood', tileRepeat: 1, roughness: 0.72, brightness: 1 },
  tile: { texture: 'floor-tile', tileRepeat: 2, roughness: 0.38, brightness: 1 },
})

/**
 * `theme` 铺面在各场景风格下的落点。
 *
 * 三种风格都落到「木地板」，但基线明度不同：暖阳原木整体偏暖亮，自然木语偏中性。
 * 没登记的风格回落到 `default`（与「未知风格按默认渲染」的既有口径一致）。
 */
export const THEME_FLOOR_BY_SCENE_STYLE: Readonly<Record<string, { kind: FloorToneKind; brightness: number }>> =
  Object.freeze({
    default: { kind: 'wood', brightness: 1 },
    'warm-wood': { kind: 'wood', brightness: 1.08 },
    'natural-wood': { kind: 'wood', brightness: 0.94 },
  })

/** 该铺面是否允许调深浅（`theme` 由场景风格决定，不给用户调）。 */
export function floorFinishSupportsTone(finish: FloorFinish): boolean {
  return finish === 'wood' || finish === 'tile'
}

/** 铺面对应的色档键（`theme` 跟随它的落点）。 */
export function floorFinishToneKind(finish: FloorFinish, sceneStyle: string): FloorToneKind {
  if (finish === 'wood' || finish === 'tile') return finish
  return THEME_FLOOR_BY_SCENE_STYLE[sceneStyle]?.kind ?? 'wood'
}

/** 夹取并取整色档。 */
export function clampFloorTone(tone: unknown): number {
  const parsed = Number(tone)
  if (!Number.isFinite(parsed)) return 0
  return Math.max(-FLOOR_TONE_LIMIT, Math.min(FLOOR_TONE_LIMIT, Math.round(parsed)))
}

/**
 * 色档 → 明度乘数（0 档为 1，正档更亮、负档更暗）。
 *
 * `+5` 以内与完全一致（`1 + tone × 0.06`）。超过 `+5` 时按基色剩余亮度压缩：
 * 瓷砖的基色本来就亮，再线性加 15 档会把砖缝一起推成白色，纹理消失。
 *
 * @param baseLightness 基色 HSL 明度（0–1，缺省 0 表示「按满量程线性」）。
 */
export function floorToneBrightness(tone: number, baseLightness = 0): number {
  const clampedTone = clampFloorTone(tone),
    compressedTone =
      clampedTone > FLOOR_TONE_LINEAR_LIMIT
        ? FLOOR_TONE_LINEAR_LIMIT + (clampedTone - FLOOR_TONE_LINEAR_LIMIT) * floorToneCompressionRatio(baseLightness)
        : clampedTone
  return Number((1 + compressedTone * FLOOR_TONE_STEP).toFixed(4))
}

/**
 * `+5` 以上的压缩比（0–1）：基色越亮，可用余量越小。
 *
 * 上游口径：`headroom = (1 − L − 0.029) × 100`（0.029 是瓷砖砖缝的暗部偏移），
 * 夹到 `[5, 20]` 后再摊到 15 档上。基色亮度未知时取 0 → 余量顶格 → 压缩比 1（纯线性）。
 */
export function floorToneCompressionRatio(baseLightness = 0): number {
  const headroom = (1 - baseLightness - 0.029) * 100,
    allowedMaxTone = Math.max(FLOOR_TONE_LINEAR_LIMIT, Math.min(FLOOR_TONE_LIMIT, headroom))
  return Number(((allowedMaxTone - FLOOR_TONE_LINEAR_LIMIT) / (FLOOR_TONE_LIMIT - FLOOR_TONE_LINEAR_LIMIT)).toFixed(4))
}

/** 最终材质参数：铺面基线 × 场景风格亮度 × 色档亮度。 */
export type FloorMaterialParams = FloorFinishProfile & {
  /** 最终明度乘数（已合成三者）。 */
  brightness: number
  /** 是否使用了自定义色档（供 UI 显示「已调整」）。 */
  toned: boolean
}

/**
 * 算出一个分区实际使用的材质参数。
 *
 * @param finish        分区铺面
 * @param tone          该分区所在层、该 `toneKind` 的色档
 * @param sceneStyle    当前场景风格（只影响 `theme` 铺面）
 * @param baseLightness 基色 HSL 明度（0–1）；只有 `+5` 以上会用到，用于压缩亮部增量
 */
export function floorMaterialParams(
  finish: FloorFinish,
  tone: number,
  sceneStyle = 'default',
  baseLightness = 0,
): FloorMaterialParams {
  const toneKind = floorFinishToneKind(finish, sceneStyle)
  const profile = FLOOR_FINISH_PROFILES[toneKind]
  const themeBrightness = finish === 'theme' ? (THEME_FLOOR_BY_SCENE_STYLE[sceneStyle]?.brightness ?? 1) : 1
  const toneValue = floorFinishSupportsTone(finish) ? clampFloorTone(tone) : 0
  return {
    ...profile,
    brightness: Number(
      (profile.brightness * themeBrightness * floorToneBrightness(toneValue, baseLightness)).toFixed(4),
    ),
    toned: floorFinishSupportsTone(finish) && toneValue !== 0,
  }
}

/**
 * 铺面切换时的色档处理（§3.2 的「缺省即旧行为」）。
 *
 * 从 `theme` 切到 `wood` / `tile`：沿用当前层该 `toneKind` 的色档（用户的深浅偏好已表达过）。
 * 切回 `theme`：色档不再生效，但**不清零** —— 用户可能只是临时看一眼默认铺面。
 */
export function floorToneForFinish(
  tones: Readonly<Record<FloorToneKind, number>>,
  finish: FloorFinish,
  sceneStyle = 'default',
): number {
  if (!floorFinishSupportsTone(finish)) return 0
  return clampFloorTone(tones[floorFinishToneKind(finish, sceneStyle)])
}

/**
 * 上游导出名别名（`studio-floor-finish.js`）。
 *
 * 本项目的边界是「纯函数只出参数，three 构造留在渲染层」，所以下面四个函数
 * 都返回**描述**而不是 three 对象。名字保留是为了让排障时能按上游名检索到。
 */
export const createFloorFinishMaterial = floorMaterialParams

/** 「去掉顶面的整板」（`floorSlabWithoutTop`）：分区铺面时隐藏原整板顶面。 */
export function floorSlabWithoutTop<T extends { userData?: Record<string, unknown> }>(slab: T): T {
  const userData = (slab.userData ??= {})
  userData.regionReceiverKind = 'floor'
  userData.slabTopVisible = false
  return slab
}

/** 分区板的顶面几何描述（`floorTopGeometry`）：环 + 洞 + 色档参数。 */
export function floorTopGeometry(
  outline: ReadonlyArray<{ x: number; y: number }>,
  holes: ReadonlyArray<ReadonlyArray<{ x: number; y: number }>> = [],
  finish: FloorFinish = 'theme',
  tone = 0,
  sceneStyle = 'default',
): {
  outline: Array<{ x: number; y: number }>
  holes: Array<Array<{ x: number; y: number }>>
  params: FloorMaterialParams
} {
  return {
    outline: outline.map((point) => ({ x: point.x, y: point.y })),
    holes: holes.map((ring) => ring.map((point) => ({ x: point.x, y: point.y }))),
    params: floorMaterialParams(finish, tone, sceneStyle),
  }
}

/**
 * 实心铺面色档（`setSolidFloorTone`）：返回某一档位下的参数，不改任何对象。
 *
 * 纯函数化是必须的：色档要参与撤销/重做与「按层聚合」，直接改材质会让这两条都失效。
 */
export function setSolidFloorTone(finish: FloorFinish, tone: number, sceneStyle = 'default'): FloorMaterialParams {
  return floorMaterialParams(finish, clampFloorTone(tone), sceneStyle)
}

export function floorOpeningPolygon(opening: any, scale: any) {
  const rotationRad = (opening.rotation * Math.PI) / 180,
    cosRotation = Math.cos(rotationRad),
    sinRotation = Math.sin(rotationRad),
    halfWidth = (opening.width * scale) / 2,
    halfDepth = (opening.depth * scale) / 2
  return [
    [-halfWidth, -halfDepth],
    [halfWidth, -halfDepth],
    [halfWidth, halfDepth],
    [-halfWidth, halfDepth],
  ].map(([localX, localY]) => ({
    x: opening.x + localX * cosRotation - localY * sinRotation,
    y: opening.y + localX * sinRotation + localY * cosRotation,
  }))
}

/**
 * 室内地面分区（`studio-floor-regions.js`）。
 *
 * 一份户型里每个楼层可把地面切成若干**分区**，每块选一种铺面：
 * - `theme`：跟随场景风格（暖阳原木 / 自然木语…）；
 * - `wood`：原色木地板；
 * - `tile`：浅色瓷砖。
 *
 * 铺面深浅（tone）与分区**不是一对一**：同层同 `toneKind`（`wood` / `tile`）的分区
 * **共用一个色档** —— 这正是绘制面板上「本层使用同一色档的分区一起调整」的含义。
 * 所以色档单独存成 `floorFinishTones`，而不是挂在每个分区上。
 *
 * 几何约定与户型一致：点坐标为**户型像素坐标**（`{x, y}`），单位与墙体一致，由
 * `pixelsPerMeter` 换算。`outline` 是外环，`holes` 是洞口环（与地板多边形同向约定）。
 *
 * 本模块只做**纯数据**：跑不了 three，可在 node 里直接断言（`check:scene-payload`）。
 */

/** 可选铺面。顺序即 UI 顺序。 */
export const FLOOR_FINISHES = Object.freeze(['theme', 'wood', 'tile'] as const)

export type FloorFinish = (typeof FLOOR_FINISHES)[number]

/**
 * 色档挂载的主题。与后端 `FLOOR_TONE_STYLES` 逐项一致。
 *
 * 0.9.1 起色档是**分区级 × 主题级**：同一块地面在三种风格下各存一档，
 * 切换风格不会互相覆盖（旧口径是楼层级 `{wood,tile}`，两种铺面各一档）。
 * `default` 是「默认风格」，`warm-wood` / `natural-wood` 是另外两套主题。
 */
export const FLOOR_TONE_STYLES = Object.freeze(['default', 'warm-wood', 'natural-wood'] as const)

export type FloorToneStyle = (typeof FLOOR_TONE_STYLES)[number]

/**
 * 色档上下限（`-20..20`，0 为「默认」）。
 *
 * 从 ±5 扩到 ±20：+5 以内仍是线性明度（`FLOOR_TONE_STEP` 一档 6%），
 * 超过 +5 之后按「基色剩余亮度」压缩，避免瓷砖被推到纯白而把砖缝吃掉
 * （见 `floorToneCompressionRatio`）。下限不压缩：越暗越不会丢纹理。
 */
export const FLOOR_TONE_LIMIT = 20

/** 线性区上界：`0..5` 一档 6%，与完全一致。 */
export const FLOOR_TONE_LINEAR_LIMIT = 5

/** 只有木地板与瓷砖允许调深浅；`theme` 的深浅由场景风格决定。 */
export type FloorToneKind = Exclude<FloorFinish, 'theme'>

export type FloorPoint = { x: number; y: number }

export type FloorRegion = {
  /** 稳定 id（`floor-region-…`），用于选中/撤销/切分后引用。 */
  id: string
  /** 铺面类型。 */
  finish: FloorFinish
  /** 外环；至少 3 点，闭合由渲染端补齐。 */
  outline: FloorPoint[]
  /** 洞口环；空数组表示没有洞。 */
  holes: FloorPoint[][]
  /**
   * 分区级色档（0.9.1 口径）：每种主题一个档位，缺省 0。
   *
   * 只写「用户真正调过」的键：`0` 与缺省等价，写满三键只会把文档撑大。
   */
  tones?: Partial<Record<FloorToneStyle, number>>
}

/** 单层色档：旧口径（`wood` / `tile` 各一个），只用于读取老文档。 */
export type FloorTone = Record<FloorToneKind, number>

/** 一块分区的完整三主题色档（读取时补齐缺省 0，不落盘）。 */
export type FloorRegionTones = Record<FloorToneStyle, number>

/** 单区块允许的最大点数（防外部注入撑爆载荷）。 */
const MAX_RING_POINTS = 512
/** 单层允许的最大分区数。 */
const MAX_REGIONS = 128
/** 单层允许的最大洞口环数。 */
const MAX_HOLES = 32
/** 坐标绝对值上限（米 × 像素/米 后仍在 float 安全范围）。 */
const MAX_COORD = 1e6

/** 分区 id 的合法形状：前端生成，后端按同一正则校验。 */
const REGION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/

export const floorToneKind = (finish: FloorFinish): FloorToneKind => (finish === 'tile' ? 'tile' : 'wood')

/** 该铺面是否允许调深浅。 */
export function supportsFloorTone(finish: FloorFinish): boolean {
  return finish === 'wood' || finish === 'tile'
}

export const DEFAULT_FLOOR_TONES: FloorTone = Object.freeze({ wood: 0, tile: 0 })

function finiteNumber(value: unknown, fallback = 0): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

function clampNumber(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value
}

function normalizeFinish(value: unknown): FloorFinish {
  return (FLOOR_FINISHES as readonly string[]).includes(String(value) as FloorFinish) ? (value as FloorFinish) : 'theme'
}

/** 环上的单个点：非对象 / 非有限数一律丢弃。 */
function ringPoint(rawPoint: unknown): FloorPoint | null {
  if (!rawPoint || typeof rawPoint !== 'object') return null
  const source = rawPoint as FloorPoint
  const x = clampNumber(finiteNumber(source.x, Number.NaN), -MAX_COORD, MAX_COORD)
  const y = clampNumber(finiteNumber(source.y, Number.NaN), -MAX_COORD, MAX_COORD)
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null
  return { x, y }
}

function samePoint(left: FloorPoint, right: FloorPoint): boolean {
  return Math.abs(left.x - right.x) < 1e-6 && Math.abs(left.y - right.y) < 1e-6
}

/** 闭合写法（首尾同点）在存储上统一去掉；只剩 3 点时不动（否则会退化成线段）。 */
function dropClosingPoint(points: FloorPoint[]): void {
  if (points.length <= 3) return
  const first = points[0]
  const last = points[points.length - 1]
  if (first && last && samePoint(first, last)) points.pop()
}

/** 环净化：丢弃非点项、夹取坐标、去掉连续重复点与首尾重合；点数不足 3 返回 null。 */
export function normalizeFloorRing(rawRing: unknown): FloorPoint[] | null {
  if (!Array.isArray(rawRing)) return null
  const points: FloorPoint[] = []
  for (const rawPoint of rawRing) {
    const point = ringPoint(rawPoint)
    if (!point) continue
    const previous = points[points.length - 1]
    if (previous && samePoint(previous, point)) continue
    points.push(point)
    if (points.length >= MAX_RING_POINTS) break
  }
  dropClosingPoint(points)
  return points.length >= 3 ? points : null
}

/** 洞口环集合净化：数量超限即停，非法环静默丢弃。 */
function normalizeHoles(rawHoles: unknown): FloorPoint[][] {
  if (!Array.isArray(rawHoles)) return []
  const holes: FloorPoint[][] = []
  for (const rawHole of rawHoles) {
    if (holes.length >= MAX_HOLES) break
    const hole = normalizeFloorRing(rawHole)
    if (hole) holes.push(hole)
  }
  return holes
}

/** 单块分区的净化；任何一处不合法返回 null（调用方静默丢弃）。 */
function normalizeRegion(rawRegion: unknown, seen: ReadonlySet<string>): FloorRegion | null {
  if (!rawRegion || typeof rawRegion !== 'object') return null
  const source = rawRegion as FloorRegion
  const id = String(source.id || '')
  if (!REGION_ID.test(id) || seen.has(id)) return null
  const outline = normalizeFloorRing(source.outline)
  if (!outline) return null
  const region: FloorRegion = {
    id,
    finish: normalizeFinish(source.finish),
    outline,
    holes: normalizeHoles(source.holes),
  }
  const tones = normalizeRegionTones(source.tones)
  if (hasNonZeroTone(tones)) region.tones = compactRegionTones(tones)
  return region
}

/**
 * 分区数组净化。非法条目**静默丢弃**（与场景负载其它部分一致：宁可少画一块，
 * 也不能让一份坏草稿让整层打不开）。
 */
export function normalizeFloorRegions(rawRegions: unknown): FloorRegion[] {
  if (!Array.isArray(rawRegions)) return []
  const seen = new Set<string>()
  const regions: FloorRegion[] = []
  for (const rawRegion of rawRegions) {
    if (regions.length >= MAX_REGIONS) break
    const region = normalizeRegion(rawRegion, seen)
    if (!region) continue
    seen.add(region.id)
    regions.push(region)
  }
  return regions
}

/** 色档净化：夹到 `±FLOOR_TONE_LIMIT` 并取整；缺省 0（不复用分区对象，避免共享引用）。 */
export function normalizeFloorTones(rawTones: unknown): FloorTone {
  const source = (rawTones && typeof rawTones === 'object' ? rawTones : {}) as Partial<FloorTone>
  const pick = (value: unknown): number =>
    clampNumber(Math.round(finiteNumber(value, 0)), -FLOOR_TONE_LIMIT, FLOOR_TONE_LIMIT)
  return { wood: pick(source.wood), tile: pick(source.tile) }
}

/**
 * 分区级色档净化：三主题各一档，缺省 0。
 *
 * 与旧口径的关键差别：这里**不按铺面类型分档**，一块分区在每种主题下各有一个值。
 * 非法值（非数、越界、非整数）一律夹取到合法区间，不抛错 —— 与分区几何的处理一致：
 * 坏草稿宁可降级，也不能让整层打不开。
 */
export function normalizeRegionTones(rawTones: unknown): FloorRegionTones {
  const source = (rawTones && typeof rawTones === 'object' ? rawTones : {}) as Partial<FloorRegionTones>
  const pick = (style: FloorToneStyle): number =>
    clampNumber(Math.round(finiteNumber(source[style], 0)), -FLOOR_TONE_LIMIT, FLOOR_TONE_LIMIT)
  return { default: pick('default'), 'warm-wood': pick('warm-wood'), 'natural-wood': pick('natural-wood') }
}

/** 是否有任一主题被调过（判断要不要落盘 `tones`）。 */
export function hasNonZeroTone(tones: FloorRegionTones): boolean {
  return FLOOR_TONE_STYLES.some((style) => tones[style] !== 0)
}

/**
 * 落盘用的紧凑形态：只保留非 0 的键。
 *
 * `0` 与「没有这个键」在读取侧等价，写满三键只会让每份文档多出两倍的无用字段。
 */
export function compactRegionTones(tones: FloorRegionTones): Partial<Record<FloorToneStyle, number>> {
  const compact: Partial<Record<FloorToneStyle, number>> = {}
  for (const style of FLOOR_TONE_STYLES) {
    const value = clampFloorTone(tones[style])
    if (value !== 0) compact[style] = value
  }
  return compact
}

/**
 * 一块分区在某主题下实际生效的色档。
 *
 * 读取顺序（0.9.1 的兼容口径）：
 * 1. 分区自己的 `tones[style]`（新口径）；
 * 2. 旧文档的楼层级 `floorFinishTones[toneKind]`（`theme` 铺面按风格落的那个档）；
 * 3. 0。
 */
export function regionToneForStyle(
  region: Pick<FloorRegion, 'tones' | 'finish'>,
  style: string,
  legacyTones: Partial<Record<FloorToneKind, number>> = {},
): number {
  const own = region.tones?.[(style as FloorToneStyle) || 'default']
  if (typeof own === 'number' && Number.isFinite(own)) return clampFloorTone(own)
  if (!floorFinishSupportsTone(region.finish)) return 0
  return clampFloorTone(legacyTones[floorFinishToneKind(region.finish, style)] ?? 0)
}

/**
 * 分区在 3D 里需要的「挖洞」层：返回该分区相对整层的洞口环。
 *
 * 目前分区不互挖，只有自身 holes；保留独立函数是为了让渲染端只依赖这里，
 * 将来支持「分区之间扣减」时改一处即可。
 */
export function floorRegionVoids(region: FloorRegion): FloorPoint[][] {
  return region.holes
}

/** 点是否落在环内（射线法，uv 坐标与场景同单位）。 */
export function floorRingContainsPoint(ring: readonly FloorPoint[], point: FloorPoint): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!
    const b = ring[j]!
    const intersects =
      a.y > point.y !== b.y > point.y && point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y || 1e-9) + a.x
    if (intersects) inside = !inside
  }
  return inside
}

/** 命中测试：先查外环再扣掉洞口。返回最上层命中的分区。 */
export function selectFloorRegion(regions: readonly FloorRegion[], point: FloorPoint): FloorRegion | null {
  for (let index = regions.length - 1; index >= 0; index--) {
    const region = regions[index]!
    if (!floorRingContainsPoint(region.outline, point)) continue
    if (region.holes.some((hole) => floorRingContainsPoint(hole, point))) continue
    return region
  }
  return null
}

/** 两套色档是否等价（保存前用于跳过无变化的写入）。 */
export function sameFloorTones(left: unknown, right: unknown): boolean {
  const a = normalizeRegionTones(left)
  const b = normalizeRegionTones(right)
  return FLOOR_TONE_STYLES.every((style) => a[style] === b[style])
}

/**
 * 铺面分层（`floorFinishLayers`）。
 *
 * 返回「一项铺面由哪几层组成」：底材 + 表层贴图键 + 是否可调深浅。
 * 上游返回 three 层对象；本项目返回**描述**，three 构造留在渲染层
 * （`plan/studio-floor-render.ts`），保证本模块可在 node 里断言。
 */
export function floorFinishLayers(finish: FloorFinish): Array<{ key: string; finish: FloorFinish; tone: boolean }> {
  const kind = floorToneKind(finish)
  return [
    { key: `${kind}:base`, finish, tone: false },
    { key: `${kind}:surface`, finish, tone: supportsFloorTone(finish) },
  ]
}

/**
 * 保存后「哪些分区/主题的色档变了」（`savedFloorToneChanges`）。
 *
 * 返回形如 `regionId@style` 的键，空数组表示没变。用途：只重建受影响的
 * 分区板，而不是整层地面 —— 与 `savedLightRangesOnlyChanged` 是同一类优化。
 *
 * 旧口径（楼层级 `{wood,tile}`）会折成 `*@style` 返回，让调用方照旧能触发重建。
 */
export function savedFloorToneChanges(previous: unknown, next: unknown): string[] {
  const changed: string[] = []
  const before = new Map<string, number>()
  const after = new Map<string, number>()
  for (const record of [previous, next]) {
    const target = record === previous ? before : after
    const floor = (record && typeof record === 'object' ? record : {}) as FloorRenderRecord
    for (const region of normalizeFloorRegions(floor.floorRegions)) {
      const tones = normalizeRegionTones(region.tones)
      for (const style of FLOOR_TONE_STYLES) target.set(`${region.id}@${style}`, tones[style])
    }
    const legacy = normalizeFloorTones(floor.floorFinishTones)
    for (const kind of Object.keys(legacy) as FloorToneKind[]) {
      target.set(`*@${kind}`, legacy[kind])
    }
  }
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    if ((before.get(key) ?? 0) !== (after.get(key) ?? 0)) changed.push(key)
  }
  return changed
}

/** 一个分区最终要画的板。 */
export type FloorRegionPlate = {
  outline: FloorPoint[]
  holes: FloorPoint[][]
  /** 该分区实际使用的材质参数（明度/粗糙度/贴图键）。 */
  params: FloorMaterialParams
  /** 铺面类型，供渲染层挑贴图。 */
  finish: FloorFinish
}

/** 楼层记录里本模块用到的字段（避免把整份 appCtx 类型拖进来）。 */
export type FloorRenderRecord = {
  floorRegions?: unknown
  floorFinishTones?: unknown
  underfloorHeating?: unknown
}

export function resolveFloorRegionPlates(
  floorRecord: FloorRenderRecord | null | undefined,
  sceneStyle = 'default',
): FloorRegionPlate[] | null {
  const regions = normalizeFloorRegions(floorRecord?.floorRegions)
  if (regions.length === 0) return null
  // 旧文档只有楼层级色档：读出来当兜底，新文档的分区自己有 `tones` 时优先用它。
  const legacyTones = normalizeFloorTones(floorRecord?.floorFinishTones)
  return regions.map((region) => {
    const tone = regionToneForStyle(region, sceneStyle, legacyTones)
    return {
      outline: region.outline,
      holes: region.holes,
      finish: region.finish,
      params: floorMaterialParams(region.finish, tone, sceneStyle),
    }
  })
}

/**
 * 色档是否会让同一 `toneKind` 的分区一起变 —— 供 UI 提示「本层一起调整」。
 *
 * 与 `floorFinishToneKind` 同口径：`theme` 铺面跟随场景风格落的那个档。
 */
export function sharedToneKindFor(plates: readonly FloorRegionPlate[], sceneStyle = 'default'): string[] {
  const kinds = new Set<string>()
  for (const plate of plates) kinds.add(floorFinishToneKind(plate.finish, sceneStyle))
  return [...kinds]
}

/** 盘管的一条折线（世界坐标，米）。 */
export type HeatingPolyline = { points: Array<{ x: number; z: number }> }

/**
 * 盘管折线：每个分区一段蛇形，转到世界坐标。
 *
 * 与分区板共用同一份 `floorRegions`，所以「切分区域后盘管自动跟着分成两套」，
 * 不需要额外同步逻辑。
 */
export function resolveHeatingPolylines(
  floorRecord: FloorRenderRecord | null | undefined,
  toWorld: (point: FloorPoint) => { x: number; z: number },
): HeatingPolyline[] {
  const regions = normalizeFloorRegions(floorRecord?.floorRegions)
  if (regions.length === 0) return []
  const segments = buildUnderfloorHeatingPaths(regions as readonly Pick<FloorRegion, 'outline'>[])
  return segments.map((segment) => ({
    points: [toWorld(segment.from), toWorld(segment.to)],
  }))
}

/**
 * 这一层是否该画盘管。
 *
 * 三个条件缺一不可：楼层开关打开、有分区、盘管段数为正（区域太小铺不下时为空）。
 */
export function shouldRenderHeating(floorRecord: FloorRenderRecord | null | undefined, polylineCount: number): boolean {
  return floorRecord?.underfloorHeating === true && polylineCount > 0
}
