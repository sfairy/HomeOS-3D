<!-- 档案「备份与恢复」区段（系统设置内唯一入口）。 -->
<template>
  <div class="settings-hub-section">
    <SettingsCard static>
      <FlowBand
        :steps="backupFlowSteps"
        class="pb-flow-band"
        band-class="pb-flow-band__shell"
        collapsible
        default-collapsed
        toggle-label="备份流程"
        :collapsed-summary="backupFlowSummary"
      />

      <!-- 备份概况：数据库 / 背景图 / 方案。加载失败只显示「--」，不阻塞导出/还原。 -->
      <div class="pb-stats" role="group" aria-label="备份概况">
        <div class="pb-stats__item">
          <span class="pb-stats__label">{{ '数据库' }}</span>
          <span class="pb-stats__value">
            {{ statsLoading ? '…' : stats ? formatBackupSize(stats.database.size) : '--' }}
          </span>
        </div>
        <div class="pb-stats__item">
          <span class="pb-stats__label">{{ '背景图' }}</span>
          <span class="pb-stats__value">
            {{ statsLoading ? '…' : stats ? `${stats.backgrounds.count} 张` : '--' }}
          </span>
        </div>
        <div class="pb-stats__item">
          <span class="pb-stats__label">{{ '显示方案' }}</span>
          <span class="pb-stats__value">
            {{ statsLoading ? '…' : stats ? `${stats.layout.count} 套` : '--' }}
          </span>
        </div>
      </div>

      <div class="settings-note-box wk-mt-2.5 pb-note-box">
        <p class="wk-text-12-px pb-c-text">
          {{
            '全量备份（含数据库）—— 一键打包整库业务数据（账号、HA 连接与密钥、仪表盘、户型、系统参数）与 data 目录（含素材、3D 场景）。不含商业授权与操作日志、历史事件数据：授权保持本机原样，不随备份迁移。适合换机、升级与回滚，还原为原样整体覆盖。'
          }}
        </p>

        <div class="pb-auto-backup">
          <div class="pb-auto-backup__row">
            <div class="pb-auto-backup__info">
              <p class="pb-auto-backup__title">
                <Clock class="wk-w-14 wk-h-14" /> {{ '定时自动备份' }}
              </p>
              <p class="pb-auto-backup__desc">
                {{
                  '每天 02:30（北京时间）在服务器 backups/ 目录生成全量备份包（含数据库）。超出保留天数的历史包会自动删除。'
                }}
              </p>
            </div>
            <button
              type="button"
              role="switch"
              :aria-checked="autoBackup.enabled"
              :aria-label="autoBackup.enabled ? '关闭定时自动备份' : '开启定时自动备份'"
              class="pb-auto-switch"
              :class="{ 'pb-auto-switch--on': autoBackup.enabled }"
              :disabled="autoBackupSaving || autoBackupLoading"
              @click="toggleAutoBackup"
            >
              <span class="pb-auto-switch__knob" />
            </button>
          </div>

          <div v-if="autoBackupLoading" class="profiles-inline-loading">
            <Loader2 class="wk-w-12 wk-h-12 wk-animate-spin wk-shrink-0" />
            <span>{{ '加载自动备份状态…' }}</span>
          </div>
          <div v-else-if="autoBackup.enabled" class="pb-auto-backup__meta">
            <span class="pb-auto-backup__meta-item">
              <span class="pb-auto-backup__meta-label">{{ '保留' }}</span>
              <HosSelect
                :model-value="retainDaysDraft"
                variant="inline"
                class="pb-auto-backup__select"
                :disabled="autoBackupSaving"
                @update:model-value="onRetainDaysChange"
              >
                <option
                  v-for="opt in AUTO_BACKUP_RETAIN_OPTIONS"
                  :key="opt.value"
                  :value="opt.value"
                >
                  {{ opt.label }}
                </option>
              </HosSelect>
            </span>
            <span class="pb-auto-backup__meta-item">
              <span class="pb-auto-backup__meta-label">{{ '上次执行' }}</span>
              {{ formatBackupTime(autoBackup.lastRunAt) }}
            </span>
            <span class="pb-auto-backup__meta-item">
              <span class="pb-auto-backup__meta-label">{{ '下次执行' }}</span>
              {{ formatBackupTime(autoBackup.nextRunAt) }}
            </span>
            <span
              v-if="autoBackup.lastError"
              class="pb-auto-backup__meta-item pb-auto-backup__meta-item--error"
              :title="autoBackup.lastError"
            >
              <span class="pb-auto-backup__meta-label">{{ '上次失败' }}</span>
              {{ autoBackup.lastError }}
            </span>
          </div>
        </div>

        <div class="pb-bundle-group__actions">
          <button type="button" class="settings-btn-accent wk-text-xs" @click="openEncryptedBackupDialog">
            <Archive class="wk-w-14 wk-h-14" />
            {{ '打开备份与恢复' }}
          </button>
          <button
            type="button"
            class="settings-btn-ghost wk-text-xs"
            :disabled="backupRunNowLoading || !!backupFileActionName"
            @click="runBackupNow"
          >
            <Loader2 v-if="backupRunNowLoading" class="wk-w-14 wk-h-14 wk-animate-spin" />
            <Save v-else class="wk-w-14 wk-h-14" />
            {{ '备份到服务器' }}
          </button>
        </div>
      </div>

      <div class="pb-server-files">
        <div class="pb-server-files__head">
          <p class="wk-text-xs wk-font-bold ps-label">
            {{ '服务器快照' }}
            <span v-if="backupFiles.length" class="ps-desc wk-font-normal">· {{ backupFiles.length }}</span>
          </p>
          <button
            type="button"
            class="settings-btn-ghost wk-text-12-px wk-py-1 wk-px-2"
            :disabled="backupFilesLoading"
            @click="loadBackupFiles"
          >
            <Loader2 v-if="backupFilesLoading" class="wk-w-12 wk-h-12 wk-animate-spin" />
            {{ '刷新' }}
          </button>
        </div>
        <div v-if="backupFilesLoading && !backupFiles.length" class="profiles-inline-loading">
          <Loader2 class="wk-w-12 wk-h-12 wk-animate-spin wk-shrink-0" />
          <span>{{ '加载备份列表…' }}</span>
        </div>
        <p v-else-if="!backupFiles.length" class="wk-text-12-px ps-desc">
          {{ '尚无快照；点击「备份到服务器」生成全量备份包。' }}
        </p>
        <ul v-else class="ps-file-list">
          <li v-for="file in backupFiles" :key="file.name" class="ps-file-row">
            <div class="ps-file-row__meta wk-min-w-0">
              <p class="wk-font-mono wk-text-12-px wk-truncate ps-meta" :title="file.name">
                {{ file.name }}
              </p>
              <p class="wk-text-12-px ps-desc wk-mt-0.5">
                {{ formatBackupTime(file.mtime) }} · {{ formatBackupSize(file.size) }}
              </p>
            </div>
            <div class="ps-file-row__actions">
              <button
                type="button"
                class="settings-btn-accent wk-text-12-px wk-py-1 wk-px-2"
                :disabled="!!backupFileActionName"
                @click="requestRestore(file.name)"
              >
                <Loader2
                  v-if="backupFileActionName === file.name && backupFileActionKind === 'restore'"
                  class="wk-w-12 wk-h-12 wk-animate-spin"
                />
                {{ '恢复' }}
              </button>
              <button
                type="button"
                class="settings-btn-ghost wk-text-12-px wk-py-1 wk-px-2"
                :disabled="!!backupFileActionName"
                @click="exportBackupFile(file.name)"
              >
                <Loader2
                  v-if="backupFileActionName === file.name && backupFileActionKind === 'export'"
                  class="wk-w-12 wk-h-12 wk-animate-spin"
                />
                {{ '下载' }}
              </button>
              <button
                type="button"
                class="settings-btn-ghost wk-text-12-px wk-py-1 wk-px-2"
                :disabled="!!backupFileActionName"
                @click="deleteBackupFile(file.name)"
              >
                <Loader2
                  v-if="backupFileActionName === file.name && backupFileActionKind === 'delete'"
                  class="wk-w-12 wk-h-12 wk-animate-spin"
                />
                {{ '删除' }}
              </button>
            </div>
          </li>
        </ul>
      </div>
    </SettingsCard>

    <BackupRestoreDialog ref="encryptedBackupDialogRef" />
  </div>
