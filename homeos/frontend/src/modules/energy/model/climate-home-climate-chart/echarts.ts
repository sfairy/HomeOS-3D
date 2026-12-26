/** home-climate-chart-echarts.util - 家庭气候图表 ECharts 工具函数 */
import { getEntityLeaf } from '@homeos/shared/entity'
import { pad2 } from '@/core/format/text'
import { getKioskAnimationOptions } from '@/modules/layout/kiosk-animation'
import { chartLinearGradient } from '@/core/chart-primitives'
import { formatAuditTimestamp } from '@/core/format/text'
import { getEntityDisplayName } from '@/modules/entities/model/derived'
import { TEMP_COLORS, HUM_COLORS } from './constants'
import { adaptiveAxisBound } from './axis'

interface ClimateSeriesPoint {
  x: number
  y: number
}

/** 后端 `/ha/history` 返回的历史点。用结构类型而非 import API 层类型，保持渲染工具层不反向依赖 services。 */
interface ClimateHistoryPoint {
  timestamp: string
  value: number | string
}

/** 气候图表数据系列接口 */
export interface ClimateSeries {
  entityId: string
  name: string
  data: ClimateSeriesPoint[]
  /**
   * 是否把最后一条读数水平延伸到窗口右端（xMax）。
   *
   * HA recorder 只在状态变化时记录样本：读数长时间不变（如室外天气传感器）
   * 时窗口内可能只有一条起点状态；状态变为 unavailable / unknown 后则不该再延伸。
   * 缺省视作 true，兼容未显式赋值的调用方。
   */
  holdToEnd?: boolean
  /** 实体单位（如 `°C` / `°F` / `%`），用于图例与 tooltip 文案，缺省按指标类型回退 */
  unit?: string
}

function formatAxisTime(value: number) {
  const date = new Date(value)
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

/** 生成图表系列名称（用于 ECharts legend 切换） */
export function chartSeriesName(entityId: string, kind: string) {
  return `${entityId}::${kind}`
}

function hexRgb(hex: string) {
  return `${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)}`
}

/** tooltip 通过 innerHTML 渲染：实体名 / 自定义房间名来自用户配置，需要做 HTML 转义。 */
function escapeTooltipHtml(value: unknown) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 格式化图例数值显示（温度/湿度） */
export function formatLegendValue(value: number | null, kind: 'temp' | 'hum') {
  if (value == null || Number.isNaN(value)) return '—'
  return kind === 'hum' ? String(Math.round(value)) : Number(value).toFixed(1)
}

/** 格式化卡片底部摘要数值：温度保留一位小数并去掉多余的 `.0`（`25` / `25.8`），湿度取整；缺读数时统一为 `—`，与图例口径保持一致。 */
export function formatSummaryValue(value: number | null, kind: 'temp' | 'hum') {
  if (value == null || !Number.isFinite(value)) return '—'
  return kind === 'hum' ? String(Math.round(value)) : String(Math.round(value * 10) / 10)
}

function parseHistory(points: ClimateHistoryPoint[]) {
  return points
    .map((point) => ({ x: new Date(point.timestamp).getTime(), y: parseFloat(String(point.value)) }))
    .filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y))
    .sort((a, b) => a.x - b.x)
}

/** 从实体显示名推导「房间名」：去掉温湿度计量词与 温度 / 湿度 字样。 */
export function climateEntityBaseName(
  entityId: string,
  entities: Record<string, { state?: string; attributes?: Record<string, unknown> } | undefined>,
  overrides?: Record<string, string> | null,
) {
  const custom = String(overrides?.[entityId] ?? '').trim()
  if (custom) return custom
  const raw = String(getEntityDisplayName(entityId, entities[entityId]) ?? '')
  const stripped = raw
    .replace(/温湿度(?:计|传感器)?/g, '')
    .replace(/温度|湿度|temp(?:erature)?|humidity/gi, '')
    .trim()
  // 只印名字：解析不到给占位文案，不把实体 ID 印进图例。
  return stripped || raw.trim() || '未命名传感器'
}

