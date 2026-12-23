<!-- 手机竖屏提示层（唯一的竖屏态 UI）。 -->
<template>
  <div
    v-if="visible"
    ref="promptRef"
    class="hos-landscape-prompt"
    role="dialog"
    aria-modal="true"
    aria-labelledby="hos-landscape-prompt-title"
  >
    <div class="hos-landscape-prompt__card">
      <div class="hos-landscape-prompt__icon" aria-hidden="true">⟳</div>
      <h2 id="hos-landscape-prompt-title" class="hos-landscape-prompt__title">请横屏使用</h2>
      <p class="hos-landscape-prompt__text">
        本界面按大屏横屏设计，竖屏下内容会被压得很小。
      </p>
      <p v-if="hint" class="hos-landscape-prompt__hint" role="status">{{ hint }}</p>
      <div class="hos-landscape-prompt__actions">
        <button
          type="button"
          class="hos-landscape-prompt__btn hos-landscape-prompt__btn--primary"
          :disabled="locking"
          @click="requestLandscape"
        >
          {{ locking ? '正在切换…' : '自动横屏' }}
        </button>
        <button type="button" class="hos-landscape-prompt__btn" @click="dismiss">
          继续竖屏使用
        </button>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useLandscapePrompt } from '@/core/ui/use-landscape-prompt'
import { useBackgroundInert } from '@/core/ui/use-background-inert'
import { useFocusTrap } from '@/core/ui/use-focus-trap'
import { useBodyScrollLock } from '@/core/ui/use-body-scroll-lock'

const { visible, locking, hint, requestLandscape, dismiss } = useLandscapePrompt()

const promptRef = ref<HTMLElement | null>(null)
useFocusTrap(promptRef, visible)
useBackgroundInert(promptRef, visible)
useBodyScrollLock(visible, 'LandscapePrompt')
</script>

<style scoped src="@/app/styles/shell-landscape-prompt.css"></style>
