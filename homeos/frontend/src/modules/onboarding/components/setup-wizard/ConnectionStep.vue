<!-- 初始化向导的第一步「连接」：展示连接状态，并可扫描局域网中的 Home Assistant。 -->
<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { AlertTriangle, CheckCircle2, ExternalLink, Loader2, Search } from '@lucide/vue'
import { RouterLink } from 'vue-router'
import { SETTINGS_ROUTES } from '@/core/registry/settings-route'
import { getApiErrorMessage } from '@/core/base/error-message'
import { logger } from '@/core/base/logger'
import {
  cancelHomeAssistantDiscovery,
  discoverHomeAssistant,
  fetchSetupDiscoverySubnets,
  testAndSyncHomeAssistant,
  type SetupDiscoveryInstance,
  type SetupDiscoverySubnet,
} from '@/modules/onboarding/api/setup-discovery'

type ScanState = 'idle' | 'scanning' | 'cancelling' | 'done' | 'cancelled' | 'error'

const props = defineProps({
  status: { type: Object, default: null },
  refreshStatus: { type: Function, default: null },
})

const subnets = ref<SetupDiscoverySubnet[]>([])
const bridgeWarning = ref('')
const selectedSubnet = ref('')
const scanState = ref<ScanState>('idle')
const scanMessage = ref('')
const instances = ref<SetupDiscoveryInstance[]>([])
const activeScanId = ref('')
const accessToken = ref('')
const syncingUrl = ref('')
const syncMessage = ref('')
const syncMessageOk = ref(true)

const scanning = computed(() => scanState.value === 'scanning' || scanState.value === 'cancelling')
const isCancelling = (): boolean => scanState.value === 'cancelling'

function makeScanId(): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`
  return `wizard-${random}`
}

function instanceBaseUrl(instance: SetupDiscoveryInstance): string {
  return `http://${instance.host}:${instance.port || 8123}`
}

function instanceTitle(instance: SetupDiscoveryInstance): string {
  return instance.locationName || `Home Assistant · ${instance.host}`
}

async function loadSubnets() {
  try {
    const { data } = await fetchSetupDiscoverySubnets()
    subnets.value = data?.subnets || []
    bridgeWarning.value = data?.bridgeWarning || ''
  } catch (err) {
    logger.warn('读取局域网网段失败', err)
  }
}

async function startScan() {
  if (scanning.value) return
  scanState.value = 'scanning'
  scanMessage.value = ''
  syncMessage.value = ''
  instances.value = []
  const scanId = makeScanId()
  activeScanId.value = scanId
  try {
    const { data } = await discoverHomeAssistant({
      subnet: selectedSubnet.value || undefined,
      scanId,
      force: true,
    })
    instances.value = Array.isArray(data?.instances) ? data.instances : []
    if (activeScanId.value !== scanId) return
    if (isCancelling()) {
      scanState.value = 'cancelled'
      scanMessage.value = '已取消扫描。'
      return
    }
    scanState.value = 'done'
    scanMessage.value = instances.value.length
      ? `发现 ${instances.value.length} 个 Home Assistant 实例。`
      : '未发现局域网中的 Home Assistant，请确认设备与中控处于同一网段，或使用手动配置。'
  } catch (err) {
    if (activeScanId.value !== scanId) return
    if (isCancelling()) {
      scanState.value = 'cancelled'
      scanMessage.value = '已取消扫描。'
      return
    }
    scanState.value = 'error'
    scanMessage.value = getApiErrorMessage(err, '扫描局域网失败')
    logger.warn('扫描局域网 HA 失败', err)
  } finally {
    if (activeScanId.value === scanId) activeScanId.value = ''
  }
}

async function cancelScan() {
  if (scanState.value !== 'scanning') return
  const scanId = activeScanId.value
  scanState.value = 'cancelling'
  scanMessage.value = '正在取消扫描…'
  try {
    if (scanId) await cancelHomeAssistantDiscovery(scanId)
  } catch (err) {
    logger.warn('取消局域网扫描失败', err)
    scanState.value = 'scanning'
    scanMessage.value = '取消扫描失败，请稍后重试。'
    return
  }
  if (!scanId) {
    scanState.value = 'cancelled'
    scanMessage.value = '已取消扫描。'
  }
}

async function syncInstance(instance: SetupDiscoveryInstance) {
  const baseUrl = instanceBaseUrl(instance)
  if (syncingUrl.value) return
  syncingUrl.value = baseUrl
  syncMessage.value = ''
  try {
    const { data } = await testAndSyncHomeAssistant({
      baseUrl,
      accessToken: accessToken.value.trim(),
      name: instanceTitle(instance),
    })
    if (data?.saved) {
      syncMessageOk.value = true
      syncMessage.value = `已连接并同步：${baseUrl}`
      if (props.refreshStatus) await props.refreshStatus()
    } else {
      syncMessageOk.value = false
      syncMessage.value = data?.message || '尚未保存连接，请填写访问令牌后重试。'
    }
  } catch (err) {
    syncMessageOk.value = false
    syncMessage.value = getApiErrorMessage(err, '测试并同步失败')
    logger.warn('测试并同步 HA 失败', err)
  } finally {
    syncingUrl.value = ''
  }
}

onMounted(() => {
  void loadSubnets()
})
</script>

