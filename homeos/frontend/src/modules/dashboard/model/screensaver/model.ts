import { computed, onMounted, onUnmounted, ref, type ComputedRef, type Ref, watch } from 'vue'
import {
  formatLunarFullLine,
  formatLunarMonthDayLine,
  formatZonedDate,
  getZonedParts,
  getZonedWallDate,
  solarToLunar,
} from '@/core/format/text'
import { domainIndexToArray } from '@/modules/entities/model/derived'
import { weatherStateLabel } from '@/modules/weather/model/labels'
import {
  collectSensorEntityIds,
  computeFeelsLike,
  normalizeWindSpeedMs,
  numOr,
  readAqiNumber,
} from '@/modules/weather/model/metrics'
import { SS_DEFAULTS, WEATHER_ICON_EMOJI } from './defaults'
import type { useEntitiesStore } from '@/modules/entities/model/store/entities.store.ts'
import type { useLayoutStore } from '@/modules/layout/layout.store.ts'
import {
  configEpoch,
  getConfigSection,
  loadFrontendConfig,
  onConfigChange,
} from '@/core/config/frontend-config.store.ts'
import { computeScreensaverLayout, readViewportBox } from '@/core/ui/use-scaling'
import { resolveDesignMetrics } from '@/modules/layout'
import { setScreensaverVisible } from '@/core/ui/screensaver-background-idle'
import { useRouter } from 'vue-router'
import { schedulePoll } from '@/core/base/poll-scheduler'
import { useWakeWord } from '@/modules/voice/index'
import { useTtsSpeak } from '@/modules/voice/composables/use-tts-speak'
import { executeVoiceCommand } from '@/core/http/index'
import { getClientDeviceId } from '@/modules/system/model/client/system'
import {
  resolveChargerSwitchWakeEntityIdForDevice,
  shouldDismissScreensaverOnChargerSwitch,
} from '@homeos/shared/config'
import type { useEarthquakeStore } from '@/modules/earthquake/model/earthquake.store.ts'

// ===== clock-weather.ts =====
/**
 * @file screensaver-clock-weather.internals.ts
 * @module frontend/src/composables/ui
 */

type EntitiesStore = ReturnType<typeof useEntitiesStore>
type LayoutStore = ReturnType<typeof useLayoutStore>

/** 屏保时钟 / 日期 / 农历派生 */
export function createScreensaverClockState(layoutStore: LayoutStore, currentTime: Ref<Date>) {
  const siteTitle = computed(() => layoutStore.layoutConfig.siteTitle || 'HomeOS')
  const zonedClock = computed(() =>
    getZonedParts(currentTime.value, { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }),
  )
  const timeHour = computed(() => zonedClock.value.hour)
  const timeMin = computed(() => zonedClock.value.minute)
  const timeSec = computed(() => zonedClock.value.second)

  const lowFreqClock = ref(new Date())
  const LOW_FREQ_REFRESH_MS = 60_000
  let lastLowFreqAt = 0
  watch(currentTime, (t) => {
    const now = t.getTime()
    const dayChanged = getZonedWallDate(t) !== getZonedWallDate(lowFreqClock.value)
    if (dayChanged || now - lastLowFreqAt >= LOW_FREQ_REFRESH_MS) {
      lowFreqClock.value = t
      lastLowFreqAt = now
    }
  })

  const dateWeek = computed(() => formatZonedDate(lowFreqClock.value, 'zh-CN', { weekday: 'long' }))
  const dateMD = computed(() => formatZonedDate(lowFreqClock.value, 'zh-CN', { month: 'long', day: 'numeric' }))
  const dateYear = computed(() => formatZonedDate(lowFreqClock.value, 'zh-CN', { year: 'numeric' }))
  const lunarRaw = computed(() => solarToLunar(getZonedWallDate(lowFreqClock.value)))
  const lunarFullLine = computed(() => formatLunarFullLine(lunarRaw.value))
  const lunarMonthDayLine = computed(() => formatLunarMonthDayLine(lunarRaw.value))

  return {
    siteTitle,
    timeHour,
    timeMin,
    timeSec,
    dateWeek,
    dateMD,
    dateYear,
    lunarFullLine,
    lunarMonthDayLine,
  }
}

/** 屏保昼夜时段：优先取日夜文档配置 / sun.sun 状态，回退应用时区 07:00–19:00。 */
const DAY_NIGHT_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/

