/** 运行时按需挂载资源的 URL（带逐文件内容版本与重试序号）。 */
import { versionedAssetUrl } from '@/kernel/core/asset-version'

export { assetVersionFor, resetAssetRevisionCache, versionedAssetUrl } from '@/kernel/core/asset-version'

const RUNTIME_STYLE_HREF = '/api/v1/modules/interaction3d/core/runtime.css'
const RUNTIME_SCRIPT_URL = '/api/v1/modules/interaction3d/core/runtime.js'

/** 3D 运行时样式表的 URL：带逐文件内容版本，避免「改了样式页面不变」。 */
export function runtimeStyleHref(retryAttempt = 0): string {
  return versionedAssetUrl(RUNTIME_STYLE_HREF, retryAttempt)
}

/** 3D 运行时程序入口（动态 import）的 URL：带逐文件内容版本，重试时换序号绕过模块失败缓存。 */
export function runtimeScriptUrl(retryAttempt = 0): string {
  return versionedAssetUrl(RUNTIME_SCRIPT_URL, retryAttempt)
}

/** 其它 3D 运行时按需模块（配置编辑器 / 安防编辑器 / 楼层选择器等）的 URL。 */
export function runtimeModuleUrl(modulePath: string, retryAttempt = 0): string {
  return versionedAssetUrl(modulePath, retryAttempt)
}
