/** Studio 引擎 facade 共享类型 */

type SaveStateKind = 'idle' | 'dirty' | 'saving' | 'saved' | 'error'

/** 工作区主视图。 */
export type WorkspaceView = 'plan' | 'model'

export interface HistoryStateSnapshot {
  canUndo: boolean
  canRedo: boolean
  undoDepth: number
  redoDepth: number
}

export interface SelectionSnapshot {
  ids: string[]
  primaryId: string | null
}

export interface EditorFacadeState {
  projectId: string | null
  projectName: string
  pagePath: string | null
  dirty: boolean
  saveState: SaveStateKind
  history: HistoryStateSnapshot
  selection: SelectionSnapshot
  canvasZoom: number
  leftCollapsed: boolean
  rightCollapsed: boolean
}

/** 复制 / 粘贴可用性。 */
export interface ClipboardStateSnapshot {
  canCopy: boolean
  canPaste: boolean
}

export interface StudioFacadeState {
  dirty: boolean
  saveState: SaveStateKind
  history: HistoryStateSnapshot
  clipboard: ClipboardStateSnapshot
  workflowStep: string | null
  activeTool: string | null
  planFocus: boolean
  libraryCollapsed: boolean
  /** 地面分区选区。只带**显示需要的最小信息**（标题 / 可选数量 / 能否切分），几何留在 app 层 —— engine 不依赖 3D 编辑器的类型。 */
  floorRegion: { label: string; regionCount: number; canSplit: boolean } | null
}

export type EditorCommand =
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'save' }
  | { type: 'selectAll' }
  | { type: 'copy' }
  | { type: 'paste' }
  | { type: 'delete' }
  | { type: 'setZoom'; zoom: number }
  | { type: 'fitZoom' }
  | { type: 'setLeftCollapsed'; collapsed: boolean }
  | { type: 'setRightCollapsed'; collapsed: boolean }
  | { type: 'openFloorplan' }
  | {
      type: 'align'
      mode: 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom' | 'distribute-x' | 'distribute-y'
    }

export type StudioCommand =
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'delete' }
  | { type: 'copy' }
  | { type: 'paste' }
  | { type: 'mirror' }
  | { type: 'rotate' }
  | { type: 'setTool'; tool: string }
  | { type: 'setWorkflowStep'; step: string }
  | { type: 'setPlanFocus'; focus: boolean }
  | { type: 'setLibraryCollapsed'; collapsed: boolean }
