/**
 * 本文件由 4 个同特征族模块合并而成（判据见 STRUCTURE-DECISIONS.md §7.3，簇清单见 §8.2）。
 *
 * 合并依据：这些文件的**调用方集合完全相同**，且文件名共享同一特征前缀，
 * 属于同一职责的多个切面，而不是「主题相近」。原文件：
 *   - utility-meter-popup.calendar.ts
 *   - utility-meter-popup.charts.ts
 *   - utility-meter-popup.lists.ts
 *   - use-utility-meter-popup.ts
 */
import { useServerEnergyHistory } from '../composables/use-server-energy-history'
import { resolveAccountLabelForEntityId } from '@/modules/energy/model/account/index'
import {
  type UtilityMeterParsedItem,
  parseDateParts,
  parseJsonAttr,
  parseNumAttr,
  readPopupAttr,
} from '@/modules/energy/model/composables'
import type { EnergyCategory } from '@/modules/energy/model/fields'
import { readPopupField } from '@/modules/energy/model/popup-read'
import { normalizeEnergySource, resolveAccountEntityIds } from '@/modules/energy/model/source'
import { getEntityDisplayName } from '@/modules/entities/model/derived'
import { useEntitiesStore } from '@/modules/entities/model/store/entities.store.ts'
import { useLayoutStore } from '@/modules/dashboard/model/layout/layout.store.ts'
import type { HaEntityState } from '@/modules/entities/model/entity'
import type { ECharts } from 'echarts'
import { computed, nextTick, onMounted, onUnmounted, ref, type ComputedRef, type Ref, watch } from 'vue'

/**
 * @file utility-meter-popup.calendar.internals.ts
 * @module frontend/src/composables/energy
 */

function createUtilityMeterCalendar(opts: {
  daylist: ComputedRef<UtilityMeterParsedItem[]>
  calClassPrefix: string
  unitLabelKey: string
}) {
  const { daylist, calClassPrefix, unitLabelKey } = opts
  const calYear = ref(new Date().getFullYear())
  const calMonth = ref(new Date().getMonth() + 1)
  const curYearNum = new Date().getFullYear()
  const curMonthNum = new Date().getMonth() + 1
  const calDayNames = computed(() => ['一', '二', '三', '四', '五', '六', '日'])
  const UNIT_LABELS: Record<string, string> = {
    kwh: 'kWh',
    ton: '吨',
    cubicMeter: 'm³',
  }
  const unitLabel = computed(() => UNIT_LABELS[unitLabelKey] || unitLabelKey)

  const calCells = computed(() => {
    const y = calYear.value
    const m = calMonth.value
    const first = new Date(y, m - 1, 1)
    const last = new Date(y, m, 0)
    const startDow = first.getDay() === 0 ? 6 : first.getDay() - 1
    const cells: Array<{
      day: number | ''
      cls: string
      _usage?: string
      _cost?: string
      _data?: UtilityMeterParsedItem
    }> = []
    const dateMap: Record<string, { _usage: string; _cost: string; _data: UtilityMeterParsedItem }> = {}
    daylist.value.forEach((d) => {
      const parts = parseDateParts(d._label || '')
      if (parts && parts.month === m && (parts.year === undefined || parts.year === calYear.value)) {
        dateMap[parts.day] = { _usage: d._usageStr, _cost: d._costStr, _data: d }
      }
    })
    for (let i = 0; i < startDow; i++) cells.push({ day: '', cls: `${calClassPrefix}-cal-cell--empty` })
    const today = new Date()
    for (let d = 1; d <= last.getDate(); d++) {
      const data = dateMap[d]
      let cls = ''
      const thisDate = new Date(y, m - 1, d)
      if (today.toDateString() === thisDate.toDateString()) cls += ` ${calClassPrefix}-cal-cell--today`
      if (data) cls += ` ${calClassPrefix}-cal-cell--has`
      if (thisDate > today) cls += ` ${calClassPrefix}-cal-cell--future`
      cells.push({ day: d, cls, _usage: data?._usage, _cost: data?._cost, _data: data?._data })
    }
    return cells
  })

  const calMonthUsage = computed(() => {
    let s = 0
    calCells.value.forEach((c) => {
      if (c._data) s += c._data._usage || 0
    })
    return s.toFixed(1)
  })
  const calMonthCost = computed(() => {
    let s = 0
    calCells.value.forEach((c) => {
      if (c._data) s += c._data._cost || 0
    })
    return s.toFixed(2)
  })

  function updateCalendar() {
    if (calMonth.value < 1) {
      calMonth.value = 12
      calYear.value--
    }
    if (calMonth.value > 12) {
      calMonth.value = 1
      calYear.value++
    }
  }

  return {
    calYear,
    calMonth,
    curYearNum,
    curMonthNum,
    calDayNames,
    unitLabel,
    calCells,
    calMonthUsage,
    calMonthCost,
    updateCalendar,
    onCalPrev() {
      calMonth.value--
      updateCalendar()
    },
    onCalNext() {
      calMonth.value++
      updateCalendar()
    },
    onCalToday() {
      calYear.value = curYearNum
      calMonth.value = curMonthNum
      updateCalendar()
    },
  }
}

