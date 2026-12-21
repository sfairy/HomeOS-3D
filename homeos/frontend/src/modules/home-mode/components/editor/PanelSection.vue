<script setup>
import { computed, onScopeDispose } from 'vue'
import { RouterLink } from 'vue-router'
import { setHomeModePanelBridge } from '../../model/editor/index'
import { useHomeModePanel } from '../../model/panel'
import EmptyState from './EmptyState.vue'
import TabsToolbar from './TabsToolbar.vue'
import ContextBar from './ContextBar.vue'
import EditorWorkspace from './EditorWorkspace.vue'
import ApiQueryState from '@/core/ui/ApiQueryState.vue'

const props = defineProps({
  embedded: { type: Boolean, default: false },
  /** 设置页独立路由：模式 Tab 由外层同卡片渲染；为 true 时面板内不重复渲染 */
  externalModeToolbar: { type: Boolean, default: false },
})

const homeModeAccentVars = computed(() => {
  const rgb = 'var(--module-accent-home-mode-rgb, var(--wk-accent-rgb))'
  return {
    '--page-accent': 'var(--module-accent-home-mode, var(--wk-accent))',
    '--page-accent-rgb': rgb,
    '--page-accent-secondary': 'var(--module-accent-home-mode-sub, var(--wk-accent-bright))',
    '--page-accent-secondary-rgb': 'var(--module-accent-home-mode-sub-rgb, var(--wk-accent-rgb))',
    '--page-accent-bg': `rgba(${rgb}, 0.12)`,
    '--page-accent-bg-strong': `rgba(${rgb}, 0.18)`,
    '--page-accent-border': `rgba(${rgb}, 0.24)`,
    '--page-accent-glow': `rgba(${rgb}, 0.1)`,
    '--page-accent-text': 'var(--module-accent-home-mode, var(--wk-accent-text))',
  }
})

const {
  loading,
  modesLoadError,
  modeTabs,
  displayModeTabs,
  activeTab,
  activeMode,
  activeModeIds,
  activeDraft,
  activeDraftDirty,
  pendingModeChanges,
  activeSection,
  sectionTabs,
  contextLoadWarnings,
  contextPills,
  showPresetSidebar,
  modePresets,
  presetInstalling,
  actionTemplates,
  exclusiveGroupOptions,
  homeModeIconOptions,
  allDomains,
  showBatch,
  batchDomain,
  batchService,
  batchChecked,
  servicesForDomain,
  batchEntities,
  triggerTypeOptions,
  actionKindOptions,
  savedScenes,
  savedScripts,
  triggerLogs,
  execHistory,
  saving,
  acting,
  onModeReorder,
  handleSeed,
  handleCreate,
  exportModesJson,
  onImportFile,
  installPreset,
  onKindChange,
  handleDuplicate,
  handleAddAction,
  handleAddTrigger,
  handleApplyTemplate,
  toggleBatchCheck,
  onBatchDomainChange,
  applyBatch,
  cancelBatch,
  actionFocusEpoch,
  actionFocusIndex,
  triggerFocusEpoch,
  triggerFocusIndex,
  handleSave,
  handleCancelDraft,
  handleActivate,
  handleDeactivate,
  handleDelete,
  switchTab,
  focusSection,
  fetchModes,
} = useHomeModePanel()

const showModeToolbar = computed(() => !loading.value && modeTabs.value.length > 0)

setHomeModePanelBridge({
  pendingCount: pendingModeChanges,
  saving,
  onSave: handleSave,
  onCancel: handleCancelDraft,
  showModeToolbar,
  activeTab,
  displayModeTabs,
  switchTab,
  onModeReorder,
  handleSeed,
  handleCreate,
  exportModesJson,
  onImportFile,
})

onScopeDispose(() => setHomeModePanelBridge(null))
</script>

