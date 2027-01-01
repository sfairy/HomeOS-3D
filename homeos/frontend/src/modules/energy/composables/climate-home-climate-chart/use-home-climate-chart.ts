/** 家居气候图表业务逻辑 composable：通过 scheduleEchartsTask 队列化渲染任务，避免高频更新抢占主线程。 */
import { ref, computed, watch, onMounted, onUnmounted, nextTick, type Ref, type ComputedRef } from 'vue'
import { getEntityLeaf } from '@homeos/shared/entity'
import { usePoll } from '@/core/base/use-poll'
import type * as EchartsModuleNS from '@/core/chart'
import { useAuthStore } from '../../../auth/model/store'
import { useEntitiesStore } from '@/modules/entities/model/store/entities.store.ts'
import { fetchHaHistory, type HaHistoryPoint } from '@/modules/entities/api/entities'
import { resolveTemperatureUnit } from '@/modules/entities/model/temperature-unit'
import { notifyError } from '@/core/ui/toast'
import { observeChartResize, scheduleEchartsTask, cancelScheduledEchartsTask } from '@/core/ui/chart-resize'
import { useFetchGeneration } from '@/core/ui/use-fetch-generation'
import {
  HOME_CLIMATE_CHART_VIEW_OPTIONS,
  HOME_CLIMATE_CHART_HOURS,
  normalizeHomeClimateChartConfig,
  type HomeClimateChartView,
} from '@/core/registry/home-climate-chart-options'
import { MAX_CHART_RETRIES } from '../../model/climate-home-climate-chart/constants'
import {
  humidityLevel,
  temperatureLevel,
  toCelsius,
  type ClimateLevel,
  type HumidityLevelKey,
} from '../../model/climate-home-climate-chart/levels'
import {
  buildClimateChartOption,
  climateEntityBaseName,
  isChartContainerReady,
  mapHistorySeries,
  type ClimateSeries,
} from '../../model/climate-home-climate-chart/echarts'

/** 图表实例类型：来自按需加载 echarts 入口模块的 init 返回值 */
type EchartsModule = typeof EchartsModuleNS
type ChartInst = ReturnType<EchartsModule['default']['init']>

interface UseHomeClimateChartOptions {
  config: ComputedRef<Record<string, unknown>>
  panelVisible: ComputedRef<boolean>
  chartRef: Ref<HTMLElement | null>
}

/** 卡片底部文字摘要的一行：同一房间的温度与湿度并排显示 */
interface ClimateSummaryRow {
  key: string
  name: string
  temperature: number | null
  humidity: number | null
  /** 温度舒适度分级（按摄氏阈值算，显示值仍是原始单位）；无读数时为 null */
  temperatureLevel: ClimateLevel | null
  /** 湿度舒适度分级；无读数时为 null */
  humidityLevel: ClimateLevel<HumidityLevelKey> | null
}

/** 读取实体当前读数。`unknown` / `unavailable` / 空串都不算读数（`Number('')` 会得到 0，必须显式挡掉）。 */
function readEntityNumber(entityId: string, entities: Record<string, { state?: string } | undefined>): number | null {
  const raw = entityId ? entities[entityId]?.state : undefined
  if (raw == null || String(raw).trim() === '') return null
  const value = Number(raw)
  return Number.isFinite(value) ? value : null
}

/** 读取实体单位（`°C` / `%` / `°F`…），缺失时为空串。 */
function readEntityUnit(
  entityId: string,
  entities: Record<string, { attributes?: Record<string, unknown> } | undefined>,
): string {
  const unit = entityId ? entities[entityId]?.attributes?.unit_of_measurement : undefined
  return unit == null ? '' : String(unit)
}

/** 主动取消（AbortController.abort）产生的拒绝属于正常控制流，不应上报为业务错误。 */
function isRequestCanceled(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false
  const canceled = error as { code?: unknown; name?: unknown; __CANCEL__?: unknown }
  return (
    canceled.code === 'ERR_CANCELED' ||
    canceled.name === 'CanceledError' ||
    canceled.name === 'AbortError' ||
    canceled.__CANCEL__ === true
  )
}

