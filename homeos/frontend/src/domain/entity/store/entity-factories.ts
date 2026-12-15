import { collectPinnedEntityIds, createEntitySocketSyncState } from '@/domain/entity/ws-subscription'
import { getActiveProjectionIds } from '@/domain/entity/store/projection'
import {
  getFrontendConfig,
  getMaxStateListeners,
  getWorkerDerivedThreshold,
  getWsPushPublicConfig,
  reloadFrontendConfig,
} from '@/kernel/config/frontend-config.store'
import { logger } from '@/kernel/core/logger'
import { useLayoutStore } from '@/domain/layout/store/layout.store'
import type {
  EntityInitDeps,
  EntityInitOptions,
  EntityRestFallbackDeps,
  EntitySocketSyncState,
  EntityStateListenerFn,
  EntitySubscriptionDeps,
  EntityTransportDeps,
  HaEntityState,
  RegisterStateListenerOptions,
  RemoteNotificationEntry,
  RemoteNotificationPayload,
  SnapshotAcceptOptions,
} from '@/kernel/entity'
import { setPollTickMs } from '@/kernel/core/poll-scheduler'
import { getEntityDisplayName } from '@/domain/entity/derived'
import {
  dispatchStateListener,
  evictOldestBroadListener,
  getStateListenerCount,
  getStateListenerStats,
  isStaleState,
  mergeChunkIntoNewerEntity,
  registerStateListener,
  setStateListenerVisibilityHandler,
} from '@/domain/entity/state'
import { applyAdaptiveFrontendPerf } from '@/kernel/perf/adaptive-perf'
import { applyTabletDefaultPerformanceMode } from '@/kernel/perf/tablet-default-perf'
import { sortEntitiesBySyncPriority } from '@homeos/shared'
import { handleEntityFallbackFailure } from '@/domain/entity/sync-guards'
import { fetchEntitiesChanged } from '@/domain/api/entities'
import { reactive, shallowReactive } from 'vue'
import { formatLocaleTime } from '@/kernel/format/text'
import type { Socket } from 'socket.io-client'
import {
  bindEntitySocketHandlers,
  buildEntitySocketAuth,
  buildEntitySocketOptions,
  buildEntitySocketUrl,
} from '@/domain/entity/store/ws'

/* ------------------------------------------------------------------
 * refresh-pinned-entities-after-stale
 * ------------------------------------------------------------------ */

const MAX_ENSURE = 120

interface EntitiesEnsureStore {
  /**
   * 批量冷补全（POST /entities/batch/get）。
   *
   * 这里必须是**批量**而不是逐条 `ensureEntity`：断线重连后 pinned + 活跃投影最多
   * 120 个 ID，逐条发就是 120 个并行 GET，其中已被 HA 删除的还会各打一条 404。
   */
  ensureEntities: (ids: string[]) => Promise<unknown>
}

type LayoutSubscriptionConfig = Parameters<typeof collectPinnedEntityIds>[0]

/**
 * 在 WS 断线 / entities_stale 后批量补全 pinned 热点实体。
 * 合并 pinned + 活跃投影 ID，截取前 MAX_ENSURE 条并发 ensure，单条失败仅记警告。
 */
export async function refreshPinnedEntitiesAfterStale(
  entitiesStore: EntitiesEnsureStore,
  layoutConfig: LayoutSubscriptionConfig,
): Promise<void> {
  const wsPush = getWsPushPublicConfig()
  if (!wsPush?.coldEntityOnDemand) return

  const ids = new Set([...collectPinnedEntityIds(layoutConfig), ...getActiveProjectionIds()])
  if (!ids.size) return

  const batch = [...ids].slice(0, MAX_ENSURE)
  try {
    await entitiesStore.ensureEntities(batch)
  } catch (err) {
    logger.warn('[实体冷刷新] ensureEntities 失败', err)
  }
}

/* ------------------------------------------------------------------
 * create-entity-mode-event-registry
 * ------------------------------------------------------------------ */

type ModeEventHandler = (payload: unknown) => void

export function createEntityModeEventRegistry() {
  const homeModeListeners: ModeEventHandler[] = []

  function onHomeModeEvent(fn: ModeEventHandler): () => void {
    if (typeof fn !== 'function') return () => {}
    homeModeListeners.push(fn)
    return () => {
      const idx = homeModeListeners.indexOf(fn)
      if (idx >= 0) homeModeListeners.splice(idx, 1)
    }
  }

  return {
    listeners: { homeModeListeners },
    onHomeModeEvent,
  }
}

/* ------------------------------------------------------------------
 * create-entity-init-helpers
 * ------------------------------------------------------------------ */

