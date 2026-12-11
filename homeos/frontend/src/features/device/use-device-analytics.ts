/**
 * 本文件由 2 个同特征族模块合并而成（判据见 STRUCTURE-DECISIONS.md §7.3，簇清单见 §8.2）。
 *
 * 合并依据：这些文件的**调用方集合完全相同**，且文件名共享同一特征前缀，
 * 属于同一职责的多个切面，而不是「主题相近」。原文件：
 *   - use-device-analytics-charts.ts
 *   - use-device-analytics-metrics.ts
 */
import { getDomainLabel, resolveDomainId } from '@/domain/device/labels'
import { getEntityDisplayName } from '@/domain/entity/derived'
import type { useEntitiesStore } from '@/domain/entity/store/entities.store'
import type { useDeviceAnalyticsDashboard } from '@/features/device/analytics-dashboard'
import type { useDeviceHealthTrend } from '@/features/device/model/device'
import type * as EchartsModuleNS from '@/kernel/chart'
import {
  DEVICE_CHART_COLORS,
  deviceChartBase,
  deviceChartGrid,
  deviceChartLegend,
  deviceChartTooltip,
  deviceChartXAxis,
  deviceChartYAxis,
  devicePieTooltip,
  ensureDeviceChartOnElement,
  formatDualMetricTooltip,
  formatHeatmapTooltip,
} from '@/kernel/chart'
import type { EChartsCoreOption } from 'echarts/core'
import { computed, nextTick, ref, type ComputedRef, type Ref } from 'vue'

/* ===== 以下来自 use-device-analytics-charts.ts ===== */
/* ── 原 frontend\src\composables\device\useDeviceAnalyticsCharts.ts 的实现 ── */
/**
 * 设备分析图表组合式函数模块
 * - 提供设备分析仪表盘中各类图表的渲染和管理能力
 * - 支持趋势图、域分布饼图、热力图、健康趋势图、事件统计图等多种图表类型
 * - 处理图表的生命周期管理（挂载/卸载）、尺寸变化响应、交互事件绑定
 * - 提供数据导出功能（CSV 格式）
 */

/** ECharts 模块类型（仅类型引用，运行时经动态 import 懒加载） */
type EchartsModule = typeof EchartsModuleNS
/** ECharts 实例类型 */
type ChartInst = ReturnType<EchartsModule['default']['init']>

/** 仪表板摘要数据类型 */
type Summary = ReturnType<typeof useDeviceAnalyticsDashboard>['summary']
/** 事件统计数据类型 */
type EventsStats = ReturnType<typeof useDeviceAnalyticsDashboard>['eventsStats']
/** 健康趋势数据类型 */
type HealthTrend = ReturnType<typeof useDeviceHealthTrend>['trend']

/**
 * 设备分析图表组合式函数选项接口
 */
