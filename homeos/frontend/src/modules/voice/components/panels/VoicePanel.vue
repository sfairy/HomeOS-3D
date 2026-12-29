<!-- 语音面板入口。 -->
<template>
  <PageShell
    :active-tab="activeTab"
    tab="voice"
    icon-key="mic"
    accent="var(--hos-color-accent)"
    layout="single"
    page-class="voice-hub"
    body-class="voice-hub__body"
  >
    <template #actions>
      <PendingSaveAction
        :pending="pendingChanges"
        :saving="saving"
        save-text="保存语音配置"
        @save="onSave"
        @cancel="cancelVoiceChanges"
      />
    </template>

    <template #subnav>
      <HubSubnav v-model="voiceSection" :sections="voiceSubnavSections" />
    </template>

    <ApiQueryState
      :loading="loading"
      :error="loadError"
      error-title="语音配置加载失败"
      tone="indigo"
      @retry="load"
    >
      <p
        v-if="saveTip"
        :class="[
          'wk-text-xs wk-px-1',
          saveTipOk ? 'voice-panel__save-tip--ok' : 'voice-panel__save-tip--err',
        ]"
      >
        {{ saveTip }}
      </p>

      <OverviewSection
        v-if="voiceSection === 'overview'"
        :stt-mode-label="sttModeLabel"
        :intent-label="intentLabel"
        :tts-speaker-label="ttsSpeakerLabel"
        :voice-commands-count="voiceCommands.length"
        :entity-stats="entityStats"
        :voice="voice"
        :voice-rooms="voiceRooms"
      />

      <TtsSection
        v-if="voiceSection === 'output'"
        v-model:voice="voice"
        v-model:voice-output-tab="voiceOutputTab"
        v-model:tts-media-player-ids="ttsMediaPlayerIds"
        v-model:speak-cooldown-min="speakCooldownMin"
        v-model:tip-cooldown-hours="tipCooldownHours"
        v-model:test-tts-text="testTtsText"
        :voice-output-tabs="voiceOutputTabs"
        :daily-advisor-day-presets="dailyAdvisorDayPresets"
        :daily-advisor-evening-presets="dailyAdvisorEveningPresets"
        :daily-day-preset="dailyDayPreset"
        :daily-day-custom="dailyDayCustom"
        :daily-day-template="dailyDayTemplate"
        :daily-evening-preset="dailyEveningPreset"
        :daily-evening-custom="dailyEveningCustom"
        :daily-evening-template="dailyEveningTemplate"
        :testing-tts="testingTts"
        :test-tts-ok="testTtsOk"
        :test-tts-tip="testTtsTip"
        :testing-advisor="testingAdvisor"
        @test-tts="onTestTts"
        @test-daily-advisor="onTestDailyAdvisor"
        @daily-day-preset="onDailyDayPreset"
        @daily-day-custom="
          (value) => {
            dailyDayCustom = value
            syncDailyDay()
          }
        "
        @daily-evening-preset="onDailyEveningPreset"
        @daily-evening-custom="
          (value) => {
            dailyEveningCustom = value
            syncDailyEvening()
          }
        "
      />

      <HaBroadcastSpeakersSection v-if="voiceSection === 'output'" />

      <SpeakersSection v-if="voiceSection === 'speakers'" />

      <SttSection
        v-if="voiceSection === 'input'"
        v-model:voice="voice"
        v-model:voice-input-tab="voiceInputTab"
        v-model:wake-words-text="wakeWordsText"
        :voice-input-tabs="voiceInputTabs"
      />

      <CommandsSection
        v-if="voiceSection === 'commands'"
        v-model:voice-commands="voiceCommands"
        :domain-options-list="domainOptionsList"
        :phrases-text="phrasesText"
        :set-phrases-text="setPhrasesText"
        :services-for-cmd="servicesForCmd"
        :entity-scope="entityScope"
        :entity-input-value="entityInputValue"
        :needs-climate-mode="needsClimateMode"
        @import-presets="onImportPresets"
        @import-presets-replace="onImportPresetsReplace"
        @add-command="addCommand"
        @remove-command="removeCommand"
        @domain-change="onDomainChange"
        @service-change="onServiceChange"
        @entity-scope-change="onEntityScopeChange"
        @entity-input="onEntityInput"
        @climate-mode="setClimateMode"
      />
    </ApiQueryState>
  </PageShell>
