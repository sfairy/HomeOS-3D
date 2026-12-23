<!-- 数据保留面板：各业务表历史数据保留策略 + 最近一次清理统计展示 EventLog / EnvironmentRecord / WaterRecord 等 11 张表的数据保留天数、估算数据量与最近一次清理统计（删除行数、耗时），并允许调整保留天数（1–365 天）支持批量设置：输入天数一键应用到全部表 -->
<template>
  <PageShell
    :active-tab="activeTab"
    tab="retention"
    icon-key="database"
    accent="var(--hos-color-accent)"
    layout="single"
    page-class="retention-hub"
  >
    <template #actions>
      <button type="button" class="settings-btn-accent" :disabled="loading" @click="load">
        <RefreshCw :class="['wk-w-20 wk-h-20', loading && 'wk-animate-spin']" />
        {{ '刷新' }}
      </button>
    </template>

    <SettingsEmptyState
      v-if="loadError"
      :icon="AlertCircle"
      title="数据保留信息加载失败"
      :description="loadError"
      tone="amber"
    >
      <template #actions>
        <button
          type="button"
          class="settings-premium-empty__btn settings-premium-empty__btn--accent"
          :disabled="loading"
          @click="load"
        >
          <RefreshCw :class="['wk-w-14 wk-h-14', loading && 'wk-animate-spin']" />
          {{ '重试' }}
        </button>
      </template>
    </SettingsEmptyState>

    <template v-else>
      <SettingsCard full static extra-class="retention-card">
        <div class="retention-card__head">
          <div class="retention-card__title">
            <span class="retention-card__icon">🧹</span>
            <div>
              <h3 class="retention-card__name">{{ '清理概览' }}</h3>
              <p class="retention-card__hint">
                {{ '系统每小时自动按保留天数清理历史数据，以下为最近一次执行结果' }}
              </p>
            </div>
          </div>
          <span v-if="lastCleanup" class="retention-status">
            <span class="retention-status__dot" />
            {{ `上次执行 ${formatTime(lastCleanup.at)}` }}
          </span>
        </div>

        <div v-if="lastCleanup" class="retention-stats">
          <div class="retention-stat retention-stat--hero">
            <p class="retention-stat__value">{{ lastCleanup.total.toLocaleString() }}</p>
            <p class="retention-stat__label">{{ '本次删除行数' }}</p>
          </div>
          <div class="retention-stat">
            <p class="retention-stat__value">{{ formatElapsed(lastCleanup.elapsedMs) }}</p>
            <p class="retention-stat__label">{{ '清理耗时' }}</p>
          </div>
          <div class="retention-stat">
            <p class="retention-stat__value">{{ lastCleanup.retentionDays }} 天</p>
            <p class="retention-stat__label">{{ '基准保留期' }}</p>
          </div>
          <div class="retention-stat retention-stat--muted">
            <p class="retention-stat__value">{{ formatTime(lastCleanup.at) }}</p>
            <p class="retention-stat__label">{{ '清理时间' }}</p>
          </div>
        </div>
        <div v-else class="retention-empty">
          <span class="retention-empty__icon">🪄</span>
          <p class="retention-empty__text">{{ '暂无清理记录，服务启动后首次清理将自动记录' }}</p>
        </div>
      </SettingsCard>

      <SettingsCard full static extra-class="retention-card">
        <div class="retention-card__head">
          <div class="retention-card__title">
            <span class="retention-card__icon">🗄️</span>
            <div>
              <h3 class="retention-card__name">{{ '保留策略' }}</h3>
              <p class="retention-card__hint">
                {{ '调整保留天数后点击保存，将在下一轮清理生效（1–365 天）' }}
              </p>
            </div>
          </div>
          <div class="retention-card__actions">
            <span v-if="dirty" class="retention-dirty-chip">
              {{ `已修改 ${modifiedCount} 张` }}
            </span>
            <button
              type="button"
              class="settings-btn-accent settings-btn--sm"
              :disabled="saving || !dirty"
              @click="save"
            >
              <Save :class="['wk-w-16 wk-h-16', saving && 'wk-animate-spin']" />
              {{ saving ? '保存中…' : '保存策略' }}
            </button>
          </div>
        </div>

        <!-- 批量设置工具条：一键将同一保留天数应用到全部表 -->
        <div class="retention-batch">
          <span class="retention-batch__label">{{ '批量设置全部表保留天数' }}</span>
          <div class="retention-batch__control">
            <input aria-label="批量保留天数"
              v-model.number="batchDays"
              type="number"
              min="1"
              max="365"
              step="1"
              class="retention-table__input"
              @keyup.enter="applyBatch"
            />
            <span class="retention-batch__unit">{{ '天' }}</span>
          </div>
          <button
            type="button"
            class="settings-btn-accent settings-btn--sm"
            :disabled="!batchValid"
            @click="applyBatch"
          >
            <Layers :class="['wk-w-16 wk-h-16']" />
            {{ '应用到全部' }}
          </button>
          <span class="retention-batch__meta">{{ `共 ${rows.length} 张表` }}</span>
        </div>

        <div class="retention-table">
          <div class="retention-table__head">
            <span>{{ '数据表' }}</span>
            <span>{{ '当前保留' }}</span>
            <span>{{ '数据量（估算）' }}</span>
            <span>{{ '新保留天数' }}</span>
          </div>
          <div
            v-for="row in rows"
            :key="row.key"
            class="retention-table__row"
            :class="{ 'is-modified': rowModified(row.key) }"
          >
            <div class="retention-table__main">
              <p class="retention-table__title">{{ row.label }}</p>
              <p class="retention-table__meta">{{ row.table }}</p>
            </div>
            <div class="retention-table__cell">{{ row.retentionDays }} 天</div>
            <div class="retention-table__cell retention-table__cell--rows">
              {{ formatRows(row.estimatedRows) }}
            </div>
            <div class="retention-table__cell">
              <div class="retention-table__input-wrap">
                <input aria-label="该表保留天数"
                  v-model.number="draft[row.key]"
                  type="number"
                  min="1"
                  max="365"
                  step="1"
                  class="retention-table__input"
                  :class="{ 'is-modified': rowModified(row.key) }"
                  @change="markDirty"
                />
                <span class="retention-table__input-unit">{{ '天' }}</span>
              </div>
            </div>
          </div>
          <div v-if="rows.length" class="retention-table__foot">
            <span>{{ `估算数据量合计 ${formatRows(totalEstimated)}` }}</span>
            <span v-if="dirty">{{ `待保存 ${modifiedCount} 张表` }}</span>
            <span v-else>{{ '已是最新策略' }}</span>
          </div>
        </div>
      </SettingsCard>
    </template>
  </PageShell>
