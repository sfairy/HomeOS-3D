/** 布局持久化：默认值合并、远端加载与保存。 */
import { type Ref, nextTick } from 'vue'
import type { FloatingWidget, HaConfig, PanelWidget } from '@/modules/layout/layout-config'
import { getDefaultLayout } from '@/modules/layout/defaults'
import { KNOWN_PANEL_WIDGET_TYPES, writeStoredProfileId } from '@/modules/layout/create-layout-state'
import { pruneMissingLayoutKeys } from '@/modules/layout/prune-layout-keys'
import { clonePlain } from '@/core/format/values'
import { useAuthStore } from '@/modules/auth/model/store'
import { logger } from '@/core/base/logger'
import { fetchProject, saveProject, setActiveProject } from '@/core/http/config-api'
import { normalizePageBackground } from '@/modules/layout/page-background'
import {
  NAV_TAB_ORDER_DEFAULT,
  ensureDoorbellList,
  normalizeEmbedNavTabLayoutFields,
  normalizeSecurityCameras,
} from '@/modules/layout'
import { normalizeDashboardFooter } from '@/modules/energy/model/dashboard-footer-core'
import { normalizeSecurityEmergency } from '@/modules/layout/security-emergency'
import { normalizeWholeHomeOff } from '@/modules/home-mode/model/whole-home-off'
import {
  getApiErrorMessage,
  isConflictError,
  isLicenseInactiveError,
  isUnauthorizedError,
} from '@/core/base/error-message'
import type { NotifyType } from '@/modules/notifications/model/notify-types'
import { FLOATING_HUB_TYPE_SET, WIDGET_REGISTRY_META } from '@/core/registry/widget-registry-meta'
import { pushServerAccessConfig } from '@/core/bridge/native-bridge'
import { fetchSystemNetworkInfo } from '@/core/http/system-api'

/* ------------------------------------------------------------------
 * create-layout-persistence
 * ------------------------------------------------------------------ */

/**
 * 把服务端访问配置推送给原生端（fire-and-forget）。
 *
 * 关键：`internalUrl` 与两个端口必须以后端 `/system/network-info` 的结果为准，
 * 不能用 `window.location` 猜：
 *  - 页面可能正是通过**外网地址**打开的，此时 location 是外网地址而非内网地址；
 *  - 默认端口下 `location.port` 是空串，`Number('') || 0` 会变成 **0**；
 *  - 前后端分离部署时 location 端口是前端端口，当成 backendPort 传出去是错的。
 * 本函数在每次保存后都会执行，用猜出来的值推送会静默覆盖掉设置面板刚推过去的正确值。
 *
 * 该接口是 admin-only：普通终端的会话会拿到 403，此时静默跳过——
 * 宁可不推送，也不要用错误的端口覆盖原生端已有的正确入口。
 * 仅在有远程访问地址时推送：没有 externalUrl 说明用户尚未配置外网入口。
 * @param externalUrl 布局中已保存的远程访问地址
 */
async function syncServerAccessToNative(externalUrl: string): Promise<void> {
  try {
    const target = String(externalUrl ?? '').trim()
    if (!target) return
    const { data } = await fetchSystemNetworkInfo()
    if (!data?.internalUrl) return
    pushServerAccessConfig({
      internalUrl: data.internalUrl,
      externalUrl: target,
      frontendPort: data.frontendPort ?? 0,
      backendPort: data.backendPort ?? 0,
    })
  } catch (err) {
    logger.debug(`推送服务端访问配置到原生端失败: ${String(err)}`)
  }
}

/** 规范化危险实体 id 数组（只认复数键） */
function normalizeHazardEntityIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  return raw.map((item) => String(item ?? '').trim()).filter(Boolean)
}

/** 侧栏允许的微件类型集合（与 registry meta surfaces 同步）。 */
const SIDEBAR_WIDGET_TYPES = new Set(
  Object.entries(WIDGET_REGISTRY_META)
    .filter(([, def]) => def.surfaces.includes('sidebar'))
    .map(([type]) => type),
)

function isSidebarWidgetType(type: string): boolean {
  return SIDEBAR_WIDGET_TYPES.has(type)
}

function cloneLayoutForApi(layout: Record<string, unknown>) {
  const copy = clonePlain(layout) as Record<string, unknown>
  copy.statsSensors = sanitizeStatsSensors(copy.statsSensors as Record<string, unknown>)
  return copy
}

