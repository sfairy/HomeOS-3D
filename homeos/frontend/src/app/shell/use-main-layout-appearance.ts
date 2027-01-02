/** 主布局壳层：外观 / 背景与启动副作用（性能档位、开关灯背景、玻璃拟态、每日问候、派生路由同步等）。 */
import { computed, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useLayoutStore } from '@/modules/layout/layout.store.ts'
import { useDisplayLightBackdropState } from '@/modules/dashboard/model/shell/display-light-backdrop'
import { useDailyAdvisorGreeting } from '@/modules/voice/index'
import { useEntityWsSubscriptionSync } from '@/modules/entities/composables/entity'
import { useEarthquakeBootstrap } from '@/modules/earthquake/model/bootstrap'
import { setDerivedRoutePath } from '@/modules/entities/model/derived'
import { resolvePerfShellClass } from '@/core/perf/adaptive-perf'
import { applyGlassEffectDocument } from '@/core/ui/glass-effect'
import { useTeleportTargetGuard } from '@/core/ui/shell/use-teleport-target-guard'

/**
 * 主布局壳层外观 / 启动副作用域：性能档位、开关灯背景、玻璃拟态开关、
 * 每日顾问问候、派生路由同步、实体订阅同步与 teleport 容器防御。
 */
export function useMainLayoutAppearance() {
  const route = useRoute()
  const layoutStore = useLayoutStore()

  // 校验 teleport-target 容器是否被外部代码误清空，必要时重建（防御性 HA 集成处理）
  useTeleportTargetGuard()

  // 性能档位固定为华丽模式，附加到 app-shell 的 class 始终为 perf-high
  const perfShellClass = computed(() => resolvePerfShellClass())

  /** 开关灯背景图（复刻原 homeos `DashboardView` 的 `absolute inset-0` 背景层）：只在总览首页（`dashboard`）启用。不能用 `position: fixed`：那会铺满整个浏览器页面，在缩放留白处溢出到布局区域之外。 */
  const showLightBackdrop = computed(() => route.name === 'dashboard')
  const lightBackdrop = useDisplayLightBackdropState()
  const lightBackdropStyle = computed(() =>
    showLightBackdrop.value ? { backgroundImage: `url('${lightBackdrop.value.url}')` } : {},
  )

  // 实体 WebSocket 订阅同步：根据当前可见实体范围订阅 HA 实体状态推送
  useEntityWsSubscriptionSync()
  // 地震功能引导向导：首次使用或缺少地震传感器时弹出引导
  const { showSetupWizard } = useEarthquakeBootstrap()
  // 将当前路由同步给派生路由工具，供实体详情等派生页面回退使用
  watch(
    () => route.path,
    (path) => setDerivedRoutePath(path),
    { immediate: true },
  )
  // 逐路由 / 逐面板的宽度档位判断统一走 `useCanvasMetrics()`（见 use-main-layout-nav-menu.ts）；不要往 <html> 写 data-viewport-tier 之类的档位属性：全仓没有选择器消费它，等于每个 resize 白跑一次 DOM 写入。需要「按画布宽度分支」时：CSS 用 @container hos-canvas，JS 用 useCanvasMetrics()。

  // 每日顾问问候：必须等 isConfigLoaded，否则读到的是前端默认值（dailyAdvisorSpeak=false 永不触发）。
  const { maybeGreet: maybeDailyGreet } = useDailyAdvisorGreeting()
  watch(
    () => layoutStore.isConfigLoaded,
    (loaded) => loaded && maybeDailyGreet(),
    { immediate: true },
  )

  // 玻璃拟态开关随配置变化：性能档位固定为华丽模式，不再跟随性能模式降级
  watch(
    () => layoutStore.layoutConfig.glassEffect,
    () => applyGlassEffectDocument(layoutStore.layoutConfig.glassEffect),
    { immediate: true },
  )

  return {
    perfShellClass,
    showLightBackdrop,
    lightBackdropStyle,
    showSetupWizard,
  }
}