function writeEntityPreferringNewer(deps: EntityInitDeps, id: string, entity: HaEntityState): void {
  const previous = deps.entities[id]
  if (!isStaleState(entity.last_updated ?? entity.last_changed, previous)) {
    deps.entities[id] = entity
  } else if (previous) {
    deps.entities[id] = mergeChunkIntoNewerEntity(previous, entity)
  }
  const merged = deps.entities[id]!
  const name = getEntityDisplayName(id, merged)
  if (name) deps.friendlyNamesMap[id] = name
}

function pruneKeysNotIn(map: Record<string, unknown>, keep: Set<string>): void {
  for (const key of Object.keys(map)) {
    if (!keep.has(key)) delete map[key]
  }
}

/** 创建实体 store 初始化与全量/分批 hydrate 助手。 */
export function createEntityInitHelpers(deps: EntityInitDeps) {
  let initStatesBatchToken = 0
  let lastAcceptedRestrictionsVersion = ''

  function markEntityLoadReady(): void {
    deps.entityLoadProgress.value = 100
    deps.entityLoadPhase.value = 'ready'
  }

  function countVisibleEntities(entityList: HaEntityState[]): number {
    let n = 0
    for (let i = 0; i < entityList.length; i++) {
      if (deps.entityVisible(entityList[i].entity_id!)) n++
    }
    return n
  }

  /**
   * 是否接受本次全量快照（防缩小快照污染）。
   * - force / fromCache：直接接受
   * - 权限收紧（restrictionsVersion 变化）：强制接受，清除已无权查看的陈旧实体
   * - 内存为空 / incoming >= current：接受
   * - quiet 模式下 incoming < current：静默跳过（轮询刷新场景）
   * - incoming >= current * 接受（少量波动视为可接受）
   */
  function shouldAcceptEntitySnapshot(
    incomingVisible: number,
    { force = false, fromCache = false, quiet = false, reason = '' }: SnapshotAcceptOptions = {},
  ): boolean {
    if (force || fromCache) return true
    // ACL/restrictions 变化后强制接受快照：权限收紧时 incomingVisible 变小，
    // 若仍按 quiet 拒绝，已无权查看的陈旧实体将残留。
    if (typeof deps.restrictionsVersion === 'function') {
      if (deps.restrictionsVersion() !== lastAcceptedRestrictionsVersion) return true
    }
    const current = deps.totalCount.value
    if (current === 0 || incomingVisible >= current) return true
    if (quiet) {
      deps.logger.debug(`跳过缩小快照 ${incomingVisible} < ${current}(${reason})`)
      return false
    }
    if (incomingVisible >= current * 0.9) return true
    deps.logger.warn(`拒绝缩小快照 ${incomingVisible} << ${current}(${reason})`)
    return false
  }

  /**
   * 应用一批实体到内存（追加合并），返回本次新增的可见实体数。
   *
   * `friendlyNamesMap` 取名的来源区分：
   * - `merged`：用**合并后**的实体 —— append 场景下本地可能已有 delta，名字以合并结果为准；
   * - `incoming`：用 chunk 原实体 —— 启动分片是快照，名字以快照为准。
   */
  function applyEntityBatch(entityList: readonly HaEntityState[], nameSource: 'merged' | 'incoming'): number {
    let added = 0
    for (const entity of entityList) {
      const id = entity.entity_id!
      if (!deps.entityVisible(id)) continue
      const previous = deps.entities[id]
      const had = Boolean(previous)
      // 与 mergeInitialStatesChunk 同口径：IDB deferred 可能晚于已应用的 WS 增量，
      // 直接覆盖会把灯/锁闪回小时级旧缓存，且之后没有推送纠正。
      if (!isStaleState(entity.last_updated ?? entity.last_changed, previous)) {
        deps.entities[id] = entity
      } else if (previous) {
        deps.entities[id] = mergeChunkIntoNewerEntity(previous, entity)
      }
      if (!had) added++
      const name = getEntityDisplayName(id, nameSource === 'merged' ? deps.entities[id]! : entity)
      if (name) deps.friendlyNamesMap[id] = name
    }
    return added
  }

  function mergeEntityListAppend(entityList: HaEntityState[]): number {
    const added = applyEntityBatch(entityList, 'merged')
    if (added) deps.totalCount.value += added
    return added
  }

  async function applyDeferredCacheHydrate(deferredList: HaEntityState[], token: number): Promise<void> {
    if (!deferredList?.length) return
    const sorted = sortEntitiesBySyncPriority(deferredList)
    const batchSize = Math.min(deps.initStatesBatchSize(), 200)
    const total = sorted.length
    const yieldFrame = () =>
      new Promise<void>((resolve) => {
        if (typeof requestIdleCallback === 'function') {
          requestIdleCallback(() => resolve(), { timeout: 2000 })
        } else {
          setTimeout(() => resolve(), 16)
        }
      })

    deps.entityLoadPhase.value = 'hydrating'
    for (let i = 0; i < total; i += batchSize) {
      if (token !== initStatesBatchToken) return
      const end = Math.min(i + batchSize, total)
      mergeEntityListAppend(sorted.slice(i, end))
      deps.entityLoadProgress.value = Math.min(95, 70 + Math.round((end / Math.max(total, 1)) * 25))
      await yieldFrame()
    }
    if (token !== initStatesBatchToken) return
    deps.entityLoadPhase.value = 'rebuilding'
    deps.entityLoadProgress.value = 70
    deps.scheduleRebuildDerived()
    deps.logger.info(`IndexedDB 余量实体 idle 补全 ${total} 个`)
  }

  /**
   * 同步写入实体列表（小数据量路径，无分批）。
   *
   * **不能「先清空再写入」**：REST 全量快照是异步拉取的，期间 WS 可能已经推来更新的
   * 状态；清空重写会让旧快照最后落地并覆盖它们。HA 不会重推未变化的实体，界面就会
   * 一直停在错误状态（例如灯实际开着、显示关闭），直到用户再操作一次。
   * 与分批路径同口径：内存里更新的版本保留（可合并属性），快照里没有的实体才删除。
   */
  function applyEntityListSync(entityList: HaEntityState[]): number {
    const next: Record<string, HaEntityState> = {}
    let visibleCount = 0
    const len = entityList.length
    for (let i = 0; i < len; i++) {
      const entity = entityList[i]
      const entityId = entity.entity_id!
      if (!deps.entityVisible(entityId)) continue
      next[entityId] = mergeWithNewerInMemory(entity)
      visibleCount++
    }
    for (const entityId of Object.keys(next)) {
      if (deps.entities[entityId] !== next[entityId]) {
        deps.entities[entityId] = next[entityId]
      }
    }
    for (const entityId of Object.keys(deps.entities)) {
      if (!(entityId in next)) delete deps.entities[entityId]
    }
    refreshFriendlyNames(next)
    deps.totalCount.value = visibleCount
    return visibleCount
  }

  function mergeWithNewerInMemory(entity: HaEntityState): HaEntityState {
    const previous = deps.entities[entity.entity_id!]
    if (previous && isStaleState(entity.last_updated ?? entity.last_changed, previous)) {
      return mergeChunkIntoNewerEntity(previous, entity)
    }
    return entity
  }

  function refreshFriendlyNames(next: Record<string, HaEntityState>): void {
    for (const entityId of Object.keys(deps.friendlyNamesMap)) delete deps.friendlyNamesMap[entityId]
    for (const entityId of Object.keys(next)) {
      const name = getEntityDisplayName(entityId, next[entityId])
      if (name) deps.friendlyNamesMap[entityId] = name
    }
  }

  /** 分批写入实体列表（大数据量路径，超过 largeEntityThreshold 时启用）。软重建：不先清空。 */
  async function applyEntityListBatched(entityList: HaEntityState[], token: number): Promise<boolean> {
    const visible: HaEntityState[] = []
    for (let i = 0; i < entityList.length; i++) {
      const entity = entityList[i]
      if (deps.entityVisible(entity.entity_id!)) visible.push(entity)
    }
    const total = visible.length
    const batchSize = Math.min(deps.initStatesBatchSize(), 200)
    const yieldFrame = () =>
      new Promise<void>((resolve) => {
        if (typeof requestIdleCallback === 'function') {
          requestIdleCallback(() => resolve(), { timeout: 32 })
        } else {
          requestAnimationFrame(() => resolve())
        }
      })

    // 软重建：不先清空。critical 队列与 batch 分队时，硬清空会在 yield 窗口丢掉
    // 已写入的新态，随后又被旧快照盖回。
    const incomingIds = new Set<string>()
    for (let i = 0; i < total; i += batchSize) {
      if (token !== initStatesBatchToken) return false
      const end = Math.min(i + batchSize, total)
      for (let j = i; j < end; j++) {
        const entity = visible[j]
        const id = entity.entity_id!
        incomingIds.add(id)
        writeEntityPreferringNewer(deps, id, entity)
      }
      deps.entityLoadProgress.value = Math.round((end / Math.max(total, 1)) * 70)
      await yieldFrame()
    }
    if (token !== initStatesBatchToken) return false
    pruneKeysNotIn(deps.entities as Record<string, unknown>, incomingIds)
    pruneKeysNotIn(deps.friendlyNamesMap as Record<string, unknown>, incomingIds)
    deps.totalCount.value = total
    deps.entityLoadPhase.value = 'rebuilding'
    deps.entityLoadProgress.value = 70
    return true
  }

  function finishEntityInit(fromCacheFlag: boolean): void {
    deps.loading.value = false
    deps.entitiesCacheHydrated.value = fromCacheFlag
    deps.scheduleRebuildDerived()
    applyAdaptiveFrontendPerf(deps.totalCount.value)
    setPollTickMs(deps.totalCount.value >= getWorkerDerivedThreshold() ? 2000 : 1000)
    try {
      applyTabletDefaultPerformanceMode(useLayoutStore().layoutConfig, deps.totalCount.value)
    } catch {
      /* pinia 未就绪 */
    }
    if (!fromCacheFlag) {
      deps.cancelPersistCacheTimer()
      deps.persistEntityCacheNow().catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e)
        deps.logger.warn(`实体缓存持久化失败: ${msg}`)
      })
    }
  }

  function beginIncrementalInitialStates(_expectedTotal = 0): number {
    initStatesBatchToken++
    const token = initStatesBatchToken
    for (const key of Object.keys(deps.entities)) delete deps.entities[key]
    for (const key of Object.keys(deps.friendlyNamesMap)) delete deps.friendlyNamesMap[key]
    deps.totalCount.value = 0
    deps.entityLoadPhase.value = 'hydrating'
    deps.entityLoadProgress.value = 0
    deps.loading.value = true
    deps.entitiesCacheHydrated.value = false
    deps.entitiesStale.value = false
    deps.setConnected(true)
    return token
  }

  function mergeInitialStatesChunk(chunk: HaEntityState[], token: number, expectedTotal = 0): void {
    if (token !== initStatesBatchToken) return
    const sorted = sortEntitiesBySyncPriority(chunk)
    // 启动分片是**快照**：chunk 生成早于 WS 增量时，直接覆盖会把刚到的新状态写回旧值，
    // 而且之后没有任何推送会来纠正它（HA 只在真正变化时才发）。
    const visibleAdded = applyEntityBatch(sorted, 'incoming')
    deps.totalCount.value += visibleAdded
    if (expectedTotal > 0) {
      deps.entityLoadProgress.value = Math.min(65, Math.round((deps.totalCount.value / expectedTotal) * 65))
    } else if (visibleAdded) {
      deps.entityLoadProgress.value = Math.min(65, deps.entityLoadProgress.value + 2)
    }
  }

  function finishIncrementalInitialStates(token: number, expectedTotal = 0): void {
    if (token !== initStatesBatchToken) return
    deps.entityLoadPhase.value = 'rebuilding'
    deps.entityLoadProgress.value = 70
    deps.entitiesStale.value = false
    markEntityLoadReady()
    finishEntityInit(false)
    deps.logger.info(
      `已通过 WebSocket 渐进同步 ${deps.totalCount.value}${expectedTotal ? `/${expectedTotal}` : ''} 个实体`,
    )
  }

  function restrictionsChanged(): boolean {
    return (
      typeof deps.restrictionsVersion === 'function' && deps.restrictionsVersion() !== lastAcceptedRestrictionsVersion
    )
  }

  function markRestrictionsAccepted(): void {
    if (typeof deps.restrictionsVersion === 'function') {
      lastAcceptedRestrictionsVersion = deps.restrictionsVersion()
    }
  }

  function initStatesEmptyList(): Promise<void> {
    const changed = restrictionsChanged()
    if (deps.totalCount.value === 0 || changed) deps.clearAllEntities()
    if (changed) markRestrictionsAccepted()
    markEntityLoadReady()
    return Promise.resolve()
  }

  /**
   * 主入口：写入一批实体到内存（来自 WS initial_states 或 REST 回退）。
   * force=true 时抢占已有批次；经 shouldAcceptEntitySnapshot 决策后按数据量选同步/分批路径。
   */
  function initStates(entityList: HaEntityState[], opts: EntityInitOptions = {}): Promise<void> {
    const { fromCache = false, force = false, reason = '', deferredRemainder = null } = opts
    if (force && !fromCache) {
      initStatesBatchToken++
    }
    if (!entityList || !entityList.length) return initStatesEmptyList()
    const sortedList = fromCache ? entityList : sortEntitiesBySyncPriority(entityList)
    const incomingVisible = countVisibleEntities(sortedList)
    const permissionsChanged = restrictionsChanged()
    if (
      !shouldAcceptEntitySnapshot(incomingVisible, {
        force: force || permissionsChanged,
        fromCache,
        reason,
      })
    ) {
      return Promise.resolve()
    }
    if (permissionsChanged) markRestrictionsAccepted()

    const finishInit = (fromCacheFlag: boolean, scheduleDeferred = true): void => {
      markEntityLoadReady()
      finishEntityInit(fromCacheFlag)
      if (scheduleDeferred && deferredRemainder?.length) {
        initStatesBatchToken++
        const deferToken = initStatesBatchToken
        void applyDeferredCacheHydrate(deferredRemainder, deferToken).then(() => {
          if (deferToken === initStatesBatchToken) markEntityLoadReady()
        })
      }
    }

    const useBatch = !fromCache && sortedList.length > deps.largeEntityThreshold()

    if (!useBatch) {
      applyEntityListSync(sortedList)
      finishInit(fromCache)
      return Promise.resolve()
    }

    initStatesBatchToken++
    const token = initStatesBatchToken
    deps.entityLoadPhase.value = 'hydrating'
    deps.entityLoadProgress.value = 0
    deps.loading.value = true

    return (async () => {
      const ok = await applyEntityListBatched(sortedList, token)
      if (!ok || token !== initStatesBatchToken) return
      finishInit(false)
    })()
  }

  return {
    markEntityLoadReady,
    countVisibleEntities,
    shouldAcceptEntitySnapshot,
    initStates,
    beginIncrementalInitialStates,
    mergeInitialStatesChunk,
    finishIncrementalInitialStates,
  }
}

