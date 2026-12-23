/** 把固定为华丽模式的生效档位写到 `<html data-perf="high">`。写入是幂等的（值没变不碰 DOM）。 */
export function applyPerfTierDocument(): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  if (root.dataset.perf === 'high') return
  root.dataset.perf = 'high'
}
