/** 界面与体验面板共享样式的唯一引入点：各面板统一 import 这里，避免 CSS 被多个懒加载 chunk 各存一份（perf-audit 的 css-import-multi-importer）。 */
import '@/styles/bundled/features/settings/appearance/layout-panels.css'
