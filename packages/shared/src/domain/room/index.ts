/** `room` 域的公开面：由根 barrel（`src/index.ts`）转发，调用方仍可只 import `@homeos/shared`。 */

export {
  type EnvSensorMap,
  type EnvSensorMapEntry,
  getDefaultVoiceRoomLabels,
  roomTabEmoji,
  buildRoomInferKeywordsMap,
} from './catalog'
export {
  type HaAreaRef,
  filterEnvSensorMapToKnownAreas,
  buildRoomListFromHaAreas,
} from './ha-area-env-map'
