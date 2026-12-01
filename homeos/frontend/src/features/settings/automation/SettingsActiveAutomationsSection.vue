<!--
 * 组件：SettingsActiveAutomationsSection.vue
 *
 * 所属模块：frontend / features/settings/groups/automation
 * 职责：设置页「自动化草案」tab 内的「已生效的自动化」总览。消费
 *      `GET /automation/discover`，把 HA 自动化 / 本机计划任务 / 家规三种来源汇到一处。
 *
 * 为什么放在设置页而不是单独建页：这个接口的语义就是「看看现在都有什么在跑」，
 * 用户排查「谁在我睡觉时开了灯」的路径本来就在设置里；单开一级页没有入口价值。
 * （此前它零消费方 —— 后端早就返回这三种来源，前端从来没人读。）
 *
 * 只读：本区块不提供任何写操作。真正的改动入口是上方的草案卡片与
 * 「联动与布防设置」/「家庭模式」两个 tab。
 -->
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
        <!-- 刻意不放刷新按钮：页面头部已有一个，它同时刷新本区块（见下方 defineExpose）。
             同一页两个「刷新」用户不知道点哪个，也容易只刷新一半。 -->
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
import SettingsCard from '@/features/settings/shell/SettingsCard.vue'
import { discoverAutomations } from '@/domain/api/automation'
import { getApiErrorMessage } from '@/kernel/core/error-message'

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

// 页面头部的「刷新」通过 ref 调到这里，保证一个按钮刷新整页（草案 + 已生效规则）。
// 本区块不再自带刷新按钮：同一页出现两个「刷新」用户不知道点哪个。
defineExpose({ reload })
</script>

<style scoped>
.active-auto-head {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  align-items: flex-start;
  justify-content: space-between;
  margin-bottom: 10px;
}

.active-auto-head__main {
  min-width: 0;
  flex: 1 1 260px;
}

.active-auto-title {
  margin: 0 0 2px;
  font-size: 14px;
  font-weight: 600;
}

.active-auto-hint {
  margin: 0;
  font-size: 12px;
  line-height: 1.5;
  opacity: 0.6;
}

.active-auto-head__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}

.active-auto-filter {
  padding: 6px 10px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(0, 0, 0, 0.28);
  color: inherit;
  font-size: 12px;
}

.active-auto-alert {
  margin: 0 0 10px;
  padding: 8px 12px;
  border-radius: 10px;
  font-size: 12px;
  color: #ffb3c0;
  background: rgba(255, 55, 95, 0.12);
  border: 1px solid rgba(255, 55, 95, 0.35);
}

.active-auto-empty {
  margin: 4px 0;
  font-size: 13px;
  opacity: 0.6;
}

.active-auto-group + .active-auto-group {
  margin-top: 12px;
}

.active-auto-group__title {
  margin: 0 0 6px;
  font-size: 12px;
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
  gap: 6px;
}

.active-auto-row {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px 12px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.07);
  background: rgba(255, 255, 255, 0.03);
  /* 长实体 id 必须能折行，否则窄屏会把卡片撑破。 */
  overflow-wrap: anywhere;
}

.active-auto-row__name {
  font-size: 13px;
  font-weight: 550;
}

.active-auto-row__meta {
  font-size: 12px;
  opacity: 0.6;
}

.active-auto-row__meta--blind {
  opacity: 0.75;
  color: #fbbf24;
}
</style>
