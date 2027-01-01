<!-- 通用设置「锁屏屏保」区段。统一配置启用、空闲超时、样式、配色/场景、默认展示模式，保存到 AppConfig.screensaver；细粒度视觉参数跳转高级参数 screensaver 分区。 -->
<template>
  <div class="settings-hub-section">
    <SettingsCard full static>
      <CardIntro
        :icon="Moon"
        icon-class="general-intro-icon--violet"
        orb-class="orb-violet"
        eyebrow="锁屏屏保"
        :description="'空闲超时后所有终端全屏显示时钟 / 天气锁屏；关闭后所有终端不再自动进入。'"
      />

      <div class="ss-shell">
        <FeatureMaster
          class="settings-feature-master--inset wk-mt-5"
          :icon="Moon"
          tone="accent"
          :active="form.enabled"
          :title="'启用锁屏屏保'"
          :hint="
            form.enabled
              ? '保存后立即生效：所有终端空闲超时后自动进入锁屏'
              : '关闭后所有终端不再自动进入锁屏屏保'
          "
        >
          <template #actions>
            <SwitchToggle v-model="form.enabled" aria-label="启用锁屏屏保" />
          </template>
        </FeatureMaster>

        <template v-if="form.enabled">
          <div class="settings-slider-group ss-range wk-mt-5">
            <RangeField
              :model-value="form.idleMinutes"
              :label="'空闲多久进入屏保'"
              :min="1"
              :max="60"
              :step="1"
              unit="分钟"
              :hint="idleHint"
              @update:model-value="onIdleMinutesInput"
            />
          </div>

          <div class="ss-settings wk-mt-5">
            <section class="ss-block">
              <header class="ss-block__head">
                <div class="ss-block__copy">
                  <h4 class="ss-block__title">屏保样式</h4>
                  <p class="ss-block__desc">{{ activeStyle.hint }}</p>
                </div>
                <span class="ss-block__badge">{{ activeStyle.label }}</span>
              </header>

              <div class="ss-style-grid" role="group" aria-label="屏保样式">
                <button
                  v-for="opt in STYLE_OPTIONS"
                  :key="opt.value"
                  type="button"
                  class="ss-style-option"
                  :class="{ 'is-active': form.style === opt.value }"
                  :aria-pressed="form.style === opt.value"
                  @click="form.style = opt.value"
                >
                  <span
                    class="ss-style-preview"
                    :class="`ss-style-preview--${opt.value}`"
                    aria-hidden="true"
                  >
                    <SaverStylePreview
                      v-if="opt.value !== 'classic'"
                      :face-style="opt.value"
                      :palette="form.palette"
                      :scene="form.scene"
                    />
                    <span v-else class="ss-classic-preview">
                      <span class="ss-classic-preview__time">21:36</span>
                      <span class="ss-classic-preview__date">1月1日 星期四</span>
                    </span>
                    <span v-if="form.style === opt.value" class="ss-style-option__check">
                      <Check aria-hidden="true" />
                    </span>
                  </span>
                  <span class="ss-style-option__name">{{ opt.label }}</span>
                  <span class="ss-style-option__hint">{{ opt.hint }}</span>
                </button>
              </div>

              <div v-if="form.style === 'silk'" class="ss-sub">
                <span class="ss-sub__label">流光配色</span>
                <div class="ss-segments" role="group" aria-label="流光配色">
                  <button
                    v-for="opt in PALETTE_OPTIONS"
                    :key="opt.value"
                    type="button"
                    class="ss-segment"
                    :class="{ 'is-active': form.palette === opt.value }"
                    :aria-pressed="form.palette === opt.value"
                    @click="form.palette = opt.value"
                  >
                    <span
                      class="ss-segment__swatch"
                      :style="{ background: opt.swatch }"
                      aria-hidden="true"
                    />
                    {{ opt.label }}
                  </button>
                </div>
                <div class="ss-toggle-row">
                  <div class="ss-toggle-row__copy">
                    <div class="ss-toggle-row__title">流光动效</div>
                    <div class="ss-toggle-row__hint">关闭后保持静止渐变，适合低性能终端</div>
                  </div>
                  <SwitchToggle v-model="form.motion" aria-label="流光动效" />
                </div>
              </div>

              <div v-else-if="form.style === 'arrival'" class="ss-sub">
                <span class="ss-sub__label">归家场景</span>
                <div class="ss-segments" role="group" aria-label="归家场景">
                  <button
                    v-for="opt in SCENE_OPTIONS"
                    :key="opt.value"
                    type="button"
                    class="ss-segment"
                    :class="{ 'is-active': form.scene === opt.value }"
                    :aria-pressed="form.scene === opt.value"
                    @click="form.scene = opt.value"
                  >
                    {{ opt.label }}
                  </button>
                </div>
              </div>
            </section>

            <section class="ss-block">
              <header class="ss-block__head">
                <div class="ss-block__copy">
                  <h4 class="ss-block__title">显示内容</h4>
                  <p class="ss-block__desc">进入屏保后默认展示的内容</p>
                </div>
                <span class="ss-block__badge">{{ activeMode.label }}</span>
              </header>

              <div class="ss-stack">
                <div class="ss-segments" role="group" aria-label="默认展示模式">
                  <button
                    v-for="opt in MODE_OPTIONS"
                    :key="opt.value"
                    type="button"
                    class="ss-segment"
                    :class="{
                      'is-active': effectiveMode === opt.value,
                      'is-disabled': isModeDisabled(opt.value),
                    }"
                    :disabled="isModeDisabled(opt.value)"
                    :aria-pressed="effectiveMode === opt.value"
                    @click="selectMode(opt.value)"
                  >
                    {{ opt.label }}
                  </button>
                </div>
                <div class="ss-toggle-row">
                  <div class="ss-toggle-row__copy">
                    <div class="ss-toggle-row__title">启用天气锁屏</div>
                    <div class="ss-toggle-row__hint">{{ weatherToggleHint }}</div>
                  </div>
                  <SwitchToggle
                    v-model="form.enableWeatherMode"
                    :disabled="form.style !== 'classic'"
                    aria-label="启用天气锁屏"
                  />
                </div>
                <p class="ss-settings__note">
                  <template v-if="form.style === 'classic'">
                    经典样式支持在「高级外观参数」中细调时钟 / 天气各元素显隐、字号与防烧屏。
                  </template>
                  <template v-else>
                    当前为样式屏保，仅显示时钟；切换到经典样式后才可启用天气锁屏或随机切换。
                  </template>
                </p>
              </div>
            </section>
          </div>
        </template>

        <div class="ss-actions">
          <button
            type="button"
            class="settings-btn-accent"
            :disabled="saving || !isDirty"
            @click="onSave"
          >
            {{ saving ? '保存中…' : '保存屏保设置' }}
          </button>
          <button type="button" class="settings-btn-ghost" @click="goAdvanced">
            {{ '高级外观参数' }}
          </button>
          <span v-if="!isDirty && !saving" class="ss-actions__status">{{ '已与服务器同步' }}</span>
        </div>
      </div>
    </SettingsCard>
  </div>
