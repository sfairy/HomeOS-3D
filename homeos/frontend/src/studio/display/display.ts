import { PanelRenderer } from '../panel-renderer/renderer'
import { componentFamiliesForDocument, ensureRegistryComponents } from '../panel-renderer/registry/index'
import type { DomControl } from '@/studio/shared/util/dom'
import { navigateInShell } from '@/studio/platform/shell-navigation'
import { assertStudioApiResponse, requestStudioApi, type StudioApiResult } from '@/studio/shared/api/request'
import { haSourceChangedMessage } from '@/kernel/ha-source-messages'
import { readHAEntityCatalog } from '@/studio/shared/ha-entity-catalog'
import { appNotify } from '@/kernel/bridge/store-bridge'
import { userMessage } from '@/kernel/core/user-message'
import { clearSharedSidebarBackground, publishSharedSidebarBackground } from '../../kernel/sidebar-background'
import { createDisplayRecovery } from './recovery'

/**
 * iPhone 主屏 PWA 的画布高度校正（`display.js` 的 `Y`）。
 *
 * 返回 `0` 表示「不需要校正」；返回正数表示应当使用的高度（= `screen.height`）。
 *
 * 只在**同时**满足这些条件时生效（任一不满足都返回 0，宁可不动）：
 * - iPhone（不含 iPad、HomeOS 原生壳 `HA-Bridge-Apple`）；
 * - `display-mode: standalone`（从主屏幕打开）；
 * - 视觉视口没有纵向偏移（地址栏展开/收起过程中 `offsetTop > 1` 时尺寸不可信）；
 * - 横竖屏方向与 `screen` 一致，且宽度也对得上（否则说明取到的不是全屏尺寸）；
 * - 当前焦点不是输入框（聚焦输入时 iOS 会顶起视口，此时对齐会锁死错误高度）；
 * - `screen.height - 视口高度` 恰好等于底部安全区，或 `documentElement.clientHeight`
 * 已经等于 `screen.height`（两种都说明「差的那一截」就是被裁掉的部分）。
 */
