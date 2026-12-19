<!-- 修改本机管理员密码弹窗。 -->
<template>
  <Teleport :to="teleportTarget" :disabled="teleportDisabled">
    <dialog ref="dialogRef" class="change-password" :aria-labelledby="titleId" @cancel="onCancel" @close="onClose">
      <div class="change-password__head">
        <div>
          <span class="change-password__eyebrow">SECURITY</span>
          <h2 :id="titleId">修改密码</h2>
        </div>
        <button type="button" class="change-password__close" aria-label="关闭修改密码" :disabled="busy" @click="close">
          ×
        </button>
      </div>

      <form class="change-password__body" @submit.prevent="onSubmit">
        <p class="change-password__guide">
          修改成功后，这台机器上其它浏览器与终端上的登录会话会全部失效，需要用新密码重新登录。
        </p>

        <label class="change-password__field">
          <span>当前密码</span>
          <input
            v-model="currentPassword"
            type="password"
            autocomplete="current-password"
            placeholder="请输入当前密码"
            :disabled="busy"
            required
          >
        </label>

        <label class="change-password__field">
          <span>新密码</span>
          <input
            v-model="newPassword"
            :type="revealNew ? 'text' : 'password'"
            autocomplete="new-password"
            placeholder="至少 8 位，含字母与数字"
            minlength="8"
            maxlength="128"
            :disabled="busy"
            required
          >
        </label>

        <label class="change-password__field">
          <span>确认新密码</span>
          <input
            v-model="newPasswordConfirmation"
            :type="revealNew ? 'text' : 'password'"
            autocomplete="new-password"
            placeholder="请再次输入新密码"
            minlength="8"
            maxlength="128"
            :disabled="busy"
            required
          >
        </label>

        <label class="change-password__reveal">
          <input v-model="revealNew" type="checkbox" :disabled="busy">
          显示新密码
        </label>

        <p v-if="message" class="change-password__message" :class="messageTone" role="alert" aria-live="polite">
          {{ message }}
        </p>

        <div class="change-password__actions">
          <button type="button" class="settings-btn-ghost" :disabled="busy" @click="close">取消</button>
          <button type="submit" class="settings-btn-ghost settings-btn-ghost--purple" :disabled="busy">
            {{ busy ? "提交中…" : "确认修改" }}
          </button>
        </div>
      </form>
    </dialog>
  </Teleport>
</template>

<script setup lang="ts">
import { ref, useId } from 'vue'

import { useShellTeleportTarget } from '@/kernel/ui/shell/use-shell-teleport-target'
import { getApiErrorMessage } from '@/kernel/core/error-message'
import { PASSWORD_POLICY_MESSAGE, isPasswordPolicyCompliant } from '@homeos/shared/security/password-policy'
import { useAuthStore } from '../../../domain/auth/store'
import { useChromeStore } from '../../../kernel/ui/chrome-store'

const authStore = useAuthStore()
const chrome = useChromeStore()
const { teleportTarget, shellTeleportPending } = useShellTeleportTarget()
const teleportDisabled = shellTeleportPending

const dialogRef = ref<HTMLDialogElement | null>(null)

/** 标题 id 必须**每个实例唯一**。审计实测 `/settings` 的 DOM 里同时存在 2 个 `id="change-password-title"`：`<Teleport>` 的内容在 keep-alive 失活的组件里不会被卸载，页面来回切换就会留下上一份"影子 dialog"。 */
const titleId = useId()

const currentPassword = ref('')
const newPassword = ref('')
const newPasswordConfirmation = ref('')
const revealNew = ref(false)
const busy = ref(false)
const message = ref('')
const messageTone = ref('')

function setMessage(text: string, tone = 'error'): void {
  message.value = text
  messageTone.value = tone
}

function reset(): void {
  currentPassword.value = ''
  newPassword.value = ''
  newPasswordConfirmation.value = ''
  revealNew.value = false
  busy.value = false
  message.value = ''
  messageTone.value = ''
}

function open(): void {
  reset()
  dialogRef.value?.showModal()
}

function close(): void {
  if (!busy.value) dialogRef.value?.close()
}

function onCancel(event: Event): void {
  if (busy.value) event.preventDefault()
}

function onClose(): void {
  reset()
}

