<!-- HA 媒体音箱广播：把 Home Assistant 的 media_player 当作广播喇叭，播报 TTS 前保存/恢复原音量与播放状态。 -->
<template>
  <div class="settings-hub-section voice-ha-broadcast">
    <SettingsCard static>
      <SectionHead
        title="HA 媒体音箱广播"
        description="把 Home Assistant 里的媒体音箱（含 Music Assistant）加入跨房传话与全屋广播。播报通过局域网音频直链下发。"
      />

      <p v-if="config" class="hb-hint">
        当前 TTS：{{ config.ttsEngine || '未配置' }}<span v-if="config.ttsVoice"> · 音色 {{ config.ttsVoice }}</span>
      </p>

      <div class="hb-lan">
        <label class="hb-field hb-field--stack">
          <span class="hb-field__label">局域网音频直链（可选，留空自动推断）</span>
          <input
            v-model="lanDraft"
            type="text"
            class="hb-input"
            placeholder="http://10.0.0.7:8125"
            spellcheck="false"
          />
        </label>
        <div class="hb-actions">
          <button type="button" class="hb-btn hb-btn--primary" :disabled="savingLan" @click="saveLan">
            {{ savingLan ? '保存中…' : '保存' }}
          </button>
          <button type="button" class="hb-btn" @click="fillCurrentAddress">填入当前地址</button>
          <button type="button" class="hb-btn" :disabled="loading" @click="load">刷新</button>
        </div>
      </div>

      <p v-if="config?.resolvedLanBaseUrl" class="hb-hint">
        实际使用地址：<code>{{ config.resolvedLanBaseUrl }}</code>
        <span v-if="config.lanBaseUrlSource">（{{ config.lanBaseUrlSource }}）</span>
      </p>
      <p v-if="config?.lanBaseUrlNeedsAttention" class="hb-warn">
        当前地址可能无法被音箱访问，请填写音箱所在局域网可访问的本机地址（如 http://192.168.x.x:8125）。
      </p>
      <p v-if="error" class="hb-error">{{ error }}</p>

      <div v-if="!loading && config && !config.speakers.length" class="hb-empty">
        暂未发现可用的媒体音箱（media_player）。
      </div>

      <ul v-else-if="config" class="hb-list">
        <li v-for="speaker in config.speakers" :key="speaker.entityId" class="hb-item">
          <div class="hb-item__head">
            <div class="hb-item__title-row">
              <span class="hb-item__title">{{ speaker.friendlyName || speaker.entityId }}</span>
              <span v-if="speaker.isMusicAssistant" class="hb-badge">Music Assistant 推荐</span>
              <span
                class="hb-badge"
                :class="speaker.available ? 'hb-badge--ok' : 'hb-badge--muted'"
              >
                {{ speaker.available ? speaker.state || '在线' : '离线' }}
              </span>
            </div>
            <div class="hb-item__meta">
              {{ speaker.areaName || '未分配区域' }} · {{ speaker.entityId }}
            </div>
          </div>

          <div class="hb-grid">
            <label class="hb-field hb-field--stack">
              <span class="hb-field__label">所属区域</span>
              <select
                class="hb-input"
                :value="speaker.areaId || ''"
                @change="patchSpeaker(speaker.entityId, { areaId: ($event.target as HTMLSelectElement).value || null })"
              >
                <option value="">未指定区域</option>
                <option v-for="area in areas" :key="area.id" :value="area.id">{{ area.name }}</option>
              </select>
            </label>
            <label class="hb-field hb-field--stack">
              <span class="hb-field__label">白天音量（0.1–1.0）</span>
              <input
                type="number"
                class="hb-input"
                min="0.1"
                max="1"
                step="0.05"
                :value="speaker.dayVolume"
                @change="patchVolume(speaker.entityId, 'dayVolume', $event)"
              />
            </label>
            <label class="hb-field hb-field--stack">
              <span class="hb-field__label">夜间音量（0.1–1.0）</span>
              <input
                type="number"
                class="hb-input"
                min="0.1"
                max="1"
                step="0.05"
                :value="speaker.nightVolume"
                @change="patchVolume(speaker.entityId, 'nightVolume', $event)"
              />
            </label>
          </div>

          <div class="hb-toggles">
            <label class="hb-check">
              <input
                type="checkbox"
                :checked="speaker.enabled"
                @change="patchSpeaker(speaker.entityId, { enabled: ($event.target as HTMLInputElement).checked })"
              />
              <span>启用广播</span>
            </label>
            <label class="hb-check">
              <input
                type="checkbox"
                :checked="speaker.quietHoursMuted"
                @change="patchSpeaker(speaker.entityId, { quietHoursMuted: ($event.target as HTMLInputElement).checked })"
              />
              <span>夜间免打扰静音</span>
            </label>
            <label class="hb-check">
              <input
                type="checkbox"
                :checked="speaker.restoreAfterPlay"
                @change="patchSpeaker(speaker.entityId, { restoreAfterPlay: ($event.target as HTMLInputElement).checked })"
              />
              <span>播报后恢复原音量与原播放状态</span>
            </label>
          </div>

          <div class="hb-actions">
            <button
              type="button"
              class="hb-btn"
              :disabled="testing === speaker.entityId"
              @click="testSpeaker(speaker.entityId)"
            >
              {{ testing === speaker.entityId ? '试听中…' : '试听' }}
            </button>
            <span v-if="testTips[speaker.entityId]" class="hb-hint">{{ testTips[speaker.entityId] }}</span>
          </div>
        </li>
      </ul>
    </SettingsCard>
  </div>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import SettingsCard from '@/core/ui/shell/SettingsCard.vue'
