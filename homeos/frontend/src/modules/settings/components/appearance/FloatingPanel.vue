<!-- 浮动组件面板。管理浮动组件（添加/移除/显隐/编辑），并集成安防区域编辑入口（AFH 编辑器锁定、Hub Tabs、保存/取消）。 -->
<template>
  <PageShell
    :active-tab="activeTab"
    tab="floating"
    icon-key="grip"
    accent="var(--hos-color-accent)"
    layout="single"
    page-class="floating-hub"
  >
    <template #actions />

    <div class="settings-hub-section fp-hub">
      <SettingsCard full static extra-class="fp-overview-card wk-overflow-visible">
        <FloatingPanelHeaderSection
          v-model:show-add-floating="showAddFloating"
          :widget-count="floatingWidgets.length"
          :is-afh-locked="isAfhLocked"
          :floating-catalog-groups="floatingCatalogGroups"
          @toggle-afh-lock="toggleAfhLock"
          @add-widget="addFloatingWidgetByType"
        />
      </SettingsCard>

      <SettingsCard full static extra-class="fp-workspace-card wk-overflow-visible">
        <div class="fp-workspace-card__body">
          <SettingsEmptyState
            v-if="floatingWidgets.length === 0"
            :icon="Grip"
            title="暂无浮动组件"
            description="点击上方「添加组件」开始配置"
            tone="violet" />

          <div v-else class="fp-widget-list">
            <FloatingWidgetRow
              v-for="fw in floatingWidgets"
              :key="fw.id"
              v-model:open-section="openSection"
              v-model:afh-config="afhConfig"
              v-model:afh-hub-tabs="afhHubTabs"
              :fw="fw"
              :afh-edit-id="afhEditId"
              :is-afh-editor-dirty="isAfhEditorDirty"
              :get-afh-icon="getAfhIcon"
              :is-valid-floating-type="isValidFloatingType"
              :toggle-afh-editor="toggleAfhEditor"
              :toggle-floating-visible="toggleFloatingVisible"
              :remove-floating-widget-by-id="removeFloatingWidgetById"
              :add-security-zone="addSecurityZone"
              :go-security-modes="goSecurityModes"
              :save-afh-config="saveAfhConfig"
              :cancel-afh-editor="cancelAfhEditor"
            />
          </div>
        </div>
      </SettingsCard>
    </div>
  </PageShell>
</template>

<script setup lang="ts">
import '../../model/appearance/layout-panels-style-loader'
import '@/modules/settings/styles/appearance-floating-floating.css'
import { computed } from 'vue'
import { Grip } from '@lucide/vue'
import SettingsEmptyState from '@/modules/settings/components/shared/SettingsEmptyState.vue'
import PageShell from '@/modules/settings/components/shell/PageShell.vue'
import SettingsCard from '@/modules/settings/components/shell/SettingsCard.vue'
import FloatingPanelHeaderSection from '../appearance-floating/PanelHeaderSection.vue'
import FloatingWidgetRow from '../appearance-floating/WidgetRow.vue'
import { useLayoutConfigRef } from '@/modules/dashboard/model/layout/use-layout-config-ref'
import { useFloatingWidgets } from '@/modules/settings/composables/appearance/use-layout-floating'
import { useFloatingPanelDisplay } from '@/modules/settings/composables/appearance/use-layout-floating'
defineProps({ activeTab: { type: String, default: 'floating' } })

const { layoutStore, layoutConfig } = useLayoutConfigRef()

// 浮动组件相关状态与方法（编辑 id、Hub Tabs、添加/移除等）
const {
  showAddFloating,
  afhEditId,
  afhConfig,
  afhHubTabs,
  floatingWidgets,
  toggleAfhLock,
  addFloatingWidgetByType,
  toggleAfhEditor,
  cancelAfhEditor,
  isAfhEditorDirty,
  addSecurityZone,
  saveAfhConfig,
  removeFloatingWidgetById,
  getAfhIcon,
  isValidFloatingType,
  goSecurityModes,
} = useFloatingWidgets(layoutConfig)

// 浮动面板展示派生：展开区段、目录分组、切换显隐
const { openSection, floatingCatalogGroups, toggleFloatingVisible } = useFloatingPanelDisplay({
  layoutStore,
  afhEditId,
})

// AFH 编辑器是否锁定（默认锁定）
const isAfhLocked = computed(() => layoutConfig.value.isAfhLocked !== false)
</script>
