/** home-mode（家居模式）域根 barrel —— 域的唯一对外出口。反向（本域 → settings/security）**必须避免**：域不得依赖域。 */

// 壳层切换器
export { default as HomeModeSwitcher } from './components/Switcher.vue'

// ── 编辑器（设置页内嵌宿主用）── `editor/` 子目录自持：11 个编辑分区组件 + 4 个样式表 + 状态内核`composables/home-mode-panel.internals.ts`。跨域只借出这个入口组件。
export { default as HomeModePanel } from './components/editor/PanelSection.vue'

// ── 模式数据与切换 ── `useHomeModes` / `useHomeModeSwitcher` **不在此导出**：消费者全在域内（`Switcher.vue`、`PresenceBadge.vue`、`home-mode-panel.internals.ts`）。跨域只用壳层入口组件 `Switcher`。

// 触发日志分析（views 用）
export {
  EMPTY_MODE_LOG_ANALYTICS,
  buildModeResultBarOption,
  buildModeSourcePieOption,
  buildModeTimelineOption,
} from './composables/use-mode-logs-analytics'
export type { ModeLogAnalytics } from './composables/use-mode-logs-analytics'

// ── 编辑器契约 ── 跨域：features/settings 的自动化面板、features/security 的区域编辑器都复用这些。
export { useHomeModePanelBridge, setHomeModePanelBridge } from './model/editor/index'
export { useHomeModeActionsSection } from './model/editor/index'
export { useHomeModeItemExpansion, useHomeModeItemFocus } from './model/editor/index'

// 场景选项（security modes 复用）
export { useHomeosSceneOptions } from './composables/use-homeos-scene-options'

// ── 编辑器左侧的模式条目导航（features/security 的区域编辑器复用）── 安防区域里挑「用哪个模式/动作」时复用同一套条目渲染与展开手势。
export { default as HomeModeItemNav } from './components/HomeModeItemNav.vue'
