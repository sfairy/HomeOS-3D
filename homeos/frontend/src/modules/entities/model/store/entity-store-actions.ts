import { reactive } from 'vue'
import { isStaleState } from '@/modules/entities/model/state'
import { getWsPushPublicConfig } from '@/core/config/frontend-config.store.ts'
import type { EntityActionsDeps, HaEntityState } from '@/modules/entities/model/entity'
import { getApiErrorMessage } from '@/core/base/error-message'
import { randomUUID } from '@/core/base/random-uuid'
import { predictOptimistic } from '@/modules/entities/model/store/optimistic'
import { optimisticExpectationSatisfied } from '@/modules/entities/model/store/optimistic-expectation'
import { HA_OFFLINE_DANGEROUS_CONTROL_MSG, blockDangerousHaServiceWhenOffline } from '@/modules/home-assistant/model/ha'
import { useChromeStore } from '../../../../core/state/chrome-store'
import { fetchEntityById } from '@/modules/entities/model/cold-fetch'
import { describeControlOutcome, resolveControlNotice } from '@/modules/entities/model/store/control-outcome'
import type { ControlOutcome, ControlPayload } from '@/modules/entities/model/store/control-outcome'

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