</template>

<script setup>
import '@/modules/voice/styles/panels-voice-form.css'
import '@/modules/voice/styles/panels-voice-overview.css'
import ApiQueryState from '@/core/ui/ApiQueryState.vue'
import { ref, computed, onMounted, onBeforeUnmount, watch } from 'vue'
import PageShell from '@/core/ui/shell/PageShell.vue'
import HubSubnav from '@/core/ui/shared-layout/HubSubnav.vue'
import PendingSaveAction from '@/modules/settings/components/shared/PendingSaveAction.vue'
import OverviewSection from '@/modules/voice/components/panels/OverviewSection.vue'
import TtsSection from '@/modules/voice/components/panels/TtsSection.vue'
import SttSection from '@/modules/voice/components/panels/SttSection.vue'
import CommandsSection from '@/modules/voice/components/panels/CommandsSection.vue'
import SpeakersSection from '@/modules/voice/components/panels/SpeakersSection.vue'
import HaBroadcastSpeakersSection from '@/modules/voice/components/panels/HaBroadcastSpeakersSection.vue'
import { useEntitiesStore } from '@/modules/entities/model/store/entities.store.ts'
import { getEntityDisplayName, domainIndexToArray } from '@/modules/entities/model/derived'
import { useChromeStore } from '../../../../core/state/chrome-store'
import { fetchVoiceMeta } from '@/core/http/index'
import { getVoiceRoomLabels, parseWakeWordsText } from '@/modules/voice/model/voice'
import { DOMAIN_SERVICES } from '@/core/registry/widget-catalog'
import { useVoiceConfig } from '@/modules/voice/model/panels/index'
import { useVoiceCommandEditor } from '@/modules/voice/model/panels/index'
import { useVoiceDailyAdvisorPanel } from '@/modules/voice/model/panels/index'
import { useSpeechPreview } from '@/modules/voice/index'
import { previewDailyAdvisor } from '@/modules/voice/model/speech-templates'
import { logger } from '@/core/base/logger'
import { useSettingsPendingChanges } from '@/modules/layout/pending'
import { useRegisterSettingsTabPending } from '@/modules/layout/pending'
import { useSettingsSidebarReentryReset } from '@/core/ui/hub-viewport'
import { useSettingsHubRouteSection } from '@/modules/settings/model/shared/hub'
const props = defineProps({ activeTab: { type: String, default: 'voice' } })

const entitiesStore = useEntitiesStore()
const chrome = useChromeStore()
const { preview: previewSpeech } = useSpeechPreview()
const {
  loading,
  loadError,
  saving,
  voice,
  ttsMediaPlayerIds,
  speakCooldownMin,
  tipCooldownHours,
  voiceCommands,
  load,
  save,
  addCommand,
  removeCommand,
  phrasesText,
  setPhrasesText,
  importWholeHomePresets,
} = useVoiceConfig()

const voiceSection = ref('overview')
const voiceInputTab = ref('mode')
const voiceOutputTab = ref('speaker')

const voiceOutputTabs = [
  { id: 'speaker', label: '音箱与冷却', emoji: '🔊', accent: 'var(--hos-color-accent)' },
  { id: 'daily', label: '每日问候', emoji: '👋', accent: 'var(--hos-color-warning-text)' },
]

const voiceInputTabs = computed(() => {
  const tabs = [{ id: 'mode', label: '交互方式', emoji: '🎙️', accent: 'var(--hos-color-accent-strong)' }]
  if (voice.value.interactionMode === 'wake') {
    tabs.push({ id: 'wake', label: '唤醒词', emoji: '📻', accent: 'var(--hos-color-accent)' })
  }
  tabs.push({ id: 'stt', label: '识别引擎', emoji: '🧠', accent: 'var(--hos-color-info-text)' })
  return tabs
})

watch(
  () => voice.value.interactionMode,
  (mode) => {
    if (mode !== 'wake' && voiceInputTab.value === 'wake') voiceInputTab.value = 'mode'
  },
)

watch(voiceSection, () => {
  voiceInputTab.value = 'mode'
  voiceOutputTab.value = 'speaker'
})

function resetVoiceHubTabs() {
  voiceSection.value = 'overview'
  voiceInputTab.value = 'mode'
  voiceOutputTab.value = 'speaker'
}

