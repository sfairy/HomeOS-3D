/** 视图引导/回收控制器：统一 epoch、并发挂载等待、失败回收与串行 teardown 链。
 *
 * Studio / Editor / Display 三套视图共享同一套契约：
 * - `mount()` 递增 epoch，等待同名的上一个 teardown 链结束后才执行 boot；并发挂载复用同一个 Promise。
 * - `unmount()` 立即作废在途 epoch，把已登记的 teardown 追加到按 `name` 共享的串行链上；下一次挂载会等这条链尾。
 * - boot 抛错时先调用 `onError`（供视图做自身清理/文案），再执行已登记的 teardown（失败只记日志，不阻断）。
 */

export type BootTeardown = () => void | Promise<void>

export interface BootContext {
  /** 本次挂载的代次。 */
  epoch: number
  /** 代次仍有效（未被 unmount / 禁用且仍是最新代次）。 */
  isCurrent(): boolean
  /** 登记本次实例的回收函数；未成功注册时（已过期）会立即执行，避免泄漏。 */
  registerTeardown(teardown: BootTeardown): void
}

export interface BootControllerOptions {
  /** 同视图的多个实例共享同名 teardown 串行链。也会用作日志 phase 前缀：`${name}-boot` / `${name}-teardown`。 */
  name: string
  /** 执行引导。应通过 `ctx.isCurrent()` 在每个 await 之后校验是否仍可继续。 */
  boot: (ctx: BootContext) => void | Promise<void>
  /** 引导失败时的视图级清理与错误提示；随后控制器自动回收已登记的 teardown。 */
  onError?: (error: unknown) => void | Promise<void>
  /** 额外的可运行判断（例如展示页失活 / 非展示路由时不启动）。 */
  canRun?: () => boolean
}

export interface BootController {
  /** 启动一次引导；返回本次是否完整跑完（过期或失败返回 false）。 */
  mount(): Promise<boolean>
  /** 作废当前代次并把已登记 teardown 追加到串行链（同步返回链尾 Promise）。 */
  unmount(): Promise<void>
  /** 仅等待当前串行链尾（诊断 / 测试用）。 */
  waitForTeardown(): Promise<void>
  /** 当前代次是否有效。 */
  isCurrent(): boolean
  /** 当前代次编号。 */
  getEpoch(): number
}

/** 同名串行链：模块级共享，跨组件实例生效（旧实例卸载后新实例必须等它回收完）。 */
const teardownChains = new Map<string, Promise<void>>()

function getChain(name: string): Promise<void> {
  return teardownChains.get(name) ?? Promise.resolve()
}

function appendTeardown(name: string, teardown: BootTeardown): Promise<void> {
  const next = getChain(name).then(async () => {
    try {
      await teardown()
    } catch (error) {
      ;(globalThis as any).HomeOSLog?.error?.(error, { phase: `${name}-teardown` })
    }
  })
  teardownChains.set(name, next)
  return next
}

export function createBootController(options: BootControllerOptions): BootController {
  const { name, boot, onError, canRun } = options
  let epoch = 0
  /** unmount 递增；同一代次内的重复 mount 调用会复用同一个 Promise。 */
  let generation = 0
  let activeMount: Promise<boolean> | null = null
  let activeMountGeneration = -1
  let nextMountToken = 0
  let activeMountToken = -1
  let activeTeardowns: BootTeardown[] = []

  const isCurrentFor = (candidate: number): boolean => candidate === epoch && (canRun ? canRun() : true)

  const runTeardown = (teardown: BootTeardown): Promise<void> => appendTeardown(name, teardown)

  const mount = (): Promise<boolean> => {
    const mountGeneration = generation
    if (activeMount && activeMountGeneration === mountGeneration) return activeMount
    const previous = activeMount
    const token = ++nextMountToken
    const currentEpoch = ++epoch
    const run: Promise<boolean> = (async () => {
      try {
        // 被新代次替换的旧引导先收尾，再等共享 teardown 链，最后才开始新引导。
        if (previous) await previous.catch(() => false)
        await getChain(name)
        if (!isCurrentFor(currentEpoch)) return false
        const ctx: BootContext = {
          epoch: currentEpoch,
          isCurrent: () => isCurrentFor(currentEpoch),
          registerTeardown: (teardown) => {
            if (isCurrentFor(currentEpoch)) {
              activeTeardowns.push(teardown)
              return
            }
            // 引导已过期却仍登记回收：立刻挂到串行链上执行，避免半初始化资源残留。
            void runTeardown(teardown)
          },
        }
        await boot(ctx)
        // 引导返回时若已被 unmount / 新代次替换，本次挂载不算成功（调用方不应再继续做后置接线）。
        return isCurrentFor(currentEpoch)
      } catch (error) {
        // 过期代次的错误属于已被替换的旧实例：不再回调视图、也不覆盖新实例状态。
        if (!isCurrentFor(currentEpoch)) return false
        try {
          await onError?.(error)
        } catch (handlerError) {
          ;(globalThis as any).HomeOSLog?.error?.(handlerError, { phase: `${name}-error` })
        }
        const teardowns = activeTeardowns
        activeTeardowns = []
        for (const teardown of teardowns) await runTeardown(teardown)
        return false
      } finally {
        if (activeMountToken === token) {
          activeMount = null
          activeMountGeneration = -1
          activeMountToken = -1
        }
      }
    })()
    activeMount = run
    activeMountGeneration = mountGeneration
    activeMountToken = token
    return run
  }

  const unmount = (): Promise<void> => {
    generation += 1
    epoch += 1
    const teardowns = activeTeardowns
    activeTeardowns = []
    let tail = getChain(name)
    for (const teardown of teardowns) tail = appendTeardown(name, teardown)
    return tail
  }

  return {
    mount,
    unmount,
    waitForTeardown: () => getChain(name),
    isCurrent: () => isCurrentFor(epoch),
    getEpoch: () => epoch,
  }
}
