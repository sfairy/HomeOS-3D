<!-- 房间面板入口。 -->
<template>
  <PageShell
    :active-tab="activeTab"
    tab="rooms"
    icon-key="map-pin"
    accent="var(--hos-color-accent)"
    layout="single"
    page-class="rooms-hub"
    body-class="rooms-hub__body"
  >
    <template #actions>
      <button
        type="button"
        class="settings-btn-ghost wk-text-xs"
        :disabled="envLoading"
        @click="refreshHaAreas"
      >
        {{ '同步 HA 区域' }}
      </button>
      <PendingSaveAction
        :pending="envPendingChanges"
        :saving="envSaving"
        save-text="保存房间配置"
        @save="saveEnvMapWithNotify"
        @cancel="cancelEnvChanges"
      />
    </template>

    <template #subnav>
      <HubSubnav
        v-model="roomsSection"
        :sections="roomsSubnavSections"
        nav-class="rooms-hub-subnav"
      />
    </template>

    <SettingsCard full static extra-class="rooms-summary-card">
      <FlowBand
        :steps="roomsFlowSteps"
        class="rooms-flow-band"
        band-class="rooms-flow-band__shell"
        collapsible
        default-collapsed
        toggle-label="流程概览"
        :collapsed-summary="roomsFlowSummary"
      >
        <template #stats>
          <FlowStat
            :label="'已同步'"
            :value="envRoomList.length"
            tone="emerald"
            val-tone="emerald"
          />
          <FlowStat
            :label="'待保存'"
            :value="envPendingChanges"
            :tone="envPendingChanges ? 'amber' : 'emerald'"
            :val-tone="envPendingChanges ? 'amber' : 'emerald'"
          />
        </template>
      </FlowBand>
      <p class="rooms-hero-compact__hints wk-mt-2.5">
        <RouterLink :to="SETTINGS_ROUTES.rooms('catalog')" class="rooms-hero-compact__link">
          {{ '环境与健康 · 绑传感器' }}
        </RouterLink>
        <span class="rooms-hero-compact__sep" aria-hidden="true">{{ '·' }}</span>
        <span>{{
          '增删房间请在 HA「设置 → 区域与楼层」操作后，点「同步 HA 区域」'
        }}</span>
      </p>
    </SettingsCard>

    <RegistryDegradedGuide
      v-if="registryDegraded && roomsSection === 'catalog'"
      :reason="registryError"
      :refreshing="envLoading"
      @retry="refreshHaAreas"
    />

    <RoomEntityOrderPanel v-show="roomsSection === 'catalog'" />

    <EnvironmentSection
      v-show="roomsSection === 'catalog'"
      v-model:env-room-tab="envRoomTab"
      :env-loading="envLoading"
      :env-room-list="envRoomList"
      :bindings-env-tabs="bindingsEnvTabs"
      :env-room-tabs="envRoomTabs"
      :active-env-room="activeEnvRoom"
      v-model:sensor-map="sensorMap"
      :env-sensor-field-list="envSensorFieldList"
      :hidden-preset-count="hiddenRoomCount"
      :show-sensor-fields="false"
      @infer-env-map="inferEnvMap"
      @sync-ha-areas="refreshHaAreas"
      @reorder-rooms="reorderRooms"
      @restore-hidden-rooms="handleRestoreHiddenRooms"
      @remove-env-room="handleRemoveEnvRoom"
      @export-env-csv="exportEnvCsv"
      @env-csv-file="onEnvCsvFile"
    />

    <div v-show="roomsSection === 'scopes'" class="settings-hub-section settings-hub-section--fit">
      <SettingsCard full extra-class="rooms-scope-card">
        <SectionHead
          :title="'房间配置消费方'"
          :description="'保存后自动同步到以下模块'"
          bordered
        />
        <ul class="rooms-hub-scope-grid">
          <li v-for="item in scopeItems" :key="item.id" class="rooms-hub-scope-item">
            <span class="rooms-hub-scope-item__emoji">{{ item.emoji }}</span>
            <div class="rooms-hub-scope-item__body wk-min-w-0">
              <p class="rooms-hub-scope-item__title">{{ item.title }}</p>
              <p class="rooms-hub-scope-item__desc">{{ item.description }}</p>
            </div>
            <RouterLink v-if="item.to" :to="item.to" class="rooms-hub-scope-item__link">{{
              item.linkLabel
            }}</RouterLink>
          </li>
        </ul>
      </SettingsCard>
    </div>
  </PageShell>
</template>

