/**
 * 每个路由对应的 `<head>` 资产。
 *
 * 按路由在运行时同步到 `<head>`（``App.vue`` 的 route.name watcher）。样式表按声明
 * 安装 / 卸载，离开 studio 路由时 ``PAGE_ASSETS.shell``（空样式表清单）会把
 * display.css / renderer.css / app.css 清掉，避免残留到设备页。
 * 样式表顺序即数组顺序 —— 例如 appearance.css 必须排在 auth/scene 四片之后
 * （同为 :root 令牌，后加载的赢）。
 */

import { versionedAssetUrl } from './shared/util/asset-revision'
import {
  ANCHOR_SELECTOR,
  AUTH_SCENE_STYLESHEETS,
  MANAGED_ATTR,
  STAGED_ATTR,
  findStylesheetLink,
  hrefKey,
  placeManagedStylesheet,
  pruneUnusedAuthFontPreloads,
} from '@/kernel/ui/page-preload'

export { adoptPreloadedStylesheets, pruneAuthFontPreloadForPath } from '@/kernel/ui/page-preload'

export interface PageAssets {
  /** document.title。 */
  title: string
  /** viewport meta 的 content。 */
  viewport: string
  /** theme-color meta 的 content。 */
  themeColor: string
  /** PWA manifest 路径。 */
  manifest: string
  /** 依赖顺序的样式表清单。 */
  stylesheets: string[]
}

/**
 * 站点配色令牌（`--hb-accent-rgb` / `--hb-lumen-rgb` / `--hb-aura-rgb` / `--hb-eco-rgb`）。
 *
 * page.css 里 `--hos-tone-rgb: var(--hb-accent-rgb)` **没有兜底值**：若只在运行时后置加载，
 * 首帧到令牌落地之间 `rgb(var(--hos-tone-rgb), …)` 会整片解析失败、场景发黑。
 * 因此与场景四片一起在 index.html 预装，运行时复用同一批节点。**顺序即数组顺序**：它必须排在场景四片之后（同为 `:root` 令牌，后加载的赢）。
 */
const APPEARANCE_STYLESHEET = '/static/appearance.css'

/** index.html 预装清单（顺序必须与这里逐条一致，否则运行时会把表摘下来重挂）。 */
const AUTH_STYLESHEETS = [...AUTH_SCENE_STYLESHEETS, APPEARANCE_STYLESHEET]

/** 认证相关页（初始化/登录/激活/恢复）共用一套场景样式与视口。 */
function authPage(title: string, viewport = 'width=device-width,initial-scale=1,viewport-fit=cover'): PageAssets {
  return {
    title,
    viewport,
    themeColor: '#050912',
    manifest: '/static/assets/manifest/manifest-h5.webmanifest',
    stylesheets: AUTH_STYLESHEETS,
  }
}