<template>
  <div
    :class="[
      'home-mode-panel',
      embedded && 'home-mode-panel--embedded',
      'wk-flex wk-flex-col wk-h-full wk-overflow-hidden',
    ]"
    :style="homeModeAccentVars"
  >
    <div
      v-if="!embedded"
      class="wk-flex wk-items-center wk-justify-between wk-px-6 wk-py-3 wk-border-b wk-border-white-6 wk-shrink-0"
    >
      <div>
        <h2 class="wk-text-sm wk-font-bold wk-text-white">{{ '家庭模式' }}</h2>
        <p class="wk-text-12-px hp-text-tertiary wk-mt-0.5">
          {{ '可视化配置设备动作与自动触发器，激活前自动快照便于恢复' }}
        </p>
        <RouterLink to="/mode-logs" class="home-mode-logs-promo">{{
          '查看模式触发日志 →'
        }}</RouterLink>
      </div>
    </div>

    <ApiQueryState
      :loading="loading"
      :error="modesLoadError"
      error-title="加载家庭模式失败"
      tone="sky"
      @retry="fetchModes"
    >
    <EmptyState
      v-if="!modeTabs.length"
      :show-preset-sidebar="showPresetSidebar"
      :mode-presets="modePresets"
      :preset-installing="presetInstalling"
      @seed="handleSeed"
      @create="handleCreate"
      @install-preset="installPreset"
    />

    <template v-else>
      <TabsToolbar
        v-if="!props.externalModeToolbar"
        :active-tab="activeTab"
        :display-mode-tabs="displayModeTabs"
        @update:active-tab="switchTab"
        @reorder="onModeReorder"
        @seed="handleSeed"
        @export="exportModesJson"
        @import="onImportFile"
        @create="handleCreate"
      />

      <ContextBar
        :context-load-warnings="contextLoadWarnings"
        :context-pills="contextPills"
        :embedded="embedded"
        @pill-click="focusSection"
      />

      <EditorWorkspace
        v-if="activeDraft"
        v-model:active-section="activeSection"
        v-model:batch-domain="batchDomain"
        v-model:batch-service="batchService"
        :active-tab="activeTab"
        :active-mode="activeMode"
        :active-mode-ids="activeModeIds"
        v-model:active-draft="activeDraft"
        :active-draft-dirty="activeDraftDirty"
        :section-tabs="sectionTabs"
        :show-preset-sidebar="showPresetSidebar"
        :mode-presets="modePresets"
        :preset-installing="presetInstalling"
        :home-mode-icon-options="homeModeIconOptions"
        :exclusive-group-options="exclusiveGroupOptions"
        :action-templates="actionTemplates"
        :show-batch="showBatch"
        :all-domains="allDomains"
        :batch-checked="batchChecked"
        :services-for-domain="servicesForDomain"
        :batch-entities="batchEntities"
        :action-kind-options="actionKindOptions"
        :saved-scenes="savedScenes"
        :saved-scripts="savedScripts"
        :trigger-type-options="triggerTypeOptions"
        :trigger-logs="triggerLogs"
        :exec-history="execHistory"
        :saving="saving"
        :acting="acting"
        :action-focus-epoch="actionFocusEpoch"
        :action-focus-index="actionFocusIndex"
        :trigger-focus-epoch="triggerFocusEpoch"
        :trigger-focus-index="triggerFocusIndex"
        :embedded="embedded"
        @apply-template="handleApplyTemplate"
        @duplicate="handleDuplicate"
        @toggle-batch="showBatch = !showBatch"
        @add-action="handleAddAction"
        @batch-domain-change="onBatchDomainChange"
        @apply-batch="applyBatch"
        @cancel-batch="cancelBatch"
        @batch-select-all="batchChecked = batchEntities().map((e) => e.eid)"
        @batch-clear="batchChecked = []"
        @toggle-batch-check="toggleBatchCheck"
        @kind-change="onKindChange"
        @add-trigger="handleAddTrigger"
        @save="handleSave"
        @cancel="handleCancelDraft"
        @activate="handleActivate"
        @deactivate="handleDeactivate"
        @delete="handleDelete"
        @install-preset="installPreset"
      />
    </template>
    </ApiQueryState>
  </div>
</template>

<style src="@/modules/home-mode/styles/editor-home-mode.css"></style>