/**
 * @file utility-meter-popup.charts.internals.ts
 * @module frontend/src/composables/energy
 */

type ChartEl = HTMLElement & { _chart?: ECharts | null }

function createUtilityMeterCharts(opts: {
  color1: string
  color2: string
  unitLabel: ComputedRef<string>
  daylist: ComputedRef<UtilityMeterParsedItem[]>
  monthlist: ComputedRef<UtilityMeterParsedItem[]>
  yearlist: ComputedRef<UtilityMeterParsedItem[]>
  exp: Ref<boolean>
  expTab: Ref<string>
  entityIdProp: () => unknown
}) {
  const { color1, color2, unitLabel, daylist, monthlist, yearlist, exp, expTab, entityIdProp } = opts
  const dayChartRef = ref<ChartEl | null>(null)
  const monthChartRef = ref<ChartEl | null>(null)
  const yearChartRef = ref<ChartEl | null>(null)
  // 每个容器的渲染代际：dispose / 离屏 / 换元素时递增，让仍在 await 动态 import 的渲染及时放弃
  const chartTokens = new WeakMap<ChartEl, number>()

  function invalidateChartToken(el: ChartEl | null) {
    if (el) chartTokens.set(el, (chartTokens.get(el) || 0) + 1)
  }

  function disposeChartElement(el: ChartEl | null) {
    if (!el) return
    invalidateChartToken(el)
    if (el._chart) {
      el._chart.dispose()
      el._chart = null
    }
  }

  async function renderChart(el: ChartEl | null, data: UtilityMeterParsedItem[], unit: string, type: string) {
    if (typeof document !== 'undefined' && document.hidden) return
    if (!el || !data.length) return
    if (el.clientWidth === 0 || el.clientHeight === 0) return
    // 未登记容器按代际 0 处理，并在异步导入后继续用同一缺省口径比较：
    // 直接写 `chartTokens.get(el) !== token` 时，首次渲染 get() 为 undefined、token 为 0，
    // `undefined !== 0` 恒成立导致所有首次渲染被丢弃（图表容器始终为空）。
    const token = chartTokens.get(el) ?? 0
    const chartModule = await import('@/core/chart')
    // 导入是异步的：期间弹窗可能关闭、页面隐藏或容器离屏/被替换，重新校验避免僵尸实例
    if (
      (chartTokens.get(el) ?? 0) !== token ||
      el.isConnected === false ||
      (typeof document !== 'undefined' && document.hidden) ||
      el.clientWidth === 0 ||
      el.clientHeight === 0
    ) {
      return
    }
    // 复用实例，不再「先 dispose 再 init」：重建一次约 10–25ms，且会丢掉动画与
    // 已测量好的布局（切 tab / 数据刷新都会重来一遍）。getOrInitChart 幂等并限制 DPR 上限。
    const chart = el._chart && !el._chart.isDisposed() ? el._chart : chartModule.getOrInitChart(el)
    el._chart = chart
    const labels = data.map((d) => d._label || '')
    const usages = data.map((d) => d._usage || 0)
    const costs = data.map((d) => d._cost || 0)
    const rotate = (type === 'day' && labels.length > 15) || (type === 'month' && labels.length > 12) ? 45 : 0
    chart.setOption(buildChartOption({ labels, usages, costs, unit, type, rotate, color1, color2 }))
  }

  function renderCharts() {
    if (typeof document !== 'undefined' && document.hidden) return
    if (!exp.value) return
    nextTick(() => {
      const unit = unitLabel.value
      if (expTab.value === 'day') void renderChart(dayChartRef.value, daylist.value, unit, 'day')
      else if (expTab.value === 'month') void renderChart(monthChartRef.value, monthlist.value, unit, 'month')
      else if (expTab.value === 'year') {
        void renderChart(yearChartRef.value, yearlist.value, unit, 'year')
      }
    })
  }

  function disposeCharts() {
    ;[dayChartRef, monthChartRef, yearChartRef].forEach((refEl) => disposeChartElement(refEl.value))
  }

  const observer = createChartVisibilityObserver({
    dayChartRef,
    monthChartRef,
    yearChartRef,
    daylist,
    monthlist,
    yearlist,
    exp,
    unitLabel,
    renderChart,
    disposeChart: disposeChartElement,
  })

  function onPageVisibilityChange() {
    if (typeof document === 'undefined') return
    if (document.hidden) {
      disposeCharts()
    } else if (exp.value) {
      renderCharts()
    }
  }

  function setDayChartRef(el: ChartEl | null) {
    if (dayChartRef.value && dayChartRef.value !== el) observer.unobserveChartEl(dayChartRef.value)
    dayChartRef.value = el
    if (el) observer.observeChartEl(el)
  }
  function setMonthChartRef(el: ChartEl | null) {
    if (monthChartRef.value && monthChartRef.value !== el) observer.unobserveChartEl(monthChartRef.value)
    monthChartRef.value = el
    if (el) observer.observeChartEl(el)
  }
  function setYearChartRef(el: ChartEl | null) {
    if (yearChartRef.value && yearChartRef.value !== el) observer.unobserveChartEl(yearChartRef.value)
    yearChartRef.value = el
    if (el) observer.observeChartEl(el)
  }

  function openTab(tab: string) {
    expTab.value = tab
    exp.value = true
    nextTick(() => renderCharts())
  }
  function switchTab(tab: string) {
    expTab.value = tab
    nextTick(() => renderCharts())
  }
  function closeExpand() {
    exp.value = false
    ;[dayChartRef, monthChartRef, yearChartRef].forEach((refEl) => {
      if (refEl.value) observer.unobserveChartEl(refEl.value)
    })
    disposeCharts()
  }
  function openDayTab(cell: { _data?: UtilityMeterParsedItem }) {
    if (cell._data) {
      expTab.value = 'day'
      nextTick(() => renderCharts())
    }
  }

  watch(
    () => entityIdProp(),
    () => {
      exp.value = false
      disposeCharts()
    },
  )
  onMounted(() => {
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onPageVisibilityChange)
    }
  })
  onUnmounted(() => {
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', onPageVisibilityChange)
    }
    observer.disconnectChartObserver()
    disposeCharts()
  })

  return {
    setDayChartRef,
    setMonthChartRef,
    setYearChartRef,
    openTab,
    switchTab,
    closeExpand,
    openDayTab,
  }
}