<template>
  <div class="sw-step">
    <div class="sw-stat-grid">
      <div
        :class="['sw-stat-card', status?.ha?.connected ? 'sw-stat-card--ok' : 'sw-stat-card--warn']"
      >
        <span class="sw-stat-card__emoji">{{ status?.ha?.connected ? '✅' : '🔌' }}</span>
        <span class="sw-stat-card__label">{{ 'HA 状态' }}</span>
        <p
          :class="[
            'sw-stat-card__value',
            status?.ha?.connected ? 'sw-stat-card__value--ok' : 'sw-stat-card__value--warn',
          ]"
        >
          {{ status?.ha?.connected ? '已连接，很棒！' : '尚未连接' }}
        </p>
      </div>
      <div class="sw-stat-card sw-stat-card--neutral">
        <span class="sw-stat-card__emoji">📦</span>
        <span class="sw-stat-card__label">{{ '实体数量' }}</span>
        <p class="sw-stat-card__value">{{ status?.ha?.entityCount ?? '—' }}</p>
      </div>
    </div>

    <div v-if="!status?.ha?.connected" class="sw-discovery">
      <div class="sw-discovery__head">
        <div>
          <h3 class="sw-section__title">{{ '扫描局域网中的 Home Assistant' }}</h3>
          <p class="sw-section__hint">
            {{ '自动发现同一网段内的 Home Assistant，选择实例并填写访问令牌即可测试并同步。' }}
          </p>
        </div>
        <button type="button" class="sw-btn sw-btn--sky" :disabled="scanning" @click="startScan">
          <Loader2 v-if="scanning" class="wk-w-14 wk-h-14 wk-animate-spin" />
          <Search v-else class="wk-w-14 wk-h-14" />
          {{ scanning ? '扫描中…' : '扫描局域网' }}
        </button>
      </div>

      <label v-if="subnets.length" class="sw-discovery__subnet">
        <span>{{ '扫描网段' }}</span>
        <select v-model="selectedSubnet" class="sw-discovery__select" :disabled="scanning">
          <option value="">{{ '自动（本机私网网段）' }}</option>
          <option v-for="item in subnets" :key="item.subnet" :value="item.subnet">
            {{ `${item.subnet} · ${item.interface || item.address}` }}
          </option>
        </select>
      </label>

      <div v-if="bridgeWarning" class="sw-alert sw-alert--warn">
        <AlertTriangle class="wk-w-16 wk-h-16 wk-shrink-0 wk-mt-0.5" />
        <span>{{ bridgeWarning }}</span>
      </div>

      <div v-if="scanMessage" :class="['sw-discovery__status', scanState === 'error' && 'is-error']">
        <Loader2 v-if="scanning" class="wk-w-14 wk-h-14 wk-animate-spin" />
        <AlertTriangle v-else-if="scanState === 'error'" class="wk-w-14 wk-h-14" />
        <CheckCircle2 v-else-if="scanState === 'done' && instances.length" class="wk-w-14 wk-h-14" />
        <span>{{ scanMessage }}</span>
      </div>

      <div v-if="scanState === 'scanning'" class="sw-actions">
        <button type="button" class="sw-btn" @click="cancelScan">{{ '取消扫描' }}</button>
      </div>

      <div v-if="instances.length" class="sw-discovery__list">
        <label class="sw-discovery__token">
          <span>{{ '访问令牌（可选，填写后可直接保存连接）' }}</span>
          <input
            v-model="accessToken"
            type="password"
            class="sw-discovery__input"
            autocomplete="off"
            placeholder="Home Assistant 长期访问令牌"
          />
        </label>
        <article v-for="instance in instances" :key="instanceBaseUrl(instance)" class="sw-discovery__item">
          <div class="sw-discovery__item-copy">
            <strong>{{ instanceTitle(instance) }}</strong>
            <code>{{ instanceBaseUrl(instance) }}</code>
            <span class="sw-discovery__meta">
              {{ [instance.version ? `v${instance.version}` : '', instance.source || ''].filter(Boolean).join(' · ') || '局域网发现' }}
            </span>
          </div>
          <button
            type="button"
            class="sw-btn sw-btn--sky"
            :disabled="Boolean(syncingUrl)"
            @click="syncInstance(instance)"
          >
            <Loader2 v-if="syncingUrl === instanceBaseUrl(instance)" class="wk-w-14 wk-h-14 wk-animate-spin" />
            {{ syncingUrl === instanceBaseUrl(instance) ? '测试同步中…' : '测试并同步' }}
          </button>
        </article>
      </div>

      <p v-if="syncMessage" :class="['sw-discovery__sync', syncMessageOk ? 'is-ok' : 'is-error']">
        {{ syncMessage }}
      </p>
    </div>

    <div v-if="!status?.steps?.connection?.done" class="sw-alert sw-alert--warn">
      <AlertTriangle class="wk-w-16 wk-h-16 wk-shrink-0 wk-mt-0.5" />
      <span>{{
        status?.steps?.connection?.hint || '请先在「HA 连接」中配置地址与 Token，回来这里会自动刷新'
      }}</span>
    </div>

    <div v-if="!status?.ha?.connected" class="sw-actions">
      <RouterLink :to="SETTINGS_ROUTES.connection()" class="sw-btn sw-btn--sky">
        <ExternalLink class="wk-w-14 wk-h-14" />
        {{ '前往 HA 连接设置' }}
      </RouterLink>
    </div>
  </div>
</template>
