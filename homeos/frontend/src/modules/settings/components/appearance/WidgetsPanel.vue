<!-- 微件面板。管理侧栏/仪表盘/右侧面板微件的添加/移除/显隐/排序/配置，集成高度配置、Hero 轮播编辑、快捷按钮配置与自定义 HTML 草案。 -->
<template>
  <PageShell
    :active-tab="activeTab"
    tab="widgets"
    icon-key="puzzle"
    accent="var(--hos-color-accent)"
    layout="single"
    page-class="widgets-hub"
    body-class="widgets-hub__body"
  >
    <template #actions />

    <HubSection
      v-model:show-add-widget="showAddWidget"
      :sidebar-widget-groups="sidebarWidgetGroups"
      :dashboard-widget-groups="dashboardWidgetGroups"
      :right-panel-widgets="rightPanelWidgets"
      :widget-edit-id="widgetEditId"
      :height-edit-id="heightEditId"
      :height-draft="heightDraft"
      :height-preset="heightPreset"
      :quick-button-options="quickButtonOptions"
      :max-quick-buttons="maxQuickButtons"
      :quick-selected-count="quickSelectedCount"
      :quick-buttons-full="quickButtonsFull"
      :is-quick-button-on="isQuickButtonOn"
      :quick-button-order="quickButtonOrder"
      @add-widget="addWidget"
      @open-config="openWidgetConfig"
      @open-height="openHeightConfig"
      @move="moveWidget"
      @toggle-visible="toggleWidgetVisible"
      @delete="deleteWidget"
      @save-config="saveWidgetConfig"
      @reset-height="resetHeightConfig"
      @save-height="saveHeightConfig"
      @toggle-quick-button="toggleQuickButton"
      @update-height-draft="heightDraft = $event"
    />
  </PageShell>
</template>

<script setup lang="ts">
import '../../model/appearance/layout-panels-style-loader'
import '@/modules/settings/styles/appearance-widgets-widgets.css'
import { computed, provide } from 'vue'
import PageShell from '@/modules/settings/components/shell/PageShell.vue'
import HubSection from '../appearance-widgets/HubSection.vue'
import { useLayoutConfigRef } from '@/modules/dashboard/model/layout/use-layout-config-ref'
import { usePanelWidgets } from '@/modules/settings/composables/appearance/use-layout'
import {
  useQuickButtonConfig,
  toggleWidgetVisible,
  WIDGET_PANEL_CONFIG_KEY,
} from '@/modules/settings/composables/appearance/use-layout'

defineProps({ activeTab: { type: String, default: 'widgets' } })

const { layoutConfig } = useLayoutConfigRef()

// 右侧面板微件列表（双向读写 layoutConfig.rightPanelWidgets）
const rightPanelWidgets = computed({
  get: () => layoutConfig.value.rightPanelWidgets || [],
  set: (v) => {
    layoutConfig.value.rightPanelWidgets = v
  },
})

// 微件相关状态与方法（分组、编辑 id、高度配置等）
const {
  sidebarWidgetGroups,
  dashboardWidgetGroups,
  showAddWidget,
  widgetEditId,
  widgetConfig,
  heightEditId,
  heightDraft,
  heightPreset,
  openHeightConfig,
  saveHeightConfig,
  resetHeightConfig,
  openWidgetConfig,
  saveWidgetConfig,
  addWidget,
  deleteWidget,
  moveWidget,
} = usePanelWidgets(rightPanelWidgets)

// 向子组件 provide 微件配置
provide(WIDGET_PANEL_CONFIG_KEY, widgetConfig)

// 快捷按钮配置（选项、上限、选中数、是否已满、顺序、切换）
const {
  quickButtonOptions,
  maxQuickButtons,
  quickSelectedCount,
  quickButtonsFull,
  isQuickButtonOn,
  quickButtonOrder,
  toggleQuickButton,
} = useQuickButtonConfig(widgetConfig)
</script>
