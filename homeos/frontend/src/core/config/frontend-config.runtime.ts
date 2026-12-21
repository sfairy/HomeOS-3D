/** 前端配置运行期状态：只持有当前配置对象，避免 HTTP 客户端反向依赖配置 store。 */
import { FRONTEND_CONFIG_DEFAULTS } from './frontend-config.defaults.ts'
import type { FrontendSection } from './frontend-config.types.ts'

let _config: FrontendSection = { ...FRONTEND_CONFIG_DEFAULTS.frontend }

export function getFrontendConfig(): FrontendSection {
  return _config
}

/** 配置 store 应用新配置后同步到运行期状态。 */
export function setFrontendConfigRuntime(config: FrontendSection): void {
  _config = config
}

export { FRONTEND_CONFIG_DEFAULTS } from './frontend-config.defaults.ts'
