/**
 * 编辑器的显式回收：释放引导体内**持有句柄**的那批资源。
 *
 * 与 `legacy-scope` 的分工（两者都要跑，顺序固定）：
 * 1. 本模块负责「引导体自己创建的资源」—— 轮询、body 观察器、渲染器实例、画布尺寸观察器，
 *    以及挂在 `documentElement` 上的定尺样式；
 * 2. `legacy-scope` 负责「期间被全局改写的注册」—— 监听 / 定时器 / 观察器 / body 节点。
 *
 * 引导体现在把前一类直接登记进一个 `EditorResources` 实例（`bootEditor` 内的
 * `editorResources`），所以本模块不再需要「取句柄 / 清引用」的一串 getter/setter ——
 * 传入实例即可，资源清单与释放逻辑都在 `editor-resources.ts` 一处。
 *
 * 语义契约（自检见 `ops/checks/frontend/editor-teardown.selftest.ts`）：
 * - 单条失败不阻断其余回收（渲染器可能已随 WebGL 上下文丢失而不可用）；
 * - 释放幂等：`EditorResources.dispose()` 可重复调用，渲染器销毁后引用置空；
 * - 不依赖 Vue / three，只要传入的句柄符合形状即可测试。
 */
import type { EditorResources } from '@/studio/platform/editor-resources'

/** 回收所需的全部句柄。 */
export interface EditorTeardownHandles {
  /** 卸载编辑器命令通道（传 `null` 即注销）。 */
  registerEditorCommandHandler: (handler: null) => void
  /** 引导体创建的资源的托管实例（轮询 / 观察器 / 定时器）。 */
  resources: EditorResources
  /** 3D 渲染器；回收后置空。 */
  renderer: { destroy?: () => void } | null
  /** 清空渲染器的持有引用。 */
  clearRenderer: () => void
  /** 画布尺寸观察器（引导体未挂进 `resources`，故单独传入）。 */
  workspaceResizeObserver: { disconnect(): void } | null
  /** 挂在 `documentElement` 上的定尺类名与 CSS 变量（无 DOM 环境时可省略）。 */
  documentElement?: {
    classList?: { remove(name: string): void }
    style?: { removeProperty(name: string): void }
  } | null
}

/** 编辑器定尺时写入 `documentElement` 的类名与变量名；回收时按此清单摘除。 */
export const EDITOR_DOCUMENT_ELEMENT_CLASSES = ['editor-viewport-fit'] as const
export const EDITOR_DOCUMENT_ELEMENT_PROPERTIES = ['--editor-layout-height', '--editor-viewport-scale'] as const

/**
 * 执行显式回收。
 *
 * 顺序固定为：断命令通道 → 释放 `resources`（轮询 / 观察器）→ 销毁渲染器 →
 * 断开画布尺寸观察器 → 摘除定尺样式。
 *
 * 为什么命令通道必须最先：后续步骤会让渲染器进入不可用状态，此时若还有命令进来，
 * 就会落到半销毁的实例上。渲染器排在画布观察器之前，是因为它自己会释放 WebGL 上下文与
 * 运行时监听 —— 让画布观察器在渲染器之后断开，可以避免「观察器回调去碰已销毁的实例」。
 */
export function runEditorTeardown(handles: EditorTeardownHandles): void {
  handles.registerEditorCommandHandler(null)

  // 轮询与 body 观察器：不释放会在切走后继续唤醒主线程。
  handles.resources.dispose()

  // 渲染器负责释放 WebGL 上下文、渲染循环、WebSocket 与运行时监听。
  try {
    handles.renderer?.destroy?.()
  } catch {
    // 资源可能已释放 / 上下文已丢失。
  }
  handles.clearRenderer()

  try {
    handles.workspaceResizeObserver?.disconnect()
  } catch {
    // 同上。
  }

  const documentElement = handles.documentElement
  if (documentElement) {
    for (const className of EDITOR_DOCUMENT_ELEMENT_CLASSES) documentElement.classList?.remove(className)
    for (const property of EDITOR_DOCUMENT_ELEMENT_PROPERTIES) documentElement.style?.removeProperty(property)
  }
}