export function useDeviceAnalyticsCharts(options: {
  /** 组件可见性 */
  visible: ComputedRef<boolean>
  /** 加载状态 */
  loading: Ref<boolean>
  /** 错误信息 */
  error: Ref<string | null>
  /** 是否有数据 */
  hasData: ComputedRef<boolean>
  /** 当前激活的标签页 */
  activeTab: Ref<'overview' | 'activity' | 'health' | 'alerts'>
  /** 统计天数 */
  days: Ref<number>
  /** 摘要数据 */
  summary: Summary
  /** 事件统计数据 */
  eventsStats: EventsStats
  /** 健康趋势数据 */
  healthTrend: HealthTrend
  /** 热力图设备数据 */
  heatmapDevices: ComputedRef<Array<{ entityId: string; daily: Array<{ day: string; onCount: number }> }>>
  /** 事件域分布条目 */
  eventDomainEntries: ComputedRef<Array<[string, number]>>
  /** 实体存储 */
  entitiesStore: ReturnType<typeof useEntitiesStore>
  /** 域过滤回调 */
  onFilterDomain: (domain: string) => void
  /** 实体过滤回调 */
  onFilterEntity: (entityId: string) => void
  /** 刷新健康数据 */
  refreshHealth: () => void
  /** 刷新所有数据 */
  refresh: () => Promise<void>
}) {
  const {
    visible,
    loading,
    error,
    hasData,
    activeTab,
    days,
    summary,
    healthTrend,
    heatmapDevices,
    eventDomainEntries,
    entitiesStore,
    onFilterDomain,
    onFilterEntity,
    refreshHealth,
    refresh,
  } = options

  /** 趋势图表容器引用 */
  const trendChartRef = ref<HTMLElement | null>(null)
  /** 域分布图表容器引用 */
  const domainChartRef = ref<HTMLElement | null>(null)
  /** 热力图图表容器引用 */
  const heatmapChartRef = ref<HTMLElement | null>(null)
  /** 事件统计图表容器引用 */
  const eventsChartRef = ref<HTMLElement | null>(null)
  /** 健康趋势图表容器引用 */
  const healthTrendRef = ref<HTMLElement | null>(null)

  /** 趋势图表实例 */
  let trendChart: ChartInst | null = null
  /** 域分布图表实例 */
  let domainChart: ChartInst | null = null
  /** 热力图图表实例 */
  let heatmapChart: ChartInst | null = null
  /** 事件统计图表实例 */
  let eventsChart: ChartInst | null = null
  /** 健康趋势图表实例 */
  let healthTrendChart: ChartInst | null = null
  /** 尺寸变化观察器 */
  let resizeObserver: ResizeObserver | null = null
  /** 是否已有渲染任务在调度中 */
  let renderScheduled = false

  /**
   * 获取实体显示名称
   *
   * @param id 实体 ID
   * @returns 实体显示名称（解析不到给占位文案，不回落实体 ID）
   */
  function entityName(id: string) {
    return getEntityDisplayName(id, entitiesStore.entities[id]) || '未命名实体'
  }

  /**
   * 调度图表渲染任务
   *
   * 使用 nextTick 延迟执行，避免重复调度
   */
  function scheduleRender() {
    if (renderScheduled || !visible.value) return
    renderScheduled = true
    nextTick(() => {
      renderScheduled = false
      void renderAll()
    })
  }

  /**
   * 绑定域分布图表的点击事件
   *
   * 点击图表区域时触发域过滤回调
   */
  function bindDomainChartClick() {
    domainChart?.off('click')
    domainChart?.on('click', (params) => {
      const data = params.data as { domainId?: string; name?: string } | undefined
      const domain = data?.domainId || resolveDomainId(String(params.name || ''))
      if (domain) onFilterDomain(domain)
    })
  }

  /**
   * 绑定事件统计图表的点击事件
   *
   * 点击图表区域时触发域过滤回调
   */
  function bindEventsChartClick() {
    eventsChart?.off('click')
    eventsChart?.on('click', (params) => {
      const data = params.data as { domainId?: string; name?: string } | undefined
      const domain = data?.domainId || resolveDomainId(String(params.name || ''))
      if (domain) onFilterDomain(domain)
    })
  }

  /**
   * 绑定热力图的点击事件
   *
   * 点击热力图单元格时触发实体过滤回调
   */
  function bindHeatmapClick() {
    heatmapChart?.off('click')
    heatmapChart?.on('click', (params) => {
      const val = params.value
      if (!Array.isArray(val)) return
      const yIdx = val[1]
      if (typeof yIdx !== 'number') return
      const device = heatmapDevices.value[yIdx]
      if (device) onFilterEntity(device.entityId)
    })
  }

  /**
   * 渲染使用趋势图表（切换次数 + 运行时长）
   */
  async function renderTrendChart() {
    trendChart = await ensureDeviceChartOnElement(trendChartRef.value, trendChart)
    if (!trendChart) return
    const daily = summary.value.dailyTotals || []
    const labels = daily.map((day) => day.day.slice(5))
    trendChart.setOption(
      {
        ...deviceChartBase(),
        tooltip: {
          ...deviceChartTooltip(),
          trigger: 'axis',
          confine: true,
          formatter: (params: unknown) =>
            formatDualMetricTooltip(params, [
              { name: '切换次数', unit: '次' },
              { name: '运行时长', unit: '分钟' },
            ]),
        },
        legend: deviceChartLegend(),
        grid: deviceChartGrid({ top: 36 }),
        xAxis: deviceChartXAxis(labels),
        yAxis: [
          { ...deviceChartYAxis('次数(次)'), position: 'left' },
          { ...deviceChartYAxis('时长(分)'), position: 'right', splitLine: { show: false } },
        ],
        series: [
          {
            name: '切换次数',
            type: 'line',
            smooth: true,
            data: daily.map((day) => day.onCount),
            itemStyle: { color: DEVICE_CHART_COLORS.accent },
            areaStyle: { color: 'rgba(56,189,248,0.12)' },
          },
          {
            name: '运行时长',
            type: 'line',
            smooth: true,
            yAxisIndex: 1,
            data: daily.map((day) => Math.round(day.totalRuntimeMs / 60000)),
            itemStyle: { color: DEVICE_CHART_COLORS.purple },
          },
        ],
      } satisfies EChartsCoreOption,
      true,
    )
    trendChart.resize()
  }

  /**
   * 渲染域分布饼图
   */
  async function renderDomainChart() {
    domainChart = await ensureDeviceChartOnElement(domainChartRef.value, domainChart)
    if (!domainChart) return
    const domains = summary.value.domainBreakdown || []
    domainChart.setOption(
      {
        ...deviceChartBase(),
        tooltip: { ...devicePieTooltip(), confine: true, appendTo: 'body' },
        series: [
          {
            type: 'pie',
            radius: ['45%', '68%'],
            data: domains.map((domain) => ({
              name: getDomainLabel(domain.domain),
              value: domain.onCount,
              domainId: domain.domain,
            })),
            label: { show: false },
            emphasis: { scale: false, label: { show: false } },
          },
        ],
      } satisfies EChartsCoreOption,
      true,
    )
    domainChart.resize()
    bindDomainChartClick()
  }

  /**
   * 渲染设备使用热力图
   */
  async function renderHeatmapChart() {
    if (!heatmapDevices.value.length) return
    heatmapChart = await ensureDeviceChartOnElement(heatmapChartRef.value, heatmapChart)
    if (!heatmapChart) return
    const devices = heatmapDevices.value
    const dayLabels = (summary.value.dailyTotals || []).map((day) => day.day.slice(5))
    const data: Array<[number, number, number]> = []
    devices.forEach((device, yIdx) => {
      dayLabels.forEach((_, xIdx) => {
        const fullDay = summary.value.dailyTotals[xIdx]?.day
        const row = device.daily.find((day) => day.day === fullDay)
        data.push([xIdx, yIdx, row?.onCount ?? 0])
      })
    })
    heatmapChart.setOption(
      {
        ...deviceChartBase(),
        tooltip: {
          position: 'top',
          ...deviceChartTooltip(),
          confine: true,
          formatter: (params: unknown) => {
            const item = (Array.isArray(params) ? params[0] : params) as {
              data?: [number, number, number]
            }
            const point = item?.data
            if (!Array.isArray(point)) return ''
            const [xIdx, yIdx, count] = point
            const dayLabel = dayLabels[xIdx] ?? ''
            const device = devices[yIdx]
            return formatHeatmapTooltip(dayLabel, entityName(device?.entityId ?? ''), count ?? 0)
          },
        },
        grid: { height: '72%', top: '6%', left: 88, right: 12, bottom: 32 },
        xAxis: {
          type: 'category',
          name: '日期',
          data: dayLabels,
          splitArea: { show: true },
          axisLabel: { color: DEVICE_CHART_COLORS.axis, fontSize: 9 },
        },
        yAxis: {
          type: 'category',
          name: '设备',
          data: devices.map((device) => entityName(device.entityId).slice(0, 12)),
          axisLabel: { color: DEVICE_CHART_COLORS.axis, fontSize: 9 },
        },
        visualMap: {
          min: 0,
          max: Math.max(10, ...data.map((point) => point[2])),
          calculable: false,
          orient: 'horizontal',
          left: 'center',
          bottom: 0,
          itemWidth: 10,
          itemHeight: 80,
          inRange: { color: ['#1e293b', '#38bdf8', '#fbbf24'] },
          text: ['多', '少'],
          textStyle: { color: DEVICE_CHART_COLORS.axis, fontSize: 9 },
        },
        series: [{ type: 'heatmap', data, label: { show: false } }],
      } satisfies EChartsCoreOption,
      true,
    )
    heatmapChart.resize()
    bindHeatmapClick()
  }

  /**
   * 渲染健康趋势图表（离线设备数 + 低电量设备数）
   */
  async function renderHealthTrendChart() {
    if (healthTrend.value.length < 2) return
    healthTrendChart = await ensureDeviceChartOnElement(healthTrendRef.value, healthTrendChart)
    if (!healthTrendChart) return
    const rows = healthTrend.value
    const labels = rows.map((row) => row.day.slice(5))
    healthTrendChart.setOption(
      {
        ...deviceChartBase(),
        tooltip: { ...deviceChartTooltip(), trigger: 'axis', confine: true },
        legend: { textStyle: { color: DEVICE_CHART_COLORS.axis, fontSize: 10 } },
        grid: deviceChartGrid(),
        xAxis: deviceChartXAxis(labels),
        yAxis: deviceChartYAxis('数量'),
        series: [
          {
            name: '离线',
            type: 'line',
            smooth: true,
            areaStyle: { color: 'rgba(248,113,113,0.12)' },
            data: rows.map((row) => row.offline),
            itemStyle: { color: DEVICE_CHART_COLORS.red },
          },
          {
            name: '低电量',
            type: 'line',
            smooth: true,
            areaStyle: { color: 'rgba(251,191,36,0.12)' },
            data: rows.map((row) => row.lowBattery),
            itemStyle: { color: DEVICE_CHART_COLORS.amber },
          },
        ],
      } satisfies EChartsCoreOption,
      true,
    )
    healthTrendChart.resize()
  }

  /**
   * 渲染事件统计柱状图
   */
  async function renderEventsChart() {
    if (!eventDomainEntries.value.length) return
    eventsChart = await ensureDeviceChartOnElement(eventsChartRef.value, eventsChart)
    if (!eventsChart) return
    const entries = eventDomainEntries.value
    eventsChart.setOption(
      {
        ...deviceChartBase(),
        tooltip: { ...deviceChartTooltip(), confine: true },
        grid: deviceChartGrid(),
        xAxis: deviceChartXAxis(entries.map(([domain]) => getDomainLabel(domain))),
        yAxis: deviceChartYAxis('事件(次)'),
        series: [
          {
            type: 'bar',
            data: entries.map(([domain, count]) => ({
              name: getDomainLabel(domain),
              value: count,
              domainId: domain,
            })),
            itemStyle: { color: DEVICE_CHART_COLORS.green, borderRadius: [4, 4, 0, 0] },
          },
        ],
      } satisfies EChartsCoreOption,
      true,
    )
    eventsChart.resize()
    bindEventsChartClick()
  }

  /**
   * 根据当前激活的标签页渲染对应图表
   */
  async function renderActiveTab() {
    if (!visible.value || loading.value || error.value || !hasData.value) return
    switch (activeTab.value) {
      case 'overview':
        await renderTrendChart()
        await renderDomainChart()
        break
      case 'activity':
        await renderHeatmapChart()
        break
      case 'health':
        await renderHealthTrendChart()
        await renderEventsChart()
        break
      case 'alerts':
        break
    }
  }

  /**
   * 渲染所有图表
   */
  async function renderAll() {
    await renderActiveTab()
  }

  /**
   * 重新加载数据并渲染图表
   */
  async function reload() {
    refreshHealth()
    await refresh()
    scheduleRender()
  }

  /**
   * 导出设备使用统计数据为 CSV 文件
   */
  function exportCsv() {
    if (!summary.value.topDevices.length) return
    // CSV 表头
    const rows = [['排名', 'entity_id', '名称', '切换次数', '运行时长(分钟)']]
    // 数据行
    summary.value.topDevices.forEach((device, i) => {
      rows.push([
        String(i + 1),
        device.entityId,
        entityName(device.entityId),
        String(device.onCount),
        String(Math.round(device.totalRuntimeMs / 60000)),
      ])
    })
    const csv = rows.map((row) => row.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(',')).join('\n')
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `device-usage-${days.value}d.csv`
    anchor.click()
    URL.revokeObjectURL(url)
  }

  /**
   * 处理窗口尺寸变化
   */
  function handleResize() {
    if (!visible.value) return
    trendChart?.resize()
    domainChart?.resize()
    heatmapChart?.resize()
    healthTrendChart?.resize()
    eventsChart?.resize()
  }

  /**
   * 挂载图表组件
   *
   * @param rootRef 根容器引用
   */
  function mountCharts(rootRef: Ref<HTMLElement | null>) {
    resizeObserver = new ResizeObserver(() => scheduleRender())
    if (rootRef.value) resizeObserver.observe(rootRef.value)
    window.addEventListener('resize', handleResize)
    scheduleRender()
  }

  /**
   * 卸载图表组件，清理资源
   */
  function unmountCharts() {
    resizeObserver?.disconnect()
    window.removeEventListener('resize', handleResize)
    trendChart?.dispose()
    domainChart?.dispose()
    heatmapChart?.dispose()
    eventsChart?.dispose()
    healthTrendChart?.dispose()
    trendChart = null
    domainChart = null
    heatmapChart = null
    eventsChart = null
    healthTrendChart = null
  }

  return {
    trendChartRef,
    domainChartRef,
    heatmapChartRef,
    eventsChartRef,
    healthTrendRef,
    scheduleRender,
    renderAll,
    reload,
    exportCsv,
    mountCharts,
    unmountCharts,
  }
}

