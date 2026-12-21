<!-- 诊断面板入口。 -->
<template>
  <PageShell
    :active-tab="activeTab"
    tab="diagnostics"
    icon-key="activity"
    accent="var(--hos-color-accent)"
    layout="single"
    page-class="diagnostics-hub"
    body-class="diagnostics-hub__body"
  >
    <template #actions>
      <button type="button" class="settings-btn-accent" :disabled="loading" @click="refreshCurrentSection">
        <RefreshCw :class="['wk-w-20 wk-h-20', loading && 'wk-animate-spin']" /> {{ '刷新' }}
      </button>
      <button v-if="diag?.copyText" type="button" class="settings-btn-ghost" @click="copyDiag">
        <Copy class="wk-w-20 wk-h-20" /> {{ '复制诊断' }}
      </button>
    </template>

    <template #subnav>
      <HubSubnav v-model="section" :sections="subnavSections" nav-class="diag-top-subnav" />
    </template>

    <div
      v-if="loadError"
      class="settings-premium-empty settings-premium-empty--amber diagnostics-load-error"
    >
      <AlertCircle class="settings-premium-empty__icon" />
      <p class="settings-premium-empty__title">{{ '诊断数据加载失败' }}</p>
      <p class="settings-premium-empty__desc">{{ loadError }}</p>
      <div class="settings-premium-empty__actions">
        <button
          type="button"
          class="settings-premium-empty__btn settings-premium-empty__btn--accent"
          :disabled="loading"
          @click="refreshCurrentSection"
        >
          <RefreshCw :class="['wk-w-14 wk-h-14', loading && 'wk-animate-spin']" />
          {{ '重试' }}
        </button>
      </div>
    </div>

    <DiagnosticsOverviewSection v-if="section === 'overview'" />
    <DeviceHealthSection v-if="section === 'overview'" />
    <DiagnosticsRuntimeLogsSection v-else-if="section === 'runtime'" :active="section === 'runtime'" />
    <DiagnosticsJobsSection v-else-if="section === 'jobs'" :active="section === 'jobs'" />
    <DiagnosticsLogSection v-else-if="section === 'log'" />
  </PageShell>
</template>

<script setup lang="ts">
import '@/modules/system/styles/diagnostics-theme.css'
import { provide } from 'vue'
import { RefreshCw, Copy, AlertCircle } from '@lucide/vue'
import PageShell from '@/modules/settings/components/shell/PageShell.vue'
import HubSubnav from '@/modules/settings/components/shared-layout/HubSubnav.vue'
import DiagnosticsOverviewSection from './diagnostics/OverviewSection.vue'
import DeviceHealthSection from './diagnostics/DeviceHealthSection.vue'
import DiagnosticsRuntimeLogsSection from './diagnostics/RuntimeLogsSection.vue'
import DiagnosticsJobsSection from './diagnostics/JobsSection.vue'
import DiagnosticsLogSection from './diagnostics/LogSection.vue'
import { useDiagnosticsPanel } from '../model/diagnostics/index'
import { DIAGNOSTICS_KEY } from '../model/diagnostics/index'

defineProps({
  activeTab: { type: String, default: 'diagnostics' },
})

const panel = useDiagnosticsPanel()
provide(DIAGNOSTICS_KEY, panel)

const { section, subnavSections, loadError, loading, diag, refreshCurrentSection, copyDiag } = panel
</script>

