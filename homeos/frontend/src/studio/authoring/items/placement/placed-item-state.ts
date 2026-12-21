/** 「已放置」会话状态（隐藏 / 锁定）的跨模块读取口。`locked`：可以选中（否则没法解锁），但拒绝拖动 / 旋转 / 改尺寸。 */
import type { StudioAppContext } from '../../app/app-context'

/** 只声明读取需要的那几个方法，避免把面板实现拖进引擎依赖图。 */
type PlacedVisibilitySource = {
  get(floorId: string, itemId: string): { hidden: boolean; locked: boolean }
  /** 隐藏集合的指纹；场景缓存用它判断「可见性变了没」（`visibilityKey`）。 */
  visibilityKey?: (floorId: string) => string
}

const sources = new WeakMap<StudioAppContext, PlacedVisibilitySource>()

export function registerPlacedVisibilitySource(appCtx: StudioAppContext, source: PlacedVisibilitySource): void {
  sources.set(appCtx, source)
}

const NEVER = { hidden: false, locked: false } as const

function placedItemFlags(appCtx: StudioAppContext, itemId: unknown): { hidden: boolean; locked: boolean } {
  const source = sources.get(appCtx)
  if (!source) return { ...NEVER }
  return source.get(String(appCtx.activeFloorId ?? ''), String(itemId ?? ''))
}

export function isPlacedItemHidden(appCtx: StudioAppContext, itemId: unknown): boolean {
  return placedItemFlags(appCtx, itemId).hidden
}

export function isPlacedItemLocked(appCtx: StudioAppContext, itemId: unknown): boolean {
  return placedItemFlags(appCtx, itemId).locked
}

/** 某一层隐藏集合的指纹（`session.visibilityKey(floorId)`）。 */
export function placedVisibilityKeyFor(appCtx: StudioAppContext, floorId: unknown): string {
  return sources.get(appCtx)?.visibilityKey?.(String(floorId ?? '')) ?? ''
}

/** 当前楼层的隐藏集合指纹（最常见的那次查询）。 */
export function placedVisibilityKey(appCtx: StudioAppContext): string {
  return placedVisibilityKeyFor(appCtx, appCtx.activeFloorId)
}
