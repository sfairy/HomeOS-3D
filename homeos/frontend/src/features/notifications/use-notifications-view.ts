/**
 * 本文件由 2 个同特征族模块合并而成（判据见 STRUCTURE-DECISIONS.md §7.3，簇清单见 §8.2）。
 *
 * 合并依据：这些文件的**调用方集合完全相同**，且文件名共享同一特征前缀，
 * 属于同一职责的多个切面，而不是「主题相近」。原文件：
 *   - use-notifications-view.ts
 *   - use-notifications-view-analytics.ts
 */
import { fetchNotificationStats } from '@/domain/api/notifications'
import { NOTIFICATION_CENTER_KEY } from '@/domain/widget/notification-center.context'
import { useNotificationCenter } from '@/domain/widget/use-notification-center'
import {
  NOTIFICATION_HOUR_OPTIONS,
  buildLevelBuckets,
  buildLevelBucketsFromStats,
  buildSourceBuckets,
  buildSourceBucketsFromStats,
  buildTimeBucketsFromNotifications,
  computeNotificationAnalyticsSummary,
  formatNotificationCount,
  formatNotificationHourOption,
  formatPercent,
  levelFilterLabel,
  type NotificationAnalyticsSummary,
  type NotificationStatsPayload,
} from '@/features/notifications/analytics'
import {
  buildNotificationsLevelOption,
  buildNotificationsRankOption,
  buildNotificationsReadOption,
  buildNotificationsSourceOption,
  buildNotificationsTimeOption,
} from '@/features/notifications/analytics-charts'
import { getApiErrorMessage } from '@/kernel/core/error-message'
import { logger } from '@/kernel/core/logger'
import { observeChartResize } from '@/kernel/ui/chart-resize'
import { notificationSourceLabel } from '@homeos/shared'
import type { ECElementEvent, ECharts, EChartsCoreOption } from 'echarts'
import {
  computed,
  inject,
  nextTick,
  onMounted,
  onUnmounted,
  ref,
  type ComponentPublicInstance,
  type Ref,
  type ToRefs,
  unref,
  watch,
} from 'vue'

/* 原 useNotificationsView.ts 的实现 */

