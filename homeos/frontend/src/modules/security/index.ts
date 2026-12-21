/** security（安防域）域根 barrel —— 域的唯一对外出口。跨域引用只允许 `import ... from '@/modules/security/index'`，禁止深引用子路径（跨域只走域根 barrel，属项目约定；biome.json 的 noRestrictedImports 仍会拦部分越界）。 */

// 域入口组件
export { default as MonitorPanel } from './components/MonitorPanel.vue'
export { default as Overview } from './components/Overview.vue'
export { default as ZoneEditorList } from './components/ZoneEditorList.vue'

// 域内组件（设置页的浮动部件编辑器复用分页控件）
export { default as MediaPagerControls } from './components/MediaPagerControls.vue'

// 跨域 composable：设置页的连接 / 绑定 / 自动化面板复用
export * from './composables/use-hazard-binding-status'
export * from './composables/use-reduce-security-sensitivity'
export * from './composables/use-yaml-validation'

// 域内实现（域外不需要，但既有调用方按名引用，保持可达）
export * from './composables/use-security-data'
export * from './model/view'
export * from './model/zone'
export * from './composables/use-security-overview'
export * from './model/event-display'
export * from './model/panel-arm'
export * from './model/panel-arm-result'
export * from './model/panel-zones-bootstrap'