</template>

<script setup>
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import { useRouter } from 'vue-router'
import { Check, Moon } from '@lucide/vue'
import SettingsCard from '@/core/ui/shell/SettingsCard.vue'
import CardIntro from '@/core/ui/shell/CardIntro.vue'
import FeatureMaster from '@/core/ui/shared-layout/FeatureMaster.vue'
import RangeField from '@/core/ui/shared-layout/RangeField.vue'
import SwitchToggle from '@/core/ui/shared-layout/SwitchToggle.vue'
import SaverStylePreview from '@/modules/settings/components/appearance/SaverStylePreview.vue'
import { SAVER_PALETTE_SWATCHES } from '@/modules/dashboard/model/screensaver/faces'
import { handleSystemConfigPatchError, patchSystemConfig } from '@/modules/layout/composables/use-system-config'
import {
  getConfigSection,
  loadFrontendConfig,
  onConfigChange,
  reloadFrontendConfig,
} from '@/core/config/frontend-config.store.ts'
import { useChromeStore } from '../../../../core/state/chrome-store'

const STYLE_OPTIONS = [
  { value: 'classic', label: '经典', hint: '时钟 / 天气，可细调元素' },
  { value: 'simple', label: '极简', hint: '表盘刻度与日期' },
  { value: 'silk', label: '流光', hint: '流光渐变背景' },
  { value: 'flip', label: '翻页', hint: '翻页时钟' },
  { value: 'arrival', label: '归家', hint: '城市 / 山野归家画面' },
]
// 色块直接取 faces.ts 的真实配色，避免预览与实际流光不一致。
const PALETTE_OPTIONS = [
  { value: 'dusk', label: '暮霞' },
  { value: 'aurora', label: '极光' },
  { value: 'dawn', label: '晨曦' },
  { value: 'moon', label: '月华' },
].map((opt) => ({ ...opt, swatch: SAVER_PALETTE_SWATCHES.get(opt.value) || '' }))
const SCENE_OPTIONS = [
  { value: 'city', label: '江边城市' },
  { value: 'cabin', label: '山间住宅' },
]
const MODE_OPTIONS = [
  { value: 'random', label: '随机切换' },
  { value: 'clock', label: '时钟' },
  { value: 'weather', label: '天气' },
]
const STYLE_VALUES = new Set(STYLE_OPTIONS.map((opt) => opt.value))
const PALETTE_VALUES = new Set(PALETTE_OPTIONS.map((opt) => opt.value))
const SCENE_VALUES = new Set(SCENE_OPTIONS.map((opt) => opt.value))
const MODE_VALUES = new Set(MODE_OPTIONS.map((opt) => opt.value))
const FORM_KEYS = ['enabled', 'idleMinutes', 'style', 'palette', 'motion', 'scene', 'defaultMode', 'enableWeatherMode']

