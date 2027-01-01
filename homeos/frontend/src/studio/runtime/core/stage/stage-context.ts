/** StageContext —— `stage.ts` 的 `mountStage` 宿主闭包里可变状态的显式上下文。显式字段类型（禁止 `{[key:string]: any}` 开放袋子）。 */
import type { resolvePageBehavior } from '../idle-rotation'
import type { configuredModuleKinds } from './stage-shared'

export interface StageContext {
  value: any
  options: Record<string, any>
  deviceStates: Record<string, any>
  isEditing: boolean
  isAwaitingFloorViewAdjust: boolean
  isControlReady: boolean
  text: string
  focusedItemId: string
  selectedFloorId: string
  isControlBusy: boolean
  isNavigationVisible: boolean
  navigationEditing: boolean
  popupEditing: boolean
  num: number
  activePointerDrag: any
  activeCameraPose: any
  isStagePresented: boolean
  animationFrameRequestId: number
  pageBehavior: ReturnType<typeof resolvePageBehavior>
  activeModule: string
  selectedSecurityKind: string
  editingVacuumId: string
  showAllLabels: boolean
  pendingFloorId: string
  pendingFloorTravel: { target: string; exitToHome: boolean } | null
  pendingModule: string
  hasAutoSelectedFloors: boolean
  panelDisplayMode: string
  idleReturnCamera: any
  cameraMotionSnapshot: any
  focusInset: number
  hasPendingStageRefresh: boolean
  isStageVisible: boolean
  isIdleRotationRunning: boolean
  isCameraRotating: boolean
  idleRotationCameraPose: any
  sceneBackground: any
  hasPresentedOnce: boolean
  isPresentedVisible: boolean
  isRangeEditorOpen: boolean
  rangeEditorHandle: any
  canEditLightRange: boolean
  isRangeEditorSuppressingClose: boolean
  isRangeEditorOnly: boolean
  selectedLockEntry: any
  isUserActive: boolean
  isPointerHeld: boolean
  cachedDocumentSource: any
  cachedDocumentFloorId: any
  lastInteractionMs: any
  lightHistoryStorage: any
  lightEditPreview: any
  baseStageConfig: Record<string, any>
  isCameraMoving: boolean
  hasIdleIconActivity: boolean
  pendingEditorAction: any
  furthestFloorOrder: number
  startupProgress: any
  idleIconDelayUntilMs: number
  cameraQuaternionKey: string
  isIdleIconHidden: boolean
  lastIdleFrameMs: number
  lastIdleFloorId: number
  followVacuumId: string
  followReturnCamera: any
  followCameraPose: any
  lastQuaternionMs: any
  mediaViewportSize: any
  containerViewportSize: any
  mediaScale: number
  floorTabsSignature: string
  isModuleTabsHidden: any
  moduleTabsAnimation: any
  configuredModuleKinds: ReturnType<typeof configuredModuleKinds>
  coverFeedbackStorage: any
  curtainSyncSnapshot: any
  list: any
  trackedCoverBindings: any
  nasSyncSnapshot: any
  cameraSyncSnapshot: any
  hasStartupProgressListener: boolean
  televisionSyncSnapshot: any
  environmentSyncSnapshot: any
  startupDeviceSyncSnapshot: any
  presenceSyncSignature: any
  isPresencePressed: boolean
  isPresenceEditing: boolean
  vacuumSyncSignature: any
  vacuumMapSignature: any
  outgoingGhostAnimation: any
  presentationUiSignatureCache: any
  pointerGesture: any
  focusExitPointer: any
  lastRenderSignature: string
}

export function createStageContext(): StageContext {
  return {
    value: null,
    options: { lights: [] },
    deviceStates: {},
    isEditing: false,
    isAwaitingFloorViewAdjust: false,
    isControlReady: false,
    text: '',
    focusedItemId: '',
    selectedFloorId: '',
    isControlBusy: false,
    isNavigationVisible: false,
    navigationEditing: false,
    popupEditing: false,
    num: 0,
    activePointerDrag: null,
    activeCameraPose: null,
    isStagePresented: false,
    animationFrameRequestId: 0,
    pageBehavior: undefined as unknown as ReturnType<typeof resolvePageBehavior>,
    activeModule: 'overview',
    selectedSecurityKind: '',
    editingVacuumId: '',
    showAllLabels: false,
    pendingFloorId: '',
    pendingFloorTravel: null,
    pendingModule: '',
    hasAutoSelectedFloors: false,
    panelDisplayMode: '',
    idleReturnCamera: null,
    cameraMotionSnapshot: null,
    focusInset: 0,
    hasPendingStageRefresh: false,
    isStageVisible: false,
    isIdleRotationRunning: false,
    isCameraRotating: false,
    idleRotationCameraPose: null,
    sceneBackground: null,
    hasPresentedOnce: false,
    isPresentedVisible: true,
    isRangeEditorOpen: false,
    rangeEditorHandle: null,
    canEditLightRange: false,
    isRangeEditorSuppressingClose: false,
    isRangeEditorOnly: false,
    selectedLockEntry: null,
    isUserActive: false,
    isPointerHeld: false,
    cachedDocumentSource: undefined,
    cachedDocumentFloorId: undefined,
    lastInteractionMs: null,
    lightHistoryStorage: undefined,
    lightEditPreview: null,
    baseStageConfig: { lights: [] },
    isCameraMoving: false,
    hasIdleIconActivity: false,
    pendingEditorAction: null,
    furthestFloorOrder: -Infinity,
    startupProgress: undefined,
    idleIconDelayUntilMs: 0,
    cameraQuaternionKey: '',
    isIdleIconHidden: false,
    lastIdleFrameMs: 0,
    lastIdleFloorId: -1,
    followVacuumId: '',
    followReturnCamera: null,
    followCameraPose: null,
    lastQuaternionMs: null,
    mediaViewportSize: null,
    containerViewportSize: null,
    mediaScale: 1,
    floorTabsSignature: '',
    isModuleTabsHidden: null,
    moduleTabsAnimation: null,
    configuredModuleKinds: undefined as unknown as ReturnType<typeof configuredModuleKinds>,
    coverFeedbackStorage: undefined,
    curtainSyncSnapshot: null,
    list: [],
    trackedCoverBindings: [],
    nasSyncSnapshot: undefined,
    cameraSyncSnapshot: undefined,
    hasStartupProgressListener: false,
    televisionSyncSnapshot: undefined,
    environmentSyncSnapshot: undefined,
    startupDeviceSyncSnapshot: undefined,
    presenceSyncSignature: null,
    isPresencePressed: false,
    isPresenceEditing: false,
    vacuumSyncSignature: null,
    vacuumMapSignature: null,
    outgoingGhostAnimation: null,
    presentationUiSignatureCache: '',
    pointerGesture: undefined,
    focusExitPointer: null,
    lastRenderSignature: '',
  }
}
