<!-- 单页应用最顶层根组件，包裹 ErrorBoundary（全局异常边界）与 router-view（路由视图容器），通过顶层匹配路由 key 实现 MainLayout 在子路由切换时的复用，并为所有页面切换提供统一淡入淡出过渡动画。注意事项：App.vue 不包含任何业务布局，只负责错误兜底 + 路由切换过渡 + 顶层容器样式。 -->
<template>
  <div class="app-container">
    <div class="homeos-theme-atmosphere" aria-hidden="true" />
    <!-- 整屏展示页开关灯背景图：独立整屏展示页（display / homeos）没有主布局壳，整屏即布局区域，故 fixed 铺满视口，3D 场景透明叠于其上。 -->
    <div
      v-if="isDisplayBackdropRoute"
      class="homeos-light-backdrop"
      :style="lightBackdropStyle"
      aria-hidden="true"
    />
    <!-- 授权门禁就地渲染：只对「授权仍在、只是暂时连不上 / 租约待重续」生效。后端在返回 SPA 外壳时给 `<html>` 标 `data-license-blocked="1"` 与`data-license-status="<状态码>"`；「本机没激活 / 凭据失效」不在这里停，交给路由守卫送去注册、登录或激活页（见下方 `licenseRecoveryVisible`）。 -->
    <LicenseRecoveryView v-if="licenseRecoveryVisible" />
    <ErrorBoundary v-else :title="'页面加载失败'">
      <router-view v-slot="{ Component }">
        <!-- 不用 mode="out-in"：与 MainLayout 内 keep-alive、以及 DisplayView 命令式改 DOM 叠在一起时，out-in 离开阶段容易触发 insertBefore(null)。 -->
        <transition :name="routeTransitionName" @after-leave="flushDeferredPageAssets">
          <!-- 顶层 matched 作 key：/devices ↔ /scenes 等子路由切换不重建 MainLayout -->
          <div :key="shellRouteKey" class="route-transition-root">
            <component :is="Component" v-if="Component" />
          </div>
        </transition>
      </router-view>
    </ErrorBoundary>
    <!-- 全局 chrome 原语：确认 / 输入 / 媒体全屏挂在 App 根（组件内 Teleport 到#teleport-target，无壳时回退 body）。Toast 在主壳里由 ScaledViewport 承载，其它路由用本层 fixed 宿主。 -->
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
    <ClientPowerReporter v-if="shouldReportClientPower" />
    <div v-if="isAppChromeToastHost" class="app-chrome-toast-host" aria-live="off">
      <VNotification />
    </div>
  </div>
</template>

<script setup lang="ts">
/** HomeOS 应用根组件 */
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore } from './modules/auth/model/store'
import { useLayoutStore } from '@/modules/dashboard/model/layout/layout.store.ts'
import { useAppTheme } from '@/core/ui/use-app-theme'
import { logger } from '@/core/base/logger'
import { getLicenseActivated } from '@/modules/license/model/license'
import { useDisplayLightBackdropState } from '@/modules/dashboard/model/shell/display-light-backdrop'
import ErrorBoundary from '@/core/ui/ErrorBoundary.vue'
import VConfirmModal from '@/core/ui/primitives/VConfirmModal.vue'
import VPromptModal from '@/core/ui/primitives/VPromptModal.vue'
import VNotification from '@/core/ui/primitives/VNotification.vue'
import LandscapePrompt from '@/app/shell/LandscapePrompt.vue'
import { useChromeStore } from './core/ui/chrome-store'
import {
  applyPageAssets,
  arePageStylesheetsReady,
  listManagedStylesheets,
  PAGE_ASSETS,
  stagePageStylesheets,
  whenStylesheetsApplied,
} from '@/studio/index'
import type { PageAssets } from '@/studio/index'

const LicenseRecoveryView = defineAsyncComponent(() => import('@/modules/license/views/LicenseRecoveryView.vue'))
const MediaPlayerModal = defineAsyncComponent(() => import('@/modules/media/components/PlayerModal.vue'))
const ClientPowerReporter = defineAsyncComponent(() => import('@/modules/energy/model/client-power-reporter'))

// 初始化应用主题（监听并应用用户偏好的亮/暗主题）
useAppTheme()
const authStore = useAuthStore()
const layoutStore = useLayoutStore()
const chrome = useChromeStore()
const route = useRoute()
const router = useRouter()
/** 客户端能耗上报只在已认证、已授权且不在登录/激活页时按需加载；离开或登出自动卸载并停止定时器。 */
const shouldReportClientPower = computed(
  () =>
    authStore.isAuthenticated &&
    getLicenseActivated() === true &&
    route.name !== 'activation' &&
    route.name !== 'login',
)

/** 独立整屏展示页路由名集合：只有这些页面（无主布局壳）把开关灯背景图铺满整个视口。 */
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

/** 仅顶层路由变化时重建壳（MainLayout / Login 等），子路由切换不 remount 整页。/devices ↔ /scenes 等同属 MainLayout 的子路由切换时 key 不变，避免整页重建 */
const shellRouteKey = computed(() => route.matched[0]?.path ?? route.path)