function resolveScreensaverDayPeriod(
  config: unknown,
  sunState: string | null | undefined,
  clock: string,
): 'day' | 'night' | null {
  if (!config || typeof config !== 'object') return null
  const source = config as Record<string, unknown>
  if (source.schemaVersion !== 1 || source.enabled !== true) return null
  if ((source.mode ?? 'sun') === 'sun') {
    if (sunState === 'above_horizon') return 'day'
    if (sunState === 'below_horizon') return 'night'
  }
  const dayStart = String(source.dayStart || '')
  const nightStart = String(source.nightStart || '')
  const valid = DAY_NIGHT_TIME.test(dayStart) && DAY_NIGHT_TIME.test(nightStart) && dayStart !== nightStart
  const start = valid ? dayStart : '07:00'
  const end = valid ? nightStart : '19:00'
  return (start < end ? clock >= start && clock < end : clock >= start || clock < end) ? 'day' : 'night'
}

export function createScreensaverDayPeriod(
  layoutStore: LayoutStore,
  entitiesStore: EntitiesStore,
  currentTime: Ref<Date>,
) {
  return computed(() => {
    void configEpoch.value
    void entitiesStore.derivedEpoch
    const doc = layoutStore.layoutConfig as unknown as { dayNight?: unknown }
    const sunState = entitiesStore.entities['sun.sun']?.state ?? null
    const zoned = getZonedParts(currentTime.value, { hour12: false, hour: '2-digit', minute: '2-digit' })
    const clock = `${zoned.hour || '00'}:${zoned.minute || '00'}`
    const configured = resolveScreensaverDayPeriod(doc?.dayNight, sunState, clock)
    if (configured) return configured
    return clock >= '07:00' && clock < '19:00' ? 'day' : 'night'
  })
}

/** 屏保天气实体与展示派生 */
export function createScreensaverWeatherState(entitiesStore: EntitiesStore, layoutStore: LayoutStore) {
  const weatherCandidates = computed(() => {
    void configEpoch.value
    void entitiesStore.derivedEpoch
    void entitiesStore.getDomainEpoch('weather')
    const ids: string[] = []
    const configured = String(layoutStore.layoutConfig.haConfig?.weatherEntityId || '').trim()
    if (configured) ids.push(configured)
    const external = (getConfigSection('external') || {}) as { weatherFallbackEntityId?: string }
    const fallback = String(external.weatherFallbackEntityId || '').trim()
    if (fallback && !ids.includes(fallback)) ids.push(fallback)
    const weatherIds = domainIndexToArray(entitiesStore.domainEntityIndex.get('weather'))
    for (const id of weatherIds) {
      if (id && !ids.includes(id)) ids.push(id)
    }
    return ids
  })

  const weatherEntity = computed(() => {
    const candidates = weatherCandidates.value
    let firstExisting: (typeof entitiesStore.entities)[string] | null = null
    for (const id of candidates) {
      const ent = entitiesStore.entities[id]
      if (!ent) continue
      if (isUsableWeatherEntity(ent)) return ent
      if (!firstExisting) firstExisting = ent
    }
    return firstExisting
  })

  const weatherEid = computed(() => weatherEntity.value?.entity_id || weatherCandidates.value[0] || '')
  const weatherAvailable = computed(() => isUsableWeatherEntity(weatherEntity.value))

  const weatherTemp = computed(() => {
    if (!weatherAvailable.value) return '--'
    const t = weatherEntity.value?.attributes?.temperature as number | undefined
    return t != null && Number.isFinite(Number(t)) ? Math.round(Number(t)) : '--'
  })
  const weatherUnit = computed(() => {
    const raw = String(weatherEntity.value?.attributes?.temperature_unit || '').trim()
    if (!raw) return '°'
    if (raw.startsWith('°')) return raw
    if (/^[cf]$/i.test(raw)) return `°${raw.toUpperCase()}`
    return raw
  })
  const weatherDesc = computed(() => {
    if (!weatherAvailable.value) return '--'
    const s = String(weatherEntity.value?.state ?? '').trim()
    return s ? weatherStateLabel(s) : '--'
  })

  const weatherExtra = computed(() => {
    if (!weatherAvailable.value) return null
    const attrs = weatherEntity.value?.attributes as Record<string, unknown> | undefined
    if (!attrs) return null
    return buildWeatherExtraItems(entitiesStore, attrs, weatherEid.value)
  })

  const weatherIcon = computed(() => {
    if (!weatherAvailable.value) return '🌤'
    const s = (weatherEntity.value?.state || '').toLowerCase()
    const exact = (WEATHER_ICON_EMOJI as Record<string, string>)[s]
    if (exact) return exact
    if (s.includes('sunny') || s.includes('clear')) return '☀️'
    if (s.includes('partly')) return '⛅'
    if (s.includes('cloud')) return '☁️'
    if (s.includes('rain') || s.includes('drizzle')) return '🌧'
    if (s.includes('storm') || s.includes('thunder')) return '⛈'
    if (s.includes('snow')) return '🌨'
    if (s.includes('hail')) return '🧊'
    if (s.includes('fog') || s.includes('mist') || s.includes('haze')) return '🌫'
    if (s.includes('wind')) return '💨'
    return '🌤'
  })

  return {
    weatherEntity,
    weatherEid,
    weatherAvailable,
    weatherTemp,
    weatherUnit,
    weatherDesc,
    weatherExtra,
    weatherIcon,
  }
}