export const PAGE_ASSETS = {
  /**
   * 普通 homeos 路由（设备/事件/安防/设置…）的默认档位。
   *
   * 这些路由不声明 `meta.assets`，必须回落到「零额外样式表 + 标准移动端 viewport」
   * 的档位，否则 studio 的样式表（display.css / renderer.css / app.css）与 1020px
   * viewport 会残留到非 studio 页面。
   */
  shell: {
    title: 'HomeOS',
    viewport: 'width=device-width,initial-scale=1,viewport-fit=cover',
    themeColor: '#050912',
    manifest: '/static/assets/manifest/manifest-h5.webmanifest',
    stylesheets: [] as any[],
  } satisfies PageAssets,

  /** 管理后台（HomeOS /settings）：主题色对齐 3D Studio 深色外壳，不额外挂固定路径样式表。 */
  settings: {
    title: '设置 · HomeOS',
    viewport: 'width=device-width,initial-scale=1,viewport-fit=cover',
    themeColor: '#0a0f14',
    manifest: '/static/assets/manifest/manifest-h5.webmanifest',
    stylesheets: [] as any[],
  } satisfies PageAssets,

  setup: authPage('注册 · HomeOS'),
  register: authPage('注册 · HomeOS'),
  login: authPage('登录 · HomeOS'),
  license: authPage('激活授权 · HomeOS'),
  licenseRecovery: authPage('连接状态 · HomeOS'),

  editor: {
    title: '仪表盘编辑器 · HomeOS',
    viewport: 'width=device-width,initial-scale=1,viewport-fit=cover',
    themeColor: '#0a0f14',
    manifest: '/static/assets/manifest/manifest-h5.webmanifest',
    stylesheets: [
      '/static/global-log.css',
      '/static/app.css',
      '/static/renderer/renderer.css',
      '/static/modules/interaction3d/bridge.css',
      '/static/flow-line-editor.css',
    ],
  } satisfies PageAssets,

  studio: {
    title: '户型图绘制',
    viewport: 'width=device-width,initial-scale=1',
    themeColor: '#0a0f14',
    manifest: '/static/assets/manifest/manifest-h5.webmanifest',
    /* `studio-plan-secondary.css` 必须排在 `studio.css` 之后：副视图那几条要靠后置顺序
       压过 studio.css 里带 `:not(#id)` 的隐藏规则（详见该文件头部注释）。 */
    stylesheets: [
      '/static/3d-studio/studio.css',
      '/static/3d-studio/studio-window-designer.css',
      '/static/3d-studio/studio-plan-secondary.css',
    ],
  } satisfies PageAssets,

  display: {
    title: 'HomeOS Display',
    viewport: 'width=device-width,initial-scale=1,viewport-fit=cover',
    themeColor: '#0a0f14',
    manifest: '/static/assets/manifest/dashboard.webmanifest',
    stylesheets: [
      '/static/renderer/renderer.css',
      '/static/display.css',
      '/static/display-boot.css',
      '/static/modules/interaction3d/bridge.css',
      '/static/apple-install-guide.css',
    ],
  } satisfies PageAssets,
} as const

/** 当前 <head> 里由本模块挂载的受管样式表 href 列表（文档顺序）。 */
export function listManagedStylesheets(): string[] {
  return [...document.head.querySelectorAll<HTMLLinkElement>(`link[${MANAGED_ATTR}]`)]
    .map((el) => el.getAttribute('href') || '')
    .filter(Boolean)
}

/** 让受管样式表按 `urls` 的顺序、紧跟在 SPA 外壳样式之后挂载（已在位则一条 DOM 变更都不产生）。 */
function applyStylesheets(urls: readonly string[]): void {
  const anchor: Element | null = document.head.querySelector(ANCHOR_SELECTOR)
  // 期望集合按**路径**比对：预装的 `<link>` 已经带逐文件 `?v=<hash>`，
  // 裸路径比对会把它们判成多余、摘掉再挂（首帧闪烁 + 二次下载）。
  const desired = new Set(urls.map((url) => hrefKey(url)))
  pruneUnusedAuthFontPreloads(desired)
  const targetHref = (url: string) => versionedAssetUrl(url)
  for (const el of [...document.head.querySelectorAll<HTMLLinkElement>(`link[${MANAGED_ATTR}]`)]) {
    if (!desired.has(hrefKey(el.getAttribute('href') || ''))) el.remove()
  }
  let cursor: Element | null = anchor
  for (const url of urls) {
    const href = targetHref(url)
    // 预装表可能已在 index.html 中；复用节点（按路径匹配，忽略 `?v=`），避免重复
    // <link> 与二次下载闪烁。
    let el = findStylesheetLink(hrefKey(url))
    if (!el) {
      el = document.createElement('link')
      el.rel = 'stylesheet'
      // 必须写 attribute 而不是 IDL 的 `el.href`：后者会被解析成**绝对 URL**，于是
      // 上面的 querySelector 与 `desired.has(getAttribute('href'))` 两条（都用声明里的
      // 相对路径比对）下一轮全部落空 —— 表会被判成「不在期望集合里」反复摘掉重挂。
      el.setAttribute('href', href)
    }
    // 守卫里预装过的那张：把 `media` 翻回 `all` 就生效。此刻它早已下载并解析完，
    // 这次翻转不触发请求、不触发重新下载，只是一次样式重算。
    if (el.hasAttribute(STAGED_ATTR)) {
      el.media = 'all'
      el.removeAttribute(STAGED_ATTR)
    }
    cursor = placeManagedStylesheet(el, cursor)
  }
}

