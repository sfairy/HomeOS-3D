<!-- 房间引用范围徽章。按 key（env 环境）渲染不同配色的徽章标签，用于在房间列表中标识该房间被哪些消费方引用。 -->
<script setup lang="ts">
// 徽章 key 类型：env 环境
type RoomRefBadgeKey = 'env'

defineProps<{
  badges: Array<{ key: RoomRefBadgeKey; label: string; title?: string }>
}>()
</script>

<template>
  <span v-if="badges?.length" class="room-ref-badges" aria-label="引用范围">
    <span
      v-for="b in badges"
      :key="b.key"
      class="room-ref-badge"
      :class="`room-ref-badge--${b.key}`"
      :title="b.title || b.label"
    >
      {{ b.label }}
    </span>
  </span>
</template>

<style scoped src="@/modules/settings/styles/household-room-reference-badges.css"></style>
