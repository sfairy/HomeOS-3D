<!-- 组件：ActiveAutomationsSection.vue。只读：本区块不提供任何写操作。 -->
<template>
  <SettingsCard full static>
    <header class="active-auto-head">
      <div class="active-auto-head__main">
        <h3 class="active-auto-title">{{ '已生效的自动化' }}</h3>
        <p class="active-auto-hint">
          {{ '汇集 HA 自动化、本机计划任务与家规。HA 侧的配置明细不在 HomeOS，只能看到名称与开关状态。' }}
        </p>
      </div>
      <div class="active-auto-head__actions">
        <select
          v-if="availableSources.length > 1"
          v-model="sourceFilter"
          class="active-auto-filter"
          aria-label="按来源筛选自动化"
        >
          <option value="">{{ '全部来源' }}</option>
          <option v-for="source in availableSources" :key="source" :value="source">
            {{ sourceLabel(source) }}
          </option>
        </select>
        <!-- 刻意不放刷新按钮：页面头部已有一个，它同时刷新本区块（见下方 defineExpose）。同一页两个「刷新」用户不知道点哪个，也容易只刷新一半。 -->
      </div>
    </header>

    <p v-if="error" class="active-auto-alert" role="alert">{{ error }}</p>

    <p v-if="isEmpty" class="active-auto-empty">
      {{ '还没有任何自动化。可以在对话里说「每天 22:30 关客厅灯」，或到上方草案里确认一条。' }}
    </p>
    <p v-else-if="!loading && !grouped.length" class="active-auto-empty">
      {{ '当前筛选下没有自动化。' }}
    </p>

    <div v-for="group in grouped" :key="group.source" class="active-auto-group">
      <p class="active-auto-group__title">{{ `${sourceLabel(group.source)}（${group.items.length}）` }}</p>
      <ul class="active-auto-list">
        <li v-for="rule in group.items" :key="rule.id || rule.name" class="active-auto-row">
          <span class="active-auto-row__name">{{ rule.name || rule.id }}</span>
          <span v-if="rule.entityIds?.length" class="active-auto-row__meta">
            {{ `目标：${rule.entityIds.join('、')}` }}
          </span>
          <span v-if="rule.verbs?.length" class="active-auto-row__meta">
            {{ `动作：${rule.verbs.join('、')}` }}
          </span>
          <span v-if="rule.blindspots?.length" class="active-auto-row__meta active-auto-row__meta--blind">
            {{ rule.blindspots.join('；') }}
          </span>
        </li>
      </ul>
    </div>
  </SettingsCard>
</template>

<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import SettingsCard from '@/modules/settings/components/shell/SettingsCard.vue'
import { discoverAutomations } from '@/modules/automation/api/automation'
import { getApiErrorMessage } from '@/core/base/error-message'

/** `discover` 返回的规则条目（简化形状，见后端 `findings.py`）。 */
interface ActiveRule {
  id?: string
  source?: string
  name?: string
  entityIds?: string[]
  verbs?: string[]
  visibility?: string
  blindspots?: string[]
}

const loading = ref(false)
const error = ref('')
const rules = ref<ActiveRule[]>([])
const sourceFilter = ref('')

/** 来源代码 → 中文名；未知来源原样显示（后端新增来源时能被看见，而不是被吞掉）。 */
function sourceLabel(source: string): string {
  const normalized = String(source || '').toUpperCase()
  if (normalized === 'HA') return 'HA 自动化'
  if (normalized === 'AURA') return '本机计划任务 / 家规'
  return source || '其它'
}

const availableSources = computed(() => {
  const seen = new Set<string>()
  for (const rule of rules.value) seen.add(String(rule.source || 'OTHER').toUpperCase())
  return [...seen]
})

