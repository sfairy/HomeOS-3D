/** HomeOS 前端入口文件启动流程：挂载到 #app 根节点将受限 Vue API 暴露到 window，供 CustomHtmlWidget 动态编译使用（避免整包挂全局）。 */

import {
  createApp,
  ref,
  computed,
  watch,
  reactive,
  shallowRef,
  shallowReactive,
  onMounted,
  onUnmounted,
  onBeforeUnmount,
  defineComponent,
} from 'vue'
import { createPinia } from 'pinia'
import App from './App.vue'
import router from './app/router/index'
// 设计令牌唯一真源：必须在所有既有样式表之前加载（canonical 定义在 packages/shared）
import '../../../packages/shared/src/styles/design-tokens.css'
import '@/app/styles/main.css'
import '@/core/styles/ui-app-premium-tokens.css'
import '@/core/styles/ui-hos-icon-btn.css'
import '@/app/styles/hos-design-system.css'
import '@/core/styles/ui-hos-panel.css'
import '@/app/styles/typography.css'
import '@/app/styles/scaled-viewport.css'
import '@/app/styles/modal-theme.css'
import '@/app/styles/widget-glass.css'
import '@/app/styles/widget-hub-theme.css'
import '@/app/styles/motion.css'
import '@/core/styles/ui-list-page-eager.css'
import '@/app/styles/degrade-banner.css'
import '@/app/styles/multi-color.css'
// 主题覆盖层：必须排在所有既有样式之后 —— 它与 design-tokens 同为 :root 特异度，靠加载顺序生效
import '../../../packages/shared/src/styles/theme-overrides.css'
// 触控 / 可访问性基线：最后加载，覆盖旧样式里的 outline:none 与触控几何
import '../../../packages/shared/src/styles/touch-a11y.css'
import {
  loadFrontendConfig,
  primeFrontendConfigFromCache,
  setupFrontendConfigVisibilitySync,
} from '@/core/config/frontend-config.store.ts'
import { primeGlassEffectDocument, setupGlassEffectSync } from '@/core/ui/glass-effect'
import { applyHomeOsTheme } from '@/core/ui/theme'
import { setupSmartPerformanceMode } from '@/core/perf/smart-performance'
import {
  registerAuthChangeHandler,
  registerUnauthorizedHandler,
  registerNavigateToLoginHandler,
  registerSessionRefreshHandler,
  registerUiNotifyHandler,
} from '@/core/bridge/store-bridge'
import { useAuthStore } from './modules/auth/model/store'
import { useLayoutStore } from '@/modules/dashboard/model/layout/layout.store.ts'
import { useEntitiesStore } from './modules/entities/model/store/entities.store.ts'
import { useEarthquakeStore } from './modules/earthquake/model/earthquake.store.ts'
import { useHaConnectionStore } from './modules/home-assistant/model/ha/connection.store.ts'
import { startFpsAdaptiveMonitor } from '@/core/perf/adaptive-perf'
import { resolveEffectivePerformanceMode } from '@/core/perf/runtime-perf-mode'
import { useChromeStore } from './core/ui/chrome-store'
import VSkeleton from './core/ui/primitives/VSkeleton.vue'
import VEmptyState from './core/ui/primitives/VEmptyState.vue'
import VPanelSkeleton from './core/ui/primitives/VPanelSkeleton.vue'
import { swipeClose } from './app/directive/swipe-close'
import { scrollRegion } from './app/directive/scroll-region'
import { studioStartupReady } from '@/core/ui/studio-startup'
import { ensureStudioLoadingStyle } from '@/core/ui/studio-loading-style'
import { forgetLicenseAvailability } from '@/modules/license/model/license'
import { adoptPreloadedStylesheets, pruneAuthFontPreloadForPath } from '@/core/ui/page-preload'
import { registerEntityWorkerRuntime } from './app/entity-worker-runtime'

// CSRF 兜底注入已收敛到单 HTTP 栈：`services/api/client` 在模块求值时调用`services/api/csrf.ts#installFetchCsrf()`，覆盖 studio 遗留的裸 fetch 写请求。

