/** 配置面板「补充分区」的统一出口（barrel）。这里显式列出 4 个转发（不用 `export *`：运行时产物契约要求导出面可静态枚举），总装只保留一行 import。 */
export { createExtraSourcesSection } from './extra-sources-section'
export { modelListHint } from './config-list-hint'
export {
  appendGameConsoleSection,
  appendStatusOrGameMainSection,
  autoPickGameMainEntity,
  openGameMainEntityPicker,
} from './game-console-section'
export { floorWindowContacts, renderWindowOpenerSection, windowContactNote } from './window-opener-section'
export {
  doorContactNote,
  floorDoorContacts,
  normalizeDoorSwitchMode,
  renderDoorOpenerSection,
} from './door-opener-section'
export {
  CAR_OPENING_EMPTY_NOTE,
  CAR_OPENING_PART_LABELS,
  CAR_PRESENCE_KEYS,
  CAR_REBIND_WARNING,
  carOpeningHint,
  carPresenceHint,
  formatCarStateLines,
  parseCarStateLines,
  renderCarMotionSections,
  renderCarOpeningSection,
  renderCarPresenceBlock,
  renderVehicleStateMapping,
} from './car-motion-section'
