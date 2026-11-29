<script setup lang="ts">
import { toRef, ref } from 'vue'
import { useEscLayer } from '@/kernel/ui/use-esc-stack'
import { useFocusTrap } from '@/kernel/ui/use-focus-trap'
import { useBackgroundInert } from '@/kernel/ui/use-background-inert'
import { useBodyScrollLock } from '@/kernel/ui/use-body-scroll-lock'

const props = defineProps<{
  open: boolean
  title?: string
  rows: Array<{ action: string; keys: string }>
}>()

const emit = defineEmits<{ close: [] }>()

const openRef = toRef(props, 'open')
const rootRef = ref<HTMLElement | null>(null)

// 快捷键面板声明了 aria-modal，就必须把模态该做的三件事做全：
// 焦点锁在面板内、背景从无障碍树里摘掉、底层不跟着滚。
useEscLayer(openRef, () => emit('close'))
useFocusTrap(rootRef, openRef)
useBackgroundInert(rootRef, openRef)
useBodyScrollLock(openRef, 'StudioShortcutsOverlay')
</script>

<template>
  <div
    v-if="open"
    ref="rootRef"
    class="sc-shortcuts-overlay"
    role="dialog"
    aria-modal="true"
    aria-labelledby="sc-shortcuts-title"
    @click.self="emit('close')"
  >
    <div class="sc-shortcuts-card">
      <h3 id="sc-shortcuts-title">{{ title || '快捷键' }}</h3>
      <dl>
        <template v-for="row in rows" :key="row.action">
          <dt>{{ row.action }}</dt>
          <dd>{{ row.keys }}</dd>
        </template>
      </dl>
      <div style="margin-top: 16px; text-align: right">
        <button type="button" class="sc-btn" @click="emit('close')">关闭</button>
      </div>
    </div>
  </div>
</template>