// CustomHtmlWidget 可用的最小 Vue 运行时 API 导出
window.__homeos_vue__ = {
  ref,
  computed,
  watch,
  reactive,
  shallowRef,
  shallowReactive,
  onMounted,
  onUnmounted,
  onBeforeUnmount,
  defineComponent,
}
// 服务端注入的首屏样式表预载（`link[rel=preload][data-spa-preload]`）在这里**立刻认领**：升级成样式表并挪到外壳样式之后。
adoptPreloadedStylesheets()
// 非认证页（含 Vite 开发地址与匿名访问）立刻摘掉 index.html 里的 Orbitron preload：场景四片随后会被
// 卸载，留着它浏览器会在 load 数秒后报「preloaded but not used」。认证页 / `/setup/*` 保留首帧字形。
pruneAuthFontPreloadForPath(location.pathname)

// 组合层注入实体 Worker 端口：领域层不直接依赖 `@/workers/*`，无 Worker 环境自动回退主线程。
registerEntityWorkerRuntime()
// 共用下拉控件 `<hb-choice>` 由 `@/studio` 的视图懒加载器在进入 studio / display 路由前按需注册，
// 入口不再静态拉入富下拉实现 chunk。
// 优先加载系统配置（阻塞直到完成，确保 stores 使用正确参数）
const app = createApp(App)
// 注册全局基础组件，避免在每个使用处重复 import
app.component('VSkeleton', VSkeleton)
app.component('VEmptyState', VEmptyState)
app.component('VPanelSkeleton', VPanelSkeleton)
app.directive('swipe-close', swipeClose)
// 可滚动容器的键盘可达性（审计 H-I02）：溢出时才挂 tabindex/role/aria-label。
app.directive('scroll-region', scrollRegion)
app.use(createPinia())
app.use(router)

/** 页面隐藏标记：CSS 据此暂停舞台/场景内的无限动画，避免后台继续逐帧合成。 */
function syncPageVisibilityAttribute() {
  if (document.hidden) document.documentElement.setAttribute('data-hos-page-hidden', '1')
  else document.documentElement.removeAttribute('data-hos-page-hidden')
}
syncPageVisibilityAttribute()
document.addEventListener('visibilitychange', syncPageVisibilityAttribute)

/** 渲染 DisplayView 的路由名：这些页面按整屏大屏语义给 <html> 加 display-embedded。 */
const DISPLAY_FAMILY_ROUTES = new Set(['dashboard', 'display', 'homeos'])
/** 渲染 3D 编辑器 / 绘制台的路由名：这些页面按 1020px 基准缩放并加 editor-viewport-fit。 */
const EDITOR_FAMILY_ROUTES = new Set(['studio', 'studio-editor', 'stage'])

