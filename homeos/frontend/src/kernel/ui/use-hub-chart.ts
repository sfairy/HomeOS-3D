/** 各独立 Hub / 模块页通用的 ECharts 挂载：init / resize / dispose， */
import { onMounted, onUnmounted, watch, nextTick, type Ref, type WatchSource } from 'vue'
import type * as EchartsModuleNS from '@/kernel/chart'
import { observeChartResize, scheduleEchartsTask, cancelScheduledEchartsTask } from '@/kernel/ui/chart-resize'

type EchartsModule = typeof EchartsModuleNS
type ChartInst = ReturnType<EchartsModule['default']['init']>

/**
 * Hub 通用图表挂载 composable。
 *
 * 调用场景：各 Hub / 模块页面的 ECharts 图表组件中调用，传入容器 ref 与 option 构造函数。
 *
 * @param elRef 图表容器 DOM 引用
 * @param buildOption 构建 ECharts option 的函数（每次重绘时调用）
 * @param deps 触发重绘的依赖源数组。**按引用 / 值浅比较**：若依赖是对象或数组，
 *   请传「指纹」（只含图表真正消费字段的字符串 computed），不要指望深监听 ——
 *   深监听每次变更都要遍历整个对象，且多个图表订阅同一对象时遍历被乘上图表份数。
 *   参考 `features/notifications/use-notifications-view.ts` 的 analyticsSignature。
 * @returns schedule（手动触发重绘调度）
 */
export function useHubChart(
  elRef: Ref<HTMLElement | null>,
  buildOption: () => Record<string, unknown>,
  deps: WatchSource[],
) {
  /** 调度任务 owner，用于在调度器中唯一标识本实例的任务 */
  const owner = {}
  /** ECharts 实例（惰性创建） */
  let chart: ChartInst | null = null
  /** 尺寸监听卸载函数 */
  let stopResize: (() => void) | null = null
  /** 组件是否已卸载，避免动态 import 完成后创建僵尸实例 */
  let disposed = false
  /** 因容器隐藏/零尺寸跳过了 option 应用；重新可见时 ResizeObserver 需补一次渲染 */
  let needsRender = false

  /**
   * 渲染图表：等待 DOM 更新后初始化/更新 option 并 resize。
   * @param retry 当前重试次数（容器尺寸为 0 时递增重试，最多 12 次）
   */
  async function render(retry = 0) {
    await nextTick()
    if (disposed) return
    const el = elRef.value
    if (!el || el.clientWidth <= 0 || el.clientHeight <= 0) {
      if (retry < 2) scheduleEchartsTask(owner, () => render(retry + 1))
      return
    }
    // 容器被替换时先释放旧 DOM 上的实例，避免后续 setOption/resize 指向脱离文档的 canvas
    if (chart && chart.getDom() !== el) {
      chart.dispose()
      chart = null
    }
    if (!chart) {
      const chartModule = await import('@/kernel/chart')
      if (disposed) return
      const target = elRef.value
      if (!target || target !== el || target.clientWidth <= 0 || target.clientHeight <= 0) return
      // getOrInitChart：并发渲染（onMounted 与 watch 同帧各调度一次）时
      // 两次调用都可能在 await 前通过 ``if (!chart)``，直接 init 会触发 ECharts 重复初始化告警
      chart = chartModule.getOrInitChart(target)
    }
    if (disposed || !chart) return
    chart.setOption(buildOption(), { notMerge: false, replaceMerge: ['series'] })
    needsRender = false
    // 尺寸由 ResizeObserver 负责；`init` 时已按容器尺寸建立坐标系。
  }

  /** 调度一次渲染（取消前一次同 owner 的待执行任务） */
  function schedule() {
    needsRender = true
    scheduleEchartsTask(owner, () => render(0))
  }

  /**
   * 绑定容器尺寸变化监听。
   * @param el 容器元素
   */
  function bindResize(el: HTMLElement | null | undefined) {
    stopResize?.()
    stopResize = null
    if (el) {
      // 容器从隐藏/0 尺寸变为可见时，补尺寸并重放隐藏期间跳过的 option 更新
      stopResize = observeChartResize(el, () => {
        if (chart) chart.resize()
        if (!chart || needsRender) schedule()
      })
    }
  }

  onMounted(() => {
    schedule()
    nextTick(() => {
      if (!disposed) bindResize(elRef.value)
    })
  })

  onUnmounted(() => {
    disposed = true
    cancelScheduledEchartsTask(owner)
    stopResize?.()
    stopResize = null
    chart?.dispose()
    chart = null
  })

  // 依赖变化时调度重绘；浅比较（对象依赖由调用方给指纹，见函数文档）
  watch(deps, () => schedule())
  // 容器引用变化时重新绑定 resize 并触发重绘
  watch(elRef, (el) => {
    bindResize(el)
    if (el) schedule()
  })

  return { schedule }
}
