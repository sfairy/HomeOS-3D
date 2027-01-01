/* 原 useScreensaver.ts 的实现 */
/** 管理屏保显隐、模式（clock/weather）与预览模式（管理端预览）。 */
import { useEntitiesStore } from '@/modules/entities/model/store/entities.store.ts'
import { useLayoutStore } from '@/modules/layout/layout.store.ts'
import { useEarthquakeStore } from '@/modules/earthquake/model/earthquake.store.ts'
import { usePerfClock } from '@/modules/layout/composables/use-perf-clock'
import { createScreensaverLayoutState } from '../../model/screensaver/model'
import {
  createScreensaverClockState,
  createScreensaverDayPeriod,
  createScreensaverWeatherState,
} from '../../model/screensaver/model'
import {
  createScreensaverBurnIn,
  createScreensaverWakeLock,
  createScreensaverIdleController,
  createScreensaverWakeTriggers,
  bindScreensaverLifecycle,
} from '../../model/screensaver/model'

/**
 * 屏保 composable：聚合屏保显隐、布局样式、时间/农历/天气派生与唤醒词。
 *
 * 调用场景：屏保组件初始化时调用，返回渲染所需的全部响应式状态与 dismiss 方法。
 *
 * @returns visible/mode/ssCfg 等屏保状态与样式计算属性，dismiss 关闭方法
 */
export function useScreensaver() {
  const entitiesStore = useEntitiesStore()
  const layoutStore = useLayoutStore()
  const earthquakeStore = useEarthquakeStore()

  const layout = createScreensaverLayoutState(layoutStore)
  const {
    now: currentTime,
    start: startClockTimer,
    stop: stopClockTimer,
  } = usePerfClock({
    autoStart: false,
    // 经典样式关闭秒显示、以及全部样式屏保（只显示时:分）：按分钟刷新即可。
    forceIntervalMs: () => {
      const cfg = layout.ssCfg.value
      const style = String(cfg.style || 'classic')
        .trim()
        .toLowerCase()
      if (style !== 'classic') return 60_000
      return Boolean(cfg.showSeconds) ? 1000 : 60_000
    },
  })

  const clock = createScreensaverClockState(layoutStore, currentTime)
  const dayPeriod = createScreensaverDayPeriod(layoutStore, entitiesStore, currentTime)
  const weather = createScreensaverWeatherState(entitiesStore, layoutStore)
  const burnIn = createScreensaverBurnIn(layout.burnInOffset)

  // visible must exist before wake-lock sync reads it
  const idle = createScreensaverIdleController({
    ssCfg: layout.ssCfg as never,
    earthquakeStore,
    startClockTimer,
    stopClockTimer,
    startBurnInDrift: burnIn.startBurnInDrift,
    stopBurnInDrift: burnIn.stopBurnInDrift,
    syncWakeLock: () => wakeLock.syncWakeLock(),
    weatherEid: weather.weatherEid,
    weatherAvailable: weather.weatherAvailable,
    entitiesStore,
  })
  const wakeLock = createScreensaverWakeLock(idle.visible)
  // rebind sync now that wakeLock exists (idle captured a stub via closure above)
  // Actually idle already calls syncWakeLock from opts — we passed () => wakeLock.syncWakeLock()
  // but wakeLock const is in TDZ when creating the arrow... In JS const wakeLock is not initialized
  // when the arrow is *created*, but the arrow only *calls* it later, after wakeLock init. OK.

  const wake = createScreensaverWakeTriggers({
    visible: idle.visible,
    dismiss: idle.dismiss,
    entitiesStore,
    ssWakeEnabled: idle.ssWakeEnabled,
  })
  idle.bindWakeControls(
    () => wake.ssWake.start(),
    () => wake.ssWake.stop(),
  )

  bindScreensaverLifecycle({
    onViewportResize: layout.onViewportResize,
    onScalingChange: layout.onScalingChange,
    bumpCfgTick: layout.bumpCfgTick,
    syncEnableFromConfig: idle.syncEnableFromConfig,
    pauseIdle: idle.pauseIdle,
    resumeIdle: idle.resumeIdle,
    onUserActivity: idle.onUserActivity,
    onVisibilityForWakeLock: wakeLock.onVisibilityForWakeLock,
    syncWakeLock: wakeLock.syncWakeLock,
    resetIdle: idle.resetIdle,
    unsubWakeSwitch: wake.unsubWakeSwitch,
    stopClockTimer,
    stopBurnInDrift: burnIn.stopBurnInDrift,
    stopWeatherRefresh: idle.stopWeatherRefresh,
    releaseWakeLock: wakeLock.releaseWakeLock,
    visible: idle.visible,
    clearIdleTimers: idle.clearIdleTimers,
    earthquakeStore,
    hideScreensaver: idle.hideScreensaver,
  })

  return {
    visible: idle.visible,
    mode: idle.mode,
    ssCfg: layout.ssCfg,
    overlayClass: layout.overlayClass,
    overlayDimStyle: layout.overlayDimStyle,
    layoutMetrics: layout.layoutMetrics,
    ssStyle: layout.ssStyle,
    shellStyle: layout.shellStyle,
    contentShellStyle: layout.contentShellStyle,
    siteTitle: clock.siteTitle,
    timeHour: clock.timeHour,
    timeMin: clock.timeMin,
    timeSec: clock.timeSec,
    dateWeek: clock.dateWeek,
    dateMD: clock.dateMD,
    dateYear: clock.dateYear,
    lunarFullLine: clock.lunarFullLine,
    lunarMonthDayLine: clock.lunarMonthDayLine,
    stylePeriod: dayPeriod,
    weatherIcon: weather.weatherIcon,
    weatherTemp: weather.weatherTemp,
    weatherUnit: weather.weatherUnit,
    weatherAvailable: weather.weatherAvailable,
    weatherDesc: weather.weatherDesc,
    weatherExtra: weather.weatherExtra,
    currentDate: currentTime,
    dismiss: idle.dismiss,
  }
}
