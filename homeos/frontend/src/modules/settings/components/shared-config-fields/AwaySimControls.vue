<!-- 系统配置「安防」分区内的离家模拟运行控制：展示状态并 Enable/Disable。与 awaySim* 数值参数同屏，不改动参数表本身。 -->
<template>
  <div class="away-sim-controls">
    <div class="away-sim-controls__head">
      <span class="away-sim-controls__title">离家模拟运行</span>
      <span class="away-sim-controls__status" :data-on="status?.enabled ? '1' : '0'">
        {{ statusLabel }}
      </span>
    </div>
    <p v-if="statusMeta" class="away-sim-controls__meta">{{ statusMeta }}</p>
    <p v-if="error" class="away-sim-controls__error">{{ error }}</p>
    <div class="away-sim-controls__actions">
      <button type="button" class="settings-btn-ghost" :disabled="busy" @click="refresh">
        {{ busy && action === 'refresh' ? '刷新中…' : '刷新状态' }}
      </button>
      <button
        type="button"
        class="settings-btn-ghost"
        :disabled="busy || status?.enabled"
        @click="enable"
      >
        启用
      </button>
      <button
        type="button"
        class="settings-btn-ghost"
        :disabled="busy || !status?.enabled"
        @click="disable"
      >
        停用
      </button>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { getApiErrorMessage } from '@/core/base/error-message'
import { disableAwaySim, enableAwaySim, fetchAwaySimStatus } from '@/modules/security/api/security'
import { useChromeStore } from '@/core/ui/chrome-store'

type AwaySimStatus = {
  enabled?: boolean
  poolSize?: number
  coverPoolSize?: number
  patternBucketCount?: number
  startedAt?: string | number | null
  lastToggled?: string | null
}

const chrome = useChromeStore()
const status = ref<AwaySimStatus | null>(null)
const error = ref('')
const busy = ref(false)
const action = ref<'refresh' | 'enable' | 'disable' | ''>('')

const statusLabel = computed(() => {
  if (!status.value) return '未加载'
  return status.value.enabled ? '运行中' : '未启用'
})

const statusMeta = computed(() => {
  const s = status.value
  if (!s) return ''
  const parts: string[] = []
  if (typeof s.poolSize === 'number') parts.push(`灯光池 ${s.poolSize}`)
  if (typeof s.coverPoolSize === 'number') parts.push(`窗帘池 ${s.coverPoolSize}`)
  if (typeof s.patternBucketCount === 'number') parts.push(`模式桶 ${s.patternBucketCount}`)
  return parts.join(' · ')
})

async function refresh() {
  busy.value = true
  action.value = 'refresh'
  error.value = ''
  try {
    const { data } = await fetchAwaySimStatus()
    status.value = (data || {}) as AwaySimStatus
  } catch (e) {
    error.value = getApiErrorMessage(e, '读取离家模拟状态失败')
  } finally {
    busy.value = false
    action.value = ''
  }
}

async function enable() {
  busy.value = true
  action.value = 'enable'
  error.value = ''
  try {
    const { data } = await enableAwaySim()
    const next = (data || {}) as AwaySimStatus
    status.value = next
    if (next.enabled) {
      chrome.notify('已启用离家模拟', 'success')
    } else {
      // 双池皆空（家里没有可模拟目标 / HA 拉取失败）时后端仍返回 200 但 enabled=false，这里必须如实说「没启用」，否则用户以为在模拟而实际什么都没发生。
      error.value = '未启用：没有可模拟的灯具或窗帘（或从 Home Assistant 拉取失败）'
      chrome.notify(error.value, 'error')
    }
  } catch (e) {
    error.value = getApiErrorMessage(e, '启用离家模拟失败')
    chrome.notify(error.value, 'error')
  } finally {
    busy.value = false
    action.value = ''
  }
}

async function disable() {
  busy.value = true
  action.value = 'disable'
  error.value = ''
  try {
    const { data } = await disableAwaySim()
    status.value = (data || {}) as AwaySimStatus
    chrome.notify('已停用离家模拟', 'success')
  } catch (e) {
    error.value = getApiErrorMessage(e, '停用离家模拟失败')
    chrome.notify(error.value, 'error')
  } finally {
    busy.value = false
    action.value = ''
  }
}

onMounted(refresh)
</script>

<style scoped>
.away-sim-controls {
  margin: 0 0 var(--wk-space-3);
  padding: var(--wk-space-2-5) var(--wk-space-3);
  border-radius: var(--wk-radius-nested);
  background: var(--set-glass-bg-hover);
  border: 1px solid var(--set-border-subtle);
}
.away-sim-controls__head {
  display: flex;
  align-items: center;
  gap: var(--wk-space-2);
  flex-wrap: wrap;
}
.away-sim-controls__title {
  font-size: var(--wk-fs-md);
  font-weight: 600;
}
.away-sim-controls__status {
  font-size: var(--wk-fs-sm);
  padding: var(--wk-space-0-5) var(--wk-space-2);
  border-radius: 999px;
  background: var(--set-warn-bg, rgba(var(--wk-warning-rgb), 0.15));
  color: var(--set-warn, var(--wk-warning));
}
.away-sim-controls__status[data-on='1'] {
  background: var(--set-success-bg, rgba(var(--wk-success-rgb), 0.15));
  color: var(--set-success, var(--wk-success));
}
.away-sim-controls__meta,
.away-sim-controls__error {
  margin: var(--wk-space-1-5) 0 0;
  font-size: var(--wk-fs-sm);
  color: var(--hos-text-secondary);
}
.away-sim-controls__error {
  color: var(--set-danger, var(--wk-danger));
}
.away-sim-controls__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wk-space-1-5);
  margin-top: var(--wk-space-2);
}
</style>
