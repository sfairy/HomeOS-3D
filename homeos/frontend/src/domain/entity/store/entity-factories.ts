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
/**
 * 实体 store 的传输层：初始化、REST 回退、订阅、冷刷新、模式事件。
 *
 * 这些模块只被同目录的单个消费者一起引用（importer 集合完全相同），且符号无冲突、
 * 无 `from '.'` 自引用 —— 合并前后加载时机不变。
 */

/* ------------------------------------------------------------------
 * cold-refresh
 * ------------------------------------------------------------------ */

/** 与活跃投影 ID，批量调用 ensureEntity 补全缓存，保证用户可见区域的数据可用。 */

const MAX_ENSURE = 120

/** 实体存储接口约束：需提供批量补全方法。 */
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
 *
 * 流程：
 * 1. 读取冷实体按需拉取开关，未开启则直接返回。
 * 2. 合并 pinned 实体 ID 与活跃投影 ID，去重。
 * 3. 截取前 MAX_ENSURE 条，并发调用 ensureEntity 补全。
 * 4. 单条失败仅记录警告，不阻断其他实体补全。
 *
 * @param entitiesStore 实体存储对象，需提供 ensureEntity 方法。
 * @param layoutConfig 布局订阅配置。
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
 * entity-mode-events
 * ------------------------------------------------------------------ */

/** 家庭模式事件注册表（从 entity-store-support.ts 拆回）。 */

// ── entity-mode-events.util ──
type ModeEventHandler = (payload: unknown) => void

/**
 * 创建家庭模式事件注册表
 * @returns listeners（供 ws-bind 派发）+ onHomeModeEvent 订阅 API
 */
