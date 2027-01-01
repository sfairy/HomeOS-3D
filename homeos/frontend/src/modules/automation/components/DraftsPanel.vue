<!-- 自动化草案：Agent 生成的预览（不写入 HA），展示触发 / 目标 / 动作 / 冲突 / 盲区 / 过期倒计时；可作废，也可在用户二次确认后生成一条本机计划任务。列表在切回本页、窗口重新获得焦点以及每 20 秒静默刷新。 -->
<template>
  <PageShell
    :active-tab="activeTab"
    tab="automation-drafts"
    icon-key="automation-drafts"
    accent="var(--hos-color-accent)"
    layout="single"
  >
    <template #actions>
      <span v-if="drafts.length" class="draft-count">{{ drafts.length }} 份</span>
      <button type="button" class="settings-btn-accent" :disabled="loading" @click="load()">
        <RefreshCw :class="['wk-w-16 wk-h-16', loading && 'wk-animate-spin']" />
        {{ '刷新' }}
      </button>
    </template>

    <div v-if="error" class="draft-alert draft-alert--danger" role="alert">{{ error }}</div>

    <!-- 已生效的自动化：discover 接口的总览，放在草案列表之前 —— 用户先想知道「现在有什么在跑」 -->
    <ActiveAutomationsSection ref="activeAutomations" />

    <div v-if="drafts.length" class="draft-intro">
      <span class="draft-intro__label">{{ '预览' }}</span>
      <span>
        {{ '草案不会写入 Home Assistant，也不会自动执行；30 分钟内有效。确认无误后可生成计划任务，或直接作废。' }}
      </span>
    </div>

    <SettingsCard v-if="loading && !drafts.length" full static>
      <div class="draft-skeleton" aria-hidden="true">
        <span class="draft-skeleton__line draft-skeleton__line--short" />
        <span class="draft-skeleton__line" />
        <span class="draft-skeleton__line draft-skeleton__line--medium" />
      </div>
      <p class="wk-mt-3 wk-text-sm wk-opacity-60">{{ '正在读取草案…' }}</p>
    </SettingsCard>

    <div v-else-if="drafts.length" class="draft-list-stack">
      <SettingsCard v-for="draft in draftRows" :key="draft.draftId" full static>
        <header class="draft-head">
          <div class="draft-head__main">
            <div class="draft-meta">
              <span :class="['draft-status', `draft-status--${statusOf(draft).tone}`]">
                {{ statusOf(draft).label }}
              </span>
              <span class="draft-meta__item">{{ `第 ${draft.revSeq} 版` }}</span>
              <span
                v-if="draft.expiresAt"
                :class="['draft-meta__item', isExpiringSoon(draft) && 'draft-meta__item--warning']"
              >
                <Timer class="wk-w-12 wk-h-12" />
                {{ expiresText(draft) }}
              </span>
              <span v-if="draft.createdAt" class="draft-meta__item" :title="new Date(draft.createdAt).toLocaleString()">
                {{ formatTime(draft.createdAt) }}
              </span>
            </div>
            <h3 class="draft-title">{{ draftTitle(draft) }}</h3>
            <p v-if="draft.rawPrompt && draft.rawPrompt !== draft.preview?.intentSummary" class="draft-raw">
              {{ `原话：${draft.rawPrompt}` }}
            </p>
          </div>
          <div class="draft-actions">
            <button
              v-if="draft.status === 'READY'"
              type="button"
              class="settings-btn-accent"
              :disabled="!canApply(draft) || applyingId === draft.draftId || discardingId === draft.draftId"
              :title="landingReason(draft) || '先确认预览，再生成一条本机计划任务'"
              @click="applyDraft(draft)"
            >
              <Play class="wk-w-16 wk-h-16" />
              {{ applyingId === draft.draftId ? '创建中…' : '确认并生成任务' }}
            </button>
            <button
              v-if="draft.status === 'READY'"
              type="button"
              class="settings-btn-ghost"
              :disabled="!canApply(draft) || exportingId === draft.draftId || applyingId === draft.draftId"
              :title="landingReason(draft) || '写进 HA 自动化：由 HA 执行，自动化列表里可见'"
              @click="exportToHa(draft)"
            >
              <Upload class="wk-w-16 wk-h-16" />
              {{ exportingId === draft.draftId ? '写入中…' : '写入 HA 自动化' }}
            </button>
            <button
              v-if="canEditTargets(draft)"
              type="button"
              class="settings-btn-ghost"
              :disabled="savingTargets || discardingId === draft.draftId"
              @click="openPicker(draft)"
            >
              <Plus class="wk-w-16 wk-h-16" />
              {{ '添加设备' }}
            </button>
            <button
              type="button"
              class="settings-btn-ghost"
              :disabled="discardingId === draft.draftId || applyingId === draft.draftId"
              @click="discard(draft)"
            >
              {{ discardingId === draft.draftId ? '作废中…' : '作废' }}
            </button>
          </div>
        </header>

        <div class="draft-body">
          <section class="draft-block">
            <p class="draft-block__label">{{ '触发与动作' }}</p>
            <p class="draft-block__primary">{{ triggerText(draft) }}</p>
            <div class="draft-chips">
              <code v-if="actionService(draft)" class="draft-chip draft-chip--mono">
                {{ actionService(draft) }}
              </code>
              <span v-else class="draft-chip draft-chip--muted">{{ '未指定动作' }}</span>
              <span v-if="timezoneOf(draft)" class="draft-chip">{{ timezoneOf(draft) }}</span>
              <span v-if="modeOf(draft)" class="draft-chip">{{ modeOf(draft) }}</span>
              <span v-if="conditionText(draft)" class="draft-chip">{{ conditionText(draft) }}</span>
            </div>
            <details v-if="draft.actionDataText" class="draft-details draft-details--tight">
              <summary>{{ '动作参数' }}</summary>
              <pre class="draft-json">{{ draft.actionDataText }}</pre>
            </details>
          </section>

          <section class="draft-block">
            <p class="draft-block__label">{{ `目标设备 · ${draft.targetList.length}` }}</p>
            <ul v-if="draft.targetList.length" class="draft-targets">
              <li v-for="(target, index) in draft.targetList" :key="`${target.entityId || target.name}-${index}`">
                <div class="draft-target__line">
                  <span class="draft-target__name">{{ target.name || '未解析目标' }}</span>
                  <span v-if="target.area" class="draft-tag">{{ target.area }}</span>
                  <span v-if="target.risk === 'HIGH'" class="draft-tag draft-tag--danger">{{ '高危' }}</span>
                  <span v-else-if="target.resolved === false" class="draft-tag draft-tag--warning">
                    {{ '未匹配' }}
                  </span>
                  <button
                    v-if="canEditTargets(draft) && draft.targetList.length > 1"
                    type="button"
                    class="draft-target__remove"
                    :disabled="savingTargets"
                    :aria-label="`移除 ${target.name || '未解析目标'}`"
                    :title="`移除 ${target.name || '未解析目标'}`"
                    @click="removeTarget(draft, target)"
                  >
                    <X class="wk-w-12 wk-h-12" />
                  </button>
                </div>
                <code v-if="target.entityId" class="draft-target__id" :title="target.entityId">
                  {{ target.entityId }}
                </code>
              </li>
            </ul>
            <p v-else class="draft-block__primary draft-block__primary--muted">{{ '未指定目标设备' }}</p>
          </section>
        </div>

        <p v-if="landingHint(draft)" class="draft-hint">
          <Info class="wk-w-16 wk-h-16 wk-shrink-0" />
          <span>{{ landingHint(draft) }}</span>
          <button
            v-if="canSplit(draft)"
            type="button"
            class="settings-btn-ghost draft-hint__action"
            :disabled="splittingId === draft.draftId"
            :title="'可选：把这条规则拆成各自独立的计划任务'"
            @click="splitDraft(draft)"
          >
            {{ splittingId === draft.draftId ? '拆分中…' : `拆成 ${resolvedTargets(draft)} 条` }}
          </button>
        </p>

        <div v-if="highRisk(draft).length" class="draft-alert draft-alert--danger">
          <p class="draft-alert__title">
            <ShieldAlert class="wk-w-16 wk-h-16" />
            {{ '高危拦截：这份草案不会进入待确认状态' }}
          </p>
          <ul class="draft-list">
            <li v-for="reason in highRisk(draft)" :key="reason">{{ reason }}</li>
          </ul>
        </div>

        <div v-if="conflictsOf(draft, 'certain').length" class="draft-alert draft-alert--danger">
          <p class="draft-alert__title">
            <TriangleAlert class="wk-w-16 wk-h-16" />
            {{ `确定性冲突 ${conflictsOf(draft, 'certain').length} 条` }}
          </p>
          <ul class="draft-list">
            <li v-for="(item, index) in conflictsOf(draft, 'certain')" :key="`certain-${index}`">
              {{ conflictText(item) }}
            </li>
          </ul>
        </div>

        <div v-if="conflictsOf(draft, 'possible').length" class="draft-alert draft-alert--warning">
          <p class="draft-alert__title">
            <TriangleAlert class="wk-w-16 wk-h-16" />
            {{ `可能冲突 ${conflictsOf(draft, 'possible').length} 条` }}
          </p>
          <ul class="draft-list">
            <li v-for="(item, index) in conflictsOf(draft, 'possible')" :key="`possible-${index}`">
              {{ conflictText(item) }}
            </li>
          </ul>
        </div>

        <footer v-if="hasDetails(draft)" class="draft-foot">
          <details v-if="conflictsOf(draft, 'unknown').length" class="draft-details">
            <summary>{{ `盲区 ${conflictsOf(draft, 'unknown').length} 条（无法静态判定）` }}</summary>
            <ul class="draft-list">
              <li v-for="(item, index) in conflictsOf(draft, 'unknown')" :key="`unknown-${index}`">
                {{ conflictText(item) }}
              </li>
            </ul>
          </details>
          <details v-if="runtimeImpact(draft).length" class="draft-details">
            <summary>{{ '运行与重启影响' }}</summary>
            <ul class="draft-list">
              <li v-for="line in runtimeImpact(draft)" :key="line">{{ line }}</li>
            </ul>
          </details>
        </footer>
      </SettingsCard>
    </div>

    <SettingsCard v-else full static>
      <div class="draft-empty">
        <ListChecks class="wk-w-20 wk-h-20 wk-mt-0.5 wk-opacity-70" />
        <div class="wk-min-w-0">
          <p class="wk-font-semibold">{{ '暂无草案' }}</p>
          <p class="wk-mt-1 wk-text-sm wk-opacity-70">
            {{ '对智能管家说「帮我做一个每天十点关客厅灯的自动化」，它会先生成预览，出现在这里。' }}
          </p>
          <p class="wk-mt-2 wk-text-xs wk-opacity-55">
            {{ '草案 30 分钟内有效；生成计划任务后才会真正生效。' }}
          </p>
        </div>
      </div>
    </SettingsCard>

    <EntityPickModal
      v-if="picker.open"
      :key="picker.draftId || 'picker'"
      :is-open="picker.open"
      :domain="picker.domain"
      :domain-label="picker.label"
      :initial-ids="picker.ids"
      standalone
      @close="closePicker"
      @save="onTargetsPicked"
    />
  </PageShell>
