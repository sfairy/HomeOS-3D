// 总线与运行时同文件：总线只服务 facade 运行时。
export { createEventBus, createFacadeRuntime } from './facade-runtime'
export type { EventBus, EventHandler, FacadeRuntime } from './facade-runtime'
export * from './types'
// 三个 facade（display / editor / studio）同形，实现合并在 `facades.ts`。
export * from './facades'