const grouped = computed(() => {
  const wanted = String(sourceFilter.value || '').toUpperCase()
  const buckets = new Map<string, ActiveRule[]>()
  for (const rule of rules.value) {
    const source = String(rule.source || 'OTHER').toUpperCase()
    if (wanted && source !== wanted) continue
    const list = buckets.get(source) ?? []
    list.push(rule)
    buckets.set(source, list)
  }
  // 固定顺序：HA 在前（外部来源），AURA 在后（本机），其余按出现顺序追加。
  const order = ['HA', 'AURA']
  return [...buckets.entries()]
    .sort((left, right) => {
      const li = order.indexOf(left[0])
      const ri = order.indexOf(right[0])
      return (li < 0 ? order.length : li) - (ri < 0 ? order.length : ri)
    })
    .map(([source, items]) => ({ source, items }))
})

const isEmpty = computed(() => !loading.value && !rules.value.length)

async function reload(): Promise<void> {
  loading.value = true
  error.value = ''
  try {
    const { data } = await discoverAutomations()
    rules.value = (data?.rules ?? []) as ActiveRule[]
  } catch (reason) {
    rules.value = []
    error.value = getApiErrorMessage(reason, '读取自动化清单失败')
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void reload()
})

// 页面头部的「刷新」通过 ref 调到这里，保证一个按钮刷新整页（草案 + 已生效规则）。本区块不再自带刷新按钮：同一页出现两个「刷新」用户不知道点哪个。
defineExpose({ reload })
</script>

<style scoped>
.active-auto-head {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wk-space-2-5);
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: var(--wk-space-2-5);
}

.active-auto-head__main {
  min-width: 0;
  flex: 1 1 260px;
}

.active-auto-title {
  margin: 0 0 var(--wk-space-0-5);
  font-size: var(--wk-fs-md);
  font-weight: 600;
}

.active-auto-hint {
  margin: 0;
  font-size: var(--wk-fs-sm);
  line-height: 1.5;
  opacity: 0.6;
}

.active-auto-head__actions {
  display: flex;
  flex-wrap: wrap;
  gap: var(--wk-space-2);
  align-items: center;
}

.active-auto-filter {
  padding: var(--wk-space-1-5) var(--wk-space-2-5);
  border-radius: var(--wk-radius-nested);
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(0, 0, 0, 0.28);
  color: inherit;
  font-size: var(--wk-fs-sm);
}

.active-auto-alert {
  margin: 0 0 var(--wk-space-2-5);
  padding: var(--wk-space-2) var(--wk-space-3);
  border-radius: var(--wk-radius-nested);
  font-size: var(--wk-fs-sm);
  color: var(--wk-danger-text);
  background: rgba(var(--wk-danger-rgb), 0.12);
  border: 1px solid rgba(var(--wk-danger-rgb), 0.35);
}

.active-auto-empty {
  margin: var(--wk-space-1) 0;
  font-size: var(--wk-fs-base);
  opacity: 0.6;
}

.active-auto-group + .active-auto-group {
  margin-top: var(--wk-space-3);
}

.active-auto-group__title {
  margin: 0 0 var(--wk-space-1-5);
  font-size: var(--wk-fs-sm);
  font-weight: 600;
  letter-spacing: 0.04em;
  opacity: 0.6;
}

.active-auto-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: var(--wk-space-1-5);
}

.active-auto-row {
  display: flex;
  flex-direction: column;
  gap: var(--wk-space-0-5);
  padding: var(--wk-space-2) var(--wk-space-3);
  border-radius: var(--wk-radius-nested);
  border: 1px solid rgba(255, 255, 255, 0.07);
  background: rgba(255, 255, 255, 0.03);
  /* 长实体 id 必须能折行，否则窄屏会把卡片撑破。 */
  overflow-wrap: anywhere;
}

.active-auto-row__name {
  font-size: var(--wk-fs-base);
  font-weight: 600;
}

.active-auto-row__meta {
  font-size: var(--wk-fs-sm);
  opacity: 0.6;
}

.active-auto-row__meta--blind {
  opacity: 0.75;
  color: var(--set-warn);
}
</style>
