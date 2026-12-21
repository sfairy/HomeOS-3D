<!-- 「备份与恢复」弹窗：创建 / 恢复双 Tab，密码加密 .habackup。 -->
<template>
  <Teleport :to="teleportTarget" :disabled="teleportDisabled">
  <dialog
    ref="dialogRef"
    class="hos-backup-dialog"
    aria-labelledby="hos-backup-title"
    @cancel="onCancel"
    @close="onClose"
  >
    <div class="hos-backup-dialog__heading">
      <div>
        <span>BACKUP &amp; RESTORE</span>
        <h2 id="hos-backup-title">备份与恢复</h2>
      </div>
      <button
        type="button"
        class="hos-backup-dialog__close"
        aria-label="关闭备份与恢复"
        :disabled="busy"
        @click="close"
      >
        ×
      </button>
    </div>

    <div class="hos-backup-dialog__body">
      <div class="hos-backup-dialog__guide">
        <p>全量备份（含数据库）：打包整库业务数据（账号、HA 连接与密钥、仪表盘、户型、系统参数）与数据目录（含素材、3D 场景）。</p>
        <p>不含操作日志与历史事件（实体状态变化、通知、安防/地震事件、环境与能耗时序），也不含登录会话与可自动重建的 HA 目录缓存。</p>
        <p><strong>不含商业授权</strong>：激活码、租约、授权密钥与本机实例标识都不进备份，恢复时保持本机恢复前的授权状态，换机后需要在本机重新激活。</p>
        <p>用于换机、升级与回滚；恢复为整库原样覆盖，会覆盖当前账号与素材，跨机迁移后中控需重新配对。</p>
        <p>恢复完成后登录会话会清空，需要重新登录；本机授权不受影响。</p>
        <p>备份使用密码加密，密码遗失无法恢复。恢复会自动保留本机回退副本，失败时自动回滚。</p>
      </div>

      <div class="hos-backup-dialog__tabs" role="tablist" aria-label="备份或恢复">
        <button
          type="button"
          role="tab"
          :class="{ active: tab === 'export' }"
          :aria-selected="tab === 'export'"
          :disabled="busy"
          @click="switchTab('export')"
        >
          创建备份
        </button>
        <button
          type="button"
          role="tab"
          :class="{ active: tab === 'restore' }"
          :aria-selected="tab === 'restore'"
          :disabled="busy"
          @click="switchTab('restore')"
        >
          恢复备份
        </button>
      </div>

      <form v-show="tab === 'export'" class="hos-backup-dialog__form" @submit.prevent="runExport">
        <label>
          备份密码
          <input
            v-model="exportPassword"
            type="password"
            required
            minlength="8"
            maxlength="128"
            autocomplete="new-password"
            placeholder="至少 8 个字符"
            :disabled="busy"
          />
        </label>
        <label>
          确认备份密码
          <input
            v-model="exportPasswordConfirm"
            type="password"
            required
            minlength="8"
            maxlength="128"
            autocomplete="new-password"
            placeholder="再次输入备份密码"
            :disabled="busy"
          />
        </label>
        <small>请先保存编辑器修改。备份文件上限 512 MB。</small>
        <div class="hos-backup-dialog__actions">
          <button type="submit" class="primary" :disabled="busy">下载加密备份</button>
        </div>
      </form>

      <form
        v-show="tab === 'restore' && !ticket"
        class="hos-backup-dialog__form"
        @submit.prevent="runInspect"
      >
        <label>
          备份文件
          <input
            ref="fileInputRef"
            type="file"
            accept=".habackup"
            required
            :disabled="busy"
            @change="onFileChange"
          />
        </label>
        <label>
          备份密码
          <input
            v-model="restorePassword"
            type="password"
            required
            minlength="8"
            maxlength="128"
            autocomplete="off"
            placeholder="输入创建此备份时设置的密码"
            :disabled="busy"
            @input="invalidateTicket"
          />
        </label>
        <div class="hos-backup-dialog__actions">
          <button type="submit" :disabled="busy">检查备份文件</button>
        </div>
      </form>

      <form
        v-show="tab === 'restore' && !!ticket"
        class="hos-backup-dialog__form"
        @submit.prevent="runRestore"
      >
        <div class="hos-backup-dialog__preview">{{ preview }}</div>
        <label>
          当前管理员密码
          <input
            v-model="adminPassword"
            type="password"
            required
            maxlength="128"
            autocomplete="current-password"
            placeholder="输入当前安装的登录密码"
            :disabled="busy"
          />
        </label>
        <label class="hos-backup-dialog__confirm">
          <input v-model="confirmOverwrite" type="checkbox" required :disabled="busy" />
          <span>已了解：恢复会用备份中的数据库、账号与素材整体覆盖当前数据，且无法撤销；商业授权保持本机原样。</span>
        </label>
        <label v-if="missingSecrets" class="hos-backup-dialog__confirm hos-backup-dialog__confirm--risk">
          <input v-model="acknowledgeMissingSecrets" type="checkbox" required :disabled="busy" />
          <span>
            已了解风险：此备份<strong>不含连接密钥</strong>。恢复后 HA 令牌将无法解密，
            需要重新填写连接信息；仍要继续半恢复。商业授权不受影响，保持本机原样。
          </span>
        </label>
        <div class="hos-backup-dialog__actions">
          <button
            type="submit"
            class="primary"
            :disabled="busy || !confirmOverwrite || (missingSecrets && !acknowledgeMissingSecrets)"
          >
            确认覆盖并恢复
          </button>
        </div>
      </form>

      <p
        v-if="message"
        class="hos-backup-dialog__message"
        :class="messageTone"
        role="status"
        aria-live="polite"
      >
        {{ message }}
      </p>
    </div>
  </dialog>
  </Teleport>
