<!--
  生活账户面板入口。基于 AccountSection 展示账户分类、绑定模式、
  可映射字段与图表字段，支持从实体推断与填充默认属性。页头链接阶梯电价并提供保存/取消。
-->
<template>
  <PageShell
    :active-tab="activeTab"
    tab="life-accounts"
    icon-key="zap"
    accent="var(--hos-color-accent)"
    layout="single"
    page-class="life-accounts-hub"
    body-class="life-accounts-hub__body"
  >
    <template #actions>
      <RouterLink
        :to="SETTINGS_ROUTES.params('pricing')"
        class="settings-btn-ghost text-xs shrink-0"
      >
        {{ '阶梯电价' }}
      </RouterLink>
      <PendingSaveAction
        :pending="pendingChanges"
        :saving="layoutSaving"
        save-text="保存生活账户"
        saving-text="同步中..."
        @save="saveLayoutConfig"
        @cancel="cancelLayoutChanges"
      />
    </template>

    <template #mobile-save>
      <PendingSaveAction
        :pending="pendingChanges"
        :saving="layoutSaving"
        save-text="保存生活账户"
        saving-text="同步中..."
        @save="saveLayoutConfig"
        @cancel="cancelLayoutChanges"
      />
    </template>

    <div v-if="pendingChanges > 0" class="settings-inline-save-bar">
      <PendingSaveAction
        :pending="pendingChanges"
        :saving="layoutSaving"
        save-text="保存生活账户"
        saving-text="同步中..."
        @save="saveLayoutConfig"
        @cancel="cancelLayoutChanges"
      />
    </div>

    <AccountSection
      v-model:category-tab="categoryTab"
      :category-tabs="categoryTabs"
      :mode-options="modeOptions"
      :active-meta="activeMeta"
      :active-mappable-fields="activeMappableFields"
      :active-chart-fields="activeChartFields"
      :composite-entity-attrs="compositeEntityAttrs"
      :energy-notice="energyBindingNotice"
      @set-binding-mode="setBindingMode"
      @fill-default-attrs="fillDefaultAttrs"
      @infer-from-entity="inferFromEntity"
    />
  </PageShell>
</template>

<script setup lang="ts">
import { RouterLink } from 'vue-router'
import PageShell from '@/features/settings/shell/PageShell.vue'
import PendingSaveAction from '@/features/settings/shared/PendingSaveAction.vue'
import AccountSection from '@/features/settings/onboarding/bindings/AccountSection.vue'
import { useSettingsLifeAccountsHub } from '@/features/settings/onboarding/bindings/index'
import { SETTINGS_ROUTES } from '@/kernel/registry/settings-route'

const props = defineProps({ activeTab: { type: String, default: 'life-accounts' } })

const {
  categoryTab,
  categoryTabs,
  modeOptions,
  activeMeta,
  activeMappableFields,
  activeChartFields,
  compositeEntityAttrs,
  pendingChanges,
  layoutSaving,
  energyBindingNotice,
  setBindingMode,
  fillDefaultAttrs,
  inferFromEntity,
  saveLayoutConfig,
  cancelLayoutChanges,
} = useSettingsLifeAccountsHub(() => props.activeTab)
</script>
<style src="../shared/bindings-theme.css"></style>