/** 将历史数据映射为图表系列格式（``pointsByEntity`` 由调用方按实体 key 组装） */
export function mapHistorySeries(
  ids: string[],
  pointsByEntity: Map<string, ClimateHistoryPoint[]>,
  entities: Record<string, { state?: string; attributes?: Record<string, unknown> } | undefined>,
  overrides?: Record<string, string> | null,
) {
  const rows = ids
    .map((id) => {
      const rawPoints = pointsByEntity.get(id)
      if (!rawPoints || rawPoints.length === 0) return null
      const data = parseHistory(rawPoints)
      if (data.length === 0) return null
      // 仅当原始历史最后一条是数值（而非 unavailable / unknown）时才把最后读数延伸到窗口右端。
      const lastRawValue = parseFloat(String(rawPoints[rawPoints.length - 1]?.value))
      return {
        entityId: id,
        baseName: climateEntityBaseName(id, entities, overrides),
        data,
        holdToEnd: Number.isFinite(lastRawValue),
      }
    })
    .filter((row): row is NonNullable<typeof row> => row !== null)

  const nameCounts: Record<string, number> = {}
  rows.forEach((row) => {
    nameCounts[row.baseName] = (nameCounts[row.baseName] || 0) + 1
  })

  return rows.map((row) => {
    let name = row.baseName
    if (nameCounts[row.baseName] > 1) {
      const tail = getEntityLeaf(row.entityId)
      name = `${name} · ${String(tail).slice(-8)}`
    }
    return { entityId: row.entityId, name, data: row.data, holdToEnd: row.holdToEnd }
  })
}

function buildLineSeries(
  seriesItem: ClimateSeries,
  color: string,
  yAxisIndex: number,
  kind: string,
  withFill = true,
  xMax?: number,
  xAxisIndex = 0,
) {
  const data = seriesItem.data.map((point) => [point.x, point.y] as [number, number])
  // HA recorder 只在状态变化时落样本：窗口内只有一条状态（室外天气传感器整天数值没变），
  // 或最后一次变化发生在窗口中途时，折线若不延伸到 xMax 就会停在半截（单点更是无线段可画，
  // 叠加 `symbol: 'none'` 会彻底不可见）。把最后读数水平延伸到窗口右端，
  // 与「状态保持到最后一次查询」的语义一致；最后状态为非数值（unavailable）时 holdToEnd=false 不延伸。
  const lastPoint = data[data.length - 1]
  const extendHold = seriesItem.holdToEnd !== false && typeof xMax === 'number' && !!lastPoint && xMax > lastPoint[0]
  if (extendHold) data.push([xMax!, lastPoint[1]])
  const singlePointVisible = data.length === 1
  const item: Record<string, unknown> = {
    id: seriesItem.entityId,
    name: chartSeriesName(seriesItem.entityId, kind),
    type: 'line',
    xAxisIndex,
    yAxisIndex,
    data,
    // 两点（延伸后的常量线）不做平滑，避免视觉上出现不存在的波动；多点曲线保持平滑。
    smooth: data.length > 2 ? 0.28 : false,
    showSymbol: singlePointVisible,
    symbol: singlePointVisible ? 'circle' : 'none',
    symbolSize: singlePointVisible ? 6 : 0,
    itemStyle: singlePointVisible ? { color } : undefined,
    lineStyle: { width: withFill ? 2 : 1.75, color },
    emphasis: { focus: 'series', lineStyle: { width: 2.5 } },
  }
  if (withFill) {
    item.areaStyle = {
      color: chartLinearGradient([
        [0, `rgba(${hexRgb(color)},0.18)`],
        [1, `rgba(${hexRgb(color)},0)`],
      ]),
    }
  }
  return item
}

const AXIS_LABEL_COLOR = 'rgba(255,255,255,0.72)'

function buildTempYAxis() {
  return {
    type: 'value',
    position: 'left',
    scale: true,
    min: adaptiveAxisBound('temp', 'min'),
    max: adaptiveAxisBound('temp', 'max'),
    splitNumber: 3,
    axisLabel: {
      color: 'rgba(255, 176, 176, 0.9)',
      fontSize: 11,
      margin: 4,
      formatter: (value: number) => `${Math.round(value)}°`,
    },
    splitLine: { lineStyle: { color: 'rgba(255,255,255,0.05)', type: 'dashed' } },
    axisLine: { show: false },
    axisTick: { show: false },
  }
}