function setMeta(id: string, attr: 'content', value: string): void {
  const el = document.getElementById(id)
  if (el) el.setAttribute(attr, value)
}

type ApplyPageAssetsOptions = {
  /**
   * 跨页过渡期间额外保留的上一页样式表。
   * 新路由样式立刻装上，被替换的样式表延后到 leave 结束再卸，避免滑动背景露出无样式 HTML。
   */
  keepStylesheets?: readonly string[]
}

/** 把一组页面资产应用到当前文档。 */
export function applyPageAssets(assets: PageAssets | undefined, options?: ApplyPageAssetsOptions): void {
  if (!assets) return
  document.title = assets.title
  setMeta('spa-viewport', 'content', assets.viewport)
  setMeta('spa-theme-color', 'content', assets.themeColor)
  const manifest = document.getElementById('spa-manifest')
  if (manifest) manifest.setAttribute('href', versionedAssetUrl(assets.manifest))
  const keep = options?.keepStylesheets ?? []
  applyStylesheets(keep.length > 0 ? [...new Set([...keep, ...assets.stylesheets])] : assets.stylesheets)
}

/**
 * 等这些样式表「已应用」的硬上限。
 *
 * 入户页的四片是 `<link>` 预装的，正常情况**同步就已就绪**（`el.sheet` 非空）。
 * 需要等的只有一种情况：冷启动时 style 尚未解析完 —— 那时等一两帧就够了，所以上限压到
 * 一个渲染帧量级（400ms）。宁可带着未就绪的样式渲染，也不能让入户页白屏等 CSS：
 * 本函数存在的意义是「尽量别在缺样式时画第一帧」，不是「必须等样式」。
 */
const STYLES_READY_TIMEOUT_MS = 400

/**
 * 换页闸门等样式就绪的硬上限。
 *
 * 比入户页的 400ms 宽：创作面两套表各自带 `@import` 链（图标字体 / 主题令牌 / 控件），
 * 冷缓存下等于要等两轮请求。上限必须盖得住这个窗口 —— 之前用 400ms，实测在限速下
 * 闸门提前放开，页面带着「有布局、没图标没配色」的半成品画出来，正是要修的症状。
 * 超时仍然显影：宁可闪一下，也不能让整页一直黑着。
 */
const PAGE_SWAP_STYLES_TIMEOUT_MS = 1500

/** 一张样式表是否已经可用（`sheet` 非空 **且** 它 `@import` 的子表也全部解析完）。 */
function isStylesheetReady(el: HTMLLinkElement): boolean {
  // 跨源样式表的 `sheet` 会受 CORS 限制读不到，但同源站点（/static/…）能读到；
  // 读不到也当作「浏览器已经处理过这张表」，避免在 CORS 场景下白等 400ms。
  try {
    return sheetIsFullyLoaded(el.sheet)
  } catch {
    return true
  }
}

/**
 * 一张（含 `@import` 链的）样式表是否**整棵**都已完成下载与解析。
 *
 * 这是「切换瞬间没样式」的真正开关：`link.sheet` 在**顶层表**解析完的那一刻就非空，
 * 而 `studio.css` / `app.css` / `renderer.css` 开头都带 `@import`（图标字体
 * `ui-icons.css`、主题令牌 `natural-theme.css`、`controls.css` …）。那些子表是**另一次
 * 请求**，晚几十~几百毫秒才落地。
 *
 * 只判 `el.sheet` 的后果是实测可复现的：可见帧里 `studio.css` 已有 1133 条规则，但
 * `ui-icons.css` / `natural-theme.css` 还是空的 —— 页面「有布局、没图标、没配色」，
 * 肉眼就是「没样式」，随后再闪一下补齐。所以这里要顺着 `CSSImportRule.styleSheet`
 * 递归查到底。
 */
function sheetIsFullyLoaded(sheet: CSSStyleSheet | null | undefined, depth = 0): boolean {
  if (!sheet) return false
  // 实战里 @import 嵌套不会超过两层，留个上限防止环状引用把这里变成死循环。
  if (depth > 4) return true
  let rules: CSSRuleList
  try {
    rules = sheet.cssRules
  } catch {
    // 跨源子表读不了规则，无法判断就按「已就绪」处理，绝不因为 CORS 卡住换页。
    return true
  }
  for (let i = 0; i < rules.length; i += 1) {
    const rule = rules[i]
    if (rule.type !== CSSRule.IMPORT_RULE) continue
    if (!sheetIsFullyLoaded((rule as CSSImportRule).styleSheet, depth + 1)) return false
  }
  return true
}