/** 创作面（仪表编辑器 / 户型图绘制）各有一套互斥的 static 全局 CSS。 */
const STUDIO_CREATOR_ROUTES = new Set(['studio', 'studio-editor'])
/** `route-fade`：普通壳切换滑动；`route-cut`：创作面相关瞬时切换。路由族刻意不叫 `fade`：那个名字归组件级淡入淡出（modal-theme.css），同名会让整屏换页的「绝对定位 + 横向位移」泄漏到组件内的淡入淡出元素上。 */
const routeTransitionName = ref('route-fade')

const removeRouteTransitionGuard = router.beforeEach(async (to, from) => {
  const toName = String(to.name ?? '')
  const fromName = String(from.name ?? '')
  const involvesCreator = STUDIO_CREATOR_ROUTES.has(toName) || STUDIO_CREATOR_ROUTES.has(fromName)
  routeTransitionName.value = involvesCreator ? 'route-cut' : 'route-fade'
  /** 创作面换页前，把目标页的样式表**预装**进 `<head>`（`media="not all"`：下载并解析，但不参与当前页面层叠，用户仍看着完整的上一页）。超时（默认 1.5s）就照常换页，由 `swapCreatorPageAssets` 的闸门兜底 —— 慢网络下最多是多等一会儿，不会把导航卡死。 */
  if (involvesCreator && from.name) {
    await stagePageStylesheets(to.meta?.assets as PageAssets | undefined)
  }
})
onBeforeUnmount(removeRouteTransitionGuard)

/** 省流 / 2G 等慢网下不做导航意图预装，避免和当前页关键资源抢带宽。 */
function isConstrainedNetwork() {
  const nav = navigator as Navigator & {
    mozConnection?: Navigator['connection']
    webkitConnection?: Navigator['connection']
  }
  const connection = nav.connection || nav.mozConnection || nav.webkitConnection
  if (!connection) return false
  return connection.saveData === true || /(^|-)2g$/.test(String(connection.effectiveType || ''))
}

/** 已按意图请求预装的样式表集合（按样式表清单去重，失败后允许再次触发）。 */
const stagedRouteAssetIntents = new Set()

/** 导航 hover / focus 时预装目标路由样式表：将高概率下一跳的无样式窗口提前吃掉。 */
function stageRouteAssetsOnIntent(intentEvent: Event) {
  if (document.hidden || isConstrainedNetwork()) return
  const anchor =
    intentEvent.target instanceof Element ? (intentEvent.target.closest('a[href]') as HTMLAnchorElement | null) : null
  if (!anchor) return
  const hrefAttr = anchor.getAttribute('href')
  if (!hrefAttr || hrefAttr.startsWith('#') || (anchor.target && anchor.target !== '_self')) return
  let resolved
  try {
    resolved = router.resolve(hrefAttr)
  } catch {
    return
  }
  if (!resolved.matched?.length || resolved.fullPath === route.fullPath) return
  const assets = resolved.meta?.assets as PageAssets | undefined
  if (!assets?.stylesheets?.length) return
  const intentKey = assets.stylesheets.join('|')
  // 换页时上一次预装的链接会被摘掉（`arePageStylesheetsReady` 变 false），此时允许再次预装。
  if (stagedRouteAssetIntents.has(intentKey) && arePageStylesheetsReady(assets)) return
  stagedRouteAssetIntents.add(intentKey)
  void stagePageStylesheets(assets).then((ready) => {
    if (!ready) stagedRouteAssetIntents.delete(intentKey)
  })
}

onMounted(() => {
  document.addEventListener('pointerover', stageRouteAssetsOnIntent, { capture: true, passive: true })
  document.addEventListener('focusin', stageRouteAssetsOnIntent, { capture: true, passive: true })
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerover', stageRouteAssetsOnIntent, true)
  document.removeEventListener('focusin', stageRouteAssetsOnIntent, true)
})

/** 主壳（MainLayout）路由：matched 至少两层（壳 + 子页）。其它顶层路由（编辑器 / 户型图 / 整屏展示 / 入户页）不在缩放壳内，需要 App 层 toast 宿主。 */
const isAppChromeToastHost = computed(() => route.matched.length <= 1)

// ── 3D Studio 页面资产调度 ── 后端在返回 SPA 外壳时给 <html> 标 data-license-blocked="1"：此时按原因决定渲染哪一页。
const licenseBlocked = ref(typeof document !== 'undefined' && document.documentElement.dataset.licenseBlocked === '1')

/** 后端写在 `<html data-license-status>` 上的阻断原因（状态码）；未阻断时为空串。 */
const licenseBlockedStatus = (
  typeof document === 'undefined' ? '' : document.documentElement.dataset.licenseStatus || ''
).trim()

/** 「本机没有可用授权凭据」的状态：用户该做的是注册 / 登录 / 激活，而不是等自动重连。`INSTANCE_MISMATCH` / `REVOKED` 也在这里：它们同样要靠重新激活才能解除，停在恢复页只会让用户对着一个没有重试按钮的页面等下去（`canRetry` 依赖 `license_id`）。 */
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