export function createEntityModeEventRegistry() {
  // 家庭模式事件监听器列表（home_mode_event 触发时遍历调用）
  const homeModeListeners: ModeEventHandler[] = []

  /**
   * 订阅家庭模式事件
   * @param fn 事件处理函数；非函数时返回空操作退订函数
   * @returns 退订函数，调用后从监听器列表移除该 fn
   */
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
 * entity-store-init
 * ------------------------------------------------------------------ */

/** 实体 store 初始化与全量/分批 hydrate（从 entity-store-support.ts 拆回）。 */

/** 写入一条实体：本地更新则只补属性，否则整条覆盖。 */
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

// ── entity-store-init.util ──
/**
 * 实体 store 初始化与全量/分批 hydrate（从 entities.store 抽离）
 * @param deps 依赖注入对象（entities / totalCount / loadProgress / 各种回调）
 * @returns initStates / 渐进式同步 API / shouldAcceptEntitySnapshot / countVisibleEntities / markEntityLoadReady
 */
export function createEntityInitHelpers(deps: EntityInitDeps) {
  // 批次 token：自增用于丢弃过期批次响应（initStates 并发 / 增量推送场景竞态保护）
  let initStatesBatchToken = 0
  // 最近一次已接受快照时的权限指纹（restrictions），变化时强制接受缩小快照
  let lastAcceptedRestrictionsVersion = ''

  /** 标记加载就绪：进度 100、阶段 'ready' */
  function markEntityLoadReady(): void {
    deps.entityLoadProgress.value = 100
    deps.entityLoadPhase.value = 'ready'
  }

  /**
   * 统计实体列表中可见数量（受实体访问白名单 restrictions 约束）
   * @param entityList 实体列表
   * @returns 可见实体数
   */
  function countVisibleEntities(entityList: HaEntityState[]): number {
    let n = 0
    for (let i = 0; i < entityList.length; i++) {
      if (deps.entityVisible(entityList[i].entity_id!)) n++
    }
    return n
  }

  /**
   * 是否接受本次全量快照（防缩小快照污染）。
   * 策略：
   * - force / fromCache：直接接受
   * - 权限收紧（restrictionsVersion 变化）：强制接受，清除已无权查看的陈旧实体
   * - 内存为空 / incoming >= current：接受
   * - quiet 模式下 incoming < current：静默跳过（轮询刷新场景）
   * - incoming >= current * 接受（少量波动视为可接受）
   * - 否则拒绝（防服务端部分回退污染前端状态）
   * @param incomingVisible 本次快照可见实体数
   * @param options force / fromCache / quiet / reason
   * @returns 是否接受
   */
  function shouldAcceptEntitySnapshot(
    incomingVisible: number,
    { force = false, fromCache = false, quiet = false, reason = '' }: SnapshotAcceptOptions = {},
  ): boolean {
    if (force || fromCache) return true
    // ACL/restrictions 变化后强制接受快照：权限收紧时 incomingVisible 变小，
    // 若仍按 quiet 拒绝，已无权查看的陈旧实体将残留（quiet 拒绝仅用于权限未变时的轮询静默刷新）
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
   * `mergeEntityListAppend` 与 `mergeInitialStatesChunk` 共用这条链，唯一差别是
   * `friendlyNamesMap` 取名的来源：
   * - `merged`：用**合并后**的实体 —— append 场景下本地可能已有 delta，名字以合并结果为准；
   * - `incoming`：用 chunk 原实体 —— 启动分片是快照，名字以快照为准。
   *
   * 两条链此前各抄了一遍（连 `isStaleState` / `mergeChunkIntoNewerEntity` 的分支都相同），
   * 改一处漏一处会让「追加」与「分片」对同一批实体算出不同的新增数。
   *
   * @param entityList 待应用的实体列表
   * @param nameSource friendlyNamesMap 取名用合并后的实体还是入参实体
   * @returns 本次新增的可见实体数（已存在的实体不计入）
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

  /**
   * 追加合并实体列表到内存（不清理已有实体），同步更新 friendlyNamesMap 与 totalCount。
   * @param entityList 待追加的实体列表
   * @returns 本次新增的可见实体数（已存在的实体不计入）
   */
  function mergeEntityListAppend(entityList: HaEntityState[]): number {
    const added = applyEntityBatch(entityList, 'merged')
    if (added) deps.totalCount.value += added
    return added
  }

  /**
   * 应用 IDB 缓存的 deferred 部分（懒加载分流）。
   * 通过 initStatesBatchToken 检查防止过期，requestIdleCallback 让帧让步避免阻塞主线程。
   * @param deferredList 待补全的实体列表
   * @param token 启动时的批次 token；过期则中止
   */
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
   * @param entityList 实体列表
   * @returns 可见实体数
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
    // 只写变化的键、只删快照外的键：整表 delete+insert 会让每个 widget 重渲染两次。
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

  /** 快照实体与内存态合并：内存里更新就保留它（可合并属性），否则用快照。 */
  function mergeWithNewerInMemory(entity: HaEntityState): HaEntityState {
    const previous = deps.entities[entity.entity_id!]
    if (previous && isStaleState(entity.last_updated ?? entity.last_changed, previous)) {
      return mergeChunkIntoNewerEntity(previous, entity)
    }
    return entity
  }

  /** 按最新实体表重建友好名称索引（整体替换，避免残留已删除实体的名字）。 */
  function refreshFriendlyNames(next: Record<string, HaEntityState>): void {
    for (const entityId of Object.keys(deps.friendlyNamesMap)) delete deps.friendlyNamesMap[entityId]
    for (const entityId of Object.keys(next)) {
      const name = getEntityDisplayName(entityId, next[entityId])
      if (name) deps.friendlyNamesMap[entityId] = name
    }
  }

  /**
   * 分批写入实体列表（大数据量路径，超过 largeEntityThreshold 时启用）。
   * 清空已有数据后按 batchSize 分批写入，每批之间 yieldFrame 让帧。
   * @param entityList 实体列表
   * @param token 启动时的批次 token；过期则返回 false
   * @returns 是否成功完成（false 表示被并发批次抢占）
   */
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
    // 已写入的新态，随后又被旧快照盖回。写入侧用 isStaleState；结束后再删快照外实体。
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

  /**
   * 实体初始化完成后的统一收尾。
   * - loading=false、缓存 hydrate 标志位写入
   * - 调度派生重建、应用自适应性能与平板性能模式
   * - 按总数调整 poll tick（大实体阈值启用 2000ms，否则 1000ms）
   * - 非 fromCache 路径触发一次缓存持久化（写入最新全量到 IDB）
   * @param fromCacheFlag 是否来自缓存 hydrate
   */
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

  /**
   * 开启渐进式 initial_states 同步：清空内存并返回新的批次 token。
   * @param _expectedTotal 预期总数（占位，未实际使用）
   * @returns 新的批次 token
   */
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

  /**
   * 合并一个 initial_states chunk 到内存（追加，不清理已有实体）。
   * token 过期则忽略本次 chunk。
   * @param chunk 本次接收的 chunk
   * @param token beginIncrementalInitialStates 返回的 token
   * @param expectedTotal 预期总数（用于进度条）
   */
  function mergeInitialStatesChunk(chunk: HaEntityState[], token: number, expectedTotal = 0): void {
    if (token !== initStatesBatchToken) return
    const sorted = sortEntitiesBySyncPriority(chunk)
    // 启动分片是**快照**：chunk 生成早于 WS 增量时，直接覆盖会把刚到的新状态写回旧值，
    // 而且之后没有任何推送会来纠正它（HA 只在真正变化时才发）。
    // 命中「本地更新」时不整条跳过：本地可能只是 delta 合并出的半实体，
    // 用 chunk 补全缺失属性键（state / 时间戳仍以本地为准）。这条判定在 applyEntityBatch 里。
    const visibleAdded = applyEntityBatch(sorted, 'incoming')
    deps.totalCount.value += visibleAdded
    if (expectedTotal > 0) {
      deps.entityLoadProgress.value = Math.min(65, Math.round((deps.totalCount.value / expectedTotal) * 65))
    } else if (visibleAdded) {
      deps.entityLoadProgress.value = Math.min(65, deps.entityLoadProgress.value + 2)
    }
  }

  /**
   * 完成渐进式 initial_states 同步：标记重建阶段、清除 stale、调用 finishEntityInit。
   * @param token 启动时的批次 token；过期则忽略
   * @param expectedTotal 预期总数（仅用于日志输出）
   */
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

  /**
   * 主入口：写入一批实体到内存（来自 WS initial_states 或 REST 回退）。
   * 关键路径：
   * 1. force=true 时自增批次 token 抢占已有批次
   * 2. 空列表场景：内存也为空时 clearAllEntities，否则仅标记 ready
   * 3. 经 shouldAcceptEntitySnapshot 决策是否接受（防缩小快照污染 + 权限收紧强制接受）
   * 4. 大数据量走 applyEntityListBatched（分批 + yieldFrame），否则走 applyEntityListSync
   * 5. 完成后 finishInit：标记 ready、finishEntityInit、可选调度 deferred 懒加载补全
   * @param entityList 实体列表
   * @param opts fromCache / force / reason / deferredRemainder
   * @returns 完成的 Promise（供调用方串行队列等待）
   */
  /** 权限（ACL/restrictions）版本是否与上次接受的全量快照不同。 */
  function restrictionsChanged(): boolean {
    return (
      typeof deps.restrictionsVersion === 'function' && deps.restrictionsVersion() !== lastAcceptedRestrictionsVersion
    )
  }

  /** 记下本次快照对应的权限版本（无版本钩子时是空操作）。 */
  function markRestrictionsAccepted(): void {
    if (typeof deps.restrictionsVersion === 'function') {
      lastAcceptedRestrictionsVersion = deps.restrictionsVersion()
    }
  }

  /** 空快照：权限版本变了才清空（权威 0）；版本未变多半是抖动，保留内存。 */
  function initStatesEmptyList(): Promise<void> {
    const changed = restrictionsChanged()
    if (deps.totalCount.value === 0 || changed) deps.clearAllEntities()
    if (changed) markRestrictionsAccepted()
    markEntityLoadReady()
    return Promise.resolve()
  }

  function initStates(entityList: HaEntityState[], opts: EntityInitOptions = {}): Promise<void> {
    const { fromCache = false, force = false, reason = '', deferredRemainder = null } = opts
    if (force && !fromCache) {
      initStatesBatchToken++
    }
    if (!entityList || !entityList.length) return initStatesEmptyList()
    const sortedList = fromCache ? entityList : sortEntitiesBySyncPriority(entityList)
    const incomingVisible = countVisibleEntities(sortedList)
    // 权限（ACL/restrictions）变化后的首个全量快照强制接受并记录版本，
    // 保证 fetchEntitiesFallback 预检查与 initStates 二次判断在权限收紧场景下均放行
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

    // 返回批量应用的 Promise，供调用方（wsBatchApplyTail 串行队列）等待完成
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
 * entity-store-rest-fallback
 * ------------------------------------------------------------------ */

/** 实体 store REST 回退与增量同步（从 entity-store-support.ts 拆回）。 */

// ── entity-store-rest-fallback.util ──
/**
 * 实体 store REST 回退与增量同步（从 entities.store 抽离）
 * @param deps 依赖注入对象（apiClient / connected / 各种 ref / shouldAcceptEntitySnapshot 等）
 * @returns fetchAllEntitiesViaRest / fetchEntitiesFallback / fetchEntitiesChangedSince / bindVisibilityFallbackHandler
 */
export function createEntityRestFallbackHelpers(deps: EntityRestFallbackDeps) {
  // 当前在途的 REST 全量拉取 Promise（并发去重）
  let restFetchInFlight: Promise<HaEntityState[]> | null = null

  /**
   * 通过 REST 分页拉取全量实体。
   * - 在途期间复用同一 Promise，避免重复请求
   * - 优先 cursor 翻页；服务端在「未传 page 的页模式」响应里不含 nextCursor，
   *   此时按 total/totalPages 续翻，否则 706 个实体只会拿回第一页（400 条）导致
   *   REST 回退把实体表截断（灯光/离线计数错乱，直到 WS 全量快照或手动刷新才恢复）
   * - 最多 50 轮保护（防止 nextCursor / totalPages 异常导致死循环）
   * @returns 合并后的全量实体列表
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
        // 页模式（无 nextCursor）：按 total 续翻，避免只取到第一页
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

  /**
   * REST 全量回退（WS 同步失败 / 页面恢复可见 fallback 路径）。
   * - 未登录时直接跳过
   * - 经 shouldAcceptEntitySnapshot 决策是否接受（防缩小快照污染）
   * - 接受后调用 initStates 写入、清除 stale、标记 connected
   * - 失败时调用 handleEntityFallbackFailure 统一处理（含 stale 标记）
   * @param reason 触发原因（用于日志）
   * @param options quiet / force
   * @returns 是否回退成功（totalCount > 0）
   */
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
   * - 未连接时直接返回 false
   * - 通过 socketTrack.lastSocketEventAt / lastEventId 作为 since 参数
   * - 成功后逐条 ingestEntitySnapshot（含可见性过滤），并更新 socketTrack
   * @returns 是否成功（失败时由调用方决定是否走全量回退）
   */
  async function fetchEntitiesChangedSince(): Promise<boolean> {
    if (!deps.connected.value) return false
    try {
      const { data } = await fetchEntitiesChanged({
        since: deps.socketTrack.lastSocketEventAt || Date.now() - 60_000,
        lastEventId: deps.socketTrack.lastEventId || 0,
      })
      // 截断（游标来自上一个进程 / 环形缓冲已淘汰）：增量必然有洞，只能整包重拉。
      // 此前无论拿到什么都 `return true`，于是「空结果」被当成已对齐 —— 墙屏永久陈旧。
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

  /**
   * 注册页面可见性回调：恢复可见时优先增量同步，失败则全量回退。
   * - 未登录时直接跳过
   * - 先 ensureWsConnected，若已连接则尝试增量同步
   * - 增量同步失败时调用 fetchEntitiesFallback（quiet 模式）
   */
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
 * entity-store-subscription
 * ------------------------------------------------------------------ */

/** 实体 store 状态订阅与远程通知（从 entity-store-support.ts 拆回）。 */

/** 可选字符串字段：空值收敛成 undefined，避免把空串当成有效载荷 */
function optionalText(value: unknown): string | undefined {
  return value ? String(value) : undefined
}

// ── entity-store-subscription.util ──
/**
 * 实体 store 状态订阅与远程通知（从 entities.store 抽离）
 * @param deps 依赖注入对象（logger / perfStats）
 * @returns remoteNotifications / emitStateListeners / onStateChanged / addRemoteNotification / clearRemoteNotifications
 */
export function createEntitySubscriptionHelpers(deps: EntitySubscriptionDeps) {
  // 远程通知列表（shallowReactive，按 id 去重后 unshift）；条目本身是 reactive，
  // 单条打已读（`entry.read = true`）能直接驱动依赖它的 computed 重算。
  const remoteNotifications = shallowReactive<RemoteNotificationEntry[]>([])
  // 监听器上限警告节流时间戳（30s 一次警告）
  let listenerLimitWarnAt = 0
  // 监听器上限配置热重载节流时间戳（5s 一次 reload）
  let listenerLimitConfigSyncAt = 0

  // 最大监听器数（动态读取，支持热配置）
  const maxListeners = () => getMaxStateListeners()
  // 最大远程通知数（动态读取）
  const maxRemoteNotifications = () => getFrontendConfig().maxRemoteNotifications

  /**
   * 派发状态变更到所有匹配的监听器
   * @param entityId 实体 ID
   * @param newState 新状态（删除时为 null）
   * @param oldState 旧状态（新增时为 null）
   */
  function emitStateListeners(entityId: string, newState: HaEntityState | null, oldState: HaEntityState | null): void {
    dispatchStateListener({ entity_id: entityId, new_state: newState, old_state: oldState }, deps.logger)
  }

  /**
   * 添加一条远程通知到列表。
   * - 缺 id 时用时间戳 + 随机串生成
   * - 按 id 去重：命中已存在条目则原地合并（保留已读状态等最新值），避免列表出现重复项
   * - 超过 maxRemoteNotifications 时截断
   * @param data 通知载荷
   */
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
    // 按 id 去重：同一通知可能经 Socket 即时推送与 REST 重新拉取（如重连刷新）多次到达，
    // 命中已存在条目则原地合并（保留已读状态等最新值），避免列表出现重复项。
    const existingIdx = remoteNotifications.findIndex((n) => n.id === id)
    if (existingIdx !== -1) {
      const existing = remoteNotifications[existingIdx]
      remoteNotifications[existingIdx] = reactive({
        ...existing,
        ...entry,
        // 合并时保留已读：推送缺省 read 时不要把已读打回未读
        read: data.read != null ? Boolean(data.read) : existing.read,
      })
      return
    }
    remoteNotifications.unshift(entry)
    if (remoteNotifications.length > maxRemoteNotifications()) {
      remoteNotifications.length = maxRemoteNotifications()
    }
  }

  /** 清空远程通知列表 */
  function clearRemoteNotifications(): void {
    remoteNotifications.length = 0
  }

  /**
   * 按 id 摘掉一条远程通知（通知中心点 × 的唯一写入路径）。
   *
   * 返回被摘掉的条目与它的原始下标：调用方要调 DELETE，成功就不管，失败时用
   * :func:`restoreRemoteNotification` 插回原位。把「摘 / 插」放在 store 里而不是让
   * composable 直接 `splice` 数组，是为了让列表只被 store 改写 —— 否则任何新写入方
   * 都要再写一遍边界处理，迟早漏一处（重复通知、越界回滚）。
   *
   * @param id 通知 ID
   * @returns 被摘掉的条目与原始下标；未命中返回 ``null``
   */
  function removeRemoteNotification(id: string | number): { entry: RemoteNotificationEntry; index: number } | null {
    const index = remoteNotifications.findIndex((notification) => notification.id === id)
    if (index < 0) return null
    const [entry] = remoteNotifications.splice(index, 1)
    return { entry, index }
  }

  /**
   * 把 :func:`removeRemoteNotification` 摘掉的条目插回原下标（失败的乐观回滚）。
   *
   * @param entry 被摘掉的条目
   * @param index 原始下标；越界时追加到末尾（期间可能已清空/截断列表）
   */
  function restoreRemoteNotification(entry: RemoteNotificationEntry, index: number): void {
    // 期间已被重新推送回来：不要再插一条，保留先到的那份即可。
    if (remoteNotifications.some((notification) => notification.id === entry.id)) return
    remoteNotifications.splice(Math.min(Math.max(0, index), remoteNotifications.length), 0, entry)
  }

  /**
   * 订阅实体状态变化（组件 mounted 时调用，unmounted 时调用返回的退订函数）。
   * 上限保护：
   * - 达上限时先 reloadFrontendConfig 热重载（5s 节流），重新读取 maxListeners
   * - 仍超限时返回空操作函数并打印警告（30s 节流），提示用户提高 maxListeners 或检查未退订监听器
   * @param fn 状态变更处理函数
   * @param options 注册选项（如按 entity_id 索引）
   * @returns 退订函数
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
      // 先尝试 LRU 淘汰一个「宽订阅」旧监听器：上限多半是被漏退订的旧组件占满，
      // 淘汰最新的那个（旧行为）会让刚挂载的组件静默失效。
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
 * entity-store-transport
 * ------------------------------------------------------------------ */

/** Socket.IO 传输层（从 entities.store 抽离） */

/**
 * 创建 Socket.IO 传输层
 * @param deps 依赖注入对象（logger / refs / actions / listeners / 各种回调）
 * @returns connect / disconnect / startParallelPreload / getSocket
 */
export function createEntityTransport(deps: EntityTransportDeps) {
  // 当前 Socket.IO 实例（连接后赋值，断开后置 null）
  let socket: Socket | null = null
  // 在途的并行预热 Promise（去重）
  let preloadPromise: Promise<boolean> | null = null
  // 当前连接级同步状态（含 loadingFallbackTimer）
  let currentSync: EntitySocketSyncState | null = null
  /** IndexedDB 缓存 hydrate 标记：首连必做；重连仅在内存空/stale 时重做 */
  let hydratedOnce = false
  /**
   * 在途连接 Promise：connect() 是异步的（首连要先 await hydrate），
   * 入口的 socket 去重挡不住并发调用，这里用单飞 Promise 保证同一时刻只建一次连。
   */
  let connectPromise: Promise<void> | null = null
  /** 连接世代：disconnect() 递增；在途 connect() 在 await 之后据此放弃建连 */
  let connectEpoch = 0

  /**
   * 建立 Socket.IO 连接。
   * 关键流程：
   * 1. 未认证直接返回；已有会话（connected / active）直接返回，勿拆掉
   * 2. 重建 socket：清理旧实例 + removeAllListeners
   * 3. IDB 缓存回填：首连必做，重连仅当内存空 / stale 时做
   * 4. 缓存恢复失败或实体数 < 50 时启动并行 REST 预热
   * 5. 构造 socketAuth（含 lastSocketEventAt / lastEventId 用于断点续传）
   * 6. 设置 loadingFallbackTimer：12s 超时未收到全量状态则触发 REST 回退
   * 7. bindEntitySocketHandlers 绑定所有事件处理器
   * 8. onTransportReady 通知上层（递增 wsTransportEpoch）
   */
  function connect(): Promise<void> {
    if (deps.isAuthenticated && !deps.isAuthenticated()) return Promise.resolve()
    // connected / active（握手或 polling→websocket 升级中）均视为已有会话，勿拆掉
    if (socket?.connected || socket?.active) return Promise.resolve()
    // 已有在途连接：复用同一个 Promise，勿拆掉
    if (connectPromise) return connectPromise

    const epoch = connectEpoch
    const run = doConnect(epoch)
    connectPromise = run
    void run
      .finally(() => {
        if (connectPromise === run) connectPromise = null
      })
      .catch(() => {
        /* 连接失败仍由 connect() 调用方感知；这里只负责清在途标记 */
      })
    return run
  }

  /** 清理旧 socket 实例（重建连接前调用）。 */
  function clearExistingSocket(): void {
    if (!socket) return
    try {
      // Manager 与 Socket 是两层：只清 socket 会留下叠乘的 reconnect_* 监听。
      socket.io.removeAllListeners('reconnect_attempt')
      socket.io.removeAllListeners('reconnect')
    } catch {
      /* Manager 已销毁时忽略 */
    }
    socket.removeAllListeners()
    socket.disconnect()
    socket = null
  }

  /**
   * IndexedDB 缓存回填：
   * - 首连：始终尝试恢复缓存，缩短白屏；
   * - 重连：仅当内存为空或已标 stale 时再 hydrate，避免与 WS 增量抢写，
   *   同时覆盖「整页被回收后重进 / 长断线后内存已空」场景。
   */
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
   * 动态加载 socket.io-client 与 msgpack parser（B21：从首屏静态依赖中移出）。
   * 失败只记 warn 并返回 null，由调用方放弃本次建连；重连语义不变。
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

  /** RUM：重连尝试只派发事件（采集端批量上报且失败静默），不阻塞 WS 主路径。 */
  function broadcastWsReconnectAttempt(targetSocket: Socket): void {
    targetSocket.on('reconnect_attempt', (attempt: number) => {
      try {
        window.dispatchEvent(new CustomEvent('homeos:ws-reconnect', { detail: { attempt } }))
      } catch {
        /* 事件派发失败不应影响重连 */
      }
    })
  }

  /**
   * 真正执行建连。epoch 是进入时的连接世代：
   * hydrate 可能耗时（IndexedDB），期间若发生 disconnect() / 登出，则放弃本次建连，
   * 避免建出一个「已登出仍在连」的 socket。
   */
  async function doConnect(epoch: number): Promise<void> {
    clearExistingSocket()
    const cacheHydrated = await hydrateCacheIfNeeded()
    // hydrate 期间可能已 disconnect()（登出 / bfcache 冻结）：本次建连作废
    if (epoch !== connectEpoch) return
    if (deps.isAuthenticated && !deps.isAuthenticated()) return

    if (!cacheHydrated || deps.totalCount.value < 50) {
      startParallelPreload().catch((e: unknown) => {
        const msg = e instanceof Error ? e.message : String(e)
        deps.logger.debug(`实体并行预热失败: ${msg}`)
      })
    }

    // 只有「本会话已经收到过事件」才声明基线：仅靠缓存 hydrate 不足以证明本地是最新的
    // （缓存可能是几小时前的，而 since 只回放最近 60s）。此时服务端可只发增量回放。
    const socketAuth = buildEntitySocketAuth(
      deps.track.lastSocketEventAt,
      deps.track.lastEventId,
      deps.track.lastSocketEventAt > 0,
    )
    const socketIoModules = await loadSocketIoModules()
    // 动态加载期间可能已登出 / bfcache 冻结 / 重连：epoch 变了就放弃本次建连。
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

  /**
   * 断开 Socket.IO 连接并清理状态。
   * - 若有未落盘的脏缓存则立即写入
   * - 清除 loadingFallbackTimer 与 currentSync
   * - 清除 HA 断连去抖定时器
   * - 标记 connected=false
   */
  function disconnect(): void {
    // 递增世代并清在途标记：在 await hydrate 的 connect() 会据此放弃建连；
    // 紧随其后的 connect()（reconnectForAuthChange / refreshEntitiesFromServer）能立刻重新发起。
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

  /**
   * 启动并行 REST 预热（与 WS 全量同步竞速）。
   * - 在途期间复用 preloadPromise，避免重复预热
   * - quiet 模式（不弹 toast）
   * @returns 预热 Promise
   */
  function startParallelPreload(): Promise<boolean> {
    if (preloadPromise) return preloadPromise
    preloadPromise = deps.fetchEntitiesFallback('并行预热', { quiet: true }).finally(() => {
      preloadPromise = null
    })
    return preloadPromise
  }

  /** 获取当前 socket 实例（未连接时为 null），供上层读取连接状态 */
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
