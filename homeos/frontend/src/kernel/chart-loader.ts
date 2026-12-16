/** 按需加载 ECharts 并幂等获取图表实例（静态引用不会把 ECharts 拉进入口 chunk）。 */
import type { ECharts } from 'echarts/core'

function chartDomReady(el: HTMLElement | null): el is HTMLElement {
  if (!el) return false
  const { clientWidth, clientHeight } = el
  return clientWidth > 0 && clientHeight > 0
}

/**
 * 容器就绪时在动态 import 后幂等 getOrInitChart；await 期间可通过 isActive 放弃初始化。
 */
export async function ensureDeviceChartOnElement(
  el: HTMLElement | null,
  instance: ECharts | null,
  isActive?: () => boolean,
): Promise<ECharts | null> {
  if (!chartDomReady(el)) return instance
  if (instance) return instance
  const mod = await import('@/kernel/chart')
  if (isActive && !isActive()) return null
  if (!chartDomReady(el)) return null
  return mod.getOrInitChart(el)
}