export function useHomeClimateChart(options: UseHomeClimateChartOptions) {
  const { config, panelVisible, chartRef } = options

  const authStore = useAuthStore()
  const entitiesStore = useEntitiesStore()
  const loading = ref(true)
  const { bumpGeneration, isStale } = useFetchGeneration()
  let chartInstance: ChartInst | null = null
  let chartAxisMode: 'dual' | 'single' | null = null
  let disposed = false
  const chartTaskOwner: Record<string, unknown> = {}

  const hubConfig = computed(() => normalizeHomeClimateChartConfig(config.value))
  const viewOptions = HOME_CLIMATE_CHART_VIEW_OPTIONS
  const activeView = ref<HomeClimateChartView>(hubConfig.value.defaultView)

  watch(
    () => hubConfig.value.defaultView,
    (view) => {
      activeView.value = view
    },
  )

  const temperatureSeries = ref<ClimateSeries[]>([])
  const humiditySeries = ref<ClimateSeries[]>([])

  const hasEntities = computed(
    () => hubConfig.value.temperatureEntities.length > 0 || hubConfig.value.humidityEntities.length > 0,
  )

  const hasSeries = computed(() => temperatureSeries.value.length > 0 || humiditySeries.value.length > 0)

  /** 综合视图温度轴标签：单一时单位为实体单位，混用 °C/°F 时退化为中性的 ° */
  const temperatureUnit = computed(() => {
    const units = new Set(temperatureSeries.value.map((s) => s.unit || '°C'))
    if (units.size === 1) return [...units][0]
    return units.size === 0 ? '°C' : '°'
  })

  const hasViewSeries = computed(() => {
    if (activeView.value === 'temperature') return temperatureSeries.value.length > 0
    if (activeView.value === 'humidity') return humiditySeries.value.length > 0
    return hasSeries.value
  })

  const viewEmptyTitle = computed(() => {
    if (activeView.value === 'temperature') return '暂无温度历史数据'
    if (activeView.value === 'humidity') return '暂无湿度历史数据'
    return '暂无历史数据'
  })

  /** 为系列附上实体当前单位（°C / °F / %），供图例与 tooltip 显示，避免把 °F 传感器硬写成 °C */
  function attachSeriesUnits(series: ClimateSeries[], kind: 'temp' | 'hum'): ClimateSeries[] {
    return series.map((item) => {
      const attrs = entitiesStore.entities[item.entityId]?.attributes
      const unit =
        kind === 'temp' ? resolveTemperatureUnit(attrs) : String(attrs?.unit_of_measurement ?? '').trim() || '%'
      return { ...item, unit }
    })
  }

  /** 底部文字摘要：按房间聚合当前读数，行数由已绑定的温湿度实体决定。房间名取自实体显示名去掉「温湿度(计)」「温度 / 湿度」等字样，因此同一房间的温度实体与湿度实体折叠成同一行（`客厅 25° 38%`）；湿度实体单独存在时另起一行。 */
  const summaryRows = computed<ClimateSummaryRow[]>(() => {
    const rows: ClimateSummaryRow[] = []
    const rowByKey = new Map<string, ClimateSummaryRow>()
    const rowLeafByKey = new Map<string, string>()
    // 同名实体按「同类出现序号」配对：第 N 个「客厅」温度与第 N 个「客厅」湿度合并为同一行。
    // 原先只用 `occupied[kind].has(name)` 判重，两个同名房间时第二个湿度会错误并入第一行。
    const occurrences: Record<'temp' | 'hum', Map<string, number>> = { temp: new Map(), hum: new Map() }

    const attach = (entityId: string, kind: 'temp' | 'hum') => {
      if (!entityId) return
      const name = climateEntityBaseName(entityId, entitiesStore.entities, hubConfig.value.entityNames)
      const counter = occurrences[kind]
      const occurrence = counter.get(name) ?? 0
      counter.set(name, occurrence + 1)
      const key = `${name}\u0000${occurrence}`
      let row = rowByKey.get(key)
      if (!row) {
        row = {
          key,
          name,
          temperature: null,
          humidity: null,
          temperatureLevel: null,
          humidityLevel: null,
        }
        rowByKey.set(key, row)
        rows.push(row)
      }
      if (!rowLeafByKey.has(key)) rowLeafByKey.set(key, String(getEntityLeaf(entityId) ?? entityId))
      const value = readEntityNumber(entityId, entitiesStore.entities)
      if (kind === 'temp') {
        row.temperature = value
        // 分级按摄氏阈值算：传感器报 °F 时先折算，显示的仍是原始读数。
        row.temperatureLevel =
          value == null ? null : temperatureLevel(toCelsius(value, readEntityUnit(entityId, entitiesStore.entities)))
      } else {
        row.humidity = value
        row.humidityLevel = humidityLevel(value)
      }
    }

    hubConfig.value.temperatureEntities.forEach((entityId) => attach(entityId, 'temp'))
    hubConfig.value.humidityEntities.forEach((entityId) => attach(entityId, 'hum'))

    // 同名但分成多行（例如两路同名的未配对传感器）时，用实体叶名消歧，避免两行文字完全相同。
    const nameCounts = new Map<string, number>()
    rows.forEach((row) => nameCounts.set(row.name, (nameCounts.get(row.name) || 0) + 1))
    rows.forEach((row) => {
      if ((nameCounts.get(row.name) || 0) > 1) {
        const leaf = rowLeafByKey.get(row.key) ?? ''
        row.name = `${row.name} · ${leaf.slice(-8)}`
      }
    })
    return rows
  })

  const windowEndMs = ref(Date.now())
  const xMin = computed(() => windowEndMs.value - HOME_CLIMATE_CHART_HOURS * 3600 * 1000)
  const xMax = computed(() => windowEndMs.value)

  function buildOption() {
    return buildClimateChartOption({
      activeView: activeView.value,
      temperatureSeries: temperatureSeries.value,
      humiditySeries: humiditySeries.value,
      xMin: xMin.value,
      xMax: xMax.value,
    })
  }

  /** 当前视图对应的轴模式：综合视图左温度右湿度双轴，温度/湿度单轴 */
  function resolveChartAxisMode() {
    return activeView.value === 'all' ? 'dual' : 'single'
  }

  /** 销毁图表实例并取消已排队的渲染任务 */
  function disposeChartInstance() {
    cancelScheduledEchartsTask(chartTaskOwner)
    chartInstance?.dispose()
    chartInstance = null
    chartAxisMode = null
  }

  /** 立即渲染图表：容器未就绪时按指数退避重试 */
  async function updateChartNow(retry = 0) {
    if (disposed || !panelVisible.value || !hasViewSeries.value) return
    const el = chartRef.value
    if (!isChartContainerReady(el)) {
      if (retry < MAX_CHART_RETRIES) {
        scheduleEchartsTask(chartTaskOwner, () => updateChartNow(retry + 1))
      }
      return
    }
    const nextAxisMode = resolveChartAxisMode()
    // 容器或轴模式变化时重建实例，避免 setOption 在跨轴模式时残留旧轴
    if (chartInstance && (chartInstance.getDom() !== el || chartAxisMode !== nextAxisMode)) {
      chartInstance.dispose()
      chartInstance = null
      chartAxisMode = null
    }
    if (!chartInstance) {
      // 动态 import echarts vendor：保持大依赖独立分包、按需加载
      const chartModule = await import('@/core/chart')
      const target = chartRef.value
      // 导入是异步的：期间面板可能隐藏/卸载或容器被替换，重新校验避免僵尸实例
      if (
        disposed ||
        !panelVisible.value ||
        !hasViewSeries.value ||
        !target ||
        target !== el ||
        !isChartContainerReady(target)
      ) {
        return
      }
      // 并发调用可能已在 await 期间完成初始化；getOrInitChart 同时限制 DPR 上限
      if (!chartInstance) chartInstance = chartModule.getOrInitChart(target)
    }
    if (disposed || !chartInstance) return
    // `notMerge: true` 会让 ECharts 丢弃并重建所有组件与系列，同时重放 600ms 入场动画；数据刷新只是换 series，轴/图例/网格都该保留。轴模式切换走的是另一条路径（`disposeChartInstance` 重建实例），所以这里可以安全地局部合并。
    chartInstance.setOption(buildOption(), {
      notMerge: false,
      replaceMerge: ['series', 'grid', 'xAxis', 'yAxis'],
      lazyUpdate: true,
    })
    chartAxisMode = nextAxisMode
    // 不再主动 `resize()`：容器尺寸由 `observeChartResize` 的 ResizeObserver 驱动，这里调用只会多做一次同步布局读取。
  }

  function scheduleChartUpdate() {
    scheduleEchartsTask(chartTaskOwner, () => updateChartNow(0))
  }

  /** 容器 resize 回调：已有实例则直接 resize，否则排队等待重建 */
  function onResize() {
    if (!panelVisible.value || !hasViewSeries.value) return
    if (!chartInstance || !isChartContainerReady(chartRef.value)) {
      scheduleChartUpdate()
      return
    }
    chartInstance.resize()
  }

  let activeRequests: AbortController[] = []
  function abortActiveRequests() {
    for (const controller of activeRequests) controller.abort()
    activeRequests = []
  }

  /** 拉取温湿度历史并映射为系列；使用 generation 防止并发请求结果错位 */
  async function fetchData() {
    if (!panelVisible.value) return
    if (!authStore.isAuthenticated) {
      loading.value = false
      return
    }
    const tempIds = hubConfig.value.temperatureEntities
    const humIds = hubConfig.value.humidityEntities
    // 同一实体同时出现在温度与湿度列表时只请求一次
    const allIds = [...new Set([...tempIds, ...humIds])]
    if (!allIds.length) {
      // 先作废旧请求代际再取消：否则被中止的在途请求仍持有当前 token，
      // 它的 catch 会把 CanceledError 当成业务错误弹提示并写入 client-log。
      bumpGeneration()
      abortActiveRequests()
      temperatureSeries.value = []
      humiditySeries.value = []
      loading.value = false
      return
    }
    const token = bumpGeneration()
    abortActiveRequests()
    const controllers = allIds.map(() => new AbortController())
    activeRequests = controllers
    try {
      loading.value = true
      // 单实体契约：并发拉取（服务端有并发信号量 + 30s 结果缓存承接）。单个实体失败只丢该条曲线，不让整图报错 —— 对齐原批量接口「缺席实体返回空序列」的语义。
      const settled = await Promise.allSettled(
        allIds.map((id, index) => fetchHaHistory(id, HOME_CLIMATE_CHART_HOURS, { signal: controllers[index].signal })),
      )
      if (activeRequests === controllers) activeRequests = []
      if (isStale(token)) return
      const byId = new Map<string, HaHistoryPoint[]>()
      let firstError: unknown
      settled.forEach((item, index) => {
        if (item.status === 'fulfilled') {
          // 以请求时的实体 ID 落表，避免后端规范化返回的 entityId 与配置 ID 大小写不一致时丢失曲线
          const points = item.value.data?.points
          if (points?.length) byId.set(allIds[index], points)
        } else if (firstError === undefined) {
          firstError = item.reason
        }
      })
      if (byId.size === 0 && firstError !== undefined) throw firstError
      // 窗口右端跟着「这次取数的时刻」走：否则新样本会落在冻结的窗口外。
      windowEndMs.value = Date.now()
      temperatureSeries.value = attachSeriesUnits(
        mapHistorySeries(tempIds, byId, entitiesStore.entities, hubConfig.value.entityNames),
        'temp',
      )
      humiditySeries.value = attachSeriesUnits(
        mapHistorySeries(humIds, byId, entitiesStore.entities, hubConfig.value.entityNames),
        'hum',
      )
    } catch (e) {
      if (!isStale(token) && !isRequestCanceled(e)) {
        // 配置已换成另一批实体且新请求全部失败时，不能继续展示上一批实体的旧曲线
        const tempSet = new Set(tempIds)
        const humSet = new Set(humIds)
        const hasOutdatedSeries =
          temperatureSeries.value.some((s) => !tempSet.has(s.entityId)) ||
          humiditySeries.value.some((s) => !humSet.has(s.entityId))
        if (hasOutdatedSeries) {
          temperatureSeries.value = []
          humiditySeries.value = []
        }
        notifyError(e, '获取温湿度历史')
      }
    } finally {
      // 过期请求不碰 loading / 渲染调度，避免覆盖新请求的状态
      if (!isStale(token)) {
        loading.value = false
        if (hasViewSeries.value) nextTick(() => scheduleChartUpdate())
      }
    }
  }

  // 视图切换：轴模式变化时销毁旧实例以重建双轴/单轴
  watch(activeView, async () => {
    const nextAxisMode = resolveChartAxisMode()
    if (chartAxisMode != null && chartAxisMode !== nextAxisMode) {
      disposeChartInstance()
    }
    await nextTick()
    if (nextAxisMode === 'dual') await nextTick()
    scheduleChartUpdate()
  })

  watch(hasViewSeries, (ready) => {
    if (ready) nextTick(() => scheduleChartUpdate())
  })

  // 配置中的实体列表变化时重新拉取历史：合并温湿度为单个 watch，避免两边同时变更触发两次请求。
  watch(
    () =>
      `${(hubConfig.value.temperatureEntities || []).join('|')}\u0000${(hubConfig.value.humidityEntities || []).join('|')}`,
    () => {
      void fetchData()
    },
  )
  watch(
    () => authStore.isAuthenticated,
    (ok) => {
      if (ok) void fetchData()
    },
  )
  // WS 重连后恢复，重新拉取一次保证数据新鲜
  watch(
    () => entitiesStore.connected,
    (ok, was) => {
      if (ok && !was && panelVisible.value) void fetchData()
    },
  )
  watch(panelVisible, (visible) => {
    if (visible) {
      if (!hasSeries.value) void fetchData()
      else nextTick(() => scheduleChartUpdate())
    } else {
      disposeChartInstance()
    }
  })

  let disposeResize: (() => void) | null = null
  // 图表容器 ref 绑定/解绑时挂载或释放 resize 观察器
  watch(
    chartRef,
    (el) => {
      disposeResize?.()
      disposeResize = null
      if (el) {
        disposeResize = observeChartResize(el, onResize, chartTaskOwner)
        nextTick(() => scheduleChartUpdate())
      } else {
        // 图表主体被 v-if 移除（空态/卸载）：同步释放旧实例，避免持有已脱离 DOM 的 canvas
        disposeChartInstance()
      }
    },
    { flush: 'post' },
  )

  onMounted(() => {
    if (panelVisible.value) void fetchData()
  })

  // 每 5 分钟轮询刷新一次历史，immediate:false 避免与 onMounted 重复
  usePoll(
    () => {
      if (panelVisible.value) return fetchData()
    },
    5 * 60 * 1000,
    { key: 'widget:HomeClimateChartWidget', immediate: false, configKey: 'homeClimateChart' },
  )

  onUnmounted(() => {
    disposed = true
    abortActiveRequests()
    disposeChartInstance()
    disposeResize?.()
    disposeResize = null
  })

  return {
    loading,
    viewOptions,
    activeView,
    hasEntities,
    hasSeries,
    hasViewSeries,
    viewEmptyTitle,
    temperatureUnit,
    summaryRows,
  }
}