const router = useRouter()
const chrome = useChromeStore()
const saving = ref(false)

function pickString(value, allowed, fallback) {
  const text = String(value ?? '')
  return allowed.has(text) ? text : fallback
}

function readPower() {
  const ss = getConfigSection('screensaver') || {}
  const ui = getConfigSection('ui') || {}
  const enabled = (ss.screensaverEnabled ?? ui.screensaverEnabled ?? true) !== false
  const idleMs = Math.max(
    10000,
    Math.min(3600000, Number(ss.screensaverIdleMs ?? ui.screensaverIdleMs ?? 120000) || 120000),
  )
  const idleMinutes = Math.min(60, Math.max(1, Math.round(idleMs / 60000)))
  return {
    enabled,
    idleMinutes,
    style: pickString(String(ss.style ?? '').trim(), STYLE_VALUES, 'classic'),
    palette: pickString(String(ss.palette ?? '').trim(), PALETTE_VALUES, 'dusk'),
    motion: ss.motion !== false,
    scene: pickString(String(ss.scene ?? '').trim(), SCENE_VALUES, 'city'),
    defaultMode: pickString(String(ss.defaultMode ?? '').trim(), MODE_VALUES, 'random'),
    enableWeatherMode: ss.enableWeatherMode === true,
    idleMs,
  }
}

function formatIdleExact(ms) {
  const totalSeconds = Math.max(1, Math.round(ms / 1000))
  if (totalSeconds % 60 === 0) return `${totalSeconds / 60} 分钟`
  if (totalSeconds > 60) return `${Math.floor(totalSeconds / 60)} 分 ${totalSeconds % 60} 秒`
  return `${totalSeconds} 秒`
}

const initialPower = readPower()
const baseline = reactive({ ...initialPower })
const form = reactive({ ...initialPower })
const baselineIdleMs = ref(initialPower.idleMs)
const idleTouched = ref(false)

const activeStyle = computed(() => STYLE_OPTIONS.find((opt) => opt.value === form.style) || STYLE_OPTIONS[0])
const isClassicStyle = computed(() => form.style === 'classic')
const effectiveMode = computed(() => {
  if (form.style !== 'classic') return 'clock'
  if (!form.enableWeatherMode) return 'clock'
  return form.defaultMode
})
const activeMode = computed(() => MODE_OPTIONS.find((opt) => opt.value === effectiveMode.value) || MODE_OPTIONS[0])
const isDirty = computed(() => FORM_KEYS.some((key) => form[key] !== baseline[key]))
const idleHint = computed(() => {
  const ms = idleTouched.value
    ? Math.min(3_600_000, Math.max(10_000, Math.round(form.idleMinutes * 60000)))
    : baselineIdleMs.value
  if (ms % 60000 !== 0) {
    return `当前精确值 ${formatIdleExact(ms)}；仅修改其他设置时会原样保留`
  }
  return '推荐 2 分钟；保存后同步到所有终端立即生效'
})
const weatherToggleHint = computed(() => {
  if (!isClassicStyle.value) return '样式屏保仅时钟模式生效，切换到经典样式后可启用天气锁屏'
  if (form.enableWeatherMode) return '开启后可在时钟与天气锁屏之间切换'
  return '开启后支持天气锁屏或随机切换'
})