function buildChartOption(args: {
  labels: string[]
  usages: number[]
  costs: number[]
  unit: string
  type: string
  rotate: number
  color1: string
  color2: string
}) {
  const { labels, usages, costs, unit, type, rotate, color1, color2 } = args
  return {
    backgroundColor: 'transparent',
    tooltip: {
      trigger: 'axis',
      backgroundColor: 'rgba(20,20,30,0.95)',
      borderColor: 'rgba(255,255,255,0.1)',
      textStyle: { color: '#fff', fontSize: 11 },
      axisPointer: { type: 'shadow' },
    },
    grid: { left: 50, right: 50, top: 10, bottom: labels.length > 12 ? 40 : 30 },
    xAxis: {
      type: 'category',
      data: labels,
      axisLine: { lineStyle: { color: 'rgba(255,255,255,0.12)' } },
      axisLabel: { color: 'rgba(255,255,255,0.58)', fontSize: 9, rotate },
    },
    yAxis: [
      {
        type: 'value',
        name: unit,
        nameTextStyle: { color: 'rgba(255,255,255,0.58)', fontSize: 9 },
        axisLabel: { color: 'rgba(255,255,255,0.58)', fontSize: 9 },
        splitLine: { lineStyle: { color: 'rgba(255,255,255,0.05)' } },
      },
      {
        type: 'value',
        name: '元',
        nameTextStyle: { color: 'rgba(255,255,255,0.58)', fontSize: 9 },
        axisLabel: { color: 'rgba(255,255,255,0.58)', fontSize: 9 },
        splitLine: { show: false },
      },
    ],
    series: [
      {
        name: `用量(${unit})`,
        type: 'bar',
        data: usages,
        yAxisIndex: 0,
        itemStyle: { color: color1, borderRadius: [4, 4, 0, 0] },
        barMaxWidth: type === 'day' ? 10 : type === 'month' ? 14 : 20,
      },
      {
        name: '费用(元)',
        type: 'line',
        data: costs,
        yAxisIndex: 1,
        itemStyle: { color: color2 },
        lineStyle: { width: 2 },
        symbol: 'circle',
        symbolSize: 4,
      },
    ],
  }
}

