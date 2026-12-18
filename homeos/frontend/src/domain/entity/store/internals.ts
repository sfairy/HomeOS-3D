import { type Ref, reactive, ref, toRaw } from 'vue'
import type { Socket } from 'socket.io-client'
import { useLayoutStore } from '@/domain/layout/store/layout.store'
import { useAuthStore } from '../../auth/store'
import { refreshPinnedEntitiesAfterStale } from './entity-factories'
import { type EntityStateUpdateDeps, applyEntityStatesBatch } from './ws'
import { type WsDeltaChange, isStaleState, normalizeWsBatchChangesSync } from '@/domain/entity/state'
import { normalizeWsBatchChanges } from '@/workers/entity-ws-ingest-bridge'
import {
  appNotify,
  applySecurityEntryPendingFromSocket,
  applySecurityEntryResolvedFromSocket,
  applySecurityModeFromSocket,
  refreshEventLogFromSocket,
  refreshNotificationsFromSocket,
  refreshSecurityPanelFromSocket,
} from '@/kernel/bridge/store-bridge'
import { getFrontendConfig, getWsPushPublicConfig } from '@/kernel/config/frontend-config.store'
import { onPageCacheResume, onPageCacheSuspend } from '@/kernel/page-cache-lifecycle'
import { WS_PUSH_CRITICAL_DOMAINS, getEntityDomain } from '@homeos/shared'
import {
  createEntityInitHelpers,
  createEntityModeEventRegistry,
  createEntityRestFallbackHelpers,
  createEntitySubscriptionHelpers,
  createEntityTransport,
} from '@/domain/entity/store/entity-factories'
import type {
  DerivedSnapshotTargets,
  EntitiesMap,
  EntityActionsDeps,
  EntityDerivedDeps,
  EntityInitOptions,
  EntityLoadPhase,
  EntityPatch,
  EntityPerfStats,
  EntitySocketTrack,
  EntityStoreLogger,
  HaEntityState,
  HaLinkStatus,
} from '@/kernel/entity'
import { fetchHaHealth } from '@/domain/api/entities'
import type { NotifyType } from '@/kernel/notify-types'
import { getApiErrorMessage } from '@/kernel/core/error-message'
import { randomUUID } from '@/kernel/core/random-uuid'
import { predictOptimistic } from '@/domain/entity/store/optimistic'
import { optimisticExpectationSatisfied } from '@/domain/entity/store/optimistic-expectation'
import { HA_OFFLINE_DANGEROUS_CONTROL_MSG, blockDangerousHaServiceWhenOffline } from '@/kernel/ha'
import { useChromeStore } from '../../../kernel/ui/chrome-store'
import { fetchEntityById } from '@/domain/entity/cold-fetch'
import { describeControlOutcome, resolveControlNotice } from '@/domain/entity/store/control-outcome'
import type { ControlOutcome, ControlPayload } from '@/domain/entity/store/control-outcome'
import {
  buildEntityCacheKey,
  clearEntityCache,
  entityCacheShardToken,
  getEntityCacheSaveDebounceMs,
  isEntityCacheEnabled,
  loadEntityCache,
  saveEntityCacheShards,
} from '@/domain/entity/idb-cache'
import { partitionEntitiesForCacheHydrate } from '@/domain/entity/sync-guards'
import type { UILayoutConfig } from '@/kernel/layout-config'
import {
  bumpDomainEpochs,
  createEntityDerivedRebuilder,
  filterDerivedPatchesForRoute,
  getRouteDerivedDebounceMultiplier,
} from '@/domain/entity/derived'
import {
  applyDerivedSnapshot,
  applyDerivedSnapshotPatch,
  invalidateDerivedWorkerBaseline,
  patchDerivedSnapshotViaWorker,
  rebuildDerivedSnapshotViaWorker,
} from '@/workers/entity-derived-bridge'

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
    clearAllEntities: deps.clearAllEntities,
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
      const t0 = typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now()
      const normalized = await normalizeWsBatchChanges(rest, deps.entities)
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
    },
  })
  const { connect, disconnect } = transport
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
    deps.entitiesCacheHydrated.value = false
    deps.entitiesCacheSavedAt.value = null
    deps.cancelPersistCacheTimer()
    deps.clearAllEntities()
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
    onHomeModeEvent,
  }
}

/* ------------------------------------------------------------------
 * createEntityActions
 * ------------------------------------------------------------------ */

function notifyControlOutcome(payload: ControlPayload, outcome: ControlOutcome): void {
  const notice = resolveControlNotice(payload, outcome)
  if (notice) useChromeStore().notify(notice.message, notice.level)
}

interface PendingCall {
  promise: Promise<unknown>
  time: number
}

/** 状态取反类服务（toggle 等）不可去重：连点两次的语义是「开→关」，合并后会吞掉第二次操作。 */
function isToggleLikeService(service: string): boolean {
  return service === 'toggle' || service === 'media_play_pause' || service.endsWith('_toggle')
}

function shouldDedupeServiceCall(service: string): boolean {
  return !isToggleLikeService(service)
}