/** 是否就地渲染「授权恢复」页。 */
const licenseRecoveryVisible = computed(
  () => licenseBlocked.value && !LICENSE_CREDENTIAL_STATUSES.has(licenseBlockedStatus),
)

/** 按路由同步 <head> 资产（标题 / viewport / theme-color / manifest / 样式表）。`route-cut`（创作面）离开页立刻隐藏，必须马上严格换装，不能两套全局 CSS 叠在一起。 */
let previousShellRouteKey = shellRouteKey.value
/** 是否已经有一次**真正的路由**定过档。START_LOCATION（matched 为空）不算，见下面的 watcher。 */
let routeAssetsResolved = false
/** 是否有一次「等 leave 结束再卸旧 CSS」的挂起收敛。 */
let pageAssetsFlushPending = false

function resolveRoutePageAssets(): PageAssets {
  if (licenseRecoveryVisible.value) return PAGE_ASSETS.licenseRecovery
  return (route.meta.assets as PageAssets | undefined) ?? PAGE_ASSETS.shell
}

function flushDeferredPageAssets() {
  if (!pageAssetsFlushPending) return
  pageAssetsFlushPending = false
  applyPageAssets(resolveRoutePageAssets())
}

/** 创作面瞬时换页的「显影闸门」令牌：快速连点换页时只让最后一轮收敛生效。 */
let pageAssetsGateToken = 0

/** 创作面瞬时换页的**兜底**显影闸门：只有「预装没赶上」时才走这里。顺序不能换：先挂 `data-page-assets-pending` 遮住内容，再在**同一个同步块**里换装，中间任何一次绘制都被遮住；解析完（或超时兜底）再摘属性显影。 */
async function swapCreatorPageAssets(nextAssets: PageAssets) {
  const token = ++pageAssetsGateToken
  const root = typeof document !== 'undefined' ? document.documentElement : null
  if (root) {
    // 闸门期间整块路由内容不可见，露出来的是 <html> 的底色。直接用它自己的 #050912 会在「深色户型图 → 浅色编辑器」时闪一下黑；换成目标页自己的 themeColor，这一瞬就像一次干净的换页底色，而不是「页面坏了」。
    root.style.setProperty('--page-swap-bg', nextAssets.themeColor || '#0a0f14')
    root.dataset.pageAssetsPending = '1'
  }
  try {
    applyPageAssets(nextAssets)
    await whenStylesheetsApplied(nextAssets.stylesheets)
  } finally {
    // 兜底也要摘：这个属性一旦留在 <html> 上，整块路由内容就一直是 visibility:hidden，页面等于打不开。令牌不匹配说明后面又发起了一次换装，交给那一次收尾。
    if (token === pageAssetsGateToken && root) {
      delete root.dataset.pageAssetsPending
      root.style.removeProperty('--page-swap-bg')
    }
  }
}

watch(
  () => route.name,
  () => {
    /** 首个路由还没落地（START_LOCATION：matched 为空、meta 为空）时**一律不动样式表**。 */
    if (route.matched.length === 0) return

    const nextAssets = resolveRoutePageAssets()
    const nextShellKey = shellRouteKey.value
    // 首次真正定档不算「壳切换」：目标清单与预装清单一致时应当原样留用（applyStylesheets 已在位就一条 DOM 变更都不产生），不一致时必须**严格**换装 —— 首次渲染没有 leave 事件，靠 after-leave 收敛的旧表会永远留在 <head> 里。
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
      // 守卫里已经预装并解析完（`media="not all"`）：这次换装只是把 media 翻回 all + 摘旧表，同一个同步块完成 —— 新页面第一帧就是完整样式，既不用遮罩也没有空档。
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
  const { useEntitiesStore } = await import('@/modules/entities/model/store/entities.store.ts')
  useEntitiesStore().disconnect()
}

/** 监听认证 / 授权 / 路由变化，联动管理 Socket.IO 连接与 UI 配置加载。login：已登录时不主动断连（避免登录瞬间 connect→disconnect 打断 polling→websocket 升级） */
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
      // watch 回调是 fire-and-forget：这里任何一处 rejection 都不会有调用方接住，会变成 unhandledrejection 被 client-log 当作前端异常上报。统一兜底为 warn，真正的错误提示仍由 api-client / toast 负责。
      try {
        const queryProfile = typeof route.query.profile === 'string' ? route.query.profile : undefined
        await layoutStore.ensureActiveProfileResolved(queryProfile)
        const { useEntitiesStore } = await import('@/modules/entities/model/store/entities.store.ts')
        const entitiesStore = useEntitiesStore()
        // ensure：已在握手/升级中则不拆掉现有 socket（避免二次 connect 打断 websocket）
        entitiesStore.ensureWsConnected()
        if (!layoutStore.isConfigLoaded && !layoutStore.isConfigLoading) {
          await layoutStore.loadConfig({ immediate: true })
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

<style src="@/app/styles/route-transitions.css"></style>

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