function createChartVisibilityObserver(opts: {
  dayChartRef: Ref<ChartEl | null>
  monthChartRef: Ref<ChartEl | null>
  yearChartRef: Ref<ChartEl | null>
  daylist: ComputedRef<UtilityMeterParsedItem[]>
  monthlist: ComputedRef<UtilityMeterParsedItem[]>
  yearlist: ComputedRef<UtilityMeterParsedItem[]>
  exp: Ref<boolean>
  unitLabel: ComputedRef<string>
  renderChart: (el: ChartEl | null, data: UtilityMeterParsedItem[], unit: string, type: string) => Promise<void>
  disposeChart: (el: ChartEl | null) => void
}) {
  const {
    dayChartRef,
    monthChartRef,
    yearChartRef,
    daylist,
    monthlist,
    yearlist,
    exp,
    unitLabel,
    renderChart,
    disposeChart,
  } = opts
  let chartVisibilityObserver: IntersectionObserver | null = null
  const observedChartEls = new WeakSet<Element>()

  function ensureChartVisibilityObserver() {
    if (chartVisibilityObserver || typeof IntersectionObserver === 'undefined') return
    chartVisibilityObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const el = entry.target as ChartEl
          if (!entry.isIntersecting || entry.intersectionRatio <= 0.02) {
            disposeChart(el)
            continue
          }
          if (el._chart || !exp.value) continue
          const unit = unitLabel.value
          if (el === dayChartRef.value) void renderChart(el, daylist.value, unit, 'day')
          else if (el === monthChartRef.value) void renderChart(el, monthlist.value, unit, 'month')
          else if (el === yearChartRef.value) void renderChart(el, yearlist.value, unit, 'year')
        }
      },
      { threshold: [0, 0.02, 0.1] },
    )
  }

  function observeChartEl(el: ChartEl | null) {
    if (!el || observedChartEls.has(el)) return
    ensureChartVisibilityObserver()
    chartVisibilityObserver?.observe(el)
    observedChartEls.add(el)
  }
  function unobserveChartEl(el: ChartEl | null) {
    if (!el) return
    if (chartVisibilityObserver) chartVisibilityObserver.unobserve(el)
    disposeChart(el)
  }
  function disconnectChartObserver() {
    chartVisibilityObserver?.disconnect()
    chartVisibilityObserver = null
  }
  return { observeChartEl, unobserveChartEl, disconnectChartObserver }
}