function isUsableWeatherEntity(entity: { state?: unknown } | null | undefined): boolean {
  if (!entity) return false
  const state = String(entity.state ?? '')
    .trim()
    .toLowerCase()
  return state !== '' && state !== 'unavailable' && state !== 'unknown'
}

function buildWeatherExtraItems(entitiesStore: EntitiesStore, attrs: Record<string, unknown>, weatherEid: string) {
  const items: { icon: string; val: string }[] = []
  if (attrs.humidity != null) items.push({ icon: '💧', val: String(attrs.humidity) + '%' })
  const tRaw = numOr(attrs.temperature, NaN)
  const feelsRaw = attrs.feels_like ?? attrs.apparent_temperature
  if (!Number.isNaN(tRaw)) {
    let fl: number
    if (feelsRaw != null && !Number.isNaN(Number(feelsRaw))) {
      fl = Number(feelsRaw)
    } else {
      fl = computeFeelsLike(
        tRaw,
        numOr(attrs.humidity, 50),
        normalizeWindSpeedMs(numOr(attrs.wind_speed, NaN), attrs.wind_speed_unit as string),
      )
    }
    if (Number.isFinite(fl)) items.push({ icon: '🌡️', val: Math.round(fl) + '°' })
  }
  if (attrs.wind_speed != null) {
    const unit = (attrs.wind_speed_unit as string) || 'km/h'
    items.push({ icon: '🌬', val: Math.round(Number(attrs.wind_speed)) + unit })
  }
  if (attrs.pressure != null) items.push({ icon: '📊', val: Math.round(Number(attrs.pressure)) + 'hPa' })
  void entitiesStore.getDomainEpoch('sensor')
  const aqi = readAqiNumber(
    (id) => entitiesStore.getEntity(id),
    weatherEid,
    () =>
      collectSensorEntityIds({
        sensorIndexIds: entitiesStore.sensorIndex.get('sensor'),
        domainSensorIds: entitiesStore.domainEntityIndex.get('sensor'),
      }),
  )
  if (aqi != null) items.push({ icon: '😷', val: `AQI ${aqi}` })
  return items.length ? items : null
}

// ===== layout.ts =====
/**
 * @file screensaver-layout.internals.ts
 * @module frontend/src/composables/ui
 */

/** 屏保视口 / 配置 tick 与 CSS 布局样式 */
export function createScreensaverLayoutState(layoutStore: LayoutStore) {
  const cfgTick = ref(0)
  const scalingTick = ref(0)
  /** 屏保与主壳共用同一视口基准（安全区内容盒），避免异形屏上锁屏比主界面多出一圈 */
  const initialBox = readViewportBox()
  const viewportW = ref(
    initialBox ? Math.round(initialBox.width) : typeof window !== 'undefined' ? window.innerWidth : 1366,
  )
  const viewportH = ref(
    initialBox ? Math.round(initialBox.height) : typeof window !== 'undefined' ? window.innerHeight : 1024,
  )
  const burnInOffset = ref({ x: 0, y: 0 })

  const ssCfg = computed(() => {
    cfgTick.value
    scalingTick.value
    return { ...SS_DEFAULTS, ...getConfigSection('screensaver') }
  })

  const layoutMetrics = computed(() => {
    scalingTick.value
    // 设计基准统一走 resolveDesignMetrics：与主壳 / 设置页预览同一条 fallback 链，
    // 避免「锁屏按 1366 算、主壳按配置算」导致两套画布尺寸对不齐。
    // 同样传视口，让锁屏在超宽屏上与主壳选到同一个基准（否则锁屏时钟比例会跳）。
    const metrics = resolveDesignMetrics({
      pageMaxWidth: layoutStore.layoutConfig.pageMaxWidth,
      ui: getConfigSection('ui'),
      viewport: { width: viewportW.value, height: viewportH.value },
    })
    return computeScreensaverLayout(viewportW.value, viewportH.value, metrics.width, metrics.height)
  })

  const ssStyle = createSsStyle(ssCfg, layoutMetrics, viewportW, viewportH, burnInOffset)
  const { overlayClass, overlayDimStyle, shellStyle, contentShellStyle } = createOverlayShellStyles(
    ssCfg,
    layoutMetrics,
  )

  let resizeRaf: number | null = null
  function onViewportResize() {
    if (resizeRaf) return
    resizeRaf = requestAnimationFrame(() => {
      const box = readViewportBox()
      viewportW.value = Math.round(box?.width ?? window.innerWidth)
      viewportH.value = Math.round(box?.height ?? window.innerHeight)
      resizeRaf = null
    })
  }
  function onScalingChange() {
    scalingTick.value++
  }
  function bumpCfgTick() {
    cfgTick.value++
  }

  return {
    cfgTick,
    scalingTick,
    viewportW,
    viewportH,
    burnInOffset,
    ssCfg,
    layoutMetrics,
    ssStyle,
    overlayClass,
    overlayDimStyle,
    shellStyle,
    contentShellStyle,
    onViewportResize,
    onScalingChange,
    bumpCfgTick,
  }
}