// 首个路由成功渲染后置就绪标记：外壳的启动覆盖层（/static/scripts/boot-guard.js）据此收起，从而把「后端冷启动窗口里 router.beforeEach 阻塞约 2 分钟」的纯空白页变成可见的等待态。只在导航成功（无 failure）时置位 —— 被守卫中止的导航不算「已渲染」。
router.afterEach((to, _from, failure) => {
  if (failure) return
  document.documentElement.setAttribute('data-homeos-ready', '1')
  schedulePostBootIdleTasks(typeof to.name === 'string' ? to.name : undefined)
  // 按路由同步「页面档位」body class：声明了 meta.bodyClass 的页面加上，其余页面移除。SPA 下模块只加载一次、class 只加不删，离开该页后class 仍残留 —— 再导航到普通页面就会整页不可见：全黑、且零报错。
  const stageClass = 'interaction3d-stage'
  const isStageRoute = to.meta?.bodyClass === stageClass
  if (isStageRoute) document.body.classList.add(stageClass)
  else document.body.classList.remove(stageClass)
  // 与 .editor-chrome-root 等价的路由标记，替代 app.css 里根级 `body:not(:has(.editor-chrome-root))`。
  const isEditorRoute = to.name === 'studio-editor'
  const isStudioRoute = to.name === 'studio'
  const isDisplayRoute = DISPLAY_FAMILY_ROUTES.has(String(to.name || ''))
  document.body.classList.toggle('has-editor-chrome', isEditorRoute)
  // 创作面 / 展示作用域：与 has-editor-chrome 一同挂在 body/html 上，
  // 让追加到 body 的弹窗 / 菜单 / toast / 子编辑器也拿到 --wk-* 桥接变量。
  document.body.classList.toggle('studio-active', isStudioRoute)
  document.body.classList.toggle('display-active', isDisplayRoute)
  document.documentElement.classList.toggle('has-editor-chrome', isEditorRoute)
  document.documentElement.classList.toggle('studio-active', isStudioRoute)
  document.documentElement.classList.toggle('display-active', isDisplayRoute)
  document.documentElement.classList.toggle(stageClass, isStageRoute)
  // 后台作用域：/settings 下全部 6 组 29 个 Tab 与 body 级设置弹窗/Teleport 浮层共用 --wk-* 主题，离开设置页立即摘除，避免倒灌其它业务页。
  const isSettingsRoute = to.name === 'settings' || String(to.path || '').startsWith('/settings')
  document.body.classList.toggle('settings-active', isSettingsRoute)
  // html 底色写死在 spa-shell 的 #050912，设置页同步挂类覆盖，避免外壳滚动/圆角处透出旧底色。
  document.documentElement.classList.toggle('settings-active', isSettingsRoute)
  // 与 body class 同步「本页是 3D 舞台」标记：boot-guard.js 据此把舞台的 interaction3d-stage 视为页面档位（永不当作残留 class 移除），避免总览舞台退回带绘制工具的全量编辑器界面。
  if (isStageRoute) document.documentElement.setAttribute('data-homeos-stage', '1')
  else document.documentElement.removeAttribute('data-homeos-stage')
  // 导出嵌入态由 studio 模块在加载时按 `auto-diagram-embed=1` 自行加上，这里只负责回收。
  if (to.query?.['auto-diagram-embed'] !== '1') {
    document.body.classList.remove('auto-diagram-embedded')
  }
  // 回收只在整屏大屏 / 编辑器里成立的 html 档位与内联尺寸变量：SPA 导航离开后残留会污染普通页面（display-embedded 让 #display-shell 走嵌入布局；editor-viewport-fit 会把内容按 1020px 缩放）。display.ts / editor 的 canvas/boot 只加不删，这里按路由名反向回收。
  if (!DISPLAY_FAMILY_ROUTES.has(String(to.name || ''))) {
    document.documentElement.classList.remove('display-embedded')
  }
  if (!EDITOR_FAMILY_ROUTES.has(String(to.name || ''))) {
    document.documentElement.classList.remove('editor-viewport-fit')
    document.documentElement.style.removeProperty('--editor-viewport-scale')
    document.documentElement.style.removeProperty('--editor-layout-height')
  }
  // 3D 编辑器首屏遮罩（/static/scripts/studio-loading.js）只服务创作页：导航到别的路由（含「未登录被守卫送回 /login」）必须立刻收起，否则它会整屏盖住目标页，直到 60s 超时才露出一句「准备时间较长」。`#studio-loading` 的标记仍留在 index.html 的 body 里（必须在挂载前就存在）。
  if (to.name === 'studio') ensureStudioLoadingStyle()
  else studioStartupReady()
})

