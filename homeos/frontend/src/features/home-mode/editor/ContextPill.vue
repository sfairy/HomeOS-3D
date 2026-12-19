<script setup>
/** 家庭模式编辑页的单个「上下文 pill」（图标 + 标签 + 值）。键盘可达性尤其容易只改一边：`role` / `tabindex` / 三个键位事件必须与 `@click` 同时出现，拆开写时漏一个就成了「鼠标能点、键盘到不了」。 */
const props = defineProps({
  pill: { type: Object, required: true },
})

const emit = defineEmits(['pill-click'])

function activate() {
  if (props.pill.section) emit('pill-click', props.pill.section)
}
</script>

<template>
  <div
    :class="[
      'hm-context-pill',
      pill.tone && `hm-context-pill--${pill.tone}`,
      pill.section && 'hm-context-pill--clickable',
    ]"
    :role="pill.section ? 'button' : undefined"
    :tabindex="pill.section ? 0 : undefined"
    @click="activate"
    @keydown.enter.prevent="activate"
    @keydown.space.prevent="activate"
  >
    <div class="hm-context-pill__icon">
      <component :is="pill.icon" class="wk-w-14 wk-h-14" />
    </div>
    <div class="hm-context-pill__body">
      <span class="hm-context-pill__label">{{ pill.label }}</span>
      <span class="hm-context-pill__val">{{ pill.value }}</span>
    </div>
  </div>
</template>