</template>

<script setup>
import { computed, defineAsyncComponent, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref } from 'vue'
import { Info, ListChecks, Play, Plus, RefreshCw, ShieldAlert, Timer, TriangleAlert, Upload, X } from '@lucide/vue'
import PageShell from '@/core/ui/shell/PageShell.vue'
import SettingsCard from '@/core/ui/shell/SettingsCard.vue'
import ActiveAutomationsSection from '@/modules/automation/components/ActiveAutomationsSection.vue'
import { useChromeStore } from '../../../core/state/chrome-store'
import {
  applyAutomationDraft,
  exportAutomationDraftToHa,
  deleteAutomationDraft,
  listAutomationDrafts,
  setAutomationDraftTargets,
  splitAutomationDraft,
} from '@/modules/automation/api/automation'
import { getApiErrorMessage } from '@/core/base/error-message'
// 判定类逻辑（能否落地 / 冲突计数 / 确认文案）与联动中心共用同一份，两处各写一遍会让同一个草案在两个页面显示不同的可用性。
import {
  actionService,
  applyConfirmMessage,
  canApply,
  canEditTargets,
  canSplit,
  conflictText,
  conflictsOf,
  draftTitle,
  highRisk,
  landingReason,
  resolvedTargets,
  runtimeImpact,
  targetDomain,
  targetsOf,
  triggerText,
  triggersOf,
} from '@/modules/automation/model/draft-actions'

