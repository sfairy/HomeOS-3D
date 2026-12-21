/** 该文件本身不含逻辑，仅做统一聚合导出，便于调用方单点引入。 */
export {
  rectToDropdownPosition,
  buildDropdownFixedStyle,
  expandDropdownMaxHeight,
  viewportPointToPopupAnchor,
  measureDropdownFitWidth,
  schedulePositionUpdate,
} from '@/core/ui/popup/position-dropdown'

export { usePopupPosition } from '@/core/ui/popup/position.composable.ts'
export { useFixedPopupPosition } from '@/core/ui/popup/position.composable.ts'
