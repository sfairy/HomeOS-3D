import { createRouter, createWebHistory, type RouteRecordRaw } from 'vue-router'
import { useAuthStore } from '../../modules/auth/model/store'
import { useLayoutStore } from '@/modules/layout/layout.store.ts'
import { useChromeStore } from '../../core/state/chrome-store'
import { logger } from '@/core/base/logger'
import { isNavigationLockedAfterRestore } from '@/core/base/post-restore-lock'
import { getBackendUnreachableHint, isBackendUnreachableError } from '@/core/base/error-message'
import { withBackendBootRetry } from '@/core/base/api-boot-retry'
import { isDynamicImportFailure, lazyView, reloadOnceForStaleChunk } from '@/core/base/lazy-component'
import { loginPathWithNext, resolveNavigationTarget, resolveZeroUserTarget } from './auth'
import { loadDisplayView, loadEditorView, loadStudioView, registerShellNavigation } from '@/studio/index'
import {
  getLicenseActivated,
  hasLicenseFeatureAccess,
  isLicenseFeatureGranted,
  peekLicenseAvailability,
  setLicenseActivated,
  setLicenseFeatureAccess,
  shouldRefreshLicenseFeatures,
  shouldRefreshLicenseStatus,
} from '../../modules/license/model/license'
import { getLicenseAvailability, getLicenseStatus } from '@/modules/license/api/license'
import { ensurePageAssets, PAGE_ASSETS as STUDIO_ASSETS, type PageAssets } from '@/studio/index'
const loadAuthEntry = () => import('@/modules/auth/model/views/index')
import { prefetchStoreLinks } from '@/modules/auth/model/store-links'
import { readSettingsLockStatus } from '@/core/state/settings-lock'
import { rememberLicenseAvailability } from '@/modules/license/model/license'
import { getSystemInitialized, setSystemInitialized } from '../../modules/system/model/init-state'

/** 离线通知去重标记，避免每次导航都弹 toast */
let offlineNotified = false

/**
 * 带后端启动重试地获取系统初始化状态。
 * @param auth 认证 store 实例
 * @returns 系统是否已完成初始化
 */
async function fetchSetupStatusWithBootRetry(auth: ReturnType<typeof useAuthStore>) {
  return withBackendBootRetry(() => auth.getSetupStatus())
}

/**
 * 首次导航：公开的授权可用性与初始化 / 登录探测**并行发出**，省两轮串行往返。
 * 只是提前发请求，判定顺序不变（仍在守卫第 3 步、登录判定之后消费）。
 */
function startEarlyLicenseAvailability(force: boolean) {
  if (getSystemInitialized() !== null || !shouldRefreshLicenseStatus(force)) return null
  return getLicenseAvailability().catch(() => null)
}

/** 提前那发失败（后端尚在启动等）时照旧带重试再取一次。 */
async function fetchLicenseAvailability(early: ReturnType<typeof startEarlyLicenseAvailability>) {
  const prefetched = early && (await early)
  if (prefetched) return prefetched
  return getLicenseActivated() === null
    ? await withBackendBootRetry(() => getLicenseAvailability())
    : await getLicenseAvailability()
}