function createOverlayShellStyles(
  ssCfg: Ref<Record<string, unknown>>,
  layoutMetrics: Ref<{
    layoutMode?: string
    shellW?: number
    shellH?: number
    shellScale?: number
    canvasW: number
    canvasH: number
    designW: number
    designH: number
  }>,
) {
  const overlayClass = computed(() => {
    const c = ssCfg.value
    return {
      instant: c.instantEnter !== false,
      instantLeave: c.instantLeave !== false,
    }
  })
  const overlayDimStyle = computed(() => {
    // 亮度调暗在首帧立即生效，不等待背景空闲（此前等 2 个 rAF 会造成进入瞬间闪亮）。
    const b = Number(ssCfg.value.brightness)
    if (Number.isFinite(b) && b > 0 && b < 1) {
      return { '--ss-dim-opacity': String(Math.min(1, Math.max(0, 1 - b))) }
    }
    return { '--ss-dim-opacity': '0' }
  })
  const shellStyle = computed(() => {
    const L = layoutMetrics.value
    if (L.layoutMode === 'scaled') {
      return {
        width: `${L.shellW}px`,
        height: `${L.shellH}px`,
        transform: `scale(${L.shellScale})`,
        transformOrigin: 'center center',
      }
    }
    return {
      width: `${L.canvasW}px`,
      height: `${L.canvasH}px`,
    }
  })
  const contentShellStyle = computed(() => {
    const L = layoutMetrics.value
    if (L.layoutMode === 'scaled') {
      // 内容盒必须等于画布盒（canvasW × canvasH），而不是设计基准：
      // 画布两个方向都按视口铺满后，竖屏/宽屏下的画布比设计稿更长或更宽，
      // 若内容盒仍按 designW × designH，锁屏只会占据画布中间一条，
      // 上下（或左右）留空 —— 就是「锁屏没随设备自适应」。
      return {
        width: `${L.canvasW}px`,
        height: `${L.canvasH}px`,
      }
    }
    return {
      width: '100%',
      height: '100%',
    }
  })
  return { overlayClass, overlayDimStyle, shellStyle, contentShellStyle }
}

function createSsStyle(
  ssCfg: Ref<Record<string, unknown>>,
  layoutMetrics: Ref<{ canvasW: number; canvasH: number; designW: number; designH: number; fit?: number }>,
  viewportW: Ref<number>,
  viewportH: Ref<number>,
  burnInOffset: Ref<{ x: number; y: number }>,
) {
  return computed(() => {
    const c = ssCfg.value
    const L = layoutMetrics.value
    const vw = viewportW.value
    const vh = viewportH.value
    const vmin = Math.min(vw, vh)
    const canvasW = L.canvasW
    const canvasH = L.canvasH
    const userScale = Number(c.scale) || 1
    const brandTop = ((Number(c.brandTopVh) || 5) / 100) * canvasH
    const contentShift = ((Number(c.contentShiftVh) || 0) / 100) * canvasH
    return {
      '--ss-scale': userScale,
      '--ss-fit': String(L.fit ?? 1),
      '--ss-design-w': `${L.designW}px`,
      '--ss-design-h': `${L.designH}px`,
      '--ss-canvas-w': `${canvasW}px`,
      '--ss-canvas-h': `${canvasH}px`,
      '--ss-vw': `${vw}px`,
      '--ss-vh': `${vh}px`,
      '--ss-vmin': `${vmin}px`,
      '--ss-time-pct': Number(c.timeSizeVw) || 24,
      '--ss-sep-pct': Number(c.sepSizeVw) || 17,
      '--ss-sec-pct': Number(c.secSizeVw) || 7,
      '--ss-meta-pct': Number(c.metaSizeVw) || 3,
      '--ss-sub-meta-pct': Number(c.subMetaSizeVw) || 2,
      '--ss-brand-px': `${Number(c.brandSizePx) || 26}px`,
      '--ss-wx-temp-pct': Number(c.weatherTempSizeVw) || 22,
      '--ss-wx-icon-pct': Number(c.weatherIconSizeVw) || 10,
      '--ss-wx-stats-px': `${Number(c.weatherStatsSizePx) || 15}px`,
      '--ss-brand-top': `${brandTop}px`,
      '--ss-content-shift': `${contentShift}px`,
      '--ss-burnin-x': `${burnInOffset.value.x}px`,
      '--ss-burnin-y': `${burnInOffset.value.y}px`,
    }
  })
}