</template>

<script setup>
import { ref } from 'vue'
import {
  cancelEncryptedBackupJob,
  exportEncryptedBusinessBackup,
  inspectEncryptedBusinessBackup,
  restoreEncryptedBusinessBackup,
} from '@/modules/backup/api/backups'
import { downloadBlob } from '@/core/base/browser'
import { getApiErrorMessage } from '@/core/base/error-message'
import { navigateAfterRestore, resolvePostRestoreDestination } from '@/modules/license/model/license'
import { useShellTeleportTarget } from '@/core/ui/shell/use-shell-teleport-target'

const props = defineProps({
  /** 未保存/保存中时禁止导出；设置页默认允许。 */
  canExport: {
    type: Function,
    default: null,
  },
})

const MAX_BACKUP_BYTES = 512 * 1024 * 1024

function formatBackupBytes(bytes) {
  if (!bytes || bytes < 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const { teleportTarget, shellTeleportPending } = useShellTeleportTarget()
const teleportDisabled = shellTeleportPending
const dialogRef = ref(null)
const fileInputRef = ref(null)
const tab = ref('export')
const busy = ref(false)
const message = ref('')
const messageTone = ref('')
const exportPassword = ref('')
const exportPasswordConfirm = ref('')
const restorePassword = ref('')
const adminPassword = ref('')
const confirmOverwrite = ref(false)
const acknowledgeMissingSecrets = ref(false)
const missingSecrets = ref(false)
const file = ref(null)
const ticket = ref('')
const preview = ref('')
let generation = 0

function setMessage(text, tone = '') {
  message.value = text
  messageTone.value = tone
}

/** 缺 secrets 时必须勾选风险确认；未勾选则写入错误提示并返回 false。 */
function ensureSecretsAcknowledged() {
  if (missingSecrets.value && !acknowledgeMissingSecrets.value) {
    setMessage('此备份不含连接密钥，请先勾选风险确认后再恢复。', 'error')
    return false
  }
  return true
}

function buildInspectPreview(data) {
  const created = data.createdAt ? new Date(data.createdAt) : null
  const sizeText = formatBackupBytes(Number(data.databaseSize) || 0)
  const restorable = Array.isArray(data.restorableTables) ? data.restorableTables.length : 0
  return [
    `HomeOS ${data.version || ''} · ${
      created && !Number.isNaN(created.getTime()) ? created.toLocaleString() : data.createdAt || ''
    }`,
    `${data.projects || 0} 个仪表盘 · ${data.connections || 0} 个 HA 连接 · ${data.users || 0} 个账号`,
    `数据库 ${sizeText} · ${data.files || 0} 个文件${data.hasSecrets ? ' · 含连接密钥' : ' · ⚠ 不含连接密钥'}`,
    data.includesHistory === false ? '不含历史事件与操作日志' : '含历史事件数据',
    '不含商业授权 · 恢复后保持本机授权不变',
    // 整包恢复（没有按组件勾选）：这里只告诉用户包内实际有数据的表，避免「恢复了什么」不可见。
    restorable ? `可恢复范围：整包（含数据的业务表 ${restorable} 张）` : '可恢复范围：整包',
  ].join('\n')
}

function setInspectSuccessMessage(expiresMinutes) {
  setMessage(
    missingSecrets.value
      ? `检查通过，但备份不含连接密钥。请在 ${expiresMinutes} 分钟内勾选风险确认后再恢复。`
      : `检查通过。请在 ${expiresMinutes} 分钟内确认恢复；当前业务数据将被整体覆盖。`,
    missingSecrets.value ? 'error' : 'success',
  )
}

async function clearTicket() {
  const current = ticket.value
  ticket.value = ''
  preview.value = ''
  confirmOverwrite.value = false
  acknowledgeMissingSecrets.value = false
  missingSecrets.value = false
  adminPassword.value = ''
  if (current) {
    try {
      await cancelEncryptedBackupJob(current)
    } catch {
      /* ignore */
    }
  }
}

async function invalidateTicket() {
  if (busy.value) return
  await clearTicket()
  setMessage('')
}

async function switchTab(next) {
  if (busy.value || tab.value === next) return
  await clearTicket()
  tab.value = next
  setMessage('')
}

function onFileChange(event) {
  file.value = event?.target?.files?.[0] || null
  void invalidateTicket()
}

function onCancel(event) {
  if (busy.value) event.preventDefault()
}

async function onClose() {
  generation += 1
  await clearTicket()
  exportPassword.value = ''
  exportPasswordConfirm.value = ''
  restorePassword.value = ''
  file.value = null
  if (fileInputRef.value) fileInputRef.value.value = ''
  setMessage('')
}

function open() {
  generation += 1
  tab.value = 'export'
  setMessage('')
  dialogRef.value?.showModal()
}

function close() {
  if (!busy.value) dialogRef.value?.close()
}

async function runExport() {
  if (busy.value) return
  if (typeof props.canExport === 'function' && !props.canExport()) {
    return setMessage('当前有未保存或正在保存的修改，请先关闭窗口并保存，再创建备份。', 'error')
  }
  if (exportPassword.value.length < 8) {
    return setMessage('备份密码至少 8 个字符。', 'error')
  }
  if (exportPassword.value !== exportPasswordConfirm.value) {
    return setMessage('两次输入的备份密码不一致。', 'error')
  }
  busy.value = true
  setMessage('正在加密备份，请稍候…')
  try {
    const response = await exportEncryptedBusinessBackup(exportPassword.value)
    const blob = response.data instanceof Blob ? response.data : new Blob([response.data])
    if (blob.type?.includes('application/json') || blob.size < 256) {
      try {
        const text = await blob.text()
        const payload = JSON.parse(text)
        throw new Error(payload?.detail || payload?.message || '加密备份失败')
      } catch (error) {
        if (error instanceof SyntaxError) {
          /* treat as binary */
        } else {
          throw error
        }
      }
    }
    const disposition = response.headers?.['content-disposition'] || ''
    const matched = String(disposition).match(/filename="?([^";]+)"?/)
    downloadBlob(blob, matched?.[1] || 'HomeOS.habackup')
    exportPassword.value = ''
    exportPasswordConfirm.value = ''
    setMessage('备份已生成并开始下载，请妥善保存文件和备份密码。', 'success')
  } catch (error) {
    setMessage(getApiErrorMessage(error, '加密备份失败'), 'error')
  } finally {
    busy.value = false
  }
}

async function runInspect() {
  if (busy.value) return
  if (!file.value) return setMessage('请选择备份文件。', 'error')
  if (file.value.size > MAX_BACKUP_BYTES) {
    return setMessage('备份文件不能超过 512 MB。', 'error')
  }
  if (restorePassword.value.length < 8) {
    return setMessage('请输入创建此备份时设置的密码。', 'error')
  }
  busy.value = true
  const requestGeneration = generation
  setMessage('正在解密并检查备份，当前数据不会修改…')
  try {
    await clearTicket()
    const { data } = await inspectEncryptedBusinessBackup(file.value, restorePassword.value)
    if (requestGeneration !== generation || !dialogRef.value?.open) {
      await clearTicket()
      return
    }
    ticket.value = data.ticket || ''
    missingSecrets.value = !data.hasSecrets
    acknowledgeMissingSecrets.value = false
    const expiresMinutes = Math.max(1, Math.round(Number(data.expiresIn || 600) / 60))
    preview.value = buildInspectPreview(data)
    restorePassword.value = ''
    setInspectSuccessMessage(expiresMinutes)
  } catch (error) {
    setMessage(getApiErrorMessage(error, '检查备份失败'), 'error')
  } finally {
    busy.value = false
  }
}

async function runRestore() {
  if (busy.value || !ticket.value || !confirmOverwrite.value) return
  if (!ensureSecretsAcknowledged()) return
  busy.value = true
  setMessage('正在恢复业务数据，请保持窗口打开并等待完成…')
  try {
    await restoreEncryptedBusinessBackup({
      ticket: ticket.value,
      adminPassword: adminPassword.value,
      confirm: true,
      acknowledgeMissingSecrets: acknowledgeMissingSecrets.value,
    })
    ticket.value = ''
    // 恢复后登录会话已被清空：不能原地 reload（深链接会撞上授权门禁的 JSON 401，屏幕上是「一段代码」），直接送去登录 / 激活引导页。商业授权在恢复时按本机原样写回，已激活的机器不会因此掉授权。
    const destination = await resolvePostRestoreDestination()
    setMessage(destination.message, 'success')
    navigateAfterRestore(destination)
  } catch (error) {
    setMessage(getApiErrorMessage(error, '恢复失败'), 'error')
    busy.value = false
  }
}

defineExpose({ open, close })
</script>

<style scoped>
.hos-backup-dialog {
  position: fixed;
  inset: 0;
  margin: auto;
  width: min(620px, calc(var(--hos-screen-w, 100vw) - 40px));
  height: fit-content;
  max-height: calc(var(--hos-screen-h, 100dvh) - 40px);
  padding: 0;
  border: 1px solid var(--wk-line-strong);
  border-radius: var(--wk-radius-card);
  color: var(--wk-ink);
  background: var(--wk-surface);
  box-shadow: var(--wk-shadow-dialog);
}
.hos-backup-dialog::backdrop {
  background: var(--wk-overlay);
  backdrop-filter: none;
}
.hos-backup-dialog__heading {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: var(--wk-space-3-5) var(--wk-space-4);
  border-bottom: 1px solid var(--wk-hairline);
  background: var(--wk-surface-2);
}
.hos-backup-dialog__heading span {
  color: var(--hos-range-ui-accent);
  font-size: var(--wk-fs-sm);
  font-weight: 680;
  letter-spacing: var(--wk-tracking-caps);
}
.hos-backup-dialog__heading h2 {
  margin: var(--wk-space-1) 0 0;
  font-size: var(--wk-fs-lg);
  font-weight: 700;
}
.hos-backup-dialog__close {
  width: 32px;
  min-height: 32px;
  padding: 0;
  border: 0;
  border-radius: 50%;
  color: var(--wk-ink);
  background: transparent;
  font-size: var(--wk-fs-page);
  cursor: pointer;
}
.hos-backup-dialog__close:hover {
  background: var(--wk-field-hover);
}
.hos-backup-dialog__body {
  max-height: calc(var(--hos-screen-h, 100dvh) - 130px);
  overflow-y: auto;
  padding: var(--wk-space-4);
}
.hos-backup-dialog__guide {
  color: var(--wk-muted);
  font-size: var(--wk-fs-sm);
  line-height: 1.7;
}
.hos-backup-dialog__guide p {
  margin: 0 0 var(--wk-space-2);
}
.hos-backup-dialog__tabs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--wk-space-1);
  margin-top: var(--wk-space-4);
  padding: var(--wk-space-1);
  border: 1px solid var(--wk-hairline);
  border-radius: var(--wk-radius-nested);
  background: var(--wk-nested-bg);
}
.hos-backup-dialog__tabs button {
  min-height: 32px;
  padding: 0 var(--wk-space-2);
  border: 0;
  border-radius: var(--wk-radius-control-sm);
  color: var(--wk-muted);
  background: transparent;
  font-size: var(--wk-fs-sm);
  cursor: pointer;
}
.hos-backup-dialog__tabs button:hover {
  color: var(--wk-ink-body);
  background: var(--wk-field-hover);
}
.hos-backup-dialog__tabs button.active {
  color: var(--wk-accent-text);
  background: var(--wk-accent-soft);
  box-shadow: inset 0 0 0 1px var(--wk-accent-line);
}
.hos-backup-dialog__form {
  display: grid;
  gap: var(--wk-space-4);
  padding: var(--wk-space-4) 0 0;
}
.hos-backup-dialog__form label {
  display: grid;
  gap: var(--wk-space-2);
  color: var(--wk-ink-body);
  font-size: var(--wk-fs-sm);
}
.hos-backup-dialog__form input:not([type='checkbox']) {
  width: 100%;
  height: var(--wk-control-h);
  padding: 0 var(--wk-space-2-5);
  border: 1px solid var(--wk-hairline);
  border-radius: var(--wk-radius-control);
  outline: none;
  color: var(--wk-ink);
  background: var(--wk-field);
  font-size: var(--wk-fs-sm);
}
.hos-backup-dialog__form input[type='file'] {
  height: auto;
  padding: var(--wk-space-2);
}
.hos-backup-dialog__form input:not([type='checkbox']):focus {
  border-color: var(--wk-accent-line);
  box-shadow: var(--wk-focus-ring);
}
.hos-backup-dialog__form small {
  color: var(--wk-muted);
  font-size: var(--wk-fs-sm);
}
.hos-backup-dialog__confirm {
  display: flex !important;
  align-items: flex-start;
  gap: var(--wk-space-2);
  line-height: 1.6;
}
.hos-backup-dialog__confirm input {
  flex: none;
  margin: var(--wk-space-1) 0 0;
}
.hos-backup-dialog__confirm--risk {
  color: var(--hos-color-danger-text);
}
.hos-backup-dialog__confirm--risk strong {
  color: var(--hos-color-danger-text);
  font-weight: 700;
}
.hos-backup-dialog__preview {
  padding: var(--wk-space-2-5) var(--wk-space-3);
  border: 1px solid var(--wk-hairline);
  border-radius: var(--wk-radius-nested);
  color: var(--wk-ink-body);
  background: var(--wk-nested-bg);
  font-size: var(--wk-fs-sm);
  line-height: 1.5;
  white-space: pre-line;
  overflow-wrap: anywhere;
}
.hos-backup-dialog__actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--wk-space-2);
}
.hos-backup-dialog__actions button {
  min-height: var(--wk-control-h);
  padding: 0 var(--wk-space-3-5);
  border: 1px solid var(--wk-hairline);
  border-radius: var(--wk-radius-button);
  color: var(--wk-ink-body);
  background: rgba(255, 255, 255, 0.035);
  font-size: var(--wk-fs-sm);
  cursor: pointer;
}
.hos-backup-dialog__actions button:hover {
  border-color: var(--wk-line-strong);
  background: var(--wk-field-hover);
}
.hos-backup-dialog__actions button.primary {
  border-color: transparent;
  color: var(--wk-on-accent);
  background: var(--wk-accent-grad);
  box-shadow: var(--wk-shadow-accent);
  font-weight: 700;
}
.hos-backup-dialog__actions button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.hos-backup-dialog__message {
  margin: var(--wk-space-3-5) 0 0;
  padding: var(--wk-space-2-5) var(--wk-space-3);
  border: 1px solid var(--wk-hairline);
  border-radius: var(--wk-radius-nested);
  color: var(--wk-ink-body);
  background: var(--wk-nested-bg);
  font-size: var(--wk-fs-sm);
  line-height: 1.5;
}
.hos-backup-dialog__message.success {
  border-color: var(--wk-success-line);
  color: var(--wk-success-text);
  background: var(--wk-success-soft);
}
.hos-backup-dialog__message.error {
  border-color: var(--wk-danger-line);
  color: var(--wk-danger-text);
  background: var(--wk-danger-soft);
}
</style>