/**
 * @file utility-meter-popup.lists.internals.ts
 * @module frontend/src/composables/energy
 */

type EntitiesStore = ReturnType<typeof useEntitiesStore>
type LayoutStore = ReturnType<typeof useLayoutStore>

function markMinMax(arr: UtilityMeterParsedItem[]) {
  if (!arr.length) return arr
  let maxI = 0
  let minI = 0
  for (let i = 1; i < arr.length; i++) {
    if (arr[i]._usage > arr[maxI]._usage) maxI = i
    if (arr[i]._usage < arr[minI]._usage) minI = i
  }
  arr[maxI]._isMax = true
  arr[minI]._isMin = true
  return arr
}

function createUtilityMeterAccountState(opts: {
  props: { entityId?: string; [key: string]: unknown }
  sourceKey: EnergyCategory | string
  es: EntitiesStore
  layout: LayoutStore
}) {
  const { props, sourceKey, es, layout } = opts
  const activeEntityId = ref(props.entityId)
  watch(
    () => props.entityId,
    (v) => {
      activeEntityId.value = v || activeEntityId.value
    },
  )
  const accountOptions = computed(() => {
    const ids = resolveAccountEntityIds(sourceKey, layout.layoutConfig.statsSensors)
    if (props.entityId && !ids.includes(props.entityId)) ids.unshift(props.entityId)
    return [...new Set(ids)]
  })
  watch(
    accountOptions,
    (list) => {
      if (!activeEntityId.value && list.length) activeEntityId.value = list[0]
    },
    { immediate: true },
  )
  const sourceCfg = computed(() => normalizeEnergySource(layout.layoutConfig.statsSensors, sourceKey))
  function accountLabel(eid: string) {
    const fromConfig = resolveAccountLabelForEntityId(sourceKey, eid, sourceCfg.value)
    if (fromConfig) return fromConfig
    return getEntityDisplayName(eid, es.entities[eid])
  }
  function popField(key: string) {
    return readPopupField(
      sourceKey,
      key,
      layout.layoutConfig.statsSensors,
      es.entities,
      activeEntityId.value,
      sourceCfg.value,
    )
  }
  function popNum(key: string) {
    const raw = popField(key)
    if (raw == null || raw === '') return null
    return parseNumAttr(raw)
  }
  const ent = computed(() => es.entities[activeEntityId.value || ''] || null)
  const sourceMode = computed(() => sourceCfg.value.mode)
  const hasChartData = computed(() => {
    if (sourceMode.value === 'multi') {
      return !!(popField('daylist') || popField('monthlist') || popField('yearlist'))
    }
    return true
  })
  return {
    activeEntityId,
    accountOptions,
    sourceCfg,
    accountLabel,
    popField,
    popNum,
    ent,
    hasChartData,
  }
}

function buildPatchedYearlist(
  list: UtilityMeterParsedItem[],
  thisYear: number,
  yUsage: number | null,
  yCost: number | null,
): UtilityMeterParsedItem[] {
  if (yUsage == null && yCost == null) return list
  let found = false
  const patched = list.map((item) => {
    const yMatch = String(item._label || '').match(/(\d{4})/)
    if (!yMatch || parseInt(yMatch[1], 10) !== thisYear) return item
    found = true
    const usage = yUsage != null ? yUsage : item._usage
    const cost = yCost != null ? yCost : item._cost
    return {
      ...item,
      _usage: usage,
      _cost: cost,
      _usageStr: usage > 0 ? usage.toFixed(1) : '--',
      _costStr: cost > 0 ? cost.toFixed(2) : '--',
    }
  })
  if (!found) {
    const usage = yUsage ?? 0
    const cost = yCost ?? 0
    patched.unshift({
      _label: String(thisYear),
      _usage: usage,
      _cost: cost,
      _usageStr: usage > 0 ? usage.toFixed(1) : '--',
      _costStr: cost > 0 ? cost.toFixed(2) : '--',
      _time: String(thisYear),
    })
  }
  return patched
}