/** 创建 HA 服务调用（乐观更新 + 去重 + 离线拦截）与天气预报动作集合。 */
export function createEntityActions(deps: EntityActionsDeps) {
  const pendingCalls = new Map<string, PendingCall>()
  const pendingEntityIds = reactive(new Set<string>())
  const pendingEntityRefCount = new Map<string, number>()
  const forecastFailUntil = new Map<string, number>()
  const FORECAST_FAIL_COOLDOWN_MS = 10 * 60 * 1000

  function addPendingEntity(entityId: string) {
    pendingEntityRefCount.set(entityId, (pendingEntityRefCount.get(entityId) || 0) + 1)
    pendingEntityIds.add(entityId)
  }

  function settleOptimistic(entityId: string): void {
    if (!deps.optimisticState?.has(entityId)) return
    deps.clearOptimistic?.(entityId)
    const current = deps.entities[entityId]
    if (current?._optimistic) {
      const settled: HaEntityState = { ...current }
      delete settled._optimistic
      deps.entities[entityId] = settled
    }
  }

  /**
   * REST 确认：拿到的服务端真值与乐观预测一致时，结清乐观态（REST 与 WS 推送一样是确认来源）。
   */
  function confirmOptimisticFromRest(entityId: string, fetched: HaEntityState): void {
    const entry = deps.optimisticState?.get(entityId)
    if (!entry) return
    if (!optimisticExpectationSatisfied(entry.expected, fetched)) return
    settleOptimistic(entityId)
  }

  function removePendingEntity(entityId: string) {
    const next = (pendingEntityRefCount.get(entityId) || 1) - 1
    if (next <= 0) {
      pendingEntityRefCount.delete(entityId)
      pendingEntityIds.delete(entityId)
    } else {
      pendingEntityRefCount.set(entityId, next)
    }
  }

  /**
   * 服务调用后从 REST 拉取最新实体状态。
   *
   * - 乐观态仍挂着时必须确认（F10）：WS 回显丢失时 TTL 到期会把 UI 假恢复成点控前状态。
   * - 乐观态已结清（verified / WS）则不必再打；coldOnDemand 路径始终拉取。
   * - 按 state + last_changed/last_updated 判断是否真实变化以避免无意义覆盖
   * - 覆盖缓存时同步维护派生索引与投影，仅更新缓存不派发监听器（避免与乐观/WS 重复）
   */
  async function refreshEntityAfterService(entityId: string, didOptimistic: boolean): Promise<void> {
    if (typeof entityId !== 'string' || !entityId) return
    const coldOnDemand = getWsPushPublicConfig()?.coldEntityOnDemand
    const stillOptimistic = !!deps.optimisticState?.has(entityId)
    if (didOptimistic && !coldOnDemand && !stillOptimistic) return
    try {
      const fetched = (await fetchEntityById(entityId, { refresh: true })) as HaEntityState | null | undefined
      if (!fetched?.entity_id || fetched.entity_id !== entityId) return
      confirmOptimisticFromRest(entityId, fetched)
      const prev = deps.entities[entityId] ?? null
      if (prev) {
        const prevStamp = prev.last_updated ?? prev.last_changed
        const nextStamp = fetched.last_updated ?? fetched.last_changed
        if (prev.state === fetched.state && prevStamp && nextStamp && prevStamp === nextStamp) {
          return
        }
        // 请求在飞行途中可能已有更新的 WS 推送落地：此时 REST 结果是旧帧，
        // 直接写会回退界面，而 HA 不会为这个值再推一次。
        if (isStaleState(nextStamp, prev)) return
      }
      deps.entities[entityId] = fetched
      deps.patchDerivedChanges?.([{ entity_id: entityId, oldEntity: prev, newEntity: fetched }])
      deps.patchProjectionsFromChanges?.([{ entity_id: entityId }])
      deps.bumpEntityStateRevision?.(entityId)
    } catch (error) {
      deps.logger.debug(`服务后 REST 刷新状态失败 ${entityId}:`, error)
    }
  }

  /**
   * 调用 HA 服务（POST /services/call）。
   * @param domain HA 域（light / climate / cover 等）
   * @param service HA service 名（turn_on / turn_off / set_temperature 等）
   * @param entityId 实体完整 ID
   * @param serviceData service 参数对象
   * @param returnResponse 是否要求返回响应（true 时跳过权限校验与乐观更新）
   * @param options.quiet 是否静默（不弹 toast）
   * @returns 后端响应数据
   */
  async function callService(
    domain: string,
    service: string,
    entityId: string,
    serviceData: Record<string, unknown> | null | undefined,
    returnResponse: boolean,
    options: { quiet?: boolean } = {},
  ): Promise<unknown> {
    const { quiet = false } = options
    if (blockDangerousHaServiceWhenOffline(deps.isHaConnected(), domain, service, entityId)) {
      throw new Error(HA_OFFLINE_DANGEROUS_CONTROL_MSG)
    }
    if (typeof entityId === 'string' && entityId && !returnResponse && !deps.isEntityAllowed(entityId)) {
      throw new Error('当前账户无权操作该设备')
    }
    const dedupKey = `${domain}.${service}.${entityId}.${JSON.stringify(serviceData || {})}`
    const idempotencyKey = randomUUID()
    const existing = shouldDedupeServiceCall(service) ? pendingCalls.get(dedupKey) : undefined
    if (existing && Date.now() - existing.time < deps.callDedupWindowMs()) {
      return existing.promise
    }

    if (typeof entityId === 'string' && entityId) {
      addPendingEntity(entityId)
    }

    let didOptimistic = false
    if (typeof entityId === 'string' && entityId && !returnResponse) {
      const predicted = predictOptimistic(domain, service, entityId, serviceData, deps.entities[entityId])
      // 预测与现值相同 = 这一次调用没有可等的东西（典型：批量「全部关闭」里那些本来就关着的灯）。
      // HA 不会为「状态没变」推 state_changed，若照样建立乐观态，TTL 到期必然误报一次「未收到确认」。
      if (predicted && !optimisticExpectationSatisfied(predicted, deps.entities[entityId])) {
        deps.applyOptimistic(entityId, predicted)
        didOptimistic = true
      }
    }

    const callPromise = (async () => {
      try {
        const res = await deps.apiClient.post('/services/call', {
          domain,
          service,
          entity_id: entityId,
          data: serviceData || {},
          return_response: returnResponse || false,
          idempotency_key: idempotencyKey,
        })
        const payload = res.data as ControlPayload | null
        const outcome = describeControlOutcome(payload)
        if (didOptimistic && outcome.shouldRollback) deps.rollbackOptimistic(entityId)
        // 响应已返回、且后端确认（verified !== false）：确认窗口从这一刻起算，
        // 而不是从点击时刻 —— 云端设备的往返本来就吃掉了预算。
        if (didOptimistic && !outcome.shouldRollback) deps.touchOptimistic?.(entityId)
        if (didOptimistic && payload?.verified === true) settleOptimistic(entityId)
        if (!quiet && payload) notifyControlOutcome(payload, outcome)
        const skipped = outcome.skipped
        if (typeof entityId === 'string' && entityId && !returnResponse && !skipped) {
          setTimeout(
            () => {
              void refreshEntityAfterService(entityId, didOptimistic)
            },
            didOptimistic ? 600 : 350,
          )
        }
        return res.data
      } catch (e: unknown) {
        if (didOptimistic) deps.rollbackOptimistic(entityId)
        pendingCalls.delete(dedupKey)
        if (!quiet) {
          if (didOptimistic) useChromeStore().notify('指令下发失败，已恢复', 'error')
          const err = e as { response?: { data?: unknown } }
          deps.logger.error('服务调用失败', err.response?.data || e)
        }
        throw e
      } finally {
        if (typeof entityId === 'string' && entityId) {
          removePendingEntity(entityId)
        }
        setTimeout(() => pendingCalls.delete(dedupKey), deps.callDedupWindowMs())
      }
    })()

    pendingCalls.set(dedupKey, { promise: callPromise, time: Date.now() })
    return callPromise
  }

  /**
   * 批量预检：把条目分成「可以下发」与「客户端已拦截」两组。
   * 离线高风险拦截与权限校验仍在客户端先做一遍 —— 整批提交后由服务端拒绝会更慢，
   * 而且失败原因混在批量结果里不易定位。
   */
  function splitBatchByPreflight(items: BatchControlItem[]) {
    const usable: Array<BatchControlItem & { index: number }> = []
    const preflight: Array<{ index: number; entityId: string; error: string }> = []
    items.forEach((item, index) => {
      const blocked = preflightBlockReason(item)
      if (blocked) {
        preflight.push({ index, entityId: item.entityId, error: blocked })
        return
      }
      usable.push({ ...item, index })
    })
    return { usable, preflight }
  }

  function preflightBlockReason(item: BatchControlItem): string | null {
    if (blockDangerousHaServiceWhenOffline(deps.isHaConnected(), item.domain, item.service, item.entityId)) {
      return HA_OFFLINE_DANGEROUS_CONTROL_MSG
    }
    return deps.isEntityAllowed(item.entityId) ? null : '当前账户无权操作该设备'
  }

  interface BatchControlItem {
    domain: string
    service: string
    entityId: string
    serviceData?: Record<string, unknown> | null
  }

  interface BatchControlSummary {
    total: number
    ok: number
    failed: number
    results: Array<{ index: number; entityId?: string; ok: boolean; error?: string }>
  }

  /**
   * 批量下发（POST /services/batch）。
   *
   * 与「逐个 callService + Promise.allSettled」的区别：
   * - 服务端限并发（默认 4），不会一次打出门店数量的并发请求；
   * - 逐项结果可枚举，部分失败不会让界面只看到一个笼统的「失败」；
   * - 每个实体只发一条命令，避免连点在同一实体上堆叠。
   *
   * @param items 条目列表
   * @param options.quiet 是否静默（不弹汇总 toast）
   * @param options.concurrency 服务端并发上限（1–16）
   * @param options.cancelOnError 第一条失败后是否停止后续下发
   * @returns 汇总（total / ok / failed / results）
   */
  async function callServiceBatch(
    items: BatchControlItem[],
    options: { quiet?: boolean; concurrency?: number; cancelOnError?: boolean } = {},
  ): Promise<BatchControlSummary> {
    const { quiet = false } = options
    const { usable, preflight } = splitBatchByPreflight(items)

    if (!usable.length) {
      if (!quiet && preflight.length) useChromeStore().notify('批量操作全部被拦截', 'warning')
      return {
        total: items.length,
        ok: 0,
        failed: preflight.length,
        results: preflight.map((item) => ({ ...item, ok: false })),
      }
    }

    const optimistic = applyBatchOptimistic(usable)

    try {
      const res = await deps.apiClient.post('/services/batch', {
        items: usable.map((item) => ({
          domain: item.domain,
          service: item.service,
          entity_id: item.entityId,
          data: item.serviceData || {},
        })),
        concurrency: options.concurrency,
        cancelOnError: options.cancelOnError,
      })
      const payload = res.data as { results?: BatchControlSummary['results'] } | null
      const results = mapBatchResults(payload?.results, usable)
      settleBatchOptimistic(results, usable, optimistic)
      return summarizeBatch(items.length, results, preflight, quiet)
    } catch (e: unknown) {
      rollbackBatchOptimistic(usable, optimistic)
      if (!quiet) useChromeStore().notify('批量操作失败，已全部恢复', 'error')
      deps.logger.error('批量服务调用失败', e)
      throw e
    } finally {
      for (const item of usable) removePendingEntity(item.entityId)
    }
  }

  function summarizeBatch(
    total: number,
    results: BatchControlSummary['results'],
    preflight: Array<{ index: number; entityId: string; error: string }>,
    quiet: boolean,
  ): BatchControlSummary {
    const failed = results.filter((row) => !row.ok).length + preflight.length
    const merged = [...results, ...preflight.map((item) => ({ ...item, ok: false }))].sort((a, b) => a.index - b.index)
    if (!quiet && failed > 0) {
      useChromeStore().notify(`批量操作完成：${total - failed} 成功 / ${failed} 失败`, 'warning')
    }
    return { total, ok: total - failed, failed, results: merged }
  }

  function rollbackBatchOptimistic(
    usable: Array<BatchControlItem & { index: number }>,
    optimistic: Map<number, boolean>,
  ): void {
    for (const item of usable) {
      if (optimistic.get(item.index) === true) deps.rollbackOptimistic(item.entityId)
    }
  }

  function applyBatchOptimistic(usable: Array<BatchControlItem & { index: number }>) {
    const optimistic = new Map<number, boolean>()
    for (const item of usable) {
      const predicted = predictOptimistic(
        item.domain,
        item.service,
        item.entityId,
        item.serviceData,
        deps.entities[item.entityId],
      )
      if (predicted && !optimisticExpectationSatisfied(predicted, deps.entities[item.entityId])) {
        deps.applyOptimistic(item.entityId, predicted)
        optimistic.set(item.index, true)
      }
      addPendingEntity(item.entityId)
    }
    return optimistic
  }

  /** 服务端 index 是本批提交里的下标（预检拦截不在其中），必须映射回调用方原始下标。 */
  function mapBatchResults(
    rows: BatchControlSummary['results'] | undefined,
    usable: Array<BatchControlItem & { index: number }>,
  ): BatchControlSummary['results'] {
    return (rows || []).map((row) => ({
      ...row,
      index: usable[row.index]?.index ?? row.index,
      entityId: row.entityId ?? usable[row.index]?.entityId,
    }))
  }

  function settleBatchOptimistic(
    results: BatchControlSummary['results'],
    usable: Array<BatchControlItem & { index: number }>,
    optimistic: Map<number, boolean>,
  ): void {
    const byIndex = new Map(results.map((row) => [row.index, row]))
    for (const item of usable) {
      const row = byIndex.get(item.index)
      const didOptimistic = optimistic.get(item.index) === true
      if (!row || row.ok === false) {
        if (didOptimistic) deps.rollbackOptimistic(item.entityId)
        continue
      }
      if (didOptimistic) deps.touchOptimistic?.(item.entityId)
    }
  }

  /**
   * 从原始响应中解析天气预报道组。
   * @param entityId 天气实体 ID
   * @param raw 原始响应数据
   */
  function parseForecastPayload(entityId: string, raw: unknown): unknown[] {
    if (!raw) return []
    const responseData =
      (raw as { response?: Record<string, unknown> }).response ||
      (raw as { service_response?: Record<string, unknown> }).service_response ||
      raw
    const entityData = (responseData as Record<string, unknown>)[entityId] || responseData
    if (entityData && Array.isArray((entityData as { forecast?: unknown[] }).forecast)) {
      return (entityData as { forecast: unknown[] }).forecast
    }
    if (Array.isArray(entityData)) return entityData
    if (Array.isArray(raw)) return raw
    return []
  }

  /**
   * 获取天气预报数组（调用 weather.get_forecasts）。
   * 冷却期内（10 分钟）直接跳过；实体 attributes.forecast 已有数据则复用。
   */
  async function fetchForecasts(entityId: string, type = 'daily'): Promise<void> {
    if (!entityId || !deps.isAuthenticated()) return

    const failUntil = forecastFailUntil.get(`${entityId}:${type}`)
    if (failUntil && Date.now() < failUntil) return

    if (!deps.forecasts[entityId]?.length) {
      const attrForecast = deps.entities[entityId]?.attributes?.forecast
      if (Array.isArray(attrForecast) && attrForecast.length > 0) {
        deps.forecasts[entityId] = attrForecast as unknown[]
        return
      }
    }

    try {
      const result = (await callService('weather', 'get_forecasts', entityId, { type }, true, {
        quiet: true,
      })) as { data?: unknown } | undefined
      const forecastArray = parseForecastPayload(entityId, result?.data)
      if (forecastArray.length > 0) {
        deps.forecasts[entityId] = forecastArray
        forecastFailUntil.delete(`${entityId}:${type}`)
      }
    } catch (e: unknown) {
      forecastFailUntil.set(`${entityId}:${type}`, Date.now() + FORECAST_FAIL_COOLDOWN_MS)
      const ax = e as { code?: string; message?: string; response?: { data?: unknown } }
      const msg = getApiErrorMessage(e, '')
      const timedOut =
        ax.code === 'ECONNABORTED' ||
        /timeout|超时/i.test(String(ax.message || '')) ||
        /timeout|超时/i.test(String(msg))
      if (timedOut) {
        deps.logger.warn(`天气预报超时(${entityId}),10 分钟内不再重试(多为 HA 断连或响应慢)`)
      } else {
        deps.logger.warn(`获取 ${entityId} 预报失败:${msg || '未知错误'}`, ax.response?.data)
      }
    }
  }

  function isEntityCallPending(entityId: string): boolean {
    return !!entityId && pendingEntityIds.has(entityId)
  }

  return {
    callService,
    callServiceBatch,
    fetchForecasts,
    isEntityCallPending,
    pendingEntityIds,
  }
}

