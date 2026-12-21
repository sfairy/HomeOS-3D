/** 素材选择器共享样式的唯一引入点：两个弹窗统一 import 这里，避免 CSS 被多个懒加载 chunk 各存一份（perf-audit 的 css-import-multi-importer）。 */
import '@/styles/bundled/features/settings/asset-picker/asset-picker.css'
