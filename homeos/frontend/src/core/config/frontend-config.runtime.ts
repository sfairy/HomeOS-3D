/** 前端配置运行期状态：只持有当前配置对象，避免 HTTP 客户端反向依赖配置 store。 */
import { FRONTEND_CONFIG_DEFAULTS } from './frontend-config.defaults.ts'
import type { FrontendSection } from './frontend-config.types.ts'

let _config: FrontendSection = { ...FRONTEND_CONFIG_DEFAULTS.frontend }
let _homeTimezone: string | undefined = normalizeHomeTimezone(FRONTEND_CONFIG_DEFAULTS.homeTimezone)

function normalizeHomeTimezone(value: unknown): string | undefined {
  const tz = String(value ?? '').trim()
  if (!tz) return undefined
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return tz
  } catch {
    return undefined
  }
}

export function getFrontendConfig(): FrontendSection {
  return _config
}

/** 配置 store 应用新配置后同步到运行期状态。 */
export function setFrontendConfigRuntime(config: FrontendSection): void {
  _config = config
}

export function getFrontendHomeTimezone(): string | undefined {
  return _homeTimezone
}

export function setFrontendHomeTimezone(value: unknown): void {
  _homeTimezone = normalizeHomeTimezone(value)
}

export { FRONTEND_CONFIG_DEFAULTS } from './frontend-config.defaults.ts'