<script setup>
import '../../model/household/household-style-loader'
import { computed, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { Layers, MapPin, RefreshCw, Sparkles } from '@lucide/vue'
import PageShell from '@/modules/settings/components/shell/PageShell.vue'
import SettingsCard from '@/modules/settings/components/shell/SettingsCard.vue'
import { useChromeStore } from '../../../../core/ui/chrome-store'
import FlowBand from '@/modules/settings/components/shared-layout/FlowBand.vue'
import FlowStat from '@/modules/settings/components/shared-layout/FlowStat.vue'
import SectionHead from '@/modules/settings/components/shared-layout/SectionHead.vue'
import HubSubnav from '@/modules/settings/components/shared-layout/HubSubnav.vue'
import PendingSaveAction from '@/modules/settings/components/shared/PendingSaveAction.vue'
import EnvironmentSection from '@/modules/onboarding/components/bindings/EnvironmentSection.vue'
import RoomEntityOrderPanel from '@/modules/settings/components/household/RoomEntityOrderPanel.vue'
import RegistryDegradedGuide from '@/modules/settings/components/shared/RegistryDegradedGuide.vue'
import { useSettingsEnvHub } from '@/modules/settings/model/shared/hub'
import { useSettingsHubRouteSection } from '@/modules/settings/model/shared/hub'
import { SETTINGS_ROUTES } from '@/core/registry/settings-route'
import { sortHaAreas } from '@/modules/home-assistant/api/ha'

const props = defineProps({ activeTab: { type: String, default: 'rooms' } })

// 房间 hub：聚合 HA 区域列表、传感器映射、保存/取消等
const hub = useSettingsEnvHub({
  tabId: 'rooms',
  activeTab: () => props.activeTab,
  saveSuccessMessage: '房间配置已保存',
})

const {
  roomsSection,
  bindingsEnvTab,
  envRoomTab,
  envLoading,
  envSaving,
  envPendingChanges,
  envRoomList,
  bindingsEnvTabs,
  envRoomTabs,
  activeEnvRoom,
  hiddenRoomCount,
  sensorMap,
  envSensorFieldList,
  roomsSubnavSections,
  inferEnvMap,
  exportEnvCsv,
  onEnvCsvFile,
  saveEnvMapWithNotify,
  cancelEnvChanges,
  refreshHaAreas,
  handleRemoveEnvRoom,
  handleRestoreHiddenRooms,
  registryDegraded,
  registryError,
} = hub

// 房间流程步骤：HA 区域 → 同步目录 → 房间映射 → 模块消费
const roomsFlowSteps = [
  { label: 'HA 区域', meta: '区域与楼层', icon: MapPin, tone: 'in' },
  { label: '同步目录', meta: '显示名覆盖', icon: RefreshCw, tone: 'sky' },
  { label: '房间映射', meta: '隐藏/排序', icon: Layers, tone: 'mid' },
  { label: '模块消费', meta: '语音·环境·向导', icon: Sparkles, tone: 'out' },
]

// 流程折叠态摘要：房间数 + 待保存/已同步
const roomsFlowSummary = computed(() => {
  const n = envRoomList.value.length
  const pending = envPendingChanges.value
  return `${n} 房间 · ${pending ? `${pending} 待保存` : '已同步'}`
})

// 房间顺序：在房间目录的 Tab 上直接拖动（或触屏用两侧箭头）触发，落到本地 sortOrder。HA 区域没有顺序字段，这里只改本项目展示顺序，同步不会覆盖、也不回写 HA。
const sortSaving = ref(false)

async function reorderRooms({ fromIndex, toIndex }) {
  if (sortSaving.value) return
  const list = [...envRoomList.value]
  if (fromIndex < 0 || toIndex < 0 || fromIndex >= list.length || toIndex >= list.length) return
  if (fromIndex === toIndex) return
  const [moved] = list.splice(fromIndex, 1)
  list.splice(toIndex, 0, moved)
  sortSaving.value = true
  try {
    await sortHaAreas(list.map((room) => room.id))
    await refreshHaAreas()
  } catch (e) {
    useChromeStore().notify(e?.message || '保存房间顺序失败，请稍后重试', 'error')
    await refreshHaAreas()
  } finally {
    sortSaving.value = false
  }
}

// 子导航路由同步：URL query 与 roomsSection 双向绑定
useSettingsHubRouteSection(roomsSection, roomsSubnavSections, {
  tabId: 'rooms',
  activeTab: () => props.activeTab,
  onApply(sec) {
    roomsSection.value = sec
  },
})

// 房间配置消费方说明列表：仅保留真正读取本页 envSensorMap / HA 区域的下游模块
const scopeItems = computed(() => [
  {
    id: 'env',
    emoji: '🌡️',
    title: '环境健康面板',
    description: '按 HA 区域展示温湿度、PM2.5、CO₂、TVOC 与 IAQ 综合评分',
    to: SETTINGS_ROUTES.rooms('catalog'),
    linkLabel: '去绑传感器',
  },
  {
    id: 'voice',
    emoji: '🎙️',
    title: '语音分房间控制',
    description: 'voice.rooms 标签随本页房间显示名热更新，如「客厅开灯」',
    to: SETTINGS_ROUTES.voice(),
    linkLabel: '语音中心',
  },
  {
    id: 'wizard',
    emoji: '✨',
    title: '首装向导',
    description: '环境步骤读取同一套 HA 区域与传感器映射',
    to: SETTINGS_ROUTES.setupWizard(),
    linkLabel: '首装向导',
  },
])
</script>

