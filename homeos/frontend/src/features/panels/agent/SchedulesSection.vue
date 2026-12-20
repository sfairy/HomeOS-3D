<!-- 智能管家「计划任务」区段：一次性 / 每天 / cron 定时执行设备动作。列表与执行日志走独立即时 CRUD（不进布局保存），因此不参与设置页的 pending 计算。 -->
<template>
  <section class="settings-hub-section">
    <SettingsCard static extra-class="agent-scene-voice-workspace">
      <CardIntro
        :icon="CalendarClock"
        icon-class="agent-icon--model"
        orb-class="agent-orb--model"
        eyebrow="计划任务"
        :description="'到点或按周期执行一个设备动作。执行时仍走实体 ACL、服务白名单与高危拦截；创建者身份被收回时任务只会失败并记录，不会提权执行。'"
      >
        <template #actions>
          <button
            type="button"
            class="settings-btn-ghost wk-shrink-0"
            :disabled="loading"
            @click="refresh"
          >
            {{ loading ? '刷新中…' : '刷新' }}
          </button>
        </template>
      </CardIntro>

      <p v-if="message" class="agent-band-hint" :class="{ 'agent-band-hint--meta': !messageOk }">
        {{ message }}
      </p>

      <div class="agent-model-body">
        <div class="agent-split">
          <div class="agent-split__main">
        <SectionHead
          :title="editingId ? '编辑任务' : '新建任务'"
          eyebrow="定时"
          description="一次性用延迟分钟；周期用 HH:MM 或 5 段 cron"
          bordered
        />

        <div class="settings-form-grid settings-form-grid--2 agent-form-block">
          <div>
            <label class="settings-form-label wk-mb-1.5">任务名称</label>
            <input aria-label="任务名称" v-model="form.name" class="settings-field" type="text" placeholder="每天 22 点关客厅灯" />
          </div>
          <div>
            <label class="settings-form-label wk-mb-1.5">执行方式</label>
            <HosSelect v-model="form.scheduleType" variant="settings" block :searchable="false">
              <option value="RECURRING">每天 / 周期</option>
              <option value="ONCE">一次性</option>
            </HosSelect>
          </div>
          <div v-if="form.scheduleType === 'RECURRING'">
            <label class="settings-form-label wk-mb-1.5">每天时间</label>
            <input aria-label="每天时间" v-model="form.time" class="settings-field" type="time" :disabled="!!form.cron.trim()" />
          </div>
          <div v-else>
            <label class="settings-form-label wk-mb-1.5">多少分钟后执行</label>
            <input aria-label="多少分钟后执行" v-model.number="form.delayMinutes" class="settings-field" type="number" min="0" max="10080" />
          </div>
          <div v-if="form.scheduleType === 'RECURRING'">
            <label class="settings-form-label wk-mb-1.5">cron（可选，优先于上面的时间）</label>
            <input aria-label="cron（可选，优先于上面的时间）"
              v-model="form.cron"
              class="settings-field"
              type="text"
              placeholder="0 7 * * 1-5（工作日 7 点）"
            />
            <p class="agent-band-hint wk-mt-2">5 段：分 时 日 月 周；留空则用左边的每天时间</p>
          </div>
          <div v-if="!lockedAction">
            <label class="settings-form-label wk-mb-1.5">目标设备</label>
            <EntityMultiSelect
              v-model="form.entities"
              placeholder="搜索并选择一个设备…"
              :max-selection="1"
            />
          </div>
          <div v-if="lockedAction" class="agent-sched-locked">
            <label class="settings-form-label wk-mb-1.5">执行动作</label>
            <p class="agent-sched-locked__text">{{ lockedAction }}</p>
            <p class="agent-band-hint wk-mt-2">
              这条任务的目标不是设备（场景 / 家庭模式由语音创建），这里只改时间与名称。
            </p>
          </div>
          <div v-if="!lockedAction">
            <label class="settings-form-label wk-mb-1.5">动作</label>
            <HosSelect v-model="form.service" variant="settings" block :searchable="false">
              <option value="turn_off">关闭</option>
              <option value="turn_on">打开</option>
              <option value="toggle">切换</option>
            </HosSelect>
          </div>
        </div>
        <p class="agent-band-hint">
          cron 表达式可直接在对话里说「工作日早上 7 点开窗帘」，管家会自动换算。
        </p>
        <div class="agent-sched-actions">
          <button v-if="editingId" type="button" class="settings-btn-ghost" @click="cancelEdit">
            取消编辑
          </button>
          <button
            type="button"
            class="settings-btn-accent"
            :disabled="creating || (!lockedAction && !form.entities.length)"
            @click="submit"
          >
            {{ creating ? '保存中…' : editingId ? '保存修改' : '创建任务' }}
          </button>
        </div>
          </div>

          <div class="agent-split__side">
        <SectionHead
          title="任务列表"
          eyebrow="运行中"
          description="一次性任务执行后自动停用"
          bordered
          class="agent-section-gap"
        />

        <p v-if="!tasks.length" class="agent-band-hint">还没有计划任务。</p>
        <ul v-else class="agent-sched-list">
          <li v-for="task in tasks" :key="task.id" class="agent-sched-row">
            <div class="agent-sched-row__main">
              <span class="agent-sched-row__name">{{ task.name }}</span>
              <span class="agent-sched-row__meta">
                {{ taskTargetLabel(task) }} · {{ scheduleLabel(task) }} · 下次 {{ formatTime(task.nextRunAt) }}
                <template v-if="task.lastStatus">
                  · 上次 {{ statusLabel(task.lastStatus) }}
                </template>
              </span>
              <span v-if="task.lastError" class="agent-sched-row__err">{{ task.lastError }}</span>
              <span class="agent-sched-row__meta">最后修改：{{ editorName(task.updatedBy) }}</span>
            </div>
            <div class="agent-sched-row__side">
              <button type="button" class="settings-btn-ghost" @click="startEdit(task)">编辑</button>
              <button
                type="button"
                class="settings-btn-ghost"
                :disabled="runningId === task.id"
                :title="'立刻执行一次，不改变下次执行时间'"
                @click="runNow(task)"
              >
                {{ runningId === task.id ? '执行中…' : '执行一次' }}
              </button>
              <button
                type="button"
                class="settings-btn-ghost"
                @click="toggle(task.id, !task.enabled)"
              >
                {{ task.enabled ? '停用' : '启用' }}
              </button>
              <button type="button" class="settings-btn-ghost" @click="loadLogs(task.id)">
                日志
              </button>
              <button type="button" class="settings-btn-ghost" @click="remove(task.id)">删除</button>
            </div>
          </li>
        </ul>

        <div v-if="logs.length" class="agent-sched-logs">
          <SectionHead
            title="最近执行"
            eyebrow="日志"
            :description="logHeader"
            bordered
            class="agent-section-gap"
          />
          <ul class="agent-sched-list">
            <li v-for="log in logs" :key="log.id" class="agent-sched-row">
              <div class="agent-sched-row__main">
                <span class="agent-sched-row__name">
                  {{ statusLabel(log.status) }} · {{ formatTime(log.startedAt) }}
                </span>
                <span v-if="log.message" class="agent-sched-row__meta">{{ log.message }}</span>
              </div>
            </li>
          </ul>
        </div>
          </div>
        </div>
      </div>
    </SettingsCard>
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue'
import { CalendarClock } from '@lucide/vue'
import HosSelect from '@/features/entity/entity-select/HosSelect.vue'
import EntityMultiSelect from '@/features/entity/entity-multi-select/EntityMultiSelect.vue'
import SettingsCard from '@/features/settings/shell/SettingsCard.vue'
import CardIntro from '@/features/settings/shell/CardIntro.vue'
import SectionHead from '@/features/settings/shared/layout/SectionHead.vue'
import { getApiErrorMessage } from '@/kernel/core/error-message'
import { createFetchSequence } from '@/kernel/core/browser'
import { formatFullDateTime } from '@/kernel/format/text'
import {
  createAgentSchedule,
  deleteAgentSchedule,
  listAgentScheduleLogs,
  listAgentSchedules,
  runAgentScheduleNow,
  toggleAgentSchedule,
  updateAgentSchedule,
  type AgentActorSnapshot,
  type AgentScheduleLog,
  type AgentSchedulePayload,
  type AgentScheduledTask,
  type AgentScheduleWriteResult,
} from '@/domain/api/agent'

