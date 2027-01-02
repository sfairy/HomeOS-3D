/** 主布局壳层：智能管家 / 通知抽屉浮层互斥状态与授权入口开关。 */
import { computed, provide, ref, watch } from 'vue'
import { useAuthStore } from '@/modules/auth/model/store'
import { useNotificationCenter } from '@/modules/dashboard/composables/use-notification-center'
import { NOTIFICATION_CENTER_KEY } from '@/modules/notifications/model/notification-center.context.ts'
import { isLicenseFeatureGranted } from '@/modules/license/model/license'
import type { useChromeStore } from '@/core/state/chrome-store'
import { useEscLayer } from '@/core/ui/use-esc-stack'
import type { Ref } from 'vue'

/**
 * 主布局壳层浮层域：智能管家 / 通知抽屉的互斥开关、授权入口开关与 Esc 层级接入。
 *
 * @param deps.chrome - chrome store（智能管家面板开关状态源）
 * @param deps.navMoreOpen - 顶栏「更多」菜单展开状态（参与主布局 Esc 层级判断）
 */
export function useMainLayoutOverlays(deps: { chrome: ReturnType<typeof useChromeStore>; navMoreOpen: Ref<boolean> }) {
  const { chrome, navMoreOpen } = deps
  const authStore = useAuthStore()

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
  const mainLayoutEscLayerOpen = computed(
    () => showAgentChat.value || showNotificationDrawer.value || navMoreOpen.value,
  )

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

  return {
    showAgentChrome,
    showHomeModeChrome,
    showNotificationChrome,
    showAgentChat,
    showNotificationDrawer,
    notificationUnread,
    openNotificationDrawer,
    closeNotificationDrawer,
    toggleAgentChat,
  }
}
