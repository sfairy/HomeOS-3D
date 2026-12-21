<!-- 安防区域中心。顶部 Tab 在「运行监控」与「区域配置」间切换，并负责从监控态跳转到配置态聚焦某个区域、配置保存后回到监控态。 -->
<template>
  <section class="sov-zones glass-shine">
    <div class="sov-zones__glow" aria-hidden="true" />

    <header class="sov-zones__head">
      <div class="sov-zones__head-copy">
        <h2 class="sov-zones__title">
          <span class="sov-zones__title-icon" aria-hidden="true">
            <Shield class="w-3.5 h-3.5" />
          </span>
          {{ '安防区域' }}
          <span class="sov-zones__count">{{ liveZoneCount }}</span>
        </h2>
      </div>

      <div class="sov-zones__view-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          :class="['sov-zones__view-tab', view === 'monitor' && 'sov-zones__view-tab--on']"
          :aria-selected="view === 'monitor'"
          @click="view = 'monitor'"
        >
          <Activity class="w-3.5 h-3.5" />
          <span>{{ '运行监控' }}</span>
        </button>
        <button
          type="button"
          role="tab"
          :class="['sov-zones__view-tab', view === 'config' && 'sov-zones__view-tab--on']"
          :aria-selected="view === 'config'"
          @click="view = 'config'"
        >
          <Settings2 class="w-3.5 h-3.5" />
          <span>{{ '区域配置' }}</span>
        </button>
      </div>
    </header>

    <SecurityZoneMonitor
      v-if="view === 'monitor'"
      v-model:arm-selection="armSelection"
      :live-zones="monitorLiveZones"
      :layout-zones="monitorLayoutZones"
      :sec-current-mode="secCurrentMode"
      :panel-loading="secPanelLoading"
      :panel-ready="secPanelReady"
      @go-config="view = 'config'"
      @edit-zone="onEditZone"
      @filter-audit="$emit('filter-audit', $event)"
    />

    <SecurityZoneConfigPanel
      v-else
      ref="configPanelRef"
      :backend-zones="backendZones"
      :backend-ready="secPanelReady"
      :focus-zone-id="configFocusZoneId"
      @saved="onConfigSaved"
    />
  </section>
</template>

<script setup lang="ts">
import { ref, computed, nextTick, type PropType } from 'vue'
import { Shield, Activity, Settings2 } from '@lucide/vue'
import SecurityZoneMonitor from '@/modules/security/components/ZoneMonitor.vue'
import SecurityZoneConfigPanel from '@/modules/security/components/ZoneConfigPanel.vue'
import type { SecurityZoneDraft } from '@/modules/security/model/zone-room'

const props = defineProps({
  liveZones: { type: Array, default: () => [] },
  layoutZones: { type: Array, default: () => [] },
  backendZones: { type: Array, default: () => [] },
  secCurrentMode: { type: String, default: 'disarmed' },
  secPanelLoading: Boolean,
  secPanelReady: Boolean,
})

const emit = defineEmits(['saved', 'filter-audit'])

type MonitorLiveZone = SecurityZoneDraft & { armed?: boolean; sensors?: string[] }

const armSelection = defineModel<string[]>('armSelection', {
  type: Array as PropType<string[]>,
  default: () => [],
})
// 运行时 props 用通用 Array 声明，这里收窄为区域类型后再传给 RegionMonitor（ZoneMonitor）。
const monitorLiveZones = computed(() => props.liveZones as MonitorLiveZone[])
const monitorLayoutZones = computed(() => props.layoutZones as SecurityZoneDraft[])

// 当前视图：monitor 运行监控 / config 区域配置
const view = ref('monitor')
// 配置态下需聚焦的区域 ID
const configFocusZoneId = ref('')
// 配置面板实例引用，用于调用 focusZone
const configPanelRef = ref<{ focusZone: (zoneId: string) => void } | null>(null)

// 区域数量：优先 liveZones，回退 backendZones
const liveZoneCount = computed(() => props.liveZones.length || props.backendZones.length)

// 监控态点击「编辑此区域」：切到配置态并聚焦该区域
function onEditZone(zoneId: string) {
  configFocusZoneId.value = zoneId
  view.value = 'config'
  nextTick(() => {
    configPanelRef.value?.focusZone(zoneId)
  })
}

// 配置保存后：清空聚焦 ID 并切回监控态，向上冒泡 saved 事件
function onConfigSaved() {
  configFocusZoneId.value = ''
  view.value = 'monitor'
  emit('saved')
}
</script>
