import { getFrontendConfig, getMaxStateListeners, reloadFrontendConfig } from '@/core/config/frontend-config.store.ts'
import { logger } from '@/core/base/logger'
import type {
  EntitySubscriptionDeps,
  EntityStateListenerFn,
  HaEntityState,
  RegisterStateListenerOptions,
  RemoteNotificationEntry,
  RemoteNotificationPayload,
} from '@/modules/entities/model/entity'
import {
  dispatchStateListener,
  evictOldestBroadListener,
  getStateListenerCount,
  getStateListenerStats,
  registerStateListener,
} from '@/modules/entities/model/state'
import { reactive, shallowReactive } from 'vue'
import { formatLocaleTime } from '@/core/format/text'

function optionalText(value: unknown): string | undefined {
  return value ? String(value) : undefined
}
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

  /** 订阅实体状态变化。达上限时先 reloadFrontendConfig 热重载（5s 节流），再尝试 LRU 淘汰宽订阅监听器，仍超限则返回空函数并 30s 节流警告。 */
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

/* create-entity-transport */
