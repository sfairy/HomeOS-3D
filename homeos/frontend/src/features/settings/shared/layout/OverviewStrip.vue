<!-- 设置总览条。 -->
<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { fetchConfigHealth } from '@/kernel/http/index'
import { useSetupChecklist } from '../../../../domain/status/composables'
import { SETTINGS_ROUTES } from '@/kernel/registry/settings-route'
import { getRecentSettingsTabs } from '@/kernel/registry/settings-recent-tabs'
import { tabLabel } from '@/kernel/registry/settings-nav'
import { logger } from '@/kernel/core/logger'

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

<style scoped>
.settings-overview-strip {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: var(--wk-space-2);
  flex: 0 0 auto !important;
  width: 100%;
  box-sizing: border-box;
  min-height: 0;
  margin: 0 0 var(--wk-space-3);
}

.settings-overview-tile {
  display: flex;
  align-items: center;
  gap: var(--wk-space-3);
  min-width: 0;
  min-height: 52px;
  padding: var(--wk-space-2) var(--wk-space-3) var(--wk-space-2) var(--wk-space-3-5);
  border-radius: var(--wk-radius-card);
  border: 1px solid var(--wk-line);
  border-left-width: 3px;
  background: rgba(255, 255, 255, 0.04);
  text-decoration: none;
  color: inherit;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05);
  transition:
    background 0.15s ease,
    border-color 0.15s ease;
}

.settings-overview-tile:hover {
  background: rgba(255, 255, 255, 0.07);
}

.settings-overview-tile.is-ok {
  border-left-color: var(--wk-success);
  background: linear-gradient(165deg, var(--wk-success-soft) 0%, rgba(0, 0, 0, 0.22) 100%);
}

.settings-overview-tile.is-warn {
  border-left-color: var(--wk-warning);
  background: linear-gradient(165deg, var(--wk-warning-soft) 0%, rgba(0, 0, 0, 0.22) 100%);
}

.settings-overview-tile.is-bad {
  border-left-color: var(--wk-danger);
  background: linear-gradient(165deg, var(--wk-danger-soft) 0%, rgba(0, 0, 0, 0.22) 100%);
}

.settings-overview-tile.is-sky {
  border-left-color: var(--wk-info);
  background: linear-gradient(165deg, var(--wk-info-soft) 0%, rgba(0, 0, 0, 0.22) 100%);
}

.settings-overview-tile.is-muted {
  border-left-color: var(--wk-muted);
}

.settings-overview-tile__val {
  flex-shrink: 0;
  min-width: 2.2ch;
  font-size: var(--wk-fs-metric);
  font-weight: 680;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.03em;
  line-height: 1;
  color: var(--wk-ink);
}

.settings-overview-tile.is-ok .settings-overview-tile__val {
  color: var(--wk-success-text);
}

.settings-overview-tile.is-warn .settings-overview-tile__val {
  color: var(--wk-warning-text);
}

.settings-overview-tile.is-bad .settings-overview-tile__val {
  color: var(--wk-danger-text);
}

.settings-overview-tile.is-sky .settings-overview-tile__val {
  color: var(--wk-info-text);
}

.settings-overview-tile__copy {
  display: flex;
  flex-direction: column;
  gap: var(--wk-space-0-5);
  min-width: 0;
  flex: 1 1 auto;
}

.settings-overview-tile__label {
  display: flex;
  align-items: baseline;
  gap: var(--wk-space-2);
  font-size: var(--wk-fs-sm);
  font-weight: 700;
  color: var(--wk-ink-body);
  line-height: 1.2;
}

.settings-overview-tile__cta {
  font-size: var(--wk-fs-micro);
  font-weight: 700;
  color: var(--wk-accent-text);
  opacity: 0.9;
}

.settings-overview-tile:hover .settings-overview-tile__cta {
  text-decoration: underline;
}

.settings-overview-tile__hint {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--wk-fs-micro);
  font-weight: 600;
  line-height: 1.25;
  color: var(--wk-muted);
}

.settings-overview-recent {
  grid-column: 1 / -1;
  display: flex;
  align-items: center;
  gap: var(--wk-space-2-5);
  min-width: 0;
  padding: var(--wk-space-1-5) var(--wk-space-0-5) 0;
}

.settings-overview-recent__label {
  flex-shrink: 0;
  font-size: var(--wk-fs-micro);
  font-weight: 700;
  letter-spacing: 0.03em;
  color: var(--wk-muted);
}

.settings-overview-recent__chips {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wk-space-1-5);
  min-width: 0;
}

.settings-overview-recent__chip {
  padding: var(--wk-space-0-5) var(--wk-space-2-5);
  border-radius: var(--hos-radius-pill);
  border: 1px solid var(--wk-line);
  background: rgba(255, 255, 255, 0.05);
  color: var(--wk-ink-body);
  font-size: var(--wk-fs-micro);
  font-weight: 600;
  text-decoration: none;
  transition:
    background 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease;
}

.settings-overview-recent__chip:hover {
  background: rgba(255, 255, 255, 0.12);
  border-color: var(--wk-line-strong);
  color: var(--wk-ink);
}

@container hos-canvas (max-width: 900px) {
  .settings-overview-strip {
    margin-bottom: var(--wk-space-1-5);
  }
  .settings-overview-tile {
    min-height: 44px;
    padding: var(--wk-space-1-5) var(--wk-space-2-5);
    gap: var(--wk-space-2);
  }
  .settings-overview-tile__val {
    font-size: var(--wk-fs-page);
  }
  .settings-overview-tile__hint {
    display: none;
  }
  .settings-overview-recent {
    padding-top: var(--wk-space-1);
  }
}

@container hos-canvas (max-width: 640px) {
  .settings-overview-strip {
    grid-template-columns: 1fr;
  }
}
</style>
