<template>
  <header class="hcc-card__head">
    <div class="hcc-card__brand">
      <div class="hcc-card__glyph" aria-hidden="true">
        <Thermometer class="hcc-card__glyph-temp" />
        <Droplets class="hcc-card__glyph-hum" />
      </div>
      <div class="hcc-card__meta">
        <span class="hcc-card__title">{{ '全屋温湿度' }}</span>
        <span class="hcc-card__subtitle">{{ '近 24 小时' }}</span>
      </div>
    </div>
    <div class="hcc-card__tabs" role="tablist">
      <button
        v-for="opt in viewOptions"
        :key="opt.id"
        type="button"
        role="tab"
        class="widget-ignore-touch-min"
        :aria-selected="activeView === opt.id"
        :class="[
          'hcc-card__tab',
          `hcc-card__tab--${opt.id}`,
          activeView === opt.id && 'hcc-card__tab--active',
        ]"
        @click="activeView = opt.id"
      >
        {{ opt.label }}
      </button>
    </div>
  </header>

  <div v-if="stateVariant" class="hcc-card__state">
    <div v-if="stateVariant === 'loading'" class="hcc-card__spinner" />
    <Thermometer v-else-if="stateVariant === 'no-entities'" class="w-8 h-8 opacity-25" />
    <Droplets v-else class="w-8 h-8 opacity-25" />
    <span v-if="stateVariant === 'loading'">{{ '加载中…' }}</span>
    <template v-else-if="stateVariant === 'no-entities'">
      <span class="hcc-card__state-title">{{ '未配置传感器' }}</span>
      <span class="hcc-card__state-hint">{{ '请在微件设置中添加温度/湿度实体' }}</span>
    </template>
    <span v-else class="hcc-card__state-title">{{ emptyTitle }}</span>
  </div>
</template>

<script setup lang="ts">
/** 家居气候图表外壳：标题栏 + 加载/空态。 */
/** HomeClimateChartChrome - 家居气候图表外壳组件渲染图表标题栏、视图切换标签与加载/无实体/无数据三种空态。 */
import { Thermometer, Droplets } from '@lucide/vue'
import type { PropType } from 'vue'
import type { HomeClimateChartStateVariant, HomeClimateChartView } from '@/kernel/registry/home-climate-chart-options'
import '@/styles/bundled/features/energy/climate/home-climate-chart/home-climate-chart.css'

defineProps({
  viewOptions: {
    type: Array as PropType<Array<{ id: HomeClimateChartView; label: string }>>,
    required: true,
  },
  stateVariant: {
    type: String as PropType<HomeClimateChartStateVariant | null>,
    default: null,
    validator: (v: HomeClimateChartStateVariant | null) =>
      v == null || ['loading', 'no-entities', 'no-data'].includes(v),
  },
  emptyTitle: { type: String, default: '' },
})

const activeView = defineModel<HomeClimateChartView>('activeView', {
  type: String as PropType<HomeClimateChartView>,
  required: true,
})
</script>
