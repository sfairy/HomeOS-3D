/** afterEach 里非 meta 化的路由 class 回收段（从 main.ts 移出，逐 class 等价）。 */

/** 渲染 DisplayView 的路由名：这些页面按整屏大屏语义给 <html> 加 display-embedded。 */
export const DISPLAY_FAMILY_ROUTES = new Set(['dashboard', 'display', 'homeos'])
/** 渲染 3D 编辑器 / 绘制台的路由名：这些页面按 1020px 基准缩放并加 editor-viewport-fit。 */
export const EDITOR_FAMILY_ROUTES = new Set(['studio', 'studio-editor', 'stage'])

/** 正向 body class 已迁路由 meta.bodyClass（router/index.ts 的 stage 先例），这里只保留非 meta 化的回收与档位切换。 */
export function applyRouteClassRecycle(to: { name?: unknown; path?: unknown; query?: Record<string, unknown> }): void {
  const routeName = String(to.name || '')
  // 导出嵌入态由 studio 模块在加载时按 `auto-diagram-embed=1` 自行加上，这里只负责回收。
  if (to.query?.['auto-diagram-embed'] !== '1') {
    document.body.classList.remove('auto-diagram-embedded')
  }
  // 回收只在整屏大屏 / 编辑器里成立的 html 档位与内联尺寸变量：SPA 导航离开后残留会污染普通页面（display-embedded 让 #display-shell 走嵌入布局；editor-viewport-fit 会把内容按 1020px 缩放）。display.ts / editor 的 canvas/boot 只加不删，这里按路由名反向回收。
  if (!DISPLAY_FAMILY_ROUTES.has(routeName)) {
    document.documentElement.classList.remove('display-embedded')
  }
  if (!EDITOR_FAMILY_ROUTES.has(routeName)) {
    document.documentElement.classList.remove('editor-viewport-fit')
    document.documentElement.style.removeProperty('--editor-viewport-scale')
    document.documentElement.style.removeProperty('--editor-layout-height')
  }
}
