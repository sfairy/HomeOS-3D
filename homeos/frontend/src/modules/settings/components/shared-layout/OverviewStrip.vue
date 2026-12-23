<!-- 设置总览条。 -->
<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { fetchConfigHealth } from '@/core/http/index'
import { useSetupChecklist } from '@/modules/system/model/system-status'
import { SETTINGS_ROUTES } from '@/core/registry/settings-route'
import { getRecentSettingsTabs } from '@/core/registry/settings-recent-tabs'
import { tabLabel } from '@/core/registry/settings-nav'
import { logger } from '@/core/base/logger'

type ConfigHealth = {
  score?: number
  haConnected?: boolean
  bindingGapCount?: number
  placeholderAutomationCount?: number
  placeholderSceneCount?: number
}

/** 最近访问的设置面板 → 深链构建（无 section 时落到面板默认页） */
const TAB_DEEP_LINKS: Record<string, () => string> = {
  favorites: () => SETTINGS_ROUTES.favorites(),
  general: () => SETTINGS_ROUTES.general(),
  params: () => SETTINGS_ROUTES.params(),
  profiles: () => SETTINGS_ROUTES.profiles(),
  'home-mode': () => SETTINGS_ROUTES.homeMode(),
  bindings: () => SETTINGS_ROUTES.bindings(),
  rooms: () => SETTINGS_ROUTES.rooms(),
  layout: () => SETTINGS_ROUTES.layout(),
  alerts: () => SETTINGS_ROUTES.alerts(),
  'security-modes': () => SETTINGS_ROUTES.securityModes(),
  voice: () => SETTINGS_ROUTES.voice(),
  agent: () => SETTINGS_ROUTES.agent(),
  diagnostics: () => SETTINGS_ROUTES.diagnostics(),
  connection: () => SETTINGS_ROUTES.connection(),
  'setup-wizard': () => SETTINGS_ROUTES.setupWizard(),
  widgets: () => SETTINGS_ROUTES.widgets(),
  embeds: () => SETTINGS_ROUTES.embeds(),
  'smart-charge': () => SETTINGS_ROUTES.smartCharge(),
  family: () => SETTINGS_ROUTES.family(),
  floating: () => SETTINGS_ROUTES.floating(),
  retention: () => SETTINGS_ROUTES.retention(),
  devices: () => SETTINGS_ROUTES.devices(),
}

const health = ref<ConfigHealth | null>(null)

const { checklist } = useSetupChecklist()

/** 最近访问设置面板（最近在前，最多 4 个） */
const recentTabs = computed(() => getRecentSettingsTabs(4).filter((id) => TAB_DEEP_LINKS[id]))

function recentTabLink(id: string) {
  return TAB_DEEP_LINKS[id]?.() ?? SETTINGS_ROUTES.general()
}

const score = computed(() => {
  const s = health.value?.score
  return typeof s === 'number' && Number.isFinite(s) ? Math.round(s) : null
})

const scoreTone = computed(() => {
  const s = score.value
  if (s == null) return 'muted'
  if (s >= 80) return 'ok'
  if (s >= 55) return 'warn'
  return 'bad'
})

const pendingChecklist = computed(() => (checklist.value?.items || []).filter((i) => !i.done).slice(0, 2))

const healthHint = computed(() => {
  const h = health.value
  if (!h) return '查看诊断与绑定缺口'
  const parts: string[] = []
  if (h.haConnected === false) parts.push('HA 未连接')
  if ((h.bindingGapCount || 0) > 0) parts.push(`${h.bindingGapCount} 项绑定缺口`)
  const ph = (h.placeholderAutomationCount || 0) + (h.placeholderSceneCount || 0)
  if (ph > 0) parts.push(`${ph} 条占位`)
  return parts.length ? parts.join(' · ') : '状态良好'
})

const checklistHint = computed(() => {
  if (!checklist.value) return '继续完成首装步骤'
  if (pendingChecklist.value.length) {
    return pendingChecklist.value.map((i) => i.label).join(' · ')
  }
  if (checklist.value.completed >= checklist.value.total) return '清单已完成'
  return '继续完成首装步骤'
})

const checklistTone = computed(() => {
  if (!checklist.value) return 'sky'
  if (checklist.value.completed >= checklist.value.total) return 'ok'
  if (checklist.value.completed === 0) return 'warn'
  return 'sky'
})

async function loadHealth() {
  try {
    const { data } = await fetchConfigHealth()
    health.value = (data || null) as ConfigHealth | null
  } catch (e) {
    logger.debug('配置健康加载失败', e)
    health.value = null
  }
}

onMounted(() => {
  void loadHealth()
})
</script>

<template>
  <section class="settings-overview-strip" aria-label="设置总览">
    <RouterLink
      class="settings-overview-tile"
      :class="`is-${scoreTone}`"
      :to="SETTINGS_ROUTES.diagnostics()"
    >
      <span class="settings-overview-tile__val">{{ score == null ? '—' : score }}</span>
      <span class="settings-overview-tile__copy">
        <span class="settings-overview-tile__label">
          {{ '配置健康' }}
          <span class="settings-overview-tile__cta">{{ '诊断' }}</span>
        </span>
        <span class="settings-overview-tile__hint">{{ healthHint }}</span>
      </span>
    </RouterLink>

    <RouterLink
      class="settings-overview-tile"
      :class="`is-${checklistTone}`"
      :to="SETTINGS_ROUTES.setupWizard()"
    >
      <span class="settings-overview-tile__val">
        {{ checklist ? `${checklist.completed}/${checklist.total}` : '—' }}
      </span>
      <span class="settings-overview-tile__copy">
        <span class="settings-overview-tile__label">
          {{ '首装清单' }}
          <span class="settings-overview-tile__cta">{{ '向导' }}</span>
        </span>
        <span class="settings-overview-tile__hint">{{ checklistHint }}</span>
      </span>
    </RouterLink>

    <!-- 最近使用：最近访问过的设置面板直达入口，降低 2-3 级导航成本 -->
    <div v-if="recentTabs.length" class="settings-overview-recent" aria-label="最近访问的设置面板">
      <span class="settings-overview-recent__label">{{ '最近使用' }}</span>
      <div class="settings-overview-recent__chips">
        <RouterLink
          v-for="id in recentTabs"
          :key="id"
          class="settings-overview-recent__chip"
          :to="recentTabLink(id)"
        >
          {{ tabLabel(id) }}
        </RouterLink>
      </div>
    </div>
  </section>
</template>

<style scoped src="@/modules/settings/styles/shared-layout-overview-strip.css"></style>