const routes: RouteRecordRaw[] = [
  {
    // 登录页：认证子图整体按需加载（见上方 loadAuthEntry 说明）。
    // 首帧底色/字形由外壳内联的认证场景保证，不依赖本 chunk 到达。
    path: '/login',
    name: 'login',
    component: lazyView(async () => (await loadAuthEntry()).LoginView),
    meta: { assets: STUDIO_ASSETS.login },
  },
  {
    // 注册页（首次部署零用户时的唯一入口：账号 + 密码 + 邮箱 + 验证码）
    path: '/register',
    name: 'register',
    component: lazyView(async () => (await loadAuthEntry()).RegisterView),
    meta: { assets: STUDIO_ASSETS.register },
  },
  {
    // 找回本机密码：未登录 / 未激活时都要能进（邮箱验证码由商店代发）
    path: '/reset-password',
    name: 'reset-password',
    component: lazyView(async () => (await loadAuthEntry()).ResetPasswordView),
    meta: { assets: STUDIO_ASSETS.login },
  },
  {
    // 商业授权激活
    path: '/activate',
    name: 'activation',
    component: lazyView(async () => (await loadAuthEntry()).LicenseView),
    meta: { assets: STUDIO_ASSETS.license },
  },
  {
    // 授权恢复页（独立路由；授权门禁也会在任意地址就地渲染同一视图）
    path: '/license-recovery',
    name: 'license-recovery',
    component: lazyView(() => import('@/modules/license/views/LicenseRecoveryView.vue')),
    meta: { assets: STUDIO_ASSETS.licenseRecovery },
  },
  // 3D Studio 视图
  // 展示页（渲染 3D 仪表盘）
  {
    path: '/display/:projectId',
    name: 'display',
    component: lazyView(loadDisplayView),
    meta: { assets: STUDIO_ASSETS.display },
  },
  {
    // 后端是 `/homeos/{project_name:path}`，display.ts 按 `pathname.slice("/homeos/".length)`
    // 整体取用，因此参数必须吃下斜杠。
    path: '/homeos/:name(.*)',
    name: 'homeos',
    component: lazyView(loadDisplayView),
    meta: { assets: STUDIO_ASSETS.display },
  },
  // 户型图绘制工具（仅从「设置 → 布局」进入）
  {
    path: '/3d-studio',
    name: 'studio',
    component: lazyView(loadStudioView),
    meta: { assets: STUDIO_ASSETS.studio, requiresAuth: true },
  },
  {
    path: '/studio/editor',
    name: 'studio-editor',
    component: lazyView(loadEditorView),
    meta: { assets: STUDIO_ASSETS.editor, requiresAuth: true },
  },
  {
    // 后端 get_stage() 直接把 SPA 入口作为 stage 页下发；同一 StudioView 在此路径下以
    // `interaction3d-stage` 模式渲染。
    //
    // `bodyClass` 必须声明：`body.interaction3d-stage` 是 stage.css 的开关，用于把舞台裁成
    // 「只剩 #preview-3d」的只读 3D 视图（隐藏绘制工具、属性面板、模型库）。后端已按该
    // 路径把 class 写进 HTML body，但 main.ts 的 afterEach 会按 meta 回收未声明的 body class
    // ——漏声明时 class 会在首次导航后被摘掉，总览里的 3D 部件就会退化成整套户型图绘制页。
    path: '/api/v1/modules/interaction3d/stage.html',
    name: 'stage',
    component: lazyView(loadStudioView),
    meta: { assets: STUDIO_ASSETS.studio, bodyClass: 'interaction3d-stage' },
  },
  {
    // 主布局壳：包含侧边栏/顶栏，子路由在内部 <router-view> 渲染
    path: '/',
    component: lazyView(() => import('@/app/layouts/MainLayout.vue')),
    meta: { requiresAuth: true },
    children: [
      {
        // 总览首页 = 3D 仪表盘「只读展示」（display）。
        // 编辑 / 户型图绘制等创作能力不再出现在总览，只能从「设置 → 布局」进入。
        path: '',
        name: 'dashboard',
        component: lazyView(loadDisplayView),
        meta: { assets: STUDIO_ASSETS.display },
      },
      {
        // 设备列表页
        path: 'devices',
        name: 'devices',
        component: lazyView(() => import('@/modules/devices/views/DevicesPage.vue')),
      },
      {
        // 设备详情页
        path: 'device',
        name: 'device-detail',
        component: lazyView(() => import('@/modules/devices/views/DetailPage.vue')),
      },
      {
        // 通知中心（功能码 module.notifications 门禁）
        path: 'notifications',
        name: 'notifications',
        component: lazyView(() => import('@/modules/notifications/views/NotificationsPage.vue')),
        meta: { requiresFeature: 'module.notifications' },
      },
      {
        // 地震历史记录页（功能码 module.earthquake 门禁）
        path: 'earthquake-history',
        name: 'earthquake-history',
        component: lazyView(() => import('@/modules/earthquake/views/HistoryPage.vue')),
        meta: { requiresFeature: 'module.earthquake' },
      },
      {
        // 事件日志页
        path: 'events',
        name: 'events',
        component: lazyView(() => import('@/modules/events/views/EventsPage.vue')),
      },
      {
        // 模式触发日志页
        path: 'mode-logs',
        name: 'mode-logs',
        component: lazyView(() => import('@/modules/home-mode/views/TriggerLogsPage.vue')),
        meta: { requiresFeature: 'module.home_mode' },
      },
      {
        // 安防中心（监控/告警等；功能码 module.security 门禁）
        path: 'security',
        name: 'security',
        component: lazyView(() => import('@/modules/security/views/SecurityPage.vue')),
        meta: { requiresFeature: 'module.security' },
      },
      {
        path: 'settings',
        name: 'settings',
        component: lazyView(() => import('@/modules/settings/views/shell/SettingsPage.vue')),
        meta: { assets: STUDIO_ASSETS.settings },
      },
      {
        // MoviePilot 影视库：需 module.media；须写在通用 embed/:id 之前以免被吞掉
        path: 'embed/movie-pilot',
        name: 'embed-movie-pilot',
        component: lazyView(() => import('@/modules/embed/views/EmbedPage.vue')),
        meta: { requiresFeature: 'module.media' },
      },
      {
        // 嵌入式视图（供 iframe 或外部页面嵌入单个部件）
        path: 'embed/:id',
        name: 'embed',
        component: lazyView(() => import('@/modules/embed/views/EmbedPage.vue')),
      },
      // 未匹配路径兜底重定向到仪表盘。
      // 用函数形式，避免把 catch-all 的 pathMatch 参数带到无该 param 的目标路由上
      // （Vue Router R0100：Discarded invalid param(s) "pathMatch"）。
      { path: ':pathMatch(.*)*', redirect: () => ({ name: 'dashboard' }) },
    ],
  },
]

