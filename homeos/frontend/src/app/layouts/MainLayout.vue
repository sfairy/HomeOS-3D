<!-- 横屏大屏主布局外壳。 -->
<script setup>
import { computed, defineAsyncComponent, watch, ref, provide } from 'vue'
import { Bell, Ellipsis, ChevronDown, MessageCircle } from '@lucide/vue'
import { useAuthStore } from '../../modules/auth/model/store'
import { getWidgetComponent, getWidgetProps } from '@/app/widget-registry'
import { useNotificationCenter } from '@/modules/dashboard/composables/use-notification-center'
import { NOTIFICATION_CENTER_KEY } from '@/modules/notifications/model/notification-center.context.ts'
import { useTeleportTargetGuard } from '@/core/ui/shell/use-teleport-target-guard'
import ControlHost from '@/modules/entities/components/ControlHost.vue'
const EarthquakeAlertOverlay = defineAsyncComponent(() => import('@/modules/earthquake/components/AlertOverlay.vue'))
const CencBulletinCard = defineAsyncComponent(() => import('@/modules/earthquake/components/CencBulletinCard.vue'))
const ChatPalette = defineAsyncComponent(() => import('@/modules/agent/components/widgets/ChatPalette.vue'))
const Companion = defineAsyncComponent(() => import('@/modules/agent/components/Companion.vue'))
const HomeModeSwitcher = defineAsyncComponent(() => import('@/modules/home-mode/model/switcher'))
const HaStatusDegradeBanner = defineAsyncComponent(
  () => import('@/modules/entities/components/HaStatusDegradeBanner.vue'),
)
import ScaledViewport from '@/app/layouts/ScaledViewport.vue'
/** 壳层浮层合并为同一动态 chunk，避免多次独立小请求（媒体全屏已挂 App 根） */
const loadShellOverlays = () => import('@/app/layouts/shell-overlays')
const DoorbellAlertModal = defineAsyncComponent(() => import('@/modules/devices/components/DoorbellAlertModal.vue'))
const EarthquakeSetupWizard = defineAsyncComponent(() => loadShellOverlays().then((m) => m.EarthquakeSetupWizard))
const SetupChecklistBanner = defineAsyncComponent(() => loadShellOverlays().then((m) => m.SetupChecklistBanner))
const ColdEntityPerfBanner = defineAsyncComponent(() => loadShellOverlays().then((m) => m.ColdEntityPerfBanner))
const SettingsLockModal = defineAsyncComponent(() => loadShellOverlays().then((m) => m.SettingsLockModal))
const NotificationDrawer = defineAsyncComponent(() => loadShellOverlays().then((m) => m.NotificationDrawer))
import { useMainLayoutChrome } from '@/app/shell/use-main-layout-chrome'
import { useNavMoreDropdown } from '@/app/shell/use-nav-more-dropdown'
import { useDailyAdvisorGreeting } from '@/modules/voice/index'
import { useEntityWsSubscriptionSync } from '@/modules/entities/composables/entity'
import { useEarthquakeBootstrap } from '@/modules/earthquake/model/bootstrap'
import { useDisplayLightBackdropState } from '@/modules/dashboard/model/shell/display-light-backdrop'
import { setDerivedRoutePath } from '@/modules/entities/model/derived'
import { resolvePerfShellClass } from '@/core/perf/adaptive-perf'
import { applyGlassEffectDocument } from '@/core/ui/glass-effect'
import { isNavTabRouteActive } from '@/modules/layout'
import { useEscLayer } from '@/core/ui/use-esc-stack'
import { isLicenseFeatureGranted } from '@/modules/license/model/license'
const Screensaver = defineAsyncComponent(() => import('@/modules/dashboard/components/screensaver/Screensaver.vue'))
// 仪表盘外壳：浮动组件 / 右侧栏 / 页脚。
const FloatingHub = defineAsyncComponent(() => import('@/app/shell/FloatingHub.vue'))
const RightSidebar = defineAsyncComponent(() => import('@/modules/dashboard/components/shell/RightSidebar.vue'))
const DashboardFooter = defineAsyncComponent(() => import('@/modules/dashboard/components/shell/Footer.vue'))
// 设备分组批量弹窗：右栏 quickActions 点击设备组时打开，状态源在 chrome store（isGroupModalOpen / groupModalDomain / groupModalSensors）。与其它壳层浮层合并进 shell-overlays chunk，避免额外小请求。
const DeviceGroupModal = defineAsyncComponent(() => loadShellOverlays().then((m) => m.DeviceGroupModal))
import { SETTINGS_LOCK_VERIFY_KEY } from '@/core/ui/settings-lock-key'