export function useNotificationsView() {
  const state = inject(NOTIFICATION_CENTER_KEY, null) ?? useNotificationCenter()

  const {
    authStore,
    sourceFilters,
    levelFilters,
    dndSettings,
    notifyPrefs,
    remoteLoading,
    remoteError,
    activeSource,
    activeLevel,
    displayNotifications,
    prefFilteredNotifications,
    unreadCount,
    lanPushReady,
    markAllRead,
    clearAll,
    fetchRemote,
  } = state

  const hours = ref<number>(24)
  const stats = ref<NotificationStatsPayload | null>(null)
  const statsLoading = ref(false)
  const statsError = ref('')
  /**
   * 请求序号：快速切换来源 / 时间窗时，先发的请求可能后回。
   * 没有这道守卫，界面会把「上一个筛选」的统计画在当前 tab 下（事件页与设备页
   * 都有同一模式，见 `features/events/view.ts`）。
   */
  let statsSeq = 0

  const hourOptions = NOTIFICATION_HOUR_OPTIONS

  async function fetchStats() {
    if (!authStore.isAuthenticated) return
    const seq = ++statsSeq
    statsLoading.value = true
    statsError.value = ''
    try {
      const params: Record<string, string | number> = { hours: hours.value }
      if (activeSource.value !== 'all') params.source = activeSource.value
      const res = await fetchNotificationStats(params)
      if (seq !== statsSeq) return
      stats.value = res.data as NotificationStatsPayload
    } catch (e: unknown) {
      if (seq !== statsSeq) return
      stats.value = null
      statsError.value = getApiErrorMessage(e, '统计数据加载失败')
      logger.warn('通知统计加载失败', e)
    } finally {
      // 只有最新一次请求能关 loading，否则过期响应会提前收起骨架屏。
      if (seq === statsSeq) statsLoading.value = false
    }
  }

  async function reload() {
    await Promise.all([fetchRemote(), fetchStats()])
  }

  watch([hours, activeSource], () => {
    fetchStats()
  })

  onMounted(() => {
    fetchStats()
  })

  const analyticsSummary = computed(() =>
    computeNotificationAnalyticsSummary(prefFilteredNotifications.value, stats.value, hours.value),
  )

  const pageHint = computed(() => {
    const parts = [`分析近 ${formatNotificationHourOption(hours.value)} 内持久化通知（SQLite）与实时消息`]
    const dnd = dndSettings.value as
      | { dndActive?: boolean; dndStart?: number | string; dndEnd?: number | string }
      | null
      | undefined
    if (dnd?.dndActive) {
      parts.push(`当前免打扰 ${dnd.dndStart}:00–${dnd.dndEnd}:00`)
    }
    if (!notifyPrefs.value.globalNotifyEnabled) {
      parts.push('全局通知已关闭，列表可能为空')
    }
    return parts.join(' · ')
  })

  const summaryMetrics = computed(() => {
    const s = analyticsSummary.value
    const cells = [
      { key: 'unread', value: s.unread, label: '未读', tone: s.unread > 0 ? 'pink' : 'muted' },
      { key: 'total', value: formatNotificationCount(s.total), label: '统计总量', tone: 'sky' },
      {
        key: 'read-rate',
        value: formatPercent(s.readRate),
        label: '已读率',
        tone: s.readRate >= 80 ? 'green' : 'amber',
      },
      {
        key: 'danger',
        value: s.dangerCount,
        label: '紧急',
        tone: s.dangerCount > 0 ? 'red' : 'muted',
      },
      { key: 'delivery', value: formatPercent(s.deliveryRate), label: '推送送达', tone: 'amber' },
    ]
    if (lanPushReady.value) {
      cells.push({ key: 'lan', value: '已连接', label: '局域网推送', tone: 'green' })
    }
    return cells
  })

  const resultSummary = computed(() => {
    const total = displayNotifications.value.length
    const unread = unreadCount.value
    const parts = [`近 ${formatNotificationHourOption(hours.value)}`]
    if (activeSource.value !== 'all') {
      const row = sourceFilters.value.find((f) => f.key === activeSource.value)
      parts.push(row?.label || notificationSourceLabel(activeSource.value))
    }
    if (activeLevel.value !== 'all') {
      parts.push(levelFilterLabel(activeLevel.value))
    }
    if (!total) return `${parts.join(' · ')} · 暂无消息`
    return `${parts.join(' · ')} · ${formatNotificationCount(total)} 条${unread ? ` · ${unread} 未读` : ''}`
  })

  function filterBySource(key: string) {
    activeSource.value = key
  }

  function filterByLevel(level: string) {
    activeLevel.value = level
  }

  async function markAllReadAndRefresh() {
    await markAllRead()
    await fetchStats()
  }

  async function clearAllAndRefresh() {
    await clearAll()
    await fetchStats()
  }

  return {
    authStore,
    hours,
    hourOptions,
    stats,
    statsLoading,
    statsError,
    sourceFilters,
    levelFilters,
    dndSettings,
    remoteLoading,
    remoteError,
    activeSource,
    activeLevel,
    displayNotifications,
    prefFilteredNotifications,
    unreadCount,
    analyticsSummary,
    pageHint,
    summaryMetrics,
    resultSummary,
    markAllRead: markAllReadAndRefresh,
    clearAll: clearAllAndRefresh,
    fetchRemote,
    fetchStats,
    reload,
    filterBySource,
    filterByLevel,
    formatCount: formatNotificationCount,
    formatNotificationHourOption,
  }
}

/** KPI 指标卡 + 点击下钻过滤。 */

/** 5 张图表的 key：来源 / 级别 / 排行 / 时段 / 已读 */
type ChartKey = 'source' | 'level' | 'rank' | 'time' | 'read'

/** 通知行的最小数据形状（来源 / 级别 / 创建时间） */
type NotificationRow = {
  source?: string | null
  level?: string | null
  createdAt?: string | null
  time?: string | null
}

/**
 * 通知中心分析视图 composable。
 *
 * @param props 通知 / stats / summary / hours / activeSource / formatCount 的 ToRefs
 * @param emit 过滤事件回调（filter-by-source / filter-by-level）
 * @returns 5 张图表的 ref、KPI 单元格数组、summary
 */
