/**
 * 运行时按需挂载的样式表 URL（带构建 revision）。
 *
 * 为什么需要：`/api/v1/modules/interaction3d/core/runtime.css` 是**非哈希静态资源**，
 * 全站只有一个稳定 URL。重建产物后，已经打开过的标签页 / 弹窗浏览器仍可能命中旧响应，
 * 表现就是「改了样式但页面没变化」—— 排查时极容易误判成「样式没写对」。
 *
 * 构建期会给外壳里所有非哈希的 `/static/**` 引用补 `?v=<revision>`（见
 * `frontend/vite.config.ts` 的 `writeResourceVersion`），页面的 `page-assets` 也沿用同一个
 * 查询串。这里照做：把外壳那条 revision 复制到运行时样式表上，等于每次构建都换新 URL。
 */
const RUNTIME_STYLE_HREF = '/api/v1/modules/interaction3d/core/runtime.css'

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

/** 3D 运行时样式表的 URL：带构建 revision，避免「改了样式页面不变」。 */
export function runtimeStyleHref(): string {
  return RUNTIME_STYLE_HREF + shellRevisionQuery()
}
