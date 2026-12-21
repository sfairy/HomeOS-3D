<template>
  <div class="power-card__icon-wrap" aria-hidden="true">
    <span class="power-card__icon">{{ item.icon }}</span>
  </div>
  <div class="power-card__col">
    <div class="power-card__row power-card__row--value">
      <span
        class="power-card__value"
        :class="{
          'power-card__value--date': item.isDate,
          'pcb-value-danger': item.showProgress && item.balanceNum != null && item.balanceNum < 50,
          'pcb-value-warn':
            item.showProgress &&
            item.balanceNum != null &&
            item.balanceNum >= 50 &&
            item.balanceNum < 100,
        }"
        >{{ item.value }}</span
      >
      <span v-if="item.unit" class="power-card__unit">{{ formatUnit(item.unit) }}</span>
    </div>
    <div v-if="item.label || item.secondary != null" class="power-card__meta">
      <span v-if="item.label" class="power-card__label">{{ item.label }}</span>
      <span
        v-if="item.secondary != null"
        class="power-card__secondary"
        :class="{ 'power-card__secondary--solo': !item.label }"
      >
        <span v-if="item.secondaryName" class="power-card__secondary-name">{{
          item.secondaryName
        }}</span>
        <span class="power-card__secondary-value"
          >{{ item.secondary }}<span class="power-card__unit">{{ formatUnit('¥') }}</span></span
        >
      </span>
    </div>
    <div v-if="item.showProgress" class="power-card__bar">
      <VProgressBar
        :value="item.progressValue"
        :color-value="item.balanceNum"
        variant="balance"
        size="xs"
        auto-glow
      />
    </div>
  </div>
</template>

<script setup lang="ts">
/** PowerCardBody.vue */
import VProgressBar from '@/kernel/ui/primitives/VProgressBar.vue'

/**
 * 组件 Props
 * @property {object} item        - 卡片数据对象（含 value/unit/label/secondary/secondaryName/
 *                                  showProgress/progressValue/balanceNum/isDate/color 等字段）
 * @property {Function} formatUnit - 单位格式化函数（如 ¥ → 元）
 */
defineProps({
  item: { type: Object, required: true },
  formatUnit: { type: Function, required: true },
})
</script>

<style scoped src="@/styles/bundled/features/dashboard/shell/dashboard.css"></style>
