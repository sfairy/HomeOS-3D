import { getWorkerDerivedThreshold } from '@/core/config/frontend-config.store.ts'
import type {
  EntityInitDeps,
  EntityInitOptions,
  HaEntityState,
  SnapshotAcceptOptions,
} from '@/modules/entities/model/entity'
import { setPollTickMs } from '@/core/base/poll-scheduler'
import { getEntityDisplayName } from '@/modules/entities/model/derived'
import { isStaleState, mergeChunkIntoNewerEntity } from '@/modules/entities/model/state'
import { applyAdaptiveFrontendPerf } from '@/core/perf/adaptive-perf'
import { sortEntitiesBySyncPriority } from '@homeos/shared/entity'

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

  /** 是否接受本次全量快照（防缩小快照污染）。 */
  function shouldAcceptEntitySnapshot(
    incomingVisible: number,
    { force = false, fromCache = false, quiet = false, reason = '' }: SnapshotAcceptOptions = {},
  ): boolean {
    if (force || fromCache) return true
    // ACL/restrictions 变化后强制接受快照：权限收紧时 incomingVisible 变小，若仍按 quiet 拒绝，已无权查看的陈旧实体将残留。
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

  /** 应用一批实体到内存（追加合并），返回本次新增的可见实体数。 */
  function applyEntityBatch(entityList: readonly HaEntityState[], nameSource: 'merged' | 'incoming'): number {
    let added = 0
    for (const entity of entityList) {
      const id = entity.entity_id!
      if (!deps.entityVisible(id)) continue
      const previous = deps.entities[id]
      const had = Boolean(previous)
      // 与 mergeInitialStatesChunk 同口径：IDB deferred 可能晚于已应用的 WS 增量，直接覆盖会把灯/锁闪回小时级旧缓存，且之后没有推送纠正。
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

  /** 同步写入实体列表（小数据量路径，无分批）。**不能「先清空再写入」**：REST 全量快照是异步拉取的，期间 WS 可能已经推来更新的状态；清空重写会让旧快照最后落地并覆盖它们。 */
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

    // 软重建：不先清空。critical 队列与 batch 分队时，硬清空会在 yield 窗口丢掉已写入的新态，随后又被旧快照盖回。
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
    // 启动分片是**快照**：chunk 生成早于 WS 增量时，直接覆盖会把刚到的新状态写回旧值，而且之后没有任何推送会来纠正它（HA 只在真正变化时才发）。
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

  /** 主入口：写入一批实体到内存（来自 WS initial_states 或 REST 回退）。force=true 时抢占已有批次；经 shouldAcceptEntitySnapshot 决策后按数据量选同步/分批路径。 */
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