async function onSubmit(): Promise<void> {
  if (busy.value) return
  message.value = ''
  if (!currentPassword.value) {
    setMessage('请输入当前密码。')
    return
  }
  if (!isPasswordPolicyCompliant(newPassword.value)) {
    setMessage(PASSWORD_POLICY_MESSAGE)
    return
  }
  if (newPassword.value !== newPasswordConfirmation.value) {
    setMessage('两次输入的新密码不一致。')
    return
  }
  if (newPassword.value === currentPassword.value) {
    setMessage('新密码不能与当前密码相同。')
    return
  }
  busy.value = true
  try {
    await authStore.changePassword({
      currentPassword: currentPassword.value,
      newPassword: newPassword.value,
      newPasswordConfirmation: newPasswordConfirmation.value,
    })
    chrome.notify('密码已更新，其它终端上的旧会话已失效。', 'success')
    close()
  } catch (error) {
    setMessage(getApiErrorMessage(error, '修改密码失败。'))
  } finally {
    busy.value = false
  }
}

defineExpose({ open, close })
</script>

<style scoped>
.change-password {
  width: min(420px, calc(var(--hos-screen-w, 100vw) - 32px));
  border: 1px solid var(--wk-line-strong);
  border-radius: var(--wk-radius-card);
  background: var(--wk-surface);
  box-shadow: var(--wk-shadow-dialog);
  color: var(--wk-ink);
  padding: 0;
}

.change-password::backdrop {
  background: var(--wk-overlay);
  backdrop-filter: none;
}

.change-password__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--wk-space-3);
  padding: var(--wk-space-3) var(--wk-space-4) var(--wk-space-2);
  border-bottom: 1px solid var(--wk-hairline);
}

.change-password__eyebrow {
  font-size: var(--wk-fs-micro);
  letter-spacing: var(--wk-tracking-caps);
  color: var(--wk-muted);
  text-transform: uppercase;
}

.change-password__head h2 {
  margin: var(--wk-space-1) 0 0;
  font-size: var(--wk-fs-title);
  font-weight: 680;
  line-height: var(--wk-lh-tight);
}

.change-password__close {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: var(--wk-control-h-sm);
  height: var(--wk-control-h-sm);
  border: 1px solid transparent;
  border-radius: var(--wk-radius-control);
  background: transparent;
  color: var(--wk-muted);
  font-size: var(--wk-fs-page);
  line-height: 1;
  cursor: pointer;
}

.change-password__close:hover {
  border-color: var(--wk-hairline);
  background: rgba(255, 255, 255, 0.04);
  color: var(--wk-ink);
}

.change-password__body {
  display: flex;
  flex-direction: column;
  gap: var(--wk-space-3);
  padding: var(--wk-space-3) var(--wk-space-4) var(--wk-space-4);
}

.change-password__guide {
  margin: 0;
  font-size: var(--wk-fs-sm);
  line-height: 1.6;
  color: var(--wk-muted);
}

.change-password__field {
  display: flex;
  flex-direction: column;
  gap: var(--wk-space-1-5);
  font-size: var(--wk-fs-sm);
  color: var(--wk-ink-body);
}

.change-password__field input {
  height: var(--wk-control-h);
  padding: 0 var(--wk-space-2-5);
  border-radius: var(--wk-radius-control);
  border: 1px solid var(--wk-hairline);
  background: var(--wk-field);
  color: var(--wk-ink);
  font-size: var(--wk-fs-md);
}

.change-password__field input:focus {
  outline: none;
  border-color: var(--wk-focus-border);
  box-shadow: var(--wk-focus-ring);
}

.change-password__reveal {
  display: inline-flex;
  align-items: center;
  gap: var(--wk-space-2);
  font-size: var(--wk-fs-sm);
  color: var(--wk-muted);
}

.change-password__message {
  margin: 0;
  font-size: var(--wk-fs-sm);
  line-height: 1.5;
}

.change-password__message.error {
  color: var(--wk-danger-text);
}

.change-password__message.success {
  color: var(--wk-success-text);
}

.change-password__actions {
  display: flex;
  justify-content: flex-end;
  gap: var(--wk-space-2-5);
  margin-top: var(--wk-space-1);
}
</style>
