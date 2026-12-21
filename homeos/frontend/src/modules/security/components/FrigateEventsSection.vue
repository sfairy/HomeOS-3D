<!-- Frigate 近期检测事件：紧凑列表 + 单条/全部 Ack。嵌在审计日志面板底部，无独立 Tab。 -->
<template>
  <div class="frigate-events">
    <div class="frigate-events__head">
      <span class="frigate-events__title">Frigate 事件</span>
      <div class="frigate-events__actions">
        <button type="button" class="list-page__btn" :disabled="loading" @click="refresh">
          {{ loading ? '…' : '刷新' }}
        </button>
        <button
          type="button"
          class="list-page__btn"
          :disabled="loading || !events.length || acking"
          @click="ackAll"
        >
          全部确认
        </button>
      </div>
    </div>
    <p v-if="error" class="frigate-events__error">{{ error }}</p>
    <p v-else-if="!loading && !events.length" class="frigate-events__empty">暂无检测事件</p>
    <ul v-else class="frigate-events__list">
      <li v-for="evt in events" :key="evt.id" class="frigate-events__row">
        <span class="frigate-events__label" :title="evtLabel(evt)">{{ evtLabel(evt) }}</span>
        <button
          type="button"
          class="list-page__btn"
          :disabled="acking"
          @click="ackOne(evt.id)"
        >
          确认
        </button>
      </li>
    </ul>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import { ackFrigateEvents, fetchFrigateEvents } from '@/modules/security/api/security'
import { getApiErrorMessage } from '@/core/base/error-message'
import { useChromeStore } from '@/core/ui/chrome-store'

type FrigateEvent = {
  id: string
  camera?: string
  label?: string
  timestamp?: string | number
}

const chrome = useChromeStore()
const events = ref<FrigateEvent[]>([])
const loading = ref(false)
const acking = ref(false)
const error = ref('')

function evtLabel(evt: FrigateEvent) {
  const parts = [evt.camera, evt.label].filter(Boolean)
  return parts.length ? parts.join(' · ') : evt.id
}

async function refresh() {
  loading.value = true
  error.value = ''
  try {
    const { data } = await fetchFrigateEvents({ limit: 5 })
    events.value = (Array.isArray(data) ? data : [])
      .map((row: Record<string, unknown>) => ({
        id: String(row.id || ''),
        camera: row.camera != null ? String(row.camera) : undefined,
        label: row.label != null ? String(row.label) : undefined,
        timestamp: row.timestamp as string | number | undefined,
      }))
      .filter((e) => e.id)
  } catch (e) {
    error.value = getApiErrorMessage(e, '加载 Frigate 事件失败')
    events.value = []
  } finally {
    loading.value = false
  }
}

async function ackOne(id: string) {
  if (!id) return
  acking.value = true
  try {
    await ackFrigateEvents([id])
    chrome.notify('已确认 Frigate 事件', 'success')
    await refresh()
  } catch (e) {
    chrome.notify(getApiErrorMessage(e, '确认 Frigate 事件失败'), 'error')
  } finally {
    acking.value = false
  }
}

async function ackAll() {
  const ids = events.value.map((e) => e.id).filter(Boolean)
  if (!ids.length) return
  acking.value = true
  try {
    await ackFrigateEvents(ids)
    chrome.notify(`已确认 ${ids.length} 条`, 'success')
    await refresh()
  } catch (e) {
    chrome.notify(getApiErrorMessage(e, '批量确认失败'), 'error')
  } finally {
    acking.value = false
  }
}

onMounted(refresh)
</script>

<style scoped>
.frigate-events {
  margin-top: 8px;
  padding-top: 8px;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
}
.frigate-events__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}
.frigate-events__title {
  font-size: 0.78rem;
  font-weight: 600;
  opacity: 0.85;
}
.frigate-events__actions {
  display: flex;
  gap: 4px;
}
.frigate-events__list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.frigate-events__row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.frigate-events__label {
  flex: 1;
  min-width: 0;
  font-size: 0.72rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.frigate-events__empty,
.frigate-events__error {
  margin: 0;
  font-size: 0.72rem;
  opacity: 0.7;
}
.frigate-events__error {
  color: var(--hos-danger, #ef4444);
}
</style>
