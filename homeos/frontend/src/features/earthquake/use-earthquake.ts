/**
 * 本文件由 2 个同特征族模块合并而成（判据见 STRUCTURE-DECISIONS.md §7.3，簇清单见 §8.2）。
 *
 * 合并依据：这些文件的**调用方集合完全相同**，且文件名共享同一特征前缀，
 * 属于同一职责的多个切面，而不是「主题相近」。原文件：
 *   - use-earthquake-bootstrap.ts
 *   - use-earthquake-status-query.ts
 */
import { useHaConnectionStore } from '../../domain/ha-connection-store'
import { fetchEarthquakeLatest, fetchEarthquakeStatus, type EarthquakeStatusPayload } from '@/domain/api/earthquake'
import { useEarthquakeStore } from '@/domain/earthquake/earthquake.store'
import { isEarthquakeAlertEnabled } from '@/domain/earthquake/layout'
import { useLayoutStore } from '@/domain/layout/store/layout.store'
import { readLocalStorageFlag, removeLocalStorage } from '@/kernel/core/local-storage'
import { logger } from '@/kernel/core/logger'
import { useApiQuery } from '@/kernel/http/use-api-query'
import { onMounted, onUnmounted, ref, watch } from 'vue'

/* ===== 以下来自 use-earthquake-bootstrap.ts ===== */
/** 地震预警应用启动引导模块 */

/**
 * 地震预警应用启动引导模块
 * - 应用启动时从后端恢复最近一次地震预警状态（若仍处于活动期）；
 * - 检测 EEW（地震预警）配置缺失情况，必要时延迟弹出 EEW 配置向导。
 */

/** localStorage 中标记"已完成后端 EEW 配置向导"的 key */
const WIZARD_DONE_KEY = 'eew_wizard_completed'

/**
 * 判断是否应当提示用户进入 EEW 配置向导。
 *
 * 判定逻辑（任一成立即提示）：
 *  1. localStorage 未标记已完成向导；
 *  2. HOME ASSISTANT 连接未配置（无连接记录或未保存令牌）；
 *  3. 地震配置中缺少经纬度坐标。
 *
 * 若用户已在配置中填写了经纬度且启用地震预警，则跳过提示。
 *
 * @param layoutStore UI 状态存储实例
 * @param haConfigured 是否已保存 HA 连接（单源：stores/ha-connection.store.ts）
 * @returns true 表示应当弹出向导
 */
function shouldPromptWizard(layoutStore: ReturnType<typeof useLayoutStore>, haConfigured: boolean): boolean {
  if (readLocalStorageFlag(WIZARD_DONE_KEY)) return false
  const cfg = layoutStore.layoutConfig?.earthquakeConfig
  if (cfg?.enabled && cfg.latitude && cfg.longitude) return false
  const noCoords = !cfg?.latitude || !cfg?.longitude
  return !haConfigured || noCoords
}

/**
 * 重新打开 EEW 配置向导。
 * 通过清除 localStorage 中的"已完成"标记，使下次启动时重新触发提示。
 * 副作用：会修改 localStorage。
 */
export function reopenEarthquakeWizard() {
  removeLocalStorage(WIZARD_DONE_KEY)
}

/**
 * 地震预警应用启动引导 composable。
 *
 * 在组件挂载时：
 *  1. 监听 window 的 'homeos:eew-wizard-open' 事件（外部触发打开向导）；
 *  2. 拉取后端最新地震预警，若仍处于活动期且用户未 dismissal，则触发预警；
 *  3. 监听 UI 配置加载完成，按需延迟 1.2 秒弹出 EEW 配置向导。
 *
 * 在组件卸载时清理事件监听与定时器。
 *
 * @returns showSetupWizard：是否显示 EEW 配置向导的响应式引用
 */
