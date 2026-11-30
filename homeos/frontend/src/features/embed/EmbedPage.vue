<!--
  EmbedPage.vue / features/embed
  嵌入式页面：把外部系统（MoviePilot 或自建页面）经 iframe 嵌进 HomeOS。
  两条路由共用本页：`/embed/movie-pilot`（功能码 module.media 门禁）与 `/embed/:id`。
  状态机：加载中 → iframe / 加载失败（可重试）/ 未配置地址（引导去设置页）。
  位置：本文件是页面本体；`views/EmbedView.vue` 只是 7 行薄壳适配器。
-->
<template>
  <div
    class="embed-page"
  >
    <Transition name="embed-load">
      <div v-if="loading && iframeSrc && !loadError" class="embed-loading">
        <div class="embed-loading__orb">
          <div class="embed-loading__ring embed-loading__ring--a" />
          <div class="embed-loading__ring embed-loading__ring--b" />
          <Globe class="embed-loading__icon w-7 h-7" />
        </div>
        <h2 class="embed-loading__title">{{ `正在连接 ${embedTitle}` }}</h2>
        <p class="embed-loading__host">{{ displayHost }}</p>
      </div>
    </Transition>

    <div v-if="loadError" class="embed-state">
      <div class="embed-state__card">
        <div class="embed-state__icon embed-state__icon--warn">
          <AlertTriangle class="w-6 h-6" />
        </div>
        <h2 class="embed-state__title">{{ '页面加载失败' }}</h2>
        <p class="embed-state__desc">
          {{
            embedBlockReason ||
            `无法加载 ${embedTitle}。请检查 URL、目标服务是否在线，以及是否允许 iframe 嵌入。`
          }}
        </p>
        <p v-if="embedUrl" class="embed-state__url">{{ embedUrl }}</p>
        <div class="embed-state__actions">
          <button v-if="!embedBlockReason" type="button" class="embed-btn" @click="retryLoad">
            {{ '重试' }}
          </button>
          <RouterLink :to="SETTINGS_ROUTES.embeds()" class="embed-btn embed-btn--primary">
            {{ '检查内嵌配置' }}
          </RouterLink>
        </div>
      </div>
    </div>

    <!--
      安全边界：`allow-same-origin` 必须**去掉**。

      这个 iframe 的 src 是 HomeOS 同源的反代路径（`/api/v1/embed-proxy/*`）。
      ``allow-scripts`` + ``allow-same-origin`` 同时存在时，浏览器规范允许被嵌入的
      第三方页面**自行摘掉 sandbox** 并访问 `window.parent` —— 等于把一个不受信任的
      局域网站点提升成 HomeOS 管理员权限的脚本：可读整个 UI、带会话调任何写接口、
      读非 HttpOnly 的 csrf_token 后自补 CSRF 头。去掉 `allow-same-origin` 后页面
      落在独立 opaque origin，`parent.document` 与 `document.cookie` 都不再可及。

      代价：内嵌站失去自己的 localStorage / Cookie。服务端还会在 embed-proxy 的
      HTML 响应上加 `CSP: sandbox ...`，即使旧缓存的前端仍带着这个属性也照样隔离。
    -->
    <iframe
      v-else-if="iframeSrc && !embedBlockReason"
      :key="iframeKey"
      :src="iframeSrc"
      :class="['embed-frame', loading && 'embed-frame--loading']"
      :title="embedTitle"
      sandbox="allow-scripts allow-forms allow-popups allow-downloads allow-modals"
      referrerpolicy="unsafe-url"
      @load="onLoad"
    />

    <div v-else class="embed-state">
      <div class="embed-state__card">
        <div class="embed-state__icon embed-state__icon--muted">
          <MonitorPlay class="w-6 h-6" />
        </div>
        <h2 class="embed-state__title">{{ '未配置页面地址' }}</h2>
        <p class="embed-state__desc">
          {{
            routeEmbedId() === 'movie-pilot'
              ? '尚未填写 MoviePilot 地址。请在「设置 → 内嵌网页」配置 MoviePilot URL 后保存。'
              : `「${embedTitle}」尚未填写内嵌 URL，请先在设置中配置。`
          }}
        </p>
        <div class="embed-state__actions">
          <RouterLink :to="SETTINGS_ROUTES.embeds()" class="embed-btn embed-btn--primary">
            {{ '前往内嵌网页设置' }}
          </RouterLink>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup>