/* ------------------------------------------------------------------
 * createEntityCacheHelpers
 * ------------------------------------------------------------------ */

/** 懒加载最小实体数：缓存总数 ≥ 此值且 deferred 非空时启用懒加载分流。 */
const CACHE_LAZY_HYDRATE_MIN = 400
const FULL_SNAPSHOT_DIRTY_RATIO = 0.8
/** 缓存持久化最小写入间隔（毫秒）：防止高频状态推送导致 IDB 频繁写放大。 */
const MIN_PERSIST_INTERVAL_MS = 30_000

interface EntityCacheInitOptions {
  fromCache?: boolean
  force?: boolean
  deferredRemainder?: HaEntityState[]
}

interface EntityCacheDeps {
  entities: EntitiesMap
  entitiesCacheHydrated: Ref<boolean>
  entitiesCacheSavedAt: Ref<number | null>
  currentEntityCacheKey: () => string
  initStates: (list: HaEntityState[], opts?: EntityCacheInitOptions) => void
  getLayoutConfig?: () => UILayoutConfig | undefined
  logger: {
    debug: (message: string, ...args: unknown[]) => void
    info: (message: string, ...args: unknown[]) => void
  }
}

/** 持久化定时器句柄：null 表示无；-1 表示使用 requestIdleCallback 占位。 */
type PersistTimer = ReturnType<typeof setTimeout> | null | -1

