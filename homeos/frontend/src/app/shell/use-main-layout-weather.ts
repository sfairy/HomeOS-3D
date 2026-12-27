/** 主布局天气导航与全屏切换 composable。 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { logger } from '@/core/base/logger'
import type { useChromeStore } from '@/core/state/chrome-store'
import type { useEntitiesStore } from '@/modules/entities/model/store/entities.store.ts'
import type { useLayoutStore } from '@/modules/layout/layout.store.ts'
import { weatherVisualKey } from '@/modules/weather/model/labels'
import { domainIndexToArray } from '@/modules/entities/model/derived'

/** 各天气主题的顶栏环境光配色（与用户强调色 --nav-* 分离，不再互相覆盖） */
const WEATHER_FRAME_COLORS: Record<string, { brand: string; glow: string; tint: string }> = {
  sunny: {
    brand: 'rgba(255,191,36,0.18)',
    glow: 'rgba(255,191,36,0.12)',
    tint: 'rgba(251,191,36,0.06)',
  },
  cloudy: {
    brand: 'rgba(148,163,184,0.20)',
    glow: 'rgba(148,163,184,0.14)',
    tint: 'rgba(148,163,184,0.07)',
  },
  rainy: {
    brand: 'rgba(56,189,248,0.20)',
    glow: 'rgba(56,189,248,0.14)',
    tint: 'rgba(56,189,248,0.07)',
  },
  snowy: {
    brand: 'rgba(255,255,255,0.22)',
    glow: 'rgba(255,255,255,0.15)',
    tint: 'var(--hos-line-3)',
  },
  lightning: {
    brand: 'rgba(168,85,247,0.24)',
    glow: 'rgba(168,85,247,0.18)',
    tint: 'rgba(168,85,247,0.09)',
  },
  fog: {
    brand: 'rgba(156,163,175,0.20)',
    glow: 'rgba(156,163,175,0.14)',
    tint: 'rgba(156,163,175,0.07)',
  },
  windy: {
    brand: 'rgba(34,211,238,0.18)',
    glow: 'rgba(34,211,238,0.12)',
    tint: 'rgba(34,211,238,0.06)',
  },
  night: {
    brand: 'rgba(129,140,248,0.22)',
    glow: 'rgba(129,140,248,0.15)',
    tint: 'rgba(129,140,248,0.08)',
  },
  drizzle: {
    brand: 'rgba(125,211,252,0.18)',
    glow: 'rgba(125,211,252,0.12)',
    tint: 'rgba(125,211,252,0.06)',
  },
  pouring: {
    brand: 'rgba(37,99,235,0.22)',
    glow: 'rgba(37,99,235,0.16)',
    tint: 'rgba(37,99,235,0.08)',
  },
  hail: {
    brand: 'rgba(186,230,253,0.22)',
    glow: 'rgba(186,230,253,0.15)',
    tint: 'rgba(186,230,253,0.07)',
  },
  sleet: {
    brand: 'rgba(165,180,210,0.22)',
    glow: 'rgba(165,180,210,0.14)',
    tint: 'rgba(165,180,210,0.07)',
  },
  haze: {
    brand: 'rgba(180,160,130,0.20)',
    glow: 'rgba(180,160,130,0.14)',
    tint: 'rgba(180,160,130,0.07)',
  },
  sandstorm: {
    brand: 'rgba(214,163,84,0.22)',
    glow: 'rgba(214,163,84,0.16)',
    tint: 'rgba(214,163,84,0.08)',
  },
  partlycloudy: {
    brand: 'rgba(148,163,184,0.18)',
    glow: 'rgba(148,163,184,0.12)',
    tint: 'rgba(148,163,184,0.06)',
  },
}

/**
 * 主布局天气导航 composable：驱动导航栏天气环境光配色，并提供全屏切换。
 *
 * @param options.layoutStore UI 状态 store（天气配置）
 * @param options.entitiesStore 实体 store（读取天气实体状态）
 * @returns 全屏切换、全屏状态与导航样式
 */
export function useMainLayoutWeatherNav(options: {
  layoutStore: ReturnType<typeof useLayoutStore>
  entitiesStore: ReturnType<typeof useEntitiesStore>
  chrome: Pick<ReturnType<typeof useChromeStore>, 'notify'>
}) {
  const { layoutStore, entitiesStore, chrome } = options

  /** 当前是否处于全屏（随 fullscreenchange 同步，用于图标/无障碍状态） */
  const isFullscreen = ref(typeof document !== 'undefined' && Boolean(document.fullscreenElement))

  function syncFullscreenState() {
    isFullscreen.value = Boolean(document.fullscreenElement)
  }

  onMounted(() => {
    syncFullscreenState()
    document.addEventListener('fullscreenchange', syncFullscreenState)
  })
  onUnmounted(() => {
    document.removeEventListener('fullscreenchange', syncFullscreenState)
  })

  /**
   * 切换浏览器全屏模式。
   * 已全屏则退出，未全屏则请求进入；不支持或失败时给出提示。
   */
  function toggleFullscreen() {
    const el = document.documentElement
    if (document.fullscreenElement) {
      const exit = document.exitFullscreen?.()
      if (exit) void exit.catch((err) => logger.debug('退出全屏失败', err))
      return
    }
    const request = el.requestFullscreen?.()
    if (!request) {
      chrome.notify('当前浏览器不支持全屏', 'warning')
      return
    }
    void request.catch((err) => {
      logger.debug('进入全屏失败', err)
      chrome.notify('进入全屏失败', 'warning')
    })
  }

  // 当前天气主题：从天气实体状态映射
  const weatherTheme = computed(() => {
    void entitiesStore.getDomainEpoch('weather')
    const weatherEid = layoutStore.layoutConfig.haConfig?.weatherEntityId
    let state = ''
    if (weatherEid) state = entitiesStore.getEntity(weatherEid)?.state || ''
    if (!state || state === 'unavailable' || state === 'unknown') {
      const weatherIds = domainIndexToArray(entitiesStore.domainEntityIndex.get('weather'))
      if (weatherIds.length) state = entitiesStore.getEntity(weatherIds[0])?.state || ''
    }
    const visual = weatherVisualKey(state || 'sunny')
    if (visual === 'clear-night') return 'night'
    return visual
  })

  // 天气环境光内联样式（消费端一律用 --weather-* 读取，保留 --nav-* 给用户主题色）
  const navFrameStyle = ref<Record<string, string>>({})
  watch(
    weatherTheme,
    (theme) => {
      const colors = WEATHER_FRAME_COLORS[theme] || WEATHER_FRAME_COLORS.sunny
      const next = {
        '--weather-brand': colors.brand,
        '--weather-glow': colors.glow,
        '--weather-tint': colors.tint,
      }
      const cur = navFrameStyle.value
      if (
        cur['--weather-brand'] === next['--weather-brand'] &&
        cur['--weather-glow'] === next['--weather-glow'] &&
        cur['--weather-tint'] === next['--weather-tint']
      ) {
        return
      }
      navFrameStyle.value = next
    },
    { immediate: true },
  )

  return {
    toggleFullscreen,
    isFullscreen,
    navFrameStyle,
  }
}
