<!-- 家庭自动化大类下的安防模式总控面板，包含「场景联动」和「全屋联动」两个Hub 子分区。注意事项：保存按钮调用 composable 内部的安全布局持久化逻辑；导入会校验 JSON 格式并覆盖当前草稿；切换场景联动与全屋联动时草稿仍保留在内存，需显式点击保存或取消。 -->
<template>
  <PageShell
    :active-tab="activeTab"
    tab="security-modes"
    icon-key="shield"
    accent="var(--hos-color-accent)"
    layout="single"
    page-class="sm-panel"
  >
    <template #actions>
      <button type="button" class="settings-btn-ghost wk-text-xs" @click="exportModesJson">
        <Download class="wk-w-14 wk-h-14" /> {{ '导出' }}
      </button>
      <label
        class="settings-btn-ghost wk-text-xs wk-cursor-pointer"
        :class="importingModes && 'wk-opacity-60 wk-pointer-events-none'"
      >
        <Loader2 v-if="importingModes" class="wk-w-14 wk-h-14 wk-animate-spin" />
        <Upload v-else class="wk-w-14 wk-h-14" /> {{ importingModes ? '导入中…' : '导入' }}
        <input
          type="file"
          accept="application/json,.json"
          class="wk-hidden"
          :disabled="importingModes"
          @change="onImportFile"
        />
      </label>
      <PendingSaveAction
        v-if="hubSection === 'modes' || (hubSection === 'linkage' && pendingChanges > 0)"
        :pending="pendingChanges"
        save-text="保存安防场景"
        @save="saveSecurityLayout"
        @cancel="cancelSecurityChanges"
      />
    </template>

    <template #subnav>
      <HubSubnav v-model="hubSection" :sections="hubSections" />
    </template>

    <div v-if="pendingChanges > 0" class="settings-inline-save-bar">
      <PendingSaveAction
        :pending="pendingChanges"
        save-text="保存安防场景"
        @save="saveSecurityLayout"
        @cancel="cancelSecurityChanges"
      />
    </div>

    <div v-if="hubSection === 'linkage'" class="sm-modes-stage sm-modes-stage--linkage">
      <SecurityModesLinkageSection />
    </div>

    <template #tabs>
      <div v-if="hubSection === 'modes'" class="settings-page-inset settings-page-inset--tabs">
        <OrchTabs
          v-model="activeSmTab"
          :tabs="orchTabs"
          toolbar
          class="sm-modes-tabs-head"
        />
      </div>
    </template>

    <div v-if="hubSection === 'modes'" class="sm-modes-stage">
      <FlowBand
        :steps="securityModesFlowSteps"
        class="sm-flow-band"
        band-class="sm-flow-band__shell"
        collapsible
        default-collapsed
        toggle-label="流程概览"
        :collapsed-summary="securityModesFlowSummary"
      >
        <template #stats>
          <FlowStat
            :label="'当前'"
            :value="activeModeLabel"
            tone="sky"
            val-tone="sky"
          />
          <FlowStat
            :label="'待保存'"
            :value="pendingChanges || 0"
            :tone="pendingChanges ? 'amber' : 'secondary'"
            :val-tone="pendingChanges ? 'amber' : 'secondary'"
          />
        </template>
      </FlowBand>

      <div
        class="sm-modes-workspace"
        :style="{ '--sm-accent': isEmergencyTab ? 'var(--wk-danger)' : modeAccent(activeSmTab) }"
      >
        <SecurityModesEmergencySection
          v-if="isEmergencyTab"
          embedded
          v-model:em-show-batch="emShowBatch"
          v-model:em-batch-domain="emBatchDomain"
          v-model:em-batch-service="emBatchService"
          v-model:em-batch-checked="emBatchChecked"
          :active-emergency-preset-id="activeEmergencyPresetId"
          :emergency-presets="emergencyPresets"
          :emergency-mode-summary="emergencyModeSummary"
          :emergency-brightness-track-style="emergencyBrightnessTrackStyle"
          :away-light-pool="awayLightPool"
          :light-entities-for-pool="lightEntitiesForPool"
          :all-domains="allDomains"
          :services-for-domain="servicesForDomain"
          :em-batch-entities="emBatchEntities"
          :apply-emergency-preset="applyEmergencyPreset"
          :toggle-emergency-light="toggleEmergencyLight"
          :import-away-light-pool="importAwayLightPool"
          :clear-emergency-light-pool="clearEmergencyLightPool"
          :add-emergency-action="addEmergencyAction"
          :toggle-em-check="toggleEmCheck"
          :apply-em-batch="applyEmBatch"
        />

        <SecurityModesModeCard
          v-for="mode in activeSmMode"
          :key="mode.key"
          embedded
          :mode-key="mode.key"
          :action-count="actionCount(mode)"
          :security-mode-presets="securityModePresets"
          :all-domains="allDomains"
          :mode-icon="modeIcon"
          :mode-icon-color="modeIconColor"
          :mode-bg="modeBg"
          :mode-accent="modeAccent"
          :services-for-domain="servicesForDomain"
          @apply-preset="applySecurityModePreset"
          @add-action="() => addSingleAction(mode)"
        />
      </div>
    </div>
  </PageShell>
