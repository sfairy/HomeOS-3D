/** 主应用创建段：createApp + 全局基础组件 / 指令 / Pinia / router 注册（从 main.ts 移出，语义不变）。 */

import { createApp } from 'vue'
import { createPinia } from 'pinia'
import App from '../App.vue'
import router from './router/index'
import VSkeleton from '@/core/ui/primitives/VSkeleton.vue'
import VEmptyState from '@/core/ui/primitives/VEmptyState.vue'
import VPanelSkeleton from '@/core/ui/primitives/VPanelSkeleton.vue'
import { swipeClose } from './directive/swipe-close'
import { scrollRegion } from './directive/scroll-region'

export function createAppInstance() {
  const app = createApp(App)
  // 注册全局基础组件，避免在每个使用处重复 import
  app.component('VSkeleton', VSkeleton)
  app.component('VEmptyState', VEmptyState)
  app.component('VPanelSkeleton', VPanelSkeleton)
  app.directive('swipe-close', swipeClose)
  // 可滚动容器的键盘可达性（审计 H-I02）：溢出时才挂 tabindex/role/aria-label。
  app.directive('scroll-region', scrollRegion)
  app.use(createPinia())
  app.use(router)
  return app
}
