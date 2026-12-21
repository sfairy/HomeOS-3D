/** 「显不显示 / 能不能编辑 / 进不进 gizmo」的统一判定（`En` / `Or` / `Di` / `lw`）。 */
import type { StudioAppContext } from '../../app/app-context'
import { isPlacedItemHidden, isPlacedItemLocked } from './placed-item-state'
import { lampItemTypeSet } from '../item-catalog'
import { libraryModeOf } from '../../editor/asset-library'
import { isCourtyardDrawing, isCourtyardGate } from '../../plan/courtyard-geometry'
import { isCourtyardPlanItem } from '../../plan/courtyard-palette'

type ItemLike = Record<string, unknown> | null | undefined

/** `En`：没有被「已放置」隐藏。 */
export function isItemShown(appCtx: StudioAppContext, item: ItemLike): boolean {
  return !!item && !isPlacedItemHidden(appCtx, item.id)
}

/** `Or`：物件属于当前素材分类。「已放置」页签是跨分类的清单，所以整层都算在作用域内；否则只有与当前分类同类（灯光分类 ↔ 灯具、庭院分类 ↔ 庭院绘制、其余 ↔ 家居/电器）的物件才参与编辑。 */
export function isItemInLibraryScope(appCtx: StudioAppContext, item: ItemLike): boolean {
  if (!item) return false
  if (libraryModeOf(appCtx) === 'placed') return true
  const category = String(appCtx.activeLibraryCategory ?? '')
  if (category === 'courtyard') return isCourtyardPlanItem(item)
  return lampItemTypeSet.has(String(item.type ?? '')) === (category === 'light')
}

/** `Di`：在分类内 + 可见 + 未锁定（锁定件仍可选中，但不能拖）。 */
export function isItemEditable(appCtx: StudioAppContext, item: ItemLike): boolean {
  return (
    !!item && isItemInLibraryScope(appCtx, item) && isItemShown(appCtx, item) && !isPlacedItemLocked(appCtx, item.id)
  )
}

/** `lw`：排除「画不出三轴圆环」的类型。庭院绘制 / 庭院门没有平面旋转语义，楼板洞口与平面文字不是实体，出风口横置在墙上（旋转轴在侧边），四类都不进 gizmo —— 上游对它们连圆环都不画。 */
export function isGizmoEligibleItem(item: ItemLike): boolean {
  if (!item) return false
  if (isCourtyardDrawing(item) || isCourtyardGate(item)) return false
  return !['flooropening', 'planlabel', 'exhaust-fan'].includes(String(item.type ?? ''))
}