/* ===== 以下来自 use-device-analytics-metrics.ts ===== */
/** 设备分析指标派生 Composable */

// 低活跃判定阈值：7 天内切换次数 <= 2 视为低活跃
const LOW_ACTIVITY_THRESHOLD = 2

/**
 * 设备分析指标派生 Composable。
 *
 * @param days        时间窗口天数（响应式），用于生成周期标签。
 * @param summary     设备使用统计摘要（Ref）。
 * @param eventsStats 事件统计结果（Ref）。
 * @returns LOW_ACTIVITY_THRESHOLD / hasData / periodLabel / usageTotals / topActiveDevice /
 *          lowActivityDevices / alertCounts / heatmapDevices / eventDomainEntries / analyticsTabs。
 */
export function useDeviceAnalyticsMetrics(days: Ref<number>, summary: Summary, eventsStats: EventsStats) {
  // 是否含数据：有设备总数或日汇总即视为有数据
  const hasData = computed(() => summary.value.totalDevices > 0 || summary.value.dailyTotals.length > 0)
  // 周期标签，例如「近 7 天」
  const periodLabel = computed(() => `近 ${days.value} 天`)

  // 用量汇总：周期内总切换次数 / 总运行时长 / 日均切换次数
  const usageTotals = computed(() => {
    const daily = summary.value.dailyTotals || []
    const onCount = daily.reduce((s, d) => s + d.onCount, 0)
    const totalRuntimeMs = daily.reduce((s, d) => s + d.totalRuntimeMs, 0)
    // 日均切换次数：总数除以天数，避免空数组除零
    const avgDaily = daily.length ? Math.round(onCount / daily.length) : 0
    return { onCount, totalRuntimeMs, avgDaily }
  })

  // Top 活跃设备：取 topDevices[0]，无数据时为 null
  const topActiveDevice = computed(() => summary.value.topDevices[0] ?? null)

  /**
   * 低活跃设备列表：
   *   - topDevices 中切换次数 <= LOW_ACTIVITY_THRESHOLD 的设备。
   *   - 再补充 anomalyHints 中标记为 unused 但未在 topDevices 出现的设备（次数视为 0）。
   *   - 按切换次数升序、运行时长升序排序，取前 12 个。
   */
  const lowActivityDevices = computed(() => {
    const map = new Map<string, { entityId: string; onCount: number; totalRuntimeMs: number }>()
    for (const d of summary.value.topDevices) {
      if (d.onCount <= LOW_ACTIVITY_THRESHOLD) map.set(d.entityId, d)
    }
    for (const hint of summary.value.anomalyHints) {
      // 跳过非 unused 类型或已在 map 中的实体，避免重复
      if (hint.type !== 'unused' || map.has(hint.entityId)) continue
      map.set(hint.entityId, { entityId: hint.entityId, onCount: 0, totalRuntimeMs: 0 })
    }
    return [...map.values()].sort((a, b) => a.onCount - b.onCount || a.totalRuntimeMs - b.totalRuntimeMs).slice(0, 12)
  })

  // 异常计数：按 spike / forgotten / unused 分类统计 anomalyHints
  const alertCounts = computed(() => {
    const hints = summary.value.anomalyHints
    return {
      spike: hints.filter((h) => h.type === 'spike').length,
      forgotten: hints.filter((h) => h.type === 'forgotten').length,
      unused: hints.filter((h) => h.type === 'unused').length,
    }
  })

  // 热力图设备列表：优先使用 topDeviceDaily；缺失时回退到 topDevices 前 6 个（daily 为空）
  const heatmapDevices = computed(() =>
    summary.value.topDeviceDaily?.length
      ? summary.value.topDeviceDaily
      : summary.value.topDevices.slice(0, 6).map((d) => ({
          entityId: d.entityId,
          daily: [] as Array<{ day: string; onCount: number }>,
        })),
  )

  // 事件按域聚合：byDomain 转数组后按次数降序取前 10
  const eventDomainEntries = computed(() =>
    Object.entries(eventsStats.value.byDomain || {})
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10),
  )

  // 仪表盘 Tab 配置：含 id / label / count；count 为 null 时 Tab 不显示徽标
  const analyticsTabs = computed(() => [
    { id: 'overview' as const, label: '总览' },
    { id: 'activity' as const, label: '活跃度', count: summary.value.topDevices.length || null },
    { id: 'health' as const, label: '健康事件', count: eventsStats.value.total || null },
    { id: 'alerts' as const, label: '异常提醒', count: summary.value.anomalyHints.length || null },
  ])

  return {
    LOW_ACTIVITY_THRESHOLD,
    hasData,
    periodLabel,
    usageTotals,
    topActiveDevice,
    lowActivityDevices,
    alertCounts,
    heatmapDevices,
    eventDomainEntries,
    analyticsTabs,
  }
}