// ===== lifecycle.ts =====
/**
 * @file screensaver-lifecycle.internals.ts
 * @module frontend/src/composables/ui
 */

type EarthquakeStore = ReturnType<typeof useEarthquakeStore>

type SsCfg = ComputedRef<Record<string, unknown>>

/** 防烧屏漂移 */
export function createScreensaverBurnIn(burnInOffset: Ref<{ x: number; y: number }>) {
  let burnInCancel: (() => void) | null = null
  function tickBurnIn() {
    const t = Date.now() / 60000
    burnInOffset.value = {
      x: Math.round(Math.sin(t) * 10 + Math.sin(t * 0.37) * 4),
      y: Math.round(Math.cos(t * 0.8) * 8 + Math.cos(t * 0.21) * 4),
    }
  }
  function startBurnInDrift() {
    if (burnInCancel) return
    tickBurnIn()
    burnInCancel = schedulePoll('screensaver:burnin-drift', tickBurnIn, 30_000)
  }
  function stopBurnInDrift() {
    if (burnInCancel) {
      burnInCancel()
      burnInCancel = null
    }
    burnInOffset.value = { x: 0, y: 0 }
  }
  return { startBurnInDrift, stopBurnInDrift }
}

export function createScreensaverWakeLock(visible: Ref<boolean>) {
  let wakeLock: WakeLockSentinel | null = null
  let wakeLockWanted = false

  function isKioskOrFullscreen() {
    if (typeof document === 'undefined') return false
    if (document.fullscreenElement) return true
    try {
      return document.documentElement?.getAttribute('data-kiosk') === 'true'
    } catch {
      return false
    }
  }

  async function requestWakeLock() {
    if (typeof navigator === 'undefined' || !('wakeLock' in navigator)) return
    if (document.visibilityState !== 'visible') return
    if (visible.value) return
    wakeLockWanted = true
    try {
      if (wakeLock) return
      wakeLock = await navigator.wakeLock.request('screen')
      wakeLock.addEventListener('release', () => {
        wakeLock = null
        if (wakeLockWanted && document.visibilityState === 'visible' && !visible.value) {
          void requestWakeLock()
        }
      })
    } catch {
      wakeLock = null
    }
  }

  async function releaseWakeLock() {
    wakeLockWanted = false
    const lock = wakeLock
    wakeLock = null
    if (!lock) return
    try {
      await lock.release()
    } catch {
      /* 忽略 */
    }
  }

  function syncWakeLock() {
    const pageVisible = typeof document !== 'undefined' && document.visibilityState === 'visible'
    if (!visible.value && (pageVisible || isKioskOrFullscreen())) {
      if (pageVisible) void requestWakeLock()
    } else {
      void releaseWakeLock()
    }
  }

  function onVisibilityForWakeLock() {
    syncWakeLock()
  }

  return { syncWakeLock, onVisibilityForWakeLock, releaseWakeLock }
}

function ssPowerCfg() {
  type ScreensaverCompat = { screensaverEnabled?: boolean; screensaverIdleMs?: number }
  const ss = (getConfigSection('screensaver') || {}) as ScreensaverCompat
  const ui = (getConfigSection('ui') || {}) as ScreensaverCompat
  return {
    enabled: ss.screensaverEnabled ?? ui.screensaverEnabled ?? true,
    idleMs: Number(ss.screensaverIdleMs ?? ui.screensaverIdleMs ?? 120000) || 120000,
  }
}

/** 天气定时刷新 */
function createWeatherRefresh(weatherEid: ComputedRef<string>, entitiesStore: EntitiesStore) {
  const WEATHER_REFRESH_MS = 30 * 60 * 1000
  let weatherRefreshCancel: (() => void) | null = null
  function refreshScreensaverWeather() {
    const eid = weatherEid.value
    if (!eid) return
    entitiesStore.fetchForecasts(eid, 'daily').catch(() => {
      /* 刷新失败保持旧数据 */
    })
  }
  function startWeatherRefresh() {
    if (weatherRefreshCancel) return
    refreshScreensaverWeather()
    weatherRefreshCancel = schedulePoll('screensaver:weather-refresh', refreshScreensaverWeather, WEATHER_REFRESH_MS)
  }
  function stopWeatherRefresh() {
    if (weatherRefreshCancel) {
      weatherRefreshCancel()
      weatherRefreshCancel = null
    }
  }
  return { startWeatherRefresh, stopWeatherRefresh }
}

