/**
 * `mountInteraction3d` 的显式宿主契约：把原先匿名 `: any` 的入参收敛为具名接口，
 * 同时导出上下文袋供运行期与编辑器预览共用。仅补齐边界类型，不改变运行期行为。
 */

export interface RuntimeDocumentFonts {
  chinese?: string
  latin?: string
}

/** 与 `DashboardFontDocument` 结构兼容的文档切面，同时携带项目与画布信息。 */
export interface RuntimeDocumentContext {
  projectId?: string
  canvas?: Record<string, any>
  theme?: { fonts?: RuntimeDocumentFonts | null } | null
}

export interface RuntimeEntityMetadata {
  deviceId?: string
  device_id?: string
  nameByUser?: string
  name_by_user?: string
  name?: string
  [key: string]: any
}

export interface RuntimePopupCatalog {
  entityMetadata?: Map<string, RuntimeEntityMetadata>
  deviceMetadata?: Map<string, RuntimeEntityMetadata>
  entityTranslationSource?: string
}

export interface RuntimeContextBag {
  editable?: boolean
  prewarmStage?: boolean
  document?: RuntimeDocumentContext
  entityMetadata?: Map<string, RuntimeEntityMetadata>
  deviceMetadata?: Map<string, RuntimeEntityMetadata>
  entityTranslations?: Record<string, any>
  entityTranslationSource?: string
  getPopupCatalog?: () => RuntimePopupCatalog | undefined
  states?: Map<string, any>
  registerRuntimeStateHandler?: (entityId: string, handler: (...args: any[]) => void) => void
  getSavedComponent?: (componentId: string) => any
  openCameraPreview?: (...args: any[]) => any
  openVacuumDetails?: (...args: any[]) => any
  openEntityDetails?: (entityId: string) => void
  runVacuumRoom?: (...args: any[]) => Promise<any>
}

export interface RuntimeComponentDescriptor {
  id: string
  position?: { width?: number; height?: number } | null
  style?: { scale?: number | string } | null
  properties?: Record<string, any>
}

export interface RuntimeEditState {
  action?: string
  module?: string
  securityKind?: string
  vacuumId?: string
  showAllLabels?: boolean
  [key: string]: any
}

export interface RuntimeMountOptions {
  component: RuntimeComponentDescriptor
  context?: RuntimeContextBag
  editing?: boolean
  editingModule?: string
  editingSecurityKind?: string
  editingVacuumId?: string
  editingShowAllLabels?: boolean
  rangeEditorOnly?: boolean
  onEdit?: (editState?: RuntimeEditState) => void
  onReady?: (componentMetadata?: unknown) => void
  onStates?: ((states: Record<string, unknown>, source?: string) => void) | null
  onPresented?: () => void
  onLoadError?: (error?: unknown) => void
  onFocusChange?: (nextFocusActive?: boolean) => void
}
