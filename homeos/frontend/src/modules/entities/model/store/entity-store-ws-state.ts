import { type Ref, ref } from 'vue'
import type { Socket } from 'socket.io-client'
import { useLayoutStore } from '@/modules/dashboard/model/layout/layout.store.ts'
import { useAuthStore } from '../../../auth/model/store'
import { refreshPinnedEntitiesAfterStale } from './entity-factories'
import { type EntityStateUpdateDeps, applyEntityStatesBatch } from './ws'
import { type WsDeltaChange, normalizeWsBatchChangesSync } from '@/modules/entities/model/state'
import { getIngestWorkerPort } from '@/modules/entities/model/worker-ports'
import {
  appNotify,
  applySecurityEntryPendingFromSocket,
  applySecurityEntryResolvedFromSocket,
  applySecurityModeFromSocket,
  refreshEventLogFromSocket,
  refreshNotificationsFromSocket,
  refreshSecurityPanelFromSocket,
} from '@/core/bridge/store-bridge'
import { getFrontendConfig } from '@/core/config/frontend-config.store.ts'
import { onPageCacheResume, onPageCacheSuspend } from '@/core/page-cache-lifecycle'
import { WS_PUSH_CRITICAL_DOMAINS } from '@homeos/shared/entity'
import {
  createEntityInitHelpers,
  createEntityModeEventRegistry,
  createEntityRestFallbackHelpers,
  createEntitySubscriptionHelpers,
  createEntityTransport,
} from '@/modules/entities/model/store/entity-factories'
import type {
  EntitiesMap,
  EntityInitOptions,
  EntityLoadPhase,
  EntityPerfStats,
  EntitySocketTrack,
  EntityStoreLogger,
  HaEntityState,
  HaLinkStatus,
} from '@/modules/entities/model/entity'
import { fetchHaHealth } from '@/modules/entities/api/entities'
import type { NotifyType } from '@/modules/notifications/model/notify-types'

export interface EntityCachePersistBridge {
  cancelPersistCacheTimer: () => void
  persistEntityCacheNow: () => Promise<void>
  /**
   * 删除上一个账号写下的实体缓存分片（登出 / 账号切换）。
   *
   * 必须由 cacheHelpers 提供「最近一次真写过的那份 key」：走到登出回调时 auth 已被清空，
   * 用当前 key 算出来的是 ``anonymous|…``，等于什么都没清。
   */
  clearPersistedEntityCacheForLogout: () => Promise<boolean>
}

export interface EntityInitLoadReadyBridge {
  markEntityLoadReady: () => void
}

interface EntityWsStateDeps {
  apiClient: {
    get: (
      url: string,
      config?: { params?: Record<string, unknown>; timeout?: number },
    ) => Promise<{ data: Record<string, unknown> }>
  }
  logger: EntityStoreLogger
  entities: EntitiesMap
  friendlyNamesMap: Record<string, string>
  totalCount: Ref<number>
  loading: Ref<boolean>
  entitiesStale: Ref<boolean>
  entitiesCacheHydrated: Ref<boolean>
  entitiesCacheSavedAt: Ref<number | null>
  entityLoadProgress: Ref<number>
  entityLoadPhase: Ref<EntityLoadPhase>
  entityVisible: (entityId: string) => boolean
  perfStats: EntityPerfStats
  clearAllEntities: () => void
  scheduleRebuildDerived: () => void
  schedulePersistEntityCache: () => void
  markEntityCacheDirty: (entityId: string) => void
  cancelPersistCacheTimer: () => void
  persistEntityCacheNow: () => Promise<void>
  hydrateFromEntityCache: () => Promise<boolean>
  isPersistCacheDirty: () => boolean
  getStateUpdateDeps: () => EntityStateUpdateDeps
  ingestEntitySnapshot: (entity: HaEntityState) => void
  isAuthenticated: () => boolean
  getEnsureEntity: () => (entityId: string) => Promise<HaEntityState | null>
  /** 批量冷补全桥接：断线重连后一次 batch 请求补全 pinned/投影实体。 */
  getEnsureEntities: () => (entityIds: string[]) => Promise<HaEntityState[]>
  initStatesBatchSize: () => number
  largeEntityThreshold: () => number
  cachePersistBridge: EntityCachePersistBridge
  initLoadReadyBridge: EntityInitLoadReadyBridge
  /** 乐观更新桥接：WS 事件需回滚/确认时调用（创建后由 store 回填） */
  optimisticBridge?: {
    rollbackAllOptimistic: () => number
    confirmOptimisticAfterResync?: (reason?: string) => number
  }
}