function pickScreensaverMode(ssCfg: SsCfg, weatherAvailable: boolean) {
  const c = ssCfg.value
  // 样式屏保只有时钟模式；不能退化成经典样式代码路径，也不能落到天气面板。
  const style = String(c.style || 'classic')
    .trim()
    .toLowerCase()
  if (style !== 'classic') return 'clock'
  if (!c.enableWeatherMode || !weatherAvailable) return 'clock'
  const pref = String(c.defaultMode || 'random').toLowerCase()
  if (pref === 'clock') return 'clock'
  if (pref === 'weather') return 'weather'
  return Math.random() < 0.5 ? 'clock' : 'weather'
}

/** 空闲计时与显隐 */
export function createScreensaverIdleController(opts: {
  ssCfg: SsCfg
  earthquakeStore: EarthquakeStore
  startClockTimer: () => void
  stopClockTimer: () => void
  startBurnInDrift: () => void
  stopBurnInDrift: () => void
  syncWakeLock: () => void
  weatherEid: ComputedRef<string>
  weatherAvailable: ComputedRef<boolean>
  entitiesStore: EntitiesStore
}) {
  const {
    ssCfg,
    earthquakeStore,
    startClockTimer,
    stopClockTimer,
    startBurnInDrift,
    stopBurnInDrift,
    syncWakeLock,
    weatherEid,
    weatherAvailable,
    entitiesStore,
  } = opts

  const visible = ref(false)
  const mode = ref('clock')
  let idleTimer: ReturnType<typeof setTimeout> | null = null
  let activityThrottle: ReturnType<typeof setTimeout> | null = null
  let activityPending = false
  let lastTouchAt = 0
  const ACTIVITY_THROTTLE_MS = 500
  const IDLE_TIMEOUT = () => ssPowerCfg().idleMs
  const isScreensaverEnabled = () => ssPowerCfg().enabled !== false
  const isDocumentHidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'

  function armIdle() {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = null
    if (!isScreensaverEnabled() || isDocumentHidden()) return
    idleTimer = setTimeout(() => {
      idleTimer = null
      showScreensaver()
    }, IDLE_TIMEOUT())
  }
  const { startWeatherRefresh, stopWeatherRefresh } = createWeatherRefresh(weatherEid, entitiesStore)

  let ssWakeStart: (() => void) | null = null
  let ssWakeStop: (() => void) | null = null
  function bindWakeControls(start: () => void, stop: () => void) {
    ssWakeStart = start
    ssWakeStop = stop
  }
  function ssWakeEnabled() {
    const voice = getConfigSection('voice') || {}
    return visible.value && !!voice.wakeWordEnabled && voice.interactionMode === 'wake'
  }

  function showScreensaver() {
    if (earthquakeStore.showOverlay || isDocumentHidden()) return
    mode.value = pickScreensaverMode(ssCfg, weatherAvailable.value)
    startClockTimer()
    visible.value = true
    setScreensaverVisible(true)
    startBurnInDrift()
    startWeatherRefresh()
    syncWakeLock()
    if (ssWakeEnabled()) ssWakeStart?.()
  }

  function hideScreensaver() {
    setScreensaverVisible(false)
    ssWakeStop?.()
    stopWeatherRefresh()
    stopClockTimer()
    visible.value = false
    stopBurnInDrift()
    syncWakeLock()
  }

  function resetIdle() {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = null
    if (visible.value) hideScreensaver()
    armIdle()
  }

  function pauseIdle() {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = null
  }

  function resumeIdle() {
    if (!visible.value) armIdle()
  }

  function syncEnableFromConfig() {
    if (!isScreensaverEnabled()) {
      pauseIdle()
      if (visible.value) hideScreensaver()
      return
    }
    if (!visible.value) armIdle()
  }

  function onUserActivity(event?: Event) {
    const type = event?.type || ''
    // 触摸设备会同时派发 pointer / 合成 mouse 事件：忽略重复合成事件，避免重复刷新空闲计时。
    if (type === 'touchstart' || type === 'touchmove') {
      lastTouchAt = Date.now()
    }
    if (type.startsWith('pointer')) {
      const pointerType = (event as PointerEvent | undefined)?.pointerType
      if (pointerType === 'touch') return
    }
    if (type === 'mousemove' || type === 'pointermove') {
      const sourceCapabilities = (event as Event & { sourceCapabilities?: { firesTouchEvents?: boolean } })
        .sourceCapabilities
      if (sourceCapabilities?.firesTouchEvents || Date.now() - lastTouchAt < 800) return
    }
    const trailing = () => {
      if (activityPending) {
        activityPending = false
        resetIdle()
      }
    }
    if (activityThrottle) {
      activityPending = true
      return
    }
    activityThrottle = setTimeout(() => {
      activityThrottle = null
      trailing()
    }, ACTIVITY_THROTTLE_MS)
    resetIdle()
  }

  function dismiss() {
    hideScreensaver()
    resetIdle()
  }

  function clearIdleTimers() {
    if (idleTimer) clearTimeout(idleTimer)
    idleTimer = null
    if (activityThrottle) clearTimeout(activityThrottle)
    activityThrottle = null
  }

  // 样式 / 天气开关变化时，正在显示的天气模式立即回落时钟，避免样式屏保下露出经典天气面板。
  watch(
    () => [String(ssCfg.value.style || 'classic'), !!ssCfg.value.enableWeatherMode, weatherAvailable.value],
    () => {
      if (!visible.value) return
      const style = String(ssCfg.value.style || 'classic')
        .trim()
        .toLowerCase()
      if (!weatherAvailable.value || style !== 'classic' || !ssCfg.value.enableWeatherMode) {
        if (mode.value === 'weather') mode.value = 'clock'
      }
    },
  )

  return {
    visible,
    mode,
    showScreensaver,
    hideScreensaver,
    resetIdle,
    syncEnableFromConfig,
    pauseIdle,
    resumeIdle,
    onUserActivity,
    dismiss,
    ssWakeEnabled,
    bindWakeControls,
    stopWeatherRefresh,
    clearIdleTimers,
  }
}