</template>

<script setup>
import '../../system/model/system-style-loader'
import SettingsEmptyState from '@/modules/settings/components/shared/SettingsEmptyState.vue'
import { computed, onMounted, ref } from 'vue'
import { RefreshCw, AlertCircle, Save, Layers } from '@lucide/vue'
import PageShell from '@/modules/settings/components/shell/PageShell.vue'
import SettingsCard from '@/modules/settings/components/shell/SettingsCard.vue'
import { useChromeStore } from '../../../core/ui/chrome-store'
import { useRegisterSettingsTabPending } from '@/modules/dashboard/model/layout/pending'
import { fetchRetentionConfig, updateRetentionConfig } from '@/core/http/index'
import { getApiErrorMessage } from '@/core/base/error-message'
import { formatFullDateTime } from '@/core/format/text'

defineProps({ activeTab: { type: String, default: 'retention' } })

const chrome = useChromeStore()

const loading = ref(false)
const saving = ref(false)
const loadError = ref('')
const policies = ref([])
const lastCleanup = ref(null)
const estimatedRows = ref({})
const draft = ref({})
const dirty = ref(false)
/** 批量设置工具条输入值 */
const batchDays = ref(7)
/** 批量输入是否合法（1–365 的整数） */
const batchValid = computed(() => {
  const batchDaysValue = Number(batchDays.value)
  return Number.isInteger(batchDaysValue) && batchDaysValue >= 1 && batchDaysValue <= 365
})