const {
  route,
  layoutStore,
  chrome,
  navFrameStyle,
  siteTitle,
  brandLogoUrl,
  handleTripleClick,
  rawBarItems,
  menuItems,
  dropdownMenuItems,
  navMoreOpen,
  navMoreActive,
  navWrapRef,
  navMeasureRef,
  showWholeHomeOff,
  haControlBlocked,
  onWholeHomeOff,
  isSettingsLocked,
  isSettingsRouteActive,
  onSettingsClick,
  onSettingsLockClose,
  toggleFullscreen,
  statusRail,
  doorbellCameraId,
  doorbellTriggerEntityId,
  doorbellLockEntityId,
  doorbellLabel,
  isSettingsLockOpen,
  onUnlockSuccess,
  agentDocked,
  Settings,
  Maximize2,
  Minimize2,
  Loader2,
  PowerOff,
  isFullscreen,
} = useMainLayoutChrome()

const authStore = useAuthStore()
// 设置锁 PIN 校验注入 LockModal（core/ui 不得反向依赖 layout store，由壳层绑定）
provide(SETTINGS_LOCK_VERIFY_KEY, (pin) => layoutStore.unlockSettings(pin))
// 三类全屏/抽屉浮层互斥开关：同一时刻只能打开一个，打开新面板时主动关闭其余两个
const showNotificationDrawer = ref(false)
const notificationCenterState = useNotificationCenter()
// 注入通知中心上下文，供 NotificationDrawer 与下游组件通过 inject 消费
provide(NOTIFICATION_CENTER_KEY, notificationCenterState)

/** 壳层入口：未授权模块收起入口（后端仍是权威 403）。明细未加载时 fail-closed，避免闪现。 */
const showAgentChrome = computed(() => authStore.isAuthenticated && isLicenseFeatureGranted('module.agent'))
const showHomeModeChrome = computed(() => isLicenseFeatureGranted('module.home_mode'))
const showNotificationChrome = computed(
  () => authStore.isAuthenticated && isLicenseFeatureGranted('module.notifications'),
)

// 智能管家弹层开关提升到 chrome store：与仪表板入口共享同一状态源（首页卡片 / 悬浮按钮 / 顶栏按钮互通）
const showAgentChat = computed({
  get: () => chrome.isAgentChatOpen,
  set: (v) => (v ? chrome.openAgentChat() : chrome.closeAgentChat()),
})

const notificationUnread = computed(() => notificationCenterState?.totalUnreadCount?.value ?? 0)

// 授权收回时关掉已打开的壳层浮层，避免无入口却仍挂着面板。
watch(showAgentChrome, (ok) => {
  if (!ok) showAgentChat.value = false
})
watch(showNotificationChrome, (ok) => {
  if (!ok) closeNotificationDrawer()
})
// 从通知中心「让管家处理」直接进对话：抽屉让位，保持浮层互斥
watch(showAgentChat, (open) => {
  if (open && showNotificationDrawer.value) showNotificationDrawer.value = false
})

/** 打开通知抽屉：关闭智能管家，确保浮层互斥 */
function openNotificationDrawer() {
  showAgentChat.value = false
  showNotificationDrawer.value = true
}

function closeNotificationDrawer() {
  showNotificationDrawer.value = false
}

/** 切换智能管家面板：关闭通知，确保浮层互斥 */
function toggleAgentChat() {
  showNotificationDrawer.value = false
  showAgentChat.value = !showAgentChat.value
}

/** 主布局自身浮层（智能管家面板 / 通知抽屉 / “更多”菜单）是否有任一层在场上。任一在场上时主布局才参与 Esc 层级栈，否则不占层。 */
const mainLayoutEscLayerOpen = computed(() => showAgentChat.value || showNotificationDrawer.value || navMoreOpen.value)

/** 主布局浮层的 Esc 处理：只关自己这三层里最上面那一个。这三层由主布局统一持有状态（子组件只 emit），所以合并成一层入栈；主布局 setup 早于子组件，压栈位置天然在更晚打开的浮层之下，优先级正确。 */
function onEscLayer() {
  if (showAgentChat.value) {
    showAgentChat.value = false
    return
  }
  if (showNotificationDrawer.value) {
    closeNotificationDrawer()
    return
  }
  navMoreOpen.value = false
}

useEscLayer(mainLayoutEscLayerOpen, onEscLayer)

