/**
 * 本文件由 2 个模块合并而成（台账见 STRUCTURE-DECISIONS.md §9.2–9.4）。
 *
 * 合并依据：类型契约只被实现文件本身引用（唯一 importer），拆分已成空壳；且布局
 * store 本就直连实现，「store 不依赖实现」的约束早已不成立。原文件：
 *   - page-background.ts（类型契约）
 *   - page-background-impl.ts（预设表 / 归一化 / 取图地址）
 */
import { clampNumberWithFallback } from './format/numeric'

/* ===== 以下来自 page-background.ts ===== */
/**
 * 页面背景的**纯类型契约**。
 *
 * 放在 `shared/types` 的原因：布局配置（`UILayoutConfig.sidebarBackground`）在 store 层
 * 就要引用它，而 store 层不该依赖 `studio/**` 的实现。实现（预设表 / 归一化 / 取图）
 * 在 `kernel/page-background.ts`，这里只描述形状。
 */

/** 背景来源：内置预设 / 自选图片（用户素材）。 */
export type PageBackgroundSource = 'preset' | 'image'

/** 布局方式：铺满 / 自由（保留原位置与尺寸）。 */
export type PageBackgroundLayout = 'fill' | 'free'

/**
 * 组件的像素盒（自由布局）。
 *
 * 位置存在**组件自身 `position`** 上（px），检查器展示时才换算成百分比。
 */
export type PageBackgroundPosition = {
  x: number
  y: number
  width: number
  height: number
}

/**
 * 旧移植期文档的百分比盒（`properties.position`）。
 *
 * 移植时把位置放在 `properties.position`（0–100 的百分比），与
 * 「组件 `position` + 画布 px」不同。归一化保留它只为**读取旧备份**，新数据不写。
 */
export type PageBackgroundLegacyPosition = {
  x: number
  y: number
  width: number
  height: number
}

/** 一份页面背景配置（不含文档组件的 `id` / `type` / 组件 `position`）。 */
export type PageBackgroundConfig = {
  /** 展示名（检查器里的「备注」，≤128）。 */
  label?: string
  /** 字段名：`backgroundSource`（旧文档的 `source` 会被归一化折算）。 */
  backgroundSource: PageBackgroundSource
  /** 内置预设 id；`backgroundSource === 'preset'` 时生效。 */
  preset: string
  /** 用户图片素材 id；`backgroundSource === 'image'` 时生效。 */
  assetId: string
  /** 透明度 0–1（同口径）。 */
  opacity: number
  layoutMode: PageBackgroundLayout
  /** 只读兼容旧移植期文档；新数据把位置写在组件 `position` 上。 */
  legacyPosition?: PageBackgroundLegacyPosition
}

/* ===== 以下来自 page-background-impl.ts ===== */
/** 文档组件类型（主页面宿主）。 */
export const PAGE_BACKGROUND_TYPE = 'page-background'

/** 背景来源枚举（用于检查器渲染下拉/分段按钮）。 */
export const PAGE_BACKGROUND_SOURCES = ['preset', 'image'] as const

/** 布局方式枚举。 */
export const PAGE_BACKGROUND_LAYOUTS = ['fill', 'free'] as const

/** 内置预设 id → 中文名 → 图片名主干。顺序即选择器顺序。 */
export const PAGE_BACKGROUND_PRESETS = [
  ['default/grid', '经典网格', 'grid'],
  ['default/dots', '微光星尘', 'dots'],
  ['warm-wood/warm-sunlight', '暖阳微光', 'warm-sunlight'],
  ['warm-wood/warm-dusk', '暖阳暮色', 'warm-dusk'],
  ['natural-wood/warm-sunlight', '纸上林庭', 'paper-garden'],
  ['natural-wood/warm-dusk', '暮林静影', 'evening-garden'],
] as const

/** 默认预设（未显式指定时使用）。 */
export const DEFAULT_PAGE_BACKGROUND = 'default/grid'

/** 默认透明度：文档存 0–1，缺省即完全不透明。 */
export const DEFAULT_PAGE_BACKGROUND_OPACITY = 1

/** 纯类型契约在 `shared/types`（store 层也要引用），这里原样对外转出。 */

/** 文档组件形态：在纯配置之上多 `id` / `type`（主页面宿主使用）。 */
export type PageBackground = PageBackgroundConfig & {
  /** 文档组件 id；侧边栏宿主不使用。 */
  id?: string
  type?: typeof PAGE_BACKGROUND_TYPE
}

/** 预设 id 集合（用于快速判定）。 */
const PRESET_IDS = new Set<string>(PAGE_BACKGROUND_PRESETS.map(([id]) => id))

/** 备注长度上限（与后端 `panel/schema.py` 同口径）。 */
export const PAGE_BACKGROUND_LABEL_LIMIT = 128

/** 新建背景时的默认值（与模板 `create` 逐字段一致）。 */
export function createPageBackground(overrides: Partial<PageBackground> = {}): PageBackground {
  return {
    backgroundSource: 'preset',
    preset: DEFAULT_PAGE_BACKGROUND,
    assetId: '',
    opacity: DEFAULT_PAGE_BACKGROUND_OPACITY,
    layoutMode: 'fill',
    ...overrides,
  }
}

/**
 * 透明度归一化：文档是 0–1。
 *
 * 旧移植期文档写的是 0–100（`opacity: 60`），这里按「大于 1 即百分数」折算，
 * 避免导入旧备份后背景变成全透明。
 */
export function normalizePageBackgroundOpacity(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return DEFAULT_PAGE_BACKGROUND_OPACITY
  const ratio = parsed > 1 ? parsed / 100 : parsed
  return clampNumberWithFallback(ratio, 0, 1, DEFAULT_PAGE_BACKGROUND_OPACITY)
}