</template>

<script setup>
import { computed, onMounted, ref, watch } from 'vue'
import { Upload, Loader2, Settings, Package, HardDrive, Save, Clock, Archive } from '@lucide/vue'
import SettingsCard from '@/modules/settings/components/shell/SettingsCard.vue'
import FlowBand from '@/modules/settings/components/shared-layout/FlowBand.vue'
import HosSelect from '@/modules/entities/components/entity-select/HosSelect.vue'
import BackupRestoreDialog from './BackupRestoreDialog.vue'
import { useProfilesSection } from '../../model/profiles/index'
import { fetchBackupStats } from '@/modules/backup/api/backups'
import { useChromeStore } from '../../../../core/ui/chrome-store'

const chrome = useChromeStore()

const {
  backupRunNowLoading,
  backupFiles,
  backupFilesLoading,
  backupFileActionName,
  backupFileActionKind,
  autoBackup,
  autoBackupLoading,
  autoBackupSaving,
  toggleAutoBackup,
  setAutoBackupRetainDays,
  formatBackupTime,
  formatBackupSize,
  loadBackupFiles,
  runBackupNow,
  deleteBackupFile,
  restoreBackupFile,
  exportBackupFile,
} = useProfilesSection([
  'backupRunNowLoading',
  'backupFiles',
  'backupFilesLoading',
  'backupFileActionName',
  'backupFileActionKind',
  'autoBackup',
  'autoBackupLoading',
  'autoBackupSaving',
  'toggleAutoBackup',
  'setAutoBackupRetainDays',
  'formatBackupTime',
  'formatBackupSize',
  'loadBackupFiles',
  'runBackupNow',
  'deleteBackupFile',
  'restoreBackupFile',
  'exportBackupFile',
])

