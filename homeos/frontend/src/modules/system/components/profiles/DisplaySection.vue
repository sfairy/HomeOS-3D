<!-- 显示方案区段。 -->
<template>
  <div class="settings-hub-section">
    <SettingsCard full static extra-class="profiles-shell">
      <FlowBand
        :steps="profileFlowSteps"
        class="pd-flow-band"
        band-class="pd-flow-band__shell"
        collapsible
        default-collapsed
        toggle-label="方案流程"
        :collapsed-summary="profileFlowSummary"
      >
        <template #stats>
          <FlowStat
            :label="'方案数量'"
            :value="layoutStore.availableProfiles?.length || 0"
            tone="accent"
            val-tone="accent"
          />
          <FlowStat
            :label="'当前方案'"
            :value="layoutStore.activeProfileId || '—'"
            tone="sky"
            val-tone="sky"
          />
        </template>
      </FlowBand>

      <ApiQueryState
        :loading="layoutStore.isProfilesLoading"
        :error="layoutStore.profilesLoadError"
        error-title="显示方案加载失败"
        tone="indigo"
      >
        <header class="profile-section__head">
          <div>
            <p class="profile-section__eyebrow">{{ '终端方案' }}</p>
            <h3 class="profile-section__title">{{ '已绑定显示方案' }}</h3>
          </div>
          <span v-if="layoutStore.availableProfiles?.length" class="profile-section__badge">{{
            `${layoutStore.availableProfiles.length} 个`
          }}</span>
        </header>

        <div v-if="showCreateProfile" class="settings-note-box wk-mb-4">
          <p class="pd-section-eyebrow wk-font-bold wk-mb-3 wk-uppercase wk-tracking-wider wk-text-12-px">
            {{ '新方案 ID（推荐使用设备名称）' }}
          </p>
          <div class="wk-flex wk-flex-col wk-gap-3 wk-sm-flex-row">
            <input aria-label="'输入新方案唯一 ID...'"
              v-model="newProfileName"
              type="text"
              :placeholder="'输入新方案唯一 ID...'"
              class="settings-field wk-flex-1"
              @keyup.enter="createNewProfile"
            />
            <button type="button" class="settings-btn-accent wk-shrink-0" @click="createNewProfile">
              {{ '确认克隆' }}
            </button>
          </div>
          <p class="wk-text-12-px pd-desc wk-mt-2">
            {{ '从当前 UI 布局克隆一份新方案，不含联动器与系统参数。' }}
          </p>
        </div>

        <div v-if="layoutStore.availableProfiles?.length" class="profile-list">
          <article
            v-for="p in layoutStore.availableProfiles"
            :key="p.projectId"
            :class="[
              'profile-card',
              p.projectId === layoutStore.activeProfileId && 'profile-card--active',
            ]"
          >
            <div class="profile-card__main">
              <span
                class="profile-card__orb"
                :class="p.projectId === layoutStore.activeProfileId && 'profile-card__orb--active'"
              />
              <div class="profile-card__info">
                <div class="profile-card__title-row">
                  <h4 class="profile-card__name">{{ profileLabel(p.projectId) }}</h4>
                  <span v-if="p.projectId === 'default'" class="profile-card__tag">{{
                    '系统默认'
                  }}</span>
                  <span
                    v-if="p.projectId === layoutStore.activeProfileId"
                    class="profile-card__active-badge"
                    >{{ '当前' }}</span
                  >
                </div>
                <p class="profile-card__meta">{{ formatLastSaved(p.updatedAt) }}</p>
                <p class="profile-card__id wk-font-mono">{{ p.projectId }}</p>
              </div>
            </div>
            <div class="profile-card__actions">
              <button
                v-if="p.projectId !== layoutStore.activeProfileId"
                type="button"
                class="profile-card__btn profile-card__btn--switch"
                :title="'切换到此方案'"
                :aria-label="'切换到此方案'"
                @click="switchToProfile(p.projectId)"
              >
                <RefreshCw class="wk-w-16 wk-h-16" />
              </button>
              <button
                v-if="p.projectId !== layoutStore.activeProfileId && p.projectId !== 'default'"
                type="button"
                class="profile-card__btn profile-card__btn--delete"
                :title="'删除方案'"
                :aria-label="'删除方案'"
                @click="onDeleteProfile(p.projectId)"
              >
                <Trash2 class="wk-w-16 wk-h-16" />
              </button>
            </div>
          </article>
        </div>
        <SettingsEmptyState
          v-else-if="!layoutStore.isProfilesLoading"
          :icon="Monitor"
          title="暂无显示方案"
          description="创建新方案以保存不同的 UI 布局与侧栏组态"
          tone="indigo"
        >
          <template #actions>
            <button
              type="button"
              class="settings-premium-empty__btn settings-premium-empty__btn--accent"
              @click="showCreateProfile = !showCreateProfile"
            >
              {{ '新建方案' }}
            </button>
          </template>
        </SettingsEmptyState>
      </ApiQueryState>

      <div class="profile-section__divider" />

      <div class="pd-bind-row">
        <div class="settings-note-box pd-local-box">
          <p class="pd-section-eyebrow wk-font-bold wk-mb-2 wk-uppercase wk-tracking-wider wk-text-12-px">
            {{ '本终端' }}
          </p>
          <div class="wk-flex wk-flex-wrap wk-items-center wk-justify-between wk-gap-3">
            <div class="wk-min-w-0">
              <p class="pd-local-title">{{ localTerminalLabel }}</p>
              <p class="wk-text-12-px pd-mono-faint wk-font-mono wk-mt-0.5">
                {{ shortClientId(localClientId) }}
              </p>
              <p class="wk-text-12-px pd-info-text wk-mt-1">
                {{ '当前方案' }}:
                <span class="pd-accent-mono wk-font-mono">{{ localBinding.profileId }}</span>
              </p>
            </div>
            <button
              type="button"
              class="settings-btn-accent wk-text-xs wk-shrink-0"
              :disabled="bindingActionLoading"
              @click="bindCurrentTerminal"
            >
              {{ bindingActionLoading ? '绑定中…' : '绑定到当前方案' }}
            </button>
          </div>
        </div>

        <div class="settings-note-box">
          <p class="pd-section-eyebrow-neutral wk-font-bold wk-mb-2 wk-uppercase wk-tracking-wider wk-text-12-px">
            {{ '新终端默认策略' }}
          </p>
          <div class="wk-flex wk-flex-wrap wk-items-center wk-gap-3">
            <HosSelect
              variant="settings"
              trigger-class="wk-text-xs wk-max-w-320"
              v-model="newTerminalDefault"
              :disabled="defaultsLoading || defaultsSaving"
            >
              <option value="activeProfile">{{ '跟随当前激活方案' }}</option>
              <option value="default">{{ '使用 default 方案' }}</option>
            </HosSelect>
            <button
              type="button"
              class="settings-btn-ghost wk-text-xs"
              :disabled="defaultsSaving"
              @click="saveNewTerminalDefault"
            >
              {{ defaultsSaving ? '保存中…' : '保存策略' }}
            </button>
          </div>
          <p class="wk-text-12-px pd-desc wk-mt-2">
            {{ '无 URL、无本地缓存、无绑定时，新设备使用上述策略。' }}
          </p>
        </div>
      </div>

      <div class="wk-mt-4 wk-pt-4 wk-border-t wk-border-white-5">
        <header class="profile-section__head wk-mb-3">
          <div>
            <p class="profile-section__eyebrow">{{ '跨设备绑定' }}</p>
            <h3 class="profile-section__title">{{ '已注册终端' }}</h3>
          </div>
          <span v-if="!bindingsLoading" class="profile-section__badge">{{
            `${terminalBindings.length} 台`
          }}</span>
        </header>
        <ApiQueryState
          :loading="bindingsLoading"
          :error="bindingsError"
          error-title="终端绑定加载失败"
          tone="indigo"
        >
          <div v-if="terminalBindings.length" class="profile-list">
            <article v-for="b in terminalBindings" :key="b.clientId" class="profile-card">
              <div class="profile-card__main">
                <span class="profile-card__orb" />
                <div class="profile-card__info">
                  <div class="profile-card__title-row">
                    <h4 class="profile-card__name">{{ b.label || '未命名终端' }}</h4>
                    <span v-if="b.clientId === localClientId" class="profile-card__active-badge">{{
                      '本机'
                    }}</span>
                  </div>
                  <p class="profile-card__meta wk-font-mono wk-text-12-px">
                    {{ shortClientId(b.clientId) }}
                  </p>
                  <div class="profile-card__bind-row">
                    <HosSelect
                      variant="inline"
                      trigger-class="profile-card__profile-select"
                      :model-value="b.profileId"
                      :disabled="bindingActionLoading"
                      @update:model-value="
                        (v) => updateTerminalBindingProfile(b.clientId, String(v), b.label)
                      "
                    >
                      <option
                        v-for="p in layoutStore.availableProfiles || []"
                        :key="p.projectId"
                        :value="p.projectId"
                      >
                        {{ profileLabel(p.projectId) }}
                      </option>
                    </HosSelect>
                  </div>
                </div>
              </div>
              <div class="profile-card__actions">
                <button
                  type="button"
                  class="profile-card__btn profile-card__btn--delete"
                  :title="'解除绑定'"
                  :aria-label="'解除绑定'"
                  :disabled="bindingActionLoading"
                  @click="removeTerminalBinding(b.clientId)"
                >
                  <Trash2 class="wk-w-16 wk-h-16" />
                </button>
              </div>
            </article>
          </div>
          <p v-else class="wk-text-12-px pd-desc">
            {{ '暂无终端绑定；在各设备上切换方案后将自动注册。' }}
          </p>
        </ApiQueryState>
      </div>
    </SettingsCard>
  </div>
