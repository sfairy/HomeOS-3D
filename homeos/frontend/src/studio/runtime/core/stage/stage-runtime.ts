/**
 * 舞台闭环的显式依赖注入契约：把巨型 `mountStage()` 闭包对宿主环境与生命周期
 * 的依赖收敛为 `StageDeps`，并由 `StageRuntime` 统一持有幂等回收入口。
 * 仅做编排与生命周期包装，不改变初始化顺序与公开入口行为。
 */
import { DisposeRegistry } from '@/studio/platform/dispose-registry'
import type { StageContext } from './stage-context'
import type { StageHandlersHost } from './host'

/** `mountStage` 宿主传入的最小契约（其余扩展字段由调用方按需携带）。 */
export interface StageMountOptions {
  dispose?: () => void
  disposeRenderer?: () => void
  [key: string]: unknown
}

/** 舞台运行期显式依赖袋。 */
export interface StageDeps {
  readonly mountOptions: StageMountOptions
  readonly ctx: StageContext
  readonly host: StageHandlersHost
}

/** 创建舞台运行时所需的依赖：在 `StageDeps` 基础上注入具体资源回收实现。 */
export interface StageRuntimeDeps extends StageDeps {
  readonly disposeResources: () => void
}

export interface StageRuntime {
  readonly deps: StageDeps
  readonly ctx: StageContext
  readonly host: StageHandlersHost
  readonly isDisposed: boolean
  /** 幂等回收：底层资源回收函数只执行一次。 */
  dispose(): void
}

export function createStageRuntime(deps: StageRuntimeDeps): StageRuntime {
  const registry = new DisposeRegistry('stage-runtime')
  const stageDeps: StageDeps = {
    mountOptions: deps.mountOptions,
    ctx: deps.ctx,
    host: deps.host,
  }
  let disposed = false
  return {
    deps: stageDeps,
    ctx: deps.ctx,
    host: deps.host,
    get isDisposed() {
      return disposed
    },
    dispose() {
      if (disposed) return
      disposed = true
      registry.register('stageResources', deps.disposeResources)
      registry.dispose()
    },
  }
}
