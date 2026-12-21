<template>
  <div class="hcc-card__summary" role="list" aria-label="房间温湿度">
    <div
      v-for="row in rows"
      :key="row.key"
      class="hcc-card__summary-row"
      role="listitem"
      :aria-label="describeRow(row)"
    >
      <span class="hcc-card__summary-name" aria-hidden="true" :title="row.name">
        {{ row.name }}
      </span>

      <!-- 读数成组右对齐：外面包一层，靠 margin-left:auto 吸收空隙，这样温度列与湿度列在每一行都落在同一个右边界上 -->
      <span class="hcc-card__summary-values" aria-hidden="true">
        <span
          v-if="row.temperature !== null"
          :class="['hcc-card__summary-cell', levelClass('temp', row.temperatureLevel)]"
        >
          <Thermometer class="hcc-card__summary-icon" :stroke-width="2" />
          <span class="hcc-card__summary-value">
            {{ formatSummaryValue(row.temperature, 'temp') }}
          </span>
          <i class="hcc-card__summary-unit">°</i>
        </span>
        <span v-else class="hcc-card__summary-cell is-placeholder" />

        <span
          v-if="row.humidity !== null"
          :class="['hcc-card__summary-cell', levelClass('hum', row.humidityLevel)]"
        >
          <Droplets class="hcc-card__summary-icon" :stroke-width="2" />
          <span class="hcc-card__summary-value">
            {{ formatSummaryValue(row.humidity, 'hum') }}
          </span>
          <i class="hcc-card__summary-unit">%</i>
        </span>
        <span v-else class="hcc-card__summary-cell is-placeholder" />
      </span>
    </div>
  </div>
</template>

<script setup>
/** 图表下方逐房间温湿度摘要：温湿度同房合并一行，超出自身滚动不挤压图表；图标与数值共用等级色。 */
/** HomeClimateChartSummary - 图表下方逐房间读数摘要。纯展示组件：行数据由 useHomeClimateChart 聚合，这里只负责格式化、分级配色与排版。 */
import { Droplets, Thermometer } from '@lucide/vue'
import { formatSummaryValue } from '../../model/climate-home-climate-chart/echarts'
import '@/modules/energy/styles/climate-home-climate-chart-home-climate-chart.css'

defineProps({
  /** ClimateSummaryRow[]：{ key, name, temperature, humidity, temperatureLevel, humidityLevel } */
  rows: { type: Array, required: true },
})

/** 分级 → CSS 类名。温度和湿度用两套前缀（`is-temp-*` / `is-hum-*`），因为同一 key（comfortable）在两边的色板不同，合并会让选择器互相打架。 */
function levelClass(kind, level) {
  return level ? `is-${kind}-${level.key}` : `is-${kind}-unknown`
}

/** 把一行读数拼成读屏文案：视觉上是 `客厅 25.8° 35%`，符号与图标对读屏不友好，因此数值统一补上「度 / %」两个字，并把等级名一并念出来。 */
function describeRow(row) {
  const parts = [row.name]
  if (row.temperature !== null) {
    const level = row.temperatureLevel ? `（${row.temperatureLevel.label}）` : ''
    parts.push(`温度 ${formatSummaryValue(row.temperature, 'temp')} 度${level}`)
  }
  if (row.humidity !== null) {
    const level = row.humidityLevel ? `（${row.humidityLevel.label}）` : ''
    parts.push(`湿度 ${formatSummaryValue(row.humidity, 'hum')}%${level}`)
  }
  if (parts.length === 1) parts.push('暂无读数')
  return parts.join(' ')
}
</script>
