/**
 * 运行时按需挂载资源的 URL（带构建 revision 与重试序号）。
 *
 * 为什么需要：`/api/v1/modules/interaction3d/core/runtime.css` 与 `runtime.js` 是
 * **非哈希静态资源**，全站只有一个稳定 URL。重建产物后，已经打开过的标签页 / 弹窗
 * 浏览器仍可能命中旧响应（runtime.js 还会引用已经被替换掉的哈希 chunk），表现就是
 * 「改了样式但页面没变化」或「3D 控件程序未能载入（3D-H02）」。
 *
 * 构建期会给外壳里所有非哈希的 `/static/**` 引用补 `?v=<revision>`（见
 * `frontend/vite.config.ts` 的 `writeResourceVersion`），页面的 `page-assets` 也沿用
 * 同一个查询串。这里照做：把外壳那条 revision 复制到运行时资源上，等于每次构建都换新 URL。
 * 重试时再追加 `retry` 序号：浏览器模块映射会记住同 URL 的导入失败，换一个查询串才能
 * 真正重新抓取一次。
 */
const RUNTIME_STYLE_HREF = '/api/v1/modules/interaction3d/core/runtime.css'
const RUNTIME_SCRIPT_URL = '/api/v1/modules/interaction3d/core/runtime.js'

/**
 * 当前外壳的 revision 查询串（形如 `?v=f1470117ce75673b`），拿不到就返回空串。
 *
 * 取第一条带 `?v=` 的 `/static/` 链接即可：`index.html` 里这类链接一定存在，且构建期
 * 统一打上同一个 revision。
 */
function shellRevisionQuery(): string {
  for (const linkElement of document.head.querySelectorAll<HTMLLinkElement>('link[href*="/static/"]')) {
    const href = linkElement.getAttribute('href') || ''
    const queryIndex = href.indexOf('?')
    if (queryIndex !== -1 && href.length > queryIndex + 1) return href.slice(queryIndex)
  }
  return ''
}

function versionedRuntimeHref(baseUrl: string, retryAttempt: number): string {
  const query = shellRevisionQuery()
  const params = new URLSearchParams(query.startsWith('?') ? query.slice(1) : query)
  if (retryAttempt > 0) params.set('retry', String(retryAttempt))
  const serialized = params.toString()
  return serialized ? `${baseUrl}?${serialized}` : baseUrl
}

/** 3D 运行时样式表的 URL：带构建 revision，避免「改了样式页面不变」。 */
export function runtimeStyleHref(retryAttempt = 0): string {
  return versionedRuntimeHref(RUNTIME_STYLE_HREF, retryAttempt)
}

/** 3D 运行时程序入口（动态 import）的 URL：带构建 revision，重试时换序号绕过模块失败缓存。 */
export function runtimeScriptUrl(retryAttempt = 0): string {
  return versionedRuntimeHref(RUNTIME_SCRIPT_URL, retryAttempt)
}

/**
 * 其它 3D 运行时按需模块（配置编辑器 / 安防编辑器 / 楼层选择器等）的 URL。
 *
 * 这些模块同样是**非哈希稳定 URL**，且浏览器会按完整 URL 记住已加载的 ES Module。
 * 部署后仍停留在旧页面的标签页反复打开配置弹窗时，若 URL 不变就会一直复用内存里的
 * 旧模块（例如看不到新加的「附加功能」分区）。带上外壳 revision 后，新构建的页面
 * 一定命中新 URL；旧页面即使未刷新，重新请求也会因版本不匹配而按 `no-cache` 取新文件。
 */
export function runtimeModuleUrl(modulePath: string, retryAttempt = 0): string {
  return versionedRuntimeHref(modulePath, retryAttempt)
}