/** createLayoutPersistence 的依赖注入参数 */
interface LayoutPersistenceDeps {
  /** 布局配置对象 */
  layoutConfig: Record<string, unknown>
  /** 脏标志 ref */
  layoutDirty: Ref<boolean>
  activeProfileId: Ref<string>
  /** 配置是否已加载 ref */
  isConfigLoaded: Ref<boolean>
  /** 配置加载中 ref */
  isConfigLoading: Ref<boolean>
  /** Toast 通知回调 */
  notify: (message: string, type?: NotifyType, duration?: number) => void
  /** 临时抑制 dirty 跟踪的回调 */
  setSuppressDirtyTracking: (v: boolean) => void
  /** 在回调内抑制 dirty 跟踪，并保持到下一个 tick 的深 watch 冲刷结束 */
  runWithoutDirtyTracking?: (fn: () => void) => void
  /** 加载完成后的可选回调 */
  onAfterLoad?: () => void | Promise<void>
  /**
   * 保存撞上 409 时、重新拉取布局**之前**的兜底回调。
   * 冲突处理会整份重载服务端布局，本次未保存的改动本应被丢弃；先写成草稿后，
   * 载入完成时的草稿询问还能把它们捞回来。
   */
  preserveUnsavedDraft?: () => void | Promise<void>
  /**
   * REST 调用（默认走 `@/domain/api/config`）。
   * 抽成可注入是为了让「保存期间继续编辑」这类并发时序能在单测里精确复现。
   */
  api?: LayoutPersistenceApi
  /** URL 指定的方案 404 时解析回退方案；返回 null 表示无可用回退 */
  resolveFallbackProfile?: (failedProfile: string) => Promise<string | null>
  /** 回退发生后通知外部重置已解析缓存 */
  onProfileFallback?: (fallbackProfile: string) => void
}

/** 布局持久化用到的 REST 能力（与 `@/domain/api/config` 的同名函数同形）。 */
type LayoutPersistenceApi = {
  fetchProject: (
    id: string,
  ) => Promise<{ data?: { data?: { layout?: unknown; layoutParseError?: boolean; updatedAt?: string } } }>
  saveProject: (id: string, payload: unknown) => Promise<{ data?: { data?: { updatedAt?: string } } }>
  setActiveProject: (id: string) => Promise<unknown>
}

function normalizeDisplayBackdropUrl(raw: unknown): string | undefined {
  return String(raw ?? '').trim() || undefined
}

/**
 * 归一化侧边栏页面背景。
 *
 * 与主页面共用同一份模型（`@/modules/layout/page-background`），这里直接转调，
 * 避免「布局配置一套区间、文档组件另一套区间」导致同一份背景在两侧显示不同。
 *
 * 返回可展开的片段：缺失时不产生键（旧观感），给了才归一化 ——
 * 这样 `mergeLayoutWithDefaults` 里不必再写一个三元。
 */
function sidebarBackgroundField(raw: unknown): { sidebarBackground?: ReturnType<typeof normalizePageBackground> } {
  return raw ? { sidebarBackground: normalizePageBackground(raw) } : {}
}

function pickSensorText(src: Record<string, unknown>, defaults: Record<string, unknown>, key: string): string {
  return String(src[key] ?? defaults[key] ?? '')
}

function sanitizeStatsSensors(raw: Record<string, unknown> | null | undefined) {
  const defaults = getDefaultLayout().statsSensors
  const defaultMap = defaults as unknown as Record<string, unknown>
  const src = raw || {}
  return {
    lights: pickSensorText(src, defaultMap, 'lights'),
    climates: pickSensorText(src, defaultMap, 'climates'),
    battery: pickSensorText(src, defaultMap, 'battery'),
    offline: pickSensorText(src, defaultMap, 'offline'),
    energySources: {
      ...defaults.energySources,
      ...((src.energySources as object) || {}),
    },
  }
}

/**
 * 规范化 HA 配置，合并默认值。
 * @param raw 原始 haConfig 对象
 * @returns 规范化后的配置
 */
