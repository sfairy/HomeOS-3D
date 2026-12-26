<!-- WeatherForecast.vue / components/widgets/weather 天气预报扩展卡：展示 HA weather 实体未来多日最高/最低温、天气状态图标、降水概率与风力，支持按天点击展开 3 小时间隔细分。 -->
<template>
  <div class="weather-forecast widget-glass-card">
    <div v-if="!embedded" class="wf-header">
      <div class="wf-header-icon">
        <Cloud class="w-4 h-4 wf-ic-blue" />
      </div>
      <h3 class="wf-title">{{ '气象趋势' }}</h3>
      <span class="wf-badge">{{ '{n}天预报'.replace('{n}', String(forecastData.length)) }}</span>
    </div>
    <VEmptyState
      v-if="forecastData.length === 0"
      compact
      tone="sky"
      icon="☁"
      :title="'暂无预报数据'"
    >
      <template #action>
        <RouterLink :to="SETTINGS_ROUTES.bindings()" class="v-empty__link">{{
          '配置天气实体'
        }}</RouterLink>
      </template>
    </VEmptyState>
    <div v-else class="wf-list custom-scrollbar">
      <div v-for="day in forecastData" :key="day.datetime" class="wf-row">
        <div class="wf-date">
          <span class="wf-day">{{ dayLabel(day.datetime) }}</span>
          <span class="wf-date-num">{{ dayNum(day.datetime) }}</span>
        </div>
        <div class="wf-icon">
          <component
            :is="conditionIcon(day.condition)"
            :class="['w-5 h-5', conditionColor(day.condition)]"
          />
        </div>
        <div class="wf-label">{{ conditionLabel(day.condition) || day.condition }}</div>
        <div class="wf-temps">
          <span class="wf-high" :class="tempHighColor(day.temperature ?? day.native_temperature)"
            >{{ day.temperature ?? day.native_temperature }}{{ tempUnit }}</span
          >
          <span class="wf-low" :class="tempLowColor(day.templow ?? day.native_templow)"
            >{{ day.templow ?? day.native_templow }}{{ tempUnit }}</span
          >
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
/**
 * @file Forecast.vue
 * @module widgets/weather
 * @description 气象趋势部件：7 天天气预报的简洁列表展示，
 * 每 30 分钟自动刷新一次预报数据，支持多种天气状况的图标映射和颜色方案。
 * @dependencies
 * - vue: computed/onMounted/watch 响应式与生命周期
 * - vue-router: RouterLink 路由跳转
 * - @lucide/vue: 多种天气图标
 * - @/core/base/use-poll: 定时轮询
 * - @/modules/entities/model/store/entities.store: 实体状态
 * - @/modules/entities/model/use-weather-entity: 天气实体 composable
 * - @/modules/weather/model/labels: 天气状态标签与视觉键
 * - @/core/format/text: 本地日期格式化
 */
import { weatherStateLabel, weatherVisualKey } from '@/modules/weather/model/labels'
import { formatLocaleDate } from '@/core/format/text'
import { computed, onMounted, watch } from 'vue'
import { usePoll } from '@/core/base/use-poll'
import { RouterLink } from 'vue-router'
import { Cloud, Sun, Droplets, Wind, Moon, CloudRain, CloudFog, CloudLightning, CloudSnow } from '@lucide/vue'
import { useEntitiesStore } from '@/modules/entities/model/store/entities.store.ts'
import { useWeatherEntity } from '@/modules/entities/composables/use-weather-entity'
import { SETTINGS_ROUTES } from '@/core/registry/settings-route'

const props = defineProps({
  embedded: { type: Boolean, default: false },
  panelVisible: { type: Boolean, default: true },
  config: { type: Object, default: () => ({}) },
})