// keep-alive 页面滚动位置记忆
// 浏览器后退/前进（popstate）标记：仅此类导航恢复记忆的滚动位置
let isPopNavigation = false
// 路由是应用级单例（且这里只为标记「这次导航来自前进/后退」），不配对移除。
window.addEventListener('popstate', () => {
  isPopNavigation = true
})

// 页面级可滚动容器选择器：html/body 滚动被禁用，列表/面板的实际滚动发生这些容器上
const SCROLL_CONTAINER_SELECTORS = [
  '.list-page',
  '.list-page__panel-body',
  '.settings-page',
  '.settings-page-inset--scroll',
  '.events-page',
  '.settings-main',
]

interface ScrollContainerRecord {
  /** 匹配选择器 */
  selector: string
  /** 各匹配容器的 scrollTop（同选择器可能有多个实例） */
  tops: number[]
}

interface RememberedScroll {
  windowTop: number
  containers: ScrollContainerRecord[]
}

// 记录每个路由离开时的滚动位置（fullPath 为键），供 keep-alive 返回时恢复
const rememberedScrollPositions = new Map<string, RememberedScroll>()
// 待恢复记录：scrollBehavior 命中记忆后交由 afterEach 在渲染完成后应用
let pendingScrollRestore: RememberedScroll | null = null

/** 读取当前页面滚动位置：window + 主要内层可滚动容器 */
function readScrollPositions(): RememberedScroll {
  const containers: ScrollContainerRecord[] = []
  for (const selector of SCROLL_CONTAINER_SELECTORS) {
    const tops: number[] = []
    document.querySelectorAll<HTMLElement>(selector).forEach((el) => {
      // 仅记录实际可滚动（有溢出）或已滚动的容器，避免空记录
      if (el.scrollHeight > el.clientHeight + 8 || el.scrollTop > 0) tops.push(el.scrollTop)
    })
    if (tops.length) containers.push({ selector, tops })
  }
  return { windowTop: window.scrollY || window.pageYOffset || 0, containers }
}

/** 恢复页面滚动位置：等渲染帧后应用，确保 keep-alive 恢复的容器已挂载 */
function restoreScrollPositions(remembered: RememberedScroll) {
  requestAnimationFrame(() => {
    window.scrollTo(0, remembered.windowTop)
    for (const { selector, tops } of remembered.containers) {
      document.querySelectorAll<HTMLElement>(selector).forEach((el, i) => {
        if (tops[i] !== undefined) el.scrollTop = tops[i]
      })
    }
  })
}