function sanitizeHaConfig(raw: Record<string, unknown> | null | undefined) {
  const merged: Record<string, unknown> = { ...getDefaultLayout().haConfig, ...(raw || {}) }
  merged.fallbackUrl = String(merged.fallbackUrl || '').trim()
  ensureDoorbellList(merged as unknown as HaConfig)
  merged.hazardSmokeEntityIds = normalizeHazardEntityIds(merged.hazardSmokeEntityIds)
  merged.hazardGasEntityIds = normalizeHazardEntityIds(merged.hazardGasEntityIds)
  merged.hazardLeakEntityIds = normalizeHazardEntityIds(merged.hazardLeakEntityIds)
  const securityCameras = normalizeSecurityCameras(merged.securityCameras)
  merged.securityCameras = securityCameras
  // 校正门铃摄像头引用：若不在 securityCameras 列表中则清空，避免失效引用
  const cameras = securityCameras.map((binding) => binding.entityId).filter(Boolean)
  if (Array.isArray(merged.doorbells)) {
    for (const d of merged.doorbells as Array<{ cameraEntityId?: string }>) {
      if (d?.cameraEntityId && cameras.length && !cameras.includes(String(d.cameraEntityId))) {
        d.cameraEntityId = ''
      }
    }
  }
  return merged
}

function normalizeFavoriteEntities(raw: Record<string, unknown> | null | undefined) {
  return { ...getDefaultLayout().favoriteEntities, ...(raw || {}) }
}

function sanitizePanelWidgets(list: unknown) {
  if (!Array.isArray(list)) return getDefaultLayout().rightPanelWidgets
  const out: PanelWidget[] = []
  for (const raw of list) {
    const w = raw as Record<string, unknown>
    const type = w.type as string
    if (!type || !isSidebarWidgetType(type) || !KNOWN_PANEL_WIDGET_TYPES.has(type)) continue
    out.push(w as unknown as PanelWidget)
  }
  return out
}

function sanitizeFloatingWidgets(list: unknown) {
  if (!Array.isArray(list)) return []
  const out: FloatingWidget[] = []
  for (const raw of list) {
    const w = raw as Record<string, unknown>
    if (!w?.type || !FLOATING_HUB_TYPE_SET.has(w.type as string)) continue
    out.push(w as unknown as FloatingWidget)
  }
  return out
}

/**
 * 布局配置加载/保存。
 * @returns mergeLayoutWithDefaults / applyLayoutFromRaw / loadConfig / saveConfig / saveLayout
 */
