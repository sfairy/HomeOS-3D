/** 主布局壳层：聚合导航、HA 全屋控制、设置锁、天气配色与全屏切换。 */
import { readLocalStorage, writeLocalStorage } from '@/core/base/local-storage'
import { computed, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Loader2, Maximize2, Minimize2, PowerOff, Settings } from '@lucide/vue'
import { useAuthStore } from '../../modules/auth/model/store'
import { useEntitiesStore } from '@/modules/entities/model/store/entities.store.ts'
import { useChromeStore } from '../../core/state/chrome-store'
import { useHaConnectionStore } from '../../modules/home-assistant/model/ha/connection.store.ts'
import { useLayoutStore } from '@/modules/layout/layout.store.ts'
import { turnOffWholeHome, useSystemDiagnostics } from '@/modules/system/model/system-status'
import {
  buildWholeHomeOffConfirmText,
  canUseWholeHomeOff,
  getWholeHomeOffConfig,
} from '@/modules/home-mode/model/whole-home-off'
import { logger } from '@/core/base/logger'
import { SETTINGS_ROUTES } from '@/core/registry/settings-route'
import { DEFAULT_BRAND_LOGO_URL, isNavTabRouteActive } from '@/modules/layout'
import { hapticAlert } from '@/core/ui/haptics'
import { readSettingsLockStatus } from '@/core/state/settings-lock'
import { useMainLayoutDoorbell } from './use-main-layout-doorbell'
import { useMainLayoutNavMenu } from './use-main-layout-nav-menu'
import { useMainLayoutWeatherNav } from './use-main-layout-weather'

