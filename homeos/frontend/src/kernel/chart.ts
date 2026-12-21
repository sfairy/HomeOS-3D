/**
 * ECharts 运行时入口：注册图表/组件并暴露按需实例初始化。
 *
 * 纯机制/常量已拆到 `@/kernel/chart-primitives`，需要图表实例时再从本模块动态导入
 * `import('@/kernel/chart')`，确保 ECharts 留在独立异步 chunk 里。
 */
import * as echarts from 'echarts/core'
import type { ECharts, EChartsInitOpts } from 'echarts/core'
import { LineChart, BarChart, HeatmapChart, PieChart, RadarChart, GaugeChart } from 'echarts/charts'
import {
  GridComponent,
  TooltipComponent,
  LegendComponent,
  VisualMapComponent,
  DataZoomComponent,
  GraphicComponent,
  RadarComponent,
} from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
// `chart-tip__*` 类名由 formatter 产出；样式表必须随之加载，否则 tooltip 内部排版失效
// （CSP `style-src 'self'` 不允许 formatter 里写行内样式，见该文件头注释）。
import '@/styles/bundled/kernel/chart-tooltip.css'

export * from './chart-primitives'

echarts.use([
  LineChart,
  BarChart,
  HeatmapChart,
  PieChart,
  RadarChart,
  GaugeChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  VisualMapComponent,
  DataZoomComponent,
  GraphicComponent,
  RadarComponent,
  CanvasRenderer,
])

export default echarts

/**
 * 幂等获取图表实例：容器已有实例时复用，否则新建。
 *
 * ECharts 的 ``init`` 在容器已有实例时会打印
 * ``There is a chart instance already initialized on the dom.`` 并返回既有实例。
 * 因此并发初始化（典型场景：动态 import 期间数据 watch 再次触发渲染，两次调用
 * 都在 await 前通过了 ``if (!chart)`` 判断）会在开发期刷出该告警，
 * 生产构建（``NODE_ENV === 'production'``）下静默。
 *
 * 这里先查 ECharts 自身的 DOM 注册表，命中即复用 —— 与 ``init`` 的既有实例分支
 * 行为完全一致，仅消除告警。所有 ``init`` 调用点应改用本函数。
 *
 * @param dom 图表容器
 * @param theme 主题，默认 undefined
 * @param opts 初始化选项（如显式传入 width / height 以避免测量期告警）
 * @returns 容器上的既有实例，或新建实例
 */
export function getOrInitChart(dom: HTMLElement, theme?: string | object | null, opts?: EChartsInitOpts): ECharts {
  const existingChart = echarts.getInstanceByDom(dom)
  if (existingChart) return existingChart
  // 图表 backing store 跟 `devicePixelRatio` 平方增长：一块 480×220 的画布在 DPR 2 下
  // 是 1.7MB，墙屏同时挂 5 张图（通知页）≈ 8MB，且每次动画都要填 4 倍像素。
  // 这些图表的渲染半径很小，1.5 已经足够，与 2 在视觉上不可分辨。
  const requestedDpr =
    typeof opts?.devicePixelRatio === 'number'
      ? opts.devicePixelRatio
      : typeof devicePixelRatio === 'number'
        ? devicePixelRatio
        : 1
  const chartOpts: EChartsInitOpts = {
    ...opts,
    devicePixelRatio: Math.min(requestedDpr, 1.5),
  }
  return echarts.init(dom, theme, chartOpts)
}
