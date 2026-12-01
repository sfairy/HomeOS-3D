/** `ha` 域的公开面：由根 barrel（`src/index.ts`）转发，调用方仍可只 import `@homeos/shared`。 */

export { isLocalhostHaUrl, normalizeHaUrl, validateHaUrlForDeploy } from './model'
export { isDangerousHaControl } from './model'
export {
  type HaEntity,
  type HaStateChangeEvent,
  type HaStateChangeBatchEvent,
} from './model'
