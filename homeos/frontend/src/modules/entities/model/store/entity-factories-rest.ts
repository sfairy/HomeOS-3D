import type { EntityRestFallbackDeps, HaEntityState } from '@/modules/entities/model/entity'
import { handleEntityFallbackFailure } from '@/modules/entities/model/sync-guards'
import { fetchEntitiesChanged } from '@/modules/entities/api/entities'
import { setStateListenerVisibilityHandler } from '@/modules/entities/model/state'

/** 创建实体 store REST 回退与增量同步助手。 */
export function createEntityRestFallbackHelpers(deps: EntityRestFallbackDeps) {
  let restFetchInFlight: Promise<HaEntityState[]> | null = null

  /** 通过 REST 分页拉取全量实体。最多 50 轮保护（防止 nextCursor / totalPages 异常导致死循环）。 */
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

  /** REST 增量同步：拉取离线期间的实体变更。截断（游标不可信、环形缓冲已淘汰）时增量必然有洞，只能整包重拉。 */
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

/* create-entity-subscription-helpers */