const loading = ref(false)
const creating = ref(false)
/** 非空表示正在编辑该条计划任务 */
const editingId = ref('')
const message = ref('')
const messageOk = ref(true)
const tasks = ref<AgentScheduledTask[]>([])
const logs = ref<AgentScheduleLog[]>([])
const logTaskName = ref('')
/** 日志请求序号：重复点击不同任务时丢弃过期响应。 */
const logsSeq = createFetchSequence()
/** 正在「执行一次」的任务 id（同一时间只跑一条，避免连点） */
const runningId = ref('')
/** 非设备任务（场景 / 家庭模式）的原始动作。这类任务由语音创建，表单只能改名称与时间；重存时要把原动作原样带回，否则会被写成 ``control_device`` + 空 entity_id，等于把任务改坏。 */
const lockedAction = ref<{ label: string; tool: string; args: Record<string, unknown> } | null>(null)

const form = reactive({
  name: '',
  scheduleType: 'RECURRING' as 'ONCE' | 'RECURRING',
  time: '22:00',
  cron: '',
  delayMinutes: 10,
  entities: [] as string[],
  service: 'turn_off',
})

const logHeader = computed(() => (logTaskName.value ? `任务「${logTaskName.value}」最近 20 条` : '最近 20 条'))

function scheduleLabel(task: AgentScheduledTask): string {
  if (task.scheduleType === 'RECURRING') {
    return task.cron ? `周期 ${task.cron}` : '周期'
  }
  return `一次性 ${formatTime(task.runAt)}`
}

