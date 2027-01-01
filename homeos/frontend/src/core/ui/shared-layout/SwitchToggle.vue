<!-- 通用布尔开关（设置页复用）。原为天气特效专用的 WeatherEffectsSwitch，天气特效下线后提升为共享组件，供锁屏屏保等区块沿用同一视觉。 -->
<template>
  <button
    type="button"
    role="switch"
    :aria-checked="modelValue"
    :aria-label="ariaLabel || (modelValue ? '关闭' : '开启')"
    :disabled="disabled"
    :aria-disabled="disabled || undefined"
    :class="[
      'settings-switch-toggle',
      size === 'sm' && 'settings-switch-toggle--sm',
      modelValue && 'settings-switch-toggle--on',
    ]"
    @click="$emit('update:modelValue', !modelValue)"
  >
    <span
      :class="['settings-switch-toggle__knob', modelValue && 'settings-switch-toggle__knob--on']"
    />
  </button>
</template>

<script setup lang="ts">
defineProps({
  modelValue: { type: Boolean, default: false },
  size: { type: String, default: 'md' },
  ariaLabel: { type: String, default: '' },
  disabled: { type: Boolean, default: false },
})

defineEmits(['update:modelValue'])
</script>

<style scoped src="@/modules/settings/styles/shared-layout-switch-toggle.css"></style>