const {
  navMoreAnchorRef,
  navMoreMenuRef,
  navMoreMenuStyle,
  navMoreTeleportTo,
  shellTeleportPending,
  onNavMoreKeydown,
} = useNavMoreDropdown({ navMoreOpen, dropdownMenuItems })

// 路由切换时清理所有全屏浮层与残留遮罩
watch(
  () => route.path,
  () => {
    closeNotificationDrawer()
    showAgentChat.value = false
  },
)

// 校验 teleport-target 容器是否被外部代码误清空，必要时重建（防御性 HA 集成处理）
useTeleportTargetGuard()

// 性能档位固定为华丽模式，附加到 app-shell 的 class 始终为 perf-high
const perfShellClass = computed(() => resolvePerfShellClass())

/** 开关灯背景图（复刻原 homeos `DashboardView` 的 `absolute inset-0` 背景层）：只在总览首页（`dashboard`）启用。不能用 `position: fixed`：那会铺满整个浏览器页面，在缩放留白处溢出到布局区域之外。 */
const showLightBackdrop = computed(() => route.name === 'dashboard')
const lightBackdrop = useDisplayLightBackdropState()
const lightBackdropStyle = computed(() =>
  showLightBackdrop.value ? { backgroundImage: `url('${lightBackdrop.value.url}')` } : {},
)

// 实体 WebSocket 订阅同步：根据当前可见实体范围订阅 HA 实体状态推送
useEntityWsSubscriptionSync()
// 地震功能引导向导：首次使用或缺少地震传感器时弹出引导
const { showSetupWizard } = useEarthquakeBootstrap()
// 将当前路由同步给派生路由工具，供实体详情等派生页面回退使用
watch(
  () => route.path,
  (path) => setDerivedRoutePath(path),
  { immediate: true },
)
// 逐路由 / 逐面板的宽度档位判断统一走 `useCanvasMetrics()`（见 use-main-layout-nav-menu.ts）；不要往 <html> 写 data-viewport-tier 之类的档位属性：全仓没有选择器消费它，等于每个 resize 白跑一次 DOM 写入。需要「按画布宽度分支」时：CSS 用 @container hos-canvas，JS 用 useCanvasMetrics()。

// 每日顾问问候：必须等 isConfigLoaded，否则读到的是前端默认值（dailyAdvisorSpeak=false 永不触发）。
const { maybeGreet: maybeDailyGreet } = useDailyAdvisorGreeting()
watch(
  () => layoutStore.isConfigLoaded,
  (loaded) => loaded && maybeDailyGreet(),
  { immediate: true },
)

// 玻璃拟态开关随配置变化：性能档位固定为华丽模式，不再跟随性能模式降级
watch(
  () => layoutStore.layoutConfig.glassEffect,
  () => applyGlassEffectDocument(layoutStore.layoutConfig.glassEffect),
  { immediate: true },
)
</script>