/** 充电器开关订阅 */
function bindChargerSwitchWake(opts: { visible: Ref<boolean>; dismiss: () => void; entitiesStore: EntitiesStore }) {
  const { visible, dismiss, entitiesStore } = opts
  const wakeSwitchEntityId = computed(() => {
    void configEpoch.value
    return resolveChargerSwitchWakeEntityIdForDevice(getConfigSection('clientPowerWake'), getClientDeviceId())
  })

  let lastSwitchState: string | null = null
  let unsubWakeSwitch = () => {}
  /** 异步 ensureEntity 竞态令牌：卸载 / 切换实体后旧的 then 回调不得再挂监听 */
  let bindDisposed = false
  let bindRequestId = 0

  function snapshotWakeSwitchState() {
    const id = wakeSwitchEntityId.value
    if (!id) {
      lastSwitchState = null
      return
    }
    const cached = entitiesStore.entities[id]?.state
    if (cached != null && cached !== '') lastSwitchState = cached
  }

  function resubscribeWakeSwitch() {
    unsubWakeSwitch()
    const id = wakeSwitchEntityId.value
    if (!id) {
      unsubWakeSwitch = () => {}
      return
    }
    unsubWakeSwitch = entitiesStore.onStateChanged(
      (payload) => {
        const prev = lastSwitchState ?? payload.old_state?.state ?? null
        const next = payload.new_state?.state ?? null
        lastSwitchState = next
        if (
          !shouldDismissScreensaverOnChargerSwitch({
            screensaverVisible: visible.value,
            oldState: prev,
            newState: next,
          })
        ) {
          return
        }
        dismiss()
      },
      { entityIds: id },
    )
  }

  watch(
    wakeSwitchEntityId,
    (id) => {
      const requestId = ++bindRequestId
      unsubWakeSwitch()
      unsubWakeSwitch = () => {}
      lastSwitchState = null
      if (!id) return
      void entitiesStore.ensureEntity(id).then((ent) => {
        if (bindDisposed || requestId !== bindRequestId || wakeSwitchEntityId.value !== id) return
        lastSwitchState = ent?.state ?? entitiesStore.entities[id]?.state ?? null
        resubscribeWakeSwitch()
      })
    },
    { immediate: true },
  )

  watch(visible, (on) => {
    if (on) snapshotWakeSwitchState()
  })

  return {
    unsubWakeSwitch: () => {
      bindDisposed = true
      bindRequestId += 1
      unsubWakeSwitch()
      unsubWakeSwitch = () => {}
    },
  }
}