const stats = ref(null)
const statsLoading = ref(false)

/** 概况只在进入面板时拉一次：它不随导出/还原变化，失败也不阻塞主流程。 */
async function loadStats() {
  statsLoading.value = true
  try {
    const response = await fetchBackupStats()
    stats.value = response.data?.data || null
  } catch {
    stats.value = null
  } finally {
    statsLoading.value = false
  }
}

onMounted(() => {
  void loadStats()
})

const retainDaysDraft = ref(7)
watch(
  () => autoBackup.value?.retainDays,
  (v) => {
    if (v && Number.isFinite(v)) retainDaysDraft.value = v
  },
  { immediate: true },
)

const AUTO_BACKUP_RETAIN_OPTIONS = [
  { value: 1, label: '1 天' },
  { value: 3, label: '3 天' },
  { value: 7, label: '7 天' },
  { value: 14, label: '14 天' },
  { value: 30, label: '30 天' },
]

function onRetainDaysChange(value) {
  const n = Number(value)
  if (Number.isFinite(n) && n !== autoBackup.value?.retainDays) {
    setAutoBackupRetainDays(n)
  }
}

const backupFlowSummary = computed(() => {
  const n = backupFiles.value?.length || 0
  return n > 0 ? `全量备份 · ${n} 份快照` : '全量备份 · 含数据库'
})

const backupFlowSteps = computed(() => [
  { label: '整库快照', meta: '业务数据表', icon: HardDrive, tone: 'in' },
  { label: '素材与 HA 密钥', meta: 'data 目录（不含授权）', icon: Settings, tone: 'mid' },
  { label: '加密备份包', meta: '单文件', icon: Package, tone: 'exec' },
  { label: '原样还原', meta: '整库覆盖', icon: Upload, tone: 'out' },
])

const encryptedBackupDialogRef = ref(null)
function openEncryptedBackupDialog() {
  encryptedBackupDialogRef.value?.open?.()
}

/** 还原服务器快照前先收当前管理员密码。该操作会用备份包整体覆盖数据库（含账号与素材），后端强制校验此密码，不能沿用只需点「确定」的确认框——那证明不了此刻是本人操作。 */
async function requestRestore(name) {
  if (backupFileActionName.value) return
  const password = await chrome.prompt('', {
    title: '全量还原',
    label: '当前管理员密码',
    placeholder: '输入当前安装的登录密码',
    confirmText: '下一步',
    password: true,
    required: true,
    requiredMessage: '请输入当前管理员密码',
  })
  if (!password) return
  await restoreBackupFile(name, password)
}
</script>

