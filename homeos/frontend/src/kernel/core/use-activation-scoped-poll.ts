import { onActivated, onDeactivated, onMounted, onScopeDispose, onUnmounted } from 'vue'
import { schedulePoll } from './poll-scheduler'

/** 轮询可选参数（与全局调度器一致）。 */
interface ActivationScopedPollOptions {
  /** 页面隐藏时是否跳过（默认交给调度器的 visibilityAware 语义）。 */
  visibilityAware?: boolean
}

/**
 * 把「定时请求」绑定到路由/组件的**活跃**状态，而不是挂载状态。
 *
 * 背景：`MainLayout` 用 `<KeepAlive :max="8">` 缓存路由实例，切走只触发 `deactivated`，
 * 不触发 `unmounted`。只挂 `onMounted/onUnmounted` 的轮询在切到别的 Tab 后会一直跑
 * （安防 6/min、诊断 15/min、客户端功率 3/min…），用户什么都没看却在持续请求。
 *
 * 这里同时挂 mounted/activated 与 unmounted/deactivated，并且 `start` 幂等，
 * 所以首次进入时「mounted + activated」双触发不会注册两份任务。
 *
 * @param key 调度器里的任务键（同键会覆盖，调用方需保证唯一）
 * @param callback 每次到期时执行
 * @param intervalMs 间隔（毫秒）
 * @returns `{ start, stop, refresh }`，供需要手动控制（例如暂停开关）的调用方使用
 */
export function useActivationScopedPoll(
  key: string,
  callback: () => void,
  intervalMs: number,
  options: ActivationScopedPollOptions = {},
) {
  let cancel: (() => void) | null = null
  const start = () => {
    if (cancel) return
    cancel = schedulePoll(key, callback, intervalMs, options)
  }
  const stop = () => {
    cancel?.()
    cancel = null
  }
  onMounted(start)
  onActivated(start)
  onUnmounted(stop)
  onDeactivated(stop)
  // 不在组件作用域里（例如在测试或工具函数里调用）时也能收尾。
  onScopeDispose(stop)
  return { start, stop, refresh: callback }
}
