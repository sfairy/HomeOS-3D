/** - 渲染套餐标题与 QuotaPack 卡片列表 */
<script setup lang="ts">
import type { PropType } from 'vue'
import QuotaPack from './QuotaPack.vue'

defineProps({
  quotaCards: { type: Array as PropType<Record<string, any>[]>, default: () => [] },
})
</script>

<template>
  <section class="comm-quota">
    <h3 class="comm-quota__title">{{ '套餐' }}</h3>
    <div class="comm-packages">
      <QuotaPack v-for="pack in quotaCards" :key="pack.id" :pack="pack" />
    </div>
  </section>
</template>