// 第三参数：确认离开后按服务端策略重建草稿（真正的丢弃，而不是只清角标）
useRegisterSettingsTabPending('retention', () => dirty.value, buildDraft)

/** 表格行：策略 + 估算数据量合并 */
const rows = computed(() =>
  policies.value.map((policy) => ({
    ...policy,
    estimatedRows: estimatedRows.value?.[policy.key] ?? 0,
  })),
)

/** 已修改的表数量 */
const modifiedCount = computed(
  () => policies.value.filter((policy) => Number(draft.value[policy.key]) !== Number(policy.retentionDays)).length,
)

/** 估算数据量合计 */
const totalEstimated = computed(() =>
  Object.values(estimatedRows.value).reduce((sum, dayCount) => sum + (Number(dayCount) || 0), 0),
)

/** 该表草稿是否与当前策略不一致 */
function rowModified(key) {
  const policy = policies.value.find((candidate) => candidate.key === key)
  return !!policy && Number(draft.value[key]) !== Number(policy.retentionDays)
}

/** 用后端策略初始化草稿（仅登记可编辑天数） */
function buildDraft() {
  draft.value = Object.fromEntries(policies.value.map((policy) => [policy.key, policy.retentionDays]))
  dirty.value = false
}

function markDirty() {
  dirty.value = true
}

/** 批量应用：将输入天数写入全部表草稿 */
function applyBatch() {
  const batchDaysValue = Number(batchDays.value)
  if (!Number.isInteger(batchDaysValue) || batchDaysValue < 1 || batchDaysValue > 365) {
    chrome.notify('请输入 1–365 之间的整数天数', 'error')
    return
  }
  for (const policy of policies.value) {
    draft.value[policy.key] = batchDaysValue
  }
  batchDays.value = batchDaysValue
  dirty.value = true
  chrome.notify(`已批量设置全部表保留 ${batchDaysValue} 天，请点击保存策略生效`, 'success')
}

async function load() {
  loading.value = true
  loadError.value = ''
  try {
    const { data } = await fetchRetentionConfig()
    policies.value = data?.policies || []
    lastCleanup.value = data?.lastCleanup || null
    estimatedRows.value = data?.estimatedRows || {}
    buildDraft()
    // 批量输入预填：全部表保留天数一致时取该值，否则取事件日志当前值
    const common = new Set(policies.value.map((policy) => policy.retentionDays))
    batchDays.value =
      common.size === 1
        ? (policies.value[0]?.retentionDays ?? 7)
        : (policies.value.find((policy) => policy.key === 'eventLog')?.retentionDays ?? 7)
  } catch (err) {
    loadError.value = getApiErrorMessage(err, '加载数据保留信息失败')
  } finally {
    loading.value = false
  }
}

async function save() {
  const retention = {}
  for (const key of Object.keys(draft.value)) {
    const value = Number(draft.value[key])
    if (Number.isFinite(value)) retention[key] = value
  }
  saving.value = true
  try {
    const { data } = await updateRetentionConfig({ retention })
    policies.value = data?.policies || []
    lastCleanup.value = data?.lastCleanup || null
    estimatedRows.value = data?.estimatedRows || {}
    buildDraft()
    chrome.notify('数据保留策略已保存，下一轮清理生效', 'success')
  } catch (err) {
    chrome.notify(getApiErrorMessage(err, '保存数据保留策略失败'), 'error')
  } finally {
    saving.value = false
  }
}

function formatTime(iso) {
  if (!iso) return '-'
  return formatFullDateTime(iso) || '-'
}

function formatElapsed(ms) {
  if (ms == null || Number.isNaN(ms)) return '-'
  return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`
}

function formatRows(rowCount) {
  if (!rowCount) return '0'
  if (rowCount >= 1e6) return `${(rowCount / 1e6).toFixed(1)}M`
  if (rowCount >= 1e3) return `${(rowCount / 1e3).toFixed(1)}k`
  return String(rowCount)
}

onMounted(load)
</script>

<style scoped src="@/modules/backup/styles/retention-panel.css"></style>