/** 场景 / 家庭模式任务的展示文案；设备任务返回 null（表单走设备选择器）。这类任务只能由语音创建（设置页没有场景 / 模式选择器），但它们会出现在同一个列表里：不认出来就会在「编辑 → 保存」时被改写成 ``control_device`` + 空 entity_id。 */
function describeNonDeviceAction(
  actionTool: string,
  args: Record<string, unknown>,
): { label: string; tool: string; args: Record<string, unknown> } | null {
  if (actionTool === 'activate_scene') {
    // 场景没名字时给占位文案：`scene.xxx` 这类实体 ID 对用户没有语义。
    const name = String(args.scene || '未命名场景')
    return { label: `激活场景「${name}」`, tool: actionTool, args }
  }
  if (actionTool === 'activate_home_mode') {
    return { label: `切换到家庭模式「${String(args.name || '未命名模式')}」`, tool: actionTool, args }
  }
  if (actionTool === 'send_notification') {
    const text = String(args.message || '').trim()
    return { label: text ? `提醒：${text}` : '提醒消息', tool: actionTool, args }
  }
  return null
}

/** 列表里「这条任务到底做什么」：设备动作 / 场景 / 家庭模式 */
function taskTargetLabel(task: AgentScheduledTask): string {
  const nonDevice = describeNonDeviceAction(task.actionTool, task.actionArgs ?? {})
  if (nonDevice) return nonDevice.label
  const args = task.actionArgs ?? {}
  const entity = typeof args.entity_id === 'string' ? args.entity_id : ''
  const service = typeof args.service === 'string' ? args.service : ''
  return [entity, service].filter(Boolean).join(' ') || task.actionTool || '未设置动作'
}

function statusLabel(status: string): string {
  if (status === 'success') return '成功'
  if (status === 'skipped') return '已跳过'
  if (status === 'failed') return '失败'
  return status || '未执行'
}