// 注册跨层桥接处理器（将非 Vue 模块的回调桥接到 Pinia store）401 未授权时触发认证 store 的登出处理
registerUnauthorizedHandler(() => useAuthStore().handleUnauthorized())
// 401 先尝试无感刷新会话
registerSessionRefreshHandler(async () => {
  const auth = useAuthStore()
  if (!auth.isAuthenticated) return false
  try {
    // 以「本次是否真拿到 200」为准：401 时 refreshSession 内部已登出，返回 isAuthenticated 会让调用方误以为刷新成功并重试一轮。
    return await auth.refreshSession()
  } catch {
    return false
  }
})
// 跳转登录页（保留 redirect 以便登录后回到原页面）
registerNavigateToLoginHandler(() => {
  if (router.currentRoute.value.name !== 'login') {
    useChromeStore().notify('登录已过期，请重新登录', 'warning')
    const redirect = router.currentRoute.value.fullPath
    router.push({
      name: 'login',
      query: redirect && redirect !== '/login' ? { redirect } : undefined,
    })
  }
})
// 认证状态变化时重连 entities 实时通道
registerAuthChangeHandler(() => {
  useEntitiesStore().reconnectForAuthChange()
  // 3D 面板的设备类型来自后端画像（人工确认优先）：登录后重新投影，登出时清空。投影失败静默退回空调兜底，不阻断任何主流程。
  void import('@/modules/devices/model/profile-kinds').then(
    ({ hydrateDeviceProfileKinds, forgetDeviceProfileKinds }) => {
      if (useAuthStore().isAuthenticated) void hydrateDeviceProfileKinds(true)
      else forgetDeviceProfileKinds()
    },
  )
  // 登出 / 401 时（isAuthenticated=false）额外清理用户态 store，避免下一个会话残留上一个用户的数据。这些 store 已在入口/共享 chunk 静态求值，再包一层动态 import 只会多产出一个 re-export 壳。
  if (useAuthStore().isAuthenticated) return
  useLayoutStore().resetForAuthChange()
  useEarthquakeStore().reset()
  // HA 连接快照里带着 ``baseUrl``：摄像头快照 / HLS 用它拼绝对 URL。不清的话，下一个登录者首帧会请求到上一个账号的 HA 主机（可能是内网另一台设备）。
  useHaConnectionStore().reset()
  // 授权可用性快照同样按会话失效：它是路由守卫写进模块级单例的，激活页在 setup 顶层同步读它来画首帧。不清的话，下一个登录者（或本机换了授权）首帧会画出**上一个会话** 的授权状态 —— 已激活/未激活、到期时间都可能是别人的。
  forgetLicenseAvailability()
})
registerUiNotifyHandler((message, type, duration) => useChromeStore().notify(message, type, duration))

// 设置文档语言与文字方向，确保无障碍辅助技术正确朗读
if (typeof document !== 'undefined') {
  document.documentElement.lang = 'zh-Hans'
  document.documentElement.dir = 'ltr'
}

// 主题：调色板固定（真源在 app/hos-design-system.css 的 :root），这里只清理历史切换偏好，避免老设备上遗留的 homeos_ui_theme 被其它读取方当真。
applyHomeOsTheme()
// 毛玻璃档位同样在首帧前定档：入户页配置在挂载后才到，若等它来写，触摸设备会先用native 渲染一次再翻成 static（表单整体变一次色/变一次模糊）。见 glass-effect.util。
primeGlassEffectDocument()

/** 入户认证页不依赖完整 public config；等配置再 mount 会空等一整段，放大首屏闪烁。 */
const isEntryAuthRoute = /^\/(login|register|setup|activate|license|reset-password)(\/|$)/.test(
  typeof location !== 'undefined' ? location.pathname : '',
)

/** 入户认证路由：已认证前不调度画像补全与设备控制弹窗预取。 */
const AUTH_ENTRY_ROUTE_NAMES = new Set(['login', 'register', 'reset-password', 'activation', 'license-recovery'])

interface NetworkInformationLike {
  saveData?: boolean
  effectiveType?: string
}

function scheduleIdleTask(task: () => void, timeout: number): void {
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(
      () => {
        if (typeof document === 'undefined' || document.hidden) return
        task()
      },
      { timeout },
    )
  } else {
    setTimeout(
      () => {
        if (typeof document === 'undefined' || document.hidden) return
        task()
      },
      Math.min(timeout, 1500),
    )
  }
}

