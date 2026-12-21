/** 把「生效性能档位」写到 `<html data-perf="high|medium|low">`。写入是幂等的（值没变不碰 DOM），并且与 `.perf-*` class 同源（同一个`resolveEffectivePerformanceMode`），两者不会给出互相矛盾的结论。 */
import { resolveEffectivePerformanceMode } from './runtime-perf-mode'

/** 生效档位写到 documentElement；同一档位重复调用不产生 attribute mutation。 */
export function applyPerfTierDocument(savedMode: string | null | undefined): void {
  if (typeof document === 'undefined') return
  const effective = resolveEffectivePerformanceMode(savedMode)
  const root = document.documentElement
  if (root.dataset.perf === effective) return
  root.dataset.perf = effective
}
