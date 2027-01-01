<script setup lang="ts">
/** 展示页视图（`/`、`/display/:projectId`、`/homeos/:name`）。 */
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  onMounted,
  ref,
  watch,
} from 'vue'
import { useRoute } from 'vue-router'
import { isDynamicImportFailure, reloadOnceForStaleChunk, STALE_CHUNK_HINT } from '@/core/base/lazy-component'
import { createBootController } from '@/studio/platform/boot-controller'
import '@/studio/shared/styles/theme.css'

const route = useRoute()

/** 独立整屏路由（不在 MainLayout 内）需要在这里挂全局锁屏屏保；`dashboard` 由 MainLayout 统一挂载。 */
const Screensaver = defineAsyncComponent(() => import('@/modules/dashboard/components/screensaver/Screensaver.vue'))
const showStandaloneScreensaver = computed(() => route.name === 'display' || route.name === 'homeos')

/** 本视图负责的路由；keep-alive 失活后 `useRoute()` 会变成别的页，不能跟着改 DOM。 */
const DISPLAY_ROUTE_NAMES = new Set(['dashboard', 'display', 'homeos'])

function isDisplayRouteName(name: unknown): boolean {
  return DISPLAY_ROUTE_NAMES.has(String(name ?? ''))
}

/** 引导键：仅在本视图仍匹配展示路由时跟随路径；失活期间冻结。 */
const frozenBootKey = ref(route.fullPath)
watch(
  () => ({ name: route.name, fullPath: route.fullPath }),
  ({ name, fullPath }) => {
    if (isDisplayRouteName(name)) frozenBootKey.value = fullPath
  },
  { immediate: true },
)
const bootKey = computed(() => frozenBootKey.value)

/** splash 仍由本模板渲染时为 true。本仓库 Vue 构建不导出 `flushSync`，因此只靠 v-if 卸 vnode，命令式侧禁止再 `.remove()`。 */
const splashPresent = ref(true)

/** display-boot 派发 `hb-display-splash-detach` 时调用：只改状态，由 v-if 卸 DOM。 */
function detachSplashFromVue() {
  splashPresent.value = false
}

interface DisplayModules {
  bootDisplayBoot: () => void
  teardownDisplayBoot: () => void
  bootDisplayStartup: () => void
  teardownDisplayStartup: () => void
  bootDisplay: () => void
  teardownDisplay: () => void
  bootAppleInstallGuide: () => void
  teardownAppleInstallGuide: () => void
}

let modules: DisplayModules | null = null
let isUnmounted = false
/** keep-alive 失活：禁止异步引导在后台写回已冻结的 DOM 契约。 */
let isInactive = false
/** keep-alive 首次进入会先 `onMounted` 再 `onActivated`；用此标记避免双重引导。独立整屏路由不在 keep-alive 内，只有 `onMounted`。 */
let bootedInActiveCycle = false

async function ensureModules(): Promise<DisplayModules> {
  if (modules) return modules
  // 四个子模块各自独立懒加载：写 `@/studio/display/index` 四次会解析成同一个模块（功能等价），但丢掉了「这里在拉哪四件东西」的信息；直接指到子模块后，chunk 边界也按职责分开。
  try {
    const [bootModule, startupModule, displayModule, guideModule] = await Promise.all([
      import('@/studio/display/boot'),
      import('@/studio/display/startup'),
      import('@/studio/display/display'),
      import('@/studio/display/apple-install-guide'),
    ])
    modules = {
      bootDisplayBoot: bootModule.bootDisplayBoot,
      teardownDisplayBoot: bootModule.teardownDisplayBoot,
      bootDisplayStartup: startupModule.bootDisplayStartup,
      teardownDisplayStartup: startupModule.teardownDisplayStartup,
      bootDisplay: displayModule.bootDisplay,
      teardownDisplay: displayModule.teardownDisplay,
      bootAppleInstallGuide: guideModule.bootAppleInstallGuide,
      teardownAppleInstallGuide: guideModule.teardownAppleInstallGuide,
    }
    return modules
  } catch (error) {
    // 失败不缓存半成品：下一次重试仍会重新拉取全部子模块。
    modules = null
    throw error
  }
}