/** 按网络/设备/生效性能档位决定空闲预取范围；墙屏（整屏展示）仍保留首点控制弹窗的预热收益。 */
function resolveIdlePrefetchBudget(): { controls: boolean; secondary: boolean } {
  if (typeof navigator === 'undefined') return { controls: false, secondary: false }
  const nav = navigator as Navigator & {
    connection?: NetworkInformationLike
    deviceMemory?: number
  }
  const connection = nav.connection
  if (connection?.saveData === true) return { controls: false, secondary: false }
  const effectiveType = String(connection?.effectiveType || '')
  if (effectiveType === 'slow-2g' || effectiveType === '2g') {
    return { controls: false, secondary: false }
  }
  const deviceMemory = Number(nav.deviceMemory)
  const lowMemory = Number.isFinite(deviceMemory) && deviceMemory > 0 && deviceMemory < 4
  const cores = Number(nav.hardwareConcurrency)
  const lowCores = Number.isFinite(cores) && cores > 0 && cores < 4
  const perfMode = resolveEffectivePerformanceMode(useLayoutStore().layoutConfig?.performanceMode)
  const lowPerf = perfMode === 'low'
  if (effectiveType === '3g' || lowMemory || lowCores || lowPerf) {
    return { controls: true, secondary: false }
  }
  return { controls: true, secondary: true }
}

let profileKindsHydrationScheduled = false
let postBootPrefetchScheduled = false

/** 画像补全移到首帧后的空闲任务执行一次，避免与首屏资源争抢请求和主线程。 */
function scheduleDeviceProfileHydrationOnce(): void {
  if (profileKindsHydrationScheduled) return
  profileKindsHydrationScheduled = true
  scheduleIdleTask(() => {
    void import('@/modules/devices/model/profile-kinds').then(({ hydrateDeviceProfileKinds }) =>
      hydrateDeviceProfileKinds(),
    )
  }, 4000)
}

/** 首个已认证非入户页面渲染完成后的空闲预取：控制弹窗优先，媒体/门铃弹窗按资源预算延后。 */
function schedulePostBootPrefetch(): void {
  const budget = resolveIdlePrefetchBudget()
  if (!budget.controls && !budget.secondary) return
  scheduleIdleTask(() => {
    if (budget.controls) {
      // 首点设备控制是墙屏核心交互，预取 popups 组 chunk，避免首点 150–600ms 现场加载
      void import('@/modules/entities/components/popups/LightControlPopup.vue')
      void import('@/modules/entities/components/popups/ClimateControlPopup.vue')
      void import('@/modules/entities/components/popups/CoverControlPopup.vue')
    }
    if (budget.secondary) {
      scheduleIdleTask(() => {
        void import('@/modules/media/components/PlayerModal.vue')
        void import('@/modules/devices/components/DoorbellAlertModal.vue')
        // 路由 chunk 不做空闲无条件预下载：页面 chunk 会连带加载各自 CSS 并常驻内存，
        // 且设置 / 通知等页受管理员与功能码门禁限制、整屏展示路由也用不到，按需加载更省内存。
      }, 5000)
    }
  }, 3000)
}

function schedulePostBootIdleTasks(toName: string | undefined): void {
  if (postBootPrefetchScheduled) return
  if (typeof document === 'undefined' || document.hidden) return
  if (!useAuthStore().isAuthenticated) return
  const routeName = String(toName ?? '')
  if (AUTH_ENTRY_ROUTE_NAMES.has(routeName)) return
  postBootPrefetchScheduled = true
  scheduleDeviceProfileHydrationOnce()
  schedulePostBootPrefetch()
}

