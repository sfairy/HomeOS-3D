/**
 * 时长格式化（跨页面共用）。
 *
 * 各调用点的单位、精度与文案属于既有产品展示口径，因此这里以**单位 + 风格**命名导出，
 * 每个函数保持原实现逐字输出，不再在页面里各抄一份分支逻辑：
 * - `formatDurationMsZhCoarse`：毫秒 → 「45分钟 / 2小时30分钟」；
 * - `formatDurationMsAdaptive`：毫秒 → 「500ms / 2s / 3m / 1.5h / 2.0d」；
 * - `formatDurationMsEnShort`：毫秒 → 「500ms / 1.5s」；
 * - `formatDurationSecondsZh`：秒 → 「30 秒 / 5 分钟 / 2 小时 5 分 / 1 天 3 时」；
 * - `formatDurationSecondsClock`：秒 → 「5:07 / 1:05:07」；
 * - `formatDurationMsHm` / `formatDurationMsHmPadded`：毫秒 → 「1h25m / 25m」。
 */

/** 毫秒 → 粗粒度中文；null / NaN → 「—」。 */
export function formatDurationMsZhCoarse(ms: number | null | undefined): string {
  if (ms == null || Number.isNaN(ms)) return '—'
  const minutes = Math.round(ms / 60000)
  if (minutes < 60) return `${minutes}分钟`
  const hours = Math.floor(minutes / 60)
  const mins = minutes % 60
  return mins > 0 ? `${hours}小时${mins}分钟` : `${hours}小时`
}

/** 毫秒 → 自适应紧凑英文；<= 0 或非有限 → 「—」。 */
export function formatDurationMsAdaptive(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return '—'
  if (ms < 1000) return `${ms}ms`
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`
  if (ms < 3_600_000) return `${Math.round(ms / 60_000)}m`
  if (ms < 86_400_000) return `${(ms / 3_600_000).toFixed(1)}h`
  return `${(ms / 86_400_000).toFixed(1)}d`
}

/** 毫秒 → 毫秒/一位小数秒；null 或非有限 → 「—」。 */
export function formatDurationMsEnShort(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms)) return '—'
  if (ms < 1000) return `${ms}ms`
  return `${(ms / 1000).toFixed(1)}s`
}

/** 秒 → 中文分段；<= 0 或非有限 → 「—」。 */
export function formatDurationSecondsZh(seconds: unknown): string {
  const total = Number(seconds)
  if (!Number.isFinite(total) || total <= 0) return '—'
  if (total < 60) return `${Math.round(total)} 秒`
  const minutes = Math.floor(total / 60)
  if (minutes < 60) return `${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时 ${minutes % 60} 分`
  return `${Math.floor(hours / 24)} 天 ${hours % 24} 时`
}

/** 秒 → 时钟（`m:ss` / `h:mm:ss`），负数按 0。 */
export function formatDurationSecondsClock(sec: number): string {
  const totalSeconds = Math.max(0, Math.round(sec))
  const h = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (h > 0) return `${h}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

/** 毫秒 → 紧凑小时/分钟（`1h25m` / `25m`）；<= 0 返回空串。 */
export function formatDurationMsHm(ms: number): string {
  if (ms <= 0) return ''
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  return h > 0 ? `${h}h${m}m` : `${m}m`
}

/** 毫秒 → 固定两段小时/分钟（`0h25m` / `1h05m`），用于「日照 13h25m」这类固定格式。 */
export function formatDurationMsHmPadded(ms: number): string {
  const h = Math.floor(ms / 3_600_000)
  const m = Math.floor((ms % 3_600_000) / 60_000)
  return `${h}h${m}m`
}