<template>
  <div>
    <!-- 无障碍跳转链接：键盘用户跳过顶栏直达主内容 -->
    <a href="#main-content" class="skip-link">{{ '跳到主内容' }}</a>
    <ScaledViewport
      notification-placement="below-topbar"
      :frame-style="navFrameStyle"
      :shell-class="[perfShellClass, { 'app-shell--light-backdrop': showLightBackdrop }]"
    >
      <!-- 开关灯背景图层（原 homeos DashboardView 效果）：定位基准是 `.app-shell__content`，即「导航 + 户型图 + 侧边栏 + 底部信息栏」这一页面布局区域；3D 场景与各区域叠于其上。必须是 ScaledViewport 默认插槽的第一个子节点，才能随缩放壳层一起等比缩放。 -->
      <div
        v-if="showLightBackdrop"
        class="homeos-light-backdrop homeos-light-backdrop--layout"
        :style="lightBackdropStyle"
        aria-hidden="true"
      />
      <!-- 三连击刷新是隐藏调试入口：只挂在品牌 logo 上，避免点 Tab/操作按钮时误触 -->
      <header class="tab-bar" role="banner" :style="navFrameStyle">
        <div class="tab-bar__brand">
          <div class="logo-wrapper" @click="handleTripleClick">
            <img :src="brandLogoUrl" class="logo-img" :alt="'标志'" />
          </div>
          <div class="tab-bar__brand-text">
            <span class="tab-bar__title">{{ siteTitle }}</span>
          </div>
        </div>
        <HomeModeSwitcher
          v-if="showHomeModeChrome"
          class="tab-bar__mode-switcher"
          :control-blocked="haControlBlocked"
        />
        <div
          ref="navWrapRef"
          class="tab-bar__nav-wrap"
          :class="{ 'tab-bar__nav-wrap--menu-open': navMoreOpen }"
        >
          <nav class="tab-bar__tabs" role="navigation" :aria-label="'主导航'">
            <router-link
              v-for="item in menuItems"
              :key="item.id"
              :to="item.path"
              custom
              v-slot="{ navigate, href }"
            >
              <a
                :href="href"
                class="tab-bar__tab"
                :class="{ 'tab-bar__tab--active': isNavTabRouteActive(item.path, route.path) }"
                :style="{
                  '--tab-accent': item.accent,
                  '--tab-icon-accent': item.accent,
                }"
                :aria-label="item.label"
                :aria-current="isNavTabRouteActive(item.path, route.path) ? 'page' : undefined"
                :title="item.label"
                @click="navigate"
              >
                <span class="tab-bar__tab-icon">
                  <component :is="item.icon" class="tab-bar__tab-svg" />
                </span>
                <span class="tab-bar__tab-label">{{ item.label }}</span>
              </a>
            </router-link>
            <div
              v-if="dropdownMenuItems.length"
              ref="navMoreAnchorRef"
              class="tab-bar__more-wrap"
              :class="{ 'tab-bar__more-wrap--open': navMoreOpen }"
            >
              <button
                type="button"
                class="tab-bar__tab tab-bar__tab--more"
                :class="{ 'tab-bar__tab--active': navMoreActive || navMoreOpen }"
                :style="{ '--tab-accent': 'var(--wk-muted, #8794a1)', '--tab-icon-accent': 'var(--wk-muted, #8794a1)' }"
                :aria-label="'更多导航'"
                :aria-expanded="navMoreOpen"
                aria-haspopup="menu"
                aria-controls="nav-more-menu"
                @click.stop="navMoreOpen = !navMoreOpen"
              >
                <span class="tab-bar__tab-icon">
                  <Ellipsis class="tab-bar__tab-svg" />
                </span>
                <span class="tab-bar__tab-label">{{ '更多' }}</span>
                <ChevronDown class="tab-bar__more-chevron" aria-hidden="true" />
              </button>
            </div>
          </nav>
          <!-- 隐藏测量行：与真实 Tab 同容器/同字号，按实际宽度决定多少项留在顶栏 -->
          <div
            ref="navMeasureRef"
            class="tab-bar__tabs tab-bar__measure"
            aria-hidden="true"
          >
            <span
              v-for="item in rawBarItems"
              :key="`measure-${item.id}`"
              data-nav-measure-item
              class="tab-bar__tab tab-bar__tab--measure"
            >
              <span class="tab-bar__tab-icon">
                <component :is="item.icon" class="tab-bar__tab-svg" />
              </span>
              <span class="tab-bar__tab-label">{{ item.label }}</span>
            </span>
            <span data-nav-measure-more class="tab-bar__tab tab-bar__tab--more tab-bar__tab--measure">
              <span class="tab-bar__tab-icon">
                <Ellipsis class="tab-bar__tab-svg" />
              </span>
              <span class="tab-bar__tab-label">{{ '更多' }}</span>
              <ChevronDown class="tab-bar__more-chevron" aria-hidden="true" />
            </span>
          </div>
        </div>
        <Teleport
          v-if="navMoreOpen"
          :to="navMoreTeleportTo"
          :disabled="shellTeleportPending"
        >
          <div class="tab-bar__more-portal">
            <div class="tab-bar__more-backdrop" aria-hidden="true" @click="navMoreOpen = false" />
            <div
              id="nav-more-menu"
              ref="navMoreMenuRef"
              class="tab-bar__more-menu"
              role="menu"
              :aria-label="'更多导航'"
              :style="navMoreMenuStyle"
              @click.stop
              @keydown="onNavMoreKeydown"
            >
              <router-link
                v-for="item in dropdownMenuItems"
                :key="item.id"
                :to="item.path"
                custom
                v-slot="{ navigate, href }"
              >
                <a
                  :href="href"
                  role="menuitem"
                  class="tab-bar__more-item"
                  :class="{
                    'tab-bar__more-item--active': isNavTabRouteActive(item.path, route.path),
                  }"
                  :style="{ '--tab-accent': item.accent, '--tab-icon-accent': item.accent }"
                  :aria-current="isNavTabRouteActive(item.path, route.path) ? 'page' : undefined"
                  @click="
                    () => {
                      navigate()
                      navMoreOpen = false
                    }
                  "
                >
                  <span class="tab-bar__more-item-icon">
                    <component :is="item.icon" class="tab-bar__tab-svg" />
                  </span>
                  <span>{{ item.label }}</span>
                </a>
              </router-link>
            </div>
          </div>
        </Teleport>
        <div class="tab-bar__actions">
          <button
            v-if="showAgentChrome"
            type="button"
            class="icon-btn"
            :class="{ 'icon-btn--active': showAgentChat }"
            :title="'智能管家'"
            :aria-label="'智能管家'"
            :aria-expanded="showAgentChat"
            @click="toggleAgentChat"
          >
            <MessageCircle class="w-4 h-4" />
          </button>
          <div v-if="showNotificationChrome" class="notify-anchor">
            <button
              type="button"
              class="icon-btn icon-btn--notify icon-btn--keep"
              :class="{ 'icon-btn--active': showNotificationDrawer }"
              :title="
                notificationUnread > 0 ? `通知中心（${notificationUnread} 条未读）` : '通知中心'
              "
              :aria-label="
                notificationUnread > 0 ? `通知中心，${notificationUnread} 条未读` : '通知中心'
              "
              :aria-expanded="showNotificationDrawer"
              aria-controls="global-notification-panel"
              @click.stop="openNotificationDrawer"
            >
              <Bell class="w-4 h-4" />
              <span v-if="notificationUnread > 0" class="notify-badge" aria-hidden="true">
                {{ notificationUnread > 99 ? '99+' : notificationUnread }}
              </span>
            </button>
          </div>
          <button
            v-if="showWholeHomeOff"
            type="button"
            class="icon-btn icon-btn--keep"
            :disabled="haControlBlocked"
            :title="haControlBlocked ? 'HA 未就绪，暂不可全屋关闭' : '全屋关闭'"
            :aria-label="haControlBlocked ? 'HA 未就绪，暂不可全屋关闭' : '全屋关闭'"
            @click="onWholeHomeOff"
          >
            <PowerOff class="w-4 h-4" />
          </button>
          <button
            v-if="isSettingsLocked"
            type="button"
            class="icon-btn icon-btn--keep"
            :title="'设置（已锁定）'"
            :aria-label="'设置（已锁定）'"
            @click="onSettingsClick"
          >
            <Settings class="w-4 h-4" />
          </button>
          <router-link
            v-else
            to="/settings"
            custom
            v-slot="{ navigate, href }"
          >
            <a
              :href="href"
              class="icon-btn icon-btn--keep"
              :aria-current="isSettingsRouteActive ? 'page' : undefined"
              :title="'设置'"
              :aria-label="'设置'"
              @click="navigate"
            >
              <Settings class="w-4 h-4" />
            </a>
          </router-link>
          <button
            type="button"
            @click="toggleFullscreen"
            class="icon-btn"
            :title="isFullscreen ? '退出全屏' : '全屏'"
            :aria-label="isFullscreen ? '退出全屏' : '全屏'"
            :aria-pressed="isFullscreen"
          >
            <Minimize2 v-if="isFullscreen" class="w-4 h-4" />
            <Maximize2 v-else class="w-4 h-4" />
          </button>
        </div>
      </header>

      <SetupChecklistBanner />
      <ColdEntityPerfBanner />
      <div
        v-if="statusRail"
        class="ha-status-bar"
        :class="{
          'ha-status-bar--danger': statusRail.severity === 'danger',
          'ha-status-bar--info': statusRail.severity === 'info',
        }"
        role="status"
      >
        <Loader2 class="w-4 h-4 shrink-0 animate-spin" />
        <span class="ha-status-bar__text">{{ statusRail.text }}</span>
      </div>

      <!-- HA 断连 / 重连 / 实体过期 / 丢弃指令统一走 HaStatusDegradeBanner。右上紧凑 toast；横幅可见时锚点预留高度，避免盖住内容（LAY-05）。 -->
      <div class="main-layout__ha-anchor">
        <HaStatusDegradeBanner class="main-layout__ha-banner" title="实时状态" />
      </div>

      <!-- 内容行：仪表盘路由下与右侧栏并排，其余路由只渲染内容区，不改变原有几何。 -->
      <div
        class="dashboard-shell"
        :class="{ 'dashboard-shell--dashboard': route.name === 'dashboard' }"
      >
        <main id="main-content" class="main-content" tabindex="-1">
          <router-view v-slot="{ Component, route: childRoute }">
            <!-- keep-alive 缓存最多 8 个路由组件实例。 -->
            <keep-alive :max="8">
              <component
                :is="Component"
                v-if="Component"
                :key="(childRoute.name || '') + '|' + childRoute.path"
              />
            </keep-alive>
          </router-view>

          <!-- 浮动控制中心：锚定在内容区。部件按 xPct/yPct 相对内容区定位；若挂到外壳层，坐标基准会变成整屏，yPct:100 的部件（如全屋安防）就会正好压到底部页脚上。 -->
          <FloatingHub v-if="route.name === 'dashboard'" class="shell-floating-hub" />
        </main>

        <!-- 右侧栏（信息面板，时钟/天气/快捷操作）：仅仪表盘路由显示，位于内容行末尾。智能管家打开时用面板替换栏内部件（参考实现同形态），因此走 agent 插槽。 -->
        <RightSidebar
          v-if="route.name === 'dashboard'"
          class="shell-right-sidebar"
          :panel-position="layoutStore.layoutConfig.panelPosition || 'right'"
          :agent-open="showAgentChat && agentDocked"
          :resolve-widget-component="getWidgetComponent"
          :resolve-widget-props="getWidgetProps"
          @open-group="chrome.openGroupModal"
        >
          <template #agent>
            <ChatPalette
              v-if="agentDocked"
              :open="showAgentChat"
              docked
              @close="showAgentChat = false"
            />
          </template>
        </RightSidebar>
      </div>

      <!-- 仪表盘外壳（仅仪表盘路由显示）：底部能耗页脚，横跨内容区 + 右栏下方。 -->
      <DashboardFooter v-if="route.name === 'dashboard'" class="shell-footer" />

      <!-- teleport-target：所有需要脱离正常文档流的全屏浮层/弹窗挂载容器 -->
      <div class="teleport-target">
        <!-- 确认 / 输入 / 媒体全屏已提升到 App.vue 根（编辑器 / 展示页 / more-info 也要用） -->
        <DoorbellAlertModal
          :is-open="chrome.isDoorbellModalOpen"
          :camera-id="doorbellCameraId"
          :trigger-id="doorbellTriggerEntityId"
          :lock-entity-id="doorbellLockEntityId"
          :label="doorbellLabel"
          @close="chrome.closeDoorbellModal()"
        />
        <EarthquakeAlertOverlay />
        <CencBulletinCard />
        <!-- 地震功能配置向导（首次启用引导） -->
        <EarthquakeSetupWizard v-model="showSetupWizard" />
        <SettingsLockModal
          :is-open="isSettingsLockOpen"
          @close="onSettingsLockClose"
          @success="onUnlockSuccess"
        />
        <!-- 实体快捷控制浮层宿主（灯/开关/空调等设备弹窗） -->
        <ControlHost
          :entity-id="chrome.entityControlEntityId"
          :open="chrome.isEntityControlOpen"
          @close="chrome.closeEntityControl()"
        />
        <Screensaver />
        <!-- AI 悬浮伴侣：贴在画面任意位置的小管家入口（点开对话 / 长按说话）。放在对话面板与抽屉之前，让它们天然盖过它。 -->
        <Companion v-if="showAgentChrome" />
        <!-- 智能管家对话面板：仪表盘且整页缩放未触底时停靠进右侧信息栏（见上面 RightSidebar 的 agent 插槽）；其它情况（非仪表盘 / 窄窗缩放触底）仍以整屏浮层挂在 teleport-target。 -->
        <ChatPalette
          v-if="showAgentChrome && !agentDocked"
          :open="showAgentChat"
          @close="showAgentChat = false"
        />
        <!-- 通知抽屉（认证 + module.notifications） -->
        <NotificationDrawer
          v-if="showNotificationChrome"
          :is-open="showNotificationDrawer"
          @close="closeNotificationDrawer"
        />
        <!-- 设备分组批量控制弹窗（右栏 / 部件卡片点击设备组时打开） -->
        <DeviceGroupModal
          :is-open="chrome.isGroupModalOpen"
          :domain="chrome.groupModalDomain"
          :stats-sensors="chrome.groupModalSensors"
          @close="chrome.closeGroupModal()"
        />
      </div>
    </ScaledViewport>
  </div>
</template>

<style scoped src="@/app/styles/layouts-main-layout.css"></style>
<!-- 非 scoped：覆盖子组件 HomeModeSwitcher 芯片，仅限 .tab-bar -->
<style src="@/app/styles/layouts-tab-bar-mode-switcher.css"></style>
