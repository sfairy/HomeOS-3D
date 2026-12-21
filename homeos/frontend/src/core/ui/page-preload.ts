/**
 * 入口期样式预载认领与认证字体 preload 清理的轻量叶子模块。
 *
 * `main.ts` 位于根入口，不应为了这两个 DOM 预处理函数静态依赖整个 `@/studio` barrel；
 * 这里只依赖标准 `document`，同时被 `studio/page-assets.ts` 复用，避免两套口径漂移。
 */

/** 认证场景四片：已在 index.html 预装（data-spa-managed），冷开无 FOUC。 */
export const AUTH_SCENE_STYLESHEETS = [
  '/static/auth/scene/fonts.css',
  '/static/auth/scene/page.css',
  '/static/auth/scene/scene.css',
  '/static/auth/scene/panel.css',
] as const

export const MANAGED_ATTR = 'data-spa-managed'

/**
 * 服务端注入的首屏样式表预载标记（见 `homeos/backend/api/bootstrap/spa_static.py`）。
 *
 * 与 `3D 舞台` 自己那条 `rel=preload as=style`（`controls.css`，由 `stage.css` 的
 * `@import` 消费）区分开：这里只认 SPA 外壳标注过的那批，避免把舞台的串行引用提前
 * 变成一条独立样式表而改变层叠顺序。
 */
export const PRELOAD_ATTR = 'data-spa-preload'

/**
 * 「预装但未生效」的样式表标记（见 {@link stagePageStylesheets}）。
 *
 * 这类 `<link>` 用 `media="not all"` 挂在 `<head>` 里：请求会发出、规则会解析，
 * 但因为媒体条件永不匹配，**不参与当前页面的层叠**。换页时只需把 `media` 翻回 `all`，
 * 新页面从第一帧起就是带样式的 —— 既没有「无样式首帧」，也不需要靠遮罩去挡。
 */
export const STAGED_ATTR = 'data-spa-staged'

// 用 href 匹配而不是全等：入口里的 href 可能带查询串（构建期补的 `?v=`）或片段，
// 全等匹配会落空。包含匹配把受管样式表锚定在 SPA 外壳样式之后，两种环境下顺序都成立。
export const ANCHOR_SELECTOR = 'link[href*="/static/spa-shell.css"]'

const UNMANAGED_STYLESHEET_SELECTOR = `link[rel="stylesheet"]:not([${MANAGED_ATTR}])`

/**
 * 把 `href` 归一化成「只比路径」的形式。
 *
 * 构建期会给外壳里**非哈希**的 `/static/**` 引用补 `?v=<构建 revision>`（见
 * frontend/vite.config.ts 的 `writeResourceVersion`）。`PAGE_ASSETS` 里的清单是裸路径，
 * 若继续用全等比较，预装好的样式表会被判成「不在期望集合里」→ 摘掉重挂一次，
 * 首帧闪烁连同二次下载一起回来。比较只取 `?` / `#` 之前的部分。
 */
