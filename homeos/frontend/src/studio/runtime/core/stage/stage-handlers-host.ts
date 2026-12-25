/**
 * `stageHandlersHost` 字面量工厂（从 `index.ts` 拆出）：mountStage 交给各处理器集群的
 * 宿主对象成员清单。53 对 ctx 派生 getter/setter 改走槽袋 `refs`（`bindStageHostVars`
 * 登记：getter 现取、setter 写回 `ctx` 同名属性）；15 个 ctx 快照成员经 `ctxSnapshots`
 * 传入（展开时机 = 字面量求值时，与原实现一致）；其余成员按成员名从 `injected` 袋展开。
 */
import type { StageHandlersHost } from './host'

export interface StageHostRefs {
  [key: string]: any
}

export function createStageHandlersHostLiteral(
  refs: StageHostRefs,
  injected: Record<string, any>,
  ctxSnapshots: Record<string, any>,
): StageHandlersHost {
  return {
    ...injected,
    ...ctxSnapshots,
    get activeCameraPose() {
      return refs.activeCameraPose
    },
    set activeCameraPose(value: any) {
      refs.activeCameraPose = value
    },
    get activeModule() {
      return refs.activeModule
    },
    set activeModule(value: any) {
      refs.activeModule = value
    },
    get baseStageConfig() {
      return refs.baseStageConfig
    },
    set baseStageConfig(value: any) {
      refs.baseStageConfig = value
    },
    get cachedDocumentFloorId() {
      return refs.cachedDocumentFloorId
    },
    set cachedDocumentFloorId(value: any) {
      refs.cachedDocumentFloorId = value
    },
    get cachedDocumentSource() {
      return refs.cachedDocumentSource
    },
    set cachedDocumentSource(value: any) {
      refs.cachedDocumentSource = value
    },
    get cameraMotionSnapshot() {
      return refs.cameraMotionSnapshot
    },
    set cameraMotionSnapshot(value: any) {
      refs.cameraMotionSnapshot = value
    },
    get cameraQuaternionKey() {
      return refs.cameraQuaternionKey
    },
    set cameraQuaternionKey(value: any) {
      refs.cameraQuaternionKey = value
    },
    get canEditLightRange() {
      return refs.canEditLightRange
    },
    set canEditLightRange(value: any) {
      refs.canEditLightRange = value
    },
    get configuredModuleKinds() {
      return refs.configuredModuleKinds
    },
    set configuredModuleKinds(value: any) {
      refs.configuredModuleKinds = value
    },
    get deviceStates() {
      return refs.deviceStates
    },
    set deviceStates(value: any) {
      refs.deviceStates = value
    },
    get haSource() {
      return refs.haSource
    },
    set haSource(value: any) {
      refs.haSource = value
    },
    get haEpoch() {
      return refs.haEpoch
    },
    set haEpoch(value: any) {
      refs.haEpoch = value
    },
    get statusHistoryStates() {
      return refs.statusHistoryStates
    },
    set statusHistoryStates(value: any) {
      refs.statusHistoryStates = value
    },
    get editingVacuumId() {
      return refs.editingVacuumId
    },
    set editingVacuumId(value: any) {
      refs.editingVacuumId = value
    },
    get showAllLabels() {
      return refs.showAllLabels
    },
    set showAllLabels(value: any) {
      refs.showAllLabels = value
    },
    get focusedItemId() {
      return refs.focusedItemId
    },
    set focusedItemId(value: any) {
      refs.focusedItemId = value
    },
    get furthestFloorOrder() {
      return refs.furthestFloorOrder
    },
    set furthestFloorOrder(value: any) {
      refs.furthestFloorOrder = value
    },
    get hasAutoSelectedFloors() {
      return refs.hasAutoSelectedFloors
    },
    set hasAutoSelectedFloors(value: any) {
      refs.hasAutoSelectedFloors = value
    },
    get hasIdleIconActivity() {
      return refs.hasIdleIconActivity
    },
    set hasIdleIconActivity(value: any) {
      refs.hasIdleIconActivity = value
    },
    get hasPresentedOnce() {
      return refs.hasPresentedOnce
    },
    set hasPresentedOnce(value: any) {
      refs.hasPresentedOnce = value
    },
    get idleIconDelayUntilMs() {
      return refs.idleIconDelayUntilMs
    },
    set idleIconDelayUntilMs(value: any) {
      refs.idleIconDelayUntilMs = value
    },
    get isAwaitingFloorViewAdjust() {
      return refs.isAwaitingFloorViewAdjust
    },
    set isAwaitingFloorViewAdjust(value: any) {
      refs.isAwaitingFloorViewAdjust = value
    },
    get isControlReady() {
      return refs.isControlReady
    },
    set isControlReady(value: any) {
      refs.isControlReady = value
    },
    get isEditing() {
      return refs.isEditing
    },
    set isEditing(value: any) {
      refs.isEditing = value
    },
    get isIdleIconHidden() {
      return refs.isIdleIconHidden
    },
    set isIdleIconHidden(value: any) {
      refs.isIdleIconHidden = value
    },
    get isNavigationVisible() {
      return refs.isNavigationVisible
    },
    set isNavigationVisible(value: any) {
      refs.isNavigationVisible = value
    },
    get isPointerHeld() {
      return refs.isPointerHeld
    },
    set isPointerHeld(value: any) {
      refs.isPointerHeld = value
    },
    get isPresenceEditing() {
      return refs.isPresenceEditing
    },
    set isPresenceEditing(value: any) {
      refs.isPresenceEditing = value
    },
    get isPresencePressed() {
      return refs.isPresencePressed
    },
    set isPresencePressed(value: any) {
      refs.isPresencePressed = value
    },
    get isPresentedVisible() {
      return refs.isPresentedVisible
    },
    set isPresentedVisible(value: any) {
      refs.isPresentedVisible = value
    },
    get isRangeEditorOnly() {
      return refs.isRangeEditorOnly
    },
    set isRangeEditorOnly(value: any) {
      refs.isRangeEditorOnly = value
    },
    get isRangeEditorSuppressingClose() {
      return refs.isRangeEditorSuppressingClose
    },
    set isRangeEditorSuppressingClose(value: any) {
      refs.isRangeEditorSuppressingClose = value
    },
    get isStagePresented() {
      return refs.isStagePresented
    },
    set isStagePresented(value: any) {
      refs.isStagePresented = value
    },
    get isStageVisible() {
      return refs.isStageVisible
    },
    set isStageVisible(value: any) {
      refs.isStageVisible = value
    },
    get lastIdleFloorId() {
      return refs.lastIdleFloorId
    },
    set lastIdleFloorId(value: any) {
      refs.lastIdleFloorId = value
    },
    get lastIdleFrameMs() {
      return refs.lastIdleFrameMs
    },
    set lastIdleFrameMs(value: any) {
      refs.lastIdleFrameMs = value
    },
    get lastQuaternionMs() {
      return refs.lastQuaternionMs
    },
    set lastQuaternionMs(value: any) {
      refs.lastQuaternionMs = value
    },
    get lastRenderSignature() {
      return refs.lastRenderSignature
    },
    set lastRenderSignature(value: any) {
      refs.lastRenderSignature = value
    },
    get lightEditPreview() {
      return refs.lightEditPreview
    },
    set lightEditPreview(value: any) {
      refs.lightEditPreview = value
    },
    get mediaViewportSize() {
      return refs.mediaViewportSize
    },
    set mediaViewportSize(value: any) {
      refs.mediaViewportSize = value
    },
    get navigationEditing() {
      return refs.navigationEditing
    },
    set navigationEditing(value: any) {
      refs.navigationEditing = value
    },
    get popupEditing() {
      return refs.popupEditing
    },
    set popupEditing(value: any) {
      refs.popupEditing = value
    },
    get options() {
      return refs.options
    },
    set options(value: any) {
      refs.options = value
    },
    get panelDisplayMode() {
      return refs.panelDisplayMode
    },
    set panelDisplayMode(value: any) {
      refs.panelDisplayMode = value
    },
    get pendingEditorAction() {
      return refs.pendingEditorAction
    },
    set pendingEditorAction(value: any) {
      refs.pendingEditorAction = value
    },
    get pendingFloorId() {
      return refs.pendingFloorId
    },
    set pendingFloorId(value: any) {
      refs.pendingFloorId = value
    },
    get pendingModule() {
      return refs.pendingModule
    },
    set pendingModule(value: any) {
      refs.pendingModule = value
    },
    get sceneBackground() {
      return refs.sceneBackground
    },
    set sceneBackground(value: any) {
      refs.sceneBackground = value
    },
    get selectedFloorId() {
      return refs.selectedFloorId
    },
    set selectedFloorId(value: any) {
      refs.selectedFloorId = value
    },
    get selectedLockEntry() {
      return refs.selectedLockEntry
    },
    set selectedLockEntry(value: any) {
      refs.selectedLockEntry = value
    },
    get selectedSecurityKind() {
      return refs.selectedSecurityKind
    },
    set selectedSecurityKind(value: any) {
      refs.selectedSecurityKind = value
    },
    get startupProgress() {
      return refs.startupProgress
    },
    set startupProgress(value: any) {
      refs.startupProgress = value
    },
    get text() {
      return refs.text
    },
    set text(value: any) {
      refs.text = value
    },
  }
}

/** 把 53 对 ctx 派生槽按名登记到槽袋：getter 现取、setter 写回 `ctx` 同名属性。 */
export function bindStageHostVars(refs: StageHostRefs, slots: Record<string, [() => any, (value: any) => void]>): void {
  for (const [name, [get, set]] of Object.entries(slots)) {
    Object.defineProperty(refs, name, { get, set, enumerable: true, configurable: true })
  }
}