export function useNotificationsViewAnalytics(
  props: ToRefs<{
    notifications: NotificationRow[]
    stats: NotificationStatsPayload | null
    summary: NotificationAnalyticsSummary
    hours: number
    activeSource: string
    formatCount: (n: number) => string
  }>,
  emit: (event: 'filter-by-source' | 'filter-by-level', value: string) => void,
) {
  // 5 张图表的容器 ref（DOM 挂载点）
  const sourceChartRef = ref<HTMLElement | null>(null)
  const levelChartRef = ref<HTMLElement | null>(null)
  const rankChartRef = ref<HTMLElement | null>(null)
  const timeChartRef = ref<HTMLElement | null>(null)
  const readChartRef = ref<HTMLElement | null>(null)

  /**
   * 生成函数式模板 ref：把 DOM 元素写回指定 Ref。
   *
   * 不用 `ref="name"` 字符串形式——模板类型检查不会把字符串 ref 当作对脚本变量的读取，
   * 开启 `noUnusedLocals` 后会误报「声明但未使用」；函数 ref 是显式引用。
   * 换成 `useTemplateRef('name')` 也没用：`ref="x"` + `useTemplateRef('x')` 照样报 TS6133，
   * 模板字符串 ref 不参与读取判定。
   */
  function bindChartRef(target: Ref<HTMLElement | null>) {
    return (el: Element | ComponentPublicInstance | null) => {
      target.value = el instanceof HTMLElement ? el : null
    }
  }
  const bindSourceChart = bindChartRef(sourceChartRef)
  const bindLevelChart = bindChartRef(levelChartRef)
  const bindRankChart = bindChartRef(rankChartRef)
  const bindTimeChart = bindChartRef(timeChartRef)
  const bindReadChart = bindChartRef(readChartRef)

  // 5 张 echarts 实例（懒初始化）
  const charts: Record<ChartKey, ECharts | null> = {
    source: null,
    level: null,
    rank: null,
    time: null,
    read: null,
  }
  /** 组件是否已卸载：阻止在途动态 import 继续创建/更新图表 */
  let chartsDisposed = false
  /** 挂载后 120ms 的二次渲染兜底定时器，卸载时必须清除 */
  let fallbackRenderTimer: number | null = null
  // 5 个 ResizeObserver 的 stop 句柄
  let stopSourceResize: (() => void) | null = null
  let stopLevelResize: (() => void) | null = null
  let stopRankResize: (() => void) | null = null
  let stopTimeResize: (() => void) | null = null
  let stopReadResize: (() => void) | null = null

  // 解包 props：服务端 stats / summary / notifications / hours
  const serverStats = computed(() => unref(props.stats))
  const summary = computed(() => unref(props.summary))
  const notifications = computed(() => unref(props.notifications))
  const hours = computed(() => unref(props.hours))

  // 来源 buckets：优先服务端 stats，回退到本地 notifications 聚合
  const sourceBuckets = computed(() =>
    serverStats.value?.bySource
      ? buildSourceBucketsFromStats(serverStats.value.bySource)
      : buildSourceBuckets(notifications.value),
  )

  // 级别 buckets：优先服务端 stats，回退到本地 notifications 聚合
  const levelBuckets = computed(() =>
    serverStats.value?.byLevel
      ? buildLevelBucketsFromStats(serverStats.value.byLevel)
      : buildLevelBuckets(notifications.value),
  )

  // 时段 buckets：优先服务端 stats，回退到本地按 hours 窗口聚合
  const timeBuckets = computed(() =>
    serverStats.value?.byTime?.length
      ? serverStats.value.byTime
      : buildTimeBucketsFromNotifications(notifications.value, hours.value),
  )

  // KPI 指标卡：总量 / 未读 / 已读率 / 紧急 / 峰值时段 / 均值（每项带 tone 配色）
  const kpiCells = computed(() => {
    const s = summary.value
    const formatCount = unref(props.formatCount)
    return [
      {
        key: 'total',
        label: '统计总量',
        value: formatCount(s.total),
        hint: `${hours.value}h 窗口`,
        tone: 'accent',
      },
      {
        key: 'unread',
        label: '未读',
        value: String(s.unread),
        hint: s.unread ? '待处理' : '已全部已读',
        tone: s.unread ? 'pink' : 'muted',
      },
      {
        key: 'read-rate',
        label: '已读率',
        value: formatPercent(s.readRate),
        hint: `已读 ${formatCount(s.read)}`,
        tone: s.readRate >= 80 ? 'sky' : 'warn',
      },
      {
        key: 'danger',
        label: '紧急',
        value: String(s.dangerCount),
        hint: s.warnCount ? `警告 ${s.warnCount}` : '—',
        tone: s.dangerCount ? 'warn' : 'muted',
      },
      {
        key: 'peak',
        label: '峰值时段',
        value: s.peakTimeLabel || '—',
        hint: s.peakTimeCount ? `${formatCount(s.peakTimeCount)} 条` : '暂无',
        tone: s.peakTimeCount ? 'accent' : 'muted',
      },
      {
        key: 'avg',
        label: '均值',
        value: s.avgPerHour != null ? `${s.avgPerHour}/h` : '—',
        hint: s.topSourceLabel ? `最热 ${s.topSourceLabel}` : '—',
        tone: 'pink',
      },
    ]
  })

  function buildTimeOption(): EChartsCoreOption {
    return buildNotificationsTimeOption(timeBuckets.value)
  }
  function buildReadOption(): EChartsCoreOption {
    return buildNotificationsReadOption(summary.value)
  }
  function buildSourceOption(): EChartsCoreOption {
    return buildNotificationsSourceOption(sourceBuckets.value)
  }
  function buildLevelOption(): EChartsCoreOption {
    return buildNotificationsLevelOption(levelBuckets.value)
  }
  function buildRankOption(): EChartsCoreOption {
    return buildNotificationsRankOption(sourceBuckets.value)
  }

  /**
   * 确保图表实例存在并应用 option：懒初始化 echarts.init，setOption 第二参数 true 表示 notMerge。
   *
   * @param key 图表 key
   * @param el 容器 DOM
   * @param builder option 构建函数
   */
  async function ensureChart(key: ChartKey, el: HTMLElement | null, builder: () => EChartsCoreOption) {
    if (chartsDisposed || !el) return
    // getOrInitChart：data watch 深监听会紧邻首帧再次触发 renderCharts，
    // 两次调用都可能在 await 前通过 ``if (!charts[key])``，直接 init 会触发重复初始化告警
    if (!charts[key]) {
      const chartModule = await import('@/kernel/chart')
      if (chartsDisposed) return
      charts[key] = chartModule.getOrInitChart(el)
    }
    if (chartsDisposed || !charts[key]) return
    charts[key]!.setOption(builder(), true)
    charts[key]!.resize()
  }

  /**
   * 绑定来源 / 排行 / 级别图表的点击下钻：先 off 旧的，再 on 新的，
   * 点击元素时按 key / level emit 过滤事件。
   */
  function bindChartClicks() {
    charts.source?.off('click')
    charts.rank?.off('click')
    charts.level?.off('click')
    charts.source?.on('click', (params: ECElementEvent) => {
      const data = params?.data as { key?: string } | undefined
      const key = data?.key || sourceBuckets.value.find((b) => b.label === params?.name)?.key
      if (key) emit('filter-by-source', key)
    })
    charts.rank?.on('click', (params: ECElementEvent) => {
      const idx = params?.dataIndex
      const row = sourceBuckets.value[idx ?? -1]
      if (row?.key) emit('filter-by-source', row.key)
    })
    charts.level?.on('click', (params: ECElementEvent) => {
      const idx = params?.dataIndex
      const row = levelBuckets.value[idx ?? -1]
      if (row?.level) emit('filter-by-level', row.level)
    })
  }

  /** 渲染 5 张图表并绑定点击下钻。 */
  async function renderCharts() {
    if (chartsDisposed) return
    await ensureChart('time', timeChartRef.value, buildTimeOption)
    await ensureChart('read', readChartRef.value, buildReadOption)
    await ensureChart('source', sourceChartRef.value, buildSourceOption)
    await ensureChart('level', levelChartRef.value, buildLevelOption)
    await ensureChart('rank', rankChartRef.value, buildRankOption)
    if (chartsDisposed) return
    bindChartClicks()
  }

  /**
   * 释放所有图表与 ResizeObserver：先 stop 所有 resize，再 dispose 所有 echarts 实例。
   * 在 onUnmounted 调用，避免内存泄漏。
   */
  function disposeCharts() {
    chartsDisposed = true
    if (fallbackRenderTimer !== null) {
      window.clearTimeout(fallbackRenderTimer)
      fallbackRenderTimer = null
    }
    for (const stop of [stopSourceResize, stopLevelResize, stopRankResize, stopTimeResize, stopReadResize]) stop?.()
    stopSourceResize = stopLevelResize = stopRankResize = stopTimeResize = stopReadResize = null
    for (const key of Object.keys(charts) as ChartKey[]) {
      charts[key]?.dispose()
      charts[key] = null
    }
  }

  /** 为 5 张图表绑定 ResizeObserver，容器尺寸变化时 resize 对应 echarts 实例。 */
  function bindResizeObservers() {
    if (chartsDisposed) return
    stopTimeResize = observeChartResize(timeChartRef.value, () => charts.time?.resize())
    stopReadResize = observeChartResize(readChartRef.value, () => charts.read?.resize())
    stopSourceResize = observeChartResize(sourceChartRef.value, () => charts.source?.resize())
    stopLevelResize = observeChartResize(levelChartRef.value, () => charts.level?.resize())
    stopRankResize = observeChartResize(rankChartRef.value, () => charts.rank?.resize())
  }

  // 重渲染调度：合并同一轮内的多次触发。图表 option 构建 + echarts.setOption + resize
  // 每次都要走一遍 5 张图，重复触发（列表批量变更时很常见）不该排成 5 份渲染任务。
  let renderInFlight = false
  let renderPending = false
  async function runRender() {
    renderInFlight = true
    try {
      do {
        renderPending = false
        await renderCharts()
      } while (renderPending)
    } finally {
      renderInFlight = false
    }
  }
  function scheduleRender() {
    if (renderInFlight) {
      renderPending = true
      return
    }
    void runRender()
  }

  /**
   * 图表指纹：只取**图表真正用到**的字段（来源 / 级别 / 创建时间 + 两个小对象 + 窗口），
   * 拼成一个字符串。
   *
   * 原实现对 ``[notifications, stats, summary, hours, activeSource]`` 开 ``deep: true``：
   * 每次变更都要深遍历整个通知列表（每条通知的全部字段），而且列表里任一行的任一字段
   * 变化（比如某条通知的已读态被打上）都会重渲染全部 5 张图。指纹方案里订阅范围收窄到
   * 「参与聚合的字段」，且内容没变时字符串不变、watcher 不会触发。
   */
  const analyticsSignature = computed(() => {
    const rows = notifications.value
    const listKey =
      rows.length > 0
        ? rows
            .map((row) => `${row.source ?? ''}\u0000${row.level ?? ''}\u0000${row.createdAt ?? row.time ?? ''}`)
            .join('\u0001')
        : ''
    return [
      hours.value,
      unref(props.activeSource),
      JSON.stringify(serverStats.value ?? null),
      JSON.stringify(summary.value),
      rows.length,
      listKey,
    ].join('\u0002')
  })

  // 监听数据变化：指纹变化（即图表输入真的变了）→ 合并渲染
  watch(analyticsSignature, () => {
    nextTick(scheduleRender)
  })

  // 挂载：nextTick 等 DOM 渲染完成 → 渲染 + 绑定 resize，再延时 120ms 二次渲染兜底
  onMounted(() => {
    nextTick(() => {
      if (chartsDisposed) return
      void renderCharts()
      bindResizeObservers()
      fallbackRenderTimer = window.setTimeout(() => {
        fallbackRenderTimer = null
        if (!chartsDisposed) void renderCharts()
      }, 120)
    })
  })

  // 卸载：释放所有图表与 observer，避免内存泄漏
  onUnmounted(disposeCharts)

  return {
    bindSourceChart,
    bindLevelChart,
    bindRankChart,
    bindTimeChart,
    bindReadChart,
    kpiCells,
    summary,
  }
}