const router = createRouter({
  // 使用真实路径历史路由：studio 运行时经 ``navigateInShell`` 走本 router；
  // hash 路由会把 ``/3d-studio`` / ``/display/*`` 等路径解析错。
  // 后端已注册 SPA fallback（非 /api/* 的未命中路径返回 index.html），无需额外配置。
  history: createWebHistory('/'),
  routes,
  // keep-alive 页面返回（后退/前进）时恢复滚动位置；新进入页面保持回到顶部
  scrollBehavior(to, from, savedPosition) {
    // 离开页面时记录其滚动位置（window + 内层容器），供 keep-alive 返回时恢复
    if (from.name) {
      rememberedScrollPositions.set(from.fullPath, readScrollPositions())
      // 限制记忆条目数量，防止设备详情等大量不同 fullPath 累积
      if (rememberedScrollPositions.size > 40) {
        const oldest = rememberedScrollPositions.keys().next().value
        if (oldest !== undefined) rememberedScrollPositions.delete(oldest)
      }
    }
    const popNavigation = isPopNavigation
    isPopNavigation = false
    if (popNavigation) {
      // 后退/前进：命中记忆时暂存，由 afterEach 在渲染完成后恢复内层容器滚动
      pendingScrollRestore = rememberedScrollPositions.get(to.fullPath) || null
      return savedPosition || { top: pendingScrollRestore?.windowTop ?? 0 }
    }
    // 部分浏览器在 hash 路由下仍会提供 savedPosition，兼容处理
    if (savedPosition) return savedPosition
    // 新进入页面回到顶部
    return { top: 0 }
  },
})

// 把外壳导航入口交给 studio 运行时：编辑器 / 户型图绘制 / 展示页之间走同文档内路由；
// 未注册时 `navigateInShell` 退回整页跳转，保证嵌入式 stage 壳等场景行为不变。
registerShellNavigation((path) => router.push(path))

// 导航渲染完成后恢复内层可滚动容器的滚动位置（window 滚动由 scrollBehavior 返回值处理）
router.afterEach(() => {
  if (!pendingScrollRestore) return
  const record = pendingScrollRestore
  pendingScrollRestore = null
  restoreScrollPositions(record)
})
/** 入户页：坞脚有商店入口、需提前预取 /public/config。多预取无副作用，漏掉只是旧行为。 */
function isEntryRouteName(name: string | undefined): boolean {
  return (
    name === 'login' ||
    name === 'register' ||
    name === 'activation' ||
    name === 'reset-password' ||
    name === 'license-recovery'
  )
}

/**
 * 全局前置守卫：首次导航检查初始化、后端不可达进 offline、resolveNavigationTarget 决策目标路由、
 * 已认证用户清理 URL profile 参数。
 * @param to 目标路由
 * @param from 来源路由
 * @returns 重定向目标或 undefined（放行）
 */
/** `/license/status` 的一次请求结果；失败也被收敛成值，避免裸 promise 变成 unhandledrejection。 */
interface LicenseFeatureResult {
  ok: boolean
  featureAccess?: Record<string, boolean>
  error?: unknown
}

/** 发起功能码明细请求（成功/失败都落成值）。 */
function requestLicenseFeatures(): Promise<LicenseFeatureResult> {
  return getLicenseStatus().then(
    (response) => ({ ok: true, featureAccess: response.data.featureAccess }),
    (error: unknown) => ({ ok: false, error }),
  )
}

/**
 * 商业授权可用性探测（公开端点，未登录也要查）。
 *
 * 从守卫里抽出来：它自带重试语义与「不可达不假装已授权」的分支，留在守卫里只会让
 * 守卫的圈复杂度继续上涨，也更难单独测试。
 */
async function refreshLicenseAvailability(
  forceRefresh: boolean,
  early: ReturnType<typeof startEarlyLicenseAvailability>,
): Promise<void> {
  if (!shouldRefreshLicenseStatus(forceRefresh)) return
  try {
    const status = await fetchLicenseAvailability(early)
    const apiOk = status.data.apiAllowed ?? status.data.allowed
    setLicenseActivated(!status.data.required || Boolean(apiOk))
    // 同一份可用性快照留给激活页：它首帧就用这份数据画状态句 / 表单可见性。
    rememberLicenseAvailability(status.data)
  } catch (licenseError) {
    logger.error('商业授权状态检查失败:', licenseError)
    if (getLicenseActivated() === null && !isBackendUnreachableError(licenseError)) {
      // 不可达时保持 null（随后由 offline 分支兜底），其余错误按未授权处理。
      setLicenseActivated(false)
    }
  }
}

