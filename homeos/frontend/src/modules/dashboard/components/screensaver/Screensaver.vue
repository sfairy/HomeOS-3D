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
        tabindex="0"
        aria-label="屏幕保护，按任意键退出"
        @click="dismiss"
        @touchstart="dismiss"
        @keydown="dismiss"
      >
        <div class="ss-dim" aria-hidden="true" />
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
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
/** 屏保：支持时钟/天气两种模式、响应式缩放布局与点击/触摸唤醒。 */
import { useScreensaver } from '@/modules/dashboard/composables/screensaver/use-screensaver'
import ScreensaverBackground from '@/modules/dashboard/components/screensaver/Background.vue'
import ScreensaverBrand from '@/modules/dashboard/components/screensaver/Brand.vue'
import ScreensaverClockPanel from '@/modules/dashboard/components/screensaver/ClockPanel.vue'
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
  weatherIcon,
  weatherTemp,
  weatherDesc,
  weatherExtra,
  dismiss,
} = useScreensaver()
</script>
