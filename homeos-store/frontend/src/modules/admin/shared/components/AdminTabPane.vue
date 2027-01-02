<script setup lang="ts">
/**
 * admin 域 tab 面板容器：收敛 `class="admin-tab-pane" role="tabpanel"` +
 * `id="{prefix}-tabpanel-{key}"` + `aria-labelledby="{prefix}-tab-{key}"` 的编号约定，
 * 与 AdminTabs 的 panelIdPrefix 一一对应。
 *
 * 隐藏策略由调用方保持原样：`hidden` prop 走 hidden 属性（admin.css `[hidden]` 规则），
 * 其余属性（如 v-show）经 attrs 落到根元素。
 */
defineOptions({ inheritAttrs: false });

defineProps<{
  /** 面板 id 前缀，与 AdminTabs 的 panel-id-prefix 一致，如 "audits"。省略时由调用方经 attrs 下发 id / aria。 */
  panelIdPrefix?: string;
  /** tab key，拼出 id 与 aria-labelledby，如 "list"。 */
  tabKey?: string;
  /** 附加 class，如 DiagnosticsView 的 "admin-block"。 */
  paneClass?: string;
  /** 色调钩子 data-tone（settings 域用）。 */
  tone?: string;
  /** hidden 属性开关（OverviewView 用 :hidden 控隐藏）。 */
  hidden?: boolean;
}>();
</script>

<template>
  <div
    :id="panelIdPrefix && tabKey ? `${panelIdPrefix}-tabpanel-${tabKey}` : undefined"
    class="admin-tab-pane"
    :class="paneClass"
    :data-tone="tone"
    role="tabpanel"
    :aria-labelledby="panelIdPrefix && tabKey ? `${panelIdPrefix}-tab-${tabKey}` : undefined"
    :hidden="hidden"
    v-bind="$attrs"
  >
    <slot />
  </div>
</template>