/**
 * 功能码门禁明细（供导航栏与模块入口显隐）。
 *
 * `prefetched` 是与可用性探测并行发起的那一次请求；为 null 时（例如刷新判定刚刚变为真）
 * 在这里补一次。拉取失败不标记 loaded，保持 fail-closed。
 */
async function refreshLicenseFeatureAccess(
  auth: ReturnType<typeof useAuthStore>,
  prefetched: Promise<LicenseFeatureResult> | null,
): Promise<void> {
  if (!auth.isAuthenticated || !getLicenseActivated()) return
  // `prefetched` 非空说明「发起时」的 TTL 判定已通过；消费它时不能再查一次 TTL ——
  // 中间那次可用性刷新会盖章，把刚发出去的请求判成过期并丢弃。
  if (!prefetched && !shouldRefreshLicenseFeatures()) return
  const settled = prefetched ? await prefetched : await requestLicenseFeatures()
  if (settled.ok) {
    setLicenseFeatureAccess(settled.featureAccess)
    return
  }
  logger.warn('功能码门禁明细读取失败，保持未加载（入口 fail-closed）', settled.error)
  setLicenseFeatureAccess(null)
}

/** 需要设置锁保护的导航目标：设置分区与 3D 编辑器（同一把锁）。 */
function isSettingsLockScope(to: { path?: string; name?: unknown }): boolean {
  return Boolean(to.path?.startsWith('/settings')) || to.name === 'studio' || to.name === 'studio-editor'
}

/**
 * 用服务端状态覆盖前端门禁的两个变量。
 *
 * 只覆盖、不新增状态：`layoutConfig.settingsLock.enabled` 继续供路由守卫同步读取，
 * `chrome.isSettingsUnlocked` 继续供弹窗读。两者都由这里盖章，保证「界面显示锁着」
 * 与「服务端真的锁着」不会分叉。
 *
 * 读失败（返回 null）时**不改**现有值：网络抖动时把用户锁在门外、或反过来瞬间敞开，
 * 都比保持原状差；真正的写操作仍被后端 401 拦住，安全边界不依赖这次探测。
 */
async function refreshSettingsLockState(
  layout: ReturnType<typeof useLayoutStore>,
  chrome: ReturnType<typeof useChromeStore>,
): Promise<void> {
  const status = await readSettingsLockStatus()
  if (!status) return
  // 与主壳启动同步一致：服务端权威状态回填布局副本，不是用户对布局的编辑，不能标脏。
  layout.runWithoutDirtyTracking(() => {
    if (!layout.layoutConfig.settingsLock) layout.layoutConfig.settingsLock = { enabled: status.enabled }
    else layout.layoutConfig.settingsLock.enabled = status.enabled
  })
  // 服务端凭证未过期（例如刚刷新页面、或在别的标签页解锁过）就不必再输一次 PIN。
  if (status.enabled && status.unlocked) chrome.isSettingsUnlocked = true
}

