<script setup>
/** 检查器里的「一个触发方式 × 四个动作类型 + 跳转目标下拉」控制块。**class / `data-*` 属性一个都不能改**。 */
defineProps({
  /** 触发方式，进 `data-action-trigger`：tap | doubleTap | hold */
  trigger: { type: String, required: true },
  /** 触发方式的中文标签，如「点按」 */
  label: { type: String, required: true },
  /** 四个动作按钮那一组的 aria-label；空串表示不渲染该属性（与原文一致） */
  groupAriaLabel: { type: String, default: '' },
  /** 跳转目标下拉的 aria-label；空串表示不渲染该属性（与原文一致） */
  selectAriaLabel: { type: String, default: '' },
  /** `more-info` 那个按钮的文案。需要说清楚的是：**这个文案在实际运行时会被引擎覆盖**。 */
  moreInfoLabel: { type: String, default: '显示详情' },
})
</script>

<template>
  <div class="component-action-control" :data-action-trigger="trigger">
    <span>{{ label }}</span>
    <div class="component-action-options" role="group" v-bind="groupAriaLabel ? { 'aria-label': groupAriaLabel } : {}">
      <button type="button" data-action-type="none">无动作</button>
      <button type="button" data-action-type="toggle">切换</button>
      <button type="button" data-action-type="more-info">{{ moreInfoLabel }}</button>
      <button type="button" data-action-type="navigate">跳转页面</button>
    </div>
    <label class="component-action-target" hidden>
      <span>跳转到</span>
      <select data-action-target v-bind="selectAriaLabel ? { 'aria-label': selectAriaLabel } : {}"></select>
    </label>
  </div>
</template>
