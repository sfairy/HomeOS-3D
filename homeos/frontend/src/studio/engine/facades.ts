/** 两个引擎 facade：**仪表盘编辑器** / **3D 户型绘制**。 */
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

/* 公共默认值 */

const DEFAULT_HISTORY: HistoryStateSnapshot = {
  canUndo: false,
  canRedo: false,
  undoDepth: 0,
  redoDepth: 0,
}

/* 仪表盘编辑器 facade `bootEditor` 内注册 command handlers；Vue 壳层经此下发命令 / 订阅状态。 */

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

/* 3D 户型绘制 facade */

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