/* ------------------------------------------------------------------
 * create-entity-rest-fallback-helpers
 * ------------------------------------------------------------------ */

function optionalText(value: unknown): string | undefined {
  return value ? String(value) : undefined
}

/** 创建实体 store REST 回退与增量同步助手。 */
export function createEntityRestFallbackHelpers(deps: EntityRestFallbackDeps) {
  let restFetchInFlight: Promise<HaEntityState[]> | null = null

  /**
   * 通过 REST 分页拉取全量实体。
   * 优先 cursor 翻页；服务端在「未传 page 的页模式」响应里不含 nextCursor，
   * 此时按 total/totalPages 续翻，否则 706 个实体只会拿回第一页（400 条）导致 REST 回退截断。
   * 最多 50 轮保护（防止 nextCursor / totalPages 异常导致死循环）。
   */
  async function fetchAllEntitiesViaRest(): Promise<HaEntityState[]> {
    if (restFetchInFlight) return restFetchInFlight

    restFetchInFlight = (async () => {
      const batchSize = deps.initStatesBatchSize()
      const merged: HaEntityState[] = []
      let cursor: string | undefined = undefined
      for (let guard = 0; guard < 50; guard++) {
        const params: Record<string, unknown> = { limit: batchSize }
        if (cursor) params.cursor = cursor
        else if (guard > 0) params.page = guard + 1
        const { data } = await deps.apiClient.get('/entities', { params, timeout: 60000 })
        const batch = data?.entities as HaEntityState[] | undefined
        if (!batch?.length) break
        for (let i = 0; i < batch.length; i++) merged.push(batch[i])
        if (data?.nextCursor) {
          cursor = String(data.nextCursor)
          continue
        }
        const total = Number(data?.total ?? 0)
        const totalPages = Number(data?.totalPages ?? 1)
        if (total > 0 && merged.length < total && guard + 1 < totalPages) continue
        break
      }
      return merged
    })().finally(() => {
      restFetchInFlight = null
    })

    return restFetchInFlight
  }

  async function fetchEntitiesFallback(
    reason: string,
    { quiet = false, force = false }: { quiet?: boolean; force?: boolean } = {},
  ): Promise<boolean> {
    if (deps.isAuthenticated && !deps.isAuthenticated()) {
      if (!quiet) deps.logger.debug(`跳过 REST 实体回退(未登录): ${reason}`)
      return false
    }
    try {
      const list = await fetchAllEntitiesViaRest()
      if (list?.length) {
        const incomingVisible = deps.countVisibleEntities(list)
        if (!deps.shouldAcceptEntitySnapshot(incomingVisible, { force, quiet, reason })) {
          return deps.totalCount.value > 0
        }
        deps.initStates(list, { force, reason, quiet: false, fromCache: false })
        deps.entitiesStale.value = false
        deps.setConnected(true)
        if (!quiet) {
          deps.logger.info(`REST 回退加载 ${deps.totalCount.value} 个实体(${reason})`)
        }
        return deps.totalCount.value > 0
      }
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e)
      deps.logger.warn('REST 实体回退失败', msg)
      handleEntityFallbackFailure(reason, e, { entitiesStale: deps.entitiesStale })
    }
    return false
  }

  /**
   * REST 增量同步：拉取离线期间的实体变更。
   * 截断（游标不可信、环形缓冲已淘汰）时增量必然有洞，只能整包重拉。
   * 此前无论拿到什么都 `return true`，于是「空结果」被当成已对齐 —— 墙屏永久陈旧。
   */
  async function fetchEntitiesChangedSince(): Promise<boolean> {
    if (!deps.connected.value) return false
    try {
      const { data } = await fetchEntitiesChanged({
        since: deps.socketTrack.lastSocketEventAt || Date.now() - 60_000,
        lastEventId: deps.socketTrack.lastEventId || 0,
      })
      if ((data as { truncated?: boolean } | undefined)?.truncated) {
        deps.logger.warn('REST 增量的游标不可信（已截断），回退整包快照')
        return false
      }
      const list = (data?.entities || []) as HaEntityState[]
      if (list.length) {
        for (let i = 0; i < list.length; i++) {
          const ent = list[i]
          if (ent?.entity_id && deps.entityVisible(ent.entity_id)) {
            deps.ingestEntitySnapshot(ent)
          }
        }
        if (data.lastEventId) deps.socketTrack.lastEventId = Number(data.lastEventId)
        deps.socketTrack.lastSocketEventAt = Date.now()
        deps.scheduleRebuildDerived()
        deps.schedulePersistEntityCache()
        deps.logger.info(`REST 增量同步 ${list.length} 条实体(页面恢复可见)`)
      }
      return true
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e)
      deps.logger.debug('REST 增量同步失败', msg)
      return false
    }
  }

  function bindVisibilityFallbackHandler(): void {
    setStateListenerVisibilityHandler(async () => {
      if (deps.isAuthenticated && !deps.isAuthenticated()) return
      deps.ensureWsConnected?.()
      if (deps.connected.value) {
        const ok = await fetchEntitiesChangedSince()
        if (ok) return
      }
      void fetchEntitiesFallback('页面恢复可见', { quiet: true })
    })
  }

  return {
    fetchAllEntitiesViaRest,
    fetchEntitiesFallback,
    fetchEntitiesChangedSince,
    bindVisibilityFallbackHandler,
  }
}

