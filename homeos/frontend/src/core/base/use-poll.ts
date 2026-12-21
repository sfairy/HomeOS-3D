/** 统一轮询组合式函数：全局调度器 + KeepAlive 活跃态 + 可见性感知 + 配置热更新。 */
import { isRef, onActivated, onDeactivated, onMounted, onScopeDispose, onUnmounted, unref, watch, type Ref } from 'vue'
import { schedulePoll } from './poll-scheduler'
import { configEpoch, getWidgetPollInterval } from '@/core/config/frontend-config.store.ts'

/** 未显式提供 key 时用于生成唯一轮询键的自增序号。 */
let pollSequence = 0

export interface PollOptions {
  /** 调度器任务键；相同 key 会覆盖旧任务，缺省时生成唯一键。 */
  key?: string
  /** 页面隐藏时是否暂停（默认交给调度器的可见性语义）。 */
  visibilityAware?: boolean
  /** 是否在挂载后立即错峰执行一次回调（默认 true）。 */
  immediate?: boolean
  /** 小组件轮询键：命中「高级参数 → widgetPollIntervals[key]」时覆盖代码内置间隔。 */
  configKey?: string
}

/**
 * 注册一个随组件生命周期管理的轮询任务。
 *
 * 同时监听 mounted/activated 与 unmounted/deactivated，兼容 `<KeepAlive>` 路由缓存：
 * 切走即停、切回再起，且 `start` 幂等，避免 mounted + activated 双注册。
 */
export function usePoll(
  callback: () => void | Promise<unknown>,
  intervalMs: number | Ref<number> | (() => number),
  options: PollOptions = {},
) {
  const { immediate = true, visibilityAware, configKey } = options
  const key = options.key || `poll:${++pollSequence}`
  let cancel: (() => void) | null = null

  const baseMs = () =>
    typeof intervalMs === 'function' ? intervalMs() : isRef(intervalMs) ? unref(intervalMs) : intervalMs
  const resolveMs = () => {
    const base = baseMs()
    return configKey ? getWidgetPollInterval(configKey, base) : base
  }

  const start = () => {
    if (cancel) return
    cancel = schedulePoll(key, callback, resolveMs(), {
      visibilityAware,
      runImmediately: immediate,
    })
  }
  const stop = () => {
    cancel?.()
    cancel = null
  }

  onMounted(start)
  onActivated(start)
  onUnmounted(stop)
  onDeactivated(stop)
  onScopeDispose(stop)

  // 高级参数（widgetPollIntervals）热更新后重排定时器，无需刷新页面即可生效。
  if (configKey) {
    watch(configEpoch, () => {
      if (!cancel) return
      stop()
      start()
    })
  }

  return { start, stop, refresh: callback, restart: () => (stop(), start()) }
}
