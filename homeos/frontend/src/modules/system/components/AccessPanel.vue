<!-- 访问控制页签（恢复原 homeos「访客模式与设置锁」区块）。提供设置锁启停开关、4–6 位访问 PIN 的分段输入、PIN 强度评估与弱口令提示；配置随侧栏全局「保存全部」持久化。 -->
<template>
  <PageShell
    :active-tab="activeTab"
    tab="access"
    icon-key="user"
    accent="var(--hos-color-accent)"
    layout="single"
    page-class="access-hub"
    body-class="access-hub__body"
  >
    <div class="settings-hub-section access-page">
      <SettingsCard static extra-class="access-card">
        <section :class="['access-security-pane', lockEnabled && 'access-security-pane--active']">
          <header class="access-security-pane__head">
            <div class="access-security-pane__head-main">
              <div class="settings-icon-orb wk-shrink-0 asl-orb-accent">
                <Lock class="wk-w-20 wk-h-20 asl-icon-accent" />
              </div>
              <div class="wk-min-w-0">
                <h3 class="access-security-pane__title">{{ '访客模式与设置锁' }}</h3>
                <p class="access-security-pane__desc">
                  {{ '公共展示场景下，进入设置或修改布局需输入 4–6 位 PIN。' }}
                </p>
              </div>
            </div>
            <div class="access-security-pane__head-action">
              <span
                class="access-security-pane__status"
                :class="lockEnabled && 'access-security-pane__status--on'"
              >
                {{ lockEnabled ? '已启用' : '未开启' }}
              </span>
              <button
                type="button"
                class="toggle-btn access-security-toggle"
                :class="{ on: lockEnabled }"
                :aria-label="lockEnabled ? '关闭设置锁' : '启用设置锁'"
                :aria-pressed="lockEnabled"
                @click="toggleSettingsLock"
              >
                <div class="toggle-dot" :class="{ on: lockEnabled }" />
              </button>
            </div>
          </header>

          <p class="settings-inline-hint settings-inline-hint--info wk-mt-4">
            <Lock class="settings-inline-hint__icon" />
            <span>{{ '设置锁开关与 PIN 保存后立即生效，无需再点「保存全部」。' }}</span>
          </p>

          <div class="access-security-pane__body">
            <Transition name="access-expand" mode="out-in">
              <div v-if="showPinEditor" key="pin" class="access-pin-panel">
                <div v-if="hasPin" class="access-pin-panel wk-mb-3">
                  <label for="oldPinCode" class="access-pin-panel__label">{{ '当前 PIN' }}</label>
                  <input
                    id="oldPinCode"
                    :value="oldPinValue"
                    type="password"
                    maxlength="6"
                    inputmode="numeric"
                    pattern="[0-9]*"
                    autocomplete="off"
                    class="settings-input"
                    aria-label="当前 PIN"
                    @input="sanitizeOldPin"
                  />
                  <p class="access-pin-hint access-pin-hint--info">
                    {{ '已设置过 PIN：重开设置锁或改 PIN 前请先输入当前 PIN。' }}
                  </p>
                </div>
                <label for="pinCode" class="access-pin-panel__label">{{ hasPin ? '新 PIN（可选）' : '访问 PIN' }}</label>
                <div class="access-pin-row">
                  <div class="access-pin-boxes" aria-hidden="true" @click="focusPinInput">
                    <span
                      v-for="i in 6"
                      :key="i"
                      :class="[
                        'access-pin-box',
                        i <= pinLength && 'access-pin-box--filled',
                        i === pinLength + 1 && 'access-pin-box--cursor',
                      ]"
                    >
                      <span v-if="i <= pinLength" class="access-pin-box__dot" />
                    </span>
                  </div>
                  <input
                    id="pinCode"
                    ref="pinInputRef"
                    :value="pinValue"
                    type="password"
                    maxlength="6"
                    inputmode="numeric"
                    pattern="[0-9]*"
                    autocomplete="off"
                    class="access-pin-input-sr"
                    aria-label="访问 PIN"
                    @input="sanitizePin"
                  />
                </div>
                <div class="access-pin-strength">
                  <VProgressBar
                    :value="pinStrengthPercent"
                    :variant="pinStrengthVariant"
                    size="xs"
                  />
                  <span class="access-pin-strength__label">{{ pinStrengthLabel }}</span>
                </div>
                <p v-if="isWeakPin" class="access-pin-hint access-pin-hint--warn">
                  <ShieldCheck class="wk-w-14 wk-h-14 asl-icon-warn wk-shrink-0" />
                  {{ 'PIN 过于简单，请换用不易猜测的组合' }}
                </p>
                <p v-else-if="!canEnableLock" class="access-pin-hint access-pin-hint--warn">
                  <ShieldCheck class="wk-w-14 wk-h-14 asl-icon-warn wk-shrink-0" />
                  {{ pinRequirementHint }}
                </p>
                <p v-if="!lockEnabled" class="access-pin-hint access-pin-hint--info">
                  <Lock class="wk-w-14 wk-h-14 asl-icon-accent-soft wk-shrink-0" />
                  {{ '设置 4–6 位 PIN 后，打开上方开关即可启用。' }}
                </p>
              </div>
              <div v-else key="idle" class="access-pin-idle">
                <div class="access-pin-idle__orb">
                  <Lock class="wk-w-24 wk-h-24 asl-icon-accent-soft" />
                </div>
                <p class="access-pin-idle__title">{{ '设置锁未开启' }}</p>
                <p class="access-pin-idle__desc">
                  {{ '开启后可为大屏终端设置入口配置 4–6 位数字 PIN' }}
                </p>
                <button type="button" class="settings-btn-accent wk-text-xs wk-mt-3" @click="openPinEditor">
                  {{ '设置访问 PIN' }}
                </button>
              </div>
            </Transition>
          </div>

          <footer class="access-security-pane__foot">
            <ShieldCheck class="wk-w-14 wk-h-14 asl-icon-success wk-shrink-0" />
            <span>{{ 'PIN 以哈希保存在本机，仅用于保护设置与编辑器入口' }}</span>
          </footer>
        </section>
      </SettingsCard>

      <SettingsCard static extra-class="access-card">
        <section class="access-security-pane">
          <header class="access-security-pane__head">
            <div class="access-security-pane__head-main">
              <div class="wk-min-w-0">
                <h3 class="access-security-pane__title">{{ '实体访问白名单' }}</h3>
                <p class="access-security-pane__desc">
                  {{ '留空表示当前管理员可访问全部实体。填写后仅允许列出的 entity_id，一行一个。' }}
                </p>
              </div>
            </div>
          </header>
          <div class="access-security-pane__body">
            <textarea
              v-model="restrictionsText"
              class="access-restrictions-input"
              rows="6"
              spellcheck="false"
              placeholder="light.living_room"
            />
            <button
              type="button"
              class="settings-btn-accent wk-text-xs wk-mt-3"
              :disabled="restrictionsSaving"
              @click="saveRestrictions"
            >
              {{ restrictionsSaving ? '保存中…' : '保存白名单' }}
            </button>
          </div>
        </section>
      </SettingsCard>

      <MemberManagementPanel />
    </div>
  </PageShell>