router.beforeEach(async (to, from) => {
  // 全量恢复后只认恢复流程的整页跳转（登录页）；401 / 授权失效触发的站内跳转一律中止。
  if (isNavigationLockedAfterRestore()) return false
  const auth = useAuthStore()
  const layout = useLayoutStore()
  const chrome = useChromeStore()

  const toRouteName = typeof to.name === 'string' ? to.name : undefined
  const isEntryRoute = isEntryRouteName(toRouteName)
  // 入户页的商店入口（坞脚那两三格）在这里就开始预取：链接是 `/public/config` 的派生值，
  // 视图首帧读缓存即可拿到真地址。不 await —— 拿不到就按「没有入口」渲染（旧行为），
  // 但不该为了它把首屏导航卡住。
  if (isEntryRoute) {
    void prefetchStoreLinks()
  }

  // 入户页样式表与初始化/授权探测并行发起，放行前再等待就绪（避免串行 RTT）
  let entryAssetsPromise: Promise<void> | null = null
  if (!from.name) {
    const entryAssets = to.meta?.assets as PageAssets | undefined
    if (entryAssets && isEntryRoute) entryAssetsPromise = ensurePageAssets(entryAssets)
  }
  const settleEntryAssets = async (): Promise<void> => {
    if (entryAssetsPromise) await entryAssetsPromise
  }

  const forceLicenseRefresh = to.name === 'activation'
  const earlyLicenseAvailability = startEarlyLicenseAvailability(forceLicenseRefresh)

  // 1. 系统初始化 + 登录会话探测（首装流程的第一、二段）
  //
  // 必须先于授权探测：全新部署时本机零用户、也没有授权，若先跑授权门禁会把用户直接
  // 送进激活页，永远到不了注册页。`GET /setup/status` 兼任 CSRF 引导，故无需再叠一次
  // refreshCsrfToken；首屏后端可能仍在启动，用 withBackendBootRetry 轮询重试。
  //
  // 结论写进 `system-init.state` 而不是本模块的局部变量：登录页要**同步**读它
  // （零用户首装时换一套抬头与步轨），见那个模块的注释。
  if (getSystemInitialized() === null || getSystemInitialized() === 'offline') {
    try {
      const initialized =
        getSystemInitialized() === 'offline' ? await auth.getSetupStatus() : await fetchSetupStatusWithBootRetry(auth)
      setSystemInitialized(initialized ?? false)
      offlineNotified = false
      if (auth.isAuthenticated) {
        // getSetupStatus 内已探测过一次 /auth/me（即续期端点），不必再补一发 refreshSession；
        // 轮询跳过首跑，避免紧随其后的双发与 CSRF 竞态。
        auth.startSessionRefresh({ runImmediately: false })
      }
    } catch (setupError) {
      logger.error('系统初始化状态检查失败:', setupError)
      if (isBackendUnreachableError(setupError)) {
        // 后端不可达：进入 offline 模式，允许重试但不阻塞入户页
        setSystemInitialized('offline')
        if (!offlineNotified) {
          offlineNotified = true
          chrome.notify(getBackendUnreachableHint(), 'error')
        }
      } else {
        // 其他错误按未初始化处理：本机零用户 → 登录页（页内给注册入口）
        setSystemInitialized(false)
      }
    }
  }

  // 初始化状态仍未确定时暂不放行（等待下次探测完成）
  if (getSystemInitialized() === null) return

  // 2. 登录 → 注册（授权检测之前）
  // 未初始化：本机零用户。登录页与注册页都放行，其余地址一律先去登录页。
  //
  // 为什么不直接送 `/register`：零用户时确实只能注册，但「先把人扔到注册表单」等于替他决定
  // 了「你没有账号」，而真实场景里用户常常是先打开 8801 想登录（甚至误入），看到登录框才
  // 知道自己该先建号。登录页会按 `/setup/status` 显示「创建本机唯一账号」主入口，
  // 两条路都在同一屏上。
  //
  // 放行哪两页由 `resolveZeroUserTarget` 单点决定：这里和 `resolveNavigationTarget` 必须
  // 同口径，手抄条件迟早会漂。
  if (getSystemInitialized() === false) {
    const blocked = resolveZeroUserTarget(typeof to.name === 'string' ? to.name : undefined)
    if (blocked) return blocked
    await settleEntryAssets()
    return
  }

  // 后端不可达：放行入户页，其余阻断（不假装已授权）
  if (getSystemInitialized() === 'offline') {
    if (
      to.name === 'register' ||
      to.name === 'login' ||
      to.name === 'activation' ||
      to.name === 'reset-password' ||
      to.name === 'license-recovery'
    ) {
      await settleEntryAssets()
      return
    }
    return false
  }

  // 已初始化仍在注册页：注册入口已关闭，按登录态分流
  if (to.name === 'register') return auth.isAuthenticated ? '/' : loginPathWithNext(to)

  // 需认证但未登录：先登录，登录后再谈授权
  if (!auth.isAuthenticated && to.meta?.requiresAuth) return loginPathWithNext(to)

  // 3. 商业授权检测（登录之后）
  //
  // 走 `/license/availability` 而不是 `/license/status`：后者要求登录会话，而这里可能
  // 还没建立会话（公开展示页）；`/availability` 公开脱敏，同样返回 `required` / `allowed`。
  //
  // 功能码明细与可用性快照互不依赖：登录态已知时并行发起，省掉一个串行 RTT。
  // 两者的失败语义与重试都在 helper 内收敛（含「提前 return 时不留 unhandledrejection」）。
  const featureAccessPromise = auth.isAuthenticated && shouldRefreshLicenseFeatures() ? requestLicenseFeatures() : null
  await refreshLicenseAvailability(forceLicenseRefresh, earlyLicenseAvailability)
  await refreshLicenseFeatureAccess(auth, featureAccessPromise)

  // 未激活：激活需本机会话，故放行 login / activation；其余按登录态分流，
  // 避免「未登录 → 激活页 401 → 想去登录又被踢回激活」的死锁。
  if (getLicenseActivated() === false) {
    // `reset-password` 与登录页同属「未激活也要能进的修复入口」：授权过期时用户仍可能
    // 忘记本机密码，把找回页挡掉等于把唯一的门也锁了。
    if (
      to.name === 'activation' ||
      to.name === 'login' ||
      to.name === 'reset-password' ||
      to.name === 'license-recovery'
    ) {
      await settleEntryAssets()
      return
    }
    return auth.isAuthenticated ? '/activate' : '/login'
  }

  // 授权状态仍未知（多半后端不可达）：跳过登录探测副作用，交给 offline 分支
  if (getLicenseActivated() === null) {
    if (getSystemInitialized() === null) {
      setSystemInitialized('offline')
      if (!offlineNotified) {
        offlineNotified = true
        chrome.notify(getBackendUnreachableHint(), 'error')
      }
    }
    if (
      to.name === 'login' ||
      to.name === 'activation' ||
      to.name === 'reset-password' ||
      to.name === 'license-recovery'
    ) {
      await settleEntryAssets()
      return
    }
    return false
  }

  // 授权已确认放行后才启动方案解析、布局预取与实时通道握手，并让它们与后续门禁探测并行。
  // 不能提前到授权探测之前：授权未激活 / 后端不可达时守卫会重定向或阻断，而预取会真实地
  // 打开实时通道、拉取并应用布局配置（甚至触发草稿恢复与错误提示），产生绕开门禁的副作用。
  const routeQueryProfile = typeof to.query.profile === 'string' ? to.query.profile : undefined
  const samePathQueryOnly =
    from.matched.length > 0 &&
    to.path === from.path &&
    to.name === from.name &&
    !routeQueryProfile &&
    layout.isConfigLoaded
  let profilePrefetch: Promise<void> | null = null
  if (auth.isAuthenticated && to.name !== 'login' && to.name !== 'activation' && !samePathQueryOnly) {
    profilePrefetch = (async () => {
      try {
        await layout.ensureActiveProfileResolved(routeQueryProfile)
        if (!layout.isConfigLoaded && !layout.isConfigLoading) {
          await layout.loadConfig({ immediate: true })
        }
      } catch (prefetchError) {
        logger.warn('预取方案配置失败', prefetchError)
      }
    })()
    // 实时通道订阅不依赖 profile 解析结果，提前并行握手（ensure 幂等）
    void import('@/modules/entities/model/store/entities.store.ts')
      .then(({ useEntitiesStore }) => {
        if (useAuthStore().isAuthenticated) useEntitiesStore().ensureWsConnected()
      })
      .catch(() => undefined)
  }

  // 4. 管理员边界：设置与编辑器仅管理员可进
  //
  // 后端已把系统配置的写入口收敛到 `require_owner`（导出明文密钥还要过设置锁）。
  // 若前端仍放非管理员进来，他们会看到一屏设置项、点保存吃 403 —— 比直接说明
  // 「需要管理员」更糟。`isOwner` 一直在 auth store 里躺着没人用，这里接上。
  if (
    auth.isAuthenticated &&
    !auth.isOwner &&
    (to.path?.startsWith('/settings') || to.name === 'studio' || to.name === 'studio-editor')
  ) {
    chrome.notify('系统设置仅管理员可访问', 'warning')
    return '/'
  }

  // 5. 设置锁：以服务端状态为准
  //
  // 布局里的 `settingsLock.enabled` 只是副本，而布局本身能被任意写接口改写
  // （`/config/project/*` 不受设置锁约束 —— 3D 编辑器与仪表盘编辑共用它）。
  // 拿布局当门禁，等于把锁的开关交给被锁的人：改一行布局、刷新页面，设置页就开了。
  // 服务端 `GET /settings-lock/status` 才是权威，顺带把「刚在别的标签页解锁过」
  // 和「刷新后服务端凭证仍有效」这两件事一并对齐。
  if (auth.isAuthenticated && isSettingsLockScope(to)) {
    await refreshSettingsLockState(layout, chrome)
  }

  // 委托纯函数决策导航目标
  const target = resolveNavigationTarget(to, {
    systemInitialized: getSystemInitialized(),
    isAuthenticated: auth.isAuthenticated,
    licenseActivated: getLicenseActivated(),
    settingsLockEnabled: layout.layoutConfig.settingsLock?.enabled,
    isSettingsUnlocked: layout.isSettingsUnlocked,
  })

  // undefined 表示需要中止导航（等待异步状态确定）
  if (target === undefined) return

  // 访客模式拦截设置类页面
  if (target === '/') {
    // 激活页完成或设置锁回退都会到 '/'；仅设置锁场景弹访客提示易误导，保留原逻辑需区分
    if (to.path?.startsWith('/settings') && layout.layoutConfig.settingsLock?.enabled && !layout.isSettingsUnlocked) {
      // 文案必须给出**下一步**：旧文案只说「需先进行身份验证」，而直链进来时
      // 弹窗并不会自己出现，用户不知道去哪儿输 PIN。
      chrome.notify('设置已锁定：请先在首页点击「设置」并输入访问 PIN', 'warning')
    }
    return '/'
  }

  if (target !== null) return target

  // 功能码门禁：未授权模块直链一律回总览并提示，避免点进去才发现接口 403。
  // 明细未加载时 fail-closed（上面已尽量拉取；仍未加载则先挡直链，避免闪现）。
  const requiredFeature = typeof to.meta?.requiresFeature === 'string' ? to.meta.requiresFeature : ''
  if (requiredFeature && !isLicenseFeatureGranted(requiredFeature)) {
    if (!hasLicenseFeatureAccess()) {
      chrome.notify('正在确认授权模块…', 'info')
      return { name: 'dashboard' }
    }
    chrome.notify('当前授权未包含该模块，请联系授权管理员。', 'warning')
    return { name: 'dashboard' }
  }

  const availability = peekLicenseAvailability()
  if (availability?.required) {
    const isDisplayRoute = to.name === 'dashboard' || to.name === 'display' || to.name === 'homeos'
    const isEditorRoute = to.name === 'studio' || to.name === 'studio-editor'
    if (isDisplayRoute && availability.displayAllowed === false) {
      chrome.notify('当前授权未包含展示页能力。', 'warning')
      return { name: 'license-recovery' }
    }
    if (isEditorRoute && availability.editorAllowed === false) {
      chrome.notify('当前授权未包含编辑器能力。', 'warning')
      return { name: 'license-recovery' }
    }
  }

  // 已认证用户（非 login/activation 路由）解析 profile 参数
  if (auth.isAuthenticated && to.name !== 'login' && to.name !== 'activation') {
    // 同 path 仅改 query（Hub Tab 等）时跳过 profile 解析，避免 await 拖慢并造成 replace 竞态
    if (!samePathQueryOnly) {
      try {
        if (profilePrefetch) await profilePrefetch
        else await layout.ensureActiveProfileResolved(routeQueryProfile)
      } catch (profileError) {
        logger.warn('解析 display profile 失败', profileError)
      }
    }
    // profile 参数消费后从 URL 中移除，保持地址栏整洁
    if (routeQueryProfile) {
      const nextQuery = { ...to.query }
      delete nextQuery.profile
      await settleEntryAssets()
      return { path: to.path, query: nextQuery, hash: to.hash, replace: true }
    }
  }
  await settleEntryAssets()
})

/** HMR / 部署后 chunk 失效时，导航错误走一次整页刷新恢复 */
router.onError((error) => {
  if (reloadOnceForStaleChunk(error)) return
  if (isDynamicImportFailure(error)) {
    logger.warn('路由懒加载失败', error)
    return
  }
  logger.error('路由导航错误', error)
})

export default router
