import { PanelRenderer } from '../renderer/renderer'
import { componentFamiliesForDocument, ensureRegistryComponents } from '../renderer/registry/index'
import type { DomControl } from '@/studio/shared/util/dom'
import { navigateInShell } from '@/studio/platform/shell-navigation'
import { assertStudioApiResponse, requestStudioApi, type StudioApiResult } from '@/studio/shared/api/request'
import { haSourceChangedMessage } from '@/studio/shared/ha-source-messages'
import { readHAEntityCatalog } from '@/studio/shared/ha-entity-catalog'
import { appNotify } from '@/core/bridge/store-bridge'
import { userMessage } from '@/core/base/user-message'
import {
  clearSharedSidebarBackground,
  publishSharedSidebarBackground,
} from '../../modules/dashboard/model/sidebar-background'
import { createDisplayRecovery } from './recovery'
import { mountScreensaver, type ScreensaverHandle } from '../renderer/screensaver/engine'

/** iPhone 主屏 PWA 的画布高度校正。仅在 iPhone standalone、visualViewport 无偏移、横竖屏与 screen 一致、焦点非输入框、screen.height - 视口高度 === 底部安全区 或 clientHeight === screen.height 时生效。 */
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
        : '#0a0f14'
  documentNode.documentElement.style.setProperty('--display-surface-background', surfaceColor)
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

/** 本轮轮询拿到的素材版本结论。`failed`：独立版本请求失败 —— 调用方必须**中止**本轮刷新（与原有语义一致）。 */
type AssetsVersionOutcome = { kind: 'key'; key: string } | { kind: 'skipped' } | { kind: 'failed' }

/** 素材版本载荷（`/revision` 的 `assetVersions` 与 `/assets/version` 同形）。 */
type AssetsVersionSource = { builtin?: unknown; user?: unknown }

/** 把「内置 / 用户素材版本」拼成可比较的键。 */
function joinAssetsVersion(versionSource: AssetsVersionSource | null | undefined): string {
  return String(versionSource?.builtin || '') + ':' + String(versionSource?.user || '')
}

/** 解析素材版本键：优先用 revision 随带的 assetVersions，避免多开一条请求；老后端回退独立请求。抽成模块级避免 bootDisplay 超复杂度。 */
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

/** 展示页 Toast：带第 4 参 retry 时渲染「重试」按钮，并延长停留时间让用户来得及点击。 */
function showToast(
  message: string,
  kind: 'info' | 'success' | 'warning' | 'error' = 'info',
  _popupTheme?: string,
  retry?: () => void | Promise<void>,
): void {
  appNotify(message, kind, retry ? 8000 : undefined, retry)
}