/** 让出一次「到绘制完成」的机会：先等一帧（浏览器完成 layout / paint），再用 setTimeout(0) 把控制权交回事件循环。 */
function yieldToPaint(): Promise<void> {
  return new Promise<void>((resolve) => {
    if (typeof requestAnimationFrame !== 'function') {
      setTimeout(resolve, 0)
      return
    }
    requestAnimationFrame(() => setTimeout(resolve, 0))
  })
}

/** 引导失败提示；为空表示正常。 */
const bootError = ref('')

/** 引导顺序即依赖顺序：splash 契约 → 预取 → 展示页 → 安装引导（读 `display-booting` 类）。
 * 串行 teardown / epoch / 失活后丢弃迟到引导由共享控制器统一处理。 */
const bootController = createBootController({
  name: 'display-view',
  canRun: () => !isUnmounted && !isInactive && isDisplayRouteName(route.name),
  boot: async (ctx) => {
    bootError.value = ''
    const loaded = await ensureModules()
    if (!ctx.isCurrent()) return
    // 模块一旦加载成功就登记全部阶段的回收：后续任一步失败 / 失活都按原顺序释放。
    ctx.registerTeardown(() => {
      loaded.teardownAppleInstallGuide()
      loaded.teardownDisplay()
      loaded.teardownDisplayStartup()
      loaded.teardownDisplayBoot()
    })
    loaded.bootDisplayBoot()
    loaded.bootDisplayStartup()
    // splash / 外壳先上屏，再开始重量级的 3D 引导：把一条数秒的长任务拆成两段。
    await yieldToPaint()
    if (!ctx.isCurrent()) return
    loaded.bootDisplay()
    loaded.bootAppleInstallGuide()
  },
  onError: (error) => {
    if (isDynamicImportFailure(error) && reloadOnceForStaleChunk(error)) return
    window.HomeOSLog?.error?.(error, { phase: 'display-view-boot' })
    // 回滚已引导的阶段由控制器在 onError 之后自动执行；splash 仍作为错误提示的宿主保留。
    bootError.value = isDynamicImportFailure(error) ? STALE_CHUNK_HINT : '仪表盘加载失败，请检查网络后重试。'
  },
})

function startDisplay(): void {
  void bootController.mount()
}

function retryDisplayBoot(): void {
  if (isUnmounted || isInactive || !isDisplayRouteName(route.name)) return
  bootError.value = ''
  splashPresent.value = true
  stopDisplay()
  startDisplay()
}

function stopDisplay(): void {
  // 作废所有在途代次：拆掉运行时之后，任何还挂在 await 上的引导都不得继续往下走。
  void bootController.unmount()
}

onMounted(() => {
  isInactive = false
  bootedInActiveCycle = true
  window.addEventListener('hb-display-splash-detach', detachSplashFromVue)
  startDisplay()
})

onActivated(() => {
  // 与 onMounted 同一次进入：跳过，避免 boot×2。
  if (bootedInActiveCycle) return
  isInactive = false
  bootedInActiveCycle = true
  if (!isDisplayRouteName(route.name)) return
  // 从其它 Tab 回到总览：运行时已在 deactivated 里拆掉，需重新引导。
  splashPresent.value = true
  startDisplay()
})

onDeactivated(() => {
  isInactive = true
  bootedInActiveCycle = false
  stopDisplay()
})

onBeforeUnmount(() => {
  isUnmounted = true
  isInactive = true
  bootedInActiveCycle = false
  window.removeEventListener('hb-display-splash-detach', detachSplashFromVue)
  stopDisplay()
})

watch(bootKey, async () => {
  if (isUnmounted || isInactive || !isDisplayRouteName(route.name)) return
  stopDisplay()
  // 路径变化：重新挂上 splash 节点，再等 DOM 契约就绪后引导。
  splashPresent.value = true
  await nextTick()
  if (isUnmounted || isInactive || !isDisplayRouteName(route.name)) return
  startDisplay()
})
</script>

<template>
  <div class="display-chrome-host">
