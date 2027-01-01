/** 可暂停实体状态监听器组合式函数 */
import { onMounted, onUnmounted, onActivated, onDeactivated, watch, unref, type MaybeRefOrGetter } from 'vue'
import { getEntityDomain } from '@homeos/shared/entity'
import { useEntitiesStore } from '@/modules/entities/model/store/entities.store.ts'
import type { EntityStateListenerPayload } from '@/modules/entities/model/entity'

/**
 * 汇总 keep-alive 停用与标签页隐藏两个独立暂停源：
 * 任一为真都应保持暂停，只有两者同时解除才允许恢复监听。
 */
export function resolvePausableListenerPaused(deactivated: boolean, hidden: boolean): boolean {
  return deactivated || hidden
}
/**
 * 在页面隐藏或 keep-alive 停用时暂停实体状态监听，减少批更新扇出。
 * @param {(payload: { entity_id: string, new_state: object | null, old_state: object | null }) => void} callback
 * @param {{
 *   filter?: (payload: { entity_id: string }) => boolean
 *   entityIds?: import('vue').MaybeRefOrGetter<string | string[] | undefined | null>
 *   domains?: import('vue').MaybeRefOrGetter<string[] | undefined | null>
 *   onResume?: () => void
 * }} [options] onResume：全局监听（未传 entityIds/domains）时恢复后的补同步钩子
 * @returns {() => void} 手动取消订阅
 */
export function usePausableStateListener(
  callback: {
    bivarianceHack(payload: EntityStateListenerPayload): void
  }['bivarianceHack'],
  options: {
    filter?: (payload: EntityStateListenerPayload) => boolean
    entityIds?: MaybeRefOrGetter<string | string[] | undefined | null>
    domains?: MaybeRefOrGetter<string[] | undefined | null>
    /** 全局监听场景下恢复后的补同步钩子（范围已知时框架会按缓存现值自动补发） */
    onResume?: () => void
  } = {},
) {
  const entitiesStore = useEntitiesStore()
  /**
   * keep-alive 停用与标签页隐藏是两个相互独立的暂停源：
   * 任一为真都应保持暂停；只有两者同时解除才重新订阅并补发当前值。
   */
  let deactivated = false
  let hidden = typeof document !== 'undefined' && !!document.hidden
  let paused = resolvePausableListenerPaused(deactivated, hidden)
  let subscribed = false
  let unsub = () => {}
  const { filter, entityIds: entityIdsRef, domains: domainsRef } = options
  /** 未传 entityIds/domains 选项时为 intentional 全局监听 */
  const scoped = Object.hasOwn(options, 'entityIds') || Object.hasOwn(options, 'domains')
  const wrapped = (payload: EntityStateListenerPayload) => {
    if (paused) return
    if (filter && !filter(payload)) return
    callback(payload)
  }
  function resolveEntityIds() {
    if (entityIdsRef == null) return undefined
    const raw = typeof entityIdsRef === 'function' ? entityIdsRef() : unref(entityIdsRef)
    if (raw == null || raw === '') return undefined
    return raw
  }
  function resolveDomains() {
    if (domainsRef == null) return undefined
    const raw = typeof domainsRef === 'function' ? domainsRef() : unref(domainsRef)
    if (!raw?.length) return undefined
    return raw
  }
  function unsubscribe() {
    unsub()
    unsub = () => {}
    subscribed = false
  }
  function resubscribe() {
    unsubscribe()
    if (!scoped) {
      unsub = entitiesStore.onStateChanged(wrapped, {})
      subscribed = true
      return
    }
    const domains = resolveDomains()
    const ids = resolveEntityIds()
    if ((ids == null || ids === '' || (Array.isArray(ids) && ids.length === 0)) && !domains?.length) {
      unsub = () => {}
      return
    }
    unsub = entitiesStore.onStateChanged(wrapped, {
      entityIds: ids,
      domains,
    })
    subscribed = true
  }
  if (!paused) resubscribe()
  // 订阅源用轻量指纹替代 deep watch：实体/域列表常为大型数组，
  // deep 比较逐元素遍历开销大；join 指纹在内容变化时才产生新字符串，触发重订阅语义等价。
  const onScopeChange = () => {
    if (paused) return
    resubscribe()
  }
  if (entityIdsRef != null) {
    watch(() => {
      const ids = resolveEntityIds()
      if (Array.isArray(ids)) return ids.join('\u0000')
      return ids ?? null
    }, onScopeChange)
  }
  if (domainsRef != null) {
    watch(() => {
      const domains = resolveDomains()
      if (Array.isArray(domains)) return domains.join('\u0000')
      return domains ?? null
    }, onScopeChange)
  }

  /** 按缓存现值给订阅者补一次回调（不依赖网络，也不会放大成全局扇出） */
  function emitCurrentState(entityId: string) {
    const state = entitiesStore.getEntity(entityId)
    if (!state) return
    wrapped({ entity_id: entityId, new_state: state, old_state: state })
  }

  /**
   * 恢复时补同步：暂停期间被丢弃的推送不会重放，若只等下一次推送，
   * 常亮/壁挂屏在恢复后可能长期停留在暂停前的旧值（冷门实体可能数十分钟才有一次推送）。
   */
  function resyncScope() {
    const ids = resolveEntityIds()
    if (Array.isArray(ids)) {
      for (const id of ids) emitCurrentState(id)
      return
    }
    if (typeof ids === 'string' && ids) {
      emitCurrentState(ids)
      return
    }
    const domains = resolveDomains()
    if (domains?.length) {
      // 按域索引遍历（sensor 等大域不必扫描全部实体），并兼容索引尚未建立的极早期状态。
      const seen = new Set<string>()
      for (const domain of domains) {
        const indexed = entitiesStore.domainEntityIndex.get(domain)
        if (indexed?.size) {
          for (const id of indexed) {
            if (seen.has(id)) continue
            seen.add(id)
            emitCurrentState(id)
          }
          continue
        }
        for (const id of Object.keys(entitiesStore.entities)) {
          if (seen.has(id) || getEntityDomain(id) !== domain) continue
          seen.add(id)
          emitCurrentState(id)
        }
      }
      return
    }
    // 全局监听（无范围）：实体量级上千，逐条补发代价过高，交由调用方自定义钩子
    options.onResume?.()
  }

  /**
   * 汇总两个暂停源并同步订阅状态。
   * 仅在暂停状态真正翻转时取消/恢复订阅；从暂停恢复时补发一次当前值。
   */
  function syncPaused() {
    const shouldPause = resolvePausableListenerPaused(deactivated, hidden)
    if (shouldPause === paused) {
      if (!paused && !subscribed) resubscribe()
      return
    }
    const wasPaused = paused
    paused = shouldPause
    if (paused) {
      unsubscribe()
      return
    }
    resubscribe()
    if (wasPaused) resyncScope()
  }

  const onVisibility = () => {
    hidden = typeof document !== 'undefined' && !!document.hidden
    syncPaused()
  }
  onMounted(() => {
    hidden = typeof document !== 'undefined' && !!document.hidden
    syncPaused()
  })
  onActivated(() => {
    deactivated = false
    syncPaused()
  })
  onDeactivated(() => {
    deactivated = true
    syncPaused()
  })
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility)
  }
  onUnmounted(() => {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onVisibility)
    }
    unsubscribe()
  })
  return unsub
}
