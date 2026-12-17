<!-- 组件：HeroSection.vue -->
<script setup lang="ts">
/** 所属模块：frontend/features/settings/automate/linkage 职责：渲染全屋联动概览统计，整合子组件与业务数据。 */
import FlowStat from '@/features/settings/shared/layout/FlowStat.vue'

// 入参：当前 Tab、人员模式/状态文案、联动启用数、预设数、人员统计、在家数、参数行数
defineProps({
  activeTab: { type: String, default: 'presence' },
  presenceModeLabel: { type: String, default: '' },
  presenceStatusLabel: { type: String, default: '' },
  linkageEnabledCount: { type: Number, default: 0 },
  linkagePresetsLength: { type: Number, default: 0 },
  personStatCount: { type: Number, default: 0 },
  atHomeCount: { type: Number, default: 0 },
  paramRowsLength: { type: Number, default: 0 },
})
</script>

<template>
  <div class="linkage-overview linkage-overview--stats-only">
    <div class="hub-stat-row settings-flow-overview__stats linkage-overview__stats">
      <FlowStat
        :label="'配置人员'"
        :value="personStatCount"
        tone="sky"
        val-tone="sky"
      />
      <FlowStat
        :label="'当前在家'"
        :value="atHomeCount"
        :tone="atHomeCount > 0 ? 'emerald' : 'secondary'"
        :val-tone="atHomeCount > 0 ? 'emerald' : 'secondary'"
      />
    </div>
  </div>
</template>

<style src="./linkage.css"></style>