/* ------------------------------------------------------------------
 * create-entity-subscription-helpers
 * ------------------------------------------------------------------ */

export function createEntitySubscriptionHelpers(deps: EntitySubscriptionDeps) {
  const remoteNotifications = shallowReactive<RemoteNotificationEntry[]>([])
  let listenerLimitWarnAt = 0
  let listenerLimitConfigSyncAt = 0

  const maxListeners = () => getMaxStateListeners()
  const maxRemoteNotifications = () => getFrontendConfig().maxRemoteNotifications

  function emitStateListeners(entityId: string, newState: HaEntityState | null, oldState: HaEntityState | null): void {
    dispatchStateListener({ entity_id: entityId, new_state: newState, old_state: oldState }, deps.logger)
  }

  function addRemoteNotification(data: RemoteNotificationPayload): void {
    const id = data.id || Date.now() + '_' + Math.random().toString(36).slice(2)
    const createdAt = data.createdAt ? String(data.createdAt) : new Date().toISOString()
    const entry: RemoteNotificationEntry = reactive({
      id,
      level: data.level || 'info',
      message: data.message || '',
      source: data.source || 'system',
      time: formatLocaleTime(createdAt, { hour: '2-digit', minute: '2-digit' }),
      createdAt,
      read: data.read || false,
      deliveredAt: optionalText(data.deliveredAt),
      actionPrompt: optionalText(data.actionPrompt),
    })
    const existingIdx = remoteNotifications.findIndex((n) => n.id === id)
    if (existingIdx !== -1) {
      const existing = remoteNotifications[existingIdx]
      remoteNotifications[existingIdx] = reactive({
        ...existing,
        ...entry,
        read: data.read != null ? Boolean(data.read) : existing.read,
      })
      return
    }
    remoteNotifications.unshift(entry)
    if (remoteNotifications.length > maxRemoteNotifications()) {
      remoteNotifications.length = maxRemoteNotifications()
    }
  }

  function clearRemoteNotifications(): void {
    remoteNotifications.length = 0
  }

  function removeRemoteNotification(id: string | number): { entry: RemoteNotificationEntry; index: number } | null {
    const index = remoteNotifications.findIndex((notification) => notification.id === id)
    if (index < 0) return null
    const [entry] = remoteNotifications.splice(index, 1)
    return { entry, index }
  }

  function restoreRemoteNotification(entry: RemoteNotificationEntry, index: number): void {
    if (remoteNotifications.some((notification) => notification.id === entry.id)) return
    remoteNotifications.splice(Math.min(Math.max(0, index), remoteNotifications.length), 0, entry)
  }

  /**
   * 订阅实体状态变化。
   * 达上限时先 reloadFrontendConfig 热重载（5s 节流），再尝试 LRU 淘汰宽订阅监听器，
   * 仍超限则返回空函数并 30s 节流警告。
   */
  function onStateChanged(fn: EntityStateListenerFn, options: RegisterStateListenerOptions = {}): () => void {
    if (typeof fn !== 'function') return () => {}
    const count = getStateListenerCount()
    let limit = maxListeners()
    if (count >= limit) {
      const now = Date.now()
      if (now - listenerLimitConfigSyncAt > 5000) {
        listenerLimitConfigSyncAt = now
        reloadFrontendConfig().catch((err) => logger.debug('刷新前端配置失败', err))
      }
      limit = maxListeners()
    }
    if (count >= limit) {
      const now = Date.now()
      if (evictOldestBroadListener()) {
        deps.perfStats.listenerCount = getStateListenerCount()
        if (now - listenerLimitWarnAt > 30_000) {
          listenerLimitWarnAt = now
          const stats = getStateListenerStats()
          deps.logger.warn(
            `[entities] 状态监听器达上限 ${count}/${limit}，已淘汰最老的宽订阅监听器（现 ${deps.perfStats.listenerCount} 个；全局 ${stats.global} · 索引 ${stats.indexed}）。` +
              '若频繁出现，请检查未退订的组件或提高 maxListeners。',
          )
        }
      } else {
        const nowWarn = Date.now()
        if (nowWarn - listenerLimitWarnAt > 30_000) {
          listenerLimitWarnAt = nowWarn
          const stats = getStateListenerStats()
          deps.logger.warn(
            `[entities] 状态监听器已达上限 ${count}/${limit}(全局 ${stats.global} · 索引 ${stats.indexed}).` +
              '若已在高级参数提高 maxListeners,请保存后刷新页面;并确保组件 unmounted 时 unsubscribe().',
          )
        }
        return () => {}
      }
    }
    const unsub = registerStateListener(fn, options)
    deps.perfStats.listenerCount = getStateListenerCount()
    return () => {
      unsub()
      deps.perfStats.listenerCount = getStateListenerCount()
    }
  }

  return {
    remoteNotifications,
    emitStateListeners,
    onStateChanged,
    addRemoteNotification,
    removeRemoteNotification,
    restoreRemoteNotification,
    clearRemoteNotifications,
  }
}

