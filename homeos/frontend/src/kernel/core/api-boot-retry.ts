/** 场景：页面首次加载时，后端可能尚未就绪（网关返回 502/503/504 或网络错误）。 */
import { isBackendUnreachableError } from '@/kernel/core/error-message'

/**
 * 后端冷启动窗口内的重试上限与间隔。
 *
 * 原来是 40 次 × 3s（约 2 分钟），再叠加 axios 自身的 2 次重试 —— 后端 502 时首屏会
 * 白等两分钟且对同一接口发出上百次请求。改成 3 次 × 2s（约 6s）后：
 * - 正常冷启动（几秒内就绪）照样能等到；
 * - 真起不来时快速失败，交给离线页 / 重试按钮，而不是把用户挂在等待态。
 */
const API_BOOT_RETRY_MAX = 3
const API_BOOT_RETRY_DELAY_MS = 2000

/** 重试可选项：覆盖默认最大次数与间隔 */
interface BackendBootRetryOptions {
  /** 最大尝试次数（含首次），默认 API_BOOT_RETRY_MAX */
  maxAttempts?: number
  /** 两次尝试之间的间隔（毫秒），默认 API_BOOT_RETRY_DELAY_MS */
  delayMs?: number
}

/**
 * 在后端不可达（502/503/504/网络错误）时重试，用于页面首次加载。
 * @param fn 实际要执行的异步操作
 * @param options 重试参数覆盖
 * @returns fn 的成功返回值
 * @throws 当错误不属于后端不可达，或达到最大次数仍失败时抛出最近一次错误
 */
export async function withBackendBootRetry<T>(fn: () => Promise<T>, options: BackendBootRetryOptions = {}): Promise<T> {
  const maxAttempts = options.maxAttempts ?? API_BOOT_RETRY_MAX
  const delayMs = options.delayMs ?? API_BOOT_RETRY_DELAY_MS
  let lastError: unknown
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await fn()
    } catch (err) {
      lastError = err
      // 非后端不可达错误，或已是最后一次尝试，直接抛出，不重试
      if (!isBackendUnreachableError(err) || attempt >= maxAttempts - 1) throw err
      await new Promise((r) => setTimeout(r, delayMs))
    }
  }
  throw lastError
}