export function createLayoutPersistence({
  layoutConfig,
  layoutDirty,
  activeProfileId,
  isConfigLoaded,
  isConfigLoading,
  notify,
  setSuppressDirtyTracking,
  runWithoutDirtyTracking,
  onAfterLoad,
  preserveUnsavedDraft,
  resolveFallbackProfile,
  onProfileFallback,
  api = { fetchProject, saveProject, setActiveProject },
}: LayoutPersistenceDeps) {
  /** 抑制程序化写入被深 watch 记成脏改动；回调同步执行，抑制保留到下一个 tick。 */
  const suppressDirtyDuring = (fn: () => void) => {
    if (runWithoutDirtyTracking) {
      runWithoutDirtyTracking(fn)
      return
    }
    setSuppressDirtyTracking(true)
    try {
      fn()
    } finally {
      void nextTick(() => setSuppressDirtyTracking(false))
    }
  }
  // loadConfig 的防抖定时器（200ms）
  let loadConfigDebounceTimer: ReturnType<typeof setTimeout> | null = null
  // 防抖窗口内的等待者：定时器重排时要一起带走，否则前一个调用者的 Promise 永远不 settle
  let loadConfigWaiters: Array<{ resolve: () => void; reject: (reason?: unknown) => void }> = []
  // 共享等待 Promise：并发调用复用同一个，避免重复压入等待者 / 反复清定时器
  let loadConfigPending: Promise<void> | null = null
  // 当前在途的 loadConfig Promise（用于去重并发请求）
  let loadConfigInFlight: Promise<void> | null = null
  // 在途请求对应的方案 ID：仅当目标方案一致时才复用在途请求，避免方案快速切换时复用旧方案响应导致配置不更新
  let loadConfigInFlightProfile: string | null = null
  // 自增请求 ID，用于丢弃过期请求的响应（方案切换竞态保护）
  let loadConfigRequestId = 0
  // 当前在途的 saveConfig Promise（用于 coalesce 并发保存）
  let saveConfigInFlight: Promise<boolean> | null = null
  /** 在途期间再次调用时合并：结束后用最新 layoutConfig 再存一次 */
  let saveConfigNeedsResave = false
  let saveConfigQueuedSilent = true
  /**
   * 当前方案的布局版本（服务端 `updatedAt`）。
   * 保存时作为 `expectedUpdatedAt` 回传做乐观锁：两个终端同时改布局时，
   * 后写的一方会被 409 拒绝，而不是静默把先写方的整份快照覆盖掉。
   */
  let loadedUpdatedAt: string | null = null
  /** 最近一次成功加载/保存后的布局快照，供切片保存只写指定字段。 */
  let committedLayout: Record<string, unknown> | null = null
  // 已同步到服务端的激活方案 / 原生端远程访问地址：未变化时跳过重复 POST 与原生桥调用
  let lastActivatedProfile: string | null = null
  let lastSyncedExternalUrl: string | null = null

  function syncServerAccessIfChanged(raw: unknown): void {
    const target = String(raw ?? '').trim()
    if (target === lastSyncedExternalUrl) return
    lastSyncedExternalUrl = target
    void syncServerAccessToNative(target)
  }

  function isNotFoundError(err: unknown): boolean {
    return (err as { response?: { status?: number } } | null)?.response?.status === 404
  }

  function mergeLayoutWithDefaults(layout: Record<string, unknown>) {
    const securityEmergency = layout.securityEmergency as Record<string, unknown> | undefined
    const haConfig = layout.haConfig as Record<string, unknown> | undefined

    const merged: Record<string, unknown> = {
      ...getDefaultLayout(),
      ...layout,
      floatingWidgets: sanitizeFloatingWidgets(layout.floatingWidgets),
      lightOnBackgroundUrl:
        normalizeDisplayBackdropUrl(layout.lightOnBackgroundUrl) ?? getDefaultLayout().lightOnBackgroundUrl,
      lightOffBackgroundUrl:
        normalizeDisplayBackdropUrl(layout.lightOffBackgroundUrl) ?? getDefaultLayout().lightOffBackgroundUrl,
      rightPanelWidgets: sanitizePanelWidgets(layout.rightPanelWidgets),
      ...sidebarBackgroundField(layout.sidebarBackground),
      securityEmergency: normalizeSecurityEmergency({
        ...getDefaultLayout().securityEmergency,
        ...(securityEmergency || {}),
        actions: Array.isArray(securityEmergency?.actions)
          ? securityEmergency.actions
          : getDefaultLayout().securityEmergency.actions,
        lightPool: Array.isArray(securityEmergency?.lightPool)
          ? securityEmergency.lightPool
          : getDefaultLayout().securityEmergency.lightPool,
      }),
      securityModes: Array.isArray(layout.securityModes) ? layout.securityModes : getDefaultLayout().securityModes,
      securityModeLinks: {
        ...getDefaultLayout().securityModeLinks,
        ...((layout.securityModeLinks as object) || {}),
      },
      profileHomeMode: {
        ...getDefaultLayout().profileHomeMode,
        ...((layout.profileHomeMode as object) || {}),
      },
      haConfig: sanitizeHaConfig(haConfig),
      statsSensors: sanitizeStatsSensors(layout.statsSensors as Record<string, unknown> | undefined),
      dashboardFooter: normalizeDashboardFooter(
        (layout.dashboardFooter as Parameters<typeof normalizeDashboardFooter>[0]) ??
          getDefaultLayout().dashboardFooter,
      ),
      settingsLock: layout.settingsLock
        ? {
            enabled: (layout.settingsLock as { enabled?: boolean }).enabled ?? false,
          }
        : { ...getDefaultLayout().settingsLock },
      wholeHomeOff: normalizeWholeHomeOff({
        ...getDefaultLayout().wholeHomeOff,
        ...((layout.wholeHomeOff as object) || {}),
      }),
      favoriteEntities: normalizeFavoriteEntities(layout.favoriteEntities as Record<string, unknown>),
      navTabOrder:
        Array.isArray(layout.navTabOrder) && layout.navTabOrder.length
          ? [...layout.navTabOrder]
          : [...NAV_TAB_ORDER_DEFAULT],
      navTabVisibility: {
        ...getDefaultLayout().navTabVisibility,
        ...((layout.navTabVisibility as object) || {}),
      },
      navTabPlacement: {
        ...getDefaultLayout().navTabPlacement,
        ...((layout.navTabPlacement as object) || {}),
      },
      earthquakeConfig: {
        ...getDefaultLayout().earthquakeConfig,
        ...((layout.earthquakeConfig as object) || {}),
      },
      agentConfig: {
        ...getDefaultLayout().agentConfig,
        ...((layout.agentConfig as object) || {}),
      },
      channelConfig: {
        email: {
          ...getDefaultLayout().channelConfig!.email,
          ...(((layout.channelConfig as { email?: object } | undefined)?.email as object) || {}),
        },
        webpush: {
          ...getDefaultLayout().channelConfig!.webpush,
          ...(((layout.channelConfig as { webpush?: object } | undefined)?.webpush as object) || {}),
        },
        wecom: {
          ...getDefaultLayout().channelConfig!.wecom,
          ...(((layout.channelConfig as { wecom?: object } | undefined)?.wecom as object) || {}),
        },
      },
      mediaConfig: {
        ...getDefaultLayout().mediaConfig,
        ...((layout.mediaConfig as object) || {}),
      },
      mobileRoomStats: {
        ...getDefaultLayout().mobileRoomStats,
        ...((layout.mobileRoomStats as object) || {}),
      },
    }
    delete merged.widgets
    delete merged.rightPanelCards
    // 退役性能档位字段：档位已固定为华丽模式，加载时剥离旧配置里残留的保存值
    delete merged.performanceMode
    delete merged.smartPerformanceMode
    // 退役 2D 楼层字段（数据已在 migrateLayoutFloors 提升到顶层 floatingWidgets）
    delete merged.floors
    delete merged.activeFloorId
    delete merged.floorSwitcherConfig
    delete merged.floorplanAspectRatio
    delete merged.floorplanRenderer
    delete merged.hotspotAnchorConvention
    ensureDoorbellList(merged.haConfig as HaConfig)
    // 修复内嵌页与导航标签历史双前缀 / 删除残留的孤儿引用
    normalizeEmbedNavTabLayoutFields(merged)
    return merged
  }

  function applyLayoutFromRaw(raw: Record<string, unknown>) {
    return {
      layout: mergeLayoutWithDefaults(raw),
    }
  }

  /**
   * 把一次成功的加载结果应用到本地状态。
   * 独立成函数是为了让在途请求的 IIFE 只剩「取数 + 错误分级」，避免一个几百行的匿名
   * 箭头函数把成功路径埋在中间。竞态保护留在调用点。
   */
  function applyLoadedProjectPayload(
    payload: { layout?: unknown; layoutParseError?: boolean; updatedAt?: string } | undefined,
    profile: string,
  ): void {
    // JSON 损坏容错：提示用户并回退空布局
    if (payload?.layoutParseError) {
      notify('布局配置 JSON 已损坏，已回退为空布局。请重新配置。', 'error', 8000)
    }
    if (payload?.layout) {
      const { layout: merged } = applyLayoutFromRaw(payload.layout as Record<string, unknown>)
      // `Object.assign` 只覆盖不删除：切换方案 / 换账号后，上一个方案独有的顶层键
      // （某版本才有的配置段、独立保存页写入的字段）会残留在本地，下一次保存
      // 再把它们整份写回服务端 —— 表现为「切回默认方案后仍然带着另一个方案的设置」。
      pruneMissingLayoutKeys(layoutConfig as Record<string, unknown>, merged)
      Object.assign(layoutConfig, merged)
    }
    // 记录本次读取的版本：保存时回传，用于检测期间是否有别的终端写过
    loadedUpdatedAt = String(payload?.updatedAt ?? '').trim() || null
    committedLayout = clonePlain(layoutConfig) as Record<string, unknown>
    // URL 指定的方案已通过实际拉取校验，此时才写回本地存储（无效方案不会污染本地偏好）
    if (profile) writeStoredProfileId(profile)

    isConfigLoaded.value = true
    if (lastActivatedProfile !== profile) {
      lastActivatedProfile = profile
      void api.setActiveProject(profile).catch((e: unknown) => {
        const caughtMessage = e instanceof Error ? e.message : String(e)
        logger.warn(`同步激活配置方案失败: ${caughtMessage}`)
      })
    }
    if (onAfterLoad) void onAfterLoad()
    // 布局加载完成后同步一次远程访问地址给原生端（外网漫游取回入口）
    syncServerAccessIfChanged(layoutConfig.externalUrl)
  }

  /**
   * 加载失败的错误分级（401 / 未激活 / 其他）。
   * 只有「其他」才把异常继续向上抛；401 已由 api-client 统一处理，这里只安静降级。
   */
  function handleLoadConfigError(err: unknown, requestId: number): void {
    if (requestId !== loadConfigRequestId) return
    if (isLicenseInactiveError(err)) {
      logger.debug('商业授权未激活,跳过 UI 配置加载')
      isConfigLoaded.value = false
      return
    }
    if (isUnauthorizedError(err)) {
      logger.debug('登录状态已失效，跳过 UI 配置加载（已交由认证流程处理）')
      isConfigLoaded.value = false
      return
    }
    logger.error('加载UI配置失败', err)
    notify(`加载配置失败: ${getApiErrorMessage(err, err instanceof Error ? err.message : undefined)}`, 'error')
    // 加载失败时不标记已加载：避免 dirty watch 生效后用户基于空配置编辑并保存覆盖服务端真实配置。
    isConfigLoaded.value = false
    throw err
  }

  function scheduleLoadConfig(delayMs: number): void {
    if (loadConfigDebounceTimer) clearTimeout(loadConfigDebounceTimer)
    loadConfigDebounceTimer = setTimeout(() => {
      loadConfigDebounceTimer = null
      const waiters = loadConfigWaiters
      loadConfigWaiters = []
      loadConfigPending = null
      void settleLoadConfig(waiters)
    }, delayMs)
  }

  /**
   * 加载当前方案的布局配置。
   * 关键保护：默认 200ms 防抖（所有等待者共享同一次结果）、在途请求去重、requestId 竞态保护、layoutParseError 容错。
   * `immediate`：首屏启动/恢复配置跳过防抖，走 0ms 调度；编辑器触发的重载仍使用默认防抖合并。
   */
  function loadConfig(options: { immediate?: boolean } = {}): Promise<void> {
    const authStore = useAuthStore()
    if (!authStore.isAuthenticated) return Promise.resolve()

    if (!loadConfigPending) {
      loadConfigPending = new Promise<void>((resolve, reject) => {
        loadConfigWaiters.push({ resolve, reject })
      })
    }
    if (loadConfigDebounceTimer) {
      // 已排队的等待者若遇到首屏立即加载，提前到 0ms 调度
      if (options.immediate) scheduleLoadConfig(0)
    } else {
      scheduleLoadConfig(options.immediate ? 0 : 200)
    }
    return loadConfigPending
  }

  async function settleLoadConfig(
    waiters: Array<{ resolve: () => void; reject: (reason?: unknown) => void }>,
  ): Promise<void> {
    const resolveAll = () => {
      for (const waiter of waiters) waiter.resolve()
    }
    const rejectAll = (err: unknown) => {
      for (const waiter of waiters) waiter.reject(err)
    }
    // 复用在途请求（仅当目标方案一致时），避免方案切换时复用旧方案响应
    if (loadConfigInFlight && loadConfigInFlightProfile === activeProfileId.value) {
      try {
        await loadConfigInFlight
        resolveAll()
      } catch (err) {
        rejectAll(err)
      }
      return
    }

    const requestId = ++loadConfigRequestId
    const profileAtStart = activeProfileId.value
    loadConfigInFlightProfile = profileAtStart

    const inFlight = (async () => {
      isConfigLoading.value = true
      setSuppressDirtyTracking(true)

      try {
        let targetProfile = profileAtStart
        let res: Awaited<ReturnType<LayoutPersistenceApi['fetchProject']>>
        try {
          res = await api.fetchProject(targetProfile)
        } catch (err) {
          // URL 指定了不存在的方案：回退到本地/终端解析出的方案，只补发一次回退请求
          if (!isNotFoundError(err) || !resolveFallbackProfile) throw err
          const fallback = await resolveFallbackProfile(targetProfile)
          if (!fallback || fallback === targetProfile) throw err
          if (requestId !== loadConfigRequestId) return
          logger.warn(`方案 "${targetProfile}" 不存在，回退到 "${fallback}"`)
          targetProfile = fallback
          activeProfileId.value = fallback
          isConfigLoaded.value = false
          onProfileFallback?.(fallback)
          res = await api.fetchProject(targetProfile)
        }

        // 竞态保护：若期间方案已切换则丢弃本次响应
        if (requestId !== loadConfigRequestId || activeProfileId.value !== targetProfile) {
          return
        }
        applyLoadedProjectPayload(res.data?.data, targetProfile)
      } catch (err) {
        handleLoadConfigError(err, requestId)
      } finally {
        // 仅当当前请求仍为最新时才重置加载状态
        if (requestId === loadConfigRequestId) {
          isConfigLoading.value = false
          layoutDirty.value = false
          nextTick(() => {
            setSuppressDirtyTracking(false)
          })
        }
      }
    })()
    loadConfigInFlight = inFlight

    try {
      await inFlight
      resolveAll()
    } catch (err) {
      rejectAll(err)
    } finally {
      // 仅当未被更新的在途请求替换时才清理
      if (loadConfigInFlight === inFlight) {
        loadConfigInFlight = null
        loadConfigInFlightProfile = null
      }
    }
  }

  /**
   * 保存当前布局到服务端。
   * 调用方必须检查返回值，勿把 false 当成成功。
   * - silent=true 时不弹「成功」Toast；校验/API 失败仍会 toast，并返回 false。
   * - 并发 coalesce：在途期间再次调用标记 needsResave；循环用最新 layoutConfig 再存。
   */
  async function saveConfig(silent = false): Promise<boolean> {
    // 配置尚未加载完成：layoutConfig 还是默认值或旧方案，此时写库会用这份「假数据」整份覆盖服务端布局。
    if (!isConfigLoaded.value) {
      if (!isConfigLoading.value) void loadConfig()
      if (!silent) {
        notify(
          isConfigLoading.value ? '布局仍在加载中，请稍后再保存' : '布局尚未加载完成，已重新拉取配置，请稍后再保存',
          'warning',
        )
      }
      return false
    }
    // 在途：合并排队，结束后若仍需再存则递归
    if (saveConfigInFlight) {
      saveConfigNeedsResave = true
      if (!silent) saveConfigQueuedSilent = false
      const ok = await saveConfigInFlight
      if (saveConfigNeedsResave) {
        return saveConfig(silent)
      }
      return ok
    }

    // HA 连接地址/令牌由 PUT /ha/connection 在服务端校验并落库，
    // 项目 layout 只保存实体绑定，因此这里不再做部署地址校验。
    saveConfigQueuedSilent = silent
    saveConfigNeedsResave = false

    saveConfigInFlight = (async () => {
      let lastOk = false
      /** 本轮是否撞上 409：结束后要重新拉取最新布局，避免拿着过期版本反复失败 */
      let conflictDetected = false
      /** 「保存期间又改过」的重存次数上限：用户边存边拖时不能无限循环。 */
      let stabiliseAttempts = 0
      try {
        do {
          const runSilent = saveConfigQueuedSilent
          saveConfigNeedsResave = false
          try {
            // 目标方案在这一刻锚定：clone 与 saveProject 之间没有 await，写入内容与目标
            // 方案必然配对；但 await 期间用户可能切走方案，所以保存后的副作用必须再核对。
            const targetProfileId = activeProfileId.value
            const layout = cloneLayoutForApi(layoutConfig)
            const sentSignature = JSON.stringify(layout)
            // 乐观锁：带上读取时的版本；服务端发现已被别人改过会返回 409
            const expectedUpdatedAt = loadedUpdatedAt
            if (!expectedUpdatedAt) {
              notify('布局版本号缺失，已拒绝覆盖保存，请刷新后重试', 'error')
              lastOk = false
              saveConfigNeedsResave = false
              break
            }
            const response = await api.saveProject(targetProfileId, {
              layout,
              expectedUpdatedAt,
            })
            // 服务端返回新版本号，后续保存以此为基线
            loadedUpdatedAt = String(response?.data?.data?.updatedAt ?? '').trim() || loadedUpdatedAt
            committedLayout = clonePlain(layout) as Record<string, unknown>
            if (activeProfileId.value !== targetProfileId) {
              // 保存期间切换了方案：这次写入落在旧方案上，已不属于「当前」状态。
              logger.warn(
                `保存期间切换了方案（${targetProfileId} -> ${activeProfileId.value}），` +
                  '本次写入已落库，但不再更新当前方案的脏标记与原生端入口',
              )
              lastOk = true
              break
            }
            // 保存成功后推送远程访问地址，原生端无需重启即可拿到新入口
            syncServerAccessIfChanged(layout.externalUrl)
            const changedDuringSave = JSON.stringify(cloneLayoutForApi(layoutConfig)) !== sentSignature
            if (changedDuringSave && stabiliseAttempts < 5) {
              // 保持脏 + 带着新 updatedAt 立刻再存一轮（不再多弹一次「已保存」）。
              stabiliseAttempts += 1
              saveConfigNeedsResave = true
              layoutDirty.value = true
              lastOk = true
              continue
            }
            if (changedDuringSave) {
              // 重存到上限仍在改：保留脏标记，交由 dirty watch / 用户下一次保存收尾。
              logger.warn('布局在保存期间持续变化，已保存到当前快照，剩余改动仍需再次保存')
            }
            if (!runSilent) notify('布局配置已保存', 'success')
            layoutDirty.value = changedDuringSave
            lastOk = true
          } catch (err) {
            if (isConflictError(err)) {
              // 乐观锁拒绝：别的终端已经写过这份方案。整份快照无法合并，
              // 继续说「保存成功」或强行覆盖都会抹掉对方的改动 —— 报错并重新拉取。
              logger.warn('布局保存版本冲突（其他终端已修改）')
              notify('该方案已在其他终端被修改，本次修改未保存；已重新加载最新布局，请确认后重试', 'error', 9000)
              lastOk = false
              saveConfigNeedsResave = false
              conflictDetected = true
              break
            }
            logger.error('保存UI配置失败', err)
            notify(`保存布局失败: ${getApiErrorMessage(err, err instanceof Error ? err.message : undefined)}`, 'error')
            lastOk = false
            // 失败后仍消费排队标记，避免错误状态下死循环；调用方需再次主动保存
            saveConfigNeedsResave = false
            break
          }
        } while (saveConfigNeedsResave)
        if (conflictDetected) {
          // 冲突后会整份重载服务端布局，本地这批改动将被覆盖：先落成本地草稿，
          // 载入完成时的草稿询问能把它们捞回来（用户不必凭记忆重做）。
          try {
            await preserveUnsavedDraft?.()
          } catch (draftFailure) {
            logger.debug(`保存冲突后写入本地草稿失败: ${String(draftFailure)}`)
          }
          // 冲突后把版本号 / 布局拉回服务端最新，用户刷新视角后可重新编辑再保存
          void Promise.resolve(loadConfig()).catch(() => {
            /* 重新加载失败会由 loadConfig 自己提示 */
          })
        }
        return lastOk
      } finally {
        saveConfigInFlight = null
      }
    })()

    return saveConfigInFlight
  }

  /** saveConfig 的别名，默认 silent=true（不弹成功 Toast）。失败仍会 toast 并返回 false。 */
  function saveLayout(silent = true): Promise<boolean> {
    return saveConfig(silent)
  }

  /**
   * 只把指定顶层切片写回服务端，避免媒体页保存时把其它未提交的布局草稿一并落库。
   */
  async function saveLayoutSlice(keys: string[], silent = true): Promise<boolean> {
    const live = clonePlain(layoutConfig) as Record<string, unknown>
    const base = clonePlain(committedLayout || layoutConfig) as Record<string, unknown>
    for (const key of keys) {
      if (key in live) base[key] = live[key]
    }
    suppressDirtyDuring(() => {
      Object.assign(layoutConfig, base)
    })
    const ok = await saveConfig(silent)
    suppressDirtyDuring(() => {
      for (const key of Object.keys(live)) {
        if (!keys.includes(key)) layoutConfig[key] = live[key]
      }
    })
    if (ok) {
      committedLayout = clonePlain({
        ...(committedLayout || {}),
        ...Object.fromEntries(keys.map((key) => [key, live[key]])),
      }) as Record<string, unknown>
    }
    return ok
  }

  return {
    mergeLayoutWithDefaults,
    applyLayoutFromRaw,
    loadConfig,
    saveConfig,
    saveLayout,
    saveLayoutSlice,
  }
}