<main id="display-shell" :key="bootKey" tabindex="-1">
        <p id="display-connection-status" role="status" aria-live="polite" hidden></p>
        <div id="display-root" tabindex="-1"></div>
    </main>
    <section
      v-if="splashPresent"
      id="display-splash"
      :key="`${bootKey}-splash`"
      aria-label="正在打开仪表盘"
      tabindex="-1"
    >
        <div class="display-splash-halo" aria-hidden="true"></div>
        <div class="display-splash-identity">
            <svg class="display-splash-logo" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 168 168" role="img"
                aria-label="HomeOS">
                <title>HomeOS</title>
                <!-- 渐变与裁剪路径全在 defs 里定义，正文靠 fill="url(#id)" 引用；这些 id 属于页面全局命名空间（都以 stmk 前缀避让），改名会同时打断所有引用点。 -->
                <defs>
                    <linearGradient id="stmkHouse" x1="12" y1="92" x2="90" y2="10" gradientUnits="userSpaceOnUse">
                        <stop offset="0%" stop-color="var(--wk-bg)" />
                        <stop offset="24%" stop-color="var(--wk-surface-3)" />
                        <stop offset="52%" stop-color="var(--wk-muted)" />
                        <stop offset="78%" stop-color="var(--wk-accent-deep)" />
                        <stop offset="100%" stop-color="var(--wk-accent-text)" />
                    </linearGradient>
                    <linearGradient id="stmkLife" x1="10" y1="48" x2="50" y2="48" gradientUnits="userSpaceOnUse">
                        <stop offset="0%" stop-color="var(--wk-success)" stop-opacity="0.78" />
                        <stop offset="100%" stop-color="var(--wk-success)" stop-opacity="0" />
                    </linearGradient>
                    <linearGradient id="stmkVoice" x1="90" y1="48" x2="50" y2="48" gradientUnits="userSpaceOnUse">
                        <stop offset="0%" stop-color="var(--wk-info-text)" stop-opacity="0.76" />
                        <stop offset="100%" stop-color="var(--wk-info-text)" stop-opacity="0" />
                    </linearGradient>
                    <linearGradient id="stmkRoof" x1="50" y1="8" x2="50" y2="44" gradientUnits="userSpaceOnUse">
                        <stop offset="0%" stop-color="var(--wk-accent-text)" stop-opacity="0.5" />
                        <stop offset="100%" stop-color="var(--wk-accent-bright)" stop-opacity="0" />
                    </linearGradient>
                    <radialGradient id="stmkWarm" cx="50" cy="70" r="34" gradientUnits="userSpaceOnUse">
                        <stop offset="0%" stop-color="var(--wk-accent)" stop-opacity="0.38" />
                        <stop offset="50%" stop-color="var(--wk-accent)" stop-opacity="0.12" />
                        <stop offset="100%" stop-color="var(--wk-accent)" stop-opacity="0" />
                    </radialGradient>
                    <linearGradient id="stmkScreen" x1="50" y1="48" x2="50" y2="92" gradientUnits="userSpaceOnUse">
                        <stop offset="0%" stop-color="var(--wk-bg)" />
                        <stop offset="100%" stop-color="var(--wk-bg-deep)" />
                    </linearGradient>
                    <radialGradient id="stmkScreenGlow" cx="50%" cy="38%" r="75%">
                        <stop offset="0%" stop-color="var(--wk-accent-bright)" stop-opacity="0.2" />
                        <stop offset="55%" stop-color="var(--wk-accent)" stop-opacity="0.08" />
                        <stop offset="100%" stop-color="var(--wk-accent-bright)" stop-opacity="0" />
                    </radialGradient>
                    <radialGradient id="stmkHubGlow" cx="50%" cy="50%" r="50%">
                        <stop offset="0%" stop-color="var(--wk-accent-text)" stop-opacity="0.95" />
                        <stop offset="40%" stop-color="var(--wk-accent)" stop-opacity="0.42" />
                        <stop offset="100%" stop-color="var(--wk-accent)" stop-opacity="0" />
                    </radialGradient>
                    <clipPath id="stmkHouseClip">
                        <path d="M50 7.8 C51.8 7.8 53.4 8.6 54.6 10.1 L91.6 39.6 C93.2 41 92.3 43.6 90.1 43.6 H82.2 V82.4 C82.2 90.2 75.8 96.4 68 96.4 H32 C24.2 96.4 17.8 90.2 17.8 82.4 V43.6 H9.9 C7.7 43.6 6.8 41 8.4 39.6 L45.4 10.1 C46.6 8.6 48.2 7.8 50 7.8 Z" />
                    </clipPath>
                </defs>

                <g transform="scale(1.68)">
                    <path fill="url(#stmkHouse)"
                        d="M50 7.8 C51.8 7.8 53.4 8.6 54.6 10.1 L91.6 39.6 C93.2 41 92.3 43.6 90.1 43.6 H82.2 V82.4 C82.2 90.2 75.8 96.4 68 96.4 H32 C24.2 96.4 17.8 90.2 17.8 82.4 V43.6 H9.9 C7.7 43.6 6.8 41 8.4 39.6 L45.4 10.1 C46.6 8.6 48.2 7.8 50 7.8 Z" />
                    <g clip-path="url(#stmkHouseClip)">
                        <rect x="8" y="8" width="42" height="90" fill="url(#stmkLife)" />
                        <rect x="50" y="8" width="42" height="90" fill="url(#stmkVoice)" />
                        <path d="M50 8 L92 43 L8 43 Z" fill="url(#stmkRoof)" />
                        <ellipse cx="50" cy="72" rx="30" ry="24" fill="url(#stmkWarm)" />
                    </g>

                    <!-- 山墙信号：三道弧 + 源点（stmk-wifi-a/b/c 由 display-boot.css 做递增延迟的闪烁） -->
                    <g fill="none" stroke="var(--wk-accent-text)" stroke-linecap="round" stroke-linejoin="round">
                        <path class="stmk-wifi-a" d="M46.4 38.4 Q50 35 53.6 38.4" stroke-width="2.2" />
                        <path class="stmk-wifi-b" d="M43.4 33.6 Q50 27 56.6 33.6" stroke-width="2.1" />
                        <path class="stmk-wifi-c" d="M39.4 28.4 Q50 19.8 60.6 28.4" stroke-width="2" />
                    </g>
                    <circle cx="50" cy="41.6" r="1.7" fill="var(--wk-accent-text)" />

                    <!-- 屏内示意：四向连线代表四类被控设备，配色与上方渐变一一对应 -->
                    <rect x="28.5" y="49.5" width="43" height="39.2" rx="7.2" fill="url(#stmkScreen)" />
                    <rect x="28.5" y="49.5" width="43" height="39.2" rx="7.2" fill="url(#stmkScreenGlow)" />

                    <g stroke-width="1.85" stroke-linecap="round">
                        <line x1="50" y1="69" x2="50" y2="56.8" stroke="var(--wk-accent-bright)" />
                        <line x1="50" y1="69" x2="63" y2="69" stroke="var(--wk-info-text)" />
                        <line x1="50" y1="69" x2="50" y2="81.2" stroke="var(--wk-accent)" />
                        <line x1="50" y1="69" x2="37" y2="69" stroke="var(--wk-success)" />
                    </g>
                    <circle cx="50" cy="56.8" r="3" fill="var(--wk-accent-bright)" />
                    <circle cx="63" cy="69" r="3" fill="var(--wk-info-text)" />
                    <circle cx="50" cy="81.2" r="3" fill="var(--wk-accent)" />
                    <circle cx="37" cy="69" r="3" fill="var(--wk-success)" />

                    <!-- 中枢光晕：stmk-hub 由 display-boot.css 做 3.4 秒呼吸动画，外面那圈柔光是叠加的径向渐变，不是滤镜，性能开销更低。 -->
                    <circle class="stmk-hub" cx="50" cy="69" r="8.4" fill="url(#stmkHubGlow)" />
                    <circle cx="50" cy="69" r="3.3" fill="var(--wk-ink)" />
                </g>
            </svg>
            <div class="display-splash-wordmark">HOMEOS</div>
            <p id="display-splash-message" role="status" aria-live="polite">正在连接你的家…</p>
            <div id="display-splash-actions" hidden> <button id="display-splash-retry" type="button">重新加载</button>
                <button id="display-splash-enter" type="button" hidden>先进入仪表盘</button> </div>
            <div
                v-if="bootError"
                class="display-boot-error"
                role="alert"
                style="margin-top: 16px; display: flex; flex-direction: column; align-items: center; gap: 12px;"
            >
                <p style="margin: 0;">{{ bootError }}</p>
                <button type="button" class="display-boot-retry" @click="retryDisplayBoot">重试</button>
            </div>
        </div>
        <div class="display-splash-footer" aria-hidden="true">让家，触手可及</div>
    </section>
    <Screensaver v-if="showStandaloneScreensaver" />
  </div>
</template>