function formatTime(raw: string | null): string {
  if (!raw) return '—'
  const text = String(raw).replace(' ', 'T')
  const date = new Date(text.endsWith('Z') ? text : `${text}Z`)
  if (Number.isNaN(date.getTime())) return raw
  return formatFullDateTime(date)
}

function setMessage(text: string, ok: boolean) {
  message.value = text
  messageOk.value = ok
}

/** 展示「最后修改者」；系统写入（空快照）显示为系统 */
function editorName(snapshot?: AgentActorSnapshot): string {
  return snapshot?.username || snapshot?.userId || '系统'
}

/** 把 ``0 22 * * *`` 这类整点 cron 还原成时间选择器能显示的值 */
function cronToTime(cron: string): string {
  const match = /^0 (\d{1,2}) \* \* \*$/.exec(cron.trim())
  if (!match) return ''
  return `${match[1].padStart(2, '0')}:00`
}

/** 一次性任务：把剩余时间折算回「多少分钟后执行」 */
function minutesUntil(runAt: string | null): number {
  if (!runAt) return 0
  const text = String(runAt).replace(' ', 'T')
  const target = new Date(text.endsWith('Z') ? text : `${text}Z`).getTime()
  if (Number.isNaN(target)) return 0
  return Math.max(0, Math.round((target - Date.now()) / 60_000))
}

function resetForm() {
  editingId.value = ''
  lockedAction.value = null
  form.name = ''
  form.scheduleType = 'RECURRING'
  form.time = '22:00'
  form.cron = ''
  form.delayMinutes = 10
  form.entities = []
  form.service = 'turn_off'
}

/** 把列表项回填进表单，改完走同一个提交入口 */
function startEdit(task: AgentScheduledTask) {
  const args = task.actionArgs ?? {}
  editingId.value = task.id
  form.name = task.name
  form.scheduleType = task.scheduleType
  form.cron = task.scheduleType === 'RECURRING' && !cronToTime(task.cron) ? task.cron : ''
  form.time = cronToTime(task.cron) || '22:00'
  form.delayMinutes = minutesUntil(task.runAt)
  form.entities = typeof args.entity_id === 'string' ? [args.entity_id] : []
  form.service = typeof args.service === 'string' ? args.service : 'turn_off'
  lockedAction.value = describeNonDeviceAction(task.actionTool, args)
  message.value = ''
}

function cancelEdit() {
  resetForm()
  message.value = ''
}

async function refresh() {
  loading.value = true
  try {
    tasks.value = await listAgentSchedules()
  } catch (error) {
    setMessage(getApiErrorMessage(error, '读取计划任务失败'), false)
  } finally {
    loading.value = false
  }
}

/** 时间部分：一次性取延迟分钟，周期优先 cron，其次每天时间；都不合法返回 null */
function buildScheduleTiming(): Partial<AgentSchedulePayload> | null {
  if (form.scheduleType !== 'RECURRING') {
    return { delayMinutes: Math.max(0, Number(form.delayMinutes) || 0) }
  }
  const cron = form.cron.trim()
  if (cron) return { cron }
  return form.time ? { time: form.time } : null
}

/** 组装保存请求；缺目标设备或时间时给出提示并返回 null */
function buildSchedulePayload(): AgentSchedulePayload | null {
  const timing = buildScheduleTiming()
  if (!timing) {
    setMessage('请选择每天执行时间或填写 cron', false)
    return null
  }
  // 场景 / 家庭模式任务：动作原样带回，只改名称与时间
  if (lockedAction.value) {
    return {
      name: form.name.trim() || lockedAction.value.label,
      scheduleType: form.scheduleType,
      ...timing,
      actionTool: lockedAction.value.tool,
      actionArgs: lockedAction.value.args,
    }
  }
  const entityId = form.entities[0] || ''
  if (!entityId) {
    setMessage('请选择一个目标设备', false)
    return null
  }
  return {
    name: form.name.trim() || `${entityId} ${form.service}`,
    scheduleType: form.scheduleType,
    ...timing,
    actionTool: 'control_device',
    actionArgs: {
      domain: entityId.split('.')[0],
      service: form.service,
      entity_id: entityId,
    },
  }
}