/** 引导展示页（重复调用会先回收上一次）。 */
export function bootDisplay(): void {
  teardownDisplay()

  const displayRootElement = document.querySelector<DomControl>('#display-root'),
    displayShellElement = document.querySelector<DomControl>('#display-shell'),
    /** #display-shell / #display-root 契约校验：DisplayView.vue onMounted 动态 import，异步链路中视图可能已卸载（守卫重定向、热重载等），契约缺失时整体跳过避免 resize/兜底渲染对 null 写操作抛 TypeError。 */
    hasDisplayDomContract = !!displayRootElement && !!displayShellElement,
    isCapturePreview = new URLSearchParams(window.location.search).get('capturePreview') === '1'
  document.documentElement.classList.toggle('capture-preview', isCapturePreview)
  // 展示端两种宿主：独立整屏大屏按视口定尺；总览首页嵌 MainLayout 内容区，必须按父容器定尺，否则盖住顶栏/侧栏/页脚。
  const isEmbeddedOverview = !(
    window.location.pathname.startsWith('/display/') || window.location.pathname.startsWith('/homeos/')
  )
  document.documentElement.classList.toggle('display-embedded', isEmbeddedOverview)
  const restoreIpadPwaDisplay = isEmbeddedOverview ? null : syncIpadPwaDisplay()

  /** 展示端强制 3D 面板背景透明（backgroundVisible=false），避免场景里的不透明地面挡住开关灯背景图；编辑端不受影响。 */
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
  let displayScreensaver: ScreensaverHandle | null = null
  const syncDisplayScreensaver = () => {
    displayScreensaver?.destroy()
    displayScreensaver = null
    const config = panelRenderer?.document?.screensaver
    if (!panelRenderer || !displayShellElement || !config?.enabled) return
    displayScreensaver = mountScreensaver(
      displayShellElement,
      {
        container: displayShellElement,
        mount: displayShellElement,
        states: panelRenderer.states,
        dayNight: {
          desired: () => panelRenderer?.dayNightRuntime?.desired?.() ?? null,
          config: () => panelRenderer?.dayNightRuntime?.config,
          sun: () => panelRenderer?.dayNightRuntime?.sun ?? null,
        },
      },
      config,
    )
  }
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
  /** iPhone 主屏（standalone）的高度校正。 */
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
      // 嵌入总览时改用父容器（MainLayout 内容区）的布局尺寸：clientWidth/Height 不受ScaledViewport 的 transform: scale 影响，得到的正是 #display-shell 需要的未缩放尺寸。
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

  /** 嵌入总览时用 ResizeObserver 跟随父容器：window.resize 只感知窗口变化，右栏折叠/页脚增减等不触发。 */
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
      /^\/projects\/[^/?#]+\/draft(?:\?|$)/.test(path) ||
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
            entityRecords = []
            deviceRecords = []
            translationResources = {}
            lastSyncFingerprint = fingerprint
            hasTranslations = true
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
            deviceResponse && (deviceRecords = deviceResponse.items || [])
            lastSyncFingerprint = fingerprint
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
          /* HA_SOURCE_CHANGED 需单独解释：换 HA 后旧来源响应失败，用户易误以为网络坏；其余错误静默由下次状态检查自然重试。 */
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
      // 来源标识参与指纹 —— 换 HA 后即使实体逐条相同，也必须重推一次，否则渲染端会继续用旧来源的 device_id 解析设备（表现为「设备错位」）。
      catalogSource = String(entityRecords.find?.((entityRecord: any) => entityRecord?.haSource)?.haSource || '')
    catalogFingerprint + '\u0000' + catalogSource !== lastCatalogFingerprint &&
      ((lastCatalogFingerprint = catalogFingerprint + '\u0000' + catalogSource),
      panelRenderer.setEntityCatalog(entityRecords, translationResources, deviceRecords, catalogSource))
  }
  async function resolveOverviewProject() {
    // 总览首页（`/`）：展示「当前活动仪表盘」。由后端 `GET /projects/active` 单源解析（偏好键 → 最近更新的项目），前端不再把`/projects` 的 id 与 `/config/project/active` 的 `activeProfileId` 对一遍 —— 那是布局方案的 id 空间（如 `default`），与仪表盘 UUID 不是一回事，比对必然落空。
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
      // 用独立错误码与「加载失败」区分：全新安装本就没有仪表盘，这是**正常空状态**，不该走整屏失败 splash（见 handleDisplayError 里的 NO_DASHBOARD 分支）。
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
            : apiRequest('/assets/builtin')
                .then((builtinResponse) => ({ builtin: builtinResponse }))
                .catch((assetsError) => ({ error: assetsError }))
          let revisionResponse: any = null,
            hasAssetsChange = loadedAssetsVersion !== assetsVersion
          if (panelRenderer) {
            // `display_assets=1`：中控不加载编辑器，但仍要在**同一次轮询**里知道「内置/用户素材有没有换过」（display.js 的消费方式）。缺这个参数时每次都要多开一条 `/assets/version` 请求。
            if (
              ((revisionResponse = await apiRequest(
                '/projects/' + encodeURIComponent(project.id) + '/revision?display_review=1&display_assets=1',
              )),
              !revisionResponse)
            )
              return
            // revision 轮询顺带带回 HA 目录摘要。用它驱动目录刷新，避免再开一条 `/ha/sync/status`（指纹未变时整段请求都省掉）。
            refreshCatalog(revisionResponse.displayReview === 1 ? revisionResponse.haCatalog : undefined).catch(
              () => null,
            )
            const assetsOutcome = await resolveAssetsVersionOutcome(revisionResponse, lastAssetsCheckAt, apiRequest)
            if (assetsOutcome.kind === 'failed') return
            if (assetsOutcome.kind === 'key') {
              hasAssetsChange = loadedAssetsVersion !== assetsOutcome.key
              assetsVersion = assetsOutcome.key
              lastAssetsCheckAt = Date.now()
            }
            if (
              !hasAssetsChange &&
              revisionResponse.revision === lastRevision &&
              revisionResponse.globalPopupRevision === lastGlobalPopupRevision
            )
              return
          }
          const draftResponse = await apiRequest(
            '/projects/' + encodeURIComponent(project.id) + '/draft' + (panelRenderer ? '' : '?display_assets=1'),
          )
          if (!draftResponse) return
          const displayDocument = normalizeDisplayDocument(draftResponse.document)
          if (draftResponse.dayNightHint) displayDocument.dayNightHint = draftResponse.dayNightHint
          // 共享组件 → Vue 侧边栏的桥接：把当前仪表盘的共享页面背景发布出去，侧边栏按订阅结果渲染（没有共享背景时回退到 layoutConfig.sidebarBackground）。
          publishSharedSidebarBackground(project.id, displayDocument, displayDocument?.canvas)
          window.HomeOSDisplayBoot?.setDocument!(displayDocument)
          syncAppleDisplaySurface(displayDocument)
          let targetAssetsVersion = assetsVersion,
            builtinAssets: any = null,
            userAssets: any = null
          if (!panelRenderer && assetsPromise) {
            const assetsBundle: any = await assetsPromise
            if (assetsBundle.error) throw assetsBundle.error
            targetAssetsVersion =
              String(draftResponse.materialThemeRevision || '') || 'draft:' + String(draftResponse.revision || '')
            assetsVersion = targetAssetsVersion
            lastAssetsCheckAt = Date.now()
            builtinAssets = assetsBundle.builtin
            userAssets = draftResponse.userAssets || { items: [] }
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
                onError: (rendererError: unknown) => showToast(userMessage(rendererError), 'error'),
                onInfo: (message: string, kind: 'info' | 'success' | 'warning' | 'error' = 'info') =>
                  showToast(message, kind),
                onHydrationFailure: (_entityIds: string[], reconnect?: () => void) =>
                  showToast('部分设备状态读取失败。', 'warning', undefined, () => {
                    reconnect?.()
                    window.dispatchEvent(new CustomEvent('hb-state-retry'))
                  }),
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
          panelRenderer.setDocument(displayDocument, currentPagePath, { dayNightHint: displayDocument.dayNightHint })
          syncDisplayScreensaver()
          displayDocument.dayNightHint?.sunState &&
            panelRenderer.dayNightRuntime?.updateSun?.({ state: displayDocument.dayNightHint.sunState })
          window.HomeOSDisplayBoot?.ready!(displayRootElement!)!
          lastRevision = draftResponse.revision
          lastGlobalPopupRevision = draftResponse.globalPopupRevision
        })().finally(() => {
          refreshPromise = null
        })),
        refreshPromise)
      )
  }
  async function bootstrap() {
    syncViewportSize()
    observeEmbeddedParent()
    project = await resolveProject()
    window.HomeOSLog?.setContext!({
      projectId: project?.id || '',
    })!
    project && (await refreshDisplay())
  }
  function refreshIfVisible() {
    document.visibilityState === 'visible' && (window.HomeOSDisplayBoot?.failed || safeRefresher.refreshNow())
  }
  let persistedRevalidateTimer: any = null
  function handleLifecycleResume(resumeEvent?: any) {
    if (resumeEvent?.type === 'pageshow' && resumeEvent.persisted) {
      window.clearTimeout(persistedRevalidateTimer)
      persistedRevalidateTimer = window.setTimeout(() => {
        persistedRevalidateTimer = null
        if (document.visibilityState !== 'hidden') recovery.revalidate()
      }, 5000)
      return
    }
    if (document.visibilityState === 'hidden') {
      panelRenderer?.suspendCameraMedia?.()
      // 页面隐藏时暂停恢复重试定时器：墙屏切后台不再每 2-6s 空发一次请求。
      recovery.pause()
      return
    }
    panelRenderer?.resumeCameraMedia?.()
    recovery.resume()
    document.visibilityState === 'visible' && ((lastAssetsCheckAt = 0), refreshIfVisible())
  }
  function handleDisplayError(displayError: any) {
    window.HomeOSLog?.error!(displayError, {
      phase: 'display-refresh',
    })!
    if (displayError?.code === 'NO_DASHBOARD') {
      panelRenderer?.destroy()
      panelRenderer = null
      lastRevision = null
      window.HomeOSDisplayBoot?.reveal!()!
      const noDashboardElement = document.createElement('p')
      noDashboardElement.className = 'display-error'
      noDashboardElement.textContent = displayError.message
      displayRootElement?.replaceChildren(noDashboardElement)
      return
    }
    if ((window.HomeOSDisplayBoot?.fail!(displayError), displayError?.code !== 'UI_PACK_RESTRICTED')) return
    displayScreensaver?.destroy()
    displayScreensaver = null
    panelRenderer?.destroy()
    panelRenderer = null
    lastRevision = null
    const displayErrorElement = document.createElement('p')
    displayErrorElement.className = 'display-error'
    displayErrorElement.textContent = displayError.message
    displayRootElement?.replaceChildren(displayErrorElement)
  }
  // 弱网 / 断线「原页恢复」：临时性失败按退避重试，确定性失败交回 handleDisplayError。不再整页 `location.reload()` —— 那会重建 3D 场景，墙屏上是一次几秒的黑屏。
  const recovery = createDisplayRecovery({
    refresh: async () => {
      await refreshDisplay()
    },
    // 与上游一致：双参数驱动横幅 —— `interrupted` 是网络恢复中，`haOffline` 只是 HA 侧断开（本地内容仍可看，不该说「连接已中断」）。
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
  // 所有刷新必须走 recovery.check：一次抖动不算断线、连续两次才中断的判定在恢复控制器里，绕过等于架空修复。
  const safeRefresher = {
    refreshNow: () => recovery.check(),
    check: () => recovery.check(),
  }
  const handleOrientationChange = () => window.setTimeout(syncViewportSize, 100)
  let viewportObserver: IntersectionObserver | null = null
  const handleViewportPageHide = () => viewportObserver?.disconnect()
  const handleViewportPageShow = () => viewportObserver?.observe(document.documentElement)
  if (!hasDisplayDomContract) {
    // 见文件头契约说明：视图已卸载时整块跳过 —— 不注册全局监听、不起定时器、不发 bootstrap 请求，也就不会在 resize / 失败兜底里对 null 写入。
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
        visibleBounds = {
          width: intersectionRect.width,
          height: intersectionRect.height,
          left: intersectionRect.left,
          top: intersectionRect.top,
        }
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
    viewportObserver.observe(document.documentElement)
    window.addEventListener('pagehide', handleViewportPageHide, {
      once: true,
    })
    window.addEventListener('pageshow', handleViewportPageShow)
  }
  /** 实体目录变更反应：HA 侧新增/删除实体不会出现在状态推送里，收到事件立即校准目录而非等轮询；refreshCatalog 内部按 revision 去重。 */
  const handleEntityCatalogChanged = () => {
    refreshCatalog().catch(() => null)
  }

  /** 仪表盘草稿已保存反应：监听后端 project_revision_changed 事件立即重拉，编辑器改完墙板马上变；带 projectId 的事件只在匹配本页时动作。 */
  const handleProjectRevisionChanged = (revisionEvent: Event) => {
    const detail = (revisionEvent as CustomEvent).detail || {}
    const changedProjectId = String(detail.projectId || '')
    if (changedProjectId && project?.id && changedProjectId !== String(project.id)) return
    refreshDisplay().catch(() => null)
  }

  /** 3D 实时流补取失败：与 2D 面板走同一套 Toast + 重试。 */
  const handleStateHydrationFailed = () => {
    showToast('部分设备状态读取失败。', 'warning', undefined, () => {
      panelRenderer?.connectRuntime({ force: true })
      window.dispatchEvent(new CustomEvent('hb-state-retry'))
    })
  }

  let refreshIntervalId: any = null
  if (hasDisplayDomContract) {
    window.addEventListener('hb-entity-catalog-changed', handleEntityCatalogChanged)
    window.addEventListener('hb-project-revision-changed', handleProjectRevisionChanged)
    window.addEventListener('hb-state-hydration-failed', handleStateHydrationFailed)
    // 轮询降级为兜底：正常路径由 WS 事件驱动。60 秒只用于事件丢失/连接刚恢复等边缘情况，避免 24h 墙板每 10 秒白跑两次 HTTP。
    refreshIntervalId = window.setInterval(refreshIfVisible, 60000)
    bootstrap().catch((bootstrapError) => {
      handleDisplayError(bootstrapError)
      // NO_DASHBOARD 与 UI_PACK_RESTRICTED 的文案已由 handleDisplayError 落到内容区，这里再写一次只会重复渲染同一段文字。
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
    window.clearTimeout(persistedRevalidateTimer)
    persistedRevalidateTimer = null
    recovery.pause()
    embeddedResizeObserver?.disconnect()
    embeddedResizeObserver = null
    viewportObserver?.disconnect()
    viewportObserver = null
    // 全局监听（必须与注册时同一函数引用才能命中）
    window.removeEventListener('hb-entity-catalog-changed', handleEntityCatalogChanged)
    window.removeEventListener('hb-project-revision-changed', handleProjectRevisionChanged)
    window.removeEventListener('hb-state-hydration-failed', handleStateHydrationFailed)
    window.removeEventListener('pageshow', handleLifecycleResume)
    document.removeEventListener('visibilitychange', handleLifecycleResume)
    window.removeEventListener('online', handleLifecycleResume)
    window.removeEventListener('resize', syncViewportSize)
    window.visualViewport?.removeEventListener('resize', syncViewportSize)
    window.removeEventListener('orientationchange', handleOrientationChange)
    window.removeEventListener('pagehide', handleViewportPageHide)
    window.removeEventListener('pageshow', handleViewportPageShow)
    // 渲染器：释放 3D 运行时、WebSocket 与画布
    displayScreensaver?.destroy()
    displayScreensaver = null
    panelRenderer?.destroy()
    panelRenderer = null
    restoreIpadPwaDisplay?.()
    // 文档级残留：嵌入宿主判定类、苹果端定尺写下的内联尺寸、苹果端表面色变量
    document.documentElement.classList.remove('display-embedded', 'capture-preview')
    document.documentElement.style.removeProperty('width')
    document.documentElement.style.removeProperty('height')
    document.documentElement.style.removeProperty('--display-surface-background')
    document.body.style.removeProperty('width')
    document.body.style.removeProperty('height')
    // 模块级状态复位，避免下一次 boot 复用陈旧引用
    project = null
    lastRevision = null
    lastGlobalPopupRevision = null
    refreshPromise = null
    loadedAssetsVersion = null
    entityRecords = []
    deviceRecords = []
    translationResources = {}
    syncPromise = null
    lastSyncFingerprint = null
    hasTranslations = false
    lastCatalogFingerprint = null
    lastAssetsCheckAt = 0
    assetsVersion = null
    visibleBounds = null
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
