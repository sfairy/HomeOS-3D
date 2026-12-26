<template>
  <div class="hcc-card__body">
    <div class="hcc-card__plot" :class="{ 'hcc-card__plot--combined': activeView === 'all' }">
      <div v-if="activeView === 'all'" class="hcc-card__axis-tags">
        <span class="hcc-card__axis-tag hcc-card__axis-tag--temp">{{ `温度 ${temperatureUnit}` }}</span>
        <span class="hcc-card__axis-tag hcc-card__axis-tag--hum">{{ '湿度 %' }}</span>
      </div>
      <div :ref="setChartRef" class="hcc-card__chart" />
    </div>
  </div>
</template>

<script setup lang="ts">
/** 家居气候图表主体：仅绘制曲线区。 */
/** ChartBody - 家居气候图表主体组件仅渲染曲线绘制区与双轴标签，图表实例由父级通过 setChartRef 注入。 */
import type { ComponentPublicInstance, PropType } from 'vue'
import '@/modules/energy/styles/climate-home-climate-chart-home-climate-chart.css'

defineProps({
  activeView: { type: String, required: true },
  /** 温度轴单位标签：跟随已绑定温度传感器的 unit_of_measurement（°C / °F / K） */
  temperatureUnit: { type: String, default: '°C' },
  setChartRef: {
    type: Function as PropType<(el: Element | ComponentPublicInstance | null) => void>,
    required: true,
  },
})
</script>