/* ------------------------------------------------------------------
 * create-entity-transport
 * ------------------------------------------------------------------ */

/** 创建 Socket.IO 传输层（connect / disconnect / getSocket）。 */
export function createEntityTransport(deps: EntityTransportDeps) {
  let socket: Socket | null = null
  let preloadPromise: Promise<boolean> | null = null
  let currentSync: EntitySocketSyncState | null = null
  let hydratedOnce = false
  /** 在途连接 Promise：同一时刻只建一次连（单飞）。 */
  let connectPromise: Promise<void> | null = null
  /** 连接世代：disconnect() 递增；在途 connect() 在 await 之后据此放弃建连。 */
  let connectEpoch = 0

  function connect(): Promise<void> {
    if (deps.isAuthenticated && !deps.isAuthenticated()) return Promise.resolve()
    if (socket?.connected || socket?.active) return Promise.resolve()
    if (connectPromise) return connectPromise

    const epoch = connectEpoch
    const run = doConnect(epoch)
    connectPromise = run
    void run
      .finally(() => {
        if (connectPromise === run) connectPromise = null
      })
      .catch(() => {})
    return run
  }

  function clearExistingSocket(): void {
    if (!socket) return
    try {
      socket.io.removeAllListeners('reconnect_attempt')
      socket.io.removeAllListeners('reconnect')
    } catch {}
    socket.removeAllListeners()
    socket.disconnect()
    socket = null
  }

  /** 首连始终 hydrate，缩短白屏；重连仅当内存空/stale 时再 hydrate。 */
  async function hydrateCacheIfNeeded(): Promise<boolean> {
    const needsCacheHydrate = !hydratedOnce || deps.totalCount.value === 0 || deps.refs.entitiesStale?.value === true
    if (!needsCacheHydrate) return true
    const cacheHydrated = await deps.hydrateFromEntityCache().catch((e: unknown) => {
      const msg = e instanceof Error ? e.message : String(e)
      deps.logger.debug(`实体缓存 hydrate 失败: ${msg}`)
      return false
    })
    hydratedOnce = true
    return cacheHydrated
  }

  /**
   * 动态加载 socket.io-client 与 msgpack parser。
   * 失败只记 warn 并返回 null，由调用方放弃本次建连。
   */
  async function loadSocketIoModules(): Promise<{
    ioClient: typeof import('socket.io-client').io
    msgpackParser: unknown
  } | null> {
    try {
      const [socketIoModule, msgpackParserModule] = await Promise.all([
        import('socket.io-client'),
        import('socket.io-msgpack-parser'),
      ])
      return {
        ioClient: socketIoModule.io,
        msgpackParser: (msgpackParserModule as { default?: unknown }).default,
      }
    } catch (importError: unknown) {
      deps.logger.warn(
        `实体传输层动态加载 socket.io 失败: ${importError instanceof Error ? importError.message : String(importError)}`,
      )
      return null
    }
  }

  function broadcastWsReconnectAttempt(targetSocket: Socket): void {
    targetSocket.on('reconnect_attempt', (attempt: number) => {
      try {
        window.dispatchEvent(new CustomEvent('homeos:ws-reconnect', { detail: { attempt } }))
      } catch {}
    })
  }

  /**
   * 真正执行建连。
   * hydrate 可能耗时（IndexedDB），期间若发生 disconnect() / 登出，epoch 变了就放弃本次建连，
   * 避免建出一个「已登出仍在连」的 socket。
   */
  async function doConnect(epoch: number): Promise<void> {
    clearExistingSocket()
    const cacheHydrated = await hydrateCacheIfNeeded()
    if (epoch !== connectEpoch) return
    if (deps.isAuthenticated && !deps.isAuthenticated()) return

    if (!cacheHydrated || deps.totalCount.value < 50) {
      startParallelPreload().catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e)
        deps.logger.debug(`实体并行预热失败: ${msg}`)
      })
    }

    // 只有「本会话已经收到过事件」才声明基线：仅靠缓存 hydrate 不足以证明本地是最新的
    // （缓存可能是几小时前的，而 since 只回放最近 60s）。
    const socketAuth = buildEntitySocketAuth(
      deps.track.lastSocketEventAt,
      deps.track.lastEventId,
      deps.track.lastSocketEventAt > 0,
    )
    const socketIoModules = await loadSocketIoModules()
    if (!socketIoModules || epoch !== connectEpoch) return
    const connectedSocket = socketIoModules.ioClient(
      buildEntitySocketUrl(),
      buildEntitySocketOptions(socketAuth, socketIoModules.msgpackParser),
    )
    socket = connectedSocket
    broadcastWsReconnectAttempt(connectedSocket)

    const sync = createEntitySocketSyncState() as EntitySocketSyncState
    currentSync = sync
    sync.loadingFallbackTimer = setTimeout(async () => {
      if (!deps.loading.value) return
      if (deps.totalCount.value > 0) {
        deps.loading.value = false
        return
      }
      const ok = await deps.fetchEntitiesFallback('WebSocket 同步超时')
      deps.loading.value = false
      if (!ok) {
        deps.logger.warn('实体同步超时,已解除加载遮罩(可稍后自动恢复)')
        handleEntityFallbackFailure('WebSocket 同步超时', null, deps.refs)
      }
    }, 12000)

    bindEntitySocketHandlers(
      connectedSocket,
      {
        logger: deps.logger,
        getInitialStatesWaitMs: deps.getInitialStatesWaitMs,
        getPreloadPromise: () => preloadPromise,
        refs: deps.refs,
        entities: deps.entities,
        track: deps.track,
        actions: deps.actions,
        listeners: deps.listeners,
      },
      sync,
    )
    deps.onTransportReady?.()
  }

  function disconnect(): void {
    // 递增世代：在 await hydrate 的 connect() 会据此放弃；紧随其后的 connect() 能立刻重新发起。
    connectEpoch += 1
    connectPromise = null
    if (deps.persistCacheDirty?.()) {
      deps.persistEntityCacheNow().catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e)
        deps.logger.debug('断开连接时实体缓存写入失败', msg)
      })
    }
    deps.cancelPersistCacheTimer()
    if (currentSync?.loadingFallbackTimer) {
      clearTimeout(currentSync.loadingFallbackTimer)
      currentSync.loadingFallbackTimer = null
    }
    currentSync = null
    if (socket) {
      socket.disconnect()
      socket = null
    }
    deps.clearHaDisconnectDebounce()
    deps.clearHaStatusProbe?.()
    deps.setConnected(false)
  }

  function startParallelPreload(): Promise<boolean> {
    if (preloadPromise) return preloadPromise
    preloadPromise = deps.fetchEntitiesFallback('并行预热', { quiet: true }).finally(() => {
      preloadPromise = null
    })
    return preloadPromise
  }

  function getSocket(): Socket | null {
    return socket
  }

  return {
    connect,
    disconnect,
    startParallelPreload,
    getSocket,
  }
}
