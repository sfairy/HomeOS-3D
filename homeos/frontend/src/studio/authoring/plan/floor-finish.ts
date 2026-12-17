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

import { clamp } from '@homeos/shared/math/clamp'
import { enclosedCourtyardPolygons, validHole, validLoop } from './courtyard-geometry'
import {
  distance as geometryDistance,
  pointInPolygon as geometryPointInPolygon,
  polygonArea as geometryPolygonArea,
  projectPointToSegment as geometryProjectPointToSegment,
  subtractPolygonLoops as geometrySubtractPolygonLoops,
  tracePartitionedPolygonLoops as geometryTracePartitionedPolygonLoops,
} from './geometry'

/** 一档色档对应的明度偏移（相对 1.0 的乘数）。±5 档 → 约 ±30%。 */
const FLOOR_TONE_STEP = 0.06

/** 每种铺面的基线参数。`theme` 没有自己的基线：它由场景风格决定。 */
type FloorFinishProfile = {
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
const FLOOR_FINISH_PROFILES: Readonly<Record<FloorToneKind, FloorFinishProfile>> = Object.freeze({
  wood: { texture: 'floor-wood', tileRepeat: 1, roughness: 0.72, brightness: 1 },
  tile: { texture: 'floor-tile', tileRepeat: 2, roughness: 0.38, brightness: 1 },
})

/**
 * `theme` 铺面在各场景风格下的落点。
 *
 * 三种风格都落到「木地板」，但基线明度不同：暖阳原木整体偏暖亮，自然木语偏中性。
 * 没登记的风格回落到 `default`（与「未知风格按默认渲染」的既有口径一致）。
 */
const THEME_FLOOR_BY_SCENE_STYLE: Readonly<Record<string, { kind: FloorToneKind; brightness: number }>> = Object.freeze(
  {
    default: { kind: 'wood', brightness: 1 },
    'warm-wood': { kind: 'wood', brightness: 1.08 },
    'natural-wood': { kind: 'wood', brightness: 0.94 },
  },
)

/** 该铺面是否允许调深浅（`theme` 由场景风格决定，不给用户调）。 */
function floorFinishSupportsTone(finish: FloorFinish): boolean {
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
function floorToneBrightness(tone: number, baseLightness = 0): number {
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
function floorToneCompressionRatio(baseLightness = 0): number {
  const headroom = (1 - baseLightness - 0.029) * 100,
    allowedMaxTone = Math.max(FLOOR_TONE_LINEAR_LIMIT, Math.min(FLOOR_TONE_LIMIT, headroom))
  return Number(((allowedMaxTone - FLOOR_TONE_LINEAR_LIMIT) / (FLOOR_TONE_LIMIT - FLOOR_TONE_LINEAR_LIMIT)).toFixed(4))
}

/** 最终材质参数：铺面基线 × 场景风格亮度 × 色档亮度。 */
type FloorMaterialParams = FloorFinishProfile & {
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
function floorMaterialParams(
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

/** 当前楼层的地面空洞：楼板开口 + 被房间闭合轮廓包住的庭院铺装。 */
export function floorRegionVoids(sceneItems: any, roomLoops: any, pixelsPerMeter: any) {
  const items = Array.isArray(sceneItems) ? sceneItems : []
  return {
    openings: items
      .filter((item: any) => item?.type === 'flooropening')
      .map((item: any) => floorOpeningPolygon(item, pixelsPerMeter)),
    courtyards: enclosedCourtyardPolygons(items, roomLoops || [], pixelsPerMeter),
  }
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
const FLOOR_FINISHES = Object.freeze(['theme', 'wood', 'tile'] as const)

export type FloorFinish = (typeof FLOOR_FINISHES)[number]

/**
 * 色档挂载的主题。与后端 `FLOOR_TONE_STYLES` 逐项一致。
 *
 * 色档是**分区级 × 主题级**：同一块地面在三种风格下各存一档，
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
const FLOOR_TONE_LINEAR_LIMIT = 5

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
  /** 地面高差（厘米，-300..300，对应上下最多 3 米）；缺省 0 不落盘。 */
  levelCm?: number
  /**
   * 分区级色档（同口径）：每种主题一个档位，缺省 0。
   *
   * 只写「用户真正调过」的键：`0` 与缺省等价，写满三键只会把文档撑大。
   */
  tones?: Partial<Record<FloorToneStyle, number>>
}

/** 单层色档：旧口径（`wood` / `tile` 各一个），只用于读取老文档。 */
type FloorTone = Record<FloorToneKind, number>

/** 一块分区的完整三主题色档（读取时补齐缺省 0，不落盘）。 */
type FloorRegionTones = Record<FloorToneStyle, number>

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

function finiteNumber(value: unknown, fallback = 0): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

/** 合法高差：-300..300 的整数厘米。 */
export const FLOOR_LEVEL_LIMIT_CM = 300
export function validFloorLevelCm(value: unknown): boolean {
  return typeof value === 'number' && Number.isInteger(value) && Math.abs(value) <= FLOOR_LEVEL_LIMIT_CM
}

function normalizeFinish(value: unknown): FloorFinish {
  return (FLOOR_FINISHES as readonly string[]).includes(String(value) as FloorFinish) ? (value as FloorFinish) : 'theme'
}

/** 环上的单个点：非对象 / 非有限数一律丢弃。 */
function ringPoint(rawPoint: unknown): FloorPoint | null {
  if (!rawPoint || typeof rawPoint !== 'object') return null
  const source = rawPoint as FloorPoint
  const x = clamp(finiteNumber(source.x, Number.NaN), -MAX_COORD, MAX_COORD)
  const y = clamp(finiteNumber(source.y, Number.NaN), -MAX_COORD, MAX_COORD)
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
function normalizeFloorRing(rawRing: unknown): FloorPoint[] | null {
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
  if (validFloorLevelCm(source.levelCm) && source.levelCm !== 0) region.levelCm = source.levelCm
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
    clamp(Math.round(finiteNumber(value, 0)), -FLOOR_TONE_LIMIT, FLOOR_TONE_LIMIT)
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
    clamp(Math.round(finiteNumber(source[style], 0)), -FLOOR_TONE_LIMIT, FLOOR_TONE_LIMIT)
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
 * 读取顺序（兼容口径）：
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

/** 一个分区最终要画的板。 */
type FloorRegionPlate = {
  regionId: string
  outline: FloorPoint[]
  holes: FloorPoint[][]
  /** 该分区实际使用的材质参数（明度/粗糙度/贴图键）。 */
  params: FloorMaterialParams
  /** 铺面类型，供渲染层挑贴图。 */
  finish: FloorFinish
  /** 分区高差（厘米），缺省 0。 */
  levelCm?: number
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
      regionId: region.id,
      outline: region.outline,
      holes: region.holes,
      finish: region.finish,
      ...(region.levelCm ? { levelCm: region.levelCm } : {}),
      params: floorMaterialParams(region.finish, tone, sceneStyle),
    }
  })
}

/* ────────────────────────────────────────────────────────────────────────────
 * 0.9.8 对齐：铺面几何裁切 / 盖板几何 / 楼板去顶 / 着色器色档材质
 * （`studio-floor-finish.js` + `studio-floor-regions.js#floorFinishLayers`）。
 * ──────────────────────────────────────────────────────────────────────────── */

export type FloorFinishLayer = {
  kind: FloorFinish
  regionId?: string
  loops: FloorPoint[][]
}

/** 该场景风格是否启用自定义铺面色档（与上游 `supportsFloorTone` 同名同义）。 */
export function supportsFloorTone(sceneStyle: string): boolean {
  return (FLOOR_TONE_STYLES as readonly string[]).includes(sceneStyle)
}

/** 铺面类型 → 色档材质类别（`theme` 也按木地板处理，与上游一致）。 */
export function floorToneKind(finish: FloorFinish): FloorToneKind {
  return finish === 'tile' ? 'tile' : 'wood'
}

/**
 * 分区色档读取（对齐上游 `floorRegionTone`）：
 * 分区自己的 `tones[style]` 优先；旧文档回落到楼层级 `floorFinishTones[style][kind]`。
 */
export function floorRegionTone(
  floorRecord: any,
  style: string,
  kind: FloorToneKind,
  regionTones?: Partial<Record<FloorToneStyle, number>> | null,
): number {
  const own = regionTones?.[style as FloorToneStyle]
  if (typeof own === 'number' && Number.isFinite(own)) return clampFloorTone(own)
  const legacy = floorRecord?.floorFinishTones?.[style]?.[kind]
  if (typeof legacy === 'number' && Number.isFinite(legacy)) return clampFloorTone(legacy)
  return 0
}

type FinishEdge = {
  record: any
  start: FloorPoint
  end: FloorPoint
  length: number
  minX: number
  maxX: number
  minY: number
  maxY: number
}

const FINISH_EPSILON = 1e-5
const FINISH_SNAP = FINISH_EPSILON * 8

function flattenRegionLoops(regions: ReadonlyArray<any>): FloorPoint[][] {
  return regions.flatMap((region) => [region.outline, ...(region.holes || [])])
}

function insideAnyLoop(point: FloorPoint, loops: ReadonlyArray<any> | undefined, tolerance = FINISH_EPSILON): boolean {
  return (loops || []).some((loop) => geometryPointInPolygon(point, loop, tolerance))
}

function insideRegion(point: FloorPoint, region: any): boolean {
  return (
    geometryPointInPolygon(point, region.outline, FINISH_EPSILON) &&
    !(region.holes || []).some((hole: FloorPoint[]) => geometryPointInPolygon(point, hole, FINISH_EPSILON))
  )
}

function regionAtPoint(point: FloorPoint, regions: ReadonlyArray<any>): any | undefined {
  return [...regions].reverse().find((region) => insideRegion(point, region))
}

/** 把合法环的点吸附到邻近边界点（上游 `_`）。 */
function snapRegionLoops(
  regions: ReadonlyArray<any>,
  mapPoint: (point: FloorPoint, loop: FloorPoint[], index: number, region: any) => FloorPoint,
): any[] {
  function snapLoop(loop: FloorPoint[], region: any): FloorPoint[] {
    const snapped = loop.map((point, index) => mapPoint(point, loop, index, region))
    return snapped.some((point, index) => point.x !== loop[index]!.x || point.y !== loop[index]!.y) ? snapped : loop
  }
  return regions.map((region) => {
    const outline = snapLoop(region.outline, region),
      holes = (region.holes || []).map((hole: FloorPoint[]) => snapLoop(hole, region))
    if (outline === region.outline && holes.every((hole: FloorPoint[], index: number) => hole === region.holes[index]))
      return region
    if (
      !validLoop(outline) ||
      !holes.every((hole: FloorPoint[], index: number) => validHole(hole, outline, holes.slice(0, index)))
    )
      return region
    return { ...region, outline, holes }
  })
}

/** 把区域点吸附到另一组边界环上（上游 `j`：只吸附到最近且距离 ≤ 8e-5 的顶点/线段）。 */
function snapRegionsToBoundaries(
  regions: ReadonlyArray<any>,
  boundaryLoops: ReadonlyArray<any>,
  otherLoops: ReadonlyArray<any>,
): any[] {
  if (!regions.length) return [...regions]
  const edges = [...boundaryLoops, ...otherLoops].flatMap((loop: FloorPoint[]) =>
    loop.map((start: FloorPoint, index: number) => [start, loop[(index + 1) % loop.length]] as const),
  )
  function nearest(point: FloorPoint): FloorPoint {
    let nearestDistance = FINISH_SNAP,
      result = point
    for (const [vertex] of edges) {
      const vertexDistance = geometryDistance(point, vertex)
      if (vertexDistance < nearestDistance) (nearestDistance = vertexDistance), (result = vertex)
    }
    if (result !== point) return result
    for (const [start, end] of edges) {
      const projection = geometryProjectPointToSegment(point, start, end)
      if (projection.distance < nearestDistance) (nearestDistance = projection.distance), (result = projection.point)
    }
    return result
  }
  return snapRegionLoops(regions, nearest)
}

/** 把区域点吸附到其他区域的边上（上游 `w`：只吸附到线段内部且不破坏共线邻点）。 */
function snapRegionsToOtherEdges(regions: ReadonlyArray<any>): any[] {
  const edges: FinishEdge[] = regions.flatMap((region: any) =>
    flattenRegionLoops([region]).flatMap((loop) =>
      loop.map((start: FloorPoint, index: number) => {
        const end = loop[(index + 1) % loop.length]!,
          length = geometryDistance(start, end)
        return {
          record: region,
          start,
          end,
          length,
          minX: Math.min(start.x, end.x) - FINISH_SNAP,
          maxX: Math.max(start.x, end.x) + FINISH_SNAP,
          minY: Math.min(start.y, end.y) - FINISH_SNAP,
          maxY: Math.max(start.y, end.y) + FINISH_SNAP,
        }
      }),
    ),
  )
  return snapRegionLoops(regions, (point, loop, index, region) => {
    const previous = loop[(index + loop.length - 1) % loop.length]!,
      next = loop[(index + 1) % loop.length]!,
      neighbors = [previous, next]
    let nearestPoint = point,
      nearestLength = 0
    for (const edge of edges) {
      if (
        edge.record === region ||
        edge.length <= nearestLength ||
        point.x < edge.minX ||
        point.x > edge.maxX ||
        point.y < edge.minY ||
        point.y > edge.maxY
      )
        continue
      const projection = geometryProjectPointToSegment(point, edge.start, edge.end)
      if (projection.distance > FINISH_SNAP) continue
      if (Math.min(projection.t, 1 - projection.t) * edge.length <= FINISH_SNAP) continue
      const collinear = neighbors.some(
        (neighbor) =>
          Math.abs(
            (edge.end.x - edge.start.x) * (neighbor.y - point.y) - (edge.end.y - edge.start.y) * (neighbor.x - point.x),
          ) <=
          edge.length * FINISH_SNAP * 2,
      )
      if (collinear) continue
      nearestPoint = projection.point
      nearestLength = edge.length
    }
    return nearestPoint
  })
}

/**
 * 铺面层裁切（上游 `floorFinishLayers`）：
 * 用房间轮廓裁掉庭院、楼板洞口和分区重叠，返回每块铺面（含未分区 `theme`）的闭合盖板环。
 * 所有坐标与传入 `footprints` 同空间（本项目为户型像素坐标，调用方再换算到世界米）。
 */
export function floorFinishLayers(
  footprints: ReadonlyArray<FloorPoint[]>,
  voids: {
    rooms?: ReadonlyArray<FloorPoint[]>
    openings?: ReadonlyArray<FloorPoint[]>
    courtyards?: ReadonlyArray<FloorPoint[]>
  },
  rawRegions: ReadonlyArray<FloorRegion>,
): FloorFinishLayer[] {
  if (!footprints?.length || !rawRegions?.length) return []
  const regions = normalizeFloorRegions(rawRegions)
  if (!regions.length) return []
  const rooms = voids.rooms || [],
    openings = voids.openings || [],
    courtyards = voids.courtyards || []
  const sumArea = (loops: ReadonlyArray<FloorPoint[]>) =>
    loops.reduce((sum, loop) => sum + geometryPolygonArea(loop), 0)
  const inFootprint = (point: FloorPoint) => insideAnyLoop(point, footprints) && !insideAnyLoop(point, openings)
  let footprintArea: number | undefined

  function buildLayers(activeRegions: ReadonlyArray<FloorRegion>): FloorFinishLayer[] {
    const sourceLoops = [...footprints, ...openings, ...courtyards, ...flattenRegionLoops(activeRegions)],
      partitioned = geometryTracePartitionedPolygonLoops(
        sourceLoops,
        (point) => {
          if (!inFootprint(point)) return null
          if (insideAnyLoop(point, courtyards)) return null
          return regionAtPoint(point, activeRegions) || 'theme'
        },
        FINISH_EPSILON,
      )
    const layers: FloorFinishLayer[] = []
    for (const region of activeRegions) {
      const loops = partitioned.get(region)
      if (loops) layers.push({ kind: floorToneKind(region.finish), regionId: region.id, loops })
    }
    if (!layers.length) return []
    const themeLoops = partitioned.get('theme')
    if (themeLoops) layers.unshift({ kind: 'theme', loops: themeLoops })
    footprintArea ??= sumArea(geometrySubtractPolygonLoops(footprints, openings, FINISH_EPSILON))
    const coveredArea = layers.reduce((sum, layer) => sum + sumArea(layer.loops), 0)
    if (footprintArea > 0 && Math.abs(footprintArea - coveredArea) <= Math.max(0.001, footprintArea * 1e-6))
      return layers
    return []
  }

  const snapped = snapRegionsToBoundaries(regions, rooms, footprints),
    layers = buildLayers(snapped)
  return layers.length || snapped.length < 2 ? layers : buildLayers(snapRegionsToOtherEdges(snapped))
}

/** 去掉挤出楼板的顶面（z === 0 的三角形），避免与铺面盖板 z-fighting。 */
export function floorSlabWithoutTop(three: any, geometry: any): any {
  const position = geometry.getAttribute('position'),
    keptIndices: number[] = []
  for (let triangleIndex = 0; triangleIndex < position.count; triangleIndex += 3)
    if (
      position.getZ(triangleIndex) !== 0 ||
      position.getZ(triangleIndex + 1) !== 0 ||
      position.getZ(triangleIndex + 2) !== 0
    )
      keptIndices.push(triangleIndex, triangleIndex + 1, triangleIndex + 2)
  const stripped = new three.BufferGeometry()
  for (const [attributeName, attribute] of Object.entries(geometry.attributes) as [string, any][]) {
    const values = new attribute.array.constructor(keptIndices.length * attribute.itemSize)
    for (const [keptIndex, sourceVertexIndex] of keptIndices.entries()) {
      const sourceOffset = sourceVertexIndex * attribute.itemSize
      values.set(
        attribute.array.subarray(sourceOffset, sourceOffset + attribute.itemSize),
        keptIndex * attribute.itemSize,
      )
    }
    stripped.setAttribute(attributeName, new three.BufferAttribute(values, attribute.itemSize, attribute.normalized))
  }
  geometry.dispose()
  return stripped
}

/** 铺面顶盖几何：翻转三角形绕序并把法线压到 -Z（旋转后朝上）。 */
export function floorTopGeometry(three: any, shapes: any): any {
  const geometry = new three.ShapeGeometry(shapes),
    index = geometry.index.array
  for (let triangleIndex = 0; triangleIndex < index.length; triangleIndex += 3) {
    const secondIndex = index[triangleIndex + 1]
    index[triangleIndex + 1] = index[triangleIndex + 2]
    index[triangleIndex + 2] = secondIndex
  }
  const normal = geometry.getAttribute('normal')
  for (let vertexIndex = 0; vertexIndex < normal.count; vertexIndex += 1) normal.setZ(vertexIndex, -1)
  return geometry
}

const FLOOR_FINISH_MATERIALS = new WeakMap<any, { offset: number; update: (tone: number) => void }>()

/** 运行时更新铺面材质色档（不重建几何）。 */
export function setFloorFinishTone(material: any, tone: number): boolean {
  const entry = FLOOR_FINISH_MATERIALS.get(material)
  if (!entry || entry.offset === tone) return false
  entry.update(tone)
  entry.offset = tone
  return true
}

export function createFloorFinishMaterial(
  three: any,
  finish: FloorFinish,
  sceneStyle: string,
  baseMaterial: any,
  initialTone = 0,
): any {
  const naturalWood = sceneStyle === 'natural-wood'
  let material: any, cacheKey: string
  if (naturalWood) {
    if (finish === 'tile') {
      material = new three.MeshStandardMaterial({
        color: 12429190,
        roughness: 0.87,
        metalness: 0,
        emissive: 12429190,
        emissiveIntensity: 0.008,
      })
      material.onBeforeCompile = (shader: any) => {
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nvarying vec2 hbTilePosition;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nhbTilePosition = position.xy;')
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying vec2 hbTilePosition;')
          .replace(
            '#include <color_fragment>',
            `#include <color_fragment>
        vec2 tilePosition = hbTilePosition + vec2(.28, .17);
        vec2 cell = fract(tilePosition / .6) * .6;
        vec2 edge = min(cell, .6 - cell);
        vec2 pixelWidth = max(fwidth(tilePosition), vec2(.0001));
        vec2 seam = (1. - smoothstep(vec2(.0016), vec2(.0016) + pixelWidth, edge))
          * min(vec2(1.), .009 / pixelWidth);
        diffuseColor.rgb *= 1. - max(seam.x, seam.y) * .105;
      `,
          )
      }
      cacheKey = 'studio-floor-ceramic-tone-v1'
    } else {
      material = baseMaterial.clone()
      material.onBeforeCompile = baseMaterial.onBeforeCompile
      cacheKey = `${baseMaterial.customProgramCacheKey()}|studio-floor-tone-v1`
    }
  } else {
    material = new three.MeshStandardMaterial({
      color: baseMaterial.color,
      roughness: baseMaterial.roughness,
      metalness: baseMaterial.metalness,
      emissiveIntensity: baseMaterial.emissiveIntensity,
    })
    cacheKey = 'studio-floor-solid-tone-v1'
  }
  const baseColor = material.color.clone(),
    emissiveDelta = !naturalWood && finish === 'tile' ? 0.029 : 0,
    headroom = 1 - baseColor.getHSL({}, three.SRGBColorSpace).l - (naturalWood ? 0 : 0.029),
    allowedMaxTone = (Math.max(5, Math.min(20, headroom * 100)) - 5) / 15,
    shiftTone = (tone: number) => {
      const compressedTone = tone > 5 ? 5 + (tone - 5) * allowedMaxTone : tone
      return shiftColor(three, baseColor, emissiveDelta + compressedTone / 100)
    },
    toneColor = shiftTone(initialTone),
    neutralColor = shiftTone(0),
    colorUniform = {
      value: new three.Vector3(
        toneColor.r / neutralColor.r,
        toneColor.g / neutralColor.g,
        toneColor.b / neutralColor.b,
      ),
    },
    tintUniform = { value: new three.Vector3(1, 1, 1) },
    originalOnBeforeCompile = material.onBeforeCompile
  material.color.copy(toneColor)
  if (!naturalWood || finish === 'tile') material.emissive.copy(toneColor)
  material.onBeforeCompile = function onFloorFinishCompile(this: any, shader: any, renderer: any) {
    originalOnBeforeCompile.call(this, shader, renderer)
    shader.uniforms.hbFloorFinishTone = tintUniform
    shader.uniforms.hbFloorFinishThemeTone = colorUniform
    shader.fragmentShader =
      'uniform vec3 hbFloorFinishTone;\n' +
      shader.fragmentShader
        .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= hbFloorFinishTone;')
        .replace(
          '#include <emissivemap_fragment>',
          '#include <emissivemap_fragment>\ntotalEmissiveRadiance *= hbFloorFinishTone;',
        )
  }
  material.customProgramCacheKey = () => cacheKey
  FLOOR_FINISH_MATERIALS.set(material, {
    offset: initialTone,
    update(tone: number) {
      const nextColor = shiftTone(tone)
      tintUniform.value.set(nextColor.r / toneColor.r, nextColor.g / toneColor.g, nextColor.b / toneColor.b)
      colorUniform.value.set(nextColor.r / neutralColor.r, nextColor.g / neutralColor.g, nextColor.b / neutralColor.b)
    },
  })
  return material
}

function shiftColor(three: any, baseColor: any, delta: number): any {
  const shifted = baseColor.clone()
  if (delta) {
    const { h, s, l } = shifted.getHSL({}, three.SRGBColorSpace)
    shifted.setHSL(h, s, Math.max(0, Math.min(1, l + delta)), three.SRGBColorSpace)
  }
  return shifted
}