export function hrefKey(href: string): string {
  const cut = href.search(/[?#]/)
  return cut === -1 ? href : href.slice(0, cut)
}

/**
 * 跳过一切**非元素**节点（空白文本、注释），取其后第一个元素兄弟。
 *
 * 必须连注释一起跳过：index.html 里锚点与场景四片之间就夹着一段说明注释，
 * 「只看下一个兄弟」会把它们判成「不在位」而整体摘挂一次 —— 正是要消除的那种闪烁。
 */
function nextMeaningfulSibling(node: Node): Node | null {
  let cur = node.nextSibling
  while (cur && cur.nodeType !== Node.ELEMENT_NODE) {
    cur = cur.nextSibling
  }
  return cur
}

/** 跳过一切非元素节点（空白文本、注释），取其前第一个元素兄弟。 */
function previousMeaningfulSibling(node: Node): Node | null {
  let cur = node.previousSibling
  while (cur && cur.nodeType !== Node.ELEMENT_NODE) {
    cur = cur.previousSibling
  }
  return cur
}

/**
 * 元素是否**已经**落在期望位置上（`ref` 之后 / `boundary` 之前 / `<head>` 末尾）。
 *
 * 「已在位就不动」不是微优化，而是消除入户页闪烁的关键：`Node.after()` / `insertBefore()`
 * 即使目标位置与当前位置相同，语义仍是「先摘除再插入」，而样式表被摘除的那一帧它的规则
 * 立即失效。实测把 scene.css 摘掉 3 帧，`.hos-scene__sky` 的计算值就变成
 * `background-image: none`（天空 / 极光 / 星野整片消失 = 画面发黑）；真实链路里 5 张表
 * 被整体摘下再挂回还会让 `--hos-tone-rgb` 短暂为空、link 重新进入 pending。
 * 入口页每次路由切换都会走到这里，所以「零摘挂」是硬要求。
 */
function isInPlace(el: Element, ref: Element | null, boundary: Element | null): boolean {
  if (!el.isConnected) return false
  if (ref) return nextMeaningfulSibling(ref) === el
  if (boundary) return previousMeaningfulSibling(boundary) === el
  /* 既没有锚点也没有兜底边界（精简入口 / 独立页）：只要求它已经在 <head> 里，
     相对顺序由调用方的游标逐条保证 —— 此时再强行搬到末尾只会白白制造摘挂。 */
  return el.parentNode === document.head
}

/**
 * 受管样式表在 `<head>` 中的落点：紧跟 `spa-shell.css`；锚点缺失（精简入口 / 独立页）时
 * 退到第一张非受管（= Vite 打包）样式表**之前**，而不是 `<head>` 末尾 ——
 * 见 `UNMANAGED_STYLESHEET_SELECTOR` 的说明。
 *
 * 打上受管标记并按游标就位，返回新的游标；已在位则一条 DOM 变更都不产生（见 `isInPlace`）。
 */
export function placeManagedStylesheet(el: HTMLLinkElement, cursor: Element | null): Element {
  el.setAttribute(MANAGED_ATTR, 'css')
  const boundary = cursor ? null : document.head.querySelector(UNMANAGED_STYLESHEET_SELECTOR)
  if (isInPlace(el, cursor, boundary)) return el
  if (cursor) cursor.after(el)
  else if (boundary) boundary.before(el)
  else document.head.appendChild(el)
  return el
}

/**
 * 认证场景品牌字 Orbitron 的 preload（见 `frontend/index.html`）。
 *
 * 它不是 `data-spa-managed`，所以 `applyStylesheets` 不会把它当受管样式表摘掉；
 * 后端 `strip_auth_scene_assets` 只在带登录 Cookie 的非入户页剥离，而 Vite 开发地址
 * （HMR）与匿名访问仍会把这条原样送到浏览器。离开认证路由（或冷开非入户页）后
 * 场景四片被卸载，字体再无人消费 —— 浏览器便在 load 数秒后报
 * 「preloaded but not used」。这里按期望样式表集合兜底摘除，与后端剥离保持同口径。
 */
const AUTH_FONT_PRELOAD_SELECTOR = 'link[rel="preload"][as="font"][href*="/static/auth/scene/fonts/"]'

/** 清理不被当前路由样式表消费的认证场景字体 preload（认证页保留，首帧字形不退化）。 */
export function pruneUnusedAuthFontPreloads(desired: ReadonlySet<string>): void {
  if (desired.has(hrefKey(AUTH_SCENE_STYLESHEETS[2])) || desired.has(hrefKey(AUTH_SCENE_STYLESHEETS[0]))) return
  for (const el of [...document.head.querySelectorAll<HTMLLinkElement>(AUTH_FONT_PRELOAD_SELECTOR)]) {
    el.remove()
  }
}

/**
 * 必须保留认证场景样式的页面（与后端 `frontend_static._AUTH_PAGE_PATHS` 同口径）。
 * 入口模块求值期（路由守卫之前）先按路径名把非认证页的字体 preload 摘掉，避免
 * 后端冷启动窗口里 preload 早已下载却等到守卫超时才被认领。
 */
const AUTH_PAGE_PATHS = new Set(['/login', '/register', '/reset-password', '/activate', '/license-recovery', '/setup'])

/** 按当前地址提前清理非认证页的 Orbitron preload（认证页与 `/setup/*` 保留）。 */
export function pruneAuthFontPreloadForPath(pathname: string): void {
  const normalized = pathname.replace(/\/+$/, '') || '/'
  if (AUTH_PAGE_PATHS.has(normalized) || normalized.startsWith('/setup/')) return
  for (const el of [...document.head.querySelectorAll<HTMLLinkElement>(AUTH_FONT_PRELOAD_SELECTOR)]) {
    el.remove()
  }
}

/**
 * 按**路径**找一张已在 `<head>` 里的样式表（忽略 `?v=` 等查询串）。
 *
 * `querySelector` 的属性选择器只能全等比对，而构建期补的 revision 让 `href` 变成
 * `…css?v=abcd1234`；这里遍历一遍按路径比，数量级是个位数，代价可以忽略。
 */
export function findStylesheetLink(path: string): HTMLLinkElement | null {
  for (const el of document.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')) {
    if (hrefKey(el.getAttribute('href') || '') === path) return el
  }
  return null
}

/**
 * 把外壳里服务端注入的首屏样式表**预载**立刻升级成样式表（入口模块求值时调用）。
 *
 * `rel=preload` 只是下载提示，「已使用」要等真正的样式表请求命中它 —— 也就是
 * `applyStylesheets` 挂上 `<link rel=stylesheet>` 的那一刻，而那一步在路由守卫之后
 * （冷启动 / 后端未就绪时可能阻塞十几秒）。这期间预载已下载完却无人认领，Chrome 会在
 * load 后数秒报「preloaded but not used」，随后同一张表再下一次。
 *
 * 这里复用**同一个节点与同一个带 `?v=` 的 URL** 就地升级，浏览器直接复用已下载的响应；
 * 位置按 `applyStylesheets` 的规则摆放（紧跟 `spa-shell.css`、打包 CSS 之前），层叠顺序
 * 不变，后续 `applyPageAssets` 判定「已在位」= 零 DOM 变更。只处理带
 * {@link PRELOAD_ATTR} 的节点，3D 舞台自己那条 `controls.css` 预载（由 `stage.css` 的
 * `@import` 消费）不受影响。若当前路由最终不是这批表所属页面，`applyStylesheets` 会照常
 * 把它们从受管集合摘掉。
 */
export function adoptPreloadedStylesheets(): void {
  if (typeof document === 'undefined') return
  const preloads = [...document.head.querySelectorAll<HTMLLinkElement>(`link[rel="preload"][${PRELOAD_ATTR}]`)]
  if (preloads.length === 0) return
  let cursor: Element | null = document.head.querySelector(ANCHOR_SELECTOR)
  for (const el of preloads) {
    // 顺序不能反：先 `removeAttribute('as')` 会在 `rel` 还是 `preload` 时重新求值一次，
    // Chrome 立刻报「<link rel=preload> must have a valid `as` value」—— 每张预载表一条
    // （总览 / 编辑器各 5 张，控制台就是 5 条噪音）。先切 `rel` 后摘 `as`，预载校验不再触发。
    el.rel = 'stylesheet'
    // `as` 只对预载有意义；留着会让部分工具把它当成「还是一张预载」。
    el.removeAttribute('as')
    cursor = placeManagedStylesheet(el, cursor)
  }
}