/** 充电器开关唤醒与屏保态唤醒词 */
export function createScreensaverWakeTriggers(opts: {
  visible: Ref<boolean>
  dismiss: () => void
  entitiesStore: EntitiesStore
  ssWakeEnabled: () => boolean
}) {
  const { visible, dismiss, entitiesStore, ssWakeEnabled } = opts
  const router = useRouter()
  const { speak } = useTtsSpeak()
  const { unsubWakeSwitch } = bindChargerSwitchWake({ visible, dismiss, entitiesStore })

  const ssWake = useWakeWord(
    async (cmd: string) => {
      dismiss()
      try {
        if (router.currentRoute.value.path !== '/') await router.push('/')
      } catch {
        /* 路由跳转失败忽略 */
      }
      try {
        window.dispatchEvent(new CustomEvent('homeos:voice-wake', { detail: { cmd } }))
      } catch {
        /* 事件派发失败忽略 */
      }
      try {
        const { data } = await executeVoiceCommand(cmd)
        const msg = data?.message
        if (msg && getConfigSection('voice')?.ttsEnabled !== false) await speak(msg)
      } catch {
        /* 语音命令执行失败忽略 */
      }
    },
    {
      enabled: ssWakeEnabled,
      onError: () => {
        /* 屏保态仅降噪重试；主 VoiceCommand 会展示可读错误 */
      },
    },
  )

  return { ssWake, unsubWakeSwitch }
}

/** 挂载 / 卸载副作用 */
export function bindScreensaverLifecycle(opts: {
  onViewportResize: () => void
  onScalingChange: () => void
  bumpCfgTick: () => void
  syncEnableFromConfig: () => void
  pauseIdle: () => void
  resumeIdle: () => void
  onUserActivity: (event?: Event) => void
  onVisibilityForWakeLock: () => void
  syncWakeLock: () => void
  resetIdle: () => void
  unsubWakeSwitch: () => void
  stopClockTimer: () => void
  stopBurnInDrift: () => void
  stopWeatherRefresh: () => void
  releaseWakeLock: () => Promise<void>
  visible: Ref<boolean>
  clearIdleTimers: () => void
  earthquakeStore: EarthquakeStore
  hideScreensaver: () => void
}) {
  let cfgUnsub: (() => void) | null = null
  const activityEvents: Array<[string, AddEventListenerOptions | undefined]> = [
    ['pointerdown', { passive: true }],
    ['pointermove', { passive: true }],
    ['wheel', { passive: true }],
    ['keydown', undefined],
    ['touchstart', { passive: true }],
    ['touchmove', { passive: true }],
    ['scroll', { passive: true, capture: true }],
  ]
  const onActivity = (event: Event) => opts.onUserActivity(event)
  const onVisibilityChange = () => {
    opts.onVisibilityForWakeLock()
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      opts.pauseIdle()
      if (opts.visible.value) opts.hideScreensaver()
    } else {
      opts.resumeIdle()
    }
  }

  onMounted(() => {
    opts.onViewportResize()
    window.addEventListener('resize', opts.onViewportResize, { passive: true })
    window.addEventListener('orientationchange', opts.onViewportResize, { passive: true })
    window.addEventListener('homeos-scaling-change', opts.onScalingChange)
    loadFrontendConfig().then(() => {
      opts.bumpCfgTick()
    })
    cfgUnsub = onConfigChange((sections) => {
      if (
        !sections ||
        sections.includes('screensaver') ||
        sections.includes('ui') ||
        sections.includes('clientPowerWake')
      ) {
        opts.bumpCfgTick()
      }
      if (!sections || sections.includes('screensaver') || sections.includes('ui')) {
        opts.syncEnableFromConfig()
      }
    })
    for (const [eventName, options] of activityEvents) {
      window.addEventListener(eventName, onActivity, options)
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    opts.syncWakeLock()
    opts.resetIdle()
  })

  watch(
    () => opts.earthquakeStore.showOverlay,
    (on) => {
      if (on) {
        if (opts.visible.value) opts.hideScreensaver()
        // 地震浮层期间不触发屏保；关闭后重新开始空闲计时。
        opts.pauseIdle()
      } else {
        opts.resetIdle()
      }
    },
  )

  onUnmounted(() => {
    cfgUnsub?.()
    opts.unsubWakeSwitch()
    opts.stopClockTimer()
    opts.stopBurnInDrift()
    opts.stopWeatherRefresh()
    void opts.releaseWakeLock()
    if (opts.visible.value) setScreensaverVisible(false)
    opts.clearIdleTimers()
    window.removeEventListener('resize', opts.onViewportResize)
    window.removeEventListener('orientationchange', opts.onViewportResize)
    window.removeEventListener('homeos-scaling-change', opts.onScalingChange)
    for (const [eventName, options] of activityEvents) {
      window.removeEventListener(eventName, onActivity, options)
    }
    document.removeEventListener('visibilitychange', onVisibilityChange)
  })
}
