<!--
  单页应用最顶层根组件，包裹 ErrorBoundary（全局异常边界）与 router-view（路由视图容器），
  通过顶层匹配路由 key 实现 MainLayout 在子路由切换时的复用，并为所有页面切换提供统一淡入淡出过渡动画。
  注意事项：App.vue 不包含任何业务布局，只负责错误兜底 + 路由切换过渡 + 顶层容器样式。
-->
<template>
  <div class="app-container">
    <div class="homeos-theme-atmosphere" aria-hidden="true" />
    <!--
      整屏展示页开关灯背景图：独立整屏展示页（display / homeos）没有主布局壳，
      整屏即布局区域，故 fixed 铺满视口，3D 场景透明叠于其上。
      总览首页（dashboard）有主布局壳，背景层由 MainLayout 渲染在页面布局区域内
      （导航 + 户型图 + 侧边栏 + 底部信息栏），此处不重复挂载。其它管理页保持原样。
    -->
    <div
      v-if="isDisplayBackdropRoute"
      class="homeos-light-backdrop"
      :style="lightBackdropStyle"
      aria-hidden="true"
    />
    <!--
      授权门禁就地渲染：只对「授权仍在、只是暂时连不上 / 租约待重续」生效。
      后端在返回 SPA 外壳时给 `<html>` 标 `data-license-blocked="1"` 与
      `data-license-status="<状态码>"`；「本机没激活 / 凭据失效」不在这里停，
      交给路由守卫送去注册、登录或激活页（见下方 `licenseRecoveryVisible`）。
    -->
    <LicenseRecoveryView v-if="licenseRecoveryVisible" />
    <ErrorBoundary v-else :title="'页面加载失败'">
      <router-view v-slot="{ Component }">
        <!--
          不用 mode="out-in"：与 MainLayout 内 keep-alive、以及 DisplayView 命令式改 DOM
          叠在一起时，out-in 离开阶段容易触发 insertBefore(null)。
        -->
        <transition :name="routeTransitionName" @after-leave="flushDeferredPageAssets">
          <!-- 顶层 matched 作 key：/devices ↔ /scenes 等子路由切换不重建 MainLayout -->
          <div :key="shellRouteKey" class="route-transition-root">
            <component :is="Component" v-if="Component" />
          </div>
        </transition>
      </router-view>
    </ErrorBoundary>
    <!--
      全局 chrome 原语：确认 / 输入 / 媒体全屏挂在 App 根（组件内 Teleport 到
      #teleport-target，无壳时回退 body）。Toast 在主壳里由 ScaledViewport 承载，
      其它路由用本层 fixed 宿主。
    -->
    <VConfirmModal />
    <VPromptModal />
    <!-- 手机竖屏提示层：唯一的竖屏态 UI（见 composables/ui/useLandscapePrompt.ts）。 -->
    <LandscapePrompt />
    <MediaPlayerModal
      :key="chrome.activeMediaEntityId || 'media'"
      :is-open="chrome.isMediaPlayerOpen"
      :entity-id="chrome.activeMediaEntityId"
      @close="chrome.closeMediaPlayer()"
    />
    <div v-if="isAppChromeToastHost" class="app-chrome-toast-host" aria-live="off">
      <VNotification />
    </div>
  </div>
</template>

