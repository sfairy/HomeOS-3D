<!-- 局域网 HA 发现：扫描网段 / mDNS，找到后一键回填地址。为什么单独成组件：扫描有自己的生命周期（进行中 / 取消 / 卸载时中止），塞进「连接凭证」的共享状态里会让那个 composable 再多五六个字段，而这块 UI 在「手动填地址」之外是完全独立的入口。 -->
<template>
  <section class="conn-scan">
    <header class="conn-scan__head">
      <div class="conn-scan__icon">
        <Radar class="wk-w-16 wk-h-16" />
      </div>
      <div class="wk-min-w-0 wk-flex-1">
        <h4 class="conn-scan__title">{{ '扫描局域网' }}</h4>
        <p class="conn-scan__desc">
          {{ '自动查找本网段里的 Home Assistant；也可手动指定网段再扫' }}
        </p>
      </div>
      <button
        type="button"
        class="conn-scan__btn"
        :disabled="scanning || !subnets.length"
        @click="startScan"
      >
        <Loader2 v-if="scanning" class="wk-w-14 wk-h-14 wk-animate-spin" />
        <Radar v-else class="wk-w-14 wk-h-14" />
        {{ scanning ? '扫描中…' : '开始扫描' }}
      </button>
    </header>

    <p v-if="bridgeWarning" class="conn-scan__warn">{{ bridgeWarning }}</p>

    <div v-if="subnets.length" class="conn-scan__row">
      <label class="conn-scan__label" for="conn-scan-subnet">{{ '网段' }}</label>
      <select id="conn-scan-subnet" v-model="selectedSubnet" class="settings-field" :disabled="scanning">
        <option value="">{{ '自动（全部物理网段）' }}</option>
        <option v-for="item in subnets" :key="item.subnet" :value="item.subnet">
          {{ `${item.subnet} · ${item.interface || '手动'}${item.isBridgeOrVirtual ? '（虚拟）' : ''}` }}
        </option>
      </select>
      <button
        v-if="scanning"
        type="button"
        class="conn-scan__btn conn-scan__btn--ghost"
        @click="cancelScan"
      >
        {{ '取消' }}
      </button>
    </div>

    <p v-if="error" class="conn-scan__warn conn-scan__warn--err">{{ error }}</p>

    <ul v-if="candidates.length" class="conn-scan__list">
      <li v-for="item in candidates" :key="`${item.host}:${item.port}`" class="conn-scan__item">
        <div class="wk-min-w-0">
          <p class="conn-scan__host">{{ `${item.host}:${item.port}` }}</p>
          <p class="conn-scan__meta">
            {{ item.locationName || 'Home Assistant' }}
            <span v-if="item.version"> · {{ item.version }}</span>
            <span> · {{ item.source === 'mdns' ? 'mDNS' : '扫描' }}</span>
          </p>
        </div>
        <button type="button" class="conn-scan__use" @click="emit('select', baseUrlOf(item))">
          {{ '使用' }}
        </button>
      </li>
    </ul>
    <p v-else-if="!scanning && scanned" class="conn-scan__empty">
      {{ '没有找到 Home Assistant：确认 HA 与中控在同一网段，或在下方手动填写地址。' }}
    </p>
  </section>
</template>

<script setup lang="ts">
import { onMounted, onUnmounted, ref } from 'vue'
import { Loader2, Radar } from '@lucide/vue'
import {
  cancelDiscoveryScan,
  fetchDiscoverySubnets,
  newScanId,
  scanHomeAssistant,
  type HaCandidate,
  type HaDiscoverySubnet,
} from '@/modules/home-assistant/api/ha-discovery'
import { getApiErrorMessage } from '@/core/base/error-message'

const emit = defineEmits<{ select: [baseUrl: string] }>()

const subnets = ref<HaDiscoverySubnet[]>([])
const bridgeWarning = ref<string | null>(null)
const selectedSubnet = ref('')
const candidates = ref<HaCandidate[]>([])
const scanning = ref(false)
const scanned = ref(false)
const error = ref('')
/** 当前扫描 id：取消与卸载中止都用它。 */
let scanId = ''

function baseUrlOf(item: HaCandidate): string {
  const host = item.host.includes(':') ? `[${item.host}]` : item.host
  return `http://${host}:${item.port}`
}

async function loadSubnets() {
  try {
    const response = await fetchDiscoverySubnets()
    subnets.value = response.data.subnets || []
    bridgeWarning.value = response.data.bridgeWarning || null
    const firstUsable = subnets.value.find((item) => !item.isBridgeOrVirtual)
    selectedSubnet.value = firstUsable?.subnet || ''
  } catch (err) {
    error.value = getApiErrorMessage(err, '读取网段失败')
  }
}

async function startScan() {
  if (scanning.value) return
  scanning.value = true
  scanned.value = false
  error.value = ''
  candidates.value = []
  scanId = newScanId()
  try {
    const found = await scanHomeAssistant({ scanId, subnet: selectedSubnet.value || undefined }, (candidate) => {
      // SSE 可能重复推同一台（mDNS + 扫描各一次）：按 host:port 去重
      if (!candidates.value.some((item) => item.host === candidate.host && item.port === candidate.port)) {
        candidates.value = [...candidates.value, candidate]
      }
    })
    if (!candidates.value.length) candidates.value = found
  } catch (err) {
    error.value = getApiErrorMessage(err, '扫描失败')
  } finally {
    scanning.value = false
    scanned.value = true
  }
}

async function cancelScan() {
  if (!scanId) return
  try {
    await cancelDiscoveryScan(scanId)
  } catch {
    // 取消失败不提示：SSE 断开本身也会让后端停止扫描
  }
}

onMounted(() => {
  void loadSubnets()
})

// 离开页面时中止扫描：否则用户切走后后端还在扫 254 个地址。
onUnmounted(() => {
  if (scanning.value) void cancelScan()
})
</script>

<style scoped src="@/modules/onboarding/styles/connection-lan-discovery.css"></style>