/**
 * 取一条明细行的日期键，用于把属性条目与服务端条目对齐。
 *
 * `readingTime` 不能漏：燃气 / 水表的日明细用这个字段名（电表用 `day`）。漏掉它时
 * 合并永远匹配不上，服务端条目拿不到属性里的 `amount`，日历费用列就只剩 `--`。
 */
function rowDateKey(row: Record<string, unknown>): string {
  return String(row.day ?? row.month ?? row.date ?? row.readingTime ?? '')
}

/**
 * 服务端列表与属性列表二选一，并把属性条目的额外字段（费用、日期说明）合并回来。
 *
 * 规则：
 * - 服务端为空：用属性列表（服务端未启用 / 表还没数据）；
 * - 多账户（`serverWins=false`）且属性有数据：用属性 —— 服务端聚合表只有「全家合计」，
 *   套到每个户号上会把别家的用量算进来；
 * - 其余情况**一律用服务端**。
 *
 * 这里刻意**不**比较两者长度：「服务端比属性短就让属性胜出」会踩反例 —— SGCC 集成的
 * `daylist` 属性是**上一个自然月**的整月表（31 条），而服务端是**近 30 天**窗口，
 * 属性多 1 条就抢走数据源，于是用户翻到本月发现日历全是 `--`，列表里却是上个月的日期。
 * 日聚合表是实时写的（每轮 HA 同步都会更新），拿它当权威比「谁条目多」合理得多。
 *
 * 合并时条目本身（用量/日期）以服务端为准，属性只补服务端没有的字段（如 `dayEleCost`），
 * 这样费用列不会因为切换数据源而变成 `--`。
 */
