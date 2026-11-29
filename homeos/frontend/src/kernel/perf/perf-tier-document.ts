/**
 * 把「生效性能档位」写到 `<html data-perf="high|medium|low">`。
 *
 * 为什么不能只靠 `.app-shell.perf-low`：
 * 屏保、地震预警、台网速报、引导向导、媒体全屏标题这几处都 `Teleport to="body"`，
 * 完全落在 `.app-shell` 子树之外。`perf-low` 写在 app-shell 上时，这些浮层照旧跑
 * `backdrop-filter: blur()` 与装饰动画 —— 而它们恰恰是全屏、最费 GPU 的那几层。
 * 写到 `html` 上与挂载位置彻底解耦。
 *
 * 写入是幂等的（值没变不碰 DOM），并且与 `.perf-*` class 同源（同一个
 * `resolveEffectivePerformanceMode`），两者不会给出互相矛盾的结论。
 */
import { resolveEffectivePerformanceMode } from './runtime-perf-mode'

/** 生效档位写到 documentElement；同一档位重复调用不产生 attribute mutation。 */
export function applyPerfTierDocument(savedMode: string | null | undefined): void {
  if (typeof document === 'undefined') return
  const effective = resolveEffectivePerformanceMode(savedMode)
  const root = document.documentElement
  if (root.dataset.perf === effective) return
  root.dataset.perf = effective
}