</template>

<script setup>
import SettingsEmptyState from '@/modules/settings/components/shared/SettingsEmptyState.vue'
import { computed } from 'vue'
import HosSelect from '@/modules/entities/components/entity-select/HosSelect.vue'
import { Copy, Monitor, RefreshCw, Smartphone, Trash2 } from '@lucide/vue'
import SettingsCard from '@/modules/settings/components/shell/SettingsCard.vue'
import FlowBand from '@/modules/settings/components/shared-layout/FlowBand.vue'
import FlowStat from '@/modules/settings/components/shared-layout/FlowStat.vue'
import ApiQueryState from '@/core/ui/ApiQueryState.vue'
import { useProfilesSection } from '../../model/profiles/index'

const profileFlowSteps = [
  { label: 'UI 布局', meta: '布局配置', icon: Monitor, tone: 'in' },
  { label: '方案克隆', meta: '终端方案', icon: Copy, tone: 'mid' },
  { label: '终端绑定', meta: '自动记忆', icon: Smartphone, tone: 'exec' },
  { label: '切换生效', meta: '即时加载', icon: RefreshCw, tone: 'out' },
]

const {
  layoutStore,
  showCreateProfile,
  newProfileName,
  createNewProfile,
  switchToProfile,
  onDeleteProfile,
  profileLabel,
  formatLastSaved,
  localClientId,
  localTerminalLabel,
  shortClientId,
  localBinding,
  terminalBindings,
  bindingsLoading,
  bindingsError,
  bindingActionLoading,
  newTerminalDefault,
  defaultsLoading,
  defaultsSaving,
  saveNewTerminalDefault,
  bindCurrentTerminal,
  removeTerminalBinding,
  updateTerminalBindingProfile,
} = useProfilesSection([
  'layoutStore',
  'showCreateProfile',
  'newProfileName',
  'createNewProfile',
  'switchToProfile',
  'onDeleteProfile',
  'profileLabel',
  'formatLastSaved',
  'localClientId',
  'localTerminalLabel',
  'shortClientId',
  'localBinding',
  'terminalBindings',
  'bindingsLoading',
  'bindingsError',
  'bindingActionLoading',
  'newTerminalDefault',
  'defaultsLoading',
  'defaultsSaving',
  'saveNewTerminalDefault',
  'bindCurrentTerminal',
  'removeTerminalBinding',
  'updateTerminalBindingProfile',
])

const profileFlowSummary = computed(() => {
  const n = layoutStore.availableProfiles?.length || 0
  const active = layoutStore.activeProfileId || '—'
  return `${n} 个方案 · ${active}`
})
</script>

<style src="@/modules/system/styles/profiles-display-section.css"></style>