function preferServerList(attrRaw: unknown, serverRaw: unknown, serverWins: boolean): unknown {
  const attrList = Array.isArray(attrRaw) ? attrRaw : []
  const serverList = Array.isArray(serverRaw) ? serverRaw : []
  if (!serverList.length) return attrList.length ? attrList : attrRaw
  if (!serverWins && attrList.length) return attrList
  const attrByLabel = new Map<string, Record<string, unknown>>()
  for (const item of attrList) {
    if (!item || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    const label = rowDateKey(row)
    if (label) attrByLabel.set(label, row)
  }
  return serverList.map((item) => {
    if (!item || typeof item !== 'object') return item
    const row = item as Record<string, unknown>
    const rich = attrByLabel.get(rowDateKey(row))
    return rich ? { ...rich, ...row } : row
  })
}

function createUtilityMeterLists(opts: {
  popField: (key: string) => unknown
  popNum: (key: string) => number | null
  ent: ComputedRef<HaEntityState | null | undefined>
  parseDayItem: (x: Record<string, unknown>) => UtilityMeterParsedItem
  parseMonthItem: (x: Record<string, unknown>) => UtilityMeterParsedItem
  parseYearItem: (x: Record<string, unknown>) => UtilityMeterParsedItem
  /** 服务端聚合列表（仅电费账户提供）：单账户时优先，多账户时只做兜底 */
  server?: {
    day: Ref<Record<string, unknown>[]>
    month: Ref<Record<string, unknown>[]>
    wins: Ref<boolean>
  }
}) {
  const { popField, popNum, ent, parseDayItem, parseMonthItem, parseYearItem } = opts

  const serverWins = computed(() => opts.server?.wins.value ?? false)
  const rawDaylist = computed(() =>
    preferServerList(
      parseJsonAttr(popField('daylist')) ?? parseJsonAttr(readPopupAttr(ent.value, 'daylist')),
      opts.server?.day.value,
      serverWins.value,
    ),
  )
  const rawMonthlist = computed(() =>
    preferServerList(
      parseJsonAttr(popField('monthlist')) ?? parseJsonAttr(readPopupAttr(ent.value, 'monthlist')),
      opts.server?.month.value,
      serverWins.value,
    ),
  )
  const rawYearlist = computed(
    () => parseJsonAttr(popField('yearlist')) ?? parseJsonAttr(readPopupAttr(ent.value, 'yearlist')),
  )
  const daylist = computed(() => {
    const d = rawDaylist.value
    if (!Array.isArray(d) || !d.length) return [] as UtilityMeterParsedItem[]
    return markMinMax(d.slice(0, 31).map((item) => parseDayItem(item as Record<string, unknown>)))
  })
  const monthlist = computed(() => {
    const d = rawMonthlist.value
    if (!Array.isArray(d) || !d.length) return [] as UtilityMeterParsedItem[]
    return d.slice(0, 24).map((item) => parseMonthItem(item as Record<string, unknown>))
  })
  const yearlist = computed(() => {
    const d = rawYearlist.value
    const thisYear = new Date().getFullYear()
    const yUsage = popNum('yearNum')
    const yCost = popNum('yearCost')
    const list =
      Array.isArray(d) && d.length
        ? d.slice(0, 10).map((item) => parseYearItem(item as Record<string, unknown>))
        : ([] as UtilityMeterParsedItem[])
    return buildPatchedYearlist(list, thisYear, yUsage, yCost)
  })

  const exp = ref(false)
  const expTab = ref('day')
  const listForTab = () =>
    expTab.value === 'day' ? daylist.value : expTab.value === 'month' ? monthlist.value : yearlist.value
  const curList = computed(() => listForTab().map((d) => ({ ...d, _usage: d._usageStr, _cost: d._costStr })))
  const sumUsage = computed(() =>
    listForTab()
      .reduce((s, x) => s + x._usage, 0)
      .toFixed(1),
  )
  const sumCost = computed(() =>
    listForTab()
      .reduce((s, x) => s + x._cost, 0)
      .toFixed(2),
  )
  const summaryLabel = computed(() => {
    if (expTab.value === 'day') return `近${daylist.value.length}天合计:`
    if (expTab.value === 'month') return `近${monthlist.value.length}月合计:`
    return `${yearlist.value.length}年合计:`
  })

  return {
    daylist,
    monthlist,
    yearlist,
    exp,
    expTab,
    curList,
    sumUsage,
    sumCost,
    summaryLabel,
    mTrendStr: ref<string>(''),
    mTrendDir: ref<string>(''),
    lmTrendStr: ref<string>(''),
    lmTrendDir: ref<string>(''),
  }
}

/* 原 useUtilityMeterPopup.ts 的实现 */

/** 有服务端日/月聚合的账户类型（后端按实体推导单位，电 kWh / 燃气、水 m³）。 */
const SERVER_AGGREGATE_SOURCES = new Set(['grid', 'gas', 'water'])

/**
 * 能源卡类别 → 聚合表里该读哪个单位。
 *
 * 必须显式声明：`energy_usage_daily` / `energy_usage_monthly` 里电与气的行并存，
 * 不按单位过滤就等于把立方米直接加到度电上 —— 电力卡凭空气涨、燃气卡拿到混合和。
 * 用查表而不是三元，是因为这里的读取动作本身不该引入分支（复杂度门禁只许变简单）。
 */
const SERVER_UNITS: Record<string, string> = { grid: 'kWh', gas: 'm³', water: 'm³' }

interface UtilityMeterPopupProps {
  entityId?: string
  anchor?: unknown
  [key: string]: unknown
}

interface UtilityMeterPopupOpts {
  props: UtilityMeterPopupProps
  sourceKey: EnergyCategory | string
  accentColor: { color1: string; color2: string }
  unitLabelKey: string
  calClassPrefix: string
  parseDayItem: (x: Record<string, unknown>) => UtilityMeterParsedItem
  parseMonthItem: (x: Record<string, unknown>) => UtilityMeterParsedItem
  parseYearItem: (x: Record<string, unknown>) => UtilityMeterParsedItem
}

/**
 * 水 / 气 / 电用量弹窗共用的图表、日历与统计逻辑。
 */
export function useUtilityMeterPopup(opts: UtilityMeterPopupOpts) {
  const { props, sourceKey, accentColor, unitLabelKey, calClassPrefix, parseDayItem, parseMonthItem, parseYearItem } =
    opts
  const es = useEntitiesStore()
  const layout = useLayoutStore()
  const { color1, color2 } = accentColor

  const account = createUtilityMeterAccountState({ props, sourceKey, es, layout })
  // 只有电费账户有服务端日/月聚合表；水/气继续走 HA 属性，避免把 kWh 表套到 m³ 上。
  // 电 / 燃气 / 水务都走服务端聚合：后端已按单位隔离（kWh vs m³），
  // 只给电开会让燃气与水永远只有「当前读数」、没有趋势。
  //
  // 单位必须**按卡片类别显式传**：聚合表里电与气的行并存，不声明就等于求混合和。
  const serverUnit = computed(() => SERVER_UNITS[sourceKey])
  const serverHistory = useServerEnergyHistory(
    computed(() => SERVER_AGGREGATE_SOURCES.has(sourceKey)),
    serverUnit,
  )
  const lists = createUtilityMeterLists({
    popField: account.popField,
    popNum: account.popNum,
    ent: account.ent,
    parseDayItem,
    parseMonthItem,
    parseYearItem,
    server: {
      day: serverHistory.dayItems,
      month: serverHistory.monthItems,
      // 多账户时服务端只有「全家合计」，按户号展示会串数，交给属性列表。
      wins: computed(() => account.accountOptions.value.length <= 1),
    },
  })
  const calendar = createUtilityMeterCalendar({
    daylist: lists.daylist,
    calClassPrefix,
    unitLabelKey,
  })
  const charts = createUtilityMeterCharts({
    color1,
    color2,
    unitLabel: calendar.unitLabel,
    daylist: lists.daylist,
    monthlist: lists.monthlist,
    yearlist: lists.yearlist,
    exp: lists.exp,
    expTab: lists.expTab,
    entityIdProp: () => props.entityId,
  })

  return {
    activeEntityId: account.activeEntityId,
    accountOptions: account.accountOptions,
    accountLabel: account.accountLabel,
    popField: account.popField,
    popNum: account.popNum,
    ent: account.ent,
    hasChartData: account.hasChartData,
    daylist: lists.daylist,
    monthlist: lists.monthlist,
    yearlist: lists.yearlist,
    exp: lists.exp,
    expTab: lists.expTab,
    curList: lists.curList,
    sumUsage: lists.sumUsage,
    sumCost: lists.sumCost,
    summaryLabel: lists.summaryLabel,
    mTrendStr: lists.mTrendStr,
    mTrendDir: lists.mTrendDir,
    lmTrendStr: lists.lmTrendStr,
    lmTrendDir: lists.lmTrendDir,
    setDayChartRef: charts.setDayChartRef,
    setMonthChartRef: charts.setMonthChartRef,
    setYearChartRef: charts.setYearChartRef,
    calYear: calendar.calYear,
    calMonth: calendar.calMonth,
    curYearNum: calendar.curYearNum,
    curMonthNum: calendar.curMonthNum,
    calDayNames: calendar.calDayNames,
    calCells: calendar.calCells,
    calMonthUsage: calendar.calMonthUsage,
    calMonthCost: calendar.calMonthCost,
    updateCalendar: calendar.updateCalendar,
    openTab: charts.openTab,
    switchTab: charts.switchTab,
    closeExpand: charts.closeExpand,
    openDayTab: charts.openDayTab,
    onCalPrev: calendar.onCalPrev,
    onCalNext: calendar.onCalNext,
    onCalToday: calendar.onCalToday,
    readPopupAttr,
    parseJsonAttr,
    parseNumAttr,
    sourceCfg: account.sourceCfg,
  }
}