</template>

<script setup>
import '../model/system-style-loader'
/** 访问控制页签：设置锁启停 + 访问 PIN 配置。禁用态默认展示引导卡，点击「设置访问 PIN」展开输入区，避免「未设 PIN 无法启用」的死循环。 */
import { computed, ref } from 'vue'
import { Lock, ShieldCheck } from '@lucide/vue'
import PageShell from '@/core/ui/shell/PageShell.vue'
import SettingsCard from '@/core/ui/shell/SettingsCard.vue'
import VProgressBar from '@/core/ui/primitives/VProgressBar.vue'
import MemberManagementPanel from '@/modules/system/components/MemberManagementPanel.vue'
import { useAccessPanel } from '@/modules/system/model/access-panel'

defineProps({ activeTab: { type: String, default: 'access' } })

const {
  pinInputRef,
  lockEnabled,
  hasPin,
  pinValue,
  oldPinValue,
  pinLength,
  isWeakPin,
  pinStrengthPercent,
  pinStrengthLabel,
  pinStrengthVariant,
  canEnableLock,
  pinRequirementHint,
  restrictionsText,
  restrictionsSaving,
  toggleSettingsLock,
  saveRestrictions,
  sanitizePin,
  sanitizeOldPin,
  focusPinInput,
} = useAccessPanel()

/** 禁用态下是否已手动展开 PIN 输入区（避免未设 PIN 时无法启用） */
const pinEditorOpen = ref(false)
/** 是否展示 PIN 输入区：已启用，或用户主动展开 */
const showPinEditor = computed(() => lockEnabled.value || pinEditorOpen.value)

/** 展开 PIN 输入区并聚焦，便于直接输入 */
function openPinEditor() {
  pinEditorOpen.value = true
  requestAnimationFrame(() => focusPinInput())
}
</script>

