/** 独立于 echarts 的轻量模块：性能档位固定为华丽模式，始终返回带动画的图表配置。 */
import { resolveEffectivePerformanceMode } from '@/core/perf/runtime-perf-mode'

function isChartAnimationEnabled(): boolean {
  return resolveEffectivePerformanceMode() === 'high'
}

/**
 * 根据性能模式返回图表动画选项（固定为华丽模式）。
 *
 * @returns 华丽模式（high）返回带动画。
 */
export function getKioskAnimationOptions() {
  if (isChartAnimationEnabled()) {
    return { animation: true, animationDuration: 600, animationEasing: 'cubicOut' as const }
  }
  return { animation: false, animationDuration: 0 }
}