function buildHumYAxis() {
  return {
    type: 'value',
    position: 'right',
    scale: true,
    min: adaptiveAxisBound('hum', 'min'),
    max: adaptiveAxisBound('hum', 'max'),
    splitNumber: 3,
    axisLabel: {
      color: 'rgba(156, 204, 255, 0.9)',
      fontSize: 11,
      margin: 4,
      formatter: (value: number) => `${Math.round(value)}%`,
    },
    splitLine: { show: false },
    axisLine: { show: false },
    axisTick: { show: false },
  }
}

function buildSingleYAxis(view: string) {
  const isHum = view === 'humidity'
  const kind = isHum ? 'hum' : 'temp'
  return [
    {
      type: 'value',
      scale: true,
      min: adaptiveAxisBound(kind, 'min'),
      max: adaptiveAxisBound(kind, 'max'),
      axisLabel: {
        color: AXIS_LABEL_COLOR,
        fontSize: 11,
        margin: 4,
        formatter: (value: number) => (isHum ? `${Math.round(value)}%` : `${Math.round(value)}°`),
      },
      splitLine: { lineStyle: { color: 'rgba(255,255,255,0.04)', type: 'dashed' } },
      axisLine: { show: false },
      axisTick: { show: false },
    },
  ]
}

function buildTimeXAxis(axisMin: number, xMax: number) {
  return {
    type: 'time',
    min: axisMin,
    max: xMax,
    axisLine: { show: false },
    axisTick: { show: false },
    axisLabel: {
      show: true,
      color: 'rgba(255,255,255,0.74)',
      fontSize: 10,
      margin: 4,
      hideOverlap: true,
      formatter: formatAxisTime,
    },
    splitLine: { show: false },
  }
}

interface BuildClimateChartOptionParams {
  activeView: string
  temperatureSeries: ClimateSeries[]
  humiditySeries: ClimateSeries[]
  xMin: number
  xMax: number
}

/** tooltip 展示所需的系列信息（颜色 / 名称 / 单位 / 原始采样） */
interface TooltipEntry {
  name: string
  kind: 'temp' | 'hum'
  unit: string
  color: string
  series: ClimateSeries
}

/**
 * 取某系列在指定时刻的读数：HA 历史是阶梯状态（两点之间保持前值），
 * 因此取「不晚于该时刻的最后一个采样点」。
 * 若末条状态为 unavailable 且不延伸到窗口右端，超出曲线末端后返回 null（显示 `—`）。
 */