function isModeDisabled(mode) {
  if (!isClassicStyle.value) return true
  if (mode === 'clock') return false
  return !form.enableWeatherMode
}

function selectMode(mode) {
  if (isModeDisabled(mode)) return
  form.defaultMode = mode
}

function onIdleMinutesInput(value) {
  const minutes = Number(value)
  if (!Number.isFinite(minutes)) return
  idleTouched.value = true
  form.idleMinutes = minutes
}

function syncFromConfig() {
  const next = readPower()
  const dirty = FORM_KEYS.some((key) => form[key] !== baseline[key])
  baselineIdleMs.value = next.idleMs
  Object.assign(baseline, next)
  if (!dirty) {
    idleTouched.value = false
    Object.assign(form, next)
  }
}

let unsub = null

onMounted(async () => {
  await loadFrontendConfig()
  syncFromConfig()
  unsub = onConfigChange((sections) => {
    if (!sections || sections.includes('screensaver') || sections.includes('ui')) {
      syncFromConfig()
    }
  })
})

onUnmounted(() => {
  unsub?.()
})

async function onSave() {
  if (saving.value || !isDirty.value) return
  saving.value = true
  try {
    // 分钟滑杆未动时保留服务端精确毫秒值（如 30 秒配置），避免被四舍五入成整分钟。
    const idleMs = idleTouched.value
      ? Math.min(3_600_000, Math.max(10_000, Math.round(form.idleMinutes * 60000)))
      : baselineIdleMs.value
    const modeToSave = effectiveMode.value
    await patchSystemConfig({
      screensaver: {
        screensaverEnabled: form.enabled,
        screensaverIdleMs: idleMs,
        style: form.style,
        palette: form.palette,
        motion: form.motion,
        scene: form.scene,
        defaultMode: modeToSave,
        enableWeatherMode: form.enableWeatherMode,
      },
    })
    await reloadFrontendConfig()
    baselineIdleMs.value = idleMs
    idleTouched.value = false
    Object.assign(baseline, {
      enabled: form.enabled,
      idleMinutes: Math.min(60, Math.max(1, Math.round(idleMs / 60000))),
      style: form.style,
      palette: form.palette,
      motion: form.motion,
      scene: form.scene,
      defaultMode: modeToSave,
      enableWeatherMode: form.enableWeatherMode,
    })
    form.idleMinutes = baseline.idleMinutes
    form.defaultMode = modeToSave
    Object.assign(form, baseline)
    chrome.notify(form.enabled ? '屏保设置已保存' : '屏保已关闭', 'success')
  } catch (e) {
    if (await handleSystemConfigPatchError(e, chrome)) return
    chrome.notify('保存屏保设置失败', 'error')
  } finally {
    saving.value = false
  }
}

function goAdvanced() {
  router.push({ path: '/settings', query: { tab: 'params', section: 'screensaver' } })
}
</script>

<style scoped>
/* 单列铺满卡片宽度，避免 .settings-slider-group 两列网格只占左半栏 */
.settings-slider-group.ss-range {
  grid-template-columns: minmax(0, 1fr);
}

.ss-settings {
  display: flex;
  flex-direction: column;
  gap: var(--wk-space-4);
}

.ss-block {
  padding: var(--wk-space-4);
  border-radius: var(--wk-radius-card, 12px);
  border: 1px solid var(--wk-line, rgba(255, 255, 255, 0.09));
  background: var(--wk-nested-bg, rgba(0, 0, 0, 0.18));
}

.ss-block__head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: var(--wk-space-3);
  margin-bottom: var(--wk-space-3);
}

.ss-block__copy {
  min-width: 0;
}

