<!-- 家庭成员管理：成员档案列表、创建/改名/启停/删除与称呼别名。成员不可登录（单用户登录授权），因此不提供登录口令；手机推送统一落到管理员登录的设备。 -->
<template>
  <SettingsCard static extra-class="member-management-card">
    <section class="member-management">
      <header class="member-management__head">
        <div class="wk-min-w-0">
          <h3 class="member-management__title">家庭成员管理</h3>
          <p class="member-management__desc">
            管理家庭成员档案（不可登录），用于语音终端归属、跨房传话点名与「发到手机」通知收件人匹配。
          </p>
        </div>
        <button type="button" class="mm-btn" :disabled="loading" @click="loadMembers">
          {{ loading ? '刷新中…' : '刷新' }}
        </button>
      </header>

      <form class="mm-create" @submit.prevent="createMember">
        <div class="mm-create__title">新增成员</div>
        <div class="mm-grid">
          <label class="mm-field">
            <span class="mm-field__label">用户名（唯一标识，用于语音点名）</span>
            <input
              v-model="createForm.username"
              type="text"
              class="mm-input"
              maxlength="64"
              placeholder="如：mom"
              required
            />
          </label>
          <label class="mm-field">
            <span class="mm-field__label">显示名</span>
            <input
              v-model="createForm.displayName"
              type="text"
              class="mm-input"
              maxlength="64"
              placeholder="如：妈妈"
            />
          </label>
          <label class="mm-field mm-field--wide">
            <span class="mm-field__label">称呼别名（逗号分隔，最多 10 个，每个 1–20 字）</span>
            <input
              v-model="createForm.aliasesText"
              type="text"
              class="mm-input"
              placeholder="如：妈妈、老妈（语音里叫这些称呼也能匹配到该成员）"
              spellcheck="false"
            />
          </label>
        </div>
        <div class="mm-create__foot">
          <span class="member-management__hint">
            成员档案用于音箱归属、传话点名与通知收件人；手机推送会发到管理员登录的设备。
          </span>
          <button type="submit" class="mm-btn mm-btn--primary" :disabled="creating">
            {{ creating ? '创建中…' : '创建成员' }}
          </button>
        </div>
      </form>

      <p v-if="error" class="mm-error">{{ error }}</p>
      <div v-if="!loading && !members.length" class="mm-empty">暂无家庭成员</div>

      <ul v-else class="mm-list">
        <li v-for="member in members" :key="member.id" class="mm-item">
          <div class="mm-item__head">
            <div class="mm-item__ident">
              <span class="mm-item__name">{{ member.displayName || member.username }}</span>
              <span class="mm-item__username">@{{ member.username }}</span>
              <span class="mm-badge" :class="isAdmin(member) ? 'mm-badge--admin' : ''">
                {{ isAdmin(member) ? '管理员（登录账号）' : '成员' }}
              </span>
              <span class="mm-badge" :class="member.isActive ? 'mm-badge--ok' : 'mm-badge--muted'">
                {{ member.isActive ? '已启用' : '已停用' }}
              </span>
            </div>
            <button
              v-if="!isAdmin(member)"
              type="button"
              class="mm-btn mm-btn--danger"
              :disabled="deletingId === member.id"
              @click="removeMember(member)"
            >
              {{ deletingId === member.id ? '删除中…' : '删除' }}
            </button>
          </div>

          <div class="mm-grid">
            <label class="mm-field">
              <span class="mm-field__label">显示名</span>
              <input v-model="drafts[member.id].displayName" type="text" class="mm-input" maxlength="64" />
            </label>
            <label class="mm-field mm-field--wide">
              <span class="mm-field__label">称呼别名（逗号分隔）</span>
              <input
                v-model="drafts[member.id].aliasesText"
                type="text"
                class="mm-input"
                placeholder="如：妈妈、老妈"
                spellcheck="false"
              />
            </label>
          </div>

          <div class="mm-item__foot">
            <label class="mm-check">
              <input
                type="checkbox"
                :checked="drafts[member.id].isActive"
                :disabled="isAdmin(member)"
                @change="toggleActive(member, ($event.target as HTMLInputElement).checked)"
              />
              <span>启用成员{{ isAdmin(member) ? '（管理员不可停用）' : '（停用会撤销名下音箱授权）' }}</span>
            </label>
            <div class="mm-item__actions">
              <button
                type="button"
                class="mm-btn mm-btn--primary"
                :disabled="busyId === member.id"
                @click="saveMember(member)"
              >
                {{ busyId === member.id ? '保存中…' : '保存' }}
              </button>
            </div>
          </div>
        </li>
      </ul>
    </section>
  </SettingsCard>
