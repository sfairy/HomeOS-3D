<!-- 客户端智能充放电设置面板入口。基于 PageShell 组合 Hero（总开关/本机 ID/心跳间隔）、Pending（待配对终端列表）、Devices（充放电策略列表）三个区段，页头提供保存与取消。 -->
<template>
  <PageShell
    :active-tab="activeTab"
    tab="smart-charge"
    icon-key="plug-zap"
    accent="var(--hos-color-accent)"
    layout="single"
    page-class="smart-charge-hub"
    body-class="smart-charge-hub__body"
  >
    <template #actions>
      <PendingSaveAction
        :pending="clientPowerPendingCount"
        :saving="saving"
        save-text="保存充电配置"
        @save="save"
        @cancel="cancelChanges"
      />
    </template>

    <section class="settings-hub-section charge-hub">
      <HeroSection
        :config="config"
        :loading="loading"
        :saving="saving"
        :status-loading="statusLoading"
        :registered-count="registeredCount"
        :enabled-count="enabledCount"
        :online-count="onlineCount"
        :pending-count="pendingCount"
        :local-client-id="localClientId"
        :local-battery-hint="localBatteryHint"
        :local-needs-https-for-battery="localNeedsHttpsForBattery"
        :copy-client-id="copyClientId"
        @patch-config="(patch) => Object.assign(config, patch)"
        @refresh-status="refreshStatus"
      />

      <PendingSection
        v-if="pending.length"
        :pending="pending"
        :device-kind="deviceKind"
        :pending-card-title="pendingCardTitle"
        :pending-live-row="pendingLiveRow"
        :pending-battery-row="pendingBatteryRow"
        :pending-offline="pendingOffline"
        :battery-state="batteryState"
        :battery-percent="batteryPercent"
        :spec-chips="specChips"
        :add-client-from-pending="addClientFromPending"
        :dismiss-pending="dismissPending"
        :pending-offline-count="pendingOfflineCount"
        :dismiss-all-offline-pending="dismissAllOfflinePending"
      />

      <DevicesSection
        :config="config"
        :pending="pending"
        :loading="loading"
        :saving="saving"
        :policy-count="policyCount"
        :enabled-count="enabledCount"
        :client-live-row="clientLiveRow"
        :device-kind-for-client="deviceKindForClient"
        :client-card-title="clientCardTitle"
        :client-needs-switch="clientNeedsSwitch"
        :client-threshold-invalid="clientThresholdInvalid"
        :battery-state="batteryState"
        :battery-percent="batteryPercent"
        :spec-chips="specChips"
        :remove-client="removeClient"
        :add-empty-client="addEmptyClient"
        :add-client-from-pending="addClientFromPending"
        :save="save"
        :presence-wake-local-hint="presenceWakeLocalHint"
      />
    </section>
  </PageShell>
</template>

<script setup lang="ts">
import '@/modules/settings/styles/household-client-power-client-power.css'
import '../../model/household/household-style-loader'
import PageShell from '@/modules/settings/components/shell/PageShell.vue'
import PendingSaveAction from '@/modules/settings/components/shared/PendingSaveAction.vue'
import HeroSection from '../household-client-power/HeroSection.vue'
import PendingSection from '../household-client-power/PendingSection.vue'
import DevicesSection from '../household-client-power/DevicesSection.vue'
import { useClientPowerPanel } from '@/modules/settings/model/household-client-power/internals'

defineProps({ activeTab: { type: String, default: 'smart-charge' } })

const {
  loading,
  saving,
  statusLoading,
  config,
  pending,
  refreshStatus,
  save,
  cancelChanges,
  addClientFromPending,
  removeClient,
  addEmptyClient,
  dismissPending,
  dismissAllOfflinePending,
  localClientId,
  localBatteryHint,
  localNeedsHttpsForBattery,
  presenceWakeLocalHint,
  registeredCount,
  enabledCount,
  onlineCount,
  pendingCount,
  policyCount,
  clientLiveRow,
  pendingLiveRow,
  pendingBatteryRow,
  pendingCardTitle,
  pendingOffline,
  pendingOfflineCount,
  clientNeedsSwitch,
  clientThresholdInvalid,
  deviceKind,
  deviceKindForClient,
  clientCardTitle,
  specChips,
  batteryState,
  batteryPercent,
  copyClientId,
  clientPowerPendingCount,
} = useClientPowerPanel()
</script>