import SectionHead from '@/core/ui/shared-layout/SectionHead.vue'
import { getApiErrorMessage } from '@/core/base/error-message'
import { useAreaOptions } from '@/modules/entities/composables/use-area-options'
import {
  fetchHaBroadcastSpeakers,
  testHaBroadcastSpeaker,
  updateHaBroadcastSettings,
  updateHaBroadcastSpeaker,
  type HaBroadcastConfig,
  type HaBroadcastSpeakerPatch,
} from '@/modules/voice/api/ha-broadcast'
import '@/modules/voice/styles/panels-voice-ha-broadcast.css'

const { resolvedAreas: areas } = useAreaOptions()
const config = ref<HaBroadcastConfig | null>(null)
const lanDraft = ref('')
const loading = ref(false)
const savingLan = ref(false)
const error = ref('')
const testing = ref('')
const testTips = ref<Record<string, string>>({})

async function load() {
  loading.value = true
  error.value = ''
  try {
    const res = await fetchHaBroadcastSpeakers()
    config.value = res.data
    lanDraft.value = res.data.lanBaseUrl || ''
  } catch (err) {
    error.value = getApiErrorMessage(err, 'HA 音箱广播配置加载失败')
  } finally {
    loading.value = false
  }
}

async function saveLan() {
  savingLan.value = true
  error.value = ''
  try {
    const value = lanDraft.value.trim()
    const res = await updateHaBroadcastSettings(value || null)
    if (config.value) {
      config.value.lanBaseUrl = res.data.lanBaseUrl
      config.value.resolvedLanBaseUrl = res.data.resolvedLanBaseUrl
      config.value.lanBaseUrlSource = res.data.lanBaseUrlSource
      config.value.lanBaseUrlNeedsAttention = res.data.lanBaseUrlNeedsAttention
    }
  } catch (err) {
    error.value = getApiErrorMessage(err, '局域网地址保存失败')
  } finally {
    savingLan.value = false
  }
}

function fillCurrentAddress() {
  lanDraft.value = window.location.origin
}

async function patchSpeaker(entityId: string, patch: HaBroadcastSpeakerPatch) {
  error.value = ''
  try {
    const res = await updateHaBroadcastSpeaker(entityId, patch)
    if (config.value) {
      const index = config.value.speakers.findIndex((item) => item.entityId === entityId)
      if (index >= 0) {
        config.value.speakers[index] = { ...config.value.speakers[index], ...res.data }
      }
    }
  } catch (err) {
    error.value = getApiErrorMessage(err, '音箱配置保存失败')
    await load()
  }
}

function patchVolume(entityId: string, key: 'dayVolume' | 'nightVolume', event: Event) {
  const raw = Number((event.target as HTMLInputElement).value)
  if (!Number.isFinite(raw)) return
  const value = Math.min(1, Math.max(0.1, Math.round(raw * 100) / 100))
  void patchSpeaker(entityId, { [key]: value })
}

async function testSpeaker(entityId: string) {
  testing.value = entityId
  testTips.value = { ...testTips.value, [entityId]: '' }
  try {
    const res = await testHaBroadcastSpeaker(entityId)
    const tip = res.data.ok
      ? '已试听播报'
      : res.data.status === 'offline'
        ? res.data.error || '音箱当前离线，未送达'
        : res.data.error || '试听失败'
    testTips.value = {
      ...testTips.value,
      [entityId]: tip,
    }
  } catch (err) {
    testTips.value = {
      ...testTips.value,
      [entityId]: getApiErrorMessage(err, '试听失败'),
    }
  } finally {
    testing.value = ''
  }
}

onMounted(() => {
  void load()
})
</script>