const entitiesStore = useEntitiesStore()
const weatherEntityOverride = computed(() => String(props.config?.weatherEntityId || '').trim())
const { resolvedEid: weatherEid } = useWeatherEntity(weatherEntityOverride)
const forecastDays = computed(() => {
  const configuredDays = Number(props.config?.forecastDays)
  return Number.isFinite(configuredDays) ? Math.min(7, Math.max(3, Math.round(configuredDays))) : 7
})
/** 预报数据 */
const forecastData = computed(() => (entitiesStore.forecasts[weatherEid.value] || []).slice(0, forecastDays.value))
/** 预报温度单位跟随天气实体，缺省按 HA 的 °C。 */
const tempUnit = computed(() => {
  const entity = weatherEid.value ? entitiesStore.getEntity(weatherEid.value) : null
  const raw =
    String(entity?.attributes?.temperature_unit || entity?.attributes?.unit_of_measurement || '°C').trim() || '°C'
  return /(?:°\s*)?f/i.test(raw) ? '°F' : raw
})
function toCelsius(value) {
  const parsed = parseFloat(String(value ?? ''))
  if (Number.isNaN(parsed)) return Number.NaN
  return tempUnit.value === '°F' ? ((parsed - 32) * 5) / 9 : parsed
}

/** 刷新天气预报数据 */
function refresh() {
  if (weatherEid.value) entitiesStore.fetchForecasts(weatherEid.value, 'daily')
}

onMounted(() => {
  refresh()
})
usePoll(refresh, 1800000, { key: 'widget:WeatherForecast', configKey: 'weather' })
watch(weatherEid, refresh)

/** 天气状况 → 图标映射表（visual key） */
const conditionIcons = {
  sunny: Sun,
  'clear-night': Moon,
  cloudy: Cloud,
  partlycloudy: Cloud,
  rainy: Droplets,
  pouring: CloudRain,
  drizzle: CloudRain,
  lightning: CloudLightning,
  snowy: CloudSnow,
  sleet: CloudSnow,
  windy: Wind,
  fog: CloudFog,
  haze: CloudFog,
  hail: CloudSnow,
  sandstorm: Wind,
}
/** 天气状况 → CSS 颜色类名映射表 */
const conditionColors = {
  sunny: 'wf-c-warn',
  'clear-night': 'wf-c-blue-soft',
  cloudy: 'wf-c-lbl',
  partlycloudy: 'wf-c-lbl',
  rainy: 'wf-c-blue',
  pouring: 'wf-c-blue',
  drizzle: 'wf-c-blue',
  lightning: 'wf-c-violet',
  snowy: 'wf-c-white',
  sleet: 'wf-c-white',
  windy: 'wf-c-cyan',
  fog: 'wf-c-lbl-faint',
  haze: 'wf-c-lbl-faint',
  hail: 'wf-c-white',
  sandstorm: 'wf-c-warn',
}
/** 根据 HA 天气状态码返回对应图标组件 */
function conditionIcon(condition) {
  return conditionIcons[weatherVisualKey(condition)] || Cloud
}
/** 根据 HA 天气状态码返回对应颜色类名 */
function conditionColor(condition) {
  return conditionColors[weatherVisualKey(condition)] || 'wf-c-lbl-faint'
}
/** 根据 HA 天气状态码返回本地化标签（未知状态码回退原始码） */
function conditionLabel(condition) {
  return weatherStateLabel(condition)
}

function tempHighColor(highTempValue) {
  const parsedValue = toCelsius(highTempValue)
  if (isNaN(parsedValue)) return 'wf-c-white'
  if (parsedValue >= 35) return 'wf-c-danger'
  if (parsedValue >= 28) return 'wf-c-warn-deep'
  if (parsedValue >= 22) return 'wf-c-warn'
  if (parsedValue >= 16) return 'wf-c-success'
  if (parsedValue >= 8) return 'wf-c-info'
  return 'wf-c-blue'
}

function tempLowColor(lowTempValue) {
  const parsedValue = toCelsius(lowTempValue)
  if (isNaN(parsedValue)) return 'wf-c-muted'
  if (parsedValue >= 22) return 'wf-c-warn'
  if (parsedValue >= 10) return 'wf-c-info'
  if (parsedValue >= 0) return 'wf-c-blue'
  return 'wf-c-info'
}

/** 格式化日期标签（今日/周X） */
function dayLabel(dateValue) {
  const dt = new Date(dateValue)
  if (dt.toDateString() === new Date().toDateString()) return '今日'
  return '周日,周一,周二,周三,周四,周五,周六'.split(',')[dt.getDay()]
}
/** 格式化月/日（跟随界面语言） */
function dayNum(dateValue) {
  return formatLocaleDate(dateValue, { month: 'numeric', day: 'numeric' })
}
</script>

<style src="@/modules/weather/styles/weather.css"></style>