useSettingsSidebarReentryReset(() => props.activeTab, 'voice', resetVoiceHubTabs)

const {
  dailyDayPreset,
  dailyDayCustom,
  dailyEveningPreset,
  dailyEveningCustom,
  dailyAdvisorDayPresets,
  dailyAdvisorEveningPresets,
  dailyDayTemplate,
  dailyEveningTemplate,
  syncDailyFromVoice,
  syncDailyDay,
  syncDailyEvening,
  onDailyDayPreset,
  onDailyEveningPreset,
} = useVoiceDailyAdvisorPanel(voice)

const {
  servicesForCmd,
  entityScope,
  entityInputValue,
  onEntityScopeChange,
  onEntityInput,
  onDomainChange,
  needsClimateMode,
  setClimateMode,
  onServiceChange,
} = useVoiceCommandEditor()

const initialVoiceConfig = ref(null)

function voiceConfigCurrent() {
  return {
    voice: voice.value,
    ttsMediaPlayerIds: [...ttsMediaPlayerIds.value],
    speakCooldownMin: speakCooldownMin.value,
    tipCooldownHours: tipCooldownHours.value,
    voiceCommands: voiceCommands.value,
  }
}

const {
  pendingCount: pendingChanges,
  takeSnapshot,
  confirmAndRevert,
  revertSilently,
} = useSettingsPendingChanges({
  snapshot: initialVoiceConfig,
  current: voiceConfigCurrent,
  applyBaseline: applyVoiceBaseline,
})

// 第三参数：离开设置页 / 切 Tab 确认后真正回滚草稿
useRegisterSettingsTabPending('voice', () => pendingChanges.value > 0, revertSilently)

function snapshotVoiceConfig() {
  takeSnapshot(voiceConfigCurrent())
}

const wakeWordsText = computed({
  get: () => (voice.value.wakeWords || []).join('，'),
  set: (text) => {
    voice.value.wakeWords = parseWakeWordsText(text)
  },
})

const voiceRooms = computed(() => (voiceMeta.value.rooms?.length ? voiceMeta.value.rooms : getVoiceRoomLabels()))
const voiceMeta = ref({ rooms: [] })

const saveTip = ref('')
const saveTipOk = ref(true)
const testTtsText = ref('语音播报测试')
const testingTts = ref(false)
const testTtsTip = ref('')
const testTtsOk = ref(true)
const testingAdvisor = ref(false)
let saveTipTimer = null
let testTtsTipTimer = null

const entityStats = computed(() => {
  void entitiesStore.derivedEpoch
  const countDomain = (domain) => domainIndexToArray(entitiesStore.domainEntityIndex.get(domain)).length
  return {
    tts: countDomain('tts'),
    stt: countDomain('stt'),
    media: countDomain('media_player'),
  }
})

const sttModeLabel = computed(() => {
  if (voice.value.sttMode === 'auto') return '自动 (HA→浏览器)'
  if (voice.value.sttMode === 'ha') return 'HA STT'
  return '浏览器'
})
const intentLabel = computed(() => (voice.value.useHaConversation ? 'HA Assistant' : '短语命令'))
const ttsSpeakerLabel = computed(() => {
  const mode = voice.value.ttsOutputMode || 'ha'
  if (mode === 'local') return '本机浏览器'
  const ids = ttsMediaPlayerIds.value.filter((id) => id.trim())
  if (mode === 'auto') {
    if (ids.length === 0) return '本机 → HA（未配音箱）'
    if (ids.length === 1) {
      return `本机 → ${getEntityDisplayName(ids[0], entitiesStore.getEntity(ids[0]))}`
    }
    return `本机 → ${ids.length} 个音箱`
  }
  if (ids.length === 0) return '未配置'
  if (ids.length === 1) return getEntityDisplayName(ids[0], entitiesStore.getEntity(ids[0]))
  return `${ids.length} 个音箱`
})

const domainOptionsList = computed(() => {
  const catalog = Object.keys(DOMAIN_SERVICES)
  const fromEntities = entitiesStore.domains || []
  return [...new Set([...catalog, ...fromEntities])].sort((a, b) => a.localeCompare(b))
})

