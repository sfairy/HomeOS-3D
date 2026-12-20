<script setup>
import { RefreshCw, Save } from '@lucide/vue'

/** 人员判定的「刷新 / 保存」按钮组。 */
defineProps({
  loading: { type: Boolean, default: false },
  saving: { type: Boolean, default: false },
})

defineEmits(['refresh', 'save'])
</script>

<template>
  <div class="linkage-presence-actions">
    <button
      type="button"
      class="settings-btn-ghost linkage-presence-actions__refresh"
      :disabled="loading"
      :aria-label="'刷新人员状态'"
      @click="$emit('refresh')"
    >
      <RefreshCw class="wk-w-14 wk-h-14" />
    </button>
    <button
      type="button"
      class="settings-btn-accent linkage-presence-actions__save"
      :disabled="saving"
      @click="$emit('save')"
    >
      <Save class="wk-w-14 wk-h-14" />
      {{ saving ? '保存中…' : '保存' }}
    </button>
  </div>
</template>
