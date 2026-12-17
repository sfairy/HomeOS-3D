/**
 * @file HomeClimateChartWidget.vue
 * @module widgets/climate
 * @description 全屋气候图表 Widget：整合头部、加载/空态、图表主体与房间读数摘要，
 *              通过 useHomeClimateChart 驱动多视图温湿度趋势展示。
 * @dependencies
 *  - vue: 提供 ref / computed 响应式 API
 *  - ./home-climate-chart/HomeClimateChartChrome.vue: 图表头部（视图切换 / 状态提示）
 *  - ./home-climate-chart/ChartBody.vue: 图表主体容器
 *  - ./home-climate-chart/HomeClimateChartSummary.vue: 底部逐房间读数摘要
 *  - ./home-climate-chart/useHomeClimateChart: 图表数据与视图状态驱动 composable
 */
<template>
  <div class="hcc-card widget-glass-card">
    <HomeClimateChartChrome
      v-model:active-view="activeView"
      :view-options="viewOptions"
      :state-variant="stateVariant"
      :empty-title="viewEmptyTitle"
    />

    <!-- 图表主体：仅在无状态异常（stateVariant 为空）时渲染，避免重复渲染空态 -->
    <ChartBody
      v-if="!stateVariant"
      :active-view="activeView"
      :set-chart-ref="setChartRef"
    />

    <!-- 房间读数摘要：行数由绑定的温湿度实体决定，空态时也保留（数值不依赖历史曲线） -->
    <HomeClimateChartSummary v-if="summaryRows.length" :rows="summaryRows" />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, type ComponentPublicInstance } from 'vue'
import HomeClimateChartChrome from './home-climate-chart/HomeClimateChartChrome.vue'
import ChartBody from './home-climate-chart/ChartBody.vue'
import HomeClimateChartSummary from './home-climate-chart/HomeClimateChartSummary.vue'
import { useHomeClimateChart } from './home-climate-chart/use-home-climate-chart'
import type { HomeClimateChartStateVariant } from '@/kernel/registry/home-climate-chart-options'
import './home-climate-chart/home-climate-chart.css'

const props = defineProps({
  config: { type: Object, default: () => ({}) },
  panelVisible: { type: Boolean, default: true },
})

// 图表实例引用，供 composable 调用底层 ECharts API
const chartRef = ref<HTMLElement | null>(null)
/**
 * 设置图表 DOM 引用回调，由子组件 ChartBody 在挂载时调用。
 * @param {HTMLElement|null} el 图表容器元素
 */
const setChartRef = (el: Element | ComponentPublicInstance | null) => {
  chartRef.value = el as HTMLElement | null
}

const { loading, viewOptions, activeView, hasEntities, hasSeries, hasViewSeries, viewEmptyTitle, summaryRows } =
  useHomeClimateChart({
    config: computed(() => props.config),
    panelVisible: computed(() => props.panelVisible),
    chartRef,
  })

/**
 * 计算当前状态变体：
 *  - 'loading'     首次加载且尚无数据
 *  - 'no-entities' 缺少实体配置
 *  - 'no-data'     当前视图无可用数据序列
 *  - null          正常显示图表主体
 */
const stateVariant = computed<HomeClimateChartStateVariant | null>(() => {
  if (loading.value && !hasSeries.value) return 'loading'
  if (!hasEntities.value) return 'no-entities'
  if (!hasViewSeries.value) return 'no-data'
  return null
})
</script>