/** WebSocket 连接、订阅与初始批次同步。 */
export function createEntityWsState(deps: EntityWsStateDeps) {
  const connected = ref(false)
  const reconnecting = ref(false)
  /**
   * 后端播报的 HA 连接状态（``ha_status`` 事件的最后一条）。
   *
   * ``unknown`` = 还没收到任何播报（刚打开页面 / 后端刚重启）。它与 ``reconnecting``
   * 分开维护：socket 层断开也会把 ``reconnecting`` 置真，但那时 HA 可能一直是好的。
   */
  const haStatus = ref<HaLinkStatus>('unknown')
  const haQueueDroppedTotal = ref(0)
  const lastQueueDropAt = ref<string | null>(null)

  const HA_DISCONNECT_DEBOUNCE_MS = () => getFrontendConfig().haDisconnectDebounceMs
  let haDisconnectTimer: ReturnType<typeof setTimeout> | null = null
  let resolveSocket: () => Socket | null = () => null

  function startHaDisconnectDebounce() {
    reconnecting.value = true
    if (haDisconnectTimer) clearTimeout(haDisconnectTimer)
    haDisconnectTimer = setTimeout(() => {
      haDisconnectTimer = null
      if (connected.value) {
        reconnecting.value = false
        return
      }
      const sock = resolveSocket()
      const ioReconnecting = (sock?.io as unknown as { _reconnecting?: boolean } | undefined)?._reconnecting === true
      if (sock?.connected || sock?.active || ioReconnecting) {
        reconnecting.value = true
        return
      }
      reconnecting.value = false
    }, HA_DISCONNECT_DEBOUNCE_MS())
  }

  function clearHaDisconnectDebounce() {
    if (haDisconnectTimer) {
      clearTimeout(haDisconnectTimer)
      haDisconnectTimer = null
    }
    reconnecting.value = false
  }

  /**
   * HA 状态主动核对：降级状态持续时向 ``/ha/health`` 补一次只读探活。
   *
   * 为什么需要：``ha_status`` 是纯事件式推送（后端只在状态**变化**时广播），只要漏掉
   * 一条 ``connected``（socket 抖动期间后端重启、页面刚连上时广播已发完），前端就会
   * 永远停在「正在重连 Home Assistant」，而实际上 HA 早就好了。这里用幂等探活兜底。
   *
   * 同一时刻只保留一个定时器/在途请求，避免每次状态事件都打一发请求。
   */
  const HA_STATUS_PROBE_DELAY_MS = 6000
  let haStatusProbeTimer: ReturnType<typeof setTimeout> | null = null
  let haStatusProbeInFlight = false

  function clearHaStatusProbe() {
    if (haStatusProbeTimer) {
      clearTimeout(haStatusProbeTimer)
      haStatusProbeTimer = null
    }
    haStatusProbeInFlight = false
  }

  function scheduleHaStatusProbe() {
    if (haStatusProbeTimer || haStatusProbeInFlight) return
    haStatusProbeTimer = setTimeout(() => {
      haStatusProbeTimer = null
      if (!deps.isAuthenticated()) return
      haStatusProbeInFlight = true
      fetchHaHealth({ timeout: 4000 })
        .then((response) => {
          if (response.data?.connected) {
            haStatus.value = 'connected'
            clearHaDisconnectDebounce()
            setConnected(true)
            deps.logger.info('[实体 WS] 状态核对确认 HA 已连接，收起重连提示')
          }
        })
        .catch(() => {
          // 探活失败（后端正好在重启 / 网络抖动）不做任何上升：横幅已经在了，
          // 下一次状态事件或下一次探活会给出权威答案。
        })
        .finally(() => {
          haStatusProbeInFlight = false
        })
    }, HA_STATUS_PROBE_DELAY_MS)
  }

  function setConnected(status: boolean): void {
    connected.value = status
  }

  /**
   * 会话世代：登出 / 清空实体 / socket 断开或重建时递增。
   *
   * 异步批次（REST normalize、关键域微任务等）在入口捕获 epoch，每个 await/微任务
   * 断点后校验；旧会话的迟到结果一律丢弃，避免写回上一账号的实体并落 IndexedDB。
   */
  let sessionEpoch = 0
  function bumpSessionEpoch(): number {
    sessionEpoch += 1
    return sessionEpoch
  }
  function getSessionEpoch(): number {
    return sessionEpoch
  }
  function clearAllEntitiesAndBumpEpoch(): void {
    bumpSessionEpoch()
    deps.clearAllEntities()
  }

  const { listeners: modeEventListeners, onHomeModeEvent } = createEntityModeEventRegistry()

  const {
    remoteNotifications,
    emitStateListeners,
    onStateChanged,
    addRemoteNotification,
    removeRemoteNotification,
    restoreRemoteNotification,
    clearRemoteNotifications,
  } = createEntitySubscriptionHelpers({ logger: deps.logger, perfStats: deps.perfStats })

  const {
    initStates,
    beginIncrementalInitialStates,
    mergeInitialStatesChunk,
    finishIncrementalInitialStates,
    countVisibleEntities,
    shouldAcceptEntitySnapshot,
    markEntityLoadReady,
  } = createEntityInitHelpers({
    entities: deps.entities,
    friendlyNamesMap: deps.friendlyNamesMap,
    totalCount: deps.totalCount,
    loading: deps.loading,
    entitiesCacheHydrated: deps.entitiesCacheHydrated,
    entitiesStale: deps.entitiesStale,
    entityLoadProgress: deps.entityLoadProgress,
    entityLoadPhase: deps.entityLoadPhase,
    entityVisible: deps.entityVisible,
    logger: deps.logger,
    initStatesBatchSize: deps.initStatesBatchSize,
    largeEntityThreshold: deps.largeEntityThreshold,
    scheduleRebuildDerived: deps.scheduleRebuildDerived,
    setConnected,
    clearAllEntities: clearAllEntitiesAndBumpEpoch,
    cancelPersistCacheTimer: () => deps.cachePersistBridge.cancelPersistCacheTimer(),
    persistEntityCacheNow: () => deps.cachePersistBridge.persistEntityCacheNow(),
    // 权限指纹（restrictions），变化时全量快照强制接受，清掉已无权查看的陈旧实体
    restrictionsVersion: () => {
      const auth = useAuthStore()
      return [...(auth.restrictions || [])].sort().join(',')
    },
  })
  deps.initLoadReadyBridge.markEntityLoadReady = markEntityLoadReady

  // WS 批量更新队列：非关键串行；关键域独立短队列，避免被 sensor 批次堵住
  let wsBatchApplyTail: Promise<void> = Promise.resolve()
  let wsCriticalApplyTail: Promise<void> = Promise.resolve()
  const CRITICAL_APPLY_DOMAINS = new Set<string>(WS_PUSH_CRITICAL_DOMAINS)

  // REST 全量 / WS initial_states 全量应用与 WS 增量互斥：
  // 全量清空重建同样串行进入 wsBatchApplyTail 队列，避免重连期间 REST 清空与 WS 增量并发，
  // 导致增量在清空窗口内丢失或状态被旧快照回退（增量丢失/状态回退）
  function initStatesQueued(list: HaEntityState[], opts?: EntityInitOptions): Promise<void> {
    const run = wsBatchApplyTail.then(() => initStates(list, opts))
    wsBatchApplyTail = run.catch((err) => {
      deps.logger.warn('[实体 WS] 全量实体应用失败', err)
      return undefined
    })
    return run
  }

  /** 前端 apply 延迟样本缓冲 → Socket `ha_sync_fe_latency` → 后端 /metrics */
  const feLatencySamples: Array<{ stage: string; ms: number }> = []
  let feLatencyFlushTimer: ReturnType<typeof setTimeout> | null = null

  function enqueueFeLatencySample(stage: 'fe_critical_apply' | 'fe_sensor_apply' | 'fe_e2e_apply', ms: number) {
    if (!Number.isFinite(ms) || ms < 0) return
    feLatencySamples.push({ stage, ms: Math.round(ms * 100) / 100 })
    if (feLatencySamples.length > 64) feLatencySamples.splice(0, feLatencySamples.length - 64)
    if (feLatencyFlushTimer != null) return
    feLatencyFlushTimer = setTimeout(() => {
      feLatencyFlushTimer = null
      flushFeLatencySamples()
    }, 2_000)
  }

  function recordFeE2eFromChanges(changes: WsDeltaChange[]) {
    const now = Date.now()
    let best: number | null = null
    for (const c of changes) {
      // 起点优先取 HA 事件时刻（changed_at）：这才是用户真正感知的端到端，
      // 包含 HA 自身处理 + 后端入站合并 + 广播 + 本端 apply。
      // changed_at 缺失（部分 delta / 本地乐观更新）才退回后端广播时刻 _pipelineTs。
      let startedAt = Number.NaN
      const changedAt = c?.changed_at
      if (typeof changedAt === 'string' && changedAt) startedAt = Date.parse(changedAt)
      if (!Number.isFinite(startedAt)) {
        const ts = Number(c?._pipelineTs)
        if (Number.isFinite(ts) && ts > 0) startedAt = ts
      }
      if (!Number.isFinite(startedAt)) continue
      const ms = now - startedAt
      if (ms < 0 || ms > 60_000) continue
      if (best == null || ms < best) best = ms
    }
    if (best != null) enqueueFeLatencySample('fe_e2e_apply', best)
  }

  function flushFeLatencySamples() {
    if (!feLatencySamples.length) return
    const sock = getSocket?.()
    if (!sock?.connected) {
      feLatencySamples.length = 0
      return
    }
    const batch = feLatencySamples.splice(0, 64)
    try {
      sock.emit('ha_sync_fe_latency', { samples: batch })
    } catch {
      /* 观测旁路，失败忽略 */
    }
  }

  let getSocket: () => Socket | null = () => null

  function updateStatesBatch(changes: WsDeltaChange[]): Promise<void> {
    const batchEpoch = sessionEpoch
    deps.perfStats.wsBatchCount++
    deps.perfStats.lastWsBatchSize = changes?.length ?? 0
    const critical: WsDeltaChange[] = []
    const rest: WsDeltaChange[] = []
    for (const change of changes ?? []) {
      const id = String(change?.entity_id || '')
      const domain = id.includes('.') ? id.slice(0, id.indexOf('.')) : ''
      if (CRITICAL_APPLY_DOMAINS.has(domain)) critical.push(change)
      else rest.push(change)
    }

    const applyCriticalChunk = () => {
      if (!critical.length) return
      if (batchEpoch !== sessionEpoch) return
      const t0 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()
      const normalized = normalizeWsBatchChangesSync(critical, deps.entities)
      applyEntityStatesBatch(deps.getStateUpdateDeps(), normalized)
      const ms = (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()) - t0
      deps.perfStats.criticalApplyCount++
      deps.perfStats.lastCriticalApplyMs = Math.round(ms * 100) / 100
      enqueueFeLatencySample('fe_critical_apply', ms)
      recordFeE2eFromChanges(critical)
    }

    const applyRestChunk = async () => {
      if (!rest.length) return
      if (batchEpoch !== sessionEpoch) return
      const t0 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()
      const ingestPort = getIngestWorkerPort()
      const normalized = ingestPort
        ? await ingestPort.normalizeWsBatchChanges(rest, deps.entities)
        : normalizeWsBatchChangesSync(rest, deps.entities)
      // normalize 可能走 Worker / 异步合并，期间若登出、清空或重连则丢弃整批结果。
      if (batchEpoch !== sessionEpoch) return
      applyEntityStatesBatch(deps.getStateUpdateDeps(), normalized)
      const ms = (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()) - t0
      deps.perfStats.lastSensorApplyMs = Math.round(ms * 100) / 100
      enqueueFeLatencySample('fe_sensor_apply', ms)
      recordFeE2eFromChanges(rest)
    }

    let criticalRun: Promise<void> = Promise.resolve()
    if (critical.length) {
      // 关键域仍走短队列，但必须等当前全量/REST 批次尾完成后再写：
      // 否则与 applyEntityListBatched 的 yield 窗口交错时，仍可能先于快照合并或被旧帧覆盖。
      criticalRun = wsCriticalApplyTail
        .then(() => wsBatchApplyTail)
        .then(() => {
          applyCriticalChunk()
        })
      wsCriticalApplyTail = criticalRun.catch((err) => {
        deps.logger.warn('[实体 WS] 关键批量应用失败', err)
        return undefined
      })
    }

    let restRun: Promise<void> = Promise.resolve()
    if (rest.length) {
      restRun = wsBatchApplyTail.then(() => applyRestChunk())
      wsBatchApplyTail = restRun.catch((err) => {
        deps.logger.warn('[实体 WS] 批量应用失败', err)
        return undefined
      })
    }

    return Promise.all([criticalRun, restRun]).then(() => undefined)
  }

  const socketTrack: EntitySocketTrack = { lastSocketEventAt: 0, lastEventId: 0, stateVersion: 0 }
  const wsConnectBridge = { ensure: (): void => undefined }
  const wsTransportEpoch = ref(0)

  const { fetchEntitiesFallback, fetchEntitiesChangedSince, bindVisibilityFallbackHandler } =
    createEntityRestFallbackHelpers({
      apiClient: deps.apiClient,
      entities: deps.entities,
      totalCount: deps.totalCount,
      connected,
      entitiesStale: deps.entitiesStale,
      entityVisible: deps.entityVisible,
      countVisibleEntities,
      shouldAcceptEntitySnapshot,
      initStates: initStatesQueued,
      initStatesBatchSize: deps.initStatesBatchSize,
      setConnected,
      scheduleRebuildDerived: deps.scheduleRebuildDerived,
      schedulePersistEntityCache: deps.schedulePersistEntityCache,
      ingestEntitySnapshot: deps.ingestEntitySnapshot,
      socketTrack,
      logger: deps.logger,
      isAuthenticated: deps.isAuthenticated,
      ensureWsConnected: () => wsConnectBridge.ensure(),
    })

  bindVisibilityFallbackHandler()

  /** 实体数据陈旧时刷新置顶实体 + 强制 REST 回退。 */
  function onEntitiesStale() {
    try {
      const layout = useLayoutStore()
      void refreshPinnedEntitiesAfterStale({ ensureEntities: deps.getEnsureEntities() }, layout.layoutConfig)
    } catch (err) {
      deps.logger.warn('[实体 WS] 过期后刷新置顶实体失败', err)
    }
    void fetchEntitiesFallback('entities_stale', { force: true, quiet: true })
  }

  const INITIAL_STATES_WAIT_MS = () => getFrontendConfig().initialStatesWaitMs ?? 8000
  const transport = createEntityTransport({
    logger: deps.logger,
    loading: deps.loading,
    totalCount: deps.totalCount,
    entities: deps.entities,
    track: socketTrack,
    getInitialStatesWaitMs: INITIAL_STATES_WAIT_MS,
    hydrateFromEntityCache: deps.hydrateFromEntityCache,
    fetchEntitiesFallback,
    isAuthenticated: deps.isAuthenticated,
    persistCacheDirty: deps.isPersistCacheDirty,
    persistEntityCacheNow: deps.persistEntityCacheNow,
    cancelPersistCacheTimer: deps.cancelPersistCacheTimer,
    clearHaDisconnectDebounce,
    clearHaStatusProbe,
    setConnected,
    refs: {
      loading: deps.loading,
      totalCount: deps.totalCount,
      reconnecting,
      haStatus,
      entitiesStale: deps.entitiesStale,
      haQueueDroppedTotal,
      lastQueueDropAt,
      entitiesCacheHydrated: deps.entitiesCacheHydrated,
      entitiesCacheSavedAt: deps.entitiesCacheSavedAt,
    },
    actions: {
      clearHaDisconnectDebounce,
      startHaDisconnectDebounce,
      scheduleHaStatusProbe,
      setConnected,
      fetchEntitiesFallback,
      requestSoftResync: async (_reason?: string) => {
        const ok = await fetchEntitiesChangedSince()
        if (ok) deps.entitiesStale.value = false
        return ok
      },
      /**
       * 实体目录变更后的轻量校准。
       *
       * 新增实体在 REST 增量里必然出现（它们的 ``last_updated`` 是新的），所以先走增量；
       * 「删除」与「注册表整体刷新」在增量里可能看不到（被删的实体不会再被返回），
       * 这一步退回整表（quiet：不闪加载态，也不弹错误）。
       */
      refreshEntityCatalog: async (reason?: string) => {
        const incremental = await fetchEntitiesChangedSince()
        if (incremental) return true
        return fetchEntitiesFallback(reason || '实体目录变更', { force: true, quiet: true })
      },
      initStates: (list, opts) => {
        void initStatesQueued(list, opts)
      },
      beginIncrementalInitialStates,
      mergeInitialStatesChunk: (list, token, expected) => mergeInitialStatesChunk(list, token as number, expected),
      finishIncrementalInitialStates: (token, expected) => finishIncrementalInitialStates(token as number, expected),
      onEntitiesStale,
      rollbackAllOptimistic: () => deps.optimisticBridge?.rollbackAllOptimistic?.() ?? 0,
      confirmOptimisticAfterResync: (reason?: string) =>
        deps.optimisticBridge?.confirmOptimisticAfterResync?.(reason) ?? 0,
      updateStatesBatch: (changes) => {
        void updateStatesBatch(changes as unknown as WsDeltaChange[])
      },
      scheduleRebuildDerived: deps.scheduleRebuildDerived,
      schedulePersistEntityCache: deps.schedulePersistEntityCache,
      entityVisible: deps.entityVisible,
      addRemoteNotification,
      refreshSecurityPanelFromSocket,
      applySecurityModeFromSocket,
      applySecurityEntryPendingFromSocket,
      applySecurityEntryResolvedFromSocket,
      refreshNotificationsFromSocket,
      refreshEventLogFromSocket,
      appNotify: (message, type) => appNotify(message, type as NotifyType | undefined),
    },
    listeners: modeEventListeners,
    onTransportReady: () => {
      wsTransportEpoch.value++
      bumpSessionEpoch()
      const sock = transport.getSocket()
      if (sock) {
        sock.on('disconnect', () => {
          bumpSessionEpoch()
        })
      }
    },
  })
  const { connect } = transport
  const rawDisconnect = transport.disconnect
  function disconnect() {
    bumpSessionEpoch()
    rawDisconnect()
  }
  getSocket = transport.getSocket
  resolveSocket = getSocket

  /** 确保 WS 已连接：未认证时跳过；socket 已连接或正在重连时跳过；否则触发 connect。 */
  function ensureWsConnected() {
    if (!deps.isAuthenticated()) return
    const sock = getSocket()
    if (sock) {
      if (!sock.connected && sock.active) return
      if (socketTransportIsAlive(sock)) return
      // `connected === true` 但底层 engine 已不在 open：这是 bfcache 冻结 / 长时间后台
      // 被浏览器掐断后的陈旧对象。不重建的话事件永远不再来，而 UI 仍显示「已连接」。
      disconnect()
    }
    connect()
  }

  function socketTransportIsAlive(sock: Socket): boolean {
    if (!sock.connected) return false
    const engineReadyState = (sock.io as { engine?: { readyState?: string } | null } | undefined)?.engine?.readyState
    return !engineReadyState || engineReadyState === 'open' || engineReadyState === 'opened'
  }
  wsConnectBridge.ensure = ensureWsConnected

  // bfcache（前进 / 后退缓存）交接：冻结前主动断开、恢复后立刻重连。
  //
  // 不接管的话浏览器会在冻结瞬间硬断 Socket.IO 的 WebSocket，控制台留一条
  // `WebSocket connection to … failed: Page entered Back-Forward Cache`；更要命的是冻结期间
  // 定时器全部停摆，socket.io 的 ping 与 reconnection 退避都不推进，恢复后只能等下一轮超时
  // 才可能重连。两次注册都属于页面生命周期单例（与 wsState 同寿命），无需解绑。
  onPageCacheSuspend(() => disconnect())
  onPageCacheResume(() => ensureWsConnected())

  /** 认证变化后重连：清空缓存状态、清空实体、断开并重新连接。 */
  function reconnectForAuthChange() {
    bumpSessionEpoch()
    deps.entitiesCacheHydrated.value = false
    deps.entitiesCacheSavedAt.value = null
    deps.cancelPersistCacheTimer()
    clearAllEntitiesAndBumpEpoch()
    // 登出（而不是登录）才清 IDB 分片：共享墙面板换人时，上一账号的实体名/状态/属性
    // 仍能从 ``homeos_entity_cache`` 读出来；同时避免「用户 × 限制组合」的分片只增不减。
    if (!deps.isAuthenticated?.()) {
      void deps.cachePersistBridge.clearPersistedEntityCacheForLogout()
    }
    disconnect()
    connect()
  }

  return {
    connected,
    reconnecting,
    haStatus,
    haQueueDroppedTotal,
    lastQueueDropAt,
    setConnected,
    initStates: initStatesQueued,
    updateStatesBatch,
    emitStateListeners,
    onStateChanged,
    remoteNotifications,
    addRemoteNotification,
    removeRemoteNotification,
    restoreRemoteNotification,
    clearRemoteNotifications,
    fetchEntitiesFallback,
    connect,
    disconnect,
    getSocket,
    reconnectForAuthChange,
    ensureWsConnected,
    wsTransportEpoch,
    getSessionEpoch,
    onHomeModeEvent,
  }
}
