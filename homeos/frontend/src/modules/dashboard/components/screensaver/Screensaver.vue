<template>
  <Teleport to="body">
    <Transition name="ss-overlay">
      <div
        v-if="visible"
        class="ss-overlay"
        :class="[
          'ss-mode--' + mode,
          layoutMetrics.layoutMode === 'scaled' ? 'ss-overlay--scaled' : 'ss-overlay--fluid',
          {
            'ss-overlay--instant': overlayClass.instant,
            'ss-overlay--instant-leave': overlayClass.instantLeave,
          },
        ]"
        :style="[ssStyle, overlayDimStyle]"
        ref="overlayEl"
        tabindex="0"
        role="dialog"
        aria-modal="true"
        :aria-label="overlayAriaLabel"
        @click.stop.prevent="dismiss"
        @pointerdown.stop.prevent="dismiss"
        @touchstart.stop.prevent="dismiss"
        @keydown.stop.prevent="dismiss"
      >
        <div class="ss-dim" aria-hidden="true" />
        <ScreensaverStyleFace
          v-if="usesStyleFace"
          :face-style="String(ssCfg.style)"
          :palette="String(ssCfg.palette)"
          :scene="String(ssCfg.scene)"
          :motion="ssCfg.motion !== false"
          :date="currentDate"
          :period="stylePeriod"
          :temperature="styleTemperature"
          :brand-title="siteTitle"
          :show-brand="Boolean(ssCfg.showBrand)"
          :aria-label="overlayAriaLabel"
        />
        <template v-else>
          <div
            class="ss-shell"
            :class="{ 'ss-shell--scaled': layoutMetrics.layoutMode === 'scaled' }"
            :style="shellStyle"
          >
            <ScreensaverBackground />

            <div class="ss-shell__content" :style="contentShellStyle">
              <ScreensaverBrand v-if="ssCfg.showBrand" :site-title="siteTitle" />

              <div class="ss-stage">
                <ScreensaverClockPanel
                  v-if="mode === 'clock'"
                  :ss-cfg="ssCfg"
                  :time-hour="timeHour"
                  :time-min="timeMin"
                  :time-sec="timeSec"
                  :date-week="dateWeek"
                  :date-m-d="dateMD"
                  :date-year="dateYear"
                  :lunar-full-line="lunarFullLine"
                />

                <ScreensaverWeatherPanel
                  v-else-if="mode === 'weather'"
                  :ss-cfg="ssCfg"
                  :weather-icon="weatherIcon"
                  :weather-temp="weatherTemp"
                  :weather-unit="weatherUnit"
                  :weather-desc="weatherDesc"
                  :weather-extra="weatherExtra"
                  :date-week="dateWeek"
                  :date-m-d="dateMD"
                  :time-hour="timeHour"
                  :time-min="timeMin"
                  :time-sec="timeSec"
                  :lunar-month-day-line="lunarMonthDayLine"
                />
              </div>
            </div>
          </div>
        </template>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
/** 屏保：支持时钟/天气两种模式、响应式缩放布局与点击/触摸唤醒。 */
import { computed, nextTick, ref, watch } from 'vue'
import { useScreensaver } from '@/modules/dashboard/composables/screensaver/use-screensaver'
import ScreensaverBackground from '@/modules/dashboard/components/screensaver/Background.vue'
import ScreensaverBrand from '@/modules/dashboard/components/screensaver/Brand.vue'
import ScreensaverClockPanel from '@/modules/dashboard/components/screensaver/ClockPanel.vue'
import ScreensaverStyleFace from '@/modules/dashboard/components/screensaver/StyleFace.vue'
import ScreensaverWeatherPanel from '@/modules/dashboard/components/screensaver/WeatherPanel.vue'
// 屏保后台 idle 样式（html[data-screensaver-idle] 暂停被遮挡层动画），随组件按需加载
import '@/modules/dashboard/styles/screensaver-screensaver.css'
import '@/core/styles/ui-screensaver-idle.css'

const {
  visible,
  mode,
  ssCfg,
  overlayClass,
  overlayDimStyle,
  layoutMetrics,
  ssStyle,
  shellStyle,
  contentShellStyle,
  siteTitle,
  timeHour,
  timeMin,
  timeSec,
  dateWeek,
  dateMD,
  dateYear,
  lunarFullLine,
  lunarMonthDayLine,
  stylePeriod,
  weatherIcon,
  weatherTemp,
  weatherUnit,
  weatherDesc,
  weatherExtra,
  currentDate,
  dismiss,
} = useScreensaver()

const STYLE_FACES = new Set(['simple', 'silk', 'flip', 'arrival'])
// 样式选择独立于模式：样式屏保始终走样式渲染器，不会因 random / weather 回落经典天气面板。
const usesStyleFace = computed(() =>
  STYLE_FACES.has(
    String(ssCfg.value.style || 'classic')
      .trim()
      .toLowerCase(),
  ),
)
const styleTemperature = computed(() => {
  const temp = String(weatherTemp.value ?? '')
  return temp === '--' || temp === '' ? null : `${temp}${weatherUnit.value}`
})
const overlayAriaLabel = computed(() => {
  const time = `${timeHour.value}:${timeMin.value}`
  return `屏幕保护，当前时间 ${time}，点击或按任意键退出`
})

const overlayEl = ref<HTMLElement | null>(null)
watch(
  visible,
  (on) => {
    if (!on) return
    // 进入全屏屏保后把焦点收进覆盖层，避免残留焦点触发背后界面的快捷键。
    void nextTick(() => overlayEl.value?.focus({ preventScroll: true }))
  },
  { immediate: true },
)
</script>