function mountApp(): void {
  app.mount('#app')
  // B22 + RUM：全局 WebGL 上下文丢失兜底与轻量性能采集，idle 时懒加载启动。入口只多一次动态 import，不为采集付首屏字节；?webgl-guard=0 / ?client-metrics=0 可回退。
  const startPerf = (): void => {
    void import('@/core/perf/instrumentation').then(({ startPerfInstrumentation }) => startPerfInstrumentation())
  }
  typeof requestIdleCallback === 'function' ? requestIdleCallback(startPerf) : setTimeout(startPerf, 1500)
  // 挂载完成标记：与 data-homeos-ready（首个路由解析完成）区分开。boot-guard.js 用它判断「#app 为空」是仍在正常启动（等配置加载）还是真的没渲染出来。
  document.documentElement.setAttribute('data-homeos-mounted', '1')
  // 挂载后启动 FPS 自适应监控，低帧率时自动降级。3D 舞台 iframe 不起：舞台有自己的自适应DPR，这里的档位只影响 iframe 内用不到的外壳样式，却要在每次指针事件后多跑 5s rAF。
  if (!document.body.classList.contains('interaction3d-stage')) {
    startFpsAdaptiveMonitor()
  }
  // 生产环境注册 PWA 更新提示（用户确认式：确认后激活新 SW 并刷新）
  if (import.meta.env.PROD) {
    import('@/core/base/pwa-update').then(({ setupPwaUpdatePrompt }) => {
      setupPwaUpdatePrompt(async (applyUpdate) => {
        const chrome = useChromeStore()
        // chrome.confirm 会以 false 顶掉正在显示的旧确认框：等用户处理完当前弹窗再提示，避免抢占其它确认框，也避免把「被顶掉」误记为「稍后」冷却
        while (chrome.activeConfirm) {
          await new Promise((resolve) => setTimeout(resolve, 200))
        }
        const ok = await chrome.confirm(
          '检测到新版本已就绪。立即更新将刷新页面，未保存的编辑可能丢失。',
          '发现新版本',
          { confirmText: '立即更新', cancelText: '稍后', type: 'primary' },
        )
        if (ok) applyUpdate()
        // 返回结果让 setupPwaUpdatePrompt 区分「已更新」与「稍后」：稍后会在冷却期内抑制重复弹窗
        return ok
      })
    })
  }
}

let configVisibilityTeardown: (() => void) | null = null
let postConfigHooksInitialized = false

/** 初始化一次性后置钩子：配置可见性同步、毛玻璃/性能档位同步。重复调用由守卫拦截。 */
function initializePostConfigHooksOnce(): void {
  if (postConfigHooksInitialized) return
  postConfigHooksInitialized = true
  configVisibilityTeardown?.()
  configVisibilityTeardown = setupFrontendConfigVisibilitySync()
  // 玻璃拟态效果同步（根据布局配置开/关毛玻璃）
  setupGlassEffectSync(() => useLayoutStore().layoutConfig)
  // 智能性能模式（根据设备能力动态调整渲染策略）
  setupSmartPerformanceMode(() => useLayoutStore().layoutConfig)
}

/** 公开配置刷新/迟到后的增量同步：只刷新入口持有的视觉/性能策略，不重复挂全局监听与画像拉取。 */
function syncPostConfigEffects(): void {
  setupGlassEffectSync(() => useLayoutStore().layoutConfig)
  setupSmartPerformanceMode(() => useLayoutStore().layoutConfig)
}

/** 首次访问（无配置缓存）等待公开配置的上限：超时先用内置默认值挂载，配置到达后由 applyConfig 增量生效。 */
const FIRST_VISIT_CONFIG_BOOT_TIMEOUT_MS = 2500

function mountFirstVisitAfterConfig(): void {
  const configRequest = loadFrontendConfig()
  let mounted = false
  const mountOnce = (configSettled: boolean) => {
    if (mounted) return
    mounted = true
    initializePostConfigHooksOnce()
    mountApp()
    if (!configSettled) {
      // 配置晚到：applyConfig 已增量更新配置并通知监听器，这里补同步依赖配置到达的副作用。
      void configRequest.then(() => syncPostConfigEffects())
    }
  }
  const fallbackTimer = setTimeout(() => mountOnce(false), FIRST_VISIT_CONFIG_BOOT_TIMEOUT_MS)
  void configRequest.then(() => {
    clearTimeout(fallbackTimer)
    mountOnce(true)
  })
}

if (isEntryAuthRoute) {
  // 入户页：先挂载再拉配置，避免「深色空屏 → 场景 → 表单」的可见空窗。
  initializePostConfigHooksOnce()
  mountApp()
  void loadFrontendConfig().then(() => syncPostConfigEffects())
} else if (primeFrontendConfigFromCache()) {
  // 主应用 + 有上一份公开配置快照：立刻挂载，配置在后台刷新。
  initializePostConfigHooksOnce()
  mountApp()
  void loadFrontendConfig().then(() => syncPostConfigEffects())
} else {
  // 首次访问（无快照）：给配置请求一个超时兜底，避免网络慢/失败时 #app 一直为空；配置到达后增量生效。
  mountFirstVisitAfterConfig()
}
