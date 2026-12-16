/**
 * 主布局延后加载的壳层浮层 / 横幅统一入口。
 *
 * 媒体全屏与门铃弹窗不在这里静态导出：main.ts 的空闲预取也直接 import 这两个
 * 组件；放进聚合入口会形成「静态 + 动态」双入口，构建器为动态 import 额外产出一个
 * 纯 re-export 壳 chunk。两边都走动态 import 后共享同一个带实现的懒 chunk。
 */
export { SetupWizard as EarthquakeSetupWizard } from '@/features/earthquake/index'
export { default as SettingsLockModal } from '@/features/settings/LockModal.vue'
export { default as NotificationDrawer } from '@/features/notifications/NotificationDrawer.vue'
export { default as SetupChecklistBanner } from '@/features/settings/setup/ChecklistBanner.vue'
export { default as ColdEntityPerfBanner } from '@/features/settings/setup/ColdEntityPerfBanner.vue'
export { default as DeviceGroupModal } from '@/features/device/device-group/GroupModal.vue'