/**
 * 应用一组页面资产，并返回「样式已就位（或 400ms 超时）」的 promise。
 *
 * 给**入户路由的守卫**用：那些页面的第一帧会被用户当作「页面长这样」，一旦在样式缺位时
 * 画出来，随后样式落地就是整页重排 —— 也就是这次要修的那种闪烁。守卫多等这一下（通常 0ms）
 * 比让用户看见两次布局划算。
 *
 * @param assets 目标资产的样式表清单
 * @param options 与 `applyPageAssets` 一致
 * @returns 已就位或超时后 resolve（**永不 reject**）
 */
export function ensurePageAssets(assets: PageAssets | undefined, options?: ApplyPageAssetsOptions): Promise<void> {
  applyPageAssets(assets, options)
  if (typeof document === 'undefined' || !assets) return Promise.resolve()

  const pending = assets.stylesheets
    .map((url) => findStylesheetLink(hrefKey(url)))
    .filter((el): el is HTMLLinkElement => Boolean(el) && !isStylesheetReady(el!))

  if (pending.length === 0) return Promise.resolve()

  return new Promise<void>((resolve) => {
    let remaining = pending.length
    let done = false
    const settle = () => {
      if (done) return
      done = true
      window.clearTimeout(timer)
      resolve()
    }
    const timer = window.setTimeout(settle, STYLES_READY_TIMEOUT_MS)
    for (const el of pending) {
      const onSettled = () => {
        el.removeEventListener('load', onSettled)
        el.removeEventListener('error', onSettled)
        remaining -= 1
        if (remaining <= 0) settle()
      }
      el.addEventListener('load', onSettled)
      el.addEventListener('error', onSettled)
    }
  })
}

/**
 * 把目标页的样式表**预装**进 `<head>`（下载 + 解析，但暂不参与层叠）。
 *
 * 这是「切换瞬间没样式」的正解，取代了先前那套「预载 + 遮罩闸门」：
 *
 * - 运行时插入的 `<link rel=stylesheet>` **不阻塞绘制**，所以「摘旧表 + 挂新表」那一帧
 *   浏览器会先拿外壳样式把新页面画出来 —— 就是无样式首帧。
 * - 而 `link.sheet` 只表示**顶层表**解析完：`studio.css` / `app.css` / `renderer.css`
 *   开头都带 `@import`（图标字体、主题令牌、控件），子表是另一次请求，晚几十~几百毫秒。
 *   靠超时去赌「该等多久」必然出错（限速下实测 1500ms 都不够）。
 *
 * 这里改成 `media="not all"`：请求照发、规则照解析，但媒体条件永不匹配，**当前页面
 * 完全不受影响**（用户还看着上一页）。换页时 `applyStylesheets` 只需把 `media` 翻回
 * `all`，新页面第一帧就是完整样式，无需遮罩、无需等待、无超时赌局。
 *
 * 媒体条件不影响 `@import`：子表同样会被下载并解析，`sheetIsFullyLoaded` 能准确判定就绪。
 *
 * @returns 全部（含 `@import` 子表）就绪返回 true；超时/失败返回 false —— 调用方据此
 *          决定是否退化成「先换页、边画边等」。
 */
