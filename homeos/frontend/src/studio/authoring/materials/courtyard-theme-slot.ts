import type { MaterialThemeSlotId } from './material-theme-slots'

/** 庭院对象 → 槽位（草地按 `style` 分，其余按类型）。 */
export function courtyardThemeSlot(itemType: string, style?: string): MaterialThemeSlotId | null {
  if (itemType === 'courtyard-area') {
    return style === 'lawn' || style === 'grass' ? 'courtyardGrass' : 'courtyardStone'
  }
  if (itemType === 'courtyard-path') return 'courtyardStone'
  if (itemType === 'courtyard-fence' || itemType === 'courtyard-gate') return 'courtyardWood'
  return null
}