</template>

<script setup>
import '@/modules/automation/styles/security-modes.css'
import '@/modules/settings/styles/shared-overrides-security.css'
import { ref, computed } from 'vue'
import PageShell from '@/modules/settings/components/shell/PageShell.vue'
import SecurityModesEmergencySection from '@/modules/automation/components/SecurityModesEmergencySection.vue'
import SecurityModesModeCard from '@/modules/automation/components/SecurityModesModeCard.vue'
import SecurityModesLinkageSection from '@/modules/automation/components/SecurityModesLinkageSection.vue'
import HubSubnav from '@/modules/settings/components/shared-layout/HubSubnav.vue'
import { Download, Upload, Loader2, Shield, ListChecks, Save, Radio } from '@lucide/vue'
import { useSecurityModes } from '@/modules/automation/model/security-modes'
import OrchTabs from '@/modules/settings/components/shell/OrchTabs.vue'
import PendingSaveAction from '@/modules/settings/components/shared/PendingSaveAction.vue'
import FlowBand from '@/modules/settings/components/shared-layout/FlowBand.vue'
import FlowStat from '@/modules/settings/components/shared-layout/FlowStat.vue'
import { useSettingsHubRouteSection } from '@/modules/settings/model/shared/hub'
import { useRegisterSettingsTabPending } from '@/modules/dashboard/model/layout/pending'

const props = defineProps({ activeTab: { type: String, default: 'security-modes' } })

const hubSection = ref('modes')
const importingModes = ref(false)

const hubSections = computed(() => [
  { id: 'modes', label: '场景联动', emoji: '🛡️' },
  { id: 'linkage', label: '全屋联动', emoji: '🔗' },
])

useSettingsHubRouteSection(hubSection, hubSections, {
  tabId: 'security-modes',
  activeTab: () => props.activeTab,
})

const {
  activeSmTab,
  activeSmMode,
  isEmergencyTab,
  activeEmergencyPresetId,
  emergencyPresets,
  awayLightPool,
  emergencyBrightnessTrackStyle,
  emergencyModeSummary,
  lightEntitiesForPool,
  applyEmergencyPreset,
  applySecurityModePreset,
  securityModePresets,
  toggleEmergencyLight,
  importAwayLightPool,
  clearEmergencyLightPool,
  allDomains,
  emShowBatch,
  emBatchDomain,
  emBatchService,
  emBatchChecked,
  emBatchEntities,
  toggleEmCheck,
  applyEmBatch,
  addEmergencyAction,
  orchTabs,
  modeIcon,
  modeIconColor,
  modeBg,
  modeAccent,
  servicesForDomain,
  exportModesJson,
  importModesJson,
  saveSecurityLayout,
  cancelSecurityChanges,
  pendingChanges,
  revertSecurityDraft,
} = useSecurityModes()

useRegisterSettingsTabPending('security-modes', () => pendingChanges.value > 0, revertSecurityDraft)

const activeModeLabel = computed(() => {
  const tab = orchTabs.value.find((t) => t.id === activeSmTab.value)
  return tab?.label || activeSmTab.value || '—'
})

const activeModeActionCount = computed(() => {
  if (isEmergencyTab.value) {
    const tab = orchTabs.value.find((t) => t.id === activeSmTab.value)
    return tab?.count || 0
  }
  const mode = activeSmMode.value?.[0]
  return mode?.actions?.length || 0
})

const securityModesFlowSummary = computed(() => {
  const pending = pendingChanges.value
  return `${activeModeLabel.value} · ${pending ? `${pending} 待保存` : '已同步'}`
})

const securityModesFlowSteps = computed(() => [
  {
    label: '选择场景',
    meta: activeModeLabel.value,
    icon: Shield,
    tone: 'in',
  },
  {
    label: '配置动作',
    meta: `${activeModeActionCount.value} 条联动`,
    icon: ListChecks,
    tone: 'sky',
  },
  {
    label: '保存配置',
    meta: pendingChanges.value ? `${pendingChanges.value} 待写` : '已同步',
    icon: Save,
    tone: 'mid',
  },
  {
    label: '切换生效',
    meta: '安防模式触发',
    icon: Radio,
    tone: 'out',
  },
])

function actionCount(mode) {
  return mode.actions?.length || 0
}

function addSingleAction(mode) {
  if (!mode.actions) mode.actions = []
  mode.actions.push({ entity_id: '', domain: '', service: '' })
}

async function onImportFile(e) {
  const file = e.target?.files?.[0]
  if (!file) return
  importingModes.value = true
  try {
    await importModesJson(file)
  } catch {
    // importModesJson 内部已弹出错误提示，此处静默处理
  } finally {
    importingModes.value = false
    e.target.value = ''
  }
}
</script>