function iphoneStandaloneDisplayHeight(
  viewportWidth: number,
  viewportHeight: number,
  visualViewport: { offsetTop?: number } | null,
): number {
  const userAgent = navigator.userAgent || ''
  if (!/iPhone/i.test(userAgent) || /\bHA-Bridge-Apple\//i.test(userAgent)) return 0
  const isStandalone =
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches === true
  if (!isStandalone) return 0
  if (Math.abs(visualViewport?.offsetTop ?? 0) > 1) return 0
  let screenWidth = Number(window.screen?.width) || 0
  let screenHeight = Number(window.screen?.height) || 0
  if (viewportWidth > viewportHeight !== screenWidth > screenHeight) {
    ;[screenWidth, screenHeight] = [screenHeight, screenWidth]
  }
  const missingHeight = screenHeight - viewportHeight
  if (Math.round(screenWidth) !== viewportWidth || !Number.isFinite(missingHeight) || missingHeight < 0) return 0
  const activeElement = document.activeElement as (HTMLElement & { isContentEditable?: boolean }) | null
  if (
    activeElement?.isContentEditable ||
    activeElement?.matches?.('textarea, input:not([type=range]):not([type=checkbox]):not([type=radio])')
  )
    return 0
  const previousHeight =
    Number.parseFloat(document.documentElement.style.getPropertyValue('--display-iphone-pwa-height')) || 0
  // 已经不缺高度：保持上次结论（避免在「刚好相等」的两帧之间来回抖动）。
  if (missingHeight === 0) return previousHeight === screenHeight ? screenHeight : 0
  const bottomInset = Number.parseFloat(
    window.getComputedStyle(document.documentElement).getPropertyValue('--display-safe-area-bottom'),
  )
  const matchesBottomInset = bottomInset > 0 && Math.abs(missingHeight - bottomInset) <= 1
  const matchesClientHeight = document.documentElement.clientHeight === screenHeight
  return matchesBottomInset || matchesClientHeight ? screenHeight : 0
}

function syncAppleDisplaySurface(boardConfig: any, env = window) {
  const { document: documentNode, navigator: nav } = env,
    isIosDevice =
      /iPad|iPhone|iPod/i.test(nav.userAgent || '') ||
      (/Macintosh/i.test(nav.userAgent || '') && Number(nav.maxTouchPoints || 0) > 1),
    isStandalone = nav.standalone === true || env.matchMedia?.('(display-mode: standalone)').matches === true
  if (!isIosDevice || !isStandalone) return
  const canvasBackground = boardConfig?.canvas?.background,
    surfaceColor =
      canvasBackground?.type === 'color' &&
      typeof canvasBackground.color == 'string' &&
      env.CSS?.supports('color', canvasBackground.color)
        ? canvasBackground.color
        : '#070b0e'
  documentNode.documentElement.style.setProperty('--display-surface-background', surfaceColor),
    documentNode.querySelector('meta[name="theme-color"]')?.setAttribute('content', surfaceColor)
}

function syncIpadPwaDisplay(env = window): (() => void) | null {
  const nav = env.navigator,
    agent = nav.userAgent || '',
    isIpad = /iPad/i.test(agent) || (/Macintosh/i.test(agent) && Number(nav.maxTouchPoints || 0) > 1)
  if (!isIpad || env.self !== env.top || /\bHomeOS-Apple\//i.test(agent)) return null
  const statusBarMeta = env.document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]'),
    previousStatusBarStyle = statusBarMeta?.getAttribute('content') ?? null,
    isStandalone = nav.standalone === true || env.matchMedia?.('(display-mode: standalone)').matches === true
  statusBarMeta?.setAttribute('content', 'default')
  env.document.documentElement.classList.toggle('ipad-pwa-display', isStandalone)
  return () => {
    if (previousStatusBarStyle !== null) statusBarMeta?.setAttribute('content', previousStatusBarStyle)
    env.document.documentElement.classList.remove('ipad-pwa-display')
  }
}

let disposeActiveDisplay: (() => void) | null = null

/** 素材版本独立轮询的节流窗口（毫秒）。 */
const ASSETS_VERSION_POLL_INTERVAL_MS = 30000

/**
 * 本轮轮询拿到的素材版本结论。
 *
 * - `key`：拿到了 `builtin:user` 规范化键；
 * - `skipped`：还在节流窗口内，本轮不检查素材；
 * - `failed`：独立版本请求失败 —— 调用方必须**中止**本轮刷新（与原有语义一致）。
 */
type AssetsVersionOutcome = { kind: 'key'; key: string } | { kind: 'skipped' } | { kind: 'failed' }

/** 素材版本载荷（`/revision` 的 `assetVersions` 与 `/assets/version` 同形）。 */
type AssetsVersionSource = { builtin?: unknown; user?: unknown }

/** 把「内置 / 用户素材版本」拼成可比较的键。 */
function joinAssetsVersion(versionSource: AssetsVersionSource | null | undefined): string {
  return String(versionSource?.builtin || '') + ':' + String(versionSource?.user || '')
}

/**
 * 解析本轮要用的素材版本键（`display.js` 的 `display_assets=1` 消费方式）。
 *
 * 优先用 `/projects/{id}/revision?display_assets=1` 随 revision 一起下发的 `assetVersions`：
 * 中控不加载编辑器，却也必须在**同一次轮询**里知道素材有没有换过，否则每次都要多开
 * 一条 `/assets/version` 请求。老后端不返回 `assetVersions` 时回退到独立请求，行为不变。
 *
 * 抽成模块级函数：`bootDisplay` 的刷新闭包已贴复杂度上限，内联这段会直接顶超门禁。
 */
async function resolveAssetsVersionOutcome(
  revisionResponse: { assetVersions?: AssetsVersionSource | null } | null | undefined,
  lastCheckAt: number,
  request: (path: string) => Promise<AssetsVersionSource | null | undefined>,
): Promise<AssetsVersionOutcome> {
  if (revisionResponse?.assetVersions) {
    return { kind: 'key', key: joinAssetsVersion(revisionResponse.assetVersions) }
  }
  if (Date.now() - lastCheckAt < ASSETS_VERSION_POLL_INTERVAL_MS) return { kind: 'skipped' }
  const versionResponse = await request('/assets/version')
  return versionResponse ? { kind: 'key', key: joinAssetsVersion(versionResponse) } : { kind: 'failed' }
}

/** 引导展示页（重复调用会先回收上一次）。 */
export function bootDisplay(): void {
  teardownDisplay()

  const displayRootElement = document.querySelector<DomControl>('#display-root'),
    displayShellElement = document.querySelector<DomControl>('#display-shell'),
    /**
     * 本引导脚本的副作用（全局监听、定时器、bootstrap 请求）全部假定 `#display-shell` /
     * `#display-root` 契约存在。它由 `DisplayView.vue` 在 `onMounted` 里动态 `import()`，而这条
     * import 链是异步的（display-boot → display-startup → hls → display）。若在引导前视图已经卸载
     * —— 守卫重定向（未登录/未激活去 /login）、用户提前点走、dev 期热重载 —— 文档里已经没有任何
     * 展示页节点，两个 querySelector 都是 null，此时再初始化只会刷出两类「Uncaught TypeError」
     * 且对页面毫无收益：
     *   · `window.resize` → syncViewportSize 写 `null.style`（boot-guard 的首帧轻推就会触发）；
     *   · bootstrap 失败 → 兜底渲染在 `null` 上调用 `replaceChildren`。
     * 因此契约缺失时整体跳过初始化，等下一次真实挂载（同一模块会被重新 boot）再起。
     */
    hasDisplayDomContract = !!displayRootElement && !!displayShellElement,
    isCapturePreview = new URLSearchParams(window.location.search).get('capturePreview') === '1'
  document.documentElement.classList.toggle('capture-preview', isCapturePreview)
  // 展示端有两种宿主：独立整屏大屏（`/display/:projectId`、`/homeos/:name`）与
  // **总览首页 `/`**（嵌进 MainLayout 的内容区）。前者按视口定尺，后者必须按父容器定尺
  // —— 否则 100vw×100vh 会把顶栏、右侧栏与页脚一起盖住。
  const isEmbeddedOverview = !(
    window.location.pathname.startsWith('/display/') || window.location.pathname.startsWith('/homeos/')
  )
  document.documentElement.classList.toggle('display-embedded', isEmbeddedOverview)
  const restoreIpadPwaDisplay = isEmbeddedOverview ? null : syncIpadPwaDisplay()

  /**
   * 展示端强制 3D 面板背景透明。
   *
   * 模板默认值（bridge/definition.ts）与历史项目文档都可能带 `backgroundVisible: true`，
   * 那会在场景里铺一块不透明地面 + 网格，挡住下方的开关灯背景图。WebGL 通路本身已是
   * alpha 合成（alpha:true + clearAlpha 0），因此只要把 backgroundVisible 归一成 false，
   * 房子周围就会透出背景图。这里在渲染前统一改写；编辑端走的是另一条通路，不受影响。
   */
  function normalizeDisplayDocument(documentPayload: any): any {
    if (!documentPayload || typeof documentPayload !== 'object') return documentPayload
    const collections: any[][] = [
      Array.isArray(documentPayload.sharedComponents) ? documentPayload.sharedComponents : [],
    ]
    for (const page of Array.isArray(documentPayload.pages) ? documentPayload.pages : []) {
      collections.push(Array.isArray(page?.components) ? page.components : [])
    }
    for (const components of collections) {
      for (const component of components) {
        if (component?.type !== 'interaction3d') continue
        const properties = component.properties || (component.properties = {})
        if (properties.backgroundVisible !== false) properties.backgroundVisible = false
      }
    }
    return documentPayload
  }
  let project: any = null,
    lastRevision: any = null,
    lastGlobalPopupRevision: any = null,
    panelRenderer: any = null
  let embeddedResizeObserver: ResizeObserver | null = null,
    refreshPromise: any = null,
    loadedAssetsVersion: any = null,
    entityRecords: any = [],
    deviceRecords: any = [],
    translationResources: Record<string, any> = {},
    syncPromise: any = null,
    lastSyncFingerprint: any = null,
    hasTranslations = false,
    lastCatalogFingerprint: any = null,
    lastAssetsCheckAt = 0,
    assetsVersion: any = null
  const isEmbeddedFrame = window.self !== window.top
  let visibleBounds: any = null
  function isAppleMobile() {
    const userAgent = navigator.userAgent || ''
    return (
      /iPad|iPhone|iPod/i.test(userAgent) || (/Macintosh/i.test(userAgent) && Number(navigator.maxTouchPoints || 0) > 1)
    )
  }
  /** 视口尺寸（苹果整屏设备优先用 `screen`，其余走 `visualViewport` → `innerWidth` 兜底）。 */
  function viewportSizePx(useScreenSize: boolean) {
    const widthPx = Math.round(
        Number(useScreenSize ? window.screen?.width : window.visualViewport?.width) ||
          Number(window.innerWidth) ||
          Number(document.documentElement.clientWidth),
      ),
      heightPx = Math.round(
        Number(useScreenSize ? window.screen?.height : window.visualViewport?.height) ||
          Number(window.innerHeight) ||
          Number(document.documentElement.clientHeight),
      )
    return { widthPx, heightPx }
  }
  /**
   * iPhone 主屏（standalone）的高度校正。
   *
   * `100vh` 比真实屏幕矮一截（底部工具栏/圆角区域被算进视觉视口），画布底部与导航会被裁掉。
   * 命中时返回 `screen.height` 并写进 CSS 变量，让 `html, body` 的高度一起跟上。
   */
  function applyIphonePwaHeight(widthPx: number, heightPx: number) {
    const iphonePwaHeight = iphoneStandaloneDisplayHeight(widthPx, heightPx, window.visualViewport)
    if (!iphonePwaHeight) {
      document.documentElement.style.removeProperty('--display-iphone-pwa-height')
      return heightPx
    }
    document.documentElement.style.setProperty('--display-iphone-pwa-height', `${iphonePwaHeight}px`)
    return iphonePwaHeight
  }
  /** 计算画布尺寸（含横竖屏纠正、嵌入父容器覆盖、iPhone 主屏高度校正）。 */
  function measureDisplaySize(displayShell: HTMLElement) {
    const shouldUseScreenSize = !isEmbeddedFrame && isAppleMobile(),
      // 嵌入总览时改用父容器（MainLayout 内容区）的布局尺寸：clientWidth/Height 不受
      // ScaledViewport 的 transform: scale 影响，得到的正是 #display-shell 需要的未缩放尺寸。
      embeddedParentElement = isEmbeddedOverview ? displayShell.parentElement : null
    const viewport = viewportSizePx(shouldUseScreenSize)
    let widthPx = viewport.widthPx
    let heightPx = viewport.heightPx
    if (shouldUseScreenSize && window.innerWidth >= window.innerHeight !== widthPx >= heightPx)
      [widthPx, heightPx] = [heightPx, widthPx]
    // 嵌入总览：以父容器尺寸覆盖视口尺寸（父容器尚未布局出尺寸时保留视口值兜底）。
    if (embeddedParentElement && embeddedParentElement.clientWidth > 0 && embeddedParentElement.clientHeight > 0) {
      widthPx = Math.round(embeddedParentElement.clientWidth)
      heightPx = Math.round(embeddedParentElement.clientHeight)
    }
    if (!widthPx || !heightPx) return null
    return { widthPx, heightPx: applyIphonePwaHeight(widthPx, heightPx), shouldUseScreenSize }
  }
  function applyDisplaySize(displayShell: HTMLElement, widthPx: number, heightPx: number, useScreenSize: boolean) {
    let width = widthPx
    let height = heightPx
    if (isEmbeddedFrame && visibleBounds) {
      width = Math.min(width, visibleBounds.width)
      height = Math.min(height, visibleBounds.height)
      displayShell.style.left = visibleBounds.left + 'px'
      displayShell.style.top = visibleBounds.top + 'px'
    }
    displayShell.style.width = width + 'px'
    displayShell.style.height = height + 'px'
    panelRenderer?.resize()
    if (!useScreenSize) return
    document.documentElement.style.width = width + 'px'
    document.documentElement.style.height = height + 'px'
    document.body.style.width = width + 'px'
    document.body.style.height = height + 'px'
  }
  function syncViewportSize() {
    // 见文件头契约说明：视图已卸载时本函数只剩「让 resize 抛 null.style」这一副作用。
    const displayShell = displayShellElement
    if (!displayShell) return
    const measured = measureDisplaySize(displayShell)
    if (measured) applyDisplaySize(displayShell, measured.widthPx, measured.heightPx, measured.shouldUseScreenSize)
  }
  /** 带业务错误码的请求错误（后端 detail.code 原样带出）。 */
  type DisplayRequestError = Error & { code?: string }

  /**
   * 嵌入总览时用 ResizeObserver 跟随父容器（MainLayout 内容区）尺寸。
   *
   * `window.resize` 只在窗口尺寸变化时触发；而右栏折叠、页脚内容增减、顶栏换行
   * 都会改变内容区尺寸，因此必须额外观察父容器，否则 `#display-shell` 会保持旧尺寸。
   */
  function observeEmbeddedParent() {
    if (!isEmbeddedOverview || typeof ResizeObserver !== 'function') return
    const embeddedParentElement = displayShellElement?.parentElement
    if (!embeddedParentElement) return
    embeddedResizeObserver?.disconnect()
    embeddedResizeObserver = new ResizeObserver(() => syncViewportSize())
    embeddedResizeObserver.observe(embeddedParentElement)
  }

  /** 可安全交给浏览器缓存/ETag 重校验的展示页数据（其余请求仍绕缓存取实时状态）。 */
  function isConditionalDisplayEndpoint(path: string) {
    return (
      /^\/projects\/[^/?#]+\/draft$/.test(path) ||
      path === '/assets/version' ||
      path === '/assets/builtin' ||
      path === '/assets/user'
    )
  }

  async function apiRequest(path: string) {
    const startupEntry = window.HomeOSDisplayStartup?.take!(path)!,
      conditionalRequest = isConditionalDisplayEndpoint(path)
    let result: StudioApiResult
    try {
      result = startupEntry
        ? { ...(await startupEntry.result), text: '' }
        : await requestStudioApi(path, {
            cache: conditionalRequest ? 'default' : 'no-store',
            cacheBuster: !conditionalRequest,
            headers: { 'Cache-Control': 'no-cache' },
            timeoutMs: 20000,
            timeoutMessage: '仪表盘更新请求超时，请检查网络连接。',
          })
    } catch (caughtError: any) {
      throw startupEntry?.controller?.signal.aborted ? new Error('仪表盘更新请求超时，请检查网络连接。') : caughtError
    }
    // 展示页与总览共用同一登录会话：未登录回登录页（shell 内路由），不当作错误上抛。
    if (result.response.status === 401) return (navigateInShell('/login'), null)
    return assertStudioApiResponse(
      {
        response: result.response,
        payload: result.payload ?? (result.response.ok && result.response.status !== 204 ? {} : null),
      },
      {
        licenseRestrictedFallback: '授权后台正在验证，请稍后重试。',
        fallbackMessage: '请求失败。',
        linkError: true,
      },
    )
  }
  async function refreshCatalog(knownStatus?: any) {
    return (
      syncPromise ||
      ((syncPromise = (async () => {
        const syncStatus = knownStatus || (await apiRequest('/ha/sync/status'))
        if (!syncStatus) return
        const fingerprint = syncStatus.configured
            ? JSON.stringify([
                Number.isFinite(Number(syncStatus.catalogRevision))
                  ? Number(syncStatus.catalogRevision)
                  : syncStatus.lastFullSyncAt || '',
                Number(syncStatus.counts?.entities || 0),
                Number(syncStatus.counts?.devices || 0),
                Number(syncStatus.counts?.areas || 0),
              ])
            : 'not-configured',
          hasCatalogChange = fingerprint !== lastSyncFingerprint,
          shouldRefreshTranslations = !!(
            syncStatus.configured &&
            syncStatus.connected &&
            (!hasTranslations || hasCatalogChange)
          )
        if (!(!hasCatalogChange && !shouldRefreshTranslations)) {
          if (!syncStatus.configured) {
            ;(entityRecords = []),
              (deviceRecords = []),
              (translationResources = {}),
              (lastSyncFingerprint = fingerprint),
              (hasTranslations = true),
              pushCatalogToRenderer()
            return
          }
          if (hasCatalogChange) {
            const catalog = await readHAEntityCatalog(async (limit, offset) => {
              const entityPage = await apiRequest('/ha/entities?limit=' + limit + '&offset=' + offset)
              return entityPage || undefined
            }).catch(async (catalogFailure: any) => {
              if (catalogFailure?.code !== 'HA_CATALOG_CHANGED' && catalogFailure?.code !== 'HA_SOURCE_CHANGED') {
                throw catalogFailure
              }
              return readHAEntityCatalog(async (limit, offset) => {
                const entityPage = await apiRequest('/ha/entities?limit=' + limit + '&offset=' + offset)
                return entityPage || undefined
              })
            })
            entityRecords = catalog
            const deviceResponse = await apiRequest('/ha/devices').catch(() => null)
            deviceResponse && (deviceRecords = deviceResponse.items || []), (lastSyncFingerprint = fingerprint)
          }
          if (shouldRefreshTranslations) {
            const translationResponse = await apiRequest('/ha/translations').catch(() => null)
            translationResponse
              ? ((translationResources = translationResponse.resources || {}), (hasTranslations = true))
              : (hasTranslations = false)
          }
          pushCatalogToRenderer()
        }
      })()
        .catch((catalogError: unknown) => {
          /*
           * 来源变化要单独解释。
           *
           * 换 HA 之后，仍在路上的旧来源响应会以 `HA_SOURCE_CHANGED` 失败；此时
           * 「设备目录刷新失败」会让用户以为网络坏了。其余错误继续静默（由下一次
           * 状态检查自然重试），只有来源变化值得报出来 —— 它需要用户主动再刷一次。
           */
          const sourceMessage = haSourceChangedMessage(catalogError, 'catalog')
          sourceMessage &&
            window.HomeOSLog?.warn?.(sourceMessage, {
              phase: 'display-catalog',
            })
        })
        .finally(() => {
          syncPromise = null
        })),
      syncPromise)
    )
  }
  function buildCatalogFingerprint() {
    const entityRows = entityRecords.map((entity: any) => [
        entity.entityId || '',
        entity.domain || '',
        entity.name || '',
        entity.icon || '',
        entity.deviceId || '',
        entity.platform || '',
        entity.translationKey || '',
        entity.uniqueId || '',
        entity.originalName || '',
        entity.status || '',
        entity.disabledBy || '',
        // 显示精度会影响实体名后缀与面板数值（F2），改了要重推目录。
        entity.displayPrecision ?? '',
        entity.suggestedDisplayPrecision ?? '',
      ]),
      deviceRows = deviceRecords.map((device: any) => [
        device.deviceId || '',
        device.name || '',
        device.manufacturer || '',
        device.model || '',
        device.status || '',
      ]),
      translationEntries = Object.entries(translationResources).sort(([firstLocale], [secondLocale]) =>
        firstLocale.localeCompare(secondLocale),
      )
    return JSON.stringify([entityRows, deviceRows, translationEntries])
  }
  function pushCatalogToRenderer() {
    if (!panelRenderer) return
    const catalogFingerprint = buildCatalogFingerprint(),
      // 来源标识参与指纹 —— 换 HA 后即使实体逐条相同，也必须重推一次，
      // 否则渲染端会继续用旧来源的 device_id 解析设备（表现为「设备错位」）。
      catalogSource = String(entityRecords.find?.((entityRecord: any) => entityRecord?.haSource)?.haSource || '')
    catalogFingerprint + '\u0000' + catalogSource !== lastCatalogFingerprint &&
      ((lastCatalogFingerprint = catalogFingerprint + '\u0000' + catalogSource),
      panelRenderer.setEntityCatalog(entityRecords, translationResources, deviceRecords, catalogSource))
  }
  async function resolveOverviewProject() {
    // 总览首页（`/`）：展示「当前活动仪表盘」。
    //
    // 由后端 `GET /projects/active` 单源解析（偏好键 → 最近更新的项目），前端不再把
    // `/projects` 的 id 与 `/config/project/active` 的 `activeProfileId` 对一遍 ——
    // 那是布局方案的 id 空间（如 `default`），与仪表盘 UUID 不是一回事，比对必然落空。
    const activeResponse = await apiRequest('/projects/active')
    return activeResponse?.active || null
  }
  async function resolveProject() {
    const pathname = window.location.pathname
    if (pathname.startsWith('/display/'))
      return {
        id: decodeURIComponent(pathname.slice(9)),
        name: '',
      }
    if (pathname.startsWith('/homeos/')) {
      const projectName = decodeURIComponent(pathname.slice('/homeos/'.length)).trim()
      if (!projectName) throw new Error('仪表盘名称不能为空。')
      const projectsResponse = await apiRequest('/projects')
      if (!projectsResponse) return null
      const projectMatches = (projectsResponse.items || []).filter(
        (projectCandidate: any) => projectCandidate.name === projectName,
      )
      if (!projectMatches.length) throw new Error('找不到仪表盘“' + projectName + '”。')
      if (projectMatches.length > 1) throw new Error('仪表盘名称“' + projectName + '”重复，请先在编辑器中改名。')
      return projectMatches[0]
    }
    // 总览首页：无路径参数，按当前活动仪表盘展示。
    const overviewProject = await resolveOverviewProject()
    if (!overviewProject) {
      // 用独立错误码与「加载失败」区分：全新安装本就没有仪表盘，这是**正常空状态**，
      // 不该走整屏失败 splash（见 handleDisplayError 里的 NO_DASHBOARD 分支）。
      const noDashboardError: DisplayRequestError = new Error(
        '还没有可展示的仪表盘。请以管理员身份进入「设置 → 布局」打开仪表盘编辑器创建。',
      )
      throw ((noDashboardError.code = 'NO_DASHBOARD'), noDashboardError)
    }
    return overviewProject
  }
  async function refreshDisplay() {
    if (project)
      return (
        refreshPromise ||
        ((refreshPromise = (async () => {
          if (!panelRenderer) refreshCatalog().catch(() => null)
          const assetsPromise = panelRenderer
            ? null
            : Promise.all([apiRequest('/assets/version'), apiRequest('/assets/builtin'), apiRequest('/assets/user')])
                .then(([versionResponse, builtinResponse, userResponse]) => ({
                  versions: versionResponse,
                  builtin: builtinResponse,
                  user: userResponse,
                }))
                .catch((assetsError) => ({
                  error: assetsError,
                }))
          let revisionResponse: any = null,
            hasAssetsChange = loadedAssetsVersion !== assetsVersion
          if (panelRenderer) {
            // `display_assets=1`：中控不加载编辑器，但仍要在**同一次轮询**里知道
            // 「内置/用户素材有没有换过」（display.js 的消费方式）。缺这个参数
            // 时每次都要多开一条 `/assets/version` 请求。
            if (
              ((revisionResponse = await apiRequest(
                '/projects/' + encodeURIComponent(project.id) + '/revision?display_review=1&display_assets=1',
              )),
              !revisionResponse)
            )
              return
            // revision 轮询顺带带回 HA 目录摘要。用它驱动目录刷新，
            // 避免再开一条 `/ha/sync/status`（指纹未变时整段请求都省掉）。
            refreshCatalog(revisionResponse.displayReview === 1 ? revisionResponse.haCatalog : undefined).catch(
              () => null,
            )
            const assetsOutcome = await resolveAssetsVersionOutcome(revisionResponse, lastAssetsCheckAt, apiRequest)
            if (assetsOutcome.kind === 'failed') return
            if (assetsOutcome.kind === 'key') {
              ;(hasAssetsChange = loadedAssetsVersion !== assetsOutcome.key),
                (assetsVersion = assetsOutcome.key),
                (lastAssetsCheckAt = Date.now())
            }
            if (
              !hasAssetsChange &&
              revisionResponse.revision === lastRevision &&
              revisionResponse.globalPopupRevision === lastGlobalPopupRevision
            )
              return
          }
          const draftResponse = await apiRequest('/projects/' + encodeURIComponent(project.id) + '/draft')
          if (!draftResponse) return
          const displayDocument = normalizeDisplayDocument(draftResponse.document)
          // 共享组件 → Vue 侧边栏的桥接：把当前仪表盘的共享页面背景发布出去，
          // 侧边栏按订阅结果渲染（没有共享背景时回退到 layoutConfig.sidebarBackground）。
          publishSharedSidebarBackground(project.id, displayDocument, displayDocument?.canvas)
          window.HomeOSDisplayBoot?.setDocument!(displayDocument), syncAppleDisplaySurface(displayDocument)
          let targetAssetsVersion = assetsVersion,
            builtinAssets: any = null,
            userAssets: any = null
          if (!panelRenderer && assetsPromise) {
            const assetsBundle: any = await assetsPromise
            if (assetsBundle.error) throw assetsBundle.error
            const versionsPayload = assetsBundle.versions
            ;(targetAssetsVersion = (versionsPayload?.builtin || '') + ':' + (versionsPayload?.user || '')),
              (assetsVersion = targetAssetsVersion),
              (lastAssetsCheckAt = Date.now()),
              (builtinAssets = assetsBundle.builtin),
              (userAssets = assetsBundle.user)
          } else {
            if (hasAssetsChange || loadedAssetsVersion !== targetAssetsVersion) {
              const fetchedAssetsVersion = assetsVersion ? null : await apiRequest('/assets/version')
              if (
                ((targetAssetsVersion = fetchedAssetsVersion
                  ? (fetchedAssetsVersion.builtin || '') + ':' + (fetchedAssetsVersion.user || '')
                  : targetAssetsVersion),
                (assetsVersion = targetAssetsVersion),
                (lastAssetsCheckAt = Date.now()),
                ([builtinAssets, userAssets] = await Promise.all([
                  apiRequest('/assets/builtin'),
                  apiRequest('/assets/user'),
                ])),
                !builtinAssets || !userAssets)
              )
                return
            }
          }
          const title = project.name || draftResponse.document?.name || '全屋智能家居'
          if (
            ((document.title = title + ' · 全屋智能家居'),
            panelRenderer ||
              ((panelRenderer = new PanelRenderer(displayRootElement!, {
                displayConnection,
                onError: (rendererError: unknown) => appNotify(userMessage(rendererError), 'error'),
                scaleMode: 'contain',
              })),
              pushCatalogToRenderer()),
            builtinAssets &&
              userAssets &&
              (panelRenderer.refreshBuiltinAssets([...(builtinAssets.items || []), ...(userAssets.items || [])]),
              (loadedAssetsVersion = targetAssetsVersion)),
            lastRevision === draftResponse.revision && lastGlobalPopupRevision === draftResponse.globalPopupRevision)
          )
            return
          const currentPagePath = panelRenderer.page?.path || null
          // 只下载这份草稿真正用到的组件族：全量的 8 个族里有 7 个在多数项目上都是白下载。
          await ensureRegistryComponents(componentFamiliesForDocument(displayDocument))
          panelRenderer.setDocument(displayDocument, currentPagePath),
            window.HomeOSDisplayBoot?.ready!(displayRootElement!)!,
            (lastRevision = draftResponse.revision),
            (lastGlobalPopupRevision = draftResponse.globalPopupRevision)
        })().finally(() => {
          refreshPromise = null
        })),
        refreshPromise)
      )
  }
  async function bootstrap() {
    syncViewportSize(),
      observeEmbeddedParent(),
      (project = await resolveProject()),
      window.HomeOSLog?.setContext!({
        projectId: project?.id || '',
      })!,
      project && (await refreshDisplay())
  }
  function refreshIfVisible() {
    document.visibilityState === 'visible' && (window.HomeOSDisplayBoot?.failed || safeRefresher.refreshNow())
  }
  function handleLifecycleResume() {
    if (document.visibilityState === 'hidden') {
      panelRenderer?.suspendCameraMedia?.()
      return
    }
    panelRenderer?.resumeCameraMedia?.()
    document.visibilityState === 'visible' && ((lastAssetsCheckAt = 0), refreshIfVisible())
  }
  function handleDisplayError(displayError: any) {
    window.HomeOSLog?.error!(displayError, {
      phase: 'display-refresh',
    })!
    if (displayError?.code === 'NO_DASHBOARD') {
      panelRenderer?.destroy(), (panelRenderer = null), (lastRevision = null)
      window.HomeOSDisplayBoot?.reveal!()!
      const noDashboardElement = document.createElement('p')
      ;(noDashboardElement.className = 'display-error'),
        (noDashboardElement.textContent = displayError.message),
        displayRootElement?.replaceChildren(noDashboardElement)
      return
    }
    if ((window.HomeOSDisplayBoot?.fail!(displayError), displayError?.code !== 'UI_PACK_RESTRICTED')) return
    panelRenderer?.destroy(), (panelRenderer = null), (lastRevision = null)
    const displayErrorElement = document.createElement('p')
    ;(displayErrorElement.className = 'display-error'),
      (displayErrorElement.textContent = displayError.message),
      displayRootElement?.replaceChildren(displayErrorElement)
  }
  // 弱网 / 断线「原页恢复」：临时性失败按退避重试，确定性失败交回 handleDisplayError。
  // 不再整页 `location.reload()` —— 那会重建 3D 场景，墙屏上是一次几秒的黑屏。
  const recovery = createDisplayRecovery({
    refresh: async () => {
      await refreshDisplay()
    },
    // 与上游一致：双参数驱动横幅 —— `interrupted` 是网络恢复中，
    // `haOffline` 只是 HA 侧断开（本地内容仍可看，不该说「连接已中断」）。
    notify: (interrupted, haOffline) => {
      const connectionStatus = document.querySelector<HTMLElement>('#display-connection-status')
      if (connectionStatus) {
        connectionStatus.hidden = !interrupted
        connectionStatus.textContent = haOffline ? 'Home Assistant 连接已断开，等待恢复…' : '连接已中断，正在重连…'
      }
      window.dispatchEvent(new CustomEvent('hb-display-recovery', { detail: { interrupted, haOffline } }))
    },
    block: (error) => handleDisplayError(error),
    isStarting: () => Boolean(window.HomeOSDisplayBoot?.pending),
  })
  const displayConnection = {
    get controlsAvailable() {
      return recovery.controlsAvailable
    },
    get epoch() {
      return recovery.epoch
    },
    get haOffline() {
      return recovery.haOffline
    },
    controlError() {
      const message = recovery.haOffline
        ? 'Home Assistant 连接已断开，等待恢复…'
        : recovery.controlsAvailable
          ? '连接已更新，请重新操作。'
          : '当前未连接，设备操作未发送。'
      appNotify(message, 'warning')
      return new Error(message)
    },
  }
  // 所有刷新（周期兜底 / 页面恢复 / WS 事件）都必须走 `recovery.check`：
  // 「一次抖动不算断线、连续两次才中断」的判定在恢复控制器里，绕过它直接刷新
  // 就等于把修复架空（之前 `refreshNow` 就是直接 `refreshDisplay`
  // 并在失败时立刻 `lost`）。
  const safeRefresher = {
    refreshNow: () => recovery.check(),
    check: () => recovery.check(),
  }
  const handleOrientationChange = () => window.setTimeout(syncViewportSize, 100)
  let viewportObserver: IntersectionObserver | null = null
  const handleViewportPageHide = () => viewportObserver?.disconnect()
  const handleViewportPageShow = () => viewportObserver?.observe(document.documentElement)
  if (!hasDisplayDomContract) {
    // 见文件头契约说明：视图已卸载时整块跳过 —— 不注册全局监听、不起定时器、不发 bootstrap
    // 请求，也就不会在 resize / 失败兜底里对 null 写入。
    window.HomeOSLog?.warn?.(
      '[display] 页面缺少 #display-shell/#display-root，跳过展示页初始化（视图可能已被卸载或重定向）。',
      { phase: 'display-boot' },
    )
  } else if (
    (window.addEventListener('pageshow', handleLifecycleResume),
    document.addEventListener('visibilitychange', handleLifecycleResume),
    window.addEventListener('online', handleLifecycleResume),
    window.addEventListener('resize', syncViewportSize),
    window.visualViewport?.addEventListener('resize', syncViewportSize),
    window.addEventListener('orientationchange', handleOrientationChange),
    isEmbeddedFrame && typeof IntersectionObserver == 'function')
  ) {
    viewportObserver = new IntersectionObserver(
      (observerEntries) => {
        const lastEntry = observerEntries[observerEntries.length - 1]
        if (!lastEntry?.isIntersecting || lastEntry.intersectionRect.width < 1 || lastEntry.intersectionRect.height < 1)
          return
        const intersectionRect = lastEntry.intersectionRect
        ;(visibleBounds = {
          width: intersectionRect.width,
          height: intersectionRect.height,
          left: intersectionRect.left,
          top: intersectionRect.top,
        }),
          syncViewportSize()
      },
      {
        threshold: Array.from(
          {
            length: 101,
          },
          (_thresholdItem, thresholdIndex) => thresholdIndex / 100,
        ),
      },
    )
    viewportObserver.observe(document.documentElement),
      window.addEventListener('pagehide', handleViewportPageHide, {
        once: true,
      }),
      window.addEventListener('pageshow', handleViewportPageShow)
  }
  /**
   * 展示页对「实体目录已变更」的反应。
   *
   * 目录变更（HA 侧新增 / 删除实体、注册表刷新）与状态增量是两条数据流：状态推送
   * 里不会告诉你「多了一台设备」。收到事件立刻校准一次目录，而不是等 10s 轮询；
   * `refreshCatalog` 内部按 catalogRevision 指纹去重，重复事件几乎没有成本。
   */
  const handleEntityCatalogChanged = () => {
    refreshCatalog().catch(() => null)
  }

  /**
   * 展示页对「仪表盘草稿已保存」的反应。
   *
   * 后端在保存草稿后经 `/ws/runtime` 广播 `project_revision_changed`，这里据此立即重拉，
   * 而不是等轮询 —— 在编辑器里改完面板，墙板应当马上变。带 `projectId` 的事件只在
   * 本页正展示那个项目时才动作；不带 `projectId`（老版本）则保守地刷新本页。
   */
  const handleProjectRevisionChanged = (revisionEvent: Event) => {
    const detail = (revisionEvent as CustomEvent).detail || {}
    const changedProjectId = String(detail.projectId || '')
    if (changedProjectId && project?.id && changedProjectId !== String(project.id)) return
    refreshDisplay().catch(() => null)
  }

  let refreshIntervalId: any = null
  if (hasDisplayDomContract) {
    window.addEventListener('hb-entity-catalog-changed', handleEntityCatalogChanged)
    window.addEventListener('hb-project-revision-changed', handleProjectRevisionChanged)
    // 轮询降级为兜底：正常路径由上面的 WS 事件驱动。60 秒只用于「事件丢失 / 连接刚恢复」
    // 这类边缘情况，避免 24 小时开机的墙板每 10 秒白跑两次 HTTP 请求。
    ;(refreshIntervalId = window.setInterval(refreshIfVisible, 60000)),
      bootstrap().catch((bootstrapError) => {
        handleDisplayError(bootstrapError)
        // NO_DASHBOARD 与 UI_PACK_RESTRICTED 的文案已由 handleDisplayError 落到内容区，
        // 这里再写一次只会重复渲染同一段文字。
        if (bootstrapError?.code === 'UI_PACK_RESTRICTED' || bootstrapError?.code === 'NO_DASHBOARD') return
        const bootstrapErrorElement = document.createElement('p')
        ;(bootstrapErrorElement.className = 'display-error'),
          (bootstrapErrorElement.textContent = bootstrapError.message),
          displayRootElement?.replaceChildren(bootstrapErrorElement)
      })
  }

  disposeActiveDisplay = () => {
    // 定时器与观察者
    window.clearInterval(refreshIntervalId)
    embeddedResizeObserver?.disconnect()
    embeddedResizeObserver = null
    viewportObserver?.disconnect()
    viewportObserver = null
    // 全局监听（必须与注册时同一函数引用才能命中）
    window.removeEventListener('hb-entity-catalog-changed', handleEntityCatalogChanged)
    window.removeEventListener('hb-project-revision-changed', handleProjectRevisionChanged)
    window.removeEventListener('pageshow', handleLifecycleResume)
    document.removeEventListener('visibilitychange', handleLifecycleResume)
    window.removeEventListener('online', handleLifecycleResume)
    window.removeEventListener('resize', syncViewportSize)
    window.visualViewport?.removeEventListener('resize', syncViewportSize)
    window.removeEventListener('orientationchange', handleOrientationChange)
    window.removeEventListener('pagehide', handleViewportPageHide)
    window.removeEventListener('pageshow', handleViewportPageShow)
    // 渲染器：释放 3D 运行时、WebSocket 与画布
    panelRenderer?.destroy(), (panelRenderer = null)
    restoreIpadPwaDisplay?.()
    // 文档级残留：嵌入宿主判定类、苹果端定尺写下的内联尺寸、苹果端表面色变量
    document.documentElement.classList.remove('display-embedded', 'capture-preview')
    document.documentElement.style.removeProperty('width')
    document.documentElement.style.removeProperty('height')
    document.documentElement.style.removeProperty('--display-surface-background')
    document.body.style.removeProperty('width')
    document.body.style.removeProperty('height')
    // 模块级状态复位，避免下一次 boot 复用陈旧引用
    ;(project = null),
      (lastRevision = null),
      (lastGlobalPopupRevision = null),
      (refreshPromise = null),
      (loadedAssetsVersion = null),
      (entityRecords = []),
      (deviceRecords = []),
      (translationResources = {}),
      (syncPromise = null),
      (lastSyncFingerprint = null),
      (hasTranslations = false),
      (lastCatalogFingerprint = null),
      (lastAssetsCheckAt = 0),
      (assetsVersion = null),
      (visibleBounds = null)
  }
}

/** 回收展示页：注销监听/定时器/观察者、销毁渲染器、清掉文档级残留状态。 */
export function teardownDisplay(): void {
  const dispose = disposeActiveDisplay
  disposeActiveDisplay = null
  dispose?.()
  // 侧边栏背景是「当前仪表盘」的投影：离开展示页必须撤回，否则会带着上一台的背景。
  clearSharedSidebarBackground()
}
