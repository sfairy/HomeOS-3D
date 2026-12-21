import { type Ref, toRaw } from 'vue'
import { getEntityDomain } from '@homeos/shared/entity'
import type { EntitiesMap, HaEntityState } from '@/modules/entities/model/entity'
import {
  buildEntityCacheKey,
  clearEntityCache,
  entityCacheShardToken,
  getEntityCacheSaveDebounceMs,
  isEntityCacheEnabled,
  loadEntityCache,
  saveEntityCacheShards,
} from '@/modules/entities/model/idb-cache'
import { partitionEntitiesForCacheHydrate } from '@/modules/entities/model/sync-guards'
import type { UILayoutConfig } from '@/modules/dashboard/model/layout-config'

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
  /**
   * 缓存写入世代：取消定时器 / 清理登录缓存时递增。
   * 异步 IDB 读写完成后校验 epoch，旧会话结果不得更新 savedAt / 清 dirty / 水合实体。
   */
  let cacheEpoch = 0
  function bumpCacheEpoch(): number {
    cacheEpoch += 1
    return cacheEpoch
  }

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
      const epoch = cacheEpoch
      const startedGeneration = dirtyGeneration
      const cacheKey = deps.currentEntityCacheKey()
      lastWrittenCacheKey = cacheKey
      const ok = await saveEntityCacheShards(cacheKey, snapshot.shards, {
        fullSnapshot: snapshot.fullSnapshot,
      })
      // 登出 / 切换账号 / 取消定时器后，旧写入结果不得回写保存时间或清空新脏标记。
      if (epoch !== cacheEpoch) return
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
    bumpCacheEpoch()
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
    bumpCacheEpoch()
    if (persistCacheTimer && persistCacheTimer !== -1) {
      clearTimeout(persistCacheTimer)
    }
    persistCacheTimer = null
    const cacheKey = lastWrittenCacheKey
    lastWrittenCacheKey = null
    lastPersistAt = 0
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
    const epoch = cacheEpoch
    const run = () => {
      persistCacheTimer = null
      if (epoch !== cacheEpoch) return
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
      const epoch = cacheEpoch
      const snapshot = await loadEntityCache(deps.currentEntityCacheKey())
      // 读取期间登出 / 清理缓存：旧账号快照不得再灌回内存。
      if (epoch !== cacheEpoch) return false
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