<script setup>
/** HomeOS 应用根组件 */
import { computed, defineAsyncComponent, onBeforeUnmount, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '@/domain/auth/auth.store'
import { useLayoutStore } from '@/domain/layout/store/layout.store'
import { useAppTheme } from '@/kernel/ui/use-app-theme'
import { logger } from '@/kernel/core/logger'
import { useClientPowerReporter } from '@/features/energy/index'
import { useDisplayLightBackdropState } from '@/features/dashboard/display-light-backdrop'
import ErrorBoundary from '@/kernel/ui/ErrorBoundary.vue'
import VConfirmModal from '@/kernel/ui/primitives/VConfirmModal.vue'
import VPromptModal from '@/kernel/ui/primitives/VPromptModal.vue'
import VNotification from '@/kernel/ui/primitives/VNotification.vue'
import LandscapePrompt from '@/app/shell/LandscapePrompt.vue'
import { useChromeStore } from '@/kernel/ui/chrome/chrome-store'
import {
  applyPageAssets,
  arePageStylesheetsReady,
  listManagedStylesheets,
  PAGE_ASSETS,
  stagePageStylesheets,
  whenStylesheetsApplied,
} from '@/studio/index'

const LicenseRecoveryView = defineAsyncComponent(() => import('@/features/auth/views/LicenseRecoveryView.vue'))
const MediaPlayerModal = defineAsyncComponent(() =>
  import('@/app/layouts/shell-overlays').then((m) => m.MediaPlayerModal),
)

// 初始化应用主题（监听并应用用户偏好的亮/暗主题）
useAppTheme()
// 启动客户端能耗数据上报器（用于在服务端汇总展示各终端功耗）
useClientPowerReporter()
const authStore = useAuthStore()
const layoutStore = useLayoutStore()
const chrome = useChromeStore()
const route = useRoute()
const router = useRouter()

/**
 * 独立整屏展示页路由名集合：只有这些页面（无主布局壳）把开关灯背景图铺满整个视口。
 *
 * `dashboard`（总览首页）不在此列：它挂在 MainLayout 里，背景层由 MainLayout 渲染在
 * 「导航 + 户型图 + 侧边栏 + 底部信息栏」这一页面布局区域内，并随缩放壳层一起缩放。
 * 若把 `dashboard` 加回来，会退回「position: fixed 铺满整个浏览器页面」的旧行为，
 * 在缩放留白处把背景图溢出到布局区域之外。
 */
const DISPLAY_BACKDROP_ROUTES = new Set(['display', 'homeos'])
const isDisplayBackdropRoute = computed(() => DISPLAY_BACKDROP_ROUTES.has(String(route.name ?? '')))
// 独立整屏展示页的整页背景图状态（灯亮 → light_on，全关 → light_off）
const displayLightBackdrop = useDisplayLightBackdropState()
const lightBackdropStyle = computed(() =>
  isDisplayBackdropRoute.value ? { backgroundImage: `url('${displayLightBackdrop.value.url}')` } : {},
)

watch(
  isDisplayBackdropRoute,
  (active) => {
    if (typeof document === 'undefined') return
    if (active) document.documentElement.dataset.displayBackdrop = '1'
    else delete document.documentElement.dataset.displayBackdrop
  },
  { immediate: true },
)

/**
 * 仅顶层路由变化时重建壳（MainLayout / Login 等），子路由切换不 remount 整页。
 *
 * 取 matched[0].path 作为 key：
 * - /devices ↔ /scenes 等同属 MainLayout 的子路由切换时 key 不变，避免整页重建
 * - /login ↔ /dashboard 等顶层路由切换时 key 变化，触发壳重建
 */
const shellRouteKey = computed(() => route.matched[0]?.path ?? route.path)

/**
 * 创作面（仪表编辑器 / 户型图绘制）各有一套互斥的 static 全局 CSS。
 * 不做 `location.assign` 整页换装；SPA 滑动会让两页并存 + 两套 CSS 叠层，
 * 背景里会出现无样式文字或样式串味。凡进出创作面都切成瞬时换页（route-cut）。
 */
const STUDIO_CREATOR_ROUTES = new Set(['studio', 'studio-editor'])
/** `route-fade`：普通壳切换滑动；`route-cut`：创作面相关瞬时切换。
    路由族刻意不叫 `fade`：那个名字归组件级淡入淡出（modal-theme.css），
    同名会让整屏换页的「绝对定位 + 横向位移」泄漏到组件内的淡入淡出元素上。 */
const routeTransitionName = ref('route-fade')

const removeRouteTransitionGuard = router.beforeEach(async (to, from) => {
  const toName = String(to.name ?? '')
  const fromName = String(from.name ?? '')
  const involvesCreator = STUDIO_CREATOR_ROUTES.has(toName) || STUDIO_CREATOR_ROUTES.has(fromName)
  routeTransitionName.value = involvesCreator ? 'route-cut' : 'route-fade'
  /**
   * 创作面换页前，把目标页的样式表**预装**进 `<head>`（`media="not all"`：下载并解析，
   * 但不参与当前页面层叠，用户仍看着完整的上一页）。
   *
   * 换页时 `applyStylesheets` 只需把 `media` 翻回 `all`（同步、零请求），新页面第一帧就是
   * 完整样式。这样一来「等样式」发生在**旧页面还看得见**的时候，不需要靠遮罩去挡，
   * 也就没有「先黑一下 / 先无样式一下」。
   *
   * 超时（默认 1.5s）就照常换页，由 `swapCreatorPageAssets` 的闸门兜底 ——
   * 慢网络下最多是多等一会儿，不会把导航卡死。
   */
  if (involvesCreator && from.name) {
    await stagePageStylesheets(to.meta?.assets)
  }
})
onBeforeUnmount(removeRouteTransitionGuard)

/**
 * 主壳（MainLayout）路由：matched 至少两层（壳 + 子页）。
 * 其它顶层路由（编辑器 / 户型图 / 整屏展示 / 入户页）不在缩放壳内，需要 App 层 toast 宿主。
 */
const isAppChromeToastHost = computed(() => route.matched.length <= 1)

// ── 3D Studio 页面资产调度 ──
// 后端在返回 SPA 外壳时给 <html> 标 data-license-blocked="1"：此时按原因决定渲染哪一页。
const licenseBlocked = ref(typeof document !== 'undefined' && document.documentElement.dataset.licenseBlocked === '1')

/** 后端写在 `<html data-license-status>` 上的阻断原因（状态码）；未阻断时为空串。 */
const licenseBlockedStatus = (
  typeof document === 'undefined' ? '' : document.documentElement.dataset.licenseStatus || ''
).trim()

/**
 * 「本机没有可用授权凭据」的状态：用户该做的是注册 / 登录 / 激活，而不是等自动重连。
 *
 * 与 `services/api/license.ts` 的 `LICENSE_TERMINAL_STATUSES` 同一组码（那边管文案，
 * 这边管分流）。`INSTANCE_MISMATCH` / `REVOKED` 也在这里：它们同样要靠重新激活才能解除，
 * 停在恢复页只会让用户对着一个没有重试按钮的页面等下去（`canRetry` 依赖 `license_id`）。
 */
const LICENSE_CREDENTIAL_STATUSES = new Set([
  'UNACTIVATED',
  'DEACTIVATED',
  'RECOVERY_REQUIRED',
  'REMOTE_REJECTED',
  'REVOKED',
  'INVALID',
  'INSTANCE_CHANGED',
  'INSTANCE_MISMATCH',
])

/**
 * 是否就地渲染「授权恢复」页。
 *
 * 只有「授权仍在、只是暂时连不上 / 租约待重续」交给这张页 —— 它每 5 秒自动重连。
 * 其余（尤其全新部署的 `UNACTIVATED`）放行 `router-view`，由 `router/index.ts` 的守卫
 * 分流到 `/login`（零用户时同一页给注册入口）或 `/activate`：那张恢复页上的「本机授权仍在」
 * 对未激活机器是假话，而且未激活时 `canRetry` 恒为 false，页面上根本没有可点的出路。
 */
const licenseRecoveryVisible = computed(
  () => licenseBlocked.value && !LICENSE_CREDENTIAL_STATUSES.has(licenseBlockedStatus),
)

/**
 * 按路由同步 <head> 资产（标题 / viewport / theme-color / manifest / 样式表）。
 *
 * 这不是旧的「整页跳转换装」：样式表按路由声明安装/卸载，离开 studio 路由时
 * ``PAGE_ASSETS.shell``（空样式表）会把 display.css / renderer.css 等清掉，避免残留。
 * 必须监听 route.name 而不是 fullPath：SPA 首次导航前 route 是 START_LOCATION
 * （fullPath 恰好也是 "/"），当目标路由就是 "/" 时 fullPath 不变、immediate watcher
 * 不会再触发，页面资产就永远不会挂上。
 *
 * `fade` 壳切换会短暂双页并存：先保留旧表 + 装新表，after-leave 再严格收敛。
 * `route-cut`（创作面）离开页立刻隐藏，必须马上严格换装，不能两套全局 CSS 叠在一起。
 */
let previousShellRouteKey = shellRouteKey.value
/** 是否已经有一次**真正的路由**定过档。START_LOCATION（matched 为空）不算，见下面的 watcher。 */
let routeAssetsResolved = false
/** 是否有一次「等 leave 结束再卸旧 CSS」的挂起收敛。 */
let pageAssetsFlushPending = false

function resolveRoutePageAssets() {
  if (licenseRecoveryVisible.value) return PAGE_ASSETS.licenseRecovery
  return route.meta.assets ?? PAGE_ASSETS.shell
}

function flushDeferredPageAssets() {
  if (!pageAssetsFlushPending) return
  pageAssetsFlushPending = false
  applyPageAssets(resolveRoutePageAssets())
}

/**
 * 创作面瞬时换页的「显影闸门」令牌：快速连点换页时只让最后一轮收敛生效。
 */
let pageAssetsGateToken = 0

/**
 * 创作面瞬时换页的**兜底**显影闸门：只有「预装没赶上」时才走这里。
 *
 * 正常路径见下面的 watcher：守卫里已经把目标页样式预装并解析完，换装只是一次 `media`
 * 翻转。走到这个函数说明预装超时（慢网络 / 首访）或本次导航没有守卫预装的机会 ——
 * 此时运行时插入的 `<link rel=stylesheet>` 尚未就绪，而它**不阻塞绘制**：不遮住的话
 * 浏览器会拿 spa-shell 的裸样式把新页面画出来（标题变 Times、面板塌成一列），等 CSS
 * 到了再重排一次，就是「切换瞬间页面没样式」。所以这里先遮住内容，解析完再显影。
 *
 * 顺序不能换：先挂 `data-page-assets-pending` 遮住内容，再在**同一个同步块**里换装，
 * 中间任何一次绘制都被遮住；解析完（或超时兜底）再摘属性显影。
 */
async function swapCreatorPageAssets(nextAssets) {
  const token = ++pageAssetsGateToken
  const root = typeof document !== 'undefined' ? document.documentElement : null
  if (root) {
    // 闸门期间整块路由内容不可见，露出来的是 <html> 的底色。直接用它自己的 #050912 会
    // 在「深色户型图 → 浅色编辑器」时闪一下黑；换成目标页自己的 themeColor，这一瞬就像
    // 一次干净的换页底色，而不是「页面坏了」。
    root.style.setProperty('--page-swap-bg', nextAssets.themeColor || '#050912')
    root.dataset.pageAssetsPending = '1'
  }
  try {
    applyPageAssets(nextAssets)
    await whenStylesheetsApplied(nextAssets.stylesheets)
  } finally {
    // 兜底也要摘：这个属性一旦留在 <html> 上，整块路由内容就一直是 visibility:hidden，
    // 页面等于打不开。令牌不匹配说明后面又发起了一次换装，交给那一次收尾。
    if (token === pageAssetsGateToken && root) {
      delete root.dataset.pageAssetsPending
      root.style.removeProperty('--page-swap-bg')
    }
  }
}

watch(
  () => route.name,
  () => {
    /**
     * 首个路由还没落地（START_LOCATION：matched 为空、meta 为空）时**一律不动样式表**。
     *
     * 入户页是 `mountApp()` 先挂载、`router.isReady()` 后完成（见 main.ts 的 isEntryAuthRoute），
     * 所以这个 watcher 的 immediate 首跑发生在路由解析之前：`route.meta.assets` 为空 →
     * `resolveRoutePageAssets()` 落到 `PAGE_ASSETS.shell`（stylesheets 为空）→ 把
     * index.html 预装的认证场景四片 + appearance.css **整批摘掉**。
     *
     * 实测代价：摘除后约 55ms 内 `document.styleSheets` 6→25、`--hos-tone-rgb` 从
     * `255, 196, 106` 变成 EMPTY（场景整片掉色），随后这 5 张表被重新创建、重新下载
     * （`link.sheet` 回到 pending）再挂回 —— 就是用户看到的「反复闪 / 发黑」。
     * 等真正的路由落地再定档；这一次「什么都不做」正是入户页冷开不闪的前提。
     */
    if (route.matched.length === 0) return

    const nextAssets = resolveRoutePageAssets()
    const nextShellKey = shellRouteKey.value
    // 首次真正定档不算「壳切换」：目标清单与预装清单一致时应当原样留用（applyStylesheets
    // 已在位就一条 DOM 变更都不产生），不一致时必须**严格**换装 —— 首次渲染没有 leave 事件，
    // 靠 after-leave 收敛的旧表会永远留在 <head> 里。
    const shellKeyChanged = routeAssetsResolved && nextShellKey !== previousShellRouteKey
    previousShellRouteKey = nextShellKey
    routeAssetsResolved = true

    const deferStyles = shellKeyChanged && routeTransitionName.value === 'route-fade'

    if (deferStyles) {
      applyPageAssets(nextAssets, { keepStylesheets: listManagedStylesheets() })
      pageAssetsFlushPending = true
      return
    }

    pageAssetsFlushPending = false
    // 创作面（route-cut）没有滑动动画遮住换装。
    if (routeTransitionName.value === 'route-cut') {
      // 守卫里已经预装并解析完（`media="not all"`）：这次换装只是把 media 翻回 all +
      // 摘旧表，同一个同步块完成 —— 新页面第一帧就是完整样式，既不用遮罩也没有空档。
      if (arePageStylesheetsReady(nextAssets)) {
        applyPageAssets(nextAssets)
        return
      }
      // 兜底：预装超时或直接落在这一页（没有守卫预装的机会）。用显影闸门挡住半成品。
      void swapCreatorPageAssets(nextAssets)
      return
    }
    applyPageAssets(nextAssets)
  },
  { immediate: true },
)

async function disconnectEntities() {
  const { useEntitiesStore } = await import('@/domain/entity/store/entities.store')
  useEntitiesStore().disconnect()
}

/**
 * 监听认证 / 授权 / 路由变化，联动管理 Socket.IO 连接与 UI 配置加载。
 *
 * 行为：
 * - 登录且授权放行（非 login/activation）：解析 profile、按需连接 entities、按需加载 UI 配置
 * - 登出、未授权、或进入 activation：断开 entities 的 Socket.IO 连接
 * - login：已登录时不主动断连（避免登录瞬间 connect→disconnect 打断 polling→websocket 升级）
 * - immediate: true 保证在组件挂载后立即执行一次，恢复已登录会话的连接
 */
watch(
  () => [authStore.isAuthenticated, route.name],
  async (curr, prev) => {
    const isAuth = curr?.[0]
    const wasAuth = prev?.[0]
    const onLogin = route.name === 'login'
    const onActivation = route.name === 'activation'

    if (isAuth) {
      if (onActivation) {
        // 已登录但未授权 / 激活页：必须断开，避免未激活读通道残留
        await disconnectEntities()
        return
      }
      if (onLogin) {
        // 登录成功后仍短暂停留在 login：交给 auth 侧重连，离开页面后再由下方分支接管
        return
      }
      // watch 回调是 fire-and-forget：这里任何一处 rejection 都不会有调用方接住，
      // 会变成 unhandledrejection 被 client-log 当作前端异常上报。统一兜底为 warn，
      // 真正的错误提示仍由 api-client / toast 负责。
      try {
        const queryProfile = typeof route.query.profile === 'string' ? route.query.profile : undefined
        await layoutStore.ensureActiveProfileResolved(queryProfile)
        const { useEntitiesStore } = await import('@/domain/entity/store/entities.store')
        const entitiesStore = useEntitiesStore()
        // ensure：已在握手/升级中则不拆掉现有 socket（避免二次 connect 打断 websocket）
        entitiesStore.ensureWsConnected()
        if (!layoutStore.isConfigLoaded && !layoutStore.isConfigLoading) {
          await layoutStore.loadConfig()
        }
      } catch (err) {
        logger.warn('登录后连接实时通道 / 加载 UI 配置失败', err)
      }
    } else if (wasAuth) {
      await disconnectEntities()
    }
  },
  { immediate: true },
)
</script>

<style src="./app/route-transitions.css"></style>

<style scoped>
.app-chrome-toast-host {
  position: fixed;
  inset: 0;
  z-index: var(--z-notification, 10000);
  pointer-events: none;
}
.app-chrome-toast-host :deep(.notification-container) {
  position: fixed;
  top: 20px;
  left: 50%;
  transform: translateX(-50%);
}
</style>
