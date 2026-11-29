/** 首次失败的等待时长（毫秒）。 */
export const REPORT_BACKOFF_BASE_MS = 10_000
/** 退避上限（毫秒）:不无限增长,避免网络恢复后还要等太久才回到正常上报。 */
export const REPORT_BACKOFF_MAX_MS = 120_000

export function nextReportBackoffMs(currentMs: number): number {
  if (!Number.isFinite(currentMs) || currentMs <= 0) return REPORT_BACKOFF_BASE_MS
  return Math.min(currentMs * 2, REPORT_BACKOFF_MAX_MS)
}

/**
 * 本次尝试是否应被退避跳过。
 *
 * @param nowMs 当前时刻（`Date.now()`）
 * @param nextAttemptAtMs 允许再次尝试的时刻；`0` 表示立即允许
 */
export function isReportBackedOff(nowMs: number, nextAttemptAtMs: number): boolean {
  if (!Number.isFinite(nextAttemptAtMs) || nextAttemptAtMs <= 0) return false
  return nowMs < nextAttemptAtMs
}
