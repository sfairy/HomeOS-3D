/** 运行时转发器绑定（原 `app-boot.ts` 模块顶层）：类型与绑定函数从引导文件拆出，供 `bindStudioRuntimeImpls` 统一补齐数百个方法。 */

import type { StudioAppRuntime } from '../runtime/contract'

/** 引导户型图绘制。同一时刻只允许一个活动实例：上一实例的回收是异步的（需先落盘），无法在此同步等待，所以重复调用会被拒绝并打日志，调用方必须先 `await teardownStudio()`。 */
type StudioRuntimeMethod = (...args: any[]) => any
type StudioRuntimeImpl = (runtime: StudioAppRuntime, ...args: any[]) => any

/** 把以 `studioRuntime` 为第一参数的实现函数统一绑定为运行时方法（替代数百个手写的 `(...args: any[]) => impl(runtime, ...args)` 转发器）。 */
export function bindStudioRuntimeImpls(
  runtime: StudioAppRuntime,
  impls: Record<string, StudioRuntimeImpl>,
): Record<string, StudioRuntimeMethod> {
  const bound: Record<string, StudioRuntimeMethod> = {}
  for (const [name, impl] of Object.entries(impls)) {
    bound[name] = (...args: any[]) => impl(runtime, ...args)
  }
  return bound
}