export function stagePageStylesheets(
  assets: PageAssets | undefined,
  timeoutMs = PAGE_SWAP_STYLES_TIMEOUT_MS,
): Promise<boolean> {
  if (typeof document === 'undefined' || !assets) return Promise.resolve(true)
  const anchor: Element | null = document.head.querySelector(ANCHOR_SELECTOR)
  /**
   * 预装节点**一次性摆到位**（紧跟 `spa-shell.css`、按清单顺序）。
   *
   * 这一步不能留到换装时做：`applyStylesheets` 用 `cursor.after(el)` 就位，而把一个
   * `<link>` 元素从 DOM 里挪走再插回去，浏览器会把它当成一条新样式表重新加载 ——
   * `sheet` 瞬间回到 null，于是「刚换上的页面又空了一帧」。实测就是这么漏出 1~2 帧
   * `bridge.css` / `renderer.css` 的。预装时（此时 `media="not all"`，本来就不可见）
   * 摆好位置，换装就只剩翻转 `media`，一次 DOM 变更都不产生。
   */
  let cursor: Element | null = anchor
  for (const url of assets.stylesheets) {
    // 已在 `<head>` 里（正在用 / 上一轮预装过）：原样复用，只把仍处「预装」态的按顺序就位。
    const existing = findStylesheetLink(hrefKey(url))
    if (existing) {
      if (existing.hasAttribute(STAGED_ATTR)) cursor = placeManagedStylesheet(existing, cursor)
      continue
    }
    const el = document.createElement('link')
    el.rel = 'stylesheet'
    // `not all` = 永不匹配：下载与解析照常，层叠不参与。
    el.media = 'not all'
    el.setAttribute(STAGED_ATTR, 'css')
    el.setAttribute('href', versionedAssetUrl(url))
    cursor = placeManagedStylesheet(el, cursor)
  }
  return whenStylesheetsApplied(assets.stylesheets, timeoutMs)
}

/**
 * 目标清单里的样式表是否**全都没问题**（存在、且含 `@import` 的整棵树都解析完）。
 *
 * 给 `App.vue` 判断「能不能直接无遮罩换装」用：为真时 `applyPageAssets` 只是一次
 * `media` 翻转，同步完成，新页面不会出现任何无样式帧。
 */
export function arePageStylesheetsReady(assets: PageAssets | undefined): boolean {
  if (typeof document === 'undefined' || !assets) return true
  return assets.stylesheets.every((url) => {
    const el = findStylesheetLink(hrefKey(url))
    return Boolean(el) && isStylesheetReady(el!)
  })
}

/**
 * 等一组样式表**整棵树解析完成**（含 `@import` 子表）或超时。
 *
 * 两处用到它：
 * - `stagePageStylesheets`：预装（`media="not all"`）期间等就绪，**不遮任何东西**，
 *   用户仍看着完整的上一页；
 * - 换页兜底闸门：表已经装好但还没解析完时，`App.vue` 用
 *   `html[data-page-assets-pending]` 遮住内容，等这里 resolve 再显影。
 *
 * 用 `requestAnimationFrame` 轮询而不是只听 `load` 事件：节点可能在挂监听之前就已经
 * 解析完（预装复用的常见情形），那时不会再补发 `load`，只能靠重读一次 `sheet` 收尾。
 */
export function whenStylesheetsApplied(
  urls: readonly string[],
  timeoutMs = PAGE_SWAP_STYLES_TIMEOUT_MS,
): Promise<boolean> {
  if (typeof document === 'undefined' || urls.length === 0) return Promise.resolve(true)
  const findPending = () =>
    urls
      .map((url) => findStylesheetLink(hrefKey(url)))
      .filter((el): el is HTMLLinkElement => Boolean(el) && !isStylesheetReady(el!))
  if (findPending().length === 0) return Promise.resolve(true)
  return new Promise<boolean>((resolve) => {
    let done = false
    const watched = new Set<HTMLLinkElement>()
    // 超时 = 没等到 → 返回 false，调用方据此退化成「先画再补」。
    const settle = (complete: boolean) => {
      if (done) return
      done = true
      window.clearTimeout(timer)
      resolve(complete)
    }
    const timer = window.setTimeout(() => settle(false), timeoutMs)
    const check = () => {
      if (done) return
      const pending = findPending()
      if (pending.length === 0) {
        settle(true)
        return
      }
      for (const el of pending) {
        if (watched.has(el)) continue
        watched.add(el)
        el.addEventListener('load', check, { once: true })
        el.addEventListener('error', check, { once: true })
      }
      // 逐帧复查兜底：表若在挂监听之前就已解析完（预装节点的常见情形），不会再补发
      // `load`，只能靠重新读一次 `sheet` 收尾。超时上限保证这里不会无限轮询。
      window.requestAnimationFrame(check)
    }
    check()
  })
}