/** 主布局壳层：聚合导航、HA 状态、设置锁、全屋关闭等子 composable。 */
export function useMainLayoutChrome() {
  const router = useRouter()
  const route = useRoute()
  const authStore = useAuthStore()
  const entitiesStore = useEntitiesStore()
  const layoutStore = useLayoutStore()
  const haConnectionStore = useHaConnectionStore()
  const chrome = useChromeStore()

  // 导航菜单子 composable（含真实宽度溢出收纳）
  const { rawBarItems, menuItems, dropdownMenuItems, navMoreOpen, navMoreActive, navWrapRef, navMeasureRef } =
    useMainLayoutNavMenu({ layoutStore, route })

  // 门铃子 composable
  const { doorbellCameraId, doorbellTriggerEntityId, doorbellLockEntityId, doorbellLabel } = useMainLayoutDoorbell({
    layoutStore,
    chrome,
    entitiesStore,
  })

  // 天气导航 / 全屏子 composable
  const { toggleFullscreen, isFullscreen, navFrameStyle } = useMainLayoutWeatherNav({
    layoutStore,
    entitiesStore,
    chrome,
  })

  /** 站点标题（取自布局配置，兜底 'HomeOS'） */
  const siteTitle = computed(() => layoutStore.layoutConfig.siteTitle || 'HomeOS')
  /** 品牌 Logo URL（默认值） */
  const brandLogoUrl = DEFAULT_BRAND_LOGO_URL
  watch(
    siteTitle,
    (title) => {
      document.title = `${title}-HomeOS智能家居控制系统`
    },
    { immediate: true },
  )

  /** 设置锁弹窗是否打开 */
  const isSettingsLockOpen = ref(false)

  /**
   * 启动时对齐设置锁状态（服务端权威）。
   *
   * 必须做这一步：「点设置 → 弹 PIN 面板」这条路**不经过路由守卫**（点击在首页发生），
   * 只认布局里那个可以被改写的 `settingsLock.enabled`。不对齐的话，布局副本说「没锁」
   * 时点击会直接跳进设置页，然后被守卫弹回首页 —— 弹窗永远不出现，用户只能看到一句
   * 莫名其妙的提示，没有任何解锁入口。
   *
   * 只写内存与布局副本（不置 dirty）：服务端就是真相，没有"待保存的改动"。
   */
  void readSettingsLockStatus()
    .then((status) => {
      if (!status) return
      // 服务端状态回填到布局副本不算用户编辑：不抑制 dirty 会让每次启动都误记成未保存修改，
      // 刷新时被 beforeunload 写成草稿，下次进入又弹「恢复未保存的布局修改」。
      layoutStore.runWithoutDirtyTracking(() => {
        if (!layoutStore.layoutConfig.settingsLock) layoutStore.layoutConfig.settingsLock = { enabled: status.enabled }
        else layoutStore.layoutConfig.settingsLock.enabled = status.enabled
      })
      if (status.enabled && status.unlocked) chrome.isSettingsUnlocked = true
    })
    .catch(() => undefined)

  /** 待跳转路径（设置锁验证通过后跳转） */
  const pendingRedirectPath = ref<string | null>(null)
  let clickCount = 0
  let clickTimer: ReturnType<typeof setTimeout> | null = null

  /** 三击 logo 触发页面刷新（隐藏的调试入口；只在品牌 logo 上触发） */
  function handleTripleClick() {
    clickCount++
    if (clickCount >= 3) window.location.reload()
    if (clickTimer) clearTimeout(clickTimer)
    clickTimer = setTimeout(() => {
      clickCount = 0
    }, 600)
  }
  onUnmounted(() => {
    if (clickTimer) clearTimeout(clickTimer)
  })

  /** HA WebSocket 是否已连接 */
  const isConnected = computed(() => entitiesStore.connected)
  /** HA 是否正在重连 */
  const isReconnecting = computed(() => entitiesStore.reconnecting)
  /** 实体数据是否已过期 */
  const isEntitiesStale = computed(() => entitiesStore.entitiesStale)
  /** 是否已配置 HA（连接记录存在且保存过令牌） */
  const hasHAConfigured = computed(() => haConnectionStore.configured && haConnectionStore.hasToken)
  /** HA 断线 / 陈旧 / 重连中：禁止危险批量控制，并提示模式切换入口 */
  const haControlBlocked = computed(
    () => hasHAConfigured.value && (!isConnected.value || isEntitiesStale.value || isReconnecting.value),
  )
  /** 是否展示全屋关闭按钮（已登录且功能启用；禁用态由 haControlBlocked 控制） */
  const showWholeHomeOff = computed(() => authStore.isAuthenticated && canUseWholeHomeOff(layoutStore.layoutConfig))

  /** 全屋关闭：确认后批量关闭全部设备，并通知成功/部分失败/失败 */
  async function onWholeHomeOff() {
    if (haControlBlocked.value) {
      chrome.notify('Home Assistant 未就绪，暂不可全屋关闭', 'warning')
      return
    }
    const cfg = getWholeHomeOffConfig(layoutStore.layoutConfig)
    const confirmMsg = buildWholeHomeOffConfirmText(cfg)
    const ok = await chrome.confirm(confirmMsg, '全屋关闭', {
      type: 'danger',
      confirmText: '全屋关闭',
    })
    if (!ok) return
    try {
      const { total, ok: okCount, failed } = await turnOffWholeHome()
      // 高危操作触感反馈：确认后已实际下发批量关闭
      hapticAlert()
      if (failed) {
        chrome.notify('部分设备关闭失败（{failed}）'.replace('{failed}', String(failed)), 'warning')
      } else {
        chrome.notify(
          '全屋关闭完成（{ok}/{total}）'.replace('{ok}', String(okCount)).replace('{total}', String(total)),
          'success',
        )
      }
    } catch (e) {
      chrome.notify((e as { message?: string })?.message || '失败', 'error')
    }
  }

  /** 是否显示实体加载进度（entityLoadPhase 未就绪时） */
  const showEntityLoadProgress = computed(() => entitiesStore.entityLoadPhase !== 'ready')

  /**
   * 智能管家面板是否「贴栏停靠」：仪表盘（信息栏在场）时停靠。
   *
   * 不需要「整页缩放触底」的例外：缩放策略是「始终完整显示」（画布恒在视口内，
   * 见 useScaling 的 computeViewportLayout），信息栏永远可见，停靠不会把面板推到
   * 需要横向滚动才可见的位置。
   */
  const agentDocked = computed(() => route.name === 'dashboard')

  /** localStorage 中记录上次见过的应用版本的 key */
  const LAST_SEEN_VERSION_KEY = 'homeos_last_seen_app_version'
  const { loadHealth } = useSystemDiagnostics()

  /**
   * 升级备份提醒：应用版本变化时提示导出备份。
   * 首次记录版本，后续版本变化时弹出确认框引导前往备份页面。
   */
  async function checkUpgradeBackupReminder() {
    try {
      const data = (await loadHealth()) as { version?: string } | null
      const v = data?.version
      if (!v || v === 'unknown') return
      const last = readLocalStorage(LAST_SEEN_VERSION_KEY)
      if (!last) {
        // 首次记录版本，不弹提醒
        writeLocalStorage(LAST_SEEN_VERSION_KEY, v)
        return
      }
      if (last === v) return
      // 版本变化：提示备份
      const go = await chrome.confirm(
        `检测到 HomeOS 已升级至 ${v}（上次 ${last}）。建议在继续操作前到「设置 → 方案与备份 → 备份」生成全量备份（含数据库）。`,
        '升级后请先备份',
        { confirmText: '前往备份', cancelText: '稍后', type: 'warning' },
      )
      writeLocalStorage(LAST_SEEN_VERSION_KEY, v)
      if (go) router.push(SETTINGS_ROUTES.profiles('backup'))
    } catch (e) {
      logger.debug('升级备份提醒已跳过', e)
    }
  }

  // 用户就绪后检查升级备份提醒
  watch(
    () => authStore.isAuthenticated,
    (ready) => {
      if (ready) void checkUpgradeBackupReminder()
    },
    { immediate: true },
  )

  /** 设置是否锁定（配置启用锁且未解锁时为 true） */
  const isSettingsLocked = computed(() => layoutStore.layoutConfig.settingsLock?.enabled && !chrome.isSettingsUnlocked)

  /** 设置点击：锁定时阻止跳转并打开设置锁弹窗 */
  function onSettingsClick(e: Event) {
    if (isSettingsLocked.value) {
      e.preventDefault()
      pendingRedirectPath.value = '/settings'
      isSettingsLockOpen.value = true
    }
  }

  /** 设置锁弹窗关闭：取消待跳转路径，避免残留到下次解锁 */
  function onSettingsLockClose() {
    isSettingsLockOpen.value = false
    pendingRedirectPath.value = null
  }

  /** 设置锁解锁成功：跳转到待跳转路径 */
  function onUnlockSuccess() {
    if (pendingRedirectPath.value) {
      const path = pendingRedirectPath.value
      pendingRedirectPath.value = null
      router.push(path)
    }
  }

  /** 配置解锁处理：当前在 /settings 且仍锁定时跳回首页 */
  function handleConfigUnlock() {
    if (route.path === '/settings' && isSettingsLocked.value) router.push('/')
  }

  // 路由变化时检查是否需要跳回首页（设置锁定状态）
  watch([() => route.path, isSettingsLocked], () => {
    handleConfigUnlock()
  })
  /** 主壳状态轨：仅实体加载进度（HA 降级态改由 HaStatusDegradeBanner 承载，避免双横幅） */
  const statusRail = computed(() => {
    if (showEntityLoadProgress.value) {
      return {
        kind: 'load' as const,
        text:
          entitiesStore.entityLoadPhase === 'hydrating'
            ? `正在加载实体 ${entitiesStore.entityLoadProgress}%`
            : `正在构建索引 ${entitiesStore.entityLoadProgress}%`,
        severity: 'info' as const,
        showRetry: false,
      }
    }
    return null
  })

  // 顶栏设置入口当前是否处于活跃路由（模板直接调用）
  const isSettingsRouteActive = computed(() => isNavTabRouteActive('/settings', route.path))

  return {
    route,
    layoutStore,
    chrome,
    siteTitle,
    brandLogoUrl,
    showWholeHomeOff,
    haControlBlocked,
    onWholeHomeOff,
    isSettingsLockOpen,
    handleTripleClick,
    rawBarItems,
    menuItems,
    dropdownMenuItems,
    navMoreOpen,
    navMoreActive,
    navWrapRef,
    navMeasureRef,
    statusRail,
    agentDocked,
    doorbellCameraId,
    doorbellTriggerEntityId,
    doorbellLockEntityId,
    doorbellLabel,
    isSettingsLocked,
    isSettingsRouteActive,
    toggleFullscreen,
    isFullscreen,
    navFrameStyle,
    onSettingsClick,
    onSettingsLockClose,
    onUnlockSuccess,
    // 暴露 lucide 图标组件供模板使用
    Settings,
    Maximize2,
    Minimize2,
    Loader2,
    PowerOff,
  }
}
