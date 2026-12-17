/** 「本机是否已初始化」的门禁快照。放在独立模块而不是 `router/index.ts` 里，是为了避免 views → router → views 的循环依赖。 */
import type { SystemInitState } from '@/kernel/router'

let systemInitialized: SystemInitState = null

/** 读取当前结论（null = 还没探测过）。 */
export function getSystemInitialized(): SystemInitState {
  return systemInitialized
}

/** 写入结论（路由守卫探测后 / 后端不可达时降级为 `offline`）。 */
export function setSystemInitialized(value: SystemInitState): void {
  systemInitialized = value
}
