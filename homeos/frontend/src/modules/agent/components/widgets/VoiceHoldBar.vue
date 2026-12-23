<!-- VoiceHoldBar — 面板内的「按住说话」圆环 + 上浮 HUD（对照源码 circle-voice-hud / circle-mic-btn） -->
<script setup lang="ts">
import { computed } from 'vue'
import { Mic } from '@lucide/vue'
import { useHoldToTalk } from '@/modules/voice/index'

const props = defineProps({
  /** 忙 / 未配置管家时不可按 */
  disabled: { type: Boolean, default: false },
  /** 已识别的临时文本（源码 partialText） */
  transcript: { type: String, default: '' },
  /** 识别整理中：松手后录音已结束，等 STT 出文本 */
  finalizing: { type: Boolean, default: false },
})

const emit = defineEmits<{ start: []; stop: [canceled: boolean] }>()

const { phase, bars, onPointerDown, onPointerMove, onPointerUp, onPointerCancel } = useHoldToTalk({
  enabled: () => !props.disabled,
  onStart: () => emit('start'),
  onStop: (canceled) => emit('stop', canceled),
})

/** HUD 在「按住 / 已取消 / 识别整理中」三种情况下都要在场 */
const hudVisible = computed(() => phase.value !== 'idle' || props.finalizing)

const canceling = computed(() => phase.value === 'cancel')

const statusText = computed(() => {
  if (canceling.value) return '松开手指，取消发送'
  if (props.finalizing) return '识别整理中…'
  return '正在聆听…'
})

const hintText = computed(() => (canceling.value ? '松开手指 · 取消' : '手指上滑 · 取消发送'))

const transcriptText = computed(() => props.transcript || '正在聆听…')
</script>

<template>
  <div class="avh">
    <Transition name="avh-hud">
      <div v-if="hudVisible" class="avh-hud" :class="{ 'avh-hud--cancel': canceling }">
        <div class="avh-status">
          <span class="avh-dot" :class="{ 'avh-dot--cancel': canceling }" aria-hidden="true" />
          <span class="avh-status__text">{{ statusText }}</span>
        </div>
        <p class="avh-transcript">{{ transcriptText }}</p>
        <div class="avh-wave" aria-hidden="true">
          <span
            v-for="(height, index) in bars"
            :key="index"
            class="avh-wave__bar"
            :class="{ 'avh-wave__bar--cancel': canceling }"
            :style="{ height: `${height}px` }"
          />
        </div>
        <p class="avh-hint" :class="{ 'avh-hint--cancel': canceling }">{{ hintText }}</p>
      </div>
    </Transition>

    <button
      type="button"
      class="avh-btn"
      :class="{
        'avh-btn--active': phase === 'holding' || finalizing,
        'avh-btn--cancel': canceling,
      }"
      :disabled="disabled"
      aria-label="按住说话"
      title="按住说话，上滑取消"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerCancel"
      @contextmenu.prevent
    >
      <span class="avh-glow" :class="{ 'avh-glow--active': phase !== 'idle' }" aria-hidden="true" />
      <Mic class="avh-icon" />
    </button>
  </div>
</template>

<style scoped src="@/modules/agent/styles/widgets-voice-hold-bar.css"></style>
