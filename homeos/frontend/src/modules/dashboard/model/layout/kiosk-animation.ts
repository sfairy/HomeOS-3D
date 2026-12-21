/** 独立于 echarts 的轻量模块：仅依据「生效性能档位」返回动画开关。 */
import { useLayoutStore } from '@/modules/dashboard/model/layout/layout.store.ts'
import { resolveEffectivePerformanceMode } from '@/core/perf/runtime-perf-mode'

function isChartAnimationEnabled(): boolean {
  try {
    return resolveEffectivePerformanceMode(useLayoutStore().layoutConfig?.performanceMode) === 'high'
  } catch {
    return false
  }
}

/**
 * 根据性能模式返回图表动画选项。
 *
 * @returns 华丽模式（high）返回带动画；均衡 / 低功耗返回关闭动画。
 */
export function getKioskAnimationOptions() {
  if (isChartAnimationEnabled()) {
    return { animation: true, animationDuration: 600, animationEasing: 'cubicOut' as const }
  }
  return { animation: false, animationDuration: 0 }
}
