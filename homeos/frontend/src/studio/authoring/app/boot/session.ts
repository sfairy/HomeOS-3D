/** 单例状态：一个 `const` 对象而不是三条 `let` —— 单实例不变量只有一处真源。 */
const session: {
  dispose: (() => void) | null
  flush: (() => Promise<void>) | null
  abort: (() => void) | null
  renderLoop: { dispose?: () => void } | null
} = { dispose: null, flush: null, abort: null, renderLoop: null }

/** 是否已有活动实例（`bootStudio` 用它在入口拒绝第二次引导）。 */
export function hasActiveStudio(): boolean {
  return session.dispose !== null
}

/** 登记本次引导的实例：回收句柄、落盘钩子、渲染循环。 */
export function registerStudioInstance(handle: {
  dispose: () => void
  flush?: (() => Promise<void>) | null
  abort?: (() => void) | null
  renderLoop?: { dispose?: () => void } | null
}): void {
  session.dispose = handle.dispose
  session.flush = handle.flush ?? null
  session.abort = handle.abort ?? null
  session.renderLoop = handle.renderLoop ?? null
}

/** 取回收句柄（teardown 入口）。 */
export function takeStudioDispose(): (() => void) | null {
  return session.dispose
}

/** 取落盘钩子（teardown 在 dispose 之前调用）。 */
export function takeStudioFlush(): (() => Promise<void>) | null {
  return session.flush
}

/** 取启动中止钩子：teardown 一开始就中止进行中的启动流程，避免落盘等待期间继续挂载舞台。 */
export function takeStudioAbort(): (() => void) | null {
  return session.abort
}

/** 清空登记（teardown 完成后调用）。 */
export function clearStudioInstance(): void {
  session.dispose = null
  session.flush = null
  session.abort = null
  session.renderLoop = null
}

/** 登记/清空渲染循环句柄。渲染循环在实际创建时才产生，必须能被**后续**更新，否则 teardown 拿到的是引导时刻的 null，RAF 与定时器会整批泄漏。 */
export function setStudioRenderLoop(loop: { dispose?: () => void } | null): void {
  session.renderLoop = loop
}

/** 渲染循环句柄只读（诊断与热重载用）。 */
export function peekStudioRenderLoop(): { dispose?: () => void } | null {
  return session.renderLoop
}

/** 模块版本戳：供外部探针与缓存排查读取。必须由**代码**写入（而不是 `index.html`），否则打包后与构建号会脱钩。 */
export const STUDIO_MODULE_VERSION =
  '20260904-local-shadow-edge-v6-depth-precision-v1-model-load-state-v3-floor-scope-v1-ground-grid-v3-depth-fade-v2-local-shadow-depth-v1-export-shadow-quality-v1-base-light-entry-v1-auto-diagram-preview-hd-v1-auto-diagram-floor-v1-20260905-first-light-prewarm-v3-20260905-orbit-architecture-center-v1'

/** 执行当前实例的 teardown：先中止启动、再等待落盘、最后释放资源；任一步失败都不阻断后续回收。 */
export async function teardownStudioSession(
  options: { onError?: (error: unknown, phase: string) => void } = {},
): Promise<void> {
  const abort = takeStudioAbort()
  const dispose = takeStudioDispose()
  const flushBeforeTeardown = takeStudioFlush()
  // 先中止启动流程再等待落盘，避免启动序列在 teardown 等待期间继续执行后续阶段。
  abort?.()
  try {
    // 落盘失败不能阻断资源回收：否则 WebGL 上下文、监听与定时器会永久泄漏。
    await flushBeforeTeardown?.()
  } catch (error) {
    options.onError?.(error, 'studio-teardown-flush')
  } finally {
    try {
      await dispose?.()
    } catch (error) {
      options.onError?.(error, 'studio-teardown-dispose')
    } finally {
      clearStudioInstance()
    }
  }
}
