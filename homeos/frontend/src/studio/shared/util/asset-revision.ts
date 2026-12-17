/**
 * 运行时按需挂载资源的 URL（带逐文件内容版本与重试序号）。
 *
 * 为什么需要：`/api/v1/modules/interaction3d/core/runtime.css` 等是**非哈希静态资源**，
 * 全站只有一个稳定 URL。重建产物后，已经打开过的标签页 / 弹窗浏览器仍可能命中旧响应
 * （runtime.js 还会引用已经被替换掉的哈希 chunk），表现就是「改了样式但页面没变化」或
 * 「3D 控件程序未能载入（3D-H02）」。
 *
 * 版本查询串来自 `kernel/core/asset-version.ts` 读取的 `<meta name="homeos-asset-hashes">`
 * 逐文件哈希表；没有 meta 的旧外壳退回读取外壳链接上的 `?v=`。
 */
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

/**
 * 其它 3D 运行时按需模块（配置编辑器 / 安防编辑器 / 楼层选择器等）的 URL。
 *
 * 这些模块同样是**非哈希稳定 URL**，且浏览器会按完整 URL 记住已加载的 ES Module。
 * 部署后仍停留在旧页面的标签页反复打开配置弹窗时，若 URL 不变就会一直复用内存里的
 * 旧模块（例如看不到新加的「附加功能」分区）。带上目标文件内容哈希后，新构建的页面
 * 一定命中新 URL；旧页面即使未刷新，重新请求也会因版本不匹配而按 `no-cache` 取新文件。
 */
export function runtimeModuleUrl(modulePath: string, retryAttempt = 0): string {
  return versionedAssetUrl(modulePath, retryAttempt)
}