const voiceSubnavSections = computed(() => [
  { id: 'overview', label: '概览', emoji: '📋' },
  { id: 'output', label: '播报输出', emoji: '🔊' },
  { id: 'input', label: '语音交互', emoji: '🎙️' },
  { id: 'speakers', label: '语音终端', emoji: '🔉' },
  { id: 'commands', label: '命令映射', emoji: '⌨️' },
])

useSettingsHubRouteSection(voiceSection, voiceSubnavSections, {
  tabId: 'voice',
  activeTab: () => props.activeTab,
})

async function onImportPresetsReplace() {
  const ok = await chrome.confirm('将清空现有语音命令并导入全屋模板，此操作不可撤销。', '覆盖导入全屋模板', {
    confirmText: '覆盖导入',
    type: 'danger',
  })
  if (!ok) return
  try {
    const n = await importWholeHomePresets(true)
    chrome.notify(n ? `已覆盖导入 ${n} 条命令` : '模板中无命令可导入', n ? 'success' : 'info')
  } catch {
    chrome.notify('导入全屋模板失败', 'error')
  }
}

async function onTestDailyAdvisor() {
  const hour = new Date().getHours()
  const text =
    hour >= 20
      ? previewDailyAdvisor('evening', dailyEveningTemplate.value)
      : previewDailyAdvisor('day', dailyDayTemplate.value)
  const ids = ttsMediaPlayerIds.value.filter((id) => id.trim())
  testingAdvisor.value = true
  try {
    const r = await previewSpeech(text, voice.value, { mediaPlayers: ids })
    chrome.notify(r.ok ? r.message : r.message || '播报失败', r.ok ? 'success' : 'error')
  } finally {
    testingAdvisor.value = false
  }
}

/** 把基线快照写回语音草稿（取消 / 静默丢弃共用） */
function applyVoiceBaseline(baseline) {
  const b = baseline || {}
  voice.value = { ...b.voice }
  ttsMediaPlayerIds.value = [...(b.ttsMediaPlayerIds || [])]
  speakCooldownMin.value = b.speakCooldownMin
  tipCooldownHours.value = b.tipCooldownHours
  voiceCommands.value = [...(b.voiceCommands || [])]
  syncDailyFromVoice()
  saveTip.value = ''
}

async function cancelVoiceChanges() {
  await confirmAndRevert(chrome, applyVoiceBaseline)
}

async function onSave() {
  syncDailyDay()
  syncDailyEvening()
  saveTip.value = ''
  const ok = await save()
  if (ok) {
    snapshotVoiceConfig()
  }
  saveTipOk.value = ok
  saveTip.value = ok ? '' : '保存失败'
  if (ok) chrome.notify('语音配置已保存', 'success')
  if (saveTipTimer) clearTimeout(saveTipTimer)
  saveTipTimer = setTimeout(() => {
    saveTip.value = ''
    saveTipTimer = null
  }, 3000)
}

async function onTestTts() {
  testTtsTip.value = ''
  const ids = ttsMediaPlayerIds.value.filter((id) => id.trim())
  testingTts.value = true
  try {
    const r = await previewSpeech(testTtsText.value, voice.value, { mediaPlayers: ids })
    testTtsOk.value = r.ok
    testTtsTip.value = r.message
  } finally {
    testingTts.value = false
    if (testTtsTipTimer) clearTimeout(testTtsTipTimer)
    testTtsTipTimer = setTimeout(() => {
      testTtsTip.value = ''
      testTtsTipTimer = null
    }, 6000)
  }
}

async function loadMeta() {
  try {
    const { data } = await fetchVoiceMeta()
    voiceMeta.value = data || {}
  } catch (e) {
    logger.debug('加载语音面板元数据失败', e)
  }
}

async function onImportPresets(replace) {
  try {
    const n = await importWholeHomePresets(replace)
    chrome.notify(
      n ? (replace ? `已载入 ${n} 条全屋命令` : `已追加 ${n} 条命令`) : '模板中无命令可导入',
      n ? 'success' : 'info',
    )
  } catch {
    chrome.notify('导入全屋模板失败', 'error')
  }
}

onMounted(async () => {
  const ok = await load()
  if (!ok) chrome.notify('加载语音配置失败', 'error')
  await loadMeta()
  syncDailyFromVoice()
  snapshotVoiceConfig()
})

onBeforeUnmount(() => {
  if (saveTipTimer) clearTimeout(saveTipTimer)
  if (testTtsTipTimer) clearTimeout(testTtsTipTimer)
})
</script>