.ss-block__title {
  margin: 0;
  font-size: var(--set-fs-body-sm, 13px);
  font-weight: 700;
  line-height: 1.35;
  color: var(--wk-ink, #f5f7f9);
}

.ss-block__desc {
  margin: 2px 0 0;
  font-size: var(--set-fs-micro, 12px);
  line-height: 1.45;
  color: var(--wk-muted, #8794a1);
}

.ss-block__badge {
  flex-shrink: 0;
  padding: 3px 9px;
  border-radius: var(--hos-radius-pill, 999px);
  font-size: var(--set-fs-micro, 12px);
  font-weight: 700;
  line-height: 1.5;
  white-space: nowrap;
  color: var(--wk-accent-text, #ffc071);
  background: var(--wk-accent-soft, rgba(255, 157, 46, 0.12));
  border: 1px solid var(--wk-accent-line, rgba(255, 157, 46, 0.32));
}

.ss-style-grid {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: var(--wk-space-3);
}

.ss-style-option {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 3px;
  min-width: 0;
  padding: 8px;
  border: 1px solid var(--wk-line, rgba(255, 255, 255, 0.09));
  border-radius: var(--wk-radius-card, 12px);
  background: rgba(255, 255, 255, 0.03);
  color: var(--wk-ink, #f5f7f9);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.18s ease,
    background-color 0.18s ease,
    box-shadow 0.18s ease,
    transform 0.18s ease;
}

.ss-style-option:hover {
  transform: translateY(-1px);
  border-color: var(--wk-line-strong, rgba(255, 255, 255, 0.2));
  background: var(--wk-surface-2, #1b232c);
}

.ss-style-option:active {
  transform: translateY(0);
}

.ss-style-option.is-active {
  border-color: var(--wk-accent, #ff9d2e);
  background: var(--wk-accent-soft, rgba(255, 157, 46, 0.12));
  box-shadow:
    inset 0 0 0 1px var(--wk-accent-line, rgba(255, 157, 46, 0.32)),
    0 10px 24px rgba(0, 0, 0, 0.24);
}

.ss-style-option:focus-visible,
.ss-segment:focus-visible {
  outline: 2px solid var(--wk-accent-bright, #ffb358);
  outline-offset: 2px;
}

.ss-style-option.is-active .ss-style-option__name {
  color: var(--wk-accent-text, #ffc071);
}

.ss-style-preview {
  position: relative;
  display: grid;
  place-items: center;
  width: 100%;
  aspect-ratio: 16 / 9;
  margin-bottom: 5px;
  border-radius: 9px;
  overflow: hidden;
  background: #03070e;
  box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.07);
}

.ss-style-preview > .saver-swatch {
  position: absolute;
  inset: 0;
  z-index: 0;
}

.ss-style-option__check {
  position: absolute;
  top: 6px;
  right: 6px;
  z-index: 2;
  display: grid;
  place-items: center;
  width: 20px;
  height: 20px;
  border-radius: 50%;
  color: var(--wk-on-accent, #201308);
  background: var(--wk-accent, #ff9d2e);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.35);
}

.ss-style-option__check svg {
  width: 12px;
  height: 12px;
}

.ss-style-preview--classic {
  container-type: inline-size;
  background:
    radial-gradient(circle at 78% 18%, rgba(137, 180, 214, 0.34), transparent 55%),
    linear-gradient(160deg, #1b2a3a 0%, #0a111a 58%, #04070c 100%);
}

.ss-classic-preview {
  position: relative;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  text-align: center;
}

.ss-classic-preview__time {
  font-size: clamp(18px, 18cqw, 48px);
  font-weight: 650;
  line-height: 1.1;
  letter-spacing: 0.02em;
  font-variant-numeric: tabular-nums;
  color: #f5f7fa;
  text-shadow: 0 2px 10px rgba(0, 0, 0, 0.4);
}

.ss-classic-preview__date {
  font-size: clamp(9px, 7cqw, 16px);
  line-height: 1.2;
  letter-spacing: 0.06em;
  color: rgba(226, 236, 246, 0.74);
}

.ss-style-option__name {
  padding: 0 2px;
  font-size: var(--set-fs-body-sm, 13px);
  font-weight: 650;
  line-height: 1.35;
}

.ss-style-option__hint {
  display: -webkit-box;
  padding: 0 2px;
  overflow: hidden;
  font-size: var(--set-fs-micro, 11px);
  line-height: 1.4;
  color: var(--wk-muted, #8794a1);
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
}

.ss-sub {
  display: flex;
  flex-direction: column;
  gap: var(--wk-space-3);
  margin-top: var(--wk-space-4);
  padding-top: var(--wk-space-3-5);
  border-top: 1px solid var(--wk-line, rgba(255, 255, 255, 0.09));
}

.ss-sub__label {
  font-size: var(--set-fs-micro, 12px);
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--wk-muted, #8794a1);
}

.ss-stack {
  display: flex;
  flex-direction: column;
  gap: var(--wk-space-3);
}

.ss-segments {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: minmax(0, 1fr);
  gap: 3px;
  padding: 3px;
  border-radius: var(--wk-radius-nested, 10px);
  background: rgba(0, 0, 0, 0.24);
  border: 1px solid var(--wk-line, rgba(255, 255, 255, 0.09));
}

.ss-segment {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 0;
  min-height: 30px;
  padding: 5px 10px;
  border: 0;
  border-radius: var(--wk-radius-nested, 8px);
  background: transparent;
  color: var(--wk-ink-body, #d9e0e5);
  font: inherit;
  font-size: var(--set-fs-caption, 12px);
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition:
    background-color 0.16s ease,
    color 0.16s ease,
    box-shadow 0.16s ease;
}

.ss-segment:hover {
  color: var(--wk-ink, #f5f7f9);
  background: var(--wk-surface-2, #1b232c);
}

.ss-segment:disabled,
.ss-segment.is-disabled {
  opacity: 0.42;
  cursor: not-allowed;
}

.ss-segment:disabled:hover,
.ss-segment.is-disabled:hover {
  color: var(--wk-ink-body, #d9e0e5);
  background: transparent;
}

.ss-segment.is-active {
  color: var(--wk-on-accent, #201308);
  background: var(--wk-accent, #ff9d2e);
  box-shadow:
    0 1px 3px rgba(0, 0, 0, 0.3),
    inset 0 1px 0 rgba(255, 255, 255, 0.18);
}

.ss-segment.is-active:hover {
  color: var(--wk-on-accent, #201308);
  background: var(--wk-accent-bright, #ffb358);
}

.ss-segment__swatch {
  flex-shrink: 0;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  border: 1px solid rgba(255, 255, 255, 0.28);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.3);
}

.ss-segment.is-active .ss-segment__swatch {
  border-color: rgba(32, 19, 8, 0.45);
}

.ss-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: var(--wk-space-4);
  padding: 10px 12px;
  border: 1px solid var(--wk-line, rgba(255, 255, 255, 0.09));
  border-radius: var(--wk-radius-nested, 10px);
  background: rgba(255, 255, 255, 0.025);
}

.ss-toggle-row__copy {
  min-width: 0;
}

.ss-toggle-row__title {
  font-size: var(--set-fs-body-sm, 13px);
  font-weight: 600;
  line-height: 1.4;
  color: var(--wk-ink, #f5f7f9);
}

.ss-toggle-row__hint {
  margin-top: 2px;
  font-size: var(--set-fs-micro, 12px);
  line-height: 1.45;
  color: var(--wk-muted, #8794a1);
}

.ss-settings__note {
  margin: 0;
  padding-left: 10px;
  border-left: 2px solid var(--wk-line-strong, rgba(255, 255, 255, 0.2));
  font-size: var(--set-fs-micro, 12px);
  line-height: 1.55;
  color: var(--wk-muted, #8794a1);
}

.ss-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: var(--wk-space-3);
  margin-top: var(--wk-space-5);
}

.ss-actions__status {
  font-size: var(--set-fs-micro, 12px);
  color: var(--wk-muted, #8794a1);
}

@media (prefers-reduced-motion: reduce) {
  .ss-style-option,
  .ss-style-option:hover,
  .ss-style-option:active {
    transform: none;
    transition: none;
  }
}

@container settings-scroll (max-width: 900px) {
  .ss-style-grid {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }
}

@container settings-scroll (max-width: 560px) {
  .ss-style-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
