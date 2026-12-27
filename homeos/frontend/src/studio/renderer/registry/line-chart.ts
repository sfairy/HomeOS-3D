/** 折线图渲染器（从 register-all 拆出）。 */
import {
  appendSvgElement,
  buildHistorySeries,
  clampNumberWithFallback,
  createHoverLineChart,
  normalizeCssColor,
} from './contracts'
import {
  chartCurrentColor,
  chartStateUnit,
  formatLineChartValue,
  lineChartGeometry,
  parseChartNumeric,
} from '../controls/line-chart-runtime'
import { resolvedThresholds, smoothChartPath } from '../controls/weather-chart-runtime'
import type { ComponentControllerHooks } from './contracts'

export function register(registerComponent: (type: any, def: any) => void) {
  registerComponent('line-chart', {
    render(lineChartComponent: any, lineChartRenderEnvironment: any) {
      const lineChartProperties = lineChartComponent.properties || {},
        lineChartEntityId = lineChartComponent.bindings?.entity?.entityId || '',
        lineChartEntityState = lineChartRenderEnvironment.states.get(lineChartEntityId),
        lineChartUnit = String(lineChartEntityState?.attributes?.unit_of_measurement || ''),
        lineChartStateValue = parseChartNumeric(lineChartEntityState?.state),
        lineChartHistoryFetched =
          lineChartRenderEnvironment.history instanceof Map && lineChartRenderEnvironment.history.has(lineChartEntityId)
      let latestLineChartState = lineChartEntityState
      const historySeries = buildHistorySeries(
        lineChartRenderEnvironment,
        lineChartEntityId,
        lineChartStateValue,
        lineChartProperties.hours,
      )
      let resolvedThresholdList = resolvedThresholds(
        lineChartProperties.thresholds,
        historySeries,
        lineChartProperties.thresholdMode,
      )
      const lineChartComponentElement: HTMLDivElement & ComponentControllerHooks = document.createElement('div')
      lineChartComponentElement.className = 'hb-line-chart-component'
      lineChartComponentElement.style.borderRadius =
        clampNumberWithFallback(lineChartProperties.cornerRadius, 0, 50, 10) + '%'
      const lineChartValueElement = document.createElement('span')
      lineChartValueElement.className = 'hb-line-chart-value'
      lineChartValueElement.hidden = lineChartProperties.valueVisible === false
      lineChartValueElement.style.color = normalizeCssColor(lineChartProperties.valueColor, '#dce1e5')
      lineChartValueElement.style.fontSize =
        Math.max(
          10,
          (Number(lineChartComponent.position?.height || 300) *
            0.12 *
            clampNumberWithFallback(lineChartProperties.valueScale, 10, 500, 100)) /
            100,
        ) + 'px'
      lineChartValueElement.style.left =
        95 + clampNumberWithFallback(lineChartProperties.valueOffsetX, -100, 100, 0) + '%'
      lineChartValueElement.style.top =
        8 + clampNumberWithFallback(lineChartProperties.valueOffsetY, -100, 100, 0) + '%'
      const stateValueElement = document.createElement('strong')
      stateValueElement.textContent = formatLineChartValue(lineChartStateValue, lineChartProperties.statePrecision)
      const stateUnitElement = document.createElement('small')
      stateUnitElement.textContent = chartStateUnit(lineChartStateValue, lineChartUnit)
      stateUnitElement.hidden = !stateUnitElement.textContent
      lineChartValueElement.append(stateValueElement, stateUnitElement)
      lineChartComponentElement.append(lineChartValueElement)
      const applyLineChartStateValue = (stateValue: number, stateUnit: string) => {
        stateValueElement.textContent = formatLineChartValue(stateValue, lineChartProperties.statePrecision)
        const visibleUnit = chartStateUnit(stateValue, stateUnit)
        stateUnitElement.textContent = visibleUnit
        stateUnitElement.hidden = !visibleUnit
        lineChartComponentElement.style.setProperty(
          '--hb-chart-current-color',
          chartCurrentColor(resolvedThresholdList, stateValue),
        )
      }
      lineChartComponentElement.syncLineChartState = (syncedEntityState) => {
        latestLineChartState = syncedEntityState
        const syncedStateValue = parseChartNumeric(syncedEntityState?.state)
        applyLineChartStateValue(syncedStateValue, String(syncedEntityState?.attributes?.unit_of_measurement || ''))
      }
      const lineChartSvgElement = appendSvgElement(lineChartComponentElement, 'svg', {
        viewBox: '0 0 100 70',
        preserveAspectRatio: 'none',
        'aria-hidden': 'true',
      })
      let gradientElement: SVGLinearGradientElement | null = null,
        fillPathElement: SVGPathElement | null = null,
        strokePathElement: SVGPathElement | null = null,
        previousGradientSignature = '',
        currentUnit = lineChartUnit,
        hoverCleanup: any = null,
        hoverUpdater: any = null
      const updateGradient = (minimumValue: number, maximumValue: number, valueSpan: number) => {
        if (!gradientElement) return
        const thresholdEntries = resolvedThresholdList.length
            ? resolvedThresholdList
            : [
                {
                  value: minimumValue,
                  color: 'var(--wk-success, #5fd69a)',
                },
              ],
          sortedThresholds = [...thresholdEntries].sort(
            (leftThreshold, rightThreshold) => rightThreshold.value - leftThreshold.value,
          ),
          gradientSignature =
            minimumValue +
            '|' +
            maximumValue +
            '|' +
            valueSpan +
            '|' +
            sortedThresholds.map((thresholdEntry: any) => thresholdEntry.value + ':' + thresholdEntry.color).join(',')
        if (gradientSignature === previousGradientSignature) return
        previousGradientSignature = gradientSignature
        gradientElement.replaceChildren(
          ...sortedThresholds.map((thresholdEntry: any) => {
            const stopElement = document.createElementNS('http://www.w3.org/2000/svg', 'stop')
            stopElement.setAttribute(
              'offset',
              clampNumberWithFallback(((maximumValue - thresholdEntry.value) / valueSpan) * 100, 0, 100, 0) + '%',
            )
            stopElement.setAttribute('stop-color', thresholdEntry.color)
            return stopElement
          }),
        )
      }
      if ((lineChartSvgElement.classList.add('hb-line-chart-graph'), historySeries.length)) {
        const chartGeometry = lineChartGeometry(historySeries),
          { minimum: minimumValue, maximum: maximumValue, span: valueSpan, points: chartPoints } = chartGeometry,
          chartPathDefinition = smoothChartPath(chartPoints),
          lineChartGradientId =
            (lineChartRenderEnvironment.renderNamespace || 'renderer') +
            '-chart-' +
            String(lineChartComponent.id || '').replace(/[^a-z0-9_-]/gi, ''),
          chartDefsElement = appendSvgElement(lineChartSvgElement, 'defs')
        gradientElement = appendSvgElement(chartDefsElement, 'linearGradient', {
          id: lineChartGradientId + '-line',
          gradientUnits: 'userSpaceOnUse',
          x1: 0,
          y1: 0,
          x2: 0,
          y2: 70,
        }) as SVGLinearGradientElement
        updateGradient(minimumValue, maximumValue, valueSpan)
        fillPathElement = appendSvgElement(lineChartSvgElement, 'path', {
          d: chartPathDefinition + ' L100 70 L0 70 Z',
          fill: 'url(#' + lineChartGradientId + '-line)',
          opacity: 0.18,
        }) as SVGPathElement
        strokePathElement = appendSvgElement(lineChartSvgElement, 'path', {
          d: chartPathDefinition,
          fill: 'none',
          stroke: 'url(#' + lineChartGradientId + '-line)',
          'stroke-width': 1.6,
          'vector-effect': 'non-scaling-stroke',
        }) as SVGPathElement
        if (!lineChartRenderEnvironment.editable) {
          const hoverLayerElement = document.createElement('span')
          hoverLayerElement.className = 'hb-line-chart-hover-layer'
          lineChartComponentElement.append(hoverLayerElement)
          const chartHoverOverlayElement = createHoverLineChart(
            hoverLayerElement,
            lineChartComponentElement,
            chartGeometry,
            lineChartUnit,
            (chartPoint: any) => ({
              x: chartPoint.x,
              y: (chartPoint.y / 70) * 100,
            }),
            lineChartProperties.statePrecision,
          ) as any
          hoverCleanup = chartHoverOverlayElement
          hoverUpdater = chartHoverOverlayElement.update
          lineChartRenderEnvironment.cleanup?.((() => {
            hoverCleanup?.()
            hoverCleanup = null
            hoverUpdater = null
          }) as () => void)
        }
      } else {
        lineChartComponentElement.classList.add(lineChartHistoryFetched ? 'history-empty' : 'history-loading')
        if (lineChartHistoryFetched) {
          lineChartComponentElement.setAttribute('aria-label', '暂无历史数据')
        }
      }
      const cleanupHover = () => {
        hoverCleanup?.()
        hoverCleanup = null
        hoverUpdater = null
      }
      lineChartComponentElement.cleanupLineChartHover = cleanupHover
      // 历史数据刷新时原地更新 path / 渐变 / 悬停几何，避免整块重建 SVG 与事件监听。
      lineChartComponentElement.syncLineChartHistory = () => {
        if (!fillPathElement || !strokePathElement || !gradientElement) return false
        const nextStateValue = parseChartNumeric(latestLineChartState?.state),
          nextSeries = buildHistorySeries(
            lineChartRenderEnvironment,
            lineChartEntityId,
            nextStateValue,
            lineChartProperties.hours,
          )
        if (!nextSeries.length) return false
        const nextThresholds = resolvedThresholds(
            lineChartProperties.thresholds,
            nextSeries,
            lineChartProperties.thresholdMode,
          ),
          nextGeometry = lineChartGeometry(nextSeries),
          nextPathDefinition = smoothChartPath(nextGeometry.points)
        resolvedThresholdList = nextThresholds
        fillPathElement.setAttribute('d', nextPathDefinition + ' L100 70 L0 70 Z')
        strokePathElement.setAttribute('d', nextPathDefinition)
        updateGradient(nextGeometry.minimum, nextGeometry.maximum, nextGeometry.span)
        const nextUnit = String(latestLineChartState?.attributes?.unit_of_measurement || '')
        currentUnit = nextUnit
        applyLineChartStateValue(nextStateValue, nextUnit)
        hoverUpdater?.(nextGeometry, currentUnit, { start: 0, end: 1 })
        return true
      }
      return (
        lineChartComponentElement.style.setProperty(
          '--hb-chart-current-color',
          chartCurrentColor(resolvedThresholdList, lineChartStateValue),
        ),
        lineChartComponentElement
      )
    },
  })
}

export default register