/** 实体选择器按需加载：它只在点「添加设备」时才需要。 */
const EntityPickModal = defineAsyncComponent(async () => (await import('@/modules/entities/index')).EntityPickModal)

defineProps({ activeTab: { type: String, default: 'automation-drafts' } })

const POLL_INTERVAL_MS = 20_000
const EXPIRING_SOON_MS = 5 * 60_000
const STATUS_META = {
  READY: { label: '待确认', tone: 'ready' },
  CLARIFYING: { label: '待补充', tone: 'clarifying' },
  BLOCKED: { label: '已拦截', tone: 'blocked' },
  APPLIED: { label: '已生成任务', tone: 'ready' },
  EXPIRED: { label: '已过期', tone: 'muted' },
  SUPERSEDED: { label: '已被替代', tone: 'muted' },
  DISCARDED: { label: '已作废', tone: 'muted' },
}

const chrome = useChromeStore()

/** 「已生效的自动化」区块：页面头部的刷新会连带刷新它（见 load）。 */
const activeAutomations = ref(null)
const loading = ref(false)
const error = ref('')
const drafts = ref([])
const discardingId = ref('')
const applyingId = ref('')
/** 正在「写入 HA 自动化」的草案 id（与 applyingId 分开：两个动作互不阻塞提示） */
const exportingId = ref('')
const splittingId = ref('')
const savingTargets = ref(false)
/** 目标设备选择器状态：draftId 为空表示关闭。 */
const picker = ref({ open: false, draftId: '', ids: [], domain: 'light', label: '设备' })
const now = ref(Date.now())