export function useEarthquakeBootstrap() {
  const showSetupWizard = ref(false)
  let wizardTimer: ReturnType<typeof setTimeout> | null = null
  let stopConfigWatch: (() => void) | null = null

  /** 'homeos:eew-wizard-open' 事件回调：打开向导 */
  function onWizardOpen() {
    showSetupWizard.value = true
  }

  /** 清理延迟打开向导的定时器 */
  function clearWizardTimer() {
    if (wizardTimer) {
      clearTimeout(wizardTimer)
      wizardTimer = null
    }
  }

  /**
   * 在配置加载完成后，按需延迟 1.2 秒弹出 EEW 配置向导。
   * 延迟是为了避免首屏初始化期间弹窗抢夺焦点。
   * @param layoutStore UI 状态存储实例
   */
  function scheduleWizardIfNeeded(layoutStore: ReturnType<typeof useLayoutStore>, haConfigured: boolean) {
    clearWizardTimer()
    if (!layoutStore.isConfigLoaded) return
    if (!shouldPromptWizard(layoutStore, haConfigured)) return
    wizardTimer = setTimeout(() => {
      showSetupWizard.value = true
      wizardTimer = null
    }, 1200)
  }

  onMounted(async () => {
    window.addEventListener('homeos:eew-wizard-open', onWizardOpen)

    try {
      const res = await fetchEarthquakeLatest()
      const { isActive, payload } = res.data || {}
      const eventId = String(payload?.eventId || '').trim()
      const store = useEarthquakeStore()
      if (isActive && eventId && isEarthquakeAlertEnabled() && !store.isEventDismissed(eventId)) {
        store.triggerAlert(payload)
      }
    } catch (e) {
      // 后端拉取预警失败不影响主流程，仅记录调试日志
      logger.debug('跳过获取 EEW 最新警报', e)
    }

    const layoutStore = useLayoutStore()
    const haConnectionStore = useHaConnectionStore()
    stopConfigWatch = watch(
      () => [layoutStore.isConfigLoaded, haConnectionStore.loaded] as const,
      ([configLoaded]) => {
        if (!configLoaded) return
        // 连接状态是「是否需要引导」的判定输入之一，等它加载完成再决定弹不弹。
        if (!haConnectionStore.loaded) {
          void haConnectionStore.load()
          return
        }
        scheduleWizardIfNeeded(layoutStore, haConnectionStore.configured && haConnectionStore.hasToken)
      },
      { immediate: true },
    )
    void haConnectionStore.load()
  })

  onUnmounted(() => {
    window.removeEventListener('homeos:eew-wizard-open', onWizardOpen)
    stopConfigWatch?.()
    clearWizardTimer()
  })

  return { showSetupWizard }
}

/* ===== 以下来自 use-earthquake-status-query.ts ===== */
/** 地震预警数据源连接状态查询组合式函数 */

/**
 * 地震预警连接状态查询 composable（配合轮询或手动 refresh）。
 * - 封装对后端地震预警状态接口的查询；
 * - 从 payload 中派生 connected（已连接）/ connecting（连接中）状态。
 */
export function useEarthquakeStatusQuery(options: { immediate?: boolean } = {}) {
  const query = useApiQuery<EarthquakeStatusPayload>(async () => ({ data: await fetchEarthquakeStatus() }), {
    immediate: options.immediate !== false,
  })

  /** 是否已连接到预警数据源 */
  const connected = ref(false)
  /** 是否正在连接中（未连接且 wolfx.state === 'connecting'） */
  const connecting = ref(false)

  watch(
    query.data,
    (payload) => {
      if (!payload) {
        // payload 为空时统一重置为未连接
        connected.value = false
        connecting.value = false
        return
      }
      const wolfx = payload.wolfx
      // connected 优先取顶层字段，其次取 wolfx 集群/单点的 connected 字段
      connected.value = Boolean(payload.connected ?? wolfx?.clusterConnected ?? wolfx?.connected)
      connecting.value = !connected.value && wolfx?.state === 'connecting'
    },
    { immediate: true },
  )

  return {
    ...query,
    connected,
    connecting,
  }
}
