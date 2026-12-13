/**
 * 两个引擎 facade：**仪表盘编辑器** / **3D 户型绘制**。
 *
 * ## 为什么合成一个文件
 *
 * 两者是同一套形状的拷贝 —— 每个都只有「默认状态 + 6 个转发函数」，
 * 6 个函数体里除类型名外逐字相同（`getBus` / `getState` / `registerHandler` /
 * `dispatch` / `patch` / `reset`）。分散在 `editor-facade.ts` / `studio-facade.ts`
 * 两个文件里时，看任何一个都无法回答「这两个 facade 是不是同一套东西」——
 * 而这正是它们的设计前提。
 *
 * ## 总览 Display facade 去哪了
 *
 * 原先这里还有第三份 Display facade（视角锁定 / 楼层 / 重置相机）。它 6 个函数
 * 全仓零调用：总览侧的视角状态一直走 `stage` 的 store，这份门面是重构中断留下的
 * 残骸。已按「零消费者即删除」清掉，`DisplayFacadeState` / `DisplayCommand` /
 * `DisplayCommandHandler` 三个类型一并移除。
 *
 * 合并后差异只剩两处，且都在明面上：
 *
 * 1. **默认状态**（见两个 `defaultState*`）；
 * 2. **patch 时要深拷贝哪些子对象**（`history` / `clipboard` / `selection`）——
 *    浅合并会让订阅方拿到被就地改写的同一个对象，表现为「状态没变但 UI 抖了一下」。
 *
 * 各 facade 的注释保留在对应段落上，因为它们说的是**业务语义**而不是形状。
 */
import { type EventBus, createFacadeRuntime } from './facade-runtime'
import type {
  ClipboardStateSnapshot,
  EditorCommand,
  EditorFacadeState,
  HistoryStateSnapshot,
  SelectionSnapshot,
  StudioCommand,
  StudioFacadeState,
} from './types'

type EditorCommandHandler = (command: EditorCommand) => void | Promise<void>
type StudioCommandHandler = (command: StudioCommand) => void | Promise<void>

/* ------------------------------------------------------------------ *
 * 公共默认值
 * ------------------------------------------------------------------ */

const DEFAULT_HISTORY: HistoryStateSnapshot = {
  canUndo: false,
  canRedo: false,
  undoDepth: 0,
  redoDepth: 0,
}

/* ------------------------------------------------------------------ *
 * 1. 仪表盘编辑器 facade
 *
 * `bootEditor` 内注册 command handlers；Vue 壳层经此下发命令 / 订阅状态。
 * ------------------------------------------------------------------ */

const DEFAULT_SELECTION: SelectionSnapshot = { ids: [], primaryId: null }

function defaultEditorState(): EditorFacadeState {
  return {
    projectId: null,
    projectName: '',
    pagePath: null,
    dirty: false,
    saveState: 'idle',
    history: { ...DEFAULT_HISTORY },
    selection: { ...DEFAULT_SELECTION },
    canvasZoom: 1,
    leftCollapsed: false,
    rightCollapsed: false,
  }
}

const editorRuntime = createFacadeRuntime<EditorFacadeState, EditorCommand>(defaultEditorState)

export function getEditorFacadeBus(): EventBus {
  return editorRuntime.getBus()
}

export function getEditorFacadeState(): Readonly<EditorFacadeState> {
  return editorRuntime.getState()
}

/** 引擎 boot 时注册命令处理器；teardown 时传 null。 */
export function registerEditorCommandHandler(handler: EditorCommandHandler | null): void {
  editorRuntime.registerHandler(handler)
}

export function dispatchEditorCommand(command: EditorCommand): void {
  editorRuntime.dispatch(command)
}

export function patchEditorFacadeState(partial: Partial<EditorFacadeState>): void {
  editorRuntime.patch(partial, (next, patch) => {
    if (patch.history) next.history = { ...patch.history }
    if (patch.selection) next.selection = { ...patch.selection }
    return next
  })
}

export function resetEditorFacade(): void {
  editorRuntime.reset()
}

/* ------------------------------------------------------------------ *
 * 2. 3D 户型绘制 facade
 * ------------------------------------------------------------------ */

const DEFAULT_CLIPBOARD: ClipboardStateSnapshot = {
  canCopy: false,
  canPaste: false,
}

function defaultStudioState(): StudioFacadeState {
  return {
    dirty: false,
    saveState: 'idle',
    history: { ...DEFAULT_HISTORY },
    clipboard: { ...DEFAULT_CLIPBOARD },
    workflowStep: null,
    activeTool: null,
    planFocus: false,
    libraryCollapsed: false,
    floorRegion: null,
  }
}

const studioRuntime = createFacadeRuntime<StudioFacadeState, StudioCommand>(defaultStudioState)

export function getStudioFacadeBus(): EventBus {
  return studioRuntime.getBus()
}

export function getStudioFacadeState(): Readonly<StudioFacadeState> {
  return studioRuntime.getState()
}

export function registerStudioCommandHandler(handler: StudioCommandHandler | null): void {
  studioRuntime.registerHandler(handler)
}

export function dispatchStudioCommand(command: StudioCommand): void {
  studioRuntime.dispatch(command)
}

export function patchStudioFacadeState(partial: Partial<StudioFacadeState>): void {
  studioRuntime.patch(partial, (next, patch) => {
    if (patch.history) next.history = { ...patch.history }
    if (patch.clipboard) next.clipboard = { ...patch.clipboard }
    return next
  })
}

export function resetStudioFacade(): void {
  studioRuntime.reset()
}