let pollTimer = null
let tickTimer = null
let activatedOnce = false

function formatTime(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '—'
  // 只显示「月/日 时:分」：完整时间在悬停提示里，避免挤占状态行
  return date.toLocaleString(undefined, {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function statusOf(draft) {
  return STATUS_META[draft.status] || { label: draft.status || '未知', tone: 'muted' }
}

function expiresText(draft) {
  if (!draft.expiresAt) return '无过期时间'
  const remaining = new Date(draft.expiresAt).getTime() - now.value
  if (Number.isNaN(remaining)) return '无过期时间'
  if (remaining <= 0) return '已过期'
  const minutes = Math.floor(remaining / 60_000)
  const seconds = Math.floor((remaining % 60_000) / 1000)
  return minutes > 0 ? `${minutes} 分 ${seconds} 秒后过期` : `${seconds} 秒后过期`
}

function isExpiringSoon(draft) {
  if (!draft.expiresAt) return false
  const remaining = new Date(draft.expiresAt).getTime() - now.value
  return Number.isFinite(remaining) && remaining > 0 && remaining <= EXPIRING_SOON_MS
}

function timezoneOf(draft) {
  return draft.preview?.triggerAndConditionSpec?.timezone || ''
}

function modeOf(draft) {
  const mode = draft.preview?.triggerAndConditionSpec?.mode
  if (!mode || mode === 'single') return ''
  return mode === 'restart' ? '可重复触发' : `模式 ${mode}`
}

function actionData(draft) {
  const data = draft.spec?.action?.data
  if (!data || typeof data !== 'object' || !Object.keys(data).length) return ''
  try {
    return JSON.stringify(data, null, 2)
  } catch {
    return ''
  }
}

function hasDetails(draft) {
  return conflictsOf(draft, 'unknown').length > 0 || runtimeImpact(draft).length > 0
}

/** 渲染用的预计算行：actionDataText 内部做 JSON.stringify、targetList 每行模板要用多次，随 drafts 变化算一次即可。 */
const draftRows = computed(() =>
  drafts.value.map((draft) => ({
    ...draft,
    actionDataText: actionData(draft),
    targetList: targetsOf(draft),
  })),
)

/** 这份草案能否一键生成计划任务。 */
function openPicker(draft) {
  const domain = targetDomain(draft)
  picker.value = {
    open: true,
    draftId: draft.draftId,
    ids: targetsOf(draft)
      .map((target) => target.entityId)
      .filter(Boolean),
    domain,
    label: domain === 'other' ? '设备' : `${domain} 设备`,
  }
}

function closePicker() {
  picker.value = { ...picker.value, open: false, draftId: '' }
}

async function saveTargets(draftId, entityIds, successText) {
  if (!entityIds.length) {
    chrome.notify('至少要保留一个目标设备', 'warning')
    return
  }
  savingTargets.value = true
  try {
    const { data } = await setAutomationDraftTargets(draftId, entityIds)
    await load({ silent: true })
    if (data?.status === 'BLOCKED') {
      chrome.notify('更新后命中高危设备，草案已被拦截', 'error')
    } else {
      chrome.notify(successText, 'success')
    }
  } catch (e) {
    const message = getApiErrorMessage(e, '更新目标设备失败')
    error.value = message
    chrome.notify(message, 'error')
  } finally {
    savingTargets.value = false
  }
}

async function onTargetsPicked(entityIds) {
  const draftId = picker.value.draftId
  closePicker()
  if (!draftId) return
  await saveTargets(draftId, entityIds, '目标设备已更新')
}

async function removeTarget(draft, target) {
  if (savingTargets.value) return
  const remaining = targetsOf(draft)
    .map((item) => item.entityId)
    .filter((id) => id && id !== target.entityId)
  const label = target.name || '未解析目标'
  const confirmed = await chrome.confirm(`移除「${label}」后，这条草案只控制剩下的设备。`, '移除目标设备', {
    confirmText: '移除',
    cancelText: '取消',
    type: 'danger',
  })
  if (!confirmed) return
  await saveTargets(draft.draftId, remaining, `已移除「${label}」`)
}

function landingHint(draft) {
  // 待补充的草案也把原因说清楚，否则只剩一个「待补充」标签无从下手
  if (draft.status !== 'READY' && draft.status !== 'CLARIFYING') return ''
  const reason = landingReason(draft)
  if (reason) return reason
  const certain = conflictsOf(draft, 'certain').length
  if (certain) return `生成前需要确认 ${certain} 条确定性冲突。`
  const count = resolvedTargets(draft)
  if (count > 1) return `到点会依次控制 ${count} 台设备；每台仍单独走权限与高危校验。`
  return ''
}

async function load({ silent = false } = {}) {
  if (!silent) loading.value = true
  // 页面头部那一个「刷新」要刷新整页：草案列表 + 下方「已生效的自动化」。两处各有按钮时用户会只点一个、以为已经全刷过了。
  const activeReload = activeAutomations.value?.reload?.()
  try {
    const { data } = await listAutomationDrafts()
    drafts.value = data?.items || []
    error.value = ''
  } catch (e) {
    error.value = getApiErrorMessage(e, '读取草案失败')
  } finally {
    if (!silent) loading.value = false
  }
  // 等它一起收尾，避免按钮先停转、下方区块还在读。
  if (activeReload) await activeReload.catch(() => undefined)
}

async function discard(draft) {
  const confirmed = await chrome.confirm('作废后这份草案会立即从列表移除，且不能恢复。', '作废自动化草案', {
    confirmText: '作废',
    cancelText: '取消',
    type: 'danger',
  })
  if (!confirmed) return
  discardingId.value = draft.draftId
  try {
    await deleteAutomationDraft(draft.draftId)
    drafts.value = drafts.value.filter((item) => item.draftId !== draft.draftId)
    chrome.notify('草案已作废', 'success')
  } catch (e) {
    chrome.notify(getApiErrorMessage(e, '作废失败'), 'error')
  } finally {
    discardingId.value = ''
  }
}

async function splitDraft(draft) {
  if (splittingId.value) return
  const lines = targetsOf(draft)
    .map((target) => target.name || '未解析目标')
    .filter(Boolean)
  const confirmed = await chrome.confirm(
    `会按目标拆成 ${lines.length} 条单目标草案（${lines.join('、')}），原草案作废；拆出的每条可单独确认生成计划任务。`,
    '拆分为多条草案',
    { confirmText: '拆分', cancelText: '取消', type: 'warning' },
  )
  if (!confirmed) return
  splittingId.value = draft.draftId
  try {
    const { data } = await splitAutomationDraft(draft.draftId)
    chrome.notify(`已拆成 ${data?.items?.length || lines.length} 条草案`, 'success')
    await load({ silent: true })
  } catch (e) {
    const message = getApiErrorMessage(e, '拆分失败')
    error.value = message
    chrome.notify(message, 'error')
  } finally {
    splittingId.value = ''
  }
}

async function applyDraft(draft) {
  if (applyingId.value || !canApply(draft)) return
  const confirmed = await chrome.confirm(applyConfirmMessage(draft), '确认并生成计划任务', {
    confirmText: '确认生成',
    cancelText: '取消',
    type: 'warning',
  })
  if (!confirmed) return
  applyingId.value = draft.draftId
  try {
    const { data } = await applyAutomationDraft(draft.draftId, conflictsOf(draft, 'certain').length > 0)
    const name = data?.task?.name || draftTitle(draft)
    drafts.value = drafts.value.filter((item) => item.draftId !== draft.draftId)
    chrome.notify(`已创建计划任务「${name}」`, 'success')
  } catch (e) {
    const message = getApiErrorMessage(e, '生成计划任务失败')
    error.value = message
    chrome.notify(message, 'error')
  } finally {
    applyingId.value = ''
  }
}

/** 把草案写进 HA 自动化（由 HA 执行，自动化列表里可见、换机后仍在）。`automationId` 由草案派生，重复点击是覆盖同一条。 */
async function exportToHa(draft) {
  if (exportingId.value || !canApply(draft)) return
  const confirmed = await chrome.confirm(
    '这条规则会写进 Home Assistant 的自动化配置，之后由 HA 自己执行（不再是 HomeOS 计划任务）。重复导出会覆盖同一条自动化。继续？',
    '写入 HA 自动化',
    { confirmText: '写入 HA', cancelText: '取消', type: 'warning' },
  )
  if (!confirmed) return
  exportingId.value = draft.draftId
  try {
    const { data } = await exportAutomationDraftToHa(draft.draftId, conflictsOf(draft, 'certain').length > 0)
    chrome.notify(`已写入 HA 自动化「${data?.automation?.alias || draftTitle(draft)}」`, 'success')
    await load({ silent: true })
  } catch (e) {
    const message = getApiErrorMessage(e, '写入 HA 自动化失败')
    error.value = message
    chrome.notify(message, 'error')
  } finally {
    exportingId.value = ''
  }
}

function clearTimers() {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
  if (tickTimer) {
    clearInterval(tickTimer)
    tickTimer = null
  }
}

function onVisibilityChange() {
  if (document.hidden) {
    clearTimers()
    return
  }
  startTimers()
  void load({ silent: true })
}

function stopTimers() {
  clearTimers()
  document.removeEventListener('visibilitychange', onVisibilityChange)
}

function startTimers() {
  stopTimers()
  if (document.hidden) return
  tickTimer = setInterval(() => {
    now.value = Date.now()
  }, 1000)
  // 草案由 Agent 在对话里创建：停留在本页时也要能自动看到新草案，不必反复点刷新。
  pollTimer = setInterval(() => load({ silent: true }), POLL_INTERVAL_MS)
  document.addEventListener('visibilitychange', onVisibilityChange)
}

onMounted(() => {
  now.value = Date.now()
  startTimers()
  load()
})

onActivated(() => {
  // 首次挂载时 mounted 已加载过一次；keep-alive 缓存后再次切回来需要重新拉取。
  if (activatedOnce) load({ silent: true })
  activatedOnce = true
  startTimers()
})

onDeactivated(() => {
  stopTimers()
})

onBeforeUnmount(() => {
  stopTimers()
})
</script>

<style scoped src="@/modules/automation/styles/drafts.css"></style>