/**
 * 嵌入页面视图模型
 * 将外部页面（如 MoviePilot 或其他自建系统）通过 iframe 嵌入到 HomeOS 中。
 * 加域理由见目录报告：`packages/shared/src/embed` 是代理层回退，本页是前端 iframe 页，
 * 同属「嵌入」概念不同层，不构成同名双义。
 */
import { ref, computed, watch, onUnmounted, onDeactivated, onActivated } from 'vue'
import { useRoute, RouterLink } from 'vue-router'
import { AlertTriangle, MonitorPlay, Globe } from '@lucide/vue'
import { useLayoutStore } from '@/domain/layout/store/layout.store'
import {
  getEmbedBlockReason,
  isIframeChromeError,
  resolveEmbedIframeSrc,
  clearAllEmbedCtxCookies,
  setEmbedCtxCookie,
} from '@/kernel/layout'
import { resolveMoviePilotUrl } from '@/kernel/layout'
import { getEmbedOrigin } from '@/kernel/store-links'
import { SETTINGS_ROUTES } from '@/kernel/registry/settings-route'

const route = useRoute()
const layoutStore = useLayoutStore()

const loading = ref(true)
const loadError = ref(false)
const iframeKey = ref(0)
let loadTimer = null

function routeEmbedId() {
  if (route.name === 'embed-movie-pilot') return 'movie-pilot'
  const id = route.params.id
  return Array.isArray(id) ? String(id[0] || '') : String(id || '')
}

const embed = computed(() => {
  const id = routeEmbedId()
  return layoutStore.layoutConfig.customEmbeds?.find((t) => t.id === id)
})

const embedUrl = computed(() => {
  const id = routeEmbedId()
  if (id === 'movie-pilot') {
    return embed.value?.url || resolveMoviePilotUrl(layoutStore.layoutConfig)
  }
  return embed.value?.url || ''
})

const embedTitle = computed(() => {
  if (routeEmbedId() === 'movie-pilot' && !embed.value?.name) return 'MoviePilot'
  return embed.value?.name || '嵌入式页面'
})

// 第四参数是「内嵌独立源」：配置了 HOMEOS_EMBED_ORIGIN 时 iframe 指向该源，
// 与主应用不同源，第三方页面就既能保留自己的登录态、又拿不到 parent.document。
const iframeSrc = computed(() =>
  resolveEmbedIframeSrc(routeEmbedId(), embedUrl.value, window.location, getEmbedOrigin()),
)

const displayHost = computed(() => {
  try {
    const u = new URL(embedUrl.value)
    return `${u.hostname}${u.port ? `:${u.port}` : ''}`
  } catch {
    return embedUrl.value || '—'
  }
})

const embedBlockReason = computed(() => getEmbedBlockReason(embedUrl.value))

function syncLoadState() {
  loadError.value = false
  if (embedBlockReason.value) {
    loading.value = false
    loadError.value = true
    clearLoadTimer()
    return
  }
  if (!iframeSrc.value) {
    loading.value = false
    clearLoadTimer()
    return
  }
  loading.value = true
  startLoadTimeout()
}

function clearLoadTimer() {
  if (loadTimer) {
    clearTimeout(loadTimer)
    loadTimer = null
  }
}

function startLoadTimeout() {
  clearLoadTimer()
  loadTimer = setTimeout(() => {
    if (loading.value) {
      loading.value = false
      loadError.value = true
    }
  }, 20000)
}

watch(iframeSrc, syncLoadState, { immediate: true })

function onLoad(ev) {
  clearLoadTimer()
  if (isIframeChromeError(ev?.target)) {
    loading.value = false
    loadError.value = true
    return
  }
  setTimeout(() => {
    loading.value = false
    loadError.value = false
  }, 280)
}

function retryLoad() {
  if (embedBlockReason.value) return
  loading.value = true
  loadError.value = false
  iframeKey.value++
  startLoadTimeout()
}

function enterEmbedPage() {
  clearAllEmbedCtxCookies()
  setEmbedCtxCookie(routeEmbedId())
}

function leaveEmbedPage() {
  clearLoadTimer()
  clearAllEmbedCtxCookies()
}

onActivated(enterEmbedPage)
onDeactivated(leaveEmbedPage)
onUnmounted(leaveEmbedPage)
</script>

<style scoped src="./embed-page.css"></style>