</template>

<script setup lang="ts">
import { onMounted, reactive, ref } from 'vue'
import SettingsCard from '@/core/ui/shell/SettingsCard.vue'
import { apiDelete, apiGet, apiPatch, apiPost } from '@/core/http/index'
import { getApiErrorMessage } from '@/core/base/error-message'
import { useChromeStore } from '@/core/state/chrome-store'
import type { HouseholdMember } from '@/modules/voice/api/voice-devices'
import '@/modules/system/styles/member-management-panel.css'

interface MemberDraft {
  displayName: string
  aliasesText: string
  isActive: boolean
}

const chrome = useChromeStore()
const members = ref<HouseholdMember[]>([])
const drafts = reactive<Record<string, MemberDraft>>({})
const loading = ref(false)
const creating = ref(false)
const error = ref('')
const busyId = ref('')
const deletingId = ref('')
const createForm = reactive({
  username: '',
  displayName: '',
  aliasesText: '',
})

function isAdmin(member: HouseholdMember) {
  return String(member.role || '').toUpperCase() === 'ADMIN'
}

function parseAliases(text: string): string[] {
  return text
    .split(/[,，、\n]+/)
    .map((item) => item.trim())
    .filter(Boolean)
}

function resetDrafts(list: HouseholdMember[]) {
  for (const key of Object.keys(drafts)) delete drafts[key]
  for (const member of list) {
    drafts[member.id] = {
      displayName: member.displayName || '',
      aliasesText: (member.aliases || []).join('，'),
      isActive: member.isActive !== false,
    }
  }
}

async function loadMembers() {
  loading.value = true
  error.value = ''
  try {
    const res = await apiGet<HouseholdMember[]>('/auth/users')
    members.value = Array.isArray(res.data) ? res.data : []
    resetDrafts(members.value)
  } catch (err) {
    error.value = getApiErrorMessage(err, '成员列表加载失败')
  } finally {
    loading.value = false
  }
}

async function createMember() {
  creating.value = true
  error.value = ''
  try {
    await apiPost('/auth/users', {
      username: createForm.username.trim(),
      displayName: createForm.displayName.trim() || null,
      aliases: parseAliases(createForm.aliasesText),
    })
    createForm.username = ''
    createForm.displayName = ''
    createForm.aliasesText = ''
    chrome.notify('成员已创建', 'success')
    await loadMembers()
  } catch (err) {
    error.value = getApiErrorMessage(err, '创建成员失败')
  } finally {
    creating.value = false
  }
}

async function saveMember(member: HouseholdMember) {
  const draft = drafts[member.id]
  if (!draft) return
  busyId.value = member.id
  error.value = ''
  try {
    const payload: Record<string, unknown> = {
      displayName: draft.displayName.trim() || null,
      aliases: parseAliases(draft.aliasesText),
    }
    const res = await apiPatch<HouseholdMember>(`/auth/users/${encodeURIComponent(member.id)}`, payload)
    const index = members.value.findIndex((item) => item.id === member.id)
    if (index >= 0) members.value[index] = res.data
    chrome.notify('成员信息已保存', 'success')
  } catch (err) {
    error.value = getApiErrorMessage(err, '保存成员信息失败')
  } finally {
    busyId.value = ''
  }
}

async function toggleActive(member: HouseholdMember, active: boolean) {
  const draft = drafts[member.id]
  if (!draft) return
  const previous = draft.isActive
  draft.isActive = active
  error.value = ''
  try {
    const res = await apiPatch<HouseholdMember>(`/auth/users/${encodeURIComponent(member.id)}`, {
      isActive: active,
    })
    const index = members.value.findIndex((item) => item.id === member.id)
    if (index >= 0) members.value[index] = res.data
    chrome.notify(active ? '成员已启用' : '成员已停用并撤销音箱授权', 'success')
  } catch (err) {
    draft.isActive = previous
    error.value = getApiErrorMessage(err, '更新启用状态失败')
  }
}

async function removeMember(member: HouseholdMember) {
  if (
    !window.confirm(
      `确认删除成员「${member.displayName || member.username}」？其名下音箱授权会被撤销，已创建的本人提醒任务也会停用。`,
    )
  ) {
    return
  }
  deletingId.value = member.id
  error.value = ''
  try {
    await apiDelete(`/auth/users/${encodeURIComponent(member.id)}`)
    chrome.notify('成员已删除', 'success')
    await loadMembers()
  } catch (err) {
    error.value = getApiErrorMessage(err, '删除成员失败')
  } finally {
    deletingId.value = ''
  }
}

onMounted(() => {
  void loadMembers()
})
</script>
