<template>
  <div class="ss-panel ss-panel--weather">
    <div class="ss-wx-hero ss-fade-1">
      <div v-if="ssCfg.showWeatherIcon" class="ss-weather-glyph-wrap">
        <div class="ss-weather-glyph">{{ weatherIcon }}</div>
      </div>
      <div class="ss-wx-temp-line">
        <span class="ss-wx-temp">{{ weatherTemp }}</span>
        <span v-if="hasTemp" class="ss-wx-unit">{{ weatherUnit }}</span>
      </div>
      <p v-if="ssCfg.showWeatherDesc" class="ss-wx-desc">{{ weatherDesc }}</p>
    </div>

    <p v-if="ssCfg.showWeatherStats && weatherExtra" class="ss-wx-stats ss-fade-2">
      <template v-for="(info, i) in weatherExtra" :key="i">
        <span v-if="i > 0" class="ss-wx-stat-sep">·</span>
        <span class="ss-wx-stat">{{ info.icon }} {{ info.val }}</span>
      </template>
    </p>

    <div v-if="ssCfg.showWeatherMeta" class="ss-meta ss-meta--wx ss-fade-3">
      <p v-if="ssCfg.showGregorianDate" class="ss-date-primary">{{ dateWeek }} · {{ dateMD }}</p>
      <p class="ss-date-secondary">
        <template v-if="ssCfg.showSeconds">{{ timeHour }}:{{ timeMin }}:{{ timeSec }}</template>
        <template v-else>{{ timeHour }}:{{ timeMin }}</template>
        <span v-if="ssCfg.showLunar" class="ss-meta-gap">·</span>
        <template v-if="ssCfg.showLunar">{{ lunarMonthDayLine }}</template>
      </p>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, type PropType } from 'vue'
/** ScreensaverWeatherPanel - 屏保天气面板组件功能特性 */
const props = defineProps({
  /** 屏保配置对象（含 showWeatherIcon/showWeatherDesc/showWeatherMeta 等开关） */
  ssCfg: { type: Object, required: true },
  /** 天气图标（emoji 或字符） */
  weatherIcon: { type: String, required: true },
  /** 温度数值 */
  weatherTemp: { type: [String, Number], required: true },
  /** 温度单位（实体温度单位优先，缺省 °） */
  weatherUnit: { type: String, default: '°' },
  /** 天气描述文案 */
  weatherDesc: { type: String, required: true },
  /** 额外天气信息列表（每项含 icon/val） */
  weatherExtra: { type: [Array, null] as PropType<{ icon: string; val: string | number }[] | null>, default: null },
  /** 星期文案 */
  dateWeek: { type: String, required: true },
  /** 月-日文案 */
  dateMD: { type: String, required: true },
  /** 小时 */
  timeHour: { type: String, required: true },
  /** 分钟 */
  timeMin: { type: String, required: true },
  timeSec: { type: String, required: true },
  /** 农历月日单行文案 */
  lunarMonthDayLine: { type: String, required: true },
})
const hasTemp = computed(() => {
  const value = String(props.weatherTemp ?? '').trim()
  return value !== '' && value !== '--'
})
</script>