/** 保存 / 创建共用一份结果处理，避免 submit 里的分支越堆越多 */
async function applyWriteResult(result: AgentScheduleWriteResult, payload: AgentSchedulePayload, targetId: string) {
  if (!result.ok) {
    setMessage(result.message || (targetId ? '保存失败' : '创建失败'), false)
    return
  }
  const action = targetId ? '已保存' : '已创建'
  setMessage(`${action}计划任务「${result.task?.name || payload.name || ''}」`, true)
  resetForm()
  await refresh()
}

async function submit() {
  const payload = buildSchedulePayload()
  if (!payload) return
  const targetId = editingId.value
  creating.value = true
  try {
    const result = targetId ? await updateAgentSchedule(targetId, payload) : await createAgentSchedule(payload)
    await applyWriteResult(result, payload, targetId)
  } catch (error) {
    setMessage(getApiErrorMessage(error, targetId ? '保存计划任务失败' : '创建计划任务失败'), false)
  } finally {
    creating.value = false
  }
}

/** 立即执行一次：不改排程，只用来验证动作与权限是否可用 */
async function runNow(task: AgentScheduledTask) {
  if (runningId.value) return
  runningId.value = task.id
  try {
    const result = await runAgentScheduleNow(task.id)
    if (result.ok) {
      setMessage(`已执行「${task.name}」：${statusLabel(result.status)}`, true)
    } else {
      setMessage(`执行「${task.name}」失败：${result.message || statusLabel(result.status)}`, false)
    }
    await refresh()
    await loadLogs(task.id)
  } catch (error) {
    setMessage(getApiErrorMessage(error, '执行计划任务失败'), false)
  } finally {
    runningId.value = ''
  }
}

async function toggle(taskId: string, enabled: boolean) {
  try {
    const result = await toggleAgentSchedule(taskId, enabled)
    if (!result.ok) setMessage(result.message || '切换失败', false)
    await refresh()
  } catch (error) {
    setMessage(getApiErrorMessage(error, '切换失败'), false)
  }
}

async function remove(taskId: string) {
  try {
    const result = await deleteAgentSchedule(taskId)
    if (!result.ok) setMessage(result.message || '删除失败', false)
    else setMessage('已删除', true)
    if (logTaskName.value) logs.value = []
    await refresh()
  } catch (error) {
    setMessage(getApiErrorMessage(error, '删除失败'), false)
  }
}

async function loadLogs(taskId: string) {
  const seq = logsSeq.next()
  logTaskName.value = tasks.value.find((item) => item.id === taskId)?.name ?? ''
  try {
    const next = await listAgentScheduleLogs(taskId, 20)
    // 连点两个任务的「日志」时，先发的请求可能后到：不守序号就会把 A 的日志挂在 B 的标题下面。
    if (!logsSeq.isCurrent(seq)) return
    logs.value = next
  } catch (error) {
    if (!logsSeq.isCurrent(seq)) return
    setMessage(getApiErrorMessage(error, '读取执行日志失败'), false)
  }
}

onMounted(() => {
  void refresh()
})
</script>

<style scoped>
.agent-sched-actions {
  display: flex;
  justify-content: flex-end;
  margin-top: var(--wk-space-3);
}
.agent-sched-logs {
  margin-top: var(--wk-space-2);
}
.agent-sched-locked {
  grid-column: 1 / -1;
}
.agent-sched-locked__text {
  margin: 0;
  padding: var(--wk-space-2) var(--wk-space-3);
  border-radius: var(--wk-radius-nested);
  background: var(--hos-surface-2);
  color: var(--hos-text-body, inherit);
}
</style>
