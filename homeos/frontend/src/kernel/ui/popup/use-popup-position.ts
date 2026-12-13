/** 该文件本身不含逻辑，仅做统一聚合导出，便于调用方单点引入。 */
export {
  rectToDropdownPosition,
  buildDropdownFixedStyle,
  expandDropdownMaxHeight,
  viewportPointToPopupAnchor,
  measureDropdownFitWidth,
  schedulePositionUpdate,
} from '@/kernel/ui/popup/position-dropdown'

export { usePopupPosition } from '@/kernel/ui/popup/position.composable'
export { useFixedPopupPosition } from '@/kernel/ui/popup/position.composable'