/** @returns 持久化、读取、定时器与脏标志管理函数集合。 */
export function createEntityCacheHelpers(deps: EntityCacheDeps) {
  let persistCacheTimer: PersistTimer = null
  let persistCacheDirty = false
  let dirtyEntityIds = new Set<string>()
  /** 脏集合变更代数：异步写入期间若有新变更，则写入完成后不得误清空新脏标记。 */
  let dirtyGeneration = 0
  /**
   * 最近一次真正写过 / 读过的缓存隔离键。
   *
   * 登出时 ``deps.currentEntityCacheKey()`` 已经变成 ``anonymous|…``（auth 先清空再通知），
   * 用它去清分片等于什么都没清 —— 上一账号的实体名/状态/属性仍躺在 IDB 里，
   * 共享墙面板换人可直接读出（隐私残留），且每个「用户 × 限制组合」的分片只增不减。
   */
  let lastWrittenCacheKey: string | null = null
  /** 上次缓存持久化成功时间戳，用于最小写入间隔节流（0 表示尚未写入过）。 */
  let lastPersistAt = 0

  function markEntityCacheDirty(entityId: string) {
    if (entityId) dirtyEntityIds.add(entityId)
    dirtyGeneration += 1
    persistCacheDirty = true
  }

  /**
   * 收集本次需持久化的实体数据（按「域 + 稳定桶」分片）。
   * 增量路径只重写包含脏实体的桶；全量路径覆盖所有桶并可清理过期分片。
   */
  function collectEntitiesForPersist(): { shards: Record<string, HaEntityState[]>; fullSnapshot: boolean } | null {
    const raw = toRaw(deps.entities)
    const totalKeys = Object.keys(raw).length
    const dirtyRatio = totalKeys ? dirtyEntityIds.size / totalKeys : 0
    const fullSnapshot = !(dirtyEntityIds.size > 0 && dirtyRatio < FULL_SNAPSHOT_DIRTY_RATIO)
    let targetTokens: Set<string> | null = null
    if (!fullSnapshot) {
      targetTokens = new Set<string>()
      for (const id of dirtyEntityIds) {
        const domain = getEntityDomain(id)
        if (domain) targetTokens.add(entityCacheShardToken(domain, id))
      }
      if (!targetTokens.size) return null
    }
    const shards: Record<string, HaEntityState[]> = {}
    for (const key in raw) {
      const e = raw[key]
      if (!e || e._optimistic) continue
      const domain = getEntityDomain(key)
      if (!domain) continue
      const token = entityCacheShardToken(domain, key)
      if (targetTokens && !targetTokens.has(token)) continue
      ;(shards[token] ??= []).push(e)
    }
    if (targetTokens) {
      // 脏桶中已无实体（含实体删除 / 仅剩乐观态）：写入空数组以删除该桶残留分片
      for (const token of targetTokens) {
        if (shards[token] === undefined) shards[token] = []
      }
      return { shards, fullSnapshot: false }
    }
    return Object.keys(shards).length ? { shards, fullSnapshot: true } : null
  }

  /** 立即持久化实体缓存到 IDB；失败仅调试日志，不阻塞主流程。 */
  async function persistEntityCacheNow() {
    if (!isEntityCacheEnabled()) return
    try {
      const snapshot = collectEntitiesForPersist()
      if (!snapshot) return
      const startedGeneration = dirtyGeneration
      const cacheKey = deps.currentEntityCacheKey()
      lastWrittenCacheKey = cacheKey
      const ok = await saveEntityCacheShards(cacheKey, snapshot.shards, {
        fullSnapshot: snapshot.fullSnapshot,
      })
      if (ok) {
        deps.entitiesCacheSavedAt.value = Date.now()
        lastPersistAt = Date.now()
        if (dirtyGeneration === startedGeneration) dirtyEntityIds.clear()
      }
    } catch (e) {
      const err = e as { message?: string }
      deps.logger.debug('实体缓存写入失败', err?.message || e)
    }
  }

  function cancelPersistCacheTimer() {
    if (persistCacheTimer && persistCacheTimer !== -1) {
      clearTimeout(persistCacheTimer)
    }
    persistCacheTimer = null
    persistCacheDirty = false
  }

  /**
   * 丢弃全部脏实体标记（整表清空 / 账号切换时调用）。
   *
   * 不清的话，下一个账号第一次增量持久化会带着上一账号的 id 去算「脏域」，
   * 于是写出若干「空数组分片」——分片层把空数组解释成「删除该域」，会把新账号
   * 尚未落盘的分片一起删掉。
   */
  function clearDirtyEntities() {
    dirtyEntityIds = new Set<string>()
    dirtyGeneration += 1
    persistCacheDirty = false
  }

  /**
   * 登出 / 账号切换：删掉上一个账号写下的实体缓存分片。
   * 键用「最近一次真写过的那份」而不是当前的 ``currentEntityCacheKey()`` —— 走到这里时 auth 已经清空。
   */
  async function clearPersistedEntityCacheForLogout(): Promise<boolean> {
    const cacheKey = lastWrittenCacheKey
    lastWrittenCacheKey = null
    dirtyEntityIds = new Set<string>()
    dirtyGeneration += 1
    persistCacheDirty = false
    if (!cacheKey) return false
    return clearEntityCache(cacheKey)
  }

  /**
   * 调度一次持久化：30s 最小间隔节流 + requestIdleCallback 优先。
   * 已挂起定时器时直接返回合并多次推送；显式调用 persistEntityCacheNow 不受最小间隔限制。
   */
  function schedulePersistEntityCache() {
    if (!isEntityCacheEnabled()) return
    persistCacheDirty = true
    if (persistCacheTimer) return
    const run = () => {
      persistCacheTimer = null
      if (!persistCacheDirty) return
      const remainingWait = lastPersistAt + MIN_PERSIST_INTERVAL_MS - Date.now()
      if (remainingWait > 0) {
        persistCacheTimer = setTimeout(run, remainingWait)
        return
      }
      persistCacheDirty = false
      persistEntityCacheNow().catch((e) => {
        const err = e as { message?: string }
        deps.logger.debug('实体缓存定时写入失败', err?.message || e)
      })
    }
    if (typeof requestIdleCallback === 'function') {
      persistCacheTimer = -1
      requestIdleCallback(run, { timeout: 2500 })
    } else {
      persistCacheTimer = setTimeout(run, getEntityCacheSaveDebounceMs())
    }
  }

  /**
   * 从 IDB 缓存恢复实体到内存。
   * 缓存大小 ≥ CACHE_LAZY_HYDRATE_MIN 时启用懒加载分流（priority + deferred idle 补全）。
   */
  async function hydrateFromEntityCache(): Promise<boolean> {
    if (!isEntityCacheEnabled()) return false
    try {
      const snapshot = await loadEntityCache(deps.currentEntityCacheKey())
      if (!snapshot?.entities?.length) return false

      const layoutConfig = deps.getLayoutConfig?.()
      const { priority, deferred } = partitionEntitiesForCacheHydrate(snapshot.entities, layoutConfig)
      const useLazy =
        deferred.length > 0 &&
        priority.length < snapshot.entities.length &&
        snapshot.entities.length >= CACHE_LAZY_HYDRATE_MIN

      if (useLazy) {
        deps.initStates(priority, { fromCache: true, force: true, deferredRemainder: deferred })
        deps.entitiesCacheSavedAt.value = snapshot.savedAt
        deps.logger.info(`IndexedDB 优先恢复 ${priority.length} 个实体,${deferred.length} 个 idle 补全`)
        return true
      }

      deps.initStates(snapshot.entities, { fromCache: true })
      deps.entitiesCacheSavedAt.value = snapshot.savedAt
      deps.logger.info(`已从 IndexedDB 恢复 ${snapshot.entities.length} 个实体`)
      return true
    } catch (e) {
      const err = e as { message?: string }
      deps.logger.debug('实体缓存读取失败', err?.message || e)
      return false
    }
  }

  function isPersistCacheDirty() {
    return persistCacheDirty
  }

  return {
    buildEntityCacheKey,
    clearEntityCache,
    cancelPersistCacheTimer,
    clearDirtyEntities,
    clearPersistedEntityCacheForLogout,
    persistEntityCacheNow,
    schedulePersistEntityCache,
    hydrateFromEntityCache,
    isPersistCacheDirty,
    markEntityCacheDirty,
  }
}

