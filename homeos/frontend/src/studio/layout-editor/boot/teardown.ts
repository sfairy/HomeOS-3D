/** 编辑器的显式回收：释放引导体内**持有句柄**的那批资源。释放幂等：`EditorResources.dispose()` 可重复调用，渲染器销毁后引用置空； */
import type { EditorResources } from '@/studio/platform/editor-resources'
import { DisposeRegistry } from '@/studio/platform/dispose-registry'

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
  /** 挂在 `document` 上的具名监听器（事件名 + handler 对）；回收时逐一 `removeEventListener`。无 DOM 环境时可省略。 */
  documentListeners?: ReadonlyArray<{ type: string; handler: EventListenerOrEventListenerObject }>
  /** 挂在 `documentElement` 上的定尺类名与 CSS 变量（无 DOM 环境时可省略）。 */
  documentElement?: {
    classList?: { remove(name: string): void }
    style?: { removeProperty(name: string): void }
  } | null
}

/** 编辑器定尺时写入 `documentElement` 的类名与变量名；回收时按此清单摘除。 */
export const EDITOR_DOCUMENT_ELEMENT_CLASSES = ['editor-viewport-fit'] as const
export const EDITOR_DOCUMENT_ELEMENT_PROPERTIES = ['--editor-layout-height', '--editor-viewport-scale'] as const

/** 执行显式回收。为什么命令通道必须最先：后续步骤会让渲染器进入不可用状态，此时若还有命令进来，就会落到半销毁的实例上。 */
export function runEditorTeardown(handles: EditorTeardownHandles): void {
  const registry = new DisposeRegistry('editor-teardown')
  registry.register('commandHandler', () => handles.registerEditorCommandHandler(null))
  // 轮询与 body 观察器：不释放会在切走后继续唤醒主线程。
  registry.register('resources', () => handles.resources.dispose())
  // 渲染器负责释放 WebGL 上下文、渲染循环、WebSocket 与运行时监听。
  registry.register('renderer', () => {
    try {
      handles.renderer?.destroy?.()
    } catch {
      // 资源可能已释放 / 上下文已丢失。
    }
    handles.clearRenderer()
  })
  registry.register('workspaceResizeObserver', () => {
    try {
      handles.workspaceResizeObserver?.disconnect()
    } catch {
      // 同上。
    }
  })
  // 具名的 document 级监听器：逐个摘除，闭包与句柄随之可回收。
  registry.register('documentListeners', () => {
    for (const { type, handler } of handles.documentListeners ?? []) {
      try {
        document.removeEventListener(type, handler)
      } catch {
        // 同上。
      }
    }
  })
  registry.register('documentElement', () => {
    const documentElement = handles.documentElement
    if (!documentElement) return
    for (const className of EDITOR_DOCUMENT_ELEMENT_CLASSES) documentElement.classList?.remove(className)
    for (const property of EDITOR_DOCUMENT_ELEMENT_PROPERTIES) documentElement.style?.removeProperty(property)
  })
  registry.dispose()
}