/** 是不是页面背景组件 / 配置。 */
export function isPageBackground(value: unknown): value is PageBackground {
  return !!value && typeof value === 'object' && (value as PageBackground).type === PAGE_BACKGROUND_TYPE
}

/** 解析预设：未知 id 回落到第一个预设（与 `pageBackgroundPreset` 一致）。 */
export function pageBackgroundPreset(presetId: unknown) {
  const found = PAGE_BACKGROUND_PRESETS.find(([id]) => id === presetId)
  return found ?? PAGE_BACKGROUND_PRESETS[0]
}

/**
 * 预设的实际图片地址：按容器宽高比挑横 / 竖 / 方三套图。
 *
 * 三档阈值与一致：宽高比 > 1.33 用 landscape，< 5 用 portrait，其余用 square。
 * 这样同一预设在不同形状的容器里都不会被拉伸到失真。
 */
export function pageBackgroundPresetSource(presetId: unknown, width = 1600, height = 900): string {
  const ratio = Number(width) / Math.max(1, Number(height))
  const variant = ratio > 1.33 ? 'landscape' : ratio < 0.75 ? 'portrait' : 'square'
  const [, , stem] = pageBackgroundPreset(presetId)
  return `/static/page-backgrounds/${stem}-${variant}.webp`
}

/** 安全取对象（非对象一律当空对象，避免调用点各写一次 `&& typeof`）。 */
function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
}

function readSource(value: unknown): PageBackgroundSource {
  return value === 'image' ? 'image' : 'preset'
}

function readLayout(value: unknown): PageBackgroundLayout {
  return value === 'free' ? 'free' : 'fill'
}

function readPreset(value: unknown): string {
  return typeof value === 'string' && PRESET_IDS.has(value) ? value : DEFAULT_PAGE_BACKGROUND
}

function readText(value: unknown, limit: number): string {
  return typeof value === 'string' ? value.trim().slice(0, limit) : ''
}

/** 旧移植期 `properties.position`（百分比盒）：只读兼容，新数据不再写。 */
function readLegacyPosition(
  raw: Record<string, unknown>,
  layoutMode: PageBackgroundLayout,
): PageBackgroundLegacyPosition | undefined {
  if (layoutMode !== 'free') return undefined
  const position = raw.position ?? raw.legacyPosition
  if (!position || typeof position !== 'object') return undefined
  const source = position as Record<string, unknown>
  return {
    x: clampNumberWithFallback(source.x, 0, 100, 0),
    y: clampNumberWithFallback(source.y, 0, 100, 0),
    width: clampNumberWithFallback(source.width, 0.1, 100, 100),
    height: clampNumberWithFallback(source.height, 0.1, 100, 100),
  }
}

/** 归一化：任何入口（文档、布局配置、导入备份）都先过这里。 */
export function normalizePageBackground(raw: unknown): PageBackground {
  const source = asRecord(raw)
  const layoutMode = readLayout(source.layoutMode)
  const label = readText(source.label, PAGE_BACKGROUND_LABEL_LIMIT)
  const legacyPosition = readLegacyPosition(source, layoutMode)
  return {
    backgroundSource: readSource(source.backgroundSource ?? source.source),
    preset: readPreset(source.preset),
    assetId: readText(source.assetId, 128),
    opacity: normalizePageBackgroundOpacity(source.opacity),
    layoutMode,
    ...(label ? { label } : {}),
    ...(legacyPosition ? { legacyPosition } : {}),
  }
}

/**
 * 计算渲染用的 CSS（宿主直接铺到背景层上）。
 *
 * 渲染器改用 `img` / `canvas` 子节点，本函数只保留给侧边栏/测试这类
 * 「没有组件盒」的宿主使用；`box` 缺省时由 CSS 铺满宿主。
 */
export function pageBackgroundCss(
  background: PageBackground,
  imageUrl: string | null,
  box?: PageBackgroundPosition,
): Record<string, string> | null {
  if (!imageUrl) return null
  const style: Record<string, string> = {
    backgroundImage: `url('${imageUrl}')`,
    backgroundSize: '100% 100%',
    backgroundRepeat: 'no-repeat',
    backgroundPosition: '0 0',
    opacity: String(clampNumberWithFallback(background.opacity, 0, 1, DEFAULT_PAGE_BACKGROUND_OPACITY)),
  }
  if (box) {
    style.left = `${box.x}px`
    style.top = `${box.y}px`
    style.width = `${box.width}px`
    style.height = `${box.height}px`
  }
  return style
}

/** 两份配置是否等价（保存前跳过无变化写入）。 */
export function samePageBackground(left: unknown, right: unknown): boolean {
  return JSON.stringify(normalizePageBackground(left)) === JSON.stringify(normalizePageBackground(right))
}

/**
 * 从任意值读出「自由布局的像素盒」；非法（缺字段 / 非正尺寸）返回 `undefined`。
 *
 * 唯一实现：检查器（`page-background-inspector`）与渲染层（`page-background-layer`）
 * 原先各有一份逐字相同的版本。两处口径必须一致 —— 一边放宽、一边收紧时，
 * 检查器会显示一个「渲染层拒绝应用」的位置，用户拖动却看不到变化。
 */
export function readPosition(value: unknown): PageBackgroundPosition | undefined {
  if (!value || typeof value !== 'object') return undefined
  const source = value as Record<string, unknown>
  const x = Number(source.x)
  const y = Number(source.y)
  const width = Number(source.width)
  const height = Number(source.height)
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) return undefined
  return { x, y, width, height }
}