/* ------------------------------------------------------------------
 * createStoreDerivedState
 * ------------------------------------------------------------------ */

function isDocumentVisible(): boolean {
  if (typeof document === 'undefined') return true
  return document.visibilityState !== 'hidden'
}

function onDocumentVisibilityChange(handler: (visible: boolean) => void): () => void {
  if (typeof document === 'undefined') return () => {}
  const fn = () => handler(isDocumentVisible())
  document.addEventListener('visibilitychange', fn)
  return () => document.removeEventListener('visibilitychange', fn)
}

/** 创建派生索引状态与重建/patch API。 */
export function createStoreDerivedState(deps: EntityDerivedDeps) {
  const derivedEpoch = ref(0)
  let derivedResetEpoch = 0
  const cachedDomains = ref<string[]>([])
  const onlineCount = ref(0)
  const lightCount = ref(0)
  const climateCount = ref(0)
  const sensorIndex = new Map<string, string[]>()
  const domainCounts = new Map<string, number>()
  const domainEntityIndex = new Map<string, Set<string>>()
  const domainEpochs = reactive(new Map<string, number>())

  const derivedRebuilder = createEntityDerivedRebuilder({
    getEntities: deps.getEntities,
    getChunkSize: deps.getChunkSize,
    getRebuildDebounceMs: () => {
      const base = deps.getRebuildDebounceMs?.() ?? 80
      return Math.round(base * getRouteDerivedDebounceMultiplier())
    },
    getPatchDebounceMs: () => {
      const base = deps.getPatchDebounceMs?.() ?? deps.getRebuildDebounceMs?.() ?? 50
      return Math.round(base * getRouteDerivedDebounceMultiplier())
    },
    getDeferSecondaryIndexes: deps.getDeferSecondaryIndexes,
    batteryDevices: deps.batteryDevices,
    offlineDevices: deps.offlineDevices,
    onlineCount,
    lightCount,
    climateCount,
    sensorIndex,
    domainCounts,
    domainEntityIndex,
    onProgress: deps.onProgress,
    onComplete: () => {
      derivedEpoch.value++
      deps.onDerivedComplete?.()
      cachedDomains.value = [...domainCounts.keys()].sort()
    },
    onSecondaryComplete: () => {
      derivedEpoch.value++
      deps.onSecondaryComplete?.()
    },
  })

  const snapshotTargets: DerivedSnapshotTargets = {
    onlineCount,
    lightCount,
    climateCount,
    sensorIndex,
    domainCounts,
    domainEntityIndex,
    batteryDevices: deps.batteryDevices,
    offlineDevices: deps.offlineDevices,
  }

  // Worker patch 主线程串行队列：同一时刻只允许一个 patch 在途，期间新到的 patches 合并到下一批。
  let workerPatchQueue = new Map<string, EntityPatch>()
  let workerPatchDrainScheduled = false
  let workerPatchInFlight = false

  /** 通过 Worker 全量重建派生索引；Worker 不可用时回退主线程。 */
  async function rebuildDerivedDataViaWorker(): Promise<void> {
    try {
      const res = await rebuildDerivedSnapshotViaWorker(deps.getEntities(), {
        deferSecondary: deps.getDeferSecondaryIndexes?.() ?? false,
      })
      if (!res) {
        invalidateDerivedWorkerBaseline()
        derivedRebuilder.rebuildDerivedData()
        return
      }
      applyDerivedSnapshot(res.snapshot, snapshotTargets)
      derivedEpoch.value++
      deps.onDerivedComplete?.()
      cachedDomains.value = [...domainCounts.keys()].sort()
    } catch {
      invalidateDerivedWorkerBaseline()
      derivedRebuilder.rebuildDerivedData()
    }
  }

  /** 全量重建派生索引（自动选择 Worker / 主线程路径）。 */
  function rebuildDerivedData(): void {
    if (deps.getUseWorkerDerived?.()) {
      void rebuildDerivedDataViaWorker()
      return
    }
    derivedRebuilder.rebuildDerivedData()
  }

  let storeRebuildTimer: ReturnType<typeof setTimeout> | null = null
  function scheduleRebuildDerived(): void {
    const debounceMs = Math.round((deps.getRebuildDebounceMs?.() ?? 80) * getRouteDerivedDebounceMultiplier())
    if (storeRebuildTimer) clearTimeout(storeRebuildTimer)
    storeRebuildTimer = setTimeout(() => {
      storeRebuildTimer = null
      rebuildDerivedData()
    }, debounceMs)
  }

  /** 清空所有派生索引并失效 Worker 基线。 */
  function resetDerivedIndexes(): void {
    derivedResetEpoch += 1
    onlineCount.value = 0
    lightCount.value = 0
    climateCount.value = 0
    derivedEpoch.value = 0
    sensorIndex.clear()
    domainCounts.clear()
    domainEntityIndex.clear()
    cachedDomains.value = []
    workerPatchQueue.clear()
    invalidateDerivedWorkerBaseline()
  }

  function sameDomainList(left: readonly string[], right: readonly string[]): boolean {
    if (left.length !== right.length) return false
    for (let index = 0; index < left.length; index += 1) if (left[index] !== right[index]) return false
    return true
  }

  function refreshCachedDomains(): void {
    const nextDomains = [...domainCounts.keys()].sort()
    // 域集合远小于实体数，但它是「每个 WS 批次都会写一次」的响应式值：
    // 内容没变还赋一个新数组，会让所有读 domains 的页面（设置页 / 事件筛选）整块重算。
    if (sameDomainList(nextDomains, cachedDomains.value)) return
    cachedDomains.value = nextDomains
  }

  function scheduleWorkerPatchDrain(): void {
    if (workerPatchInFlight || workerPatchDrainScheduled || !workerPatchQueue.size) return
    workerPatchDrainScheduled = true
    Promise.resolve().then(() => {
      workerPatchDrainScheduled = false
      void drainWorkerDerivedPatches()
    })
  }

  function enqueueWorkerDerivedPatches(patches: EntityPatch[]): void {
    for (let index = 0; index < patches.length; index++) {
      const patch = patches[index]
      if (!patch?.entity_id) continue
      const previous = workerPatchQueue.get(patch.entity_id)
      workerPatchQueue.set(patch.entity_id, {
        entity_id: patch.entity_id,
        // 同批合并保留最早旧值与最新新值；oldEntity === null 是有效信息（首次出现），不能用 ??
        oldEntity: previous ? previous.oldEntity : patch.oldEntity,
        newEntity: patch.newEntity,
      })
    }
    scheduleWorkerPatchDrain()
  }

  async function drainWorkerDerivedPatches(): Promise<void> {
    if (workerPatchInFlight) return
    workerPatchInFlight = true
    try {
      while (workerPatchQueue.size) {
        const batchResetEpoch = derivedResetEpoch
        const batchMap = workerPatchQueue
        workerPatchQueue = new Map()
        const batch = [...batchMap.values()]
        let patch: Awaited<ReturnType<typeof patchDerivedSnapshotViaWorker>> = null
        try {
          patch = await patchDerivedSnapshotViaWorker(batch, {
            deferSecondary: deps.getDeferSecondaryIndexes?.() ?? false,
          })
        } catch {
          patch = null
        }
        // reset 之后旧批次结果不再回写（与原有 epochAtStart 语义一致），并作废 Worker 基线
        if (batchResetEpoch !== derivedResetEpoch) {
          invalidateDerivedWorkerBaseline()
          continue
        }
        if (patch) {
          applyDerivedSnapshotPatch(patch, snapshotTargets)
          derivedEpoch.value++
          deps.onDerivedComplete?.()
          refreshCachedDomains()
        } else {
          invalidateDerivedWorkerBaseline()
          derivedRebuilder.patchDerivedChanges(batch)
          refreshCachedDomains()
        }
      }
    } finally {
      workerPatchInFlight = false
      if (workerPatchQueue.size && !workerPatchDrainScheduled) scheduleWorkerPatchDrain()
    }
  }

  /**
   * 增量应用 WS 推送的状态变更到派生索引。
   * - 域 epoch 始终递增（含被跳过派生重建的 sensor 等），供 UI 按域订阅
   * - 离屏时跳过 patch（恢复可见时由 visibility 监听触发全量重建）
   * - 经路由级过滤后调用 Worker patch（首选）或主线程 patch
   */
  function patchDerivedChanges(changes: EntityPatch[]): void {
    bumpDomainEpochs(domainEpochs, changes)
    if (!isDocumentVisible()) return
    const filtered = filterDerivedPatchesForRoute(changes) as EntityPatch[]
    if (!filtered?.length) return

    if (deps.getUseWorkerDerived?.()) {
      enqueueWorkerDerivedPatches(filtered)
      return
    }
    derivedRebuilder.patchDerivedChanges(filtered)
    refreshCachedDomains()
  }

  // 隐藏期间 patchDerivedChanges 被跳过，派生索引会陈旧；恢复可见时立即（非 debounce）全量重建。
  // Worker 模式下统一走 rebuildDerivedData()（Worker 全量重建优先），保证基线与主线程索引重新同步。
  onDocumentVisibilityChange((visible) => {
    if (visible) rebuildDerivedData()
  })

  return {
    derivedEpoch,
    cachedDomains,
    onlineCount,
    lightCount,
    climateCount,
    sensorIndex,
    domainCounts,
    domainEntityIndex,
    domainEpochs,
    getDomainEpoch: (domain: string) => domainEpochs.get(domain) || 0,
    derivedRebuilder,
    resetDerivedIndexes,
    rebuildDerivedData,
    scheduleRebuildDerived,
    patchDerivedChanges,
  }
}