function valueAtTime(seriesItem: ClimateSeries, time: number): number | null {
  const data = seriesItem.data
  if (!data.length) return null
  if (seriesItem.holdToEnd === false && time > data[data.length - 1].x) return null
  let lo = 0
  let hi = data.length - 1
  let idx = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (data[mid].x <= time) {
      idx = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  if (idx < 0) return null
  return data[idx].y
}

/** 构建完整的 ECharts 配置选项 */
export function buildClimateChartOption(params: BuildClimateChartOptionParams) {
  const { activeView, temperatureSeries, humiditySeries, xMin, xMax } = params

  const isCombinedView = activeView === 'all'
  const showTemp = isCombinedView || activeView === 'temperature'
  const showHum = isCombinedView || activeView === 'humidity'

  const series: Record<string, unknown>[] = []
  const tooltipEntries: TooltipEntry[] = []
  const lineFill = !isCombinedView
  if (showTemp) {
    temperatureSeries.forEach((seriesItem, i) => {
      const color = TEMP_COLORS[i % TEMP_COLORS.length]
      series.push(buildLineSeries(seriesItem, color, 0, 'temp', lineFill, xMax, 0))
      tooltipEntries.push({
        name: seriesItem.name,
        kind: 'temp',
        unit: seriesItem.unit || '°C',
        color,
        series: seriesItem,
      })
    })
  }
  if (showHum) {
    humiditySeries.forEach((seriesItem, i) => {
      const color = HUM_COLORS[i % HUM_COLORS.length]
      series.push(buildLineSeries(seriesItem, color, isCombinedView ? 1 : 0, 'hum', lineFill, xMax, 0))
      tooltipEntries.push({
        name: seriesItem.name,
        kind: 'hum',
        unit: seriesItem.unit || '%',
        color,
        series: seriesItem,
      })
    })
  }

  const yAxis = isCombinedView ? [buildTempYAxis(), buildHumYAxis()] : buildSingleYAxis(activeView)

  // 窗口左端固定为「当前时刻 - 24h」：当某个系列只有一条略早于窗口起点的陈旧采样
  // （例如室外天气传感器长时间未更新）时，它会落在 xAxis 之外而不可见。这里把窗口左端
  // 向左扩到最早采样点之前，并留一点边距，保证单点/陈旧曲线也能显示出来。
  const visibleSeries = [...(showTemp ? temperatureSeries : []), ...(showHum ? humiditySeries : [])]
  let earliestX = Infinity
  for (const seriesItem of visibleSeries) {
    for (const point of seriesItem.data) {
      if (point.x < earliestX) earliestX = point.x
    }
  }
  const axisMin =
    Number.isFinite(earliestX) && earliestX < xMin ? earliestX - Math.max(60_000, (xMax - earliestX) * 0.01) : xMin

  return {
    ...getKioskAnimationOptions(),
    backgroundColor: 'transparent',
    legend: { show: false },
    tooltip: {
      trigger: 'axis',
      confine: true,
      backgroundColor: 'rgba(18,18,28,0.98)',
      borderColor: 'var(--hos-line-3)',
      borderWidth: 1,
      padding: [10, 14],
      textStyle: { color: '#fff', fontSize: 11 },
      axisPointer: isCombinedView
        ? {
            type: 'cross',
            snap: true,
            link: [{ xAxisIndex: [0] }],
            lineStyle: { color: 'rgba(255,255,255,0.12)', type: 'dashed', width: 1 },
            label: {
              backgroundColor: 'rgba(18,18,28,0.92)',
              borderColor: 'var(--hos-line-3)',
              borderWidth: 1,
              color: '#fff',
              fontSize: 10,
              padding: [4, 6],
            },
          }
        : {
            type: 'cross',
            snap: true,
            lineStyle: { color: 'rgba(255,255,255,0.12)', type: 'dashed', width: 1 },
          },
      formatter: (params: Array<{ data?: [number, number]; axisValue?: number | string }>) => {
        if (!params?.length) return ''
        // 时间轴下各实体的采样时刻并不对齐（ECharts 的 axis 触发只会返回「离指针最近」的那一个系列点），
        // 所以不能只遍历 params——这里以轴指针当前时刻为准，逐个实体查它在此时刻的阶梯状态值，确保
        // 悬停时所有可见实体都出现在 tooltip 里。
        const rawAxisValue = params[0].axisValue
        const axisTime = typeof rawAxisValue === 'number' ? rawAxisValue : Number(params[0].data?.[0] ?? Number.NaN)
        if (!Number.isFinite(axisTime)) return ''
        const timestamp = new Date(axisTime)
        const formattedTimestamp = escapeTooltipHtml(formatAuditTimestamp(timestamp))
        // 外壳页 CSP 是 ``style-src 'self'``，tooltip 里的行内 style **会被浏览器拦下**（表现为控制台一串「Applying inline style violates …」且 tooltip 样式静默失效）。因此这里只输出类名，样式集中在 styles/home-climate-chart.css；唯一带动态值的圆点改用 SVG 的 ``fill`` 呈现属性 —— 它不受 style-src 约束。
        let html = `<div class="hcc-tip__time">${formattedTimestamp}</div>`
        for (const entry of tooltipEntries) {
          const rawValue = valueAtTime(entry.series, axisTime)
          const valueText = rawValue == null ? '—' : formatLegendValue(rawValue, entry.kind === 'hum' ? 'hum' : 'temp')
          html +=
            '<div class="hcc-tip__row">' +
            `<svg class="hcc-tip__dot" viewBox="0 0 8 8" aria-hidden="true"><rect width="8" height="8" rx="2" fill="${escapeTooltipHtml(entry.color)}"/></svg>` +
            `<span class="hcc-tip__label">${escapeTooltipHtml(entry.name)}</span>` +
            `<b class="hcc-tip__value">${valueText}${entry.unit}</b>` +
            '</div>'
        }
        return html
      },
    },
    grid: {
      left: isCombinedView ? 34 : 36,
      right: isCombinedView ? 34 : 10,
      top: 8,
      bottom: 18,
      containLabel: false,
    },
    xAxis: buildTimeXAxis(axisMin, xMax),
    yAxis,
    series,
  }
}

/** 判断图表容器是否已就绪（有尺寸且可见） */
export function isChartContainerReady(el: HTMLElement | null | undefined) {
  return !!el && el.clientWidth >= 2 && el.clientHeight >= 2
}
