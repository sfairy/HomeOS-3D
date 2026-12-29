import { moveStepMeters, planDirectionForScreenArrow } from './edit-metrics'
import { copyTextToClipboard } from '@homeos/shared/utils/clipboard'
import {
  canFollowFloor,
  layoutFromRegionsInMeters,
  stepPlacement,
  unlinkSurface,
  validateLevelsScene,
} from '../plan/levels-trial'
import { itemMinimumHeight } from '../loaders/normalization'
import { resolveStageLightingPipeline } from '../scene/stage-lighting-mode'
import { courtyardPlanColor } from '../plan/courtyard-palette'
import { versionedAssetUrl } from '@/studio/shared/util/asset-revision'
import { setDeferExternalModel, setExternalModelLoadsDeferred, setWallRuntimeProfile } from '@/studio/shared/window-contract'

import {
  buildingFootprints,
  anchorGate,
  isCourtyardGate,
} from '../plan/courtyard-geometry'
import { createCourtyardDrawingEditor } from '../plan/courtyard-editor'

import { addCylinderMesh } from '../scene/scene-geometry'
import { bindFloorRegionInspector } from '@/studio/authoring/interaction/floor-region-tools'
import
{
  bindModelDragDrop,
} from '@/studio/authoring/interaction/drag-and-drop'
import { resolveDoorPartMaterials, doorPartThemeColor } from '@/studio/authoring/materials/door-materials'
import { bindAutoDiagramMessages } from './runtime/iframe-messages'
import { applyEditorMaterialTheme } from '../materials/material-theme-binding'
import { bindGlobalShortcuts } from './runtime/keyboard-shortcuts'
import { disposeDecorationLibrary } from '../editor/decoration-library'
import
{
  bindExportDialogWiring,
  prepareSaveConflictDialog,
} from '@/studio/authoring/editor/dialogs'
import
{
  applyUserDecorationStageContext,
  placeUserDecorationAtViewCenter,
  planCanvasContext,
} from '@/studio/authoring/editor/placement'
import { bindToolOptionWiring, bindWindowDesignerWiring } from '@/studio/authoring/editor/chrome-bindings'
import { refreshStepChecklist, toolHelpMessages as toolHelpMessagesRef } from '@/studio/authoring/editor/onboarding'
import { installPlacedItemsPanel } from '../editor/placed-items-panel'
import { installScrollbarReveal } from '../editor/workspace'
import { bindStudioChrome, syncCameraFocalAvailability } from '../editor/chrome-bindings'
import { refreshWorkspaceViewFor } from '../editor/workspace'
import { naturalWoodRuntimeFor } from '../editor/preview-style'
import { placeSelectedItemOnSurface } from '../editor/placement'
import {
  curtainEdges,
  curtainFootprintDepth,
  fitCurtainToNearbyArcWall,
  normalizeCurtainTrack,
} from '@/studio/shared/scene/curtain-track'
import { installOverlapAndPreview } from '../editor/overlap-and-preview'
import { exactHeightBoundsOf } from '../editor/editor-3d'
import type { StudioAppRuntime } from './runtime/contract'
let planPainter: any = null,
  gardenGateItemType = 'garden-gate',
  gardenGateSnapCandidate: any = null
/** 3D Studio 渲染性能模块（与同名同义）。 */
let effectCache: any = null,
  interactionBatches: any = null,
  previewResources: any = null,
  shouldForceEffectFrame = false,
  shouldTrimSharedGeometry = false,
  /** 启动阶段反射细节档位（0 = 入场中，1 = 就绪）；模块级便于渲染函数读取。 */
  studioReflectionDetailMode = 0

import { materialStyleGroupFor, materialStyleLabel, normalizeMaterialStyle } from '../materials/material'

import { createLoadTiming } from '@/studio/bridge/scene/load-timing'
import { getStageStartup, teardownStageStartup } from './stage-startup'
import { prefetchRegistryComponentsIdle } from '@/studio/renderer/registry/index'

const stageLoadTiming = createLoadTiming('stage')
stageLoadTiming('module-ready')

import { syncHtmlRangeProgress } from '@/studio/shared/util/range-progress'
import * as THREE from '/static/vendor/three/0.188.0/three.module.min.js'

import { clamp, distance } from '../plan/geometry'
import { clampCameraFocalLength } from '../scene/camera-constraints'

import {
  normalizeActiveExportPresetSlot,
  normalizeExportPresetSlots,
} from '../export/presets'
import {
  initializeNumberInputs,
  disposeNumberInputs,
  initializeStudioSelects,
} from '../editor/widgets'
import {
  createExternalModelManager,
  ALL_ITEM_MODELS,
} from '../loaders/studio-external-models'
import { createPlanDrawingTools } from '../plan/canvas-primitives'
import {
  DEFAULT_BASE_LIGHTING,
  finite,
  normalizeBaseLighting,
  normalizeFullRotation,
  normalizeLabelText,
} from '../loaders/normalization'

import { itemTypeCatalog, lampItemTypeSet, stairItemTypeSet } from '../items/item-catalog'
import { installLibraryNameScroll } from '../items/model-library'
import { defaultViewSettings } from '../scene/payload/view-settings'
// 模块求值期写入的版本标记（不随引导产生、不参与 render-pipeline 清理配对），仅此一处直写 window。
window.__homeosStudioModuleVersion = STUDIO_MODULE_VERSION
import { createEditorResources } from '@/studio/platform/editor-resources'
import { createLegacyScope } from '@/studio/platform/legacy-scope'
import { navigateInShell } from '@/studio/platform/shell-navigation'
import { registerStudioCommandHandler, resetStudioFacade } from '@/studio/engine/facades'
import type { StudioControlElement } from './app-types'
import { generateId } from '../editor/naming'
import {
  lightPropertyFields,
  normalizeLightPropertyValue,
  formatLightPropertyValue,
} from '../lights/app-light-data'
import { createStudioDocument } from '../scene/payload/scene-payload'
import { normalizeStudioDocument } from '../scene/payload/document-payload'

import { bindModuleVars, type BootModuleRefs } from './app-boot-vars'
import { createImplHosts } from './app-boot-hosts'
import { createStudioRuntimeLiteral } from './app-boot-runtime'
import { startupStudio } from './boot/studio-boot'
import { bindPersistenceViewImpls } from './boot/impl-persistence-view'
import { bindSceneRenderImpls } from './boot/impl-scene-render'
import { bindExportImpls } from './boot/impl-export'
import { bindPointerToolImpls } from './boot/impl-pointer-tool'
import { studioRuntimeImpls } from './studio-runtime-impls'
import { wireMaterialThemeDiagnostics } from './boot/material-theme-bindings'
import { runBootSelfTests } from './boot/boot-selftest'
import { registerBootCommandHandlers } from './boot/boot-command-handlers'
import { bindStudioRuntimeImpls } from './boot/runtime-forwarders'
import {
  runStudioRenderLoop as runStudioRenderLoopImpl,
  StudioRenderDeps,
  clearStudioDocumentResidue,
  releaseStudioRenderer,
  releaseStudioOwnedResources,
} from '../render/render'
import { StudioDocumentStore, applyDocumentPatch } from './store'
import { StudioHistoryStore } from './store'
import { StudioSceneSyncController } from './store'
import { StudioSaveStore } from './store'
import { createStudioDraftRepository } from './store'

import { createStudioAppContext } from './app-context'
import { type StudioStaticItemMeshesDeps } from '../items/batching'
import {
  hasActiveStudio,
  peekStudioRenderLoop,
  registerStudioInstance,
  setStudioRenderLoop,
  STUDIO_MODULE_VERSION,
  takeStudioFlush,
  teardownStudioSession,
} from './boot/session'

export function bootStudio(): void {
  if (hasActiveStudio()) {
    console.error('[studio] bootStudio 重复调用被拒绝：上一实例尚未 teardownStudio()。')
    return
  }
  const scope = createLegacyScope('studio-app')
  // 本次引导的中止信号：teardown / 路由切换时 abort，让 startupStudio 的所有 await 检查点立即退出。
  const bootAbortController = new AbortController()
  // 渐进迁移：本实例自有资源的显式回收器。已被迁移的模块（如键盘快捷键）经它登记，未迁移的仍由上面的 legacy 窗口改写兜底 —— 两者并存，互不干扰。
  const studioResources = createEditorResources('studio-app')
  let innerCleanup: (() => void) | null = null
  let flushBeforeTeardownRef: (() => Promise<void>) | null = null
  try {
    innerCleanup = scope.executeInLegacyScope(() => {
      // 原先有 339 个转发方法写在这里的 getter 中；现在延后到 `bindStudioRuntimeImpls` 统一补齐（见下方 `Object.assign`），构造期只保留状态与直接依赖。
      /** Impl 宿主袋：把原引导闭包/模块级变量以惰性访问器暴露给已迁移的 Impl 模块（`bind*Impls`），
       *  求值时机与原「闭包内直接引用」一致（每次读取现取、写回原处），不改变任何求值时机。 */
      // 引导闭包 / 模块级变量 → 槽袋：拆出的 implHosts / studioRuntime 工厂经 refs 现取现写，
      // 求值时机与原「闭包内直接引用」一致（见 app-boot-vars.ts）。
      const refs: BootModuleRefs = {}
      bindModuleVars(refs, {
    studioRuntime: { get: () => studioRuntime },
    acquireRenderSurface: { get: () => acquireRenderSurface },
    createSceneItem: { get: () => createSceneItem },
    hitTestPlanItem: { get: () => hitTestPlanItem },
    publishRenderStats: { get: () => publishRenderStats },
    refreshStudioView: { get: () => refreshStudioView },
    activeDoorType: { get: () => activeDoorType },
    appCtx: { get: () => appCtx },
    applyBaseLighting: { get: () => applyBaseLighting },
    applyCameraSnapshot: { get: () => applyCameraSnapshot },
    applyCameraState: { get: () => applyCameraState },
    applyExportPreset: { get: () => applyExportPreset },
    applyExportVisibility: { get: () => applyExportVisibility },
    applyLightPropertyControls: { get: () => applyLightPropertyControls },
    applyPlacementChange: { get: () => applyPlacementChange },
    areLightsEnabled: { get: () => areLightsEnabled },
    autoDiagramComponentId: { get: () => autoDiagramComponentId },
    awaitNextFramePair: { get: () => awaitNextFramePair },
    axisLockedDistance: { get: () => axisLockedDistance },
    backgroundSettings: { get: () => backgroundSettings },
    batchSharedMeshes: { get: () => batchSharedMeshes },
    beginExportFlow: { get: () => beginExportFlow },
    beginMotionMeasurement: { get: () => beginMotionMeasurement },
    bindFrameDriver: { get: () => bindFrameDriver },
    blobToBytes: { get: () => blobToBytes },
    buildCourtyardFoundation: { get: () => buildCourtyardFoundation },
    buildExportCamera: { get: () => buildExportCamera },
    buildGroundShadow: { get: () => buildGroundShadow },
    buildInteriorScene: { get: () => buildInteriorScene },
    buildItemModel: { get: () => buildItemModel },
    buildLightCacheMap: { get: () => buildLightCacheMap },
    buildLightExportEntry: { get: () => buildLightExportEntry },
    buildShapesWithHoles: { get: () => buildShapesWithHoles },
    cachedWallPolygons: { get: () => cachedWallPolygons },
    canBuildScene: { get: () => canBuildScene },
    captureCameraView: { get: () => captureCameraView },
    captureFramePixels: { get: () => captureFramePixels },
    captureOverviewCamera: { get: () => captureOverviewCamera },
    captureStudioSnapshot: { get: () => captureStudioSnapshot },
    captureUndoSnapshot: { get: () => captureUndoSnapshot },
    clampShadowMapSize: { get: () => clampShadowMapSize },
    collectLampEntries: { get: () => collectLampEntries },
    collectLightSourceSpecs: { get: () => collectLightSourceSpecs },
    collectScenePayload: { get: () => collectScenePayload },
    collectSelectedExportFiles: { get: () => collectSelectedExportFiles },
    collectSelectedFloors: { get: () => collectSelectedFloors },
    computeAverage: { get: () => computeAverage },
    computePercentile: { get: () => computePercentile },
    computeRenderPixelRatio: { get: () => computeRenderPixelRatio },
    computeWallPolygons: { get: () => computeWallPolygons },
    createFloorMaterial: { get: () => createFloorMaterial },
    createOrbitControls: { get: () => createOrbitControls },
    createSelectionRef: { get: () => createSelectionRef },
    curtainPositionFieldElement: { get: () => curtainPositionFieldElement },
    defaultWallRuntimeProfile: { get: () => defaultWallRuntimeProfile },
    deleteSelectionButton: { get: () => deleteSelectionButton },
    deselectAll: { get: () => deselectAll },
    diagnosticsState: { get: () => diagnosticsState },
    disposeFloorScene: { get: () => disposeFloorScene },
    disposeShadowAtlas: { get: () => disposeShadowAtlas },
    doorFieldsElement: { get: () => doorFieldsElement },
    drawCourtyardArea: { get: () => drawCourtyardArea },
    drawDoor: { get: () => drawDoor },
    drawGuideSegment: { get: () => drawGuideSegment },
    drawLabelText: { get: () => drawLabelText },
    drawMarqueeOverlay: { get: () => drawMarqueeOverlay },
    drawPointMarker: { get: () => drawPointMarker },
    drawPolygonPath: { get: () => drawPolygonPath },
    drawRailing: { get: () => drawRailing },
    drawSelectionRect: { get: () => drawSelectionRect },
    drawToActiveSurface: { get: () => drawToActiveSurface },
    effectCache: { get: () => effectCache, set: (value: any) => { effectCache = value } },
    endMotionMeasurement: { get: () => endMotionMeasurement },
    endStudioGesture: { get: () => endStudioGesture },
    ensureCalibrationReady: { get: () => ensureCalibrationReady },
    ensureDiagnosticsHud: { get: () => ensureDiagnosticsHud },
    ensureExternalModelLoaded: { get: () => ensureExternalModelLoaded },
    ensureLightCache: { get: () => ensureLightCache },
    ensureRenderReady: { get: () => ensureRenderReady },
    ensureSceneRendered: { get: () => ensureSceneRendered },
    eventToLocalPoint: { get: () => eventToLocalPoint },
    exportDialogElement: { get: () => exportDialogElement },
    exportFolderNameInput: { get: () => exportFolderNameInput },
    exportFolderQueryValue: { get: () => exportFolderQueryValue },
    exportHeightInput: { get: () => exportHeightInput },
    exportLockRatioInput: { get: () => exportLockRatioInput },
    exportPackageButton: { get: () => exportPackageButton },
    exportPreviewStageElement: { get: () => exportPreviewStageElement },
    exportStatusElement: { get: () => exportStatusElement },
    exportWidthInput: { get: () => exportWidthInput },
    externalModelRegistry: { get: () => externalModelRegistry },
    fetchStudioApi: { get: () => fetchStudioApi },
    finalizeAddedItem: { get: () => finalizeAddedItem },
    finishModelLoad: { get: () => finishModelLoad },
    finishWallButton: { get: () => finishWallButton },
    floorElevationFor: { get: () => floorElevationFor },
    floorSelectionId: { get: () => floorSelectionId },
    formatMeasurement: { get: () => formatMeasurement },
    gardenGateItemType: { get: () => gardenGateItemType },
    gardenGateSnapCandidate: { get: () => gardenGateSnapCandidate, set: (value: any) => { gardenGateSnapCandidate = value } },
    geometryCacheHandle: { get: () => geometryCacheHandle },
    getActiveFloor: { get: () => getActiveFloor },
    getActiveWalls: { get: () => getActiveWalls },
    getCameraFocalLength: { get: () => getCameraFocalLength },
    getCameraMode: { get: () => getCameraMode },
    getCameraTopRotation: { get: () => getCameraTopRotation },
    getCameraView: { get: () => getCameraView },
    getChargingLightGroups: { get: () => getChargingLightGroups },
    getCurrentPreviewScope: { get: () => getCurrentPreviewScope },
    getLightGroups: { get: () => getLightGroups },
    getOrderedFloorList: { get: () => getOrderedFloorList },
    getPixelsPerMeter: { get: () => getPixelsPerMeter },
    getPreviewFloorMode: { get: () => getPreviewFloorMode },
    getPreviewScopeSelection: { get: () => getPreviewScopeSelection },
    getSceneContentBounds: { get: () => getSceneContentBounds },
    getScreenLightGroups: { get: () => getScreenLightGroups },
    getSelectedObject: { get: () => getSelectedObject },
    getStudioSaveStore: { get: () => getStudioSaveStore },
    hasPendingSceneWork: { get: () => hasPendingSceneWork },
    hideStudioReadonlyBanner: { get: () => hideStudioReadonlyBanner },
    hitTestHandle: { get: () => hitTestHandle },
    inspectorEmptyElement: { get: () => inspectorEmptyElement },
    isAutoDiagramEmbed: { get: () => isAutoDiagramEmbed },
    isEmbedStageMode: { get: () => isEmbedStageMode },
    isEmbeddedStage: { get: () => isEmbeddedStage },
    isLampEnabled: { get: () => isLampEnabled },
    isPerformanceDiagnostics: { get: () => isPerformanceDiagnostics },
    isPlanItemVisible: { get: () => isPlanItemVisible },
    isRenderStatsTest: { get: () => isRenderStatsTest },
    isSameAlignmentFloor: { get: () => isSameAlignmentFloor },
    isSelectionAllowed: { get: () => isSelectionAllowed },
    isSnapEnabled: { get: () => isSnapEnabled },
    itemDepthLabelElement: { get: () => itemDepthLabelElement },
    itemElevationFieldElement: { get: () => itemElevationFieldElement },
    itemFieldsElement: { get: () => itemFieldsElement },
    itemHeightFieldElement: { get: () => itemHeightFieldElement },
    itemHeightLabelElement: { get: () => itemHeightLabelElement },
    itemLightSourceVisibilityFieldElement: { get: () => itemLightSourceVisibilityFieldElement },
    itemLightSourceVisibleInput: { get: () => itemLightSourceVisibleInput },
    itemRotationActionsElement: { get: () => itemRotationActionsElement },
    itemRotationFieldElement: { get: () => itemRotationFieldElement },
    itemStripOrientationHeadingElement: { get: () => itemStripOrientationHeadingElement },
    itemStripRollFieldElement: { get: () => itemStripRollFieldElement },
    itemStripRollInput: { get: () => itemStripRollInput },
    itemVerticalRotationFieldElement: { get: () => itemVerticalRotationFieldElement },
    itemVerticalRotationLabelElement: { get: () => itemVerticalRotationLabelElement },
    itemWidthLabelElement: { get: () => itemWidthLabelElement },
    labelTextFieldsElement: { get: () => labelTextFieldsElement },
    lampsLayerIndex: { get: () => lampsLayerIndex },
    lightFieldsElement: { get: () => lightFieldsElement },
    lightPreviewNoteElement: { get: () => lightPreviewNoteElement },
    listChargingRows: { get: () => listChargingRows },
    listLightGroupRows: { get: () => listLightGroupRows },
    listScreenRows: { get: () => listScreenRows },
    loadBackgroundImage: { get: () => loadBackgroundImage },
    loadModelsForTypes: { get: () => loadModelsForTypes },
    makeUniqueFileName: { get: () => makeUniqueFileName },
    markDocumentDirty: { get: () => markDocumentDirty },
    markWallsChanged: { get: () => markWallsChanged },
    mergeStaticItemMeshes: { get: () => mergeStaticItemMeshes },
    meshStatsByType: { get: () => meshStatsByType },
    needsMotionPresentation: { get: () => needsMotionPresentation },
    openExportDialog: { get: () => openExportDialog },
    pendingHistoryScene: { get: () => pendingHistoryScene, set: (value: any) => { pendingHistoryScene = value } },
    pillarAxisFieldElement: { get: () => pillarAxisFieldElement },
    pillarShapeFieldElement: { get: () => pillarShapeFieldElement },
    planCanvasElement: { get: () => planCanvasElement },
    planCanvasRenderer: { get: () => planCanvasRenderer },
    planPainter: { get: () => planPainter },
    planToScreen: { get: () => planToScreen },
    planToWorldPoint: { get: () => planToWorldPoint },
    preloadPersistentModels: { get: () => preloadPersistentModels },
    prepareFreeCameraCapture: { get: () => prepareFreeCameraCapture },
    previewLightCacheCanvasElement: { get: () => previewLightCacheCanvasElement },
    previewResources: { get: () => previewResources, set: (value: any) => { previewResources = value } },
    projectItemAnchor: { get: () => projectItemAnchor },
    projectLightGroupAnchor: { get: () => projectLightGroupAnchor },
    publishIntervalMs: { get: () => publishIntervalMs },
    publishModelLoadState: { get: () => publishModelLoadState },
    pushUndoEntry: { get: () => pushUndoEntry },
    railingFieldsElement: { get: () => railingFieldsElement },
    rebuildFloorLayers: { get: () => rebuildFloorLayers },
    recordFrameTime: { get: () => recordFrameTime },
    recordRenderTiming: { get: () => recordRenderTiming },
    referenceMetersInput: { get: () => referenceMetersInput },
    referencePixelsElement: { get: () => referencePixelsElement },
    refreshBaseLighting: { get: () => refreshBaseLighting },
    refreshCanvasSizeUi: { get: () => refreshCanvasSizeUi },
    refreshFloorControls: { get: () => refreshFloorControls },
    refreshLightAreasFromHa: { get: () => refreshLightAreasFromHa },
    refreshPreviewScene: { get: () => refreshPreviewScene },
    refreshSceneRender: { get: () => refreshSceneRender },
    refreshScopeItems: { get: () => refreshScopeItems },
    refreshSelection: { get: () => refreshSelection },
    refreshStudioUi: { get: () => refreshStudioUi },
    renderBackgroundLayer: { get: () => renderBackgroundLayer },
    renderCacheWriter: { get: () => renderCacheWriter },
    renderDoorMaterialPanel: { get: () => renderDoorMaterialPanel },
    renderExportImage: { get: () => renderExportImage },
    renderExportLayers: { get: () => renderExportLayers },
    renderExportPresetSlots: { get: () => renderExportPresetSlots },
    renderFloorList: { get: () => renderFloorList },
    renderLightDeltaLayer: { get: () => renderLightDeltaLayer },
    renderLightShadowLayer: { get: () => renderLightShadowLayer },
    renderMaterialSlotPanel: { get: () => renderMaterialSlotPanel },
    renderPlanScene: { get: () => renderPlanScene },
    renderStudioFrame: { get: () => renderStudioFrame },
    reportExportFailure: { get: () => reportExportFailure },
    requestSceneRebuild: { get: () => requestSceneRebuild },
    requestStudioRender: { get: () => requestStudioRender },
    rerenderScene: { get: () => rerenderScene },
    resetPlanInteraction: { get: () => resetPlanInteraction },
    resetView: { get: () => resetView },
    resizePlanStage: { get: () => resizePlanStage },
    resizeStudioRenderer: { get: () => resizeStudioRenderer },
    resolveLightGroup: { get: () => resolveLightGroup },
    resolvePreviewScope: { get: () => resolvePreviewScope },
    restoreLightVisibility: { get: () => restoreLightVisibility },
    restorePreviewAfterFade: { get: () => restorePreviewAfterFade },
    roundTableTurntableFieldElement: { get: () => roundTableTurntableFieldElement },
    roundToDigits: { get: () => roundToDigits },
    saveExportPreset: { get: () => saveExportPreset },
    scaleDialogElement: { get: () => scaleDialogElement },
    sceneCacheDescriptor: { get: () => sceneCacheDescriptor },
    scheduleLightPrecompile: { get: () => scheduleLightPrecompile },
    scheduleModelLoadFlush: { get: () => scheduleModelLoadFlush },
    scheduleStudioRender: { get: () => scheduleStudioRender },
    screenToPlan: { get: () => screenToPlan },
    screenToPlanPoint: { get: () => screenToPlanPoint },
    selectElement: { get: () => selectElement },
    selectPreviewFloor: { get: () => selectPreviewFloor },
    selectSceneObject: { get: () => selectSceneObject },
    selectStudioTool: { get: () => selectStudioTool },
    selectionHeadingElement: { get: () => selectionHeadingElement },
    selectionIdElement: { get: () => selectionIdElement },
    selectionInspectorElement: { get: () => selectionInspectorElement },
    setCameraMode: { get: () => setCameraMode },
    setExportBusy: { get: () => setExportBusy },
    setExportRoleVisibility: { get: () => setExportRoleVisibility },
    setFadeOverlay: { get: () => setFadeOverlay },
    setPreviewScope: { get: () => setPreviewScope },
    setShadowFreeze: { get: () => setShadowFreeze },
    setShadowQualityHigh: { get: () => setShadowQualityHigh },
    setupSceneShadows: { get: () => setupSceneShadows },
    shoeCabinetActionsElement: { get: () => shoeCabinetActionsElement },
    shoeCabinetMirrorButton: { get: () => shoeCabinetMirrorButton },
    showCachedLights: { get: () => showCachedLights },
    showExportResult: { get: () => showExportResult },
    showLightCacheFor: { get: () => showLightCacheFor },
    showToast: { get: () => showToast },
    snapshotRenderStats: { get: () => snapshotRenderStats },
    stageLoadTiming: { get: () => stageLoadTiming },
    toolHelpMessages: { get: () => toolHelpMessagesRef },
    naturalWoodSync: { get: () => naturalWoodRuntimeFor(appCtx).sync },
    refreshWorkspaceView: { get: () => () => refreshWorkspaceViewFor(appCtx) },
    stairDirectionFieldElement: { get: () => stairDirectionFieldElement },
    stateViewportAspectGetCanvasSize: { get: () => stateViewportAspectGetCanvasSize },
    stripAxisFieldElement: { get: () => stripAxisFieldElement },
    studioDocumentDeps: { get: () => studioDocumentDeps },
    studioDocumentStore: { get: () => studioDocumentStore },
    studioDraftReadonly: { get: () => studioDraftReadonly, set: (value: any) => { studioDraftReadonly = value } },
    studioHistoryStore: { get: () => studioHistoryStore },
    syncCameraModeControls: { get: () => syncCameraModeControls },
    syncCameraViewControls: { get: () => syncCameraViewControls },
    syncCanvasSizeInputs: { get: () => syncCanvasSizeInputs },
    syncLightGroupList: { get: () => syncLightGroupList },
    syncLightGroupSelect: { get: () => syncLightGroupSelect },
    syncStudioHistoryFacade: { get: () => syncStudioHistoryFacade },
    toggleSnapSetting: { get: () => toggleSnapSetting },
    tvMountStyleFieldElement: { get: () => tvMountStyleFieldElement },
    updateCameraView: { get: () => updateCameraView },
    updateFloorPreviewButtons: { get: () => updateFloorPreviewButtons },
    updateMarqueeOverlay: { get: () => updateMarqueeOverlay },
    updateMotionStats: { get: () => updateMotionStats },
    updateRenderStatsHud: { get: () => updateRenderStatsHud },
    validateSelectionChange: { get: () => validateSelectionChange },
    waitForIdleFrame: { get: () => waitForIdleFrame },
    wallFieldsElement: { get: () => wallFieldsElement },
    wallWindowSpan: { get: () => wallWindowSpan },
    windowFieldsElement: { get: () => windowFieldsElement },
    worldPointForFloor: { get: () => worldPointForFloor },
    zoomValueElement: { get: () => zoomValueElement },
    DRAWING_LIGHT_NOTICE_THRESHOLD: { get: () => DRAWING_LIGHT_NOTICE_THRESHOLD },
    INSPECTOR_GROUP_STORAGE_KEY: { get: () => INSPECTOR_GROUP_STORAGE_KEY },
    INSPECTOR_GROUP_TITLE_BY_ARCHITECTURE_KIND: { get: () => INSPECTOR_GROUP_TITLE_BY_ARCHITECTURE_KIND },
    LIGHT_AREA_ORDER_STORAGE_KEY: { get: () => LIGHT_AREA_ORDER_STORAGE_KEY },
    LIST_DRAG_START_DISTANCE: { get: () => LIST_DRAG_START_DISTANCE },
    LIST_DRAG_TOUCH_GIVE_UP_DISTANCE: { get: () => LIST_DRAG_TOUCH_GIVE_UP_DISTANCE },
    LIST_DRAG_TOUCH_HOLD_MS: { get: () => LIST_DRAG_TOUCH_HOLD_MS },
    MATERIAL_STYLE_CUSTOM_STORAGE_KEY: { get: () => MATERIAL_STYLE_CUSTOM_STORAGE_KEY },
    StudioApiError: { get: () => StudioApiError },
    activeToolLabel: { get: () => activeToolLabel },
    addLightModel: { get: () => addLightModel },
    alignFloorButton: { get: () => alignFloorButton },
    applyLoadedDraft: { get: () => applyLoadedDraft },
    assetCategoryButtons: { get: () => assetCategoryButtons },
    assetGridElement: { get: () => assetGridElement },
    assetHeadingCategoryControls: { get: () => assetHeadingCategoryControls },
    assetLoaderState: { get: () => assetLoaderState },
    assetSearchEmptyElement: { get: () => assetSearchEmptyElement },
    assetSearchInput: { get: () => assetSearchInput },
    baseLightControlInputs: { get: () => baseLightControlInputs },
    baseLightControlsElement: { get: () => baseLightControlsElement },
    beginLightingPreview: { get: () => beginLightingPreview },
    buildStudioScene: { get: () => buildStudioScene },
    cameraFocalLengthControls: { get: () => cameraFocalLengthControls },
    cameraModeControls: { get: () => cameraModeControls },
    cameraNearFactor: { get: () => cameraNearFactor },
    cameraRotateTopControls: { get: () => cameraRotateTopControls },
    cameraViewControls: { get: () => cameraViewControls },
    canvasEmptyElement: { get: () => canvasEmptyElement },
    placeUserDecoration: { get: () => placeUserDecoration },
    cursorPositionElement: { get: () => cursorPositionElement },
    defaultExportHeight: { get: () => defaultExportHeight },
    defaultExportWidth: { get: () => defaultExportWidth },
    detailsPanelElement: { get: () => detailsPanelElement },
    detailsResizerElement: { get: () => detailsResizerElement },
    dirtyFloorIdSet: { get: () => dirtyFloorIdSet },
    disposedMaterialSet: { get: () => disposedMaterialSet },
    drawingToolSections: { get: () => drawingToolSections },
    exitWaiterResolvers: { get: () => exitWaiterResolvers },
    exportAspectLabelElement: { get: () => exportAspectLabelElement },
    exportCompleteDialogElement: { get: () => exportCompleteDialogElement },
    exportCompleteMessageElement: { get: () => exportCompleteMessageElement },
    exportCompletePathElement: { get: () => exportCompletePathElement },
    exportCompleteTitleElement: { get: () => exportCompleteTitleElement },
    exportFloorGapControlElement: { get: () => exportFloorGapControlElement },
    exportFloorGapInput: { get: () => exportFloorGapInput },
    exportFloorSelectElement: { get: () => exportFloorSelectElement },
    exportOverwriteDialogElement: { get: () => exportOverwriteDialogElement },
    exportOverwriteNameElement: { get: () => exportOverwriteNameElement },
    exportPresetAddButton: { get: () => exportPresetAddButton },
    exportPresetDeleteButton: { get: () => exportPresetDeleteButton },
    exportPresetEmptyStateElement: { get: () => exportPresetEmptyStateElement },
    exportPresetEmptyTitleElement: { get: () => exportPresetEmptyTitleElement },
    exportPresetRenameButton: { get: () => exportPresetRenameButton },
    exportPresetRenameDialogElement: { get: () => exportPresetRenameDialogElement },
    exportPresetRenameInputElement: { get: () => exportPresetRenameInputElement },
    exportPresetSlotsElement: { get: () => exportPresetSlotsElement },
    exportPreviewFrameElement: { get: () => exportPreviewFrameElement },
    exportResolutionLabelElement: { get: () => exportResolutionLabelElement },
    exportSaveViewButton: { get: () => exportSaveViewButton },
    exportVisibilityByObject: { get: () => exportVisibilityByObject },
    fixedCameraViewButton: { get: () => fixedCameraViewButton },
    fixedOverviewViewButton: { get: () => fixedOverviewViewButton },
    floorActionMenuElement: { get: () => floorActionMenuElement },
    floorCameraActionsElement: { get: () => floorCameraActionsElement },
    floorGroupCacheByKey: { get: () => floorGroupCacheByKey },
    floorListElement: { get: () => floorListElement },
    floorRenameDialogElement: { get: () => floorRenameDialogElement },
    floorRenameInputElement: { get: () => floorRenameInputElement },
    geometryCacheByKey: { get: () => geometryCacheByKey },
    textureCacheByKey: { get: () => textureCacheByKey },
    globalWallHeightInput: { get: () => globalWallHeightInput },
    globalWallOpacityInput: { get: () => globalWallOpacityInput },
    globalWallThicknessInput: { get: () => globalWallThicknessInput },
    handlePointerUp: { get: () => handlePointerUp },
    hasShownDrawingLightNotice: { get: () => hasShownDrawingLightNotice, set: (value: any) => { hasShownDrawingLightNotice = value } },
    importPlanButton: { get: () => importPlanButton },
    inspectorGroupsElement: { get: () => inspectorGroupsElement },
    instanceTestTypeSet: { get: () => instanceTestTypeSet },
    itemTypeButtons: { get: () => itemTypeButtons },
    libraryNameScroll: { get: () => libraryNameScroll },
    lightAssetRowElement: { get: () => lightAssetRowElement },
    lightGroupActionMenuElement: { get: () => lightGroupActionMenuElement },
    lightGroupAreaDialogElement: { get: () => lightGroupAreaDialogElement },
    lightGroupAreaNameElement: { get: () => lightGroupAreaNameElement },
    lightGroupAreaSelectElement: { get: () => lightGroupAreaSelectElement },
    lightGroupListElement: { get: () => lightGroupListElement },
    lightGroupRenameDialogElement: { get: () => lightGroupRenameDialogElement },
    lightLayerPanelElement: { get: () => lightLayerPanelElement },
    lightPropertyApplyDialogElement: { get: () => lightPropertyApplyDialogElement },
    lightPropertySelectionCountElement: { get: () => lightPropertySelectionCountElement },
    lightPropertyTargetListElement: { get: () => lightPropertyTargetListElement },
    lightPropertyToggleAllButton: { get: () => lightPropertyToggleAllButton },
    lightTransitionMs: { get: () => lightTransitionMs },
    materialApplySameButton: { get: () => materialApplySameButton },
    materialCacheByKey: { get: () => materialCacheByKey },
    materialFieldsElement: { get: () => materialFieldsElement },
    materialResetAllButton: { get: () => materialResetAllButton },
    materialSavePresetButton: { get: () => materialSavePresetButton },
    materialSlotGroupsElement: { get: () => materialSlotGroupsElement },
    materialSlotListElement: { get: () => materialSlotListElement },
    materialStyleDeleteButton: { get: () => materialStyleDeleteButton },
    materialStyleFieldElement: { get: () => materialStyleFieldElement },
    materialStyleStripElement: { get: () => materialStyleStripElement },
    materialSummaryElement: { get: () => materialSummaryElement },
    maxCameraNear: { get: () => maxCameraNear },
    maxFrameSampleCount: { get: () => maxFrameSampleCount },
    maxPendingGpuQueries: { get: () => maxPendingGpuQueries },
    maxPrecompileBatchSize: { get: () => maxPrecompileBatchSize },
    minCameraNear: { get: () => minCameraNear },
    modelLoadingStatusElement: { get: () => modelLoadingStatusElement },
    modelPresentationState: { get: () => modelPresentationState },
    modelTypeForItem: { get: () => modelTypeForItem },
    openExportPanel: { get: () => openExportPanel },
    optimizedItemKeySet: { get: () => optimizedItemKeySet },
    overlayCanvasElement: { get: () => overlayCanvasElement },
    overlayCanvasRenderer: { get: () => overlayCanvasRenderer },
    overviewCameraActionsElement: { get: () => overviewCameraActionsElement },
    planStageElement: { get: () => planStageElement },
    precompiledMaterialKeySet: { get: () => precompiledMaterialKeySet },
    previewFloorControls: { get: () => previewFloorControls },
    previewFloorGapControlElement: { get: () => previewFloorGapControlElement },
    previewFloorGapInput: { get: () => previewFloorGapInput },
    previewFloorUniformControlElement: { get: () => previewFloorUniformControlElement },
    previewFloorUniformInput: { get: () => previewFloorUniformInput },
    previewQualityStatusElement: { get: () => previewQualityStatusElement },
    previewRenderShieldElement: { get: () => previewRenderShieldElement },
    previewSyncControls: { get: () => previewSyncControls },
    previewTransformCache: { get: () => previewTransformCache },
    projectNameElement: { get: () => projectNameElement },
    refreshLightPreviewButton: { get: () => refreshLightPreviewButton },
    refreshPreviewButton: { get: () => refreshPreviewButton },
    refreshSceneSyncLightingDerived: { get: () => refreshSceneSyncLightingDerived, set: (value: any) => { refreshSceneSyncLightingDerived = value } },
    refreshStudioUiInner: { get: () => refreshStudioUiInner },
    removePlanButton: { get: () => removePlanButton },
    saveConflictDialogElement: { get: () => saveConflictDialogElement },
    saveStateElement: { get: () => saveStateElement },
    saveWaiterResolvers: { get: () => saveWaiterResolvers },
    sceneCountsElement: { get: () => sceneCountsElement },
    sceneSyncSinceKey: { get: () => sceneSyncSinceKey, set: (value: any) => { sceneSyncSinceKey = value } },
    shouldForceEffectFrame: { get: () => shouldForceEffectFrame, set: (value: any) => { shouldForceEffectFrame = value } },
    shouldTrimSharedGeometry: { get: () => shouldTrimSharedGeometry, set: (value: any) => { shouldTrimSharedGeometry = value } },
    snapIndicatorElement: { get: () => snapIndicatorElement },
    snapSettingControls: { get: () => snapSettingControls },
    snapSettingsPanel: { get: () => snapSettingsPanel },
    snapSettingsToggleButton: { get: () => snapSettingsToggleButton },
    snapToggleButton: { get: () => snapToggleButton },
    snapToggleStateElement: { get: () => snapToggleStateElement },
    snapToleranceInput: { get: () => snapToleranceInput },
    snapToleranceValueElement: { get: () => snapToleranceValueElement },
    studioBackLinkElement: { get: () => studioBackLinkElement },
    studioBoxMeshDeps: { get: () => studioBoxMeshDeps },
    studioDraftRepository: { get: () => studioDraftRepository },
    studioExitDialogElement: { get: () => studioExitDialogElement },
    studioExitDiscardButton: { get: () => studioExitDiscardButton },
    studioExitSaveButton: { get: () => studioExitSaveButton },
    studioExportLayerDeps: { get: () => studioExportLayerDeps },
    studioItemModelDeps: { get: () => studioItemModelDeps },
    studioPlanItemDrawingDeps: { get: () => studioPlanItemDrawingDeps },
    studioReadonlyBannerElement: { get: () => studioReadonlyBannerElement, set: (value: any) => { studioReadonlyBannerElement = value } },
    studioReflectionDetailMode: { get: () => studioReflectionDetailMode, set: (value: any) => { studioReflectionDetailMode = value } },
    studioSaveStore: { get: () => studioSaveStore, set: (value: any) => { studioSaveStore = value } },
    studioShellElement: { get: () => studioShellElement },
    studioStaticItemMeshesDeps: { get: () => studioStaticItemMeshesDeps },
    studioWallsDeps: { get: () => studioWallsDeps },
    toggleBackgroundButton: { get: () => toggleBackgroundButton },
    toggleFloorEdgeButton: { get: () => toggleFloorEdgeButton },
    toolButtons: { get: () => toolButtons },
    toolHelpElement: { get: () => toolHelpElement },
    wallJoinCacheByWall: { get: () => wallJoinCacheByWall },
      })
      const implHosts = createImplHosts(refs)
      // 注意：不能用对象展开 `{ ...createStudioRuntimeLiteral(refs) }`——展开会立即求值所有 getter，
      // 而 getter（appCtx 等）指向的闭包变量要到后续阶段才初始化，会触发 TDZ（Cannot access 'appCtx' before initialization）。
      const studioRuntime = createStudioRuntimeLiteral(refs) as StudioAppRuntime

      const persistenceViewImpls = bindPersistenceViewImpls(implHosts)
      const sceneRenderImpls = bindSceneRenderImpls(implHosts)
      const exportImpls = bindExportImpls(implHosts)
      const pointerToolImpls = bindPointerToolImpls(implHosts)
      const {
        applyLoadedDraft,
        refreshStudioView,
        hitTestPlanItem,
        refreshStudioUiInner,
        createSceneItem,
        publishRenderStats,
        acquireRenderSurface,
        beginLightingPreview,
        createStudioRenderer,
        openExportPanel,
        generateExportBundle,
        addLightModel,
        buildStudioScene,
        handlePointerDown,
        handlePointerUp,
        applyToolSetting,
      } = {
        ...persistenceViewImpls,
        ...sceneRenderImpls,
        ...exportImpls,
        ...pointerToolImpls,
      }

      const forwarders = bindStudioRuntimeImpls(studioRuntime, studioRuntimeImpls)
      const {
        sceneCacheDescriptor,
        checkModelInUse,
        collectScenePayload,
        collectSelectedFloors,
        scheduleModelLoadFlush,
        loadModelsForTypes,
        preloadDefaultModels,
        requestSceneRender,
        finishModelLoad,
        publishModelLoadState,
        emitRuntimeDiagnostic,
        updateModelLoadIndicator,
        materialLoadOptionsForItem,
        applyItemOptimization,
        getActiveFloor,
        captureStudioSnapshot,
        getLocalSaveRevision,
        uniqueFloorName,
        hideFloorActionMenu,
        showFloorActionMenu,
        floorActionHandler,
        openFloorRenameDialog,
        syncGlobalControls,
        clearDropIndicator,
        moveFloorRow,
        renderFloorList,
        selectFloor,
        addNewFloor,
        copyFloor,
        planToWorldPoint,
        worldToPlanPoint,
        worldPointForFloor,
        getActiveWalls,
        startFloorAlign,
        cancelFloorAlign,
        isSameAlignmentFloor,
        updatePreviewFloorGap,
        updateUniformOverviewStack,
        updateExportFloorGap,
        captureUndoSnapshot,
        resolveLightGroup,
        resolveFloorDefaultGroup,
        isLampEnabled,
        getScreenLightGroups,
        getChargingLightGroups,
        getOrderedFloorList,
        floorElevationFor,
        composeLightGroupKey,
        collectLampEntries,
        listLightGroupRows,
        listScreenRows,
        listChargingRows,
        syncScreenLayers,
        syncChargingLayers,
        pushUndoEntry,
        getLightGroups,
        syncLightGroupSelect,
        hideLightGroupActionMenu,
        showLightGroupActionMenu,
        deleteLightGroup,
        uniqueLightGroupName,
        duplicateLightGroup,
        clearLightGroupDropIndicator,
        collectListDragDropTargets,
        applyListDragDropIndicator,
        activateListDrag,
        handleListDragPointerMove,
        handleListDragPointerUp,
        handleListDragPointerCancel,
        handleListDragTouchMove,
        finishListDrag,
        beginListRowDrag,
        moveAreaRow,
        moveLightGroupToArea,
        refreshLightAreasFromHa,
        readSavedLightAreaOrder,
        persistLightAreaOrder,
        applySavedLightAreaOrder,
        isKnownLightAreaId,
        syncAreaAssignOptions,
        openLightGroupAreaDialog,
        closeLightGroupAreaDialog,
        toggleAreaExpanded,
        createLightGroupRow,
        createAreaSection,
        maybeShowDrawingLightNotice,
        syncLightGroupList,
        setAllLightGroupsEnabled,
        createSelectionRef,
        refreshSelection,
        isPlanItemVisible,
        isSelectionAllowed,
        selectSceneObject,
        getDefaultSelectionScope,
        resolvePreviewScope,
        classifySelectionScope,
        getCurrentPreviewScope,
        getPreviewScopeSelection,
        setPreviewScope,
        markWallsChanged,
        rebuildWallIndex,
        getPixelsPerMeter,
        historyUndoDepth,
        historyRedoDepth,
        isStudioDraftReadonly,
        downloadStudioLocalCopy,
        renderStudioReadonlyBanner,
        hideStudioReadonlyBanner,
        applyStudioSaveState,
        getStudioSaveStore,
        syncDraftPayloadAfterSave,
        recordSaveConflictFromServer,
        settleStudioSaveResult,
        waitForStudioInteractionIdle,
        flushStudioSaveOnce,
        notifyStudioDraftLoadFailure,
        retryStudioDraftLoad,
        flushStudioSaveBeforeTeardown,
        sceneSyncFlushIsDirty,
        flushSceneSyncRuntime,
        currentSceneSyncSinceKey,
        rememberSceneSyncKey,
        refreshAfterSceneSyncOutcome,
        fetchStudioApi,
        showToast,
        showSaveState,
        syncStudioHistoryFacade,
        historyFailureMessage,
        undoStudioHistory,
        redoStudioHistory,
        applyStudioHistoryDirection,
        collectPatchFloorIds,
        canApplyHistoryPatch,
        refreshAfterHistoryChange,
        validateSelectionChange,
        primeHistorySnapshot,
        deselectAll,
        applyPlacementChange,
        flushPendingHistory,
        markDocumentDirty,
        recordSaveConflict,
        scheduleAutosave,
        handleInteractionEnded,
        isInteractionBusy,
        hasUnsavedChanges,
        refreshExitDialogButtons,
        closeExitDialog,
        leaveStudio,
        flushAutosave,
        planToScreen,
        screenToPlanPoint,
        screenToPlan,
        eventToLocalPoint,
        getCanvasSize,
        resetView,
        zoomByScale,
        rotatePlanView,
        resizePlanStage,
        buildSnapIndex,
        cachedWallPolygons,
        cachedWallIntersections,
        cachedWallJoinExtensions,
        computeWallPolygons,
        wallWindowSpan,
        drawRailing,
        rotateLocalPoint,
        buildHandleGeometry,
        hitTestHandle,
        boundsFromCorners,
        marqueeDelta,
        updateMarqueeOverlay,
        drawMarqueeOverlay,
        renderPlanScene,
        getSelectedObject,
        getPanelRatioLimits,
        applyPanelRatios,
        applyDetailsRatio,
        isSnapEnabled,
        setSnapSettingsOpen,
        syncSnapControls,
        applySnapTolerance,
        refreshBackground,
        refreshStudioUi,
        readInspectorGroupCollapseState,
        writeInspectorGroupCollapseState,
        inspectorGroupHasVisibleField,
        countInspectorGroupFields,
        syncInspectorGroups,
        toggleInspectorGroup,
        materialSlotPanelSignatureFor,
        materialStyleSwatchColors,
        syncMaterialStyleStrip,
        renderMaterialSlotGroupChips,
        setMaterialSlotGroupFilter,
        materialSlotMetaText,
        doorPartDisplayColor,
        doorPartMeshOptions,
        doorMaterialPeerCount,
        renderDoorMaterialPanel,
        renderMaterialSlotPanel,
        materialCoverageSummary,
        createMaterialSlotRow,
        materialSameModelPeerCount,
        materialEditModelType,
        selectedMaterialEditTarget,
        materialSameModelPeerRecords,
        commitItemMaterialEdit,
        setItemMaterialOverride,
        setItemMaterialStyle,
        resetItemMaterialAll,
        setItemMaterialSurfaceOverride,
        readStoredCustomMaterialStyles,
        loadCustomMaterialStyles,
        ensureCustomMaterialStylesLoaded,
        writeStoredCustomMaterialStyles,
        saveCurrentItemMaterialStyle,
        deleteCustomMaterialStyle,
        applyMaterialToSameModelItems,
        refreshScopeItems,
        setDrawingToolGroupOpen,
        closeDrawingToolGroups,
        syncDrawingToolGroupStates,
        selectStudioTool,
        ensureCalibrationReady,
        clearSelection,
        finalizeAddedItem,
        duplicateSelection,
        collectSelectedPlanItems,
        mirrorSelection,
        rotateSelection,
        loadBackgroundImage,
        importBackgroundFile,
        backgroundSettings,
        positionLightFromAngles,
        refreshBaseLighting,
        setShadowQualityHigh,
        clampShadowMapSize,
        syncBaseLightingControls,
        applyBaseLighting,
        saveBaseLightingEdit,
        openLightingDialog,
        toggleBaseLightingPanel,
        syncBaseLightingToggleState,
        confirmLightingDialog,
        updateBaseLightingFromInput,
        cameraSettings,
        getCameraMode,
        getCameraView,
        getCameraTopRotation,
        buildCameraUpVector,
        getCameraFocalLength,
        collectActiveLightEntries,
        assessRenderBudget,
        canRenderScene,
        areLightsEnabled,
        applyAdaptiveQuality,
        resetFrameSamples,
        recordFrameTime,
        getPreviewSyncMode,
        refreshPreviewSync,
        syncCameraModeControls,
        syncCameraViewControls,
        syncCameraFocalLengthControl,
        applyCameraFocalLength,
        requestStudioRender,
        computeRenderPixelRatio,
        updateRenderStatsHud,
        pushBoundedSample,
        computeAverage,
        computePercentile,
        roundToDigits,
        ensureDiagnosticsHud,
        beginMotionMeasurement,
        endMotionMeasurement,
        flushGpuQueries,
        measureFloorSwitchPhase,
        recordFloorSwitchTick,
        recordRenderTiming,
        snapshotRenderStats,
        updateMotionStats,
        renderStudioFrame,
        needsMotionPresentation,
        bindFrameDriver,
        setFadeOverlay,
        hasPendingSceneWork,
        canBuildScene,
        drawToActiveSurface,
        restoreLightVisibility,
        fadeLightsIn,
        findLightGroup,
        fadeLightsOut,
        transitionLightGroups,
        refreshSceneRender,
        syncLightCache,
        buildLightCacheMap,
        ensureLightCache,
        updateLightCache,
        showLightCacheFor,
        collectActiveLightGroupKeys,
        showCachedLights,
        captureLightSnapshot,
        restorePreviewAfterFade,
        awaitNextFramePair,
        captureFramePixels,
        rerenderScene,
        ensureRenderReady,
        waitForIdleFrame,
        scheduleStudioRender,
        discardLightingEdit,
        resetPlanInteraction,
        endStudioGesture,
        disposeShadowAtlas,
        prepareShadowAtlas,
        isEffectCacheReady,
        setShadowFreeze,
        updateShadowState,
        handleOrbitStart,
        handleOrbitChange,
        handleOrbitEnd,
        refreshFloorControls,
        captureCameraView,
        storeFixedCameraView,
        createOrbitControls,
        updateCameraPlanes,
        computeVisibleHeight,
        adjustFrameSize,
        computeFrameSize,
        resolveFrameSize,
        saveCameraView,
        applyCameraSnapshot,
        setCameraView,
        setCameraMode,
        applyOrthoFrame,
        resizeStudioRenderer,
        captureOverviewCamera,
        applyCameraState,
        stateViewportAspectGetCanvasSize,
        refreshCanvasSizeUi,
        resolvePixelRatio,
        resizeRenderCanvas,
        syncCanvasSizeInputs,
        handleCanvasSizeInput,
        openExportDialog,
        renderExportPresetSlots,
        buildExportPreset,
        importCameraPreset,
        applyExportPreset,
        selectExportPresetSlot,
        saveExportPreset,
        syncExportControls,
        formatPresetLabel,
        makeUniquePresetName,
        saveAsNewPreset,
        closePresetRenameDialog,
        openPresetRenameDialog,
        openPresetDeleteDialog,
        ensureSceneRendered,
        prepareFreeCameraCapture,
        selectPreviewFloor,
        collectSelectedExportFiles,
        restorePreviewAfterExport,
        setExportBusy,
        prepareExportRender,
        canvasToBlob,
        renderExportImage,
        renderLightDeltaLayer,
        renderLightShadowLayer,
        renderBackgroundLayer,
        makeUniqueFileName,
        buildExportCamera,
        buildLightExportEntry,
        projectItemAnchor,
        projectLightGroupAnchor,
        blobToBytes,
        applyExportVisibility,
        setExportRoleVisibility,
        resolveOverwriteChoice,
        showConflictDialog,
        beginExportFlow,
        reportExportFailure,
        showExportResult,
        disposeObjectTree,
        disposeFloorScene,
        createOutlinePath,
        buildShapesWithHoles,
        createWallSideMaterial,
        createWallTopMaterial,
        expandPolygonOutward,
        buildInteriorScene,
        buildItemModel,
        drawDoor,
        drawCourtyardArea,
        renderExportLayers,
        addArchitectureMesh,
        addWindowFrames,
        buildRugGeometry,
        createRugMaterial,
        addRugMeshes,
        mergeMeshesByType,
        configureLightSourcePreview,
        addStripLightPreview,
        applyAccentEmissive,
        planLabelAccentColor,
        createPlanLabel,
        collectLightSourceSpecs,
        countMaterialTextures,
        findMaxMaterialTextures,
        getMaxTextureUnits,
        collectShadowCandidates,
        setupSceneShadows,
        batchSharedMeshes,
        mergeStaticItemMeshes,
        collectSharedMaterials,
        updateExternalModelDataset,
        planLightPrecompileBatches,
        shouldSuspendSceneWork,
        shouldDeferSceneWork,
        scheduleLightPrecompile,
        scheduleExternalPrecompile,
        requestSceneRebuild,
        getSceneContentBounds,
        computeCourtyardBounds,
        createFloorMaterial,
        buildCourtyardFoundation,
        buildGroundShadow,
        getPreviewFloorMode,
        updateFloorPreviewButtons,
        setPreviewFloor,
        rebuildFloorLayers,
        waitForSceneRevision,
        waitForSceneReady,
        buildFloorsAsync,
        syncFloorGroups,
        createFloorWorldMapper,
        previewTransformContext,
        capturePreviewTransforms,
        applyPreviewTransforms,
        buildSceneLayers,
        buildLayerGroup,
        buildArchitectureLayer,
        buildItemsLayer,
        buildLightsLayer,
        buildFloorAtIndex,
        buildLayerForFloor,
        isDescendantOfRoot,
        computeSceneBounds,
        computeSceneExtent,
        updateCameraView,
        axisLockedDistance,
        formatMeasurement,
        updateSnapIndicator,
        toggleSnapSetting,
        schedulePointerMove,
        handlePointerMove,
        cancelPointerDrag,
        scheduleDragUpdate,
        handleCanvasWheel,
        finishPointerDrag,
        handlePointerRelease,
        refreshPreviewScene,
        resetCameraView,
        applyWallHeightInput,
        applyWallThicknessInput,
        applyWallOpacityInput,
        scheduleWallApply,
        commitWallHeight,
        commitWallThickness,
        commitWallOpacity,
        filterAssetList,
        setAssetCategory,
        closeOpenPopovers,
        applyLightGroupRename,
        createLightGroup,
        collectLightTargetInputs,
        syncLightTargetGroups,
        buildLightGroupList,
        postBridgeState,
        postBridgeFloors,
        waitForStageReady,
        jumpWorkflowStep,
        syncStudioClipboardFacade,
        cachePanelRatios,
      } = forwarders
      Object.assign(studioRuntime, {
        collectScenePayload,
        collectSelectedFloors,
        scheduleModelLoadFlush,
        loadModelsForTypes,
        preloadDefaultModels,
        requestSceneRender,
        finishModelLoad,
        publishModelLoadState,
        emitRuntimeDiagnostic,
        updateModelLoadIndicator,
        materialLoadOptionsForItem,
        getActiveFloor,
        captureStudioSnapshot,
        getLocalSaveRevision,
        uniqueFloorName,
        showFloorActionMenu,
        syncGlobalControls,
        clearDropIndicator,
        moveFloorRow,
        renderFloorList,
        selectFloor,
        planToWorldPoint,
        worldToPlanPoint,
        worldPointForFloor,
        getActiveWalls,
        cancelFloorAlign,
        captureUndoSnapshot,
        resolveLightGroup,
        resolveFloorDefaultGroup,
        isLampEnabled,
        getScreenLightGroups,
        getChargingLightGroups,
        getOrderedFloorList,
        floorElevationFor,
        composeLightGroupKey,
        collectLampEntries,
        listLightGroupRows,
        listScreenRows,
        listChargingRows,
        syncScreenLayers,
        syncChargingLayers,
        pushUndoEntry,
        getLightGroups,
        hideLightGroupActionMenu,
        showLightGroupActionMenu,
        uniqueLightGroupName,
        clearLightGroupDropIndicator,
        collectListDragDropTargets,
        applyListDragDropIndicator,
        activateListDrag,
        handleListDragPointerMove,
        handleListDragPointerUp,
        handleListDragPointerCancel,
        handleListDragTouchMove,
        finishListDrag,
        beginListRowDrag,
        moveAreaRow,
        moveLightGroupToArea,
        readSavedLightAreaOrder,
        persistLightAreaOrder,
        applySavedLightAreaOrder,
        syncAreaAssignOptions,
        toggleAreaExpanded,
        createLightGroupRow,
        createAreaSection,
        maybeShowDrawingLightNotice,
        syncLightGroupList,
        createSelectionRef,
        refreshSelection,
        isPlanItemVisible,
        isSelectionAllowed,
        selectSceneObject,
        getDefaultSelectionScope,
        resolvePreviewScope,
        classifySelectionScope,
        getCurrentPreviewScope,
        getPreviewScopeSelection,
        setPreviewScope,
        rebuildWallIndex,
        getPixelsPerMeter,
        historyUndoDepth,
        historyRedoDepth,
        isStudioDraftReadonly,
        downloadStudioLocalCopy,
        renderStudioReadonlyBanner,
        hideStudioReadonlyBanner,
        applyStudioSaveState,
        getStudioSaveStore,
        syncDraftPayloadAfterSave,
        recordSaveConflictFromServer,
        settleStudioSaveResult,
        waitForStudioInteractionIdle,
        flushStudioSaveOnce,
        notifyStudioDraftLoadFailure,
        retryStudioDraftLoad,
        fetchStudioApi,
        showToast,
        showSaveState,
        syncStudioHistoryFacade,
        historyFailureMessage,
        undoStudioHistory,
        applyStudioHistoryDirection,
        collectPatchFloorIds,
        refreshAfterHistoryChange,
        validateSelectionChange,
        primeHistorySnapshot,
        deselectAll,
        applyPlacementChange,
        flushPendingHistory,
        markDocumentDirty,
        recordSaveConflict,
        scheduleAutosave,
        handleInteractionEnded,
        isInteractionBusy,
        refreshExitDialogButtons,
        flushAutosave,
        planToScreen,
        screenToPlanPoint,
        screenToPlan,
        eventToLocalPoint,
        getCanvasSize,
        resetView,
        zoomByScale,
        resizePlanStage,
        buildSnapIndex,
        cachedWallPolygons,
        cachedWallIntersections,
        wallWindowSpan,
        rotateLocalPoint,
        buildHandleGeometry,
        hitTestHandle,
        boundsFromCorners,
        marqueeDelta,
        getSelectedObject,
        getPanelRatioLimits,
        applyPanelRatios,
        applyDetailsRatio,
        isSnapEnabled,
        syncSnapControls,
        refreshBackground,
        refreshStudioUi,
        writeInspectorGroupCollapseState,
        inspectorGroupHasVisibleField,
        countInspectorGroupFields,
        syncInspectorGroups,
        materialSlotPanelSignatureFor,
        materialStyleSwatchColors,
        syncMaterialStyleStrip,
        renderMaterialSlotGroupChips,
        setMaterialSlotGroupFilter,
        materialSlotMetaText,
        doorMaterialPeerCount,
        renderMaterialSlotPanel,
        materialCoverageSummary,
        createMaterialSlotRow,
        materialSameModelPeerCount,
        materialEditModelType,
        selectedMaterialEditTarget,
        materialSameModelPeerRecords,
        commitItemMaterialEdit,
        setItemMaterialStyle,
        readStoredCustomMaterialStyles,
        loadCustomMaterialStyles,
        ensureCustomMaterialStylesLoaded,
        writeStoredCustomMaterialStyles,
        refreshScopeItems,
        setDrawingToolGroupOpen,
        closeDrawingToolGroups,
        syncDrawingToolGroupStates,
        selectStudioTool,
        ensureCalibrationReady,
        finalizeAddedItem,
        collectSelectedPlanItems,
        loadBackgroundImage,
        backgroundSettings,
        positionLightFromAngles,
        refreshBaseLighting,
        syncBaseLightingControls,
        applyBaseLighting,
        openLightingDialog,
        cameraSettings,
        getCameraMode,
        getCameraView,
        getCameraTopRotation,
        buildCameraUpVector,
        getCameraFocalLength,
        collectActiveLightEntries,
        assessRenderBudget,
        canRenderScene,
        areLightsEnabled,
        applyAdaptiveQuality,
        resetFrameSamples,
        getPreviewSyncMode,
        refreshPreviewSync,
        syncCameraModeControls,
        syncCameraViewControls,
        syncCameraFocalLengthControl,
        applyCameraFocalLength,
        requestStudioRender,
        computeRenderPixelRatio,
        updateRenderStatsHud,
        pushBoundedSample,
        flushGpuQueries,
        renderStudioFrame,
        needsMotionPresentation,
        setFadeOverlay,
        hasPendingSceneWork,
        restoreLightVisibility,
        fadeLightsIn,
        findLightGroup,
        fadeLightsOut,
        transitionLightGroups,
        refreshSceneRender,
        syncLightCache,
        buildLightCacheMap,
        updateLightCache,
        collectActiveLightGroupKeys,
        captureLightSnapshot,
        ensureRenderReady,
        waitForIdleFrame,
        scheduleStudioRender,
        resetPlanInteraction,
        endStudioGesture,
        disposeShadowAtlas,
        prepareShadowAtlas,
        isEffectCacheReady,
        updateShadowState,
        handleOrbitStart,
        handleOrbitChange,
        handleOrbitEnd,
        refreshFloorControls,
        captureCameraView,
        storeFixedCameraView,
        createOrbitControls,
        updateCameraPlanes,
        computeVisibleHeight,
        adjustFrameSize,
        computeFrameSize,
        resolveFrameSize,
        applyCameraSnapshot,
        setCameraView,
        setCameraMode,
        applyOrthoFrame,
        resizeStudioRenderer,
        captureOverviewCamera,
        applyCameraState,
        stateViewportAspectGetCanvasSize,
        refreshCanvasSizeUi,
        resolvePixelRatio,
        resizeRenderCanvas,
        syncCanvasSizeInputs,
        openExportDialog,
        renderExportPresetSlots,
        buildExportPreset,
        importCameraPreset,
        applyExportPreset,
        saveExportPreset,
        syncExportControls,
        formatPresetLabel,
        makeUniquePresetName,
        ensureSceneRendered,
        prepareFreeCameraCapture,
        selectPreviewFloor,
        collectSelectedExportFiles,
        prepareExportRender,
        canvasToBlob,
        renderExportImage,
        projectItemAnchor,
        resolveOverwriteChoice,
        showConflictDialog,
        disposeObjectTree,
        disposeFloorScene,
        createOutlinePath,
        buildShapesWithHoles,
        expandPolygonOutward,
        buildInteriorScene,
        buildItemModel,
        renderExportLayers,
        buildRugGeometry,
        createRugMaterial,
        configureLightSourcePreview,
        planLabelAccentColor,
        collectLightSourceSpecs,
        countMaterialTextures,
        findMaxMaterialTextures,
        getMaxTextureUnits,
        collectShadowCandidates,
        setupSceneShadows,
        batchSharedMeshes,
        mergeStaticItemMeshes,
        collectSharedMaterials,
        updateExternalModelDataset,
        planLightPrecompileBatches,
        shouldSuspendSceneWork,
        shouldDeferSceneWork,
        scheduleLightPrecompile,
        scheduleExternalPrecompile,
        requestSceneRebuild,
        getSceneContentBounds,
        computeCourtyardBounds,
        createFloorMaterial,
        buildCourtyardFoundation,
        getPreviewFloorMode,
        updateFloorPreviewButtons,
        rebuildFloorLayers,
        buildFloorsAsync,
        syncFloorGroups,
        createFloorWorldMapper,
        previewTransformContext,
        capturePreviewTransforms,
        applyPreviewTransforms,
        buildSceneLayers,
        buildLayerGroup,
        buildArchitectureLayer,
        buildItemsLayer,
        buildLightsLayer,
        buildFloorAtIndex,
        buildLayerForFloor,
        isDescendantOfRoot,
        computeSceneBounds,
        computeSceneExtent,
        updateCameraView,
        axisLockedDistance,
        formatMeasurement,
        updateSnapIndicator,
        schedulePointerMove,
        cancelPointerDrag,
        scheduleDragUpdate,
        finishPointerDrag,
        refreshPreviewScene,
        applyWallHeightInput,
        applyWallThicknessInput,
        applyWallOpacityInput,
        scheduleWallApply,
        filterAssetList,
        setAssetCategory,
        collectLightTargetInputs,
        syncLightTargetGroups,
        syncStudioClipboardFacade,
      })
      wireMaterialThemeDiagnostics({
        emitRuntimeDiagnostic,
        readBackgroundSettings: () => studioRuntime.backgroundSettings(),
      })
      const appCtx = createStudioAppContext()

      // 路由 fade 过渡期间编辑器与户型页会短暂共存；必须限定在本页根节点内查询，否则 #inspector-empty / #backup-open 等撞 id 会拿到对方 DOM（例如编辑器空态没有 <strong>）。
      const studioRootElement = document.querySelector('.studio-chrome-root') || document
      const selectElement = (selectorText: any) => studioRootElement.querySelector(selectorText),
        isEmbeddedStage = window.location.pathname === '/api/v1/modules/interaction3d/stage.html',
        geometryCacheHandle: any = isEmbeddedStage ? getStageStartup()?.geometryCache : null,
        stageSearchParams = new URLSearchParams(window.location.search),
        isEmbedStageMode = isEmbeddedStage && resolveStageLightingPipeline(stageSearchParams),
        defaultWallRuntimeProfile = 'baseline'
      setWallRuntimeProfile(defaultWallRuntimeProfile || 'baseline')
      // 把舞台上下文交给用户装饰的模型登记表（见 `applyUserDecorationStageContext`）。
      applyUserDecorationStageContext(isEmbeddedStage)
      // 渲染缓存只在嵌入式 stage 使用且体积较大：按需动态加载，代理在真实缓存就绪前保持惰性，
      // 首次访问/写入时才触发模块加载，避免把 render-cache 静态带入创作入口 chunk。
      let loadedRenderCache: any = null,
        renderCacheClosed = false,
        renderCachePromise: Promise<any> | null = null
      const resolveRenderCache = () => {
        if (!renderCachePromise) {
          const search = new URLSearchParams(window.location.search)
          renderCachePromise = import('@/studio/bridge/scene/render-cache').then(({ createRenderCache }) => {
            if (renderCacheClosed) return null
            loadedRenderCache = createRenderCache({
              sceneId: search.get('sceneId'),
              projectId: search.get('projectId'),
              report: (reportPayload) => {
                document.documentElement.dataset.lightRenderCache = JSON.stringify(reportPayload)
              },
            })
            return loadedRenderCache
          })
        }
        return renderCachePromise
      }
      const renderCacheWriter = isEmbeddedStage
        ? {
            get closed() {
              return renderCacheClosed || loadedRenderCache?.closed === true
            },
            get stats() {
              return loadedRenderCache?.stats
            },
            acquire(...args: any[]) {
              return renderCacheClosed ? Promise.resolve(null) : resolveRenderCache().then((cache) => cache?.acquire(...args) ?? null)
            },
            read(...args: any[]) {
              return renderCacheClosed ? Promise.resolve(null) : resolveRenderCache().then((cache) => cache?.read(...args) ?? null)
            },
            write(...args: any[]) {
              return renderCacheClosed ? Promise.resolve() : resolveRenderCache().then((cache) => cache?.write(...args))
            },
            close() {
              if (renderCacheClosed) return
              renderCacheClosed = true
              void renderCachePromise?.then((cache) => cache?.close())
            },
          }
        : null
      window.addEventListener('pagehide', () => renderCacheWriter?.close(), {
        once: true,
      })
      const autoDiagramComponentId = new URLSearchParams(window.location.search).get('auto-diagram-component') || '',
        isAutoDiagramEmbed = new URLSearchParams(window.location.search).get('auto-diagram-embed') === '1',
        exportFolderQueryValue = new URLSearchParams(window.location.search).get('export-folder') || '',
        floorSelectionId = new URLSearchParams(window.location.search).has('floor-selection')
          ? new URLSearchParams(window.location.search).get('floor-selection')
          : null
      isAutoDiagramEmbed && document.body.classList.add('auto-diagram-embedded')
      // 嵌入舞台（总览 / 展示 iframe）默认透明底：等父页 config 再决定是否显示网格/星空。否则场景 JSON 默认 backgroundVisible:true 会先铺一层不透明背景，房子周围看起来「没铺满」。
      if (isEmbeddedStage) {
        document.body.classList.add('is-background-hidden');
        document.documentElement.classList.add('is-background-hidden');
      }
      const planCanvasElement = selectElement('#plan-canvas'),
        planStageElement = selectElement('#plan-stage'),
        canvasEmptyElement = selectElement('#canvas-empty'),
        projectNameElement = selectElement('#project-name'),
        saveStateElement = selectElement('#save-state'),
        importPlanButton = selectElement('#import-plan'),
        planFileInput = selectElement('#plan-file'),
        toggleBackgroundButton = selectElement('#toggle-background'),
        removePlanButton = selectElement('#remove-plan'),
        addFloorButton = selectElement('#add-floor'),
        floorListElement = selectElement('#floor-list'),
        alignFloorButton = selectElement('#align-floor'),
        floorActionMenuElement = selectElement('#floor-context-menu'),
        floorRenameDialogElement = selectElement('#floor-rename-dialog'),
        floorRenameFormElement = selectElement('#floor-rename-form'),
        floorRenameInputElement = selectElement('#floor-rename-input'),
        saveConflictDialogElement = selectElement('#save-conflict-dialog'),
        studioBackLinkElement = selectElement('#studio-back-link'),
        studioExitDialogElement = selectElement('#studio-exit-dialog'),
        studioExitMessageElement = selectElement('#studio-exit-message'),
        studioExitSaveButton = selectElement('#studio-exit-save'),
        studioExitDiscardButton = selectElement('#studio-exit-discard'),
        studioExitContinueButton = selectElement('#studio-exit-continue'),
        studioExitCloseButton = selectElement('#studio-exit-close'),
        globalWallHeightInput = selectElement('#global-wall-height'),
        globalWallThicknessInput = selectElement('#global-wall-thickness'),
        globalWallOpacityInput = selectElement('#global-wall-opacity'),
        toggleFloorEdgeButton = selectElement('#toggle-floor-edge'),
        toolButtons = [...document.querySelectorAll<StudioControlElement>('[data-tool]')],
        drawingToolSections = [...document.querySelectorAll<StudioControlElement>('.drawing-tool-section')],
        finishWallButton = selectElement('#finish-wall'),
        deleteSelectionButton = selectElement('#delete-selection'),
        activeToolLabel = selectElement('#active-tool-label'),
        toolHelpElement = selectElement('#tool-help'),
        cursorPositionElement = selectElement('#cursor-position'),
        snapIndicatorElement = selectElement('#snap-indicator'),
        snapToggleButton = selectElement('#snap-toggle'),
        snapToggleStateElement = selectElement('#snap-toggle-state'),
        snapSettingsToggleButton = selectElement('#snap-settings-toggle'),
        snapSettingsPanel = selectElement('#snap-settings-panel'),
        snapSettingControls = [...document.querySelectorAll<StudioControlElement>('[data-snap-setting]')],
        snapToleranceInput = selectElement('#snap-tolerance'),
        snapToleranceValueElement = selectElement('#snap-tolerance-value'),
        zoomValueElement = selectElement('#zoom-value'),
        scaleDialogElement = selectElement('#scale-dialog'),
        scaleFormElement = selectElement('#scale-form'),
        referencePixelsElement = selectElement('#reference-pixels'),
        referenceMetersInput = selectElement('#reference-meters'),
        lightGroupRenameDialogElement = selectElement('#light-group-rename-dialog'),
        lightGroupRenameFormElement = selectElement('#light-group-rename-form'),
        lightGroupRenameInputElement = selectElement('#light-group-rename-input'),
        lightPropertyApplyDialogElement = selectElement('#light-property-apply-dialog'),
        lightPropertyApplyFormElement = selectElement('#light-property-apply-form'),
        lightPropertyTargetListElement = selectElement('#light-property-target-list'),
        lightPropertySelectionCountElement = selectElement('#light-property-selection-count'),
        lightPropertyToggleAllButton = selectElement('#light-property-toggle-all'),
        lightPropertyApplyTitleElement = selectElement('#light-property-apply-title'),
        lightPropertyApplyValueElement = selectElement('#light-property-apply-value'),
        applyLightPropertyControls = [
          ...document.querySelectorAll<StudioControlElement>('[data-apply-light-property]'),
        ],
        inspectorEmptyElement = selectElement('#inspector-empty'),
        selectionInspectorElement = selectElement('#selection-inspector'),
        selectionHeadingElement = selectElement('.selection-heading'),
        selectionIdElement = selectElement('#selection-id'),
        lightPreviewNoteElement = selectElement('#light-preview-note'),
        wallFieldsElement = selectElement('#wall-fields'),
        windowFieldsElement = selectElement('#window-fields'),
        doorFieldsElement = selectElement('#door-fields'),
        railingFieldsElement = selectElement('#railing-fields'),
        itemFieldsElement = selectElement('#item-fields'),
        labelTextFieldsElement = selectElement('#label-text-fields'),
        lightFieldsElement = selectElement('#light-fields'),
        itemHeightFieldElement = selectElement('#item-height-field'),
        itemElevationFieldElement = selectElement('#item-elevation-field'),
        itemPlaceSurfaceButton = selectElement('#item-place-surface'),
        itemRotationFieldElement = selectElement('#item-rotation-field'),
        itemRotationActionsElement = selectElement('#item-rotation-actions'),
        itemVerticalRotationFieldElement = selectElement('#item-vertical-rotation-field'),
        itemVerticalRotationLabelElement = selectElement('#item-vertical-rotation-label'),
        itemStripOrientationHeadingElement = selectElement('#item-strip-orientation-heading'),
        itemStripRollFieldElement = selectElement('#item-strip-roll-field'),
        itemStripRollInput = selectElement('#item-strip-roll'),
        itemLightSourceVisibilityFieldElement = selectElement('#item-light-source-visibility-field'),
        itemLightSourceVisibleInput = selectElement('#item-light-source-visible'),
        curtainPositionFieldElement = selectElement('#curtain-position-field'),
        roundTableTurntableFieldElement = selectElement('#round-table-turntable-field'),
        stairDirectionFieldElement = selectElement('#stair-direction-field'),
        tvMountStyleFieldElement = selectElement('#tv-mount-style-field'),
        shoeCabinetActionsElement = selectElement('#shoe-cabinet-actions'),
        shoeCabinetMirrorButton = selectElement('#shoe-cabinet-mirror'),
        itemWidthLabelElement = selectElement('#item-width-label'),
        itemDepthLabelElement = selectElement('#item-depth-label'),
        itemHeightLabelElement = selectElement('#item-height-label'),
        pillarShapeFieldElement = selectElement('#pillar-shape-field'),
        pillarAxisFieldElement = selectElement('#pillar-axis-field'),
        stripAxisFieldElement = selectElement('#strip-axis-field'),
        materialFieldsElement = selectElement('#material-fields'),
        materialSlotListElement = selectElement('#material-slot-list'),
        materialSlotGroupsElement = selectElement('#material-slot-groups'),
        materialResetAllButton = selectElement('#material-reset-all'),
        materialSavePresetButton = selectElement('#material-save-preset'),
        materialApplySameButton = selectElement('#material-apply-same'),
        materialSummaryElement = selectElement('#material-summary'),
        materialStyleFieldElement = selectElement('#material-style-field'),
        materialStyleStripElement = selectElement('#material-style-strip'),
        materialStyleDeleteButton = selectElement('#material-style-delete'),
        materialPresetDialogElement = selectElement('#material-preset-dialog'),
        materialPresetFormElement = selectElement('#material-preset-form'),
        materialPresetNameInput = selectElement('#material-preset-name'),
        materialPresetCancelButton = selectElement('#material-preset-cancel'),
        materialApplyDialogElement = selectElement('#material-apply-dialog'),
        materialApplyFormElement = selectElement('#material-apply-form'),
        materialApplyCountElement = selectElement('#material-apply-count'),
        materialApplyCancelButton = selectElement('#material-apply-cancel'),
        inspectorGroupsElement = document.querySelectorAll<HTMLElement>('.inspector-group'),
        sceneCountsElement = selectElement('#scene-counts'),
        previewSyncControls = [...document.querySelectorAll<StudioControlElement>('[data-preview-sync]')],
        previewFloorControls = [...document.querySelectorAll<StudioControlElement>('[data-preview-floor]')],
        refreshPreviewButton = selectElement('#refresh-preview'),
        refreshLightPreviewButton = selectElement('#refresh-light-preview'),
        previewQualityStatusElement = selectElement('#preview-quality-status'),
        modelLoadingStatusElement = selectElement('#model-loading-status')
      const previewLightCacheCanvasElement = selectElement('#preview-light-cache'),
        previewRenderShieldElement = selectElement('#preview-render-shield')
      const cameraViewControls = [...document.querySelectorAll<StudioControlElement>('[data-camera-view]')],
        cameraRotateTopControls = [...document.querySelectorAll<StudioControlElement>('[data-camera-rotate-top]')],
        cameraModeControls = [...document.querySelectorAll<StudioControlElement>('[data-camera-mode]')],
        cameraFocalLengthControls = [...document.querySelectorAll<StudioControlElement>('[data-camera-focal-length]')],
        baseLightControlInputs = [...document.querySelectorAll<StudioControlElement>('[data-base-light-control]')],
        baseLightControlsElement = selectElement('#base-light-controls'),
        baseLightHeaderElement = baseLightControlsElement?.querySelector('.base-light-controls-header'),
        resetBaseLightingButton = selectElement('#reset-base-lighting'),
        saveBaseLightingButton = selectElement('#save-base-lighting'),
        closeBaseLightingButton = selectElement('#close-base-lighting'),
        openBaseLightingButtons = [
          selectElement('#open-base-lighting'),
          selectElement('#export-open-base-lighting'),
        ].filter(Boolean)
      baseLightControlsElement &&
        baseLightControlsElement.parentElement !== document.body &&
        document.body.append(baseLightControlsElement)
      const saveCameraViewButton = selectElement('#save-camera-view'),
        fixedCameraViewButton = selectElement('#fixed-camera-view'),
        floorCameraActionsElement = selectElement('#floor-camera-actions'),
        overviewCameraActionsElement = selectElement('#overview-camera-actions'),
        saveOverviewViewButton = selectElement('#save-overview-view'),
        fixedOverviewViewButton = selectElement('#fixed-overview-view'),
        previewFloorGapControlElement = selectElement('#preview-floor-gap-control'),
        previewFloorGapInput = selectElement('#preview-floor-gap'),
        previewFloorUniformControlElement = selectElement('#preview-floor-uniform-control'),
        previewFloorUniformInput = selectElement('#preview-floor-uniform'),
        exportDialogElement = selectElement('#export-dialog'),
        exportPreviewFrameElement = selectElement('#export-preview-frame'),
        exportPreviewStageElement = selectElement('#export-preview-stage'),
        exportPresetEmptyStateElement = selectElement('#export-preset-empty-state'),
        exportPresetEmptyTitleElement = selectElement('#export-preset-empty-title'),
        exportWidthInput = selectElement('#export-width'),
        exportHeightInput = selectElement('#export-height'),
        exportLockRatioInput = selectElement('#export-lock-ratio'),
        exportAspectLabelElement = selectElement('#export-aspect-label'),
        exportResolutionLabelElement = selectElement('#export-resolution-label'),
        exportStatusElement = selectElement('#export-status'),
        exportPackageButton = selectElement('#export-package'),
        exportFolderNameInput = selectElement('#export-folder-name'),
        exportSaveViewButton = selectElement('#export-save-view'),
        exportGroupFilesElement = selectElement('#export-group-files'),
        exportFloorSelectElement = selectElement('#export-floor-select'),
        exportFloorGapControlElement = selectElement('#export-floor-gap-control'),
        exportFloorGapInput = selectElement('#export-floor-gap'),
        exportPresetSlotsElement = selectElement('#export-preset-slots'),
        exportPresetAddButton = selectElement('#export-preset-add'),
        exportPresetRenameButton = selectElement('#export-preset-rename'),
        exportPresetDeleteButton = selectElement('#export-preset-delete'),
        exportPresetRenameDialogElement = selectElement('#export-preset-rename-dialog'),
        exportPresetRenameFormElement = selectElement('#export-preset-rename-form'),
        exportPresetRenameInputElement = selectElement('#export-preset-rename-input'),
        exportOverwriteDialogElement = selectElement('#export-overwrite-dialog'),
        exportOverwriteNameElement = selectElement('#export-overwrite-name'),
        exportCompleteDialogElement = selectElement('#export-complete-dialog'),
        exportCompleteTitleElement = selectElement('#export-complete-title'),
        exportCompleteMessageElement = selectElement('#export-complete-message'),
        exportCompletePathElement = selectElement('#export-complete-path'),
        studioShellElement = selectElement('.studio-shell'),
        detailsPanelElement = selectElement('.details-panel'),
        detailsResizerElement = selectElement('#details-resizer'),
        assetCategoryButtons = [...document.querySelectorAll<StudioControlElement>('[data-asset-category]')],
        assetHeadingCategoryControls = [
          ...document.querySelectorAll<StudioControlElement>('[data-asset-heading-category]'),
        ],
        itemTypeButtons = [...document.querySelectorAll<StudioControlElement>('[data-item-type]')],
        assetGridElement = selectElement('#asset-grid'),
        assetSearchInput = selectElement('#asset-search'),
        assetSearchEmptyElement = selectElement('#asset-search-empty'),
        /** 模型名溢出时循环滚动（灯具模板卡由模块内部跳过）。 */
        libraryNameScroll = installLibraryNameScroll(itemTypeButtons),
        lightAssetRowElement = selectElement('#light-asset-row'),
        lightLayerPanelElement = selectElement('#light-layer-panel'),
        lightGroupListElement = selectElement('#light-group-list'),
        addLightGroupButton = selectElement('#add-light-group'),
        lightGroupsOffButton = selectElement('#light-groups-off'),
        lightGroupActionMenuElement = selectElement('#light-group-context-menu'),
        lightGroupAreaDialogElement = selectElement('#light-group-area-dialog'),
        lightGroupAreaFormElement = selectElement('#light-group-area-form'),
        lightGroupAreaSelectElement = selectElement('#light-group-area-select'),
        lightGroupAreaNameElement = selectElement('#light-group-area-name'),
        lampsLayerIndex = 2
      // 首帧要等全部模型就绪：下载/解码并发直接决定这段等待。每个并发槽位各有一个 DRACOLoader，Draco worker 总数 = 并发数 × 单 loader 上限，所以单 loader 保持 1 个 worker，避免成倍创建 worker 并各自编译一遍 wasm。
      function resolveStageModelConcurrency() {
        const deviceCoreCount = Math.max(1, Math.floor(Number(navigator.hardwareConcurrency) || 2))
        return Math.min(6, Math.max(2, deviceCoreCount))
      }
      let modelAssetLoaderPromise: Promise<any> | null = null,
        modelAssetLoaderDisposed = false
      const resolveModelAssetLoader = () => {
        if (!modelAssetLoaderPromise) {
          modelAssetLoaderPromise = Promise.all([
            import('../loaders/model-asset-loader'),
            import('../export/draco-loader'),
          ]).then(([loaderModule, dracoModule]) => {
            if (modelAssetLoaderDisposed) return null
            return loaderModule.createModelAssetLoader({
              THREE,
              resolveGLTFLoader: () =>
                import('/static/vendor/three/0.188.0/GLTFLoader.js').then((loaderModule: any) => loaderModule.GLTFLoader),
              createDracoLoader(loaderConfig: any) {
                const dracoLoader = new dracoModule.SameOriginDRACOLoader(
                  versionedAssetUrl('/static/3d-studio/export/draco-decoder-worker.js'),
                  loaderConfig,
                )
                return (
                  dracoLoader.setDecoderPath('/static/vendor/three/0.188.0/draco/'),
                  dracoLoader.setDecoderConfig({
                    type: 'wasm',
                  }),
                  // 340/340 个 `-lite` 模型都是 Draco：单 worker 会把解码串行化（40 类型 0.2–0.8s）。3 个 worker 与 `maxConcurrentLoads=2` 匹配，再多只会争抢主线程回调。
                  dracoLoader.setWorkerLimit(3),
                  dracoLoader
                )
              },
              getRenderer: () => appCtx.threeRenderer,
            })
          })
        }
        return modelAssetLoaderPromise
      }
      const modelAssetLoader = {
        async loadAsync(modelUrl: any) {
          const loader = await resolveModelAssetLoader()
          if (!loader || modelAssetLoaderDisposed) throw new DOMException('模型加载器已关闭', 'AbortError')
          return loader.loadAsync(modelUrl)
        },
        dispose() {
          modelAssetLoaderDisposed = true
          void modelAssetLoaderPromise?.then((loader) => loader?.dispose())
        },
      }
      const modelPresentationState = {
        presented: false,
        pending: false,
      }
      const assetLoaderState = {
        revision: 0,
        disposed: false,
      }
      window.addEventListener(
        'pagehide',
        () => {
          assetLoaderState.disposed = true
        },
        {
          once: true,
        },
      )
      ;setExternalModelLoadsDeferred(false);
      setDeferExternalModel((modelTypeName) => {
          modelTypeName &&
            (appCtx.deferredModelTypes.includes(modelTypeName) || appCtx.deferredModelTypes.push(modelTypeName),
            scheduleModelLoadFlush())
        })
      const externalModelRegistry = createExternalModelManager({
          THREE,
          geometryCache: isEmbeddedStage ? getStageStartup()?.furnitureCache : null,
          loader: modelAssetLoader,
          stairItemTypes: stairItemTypeSet,
          isModelInUse: checkModelInUse,
          requestRender: requestSceneRender,
          onLoadStateChange: publishModelLoadState,
          maxConcurrentLoads: resolveStageModelConcurrency(),
        }),
        {
          loadExternalItemModel: ensureExternalModelLoaded,
          preloadPersistentModels: preloadPersistentModels,
          modelTypeForItem: modelTypeForItem,
        } = externalModelRegistry
      /** 楼层预准备（上游 `prepareFloorTravel` / `enableFloorModelWarmup`）。渲染层在 `floorTransition` 之前调用这两支，避免过渡动画期间模型一层层「长出来」。 */
      const floorModelTypes = (floorIds: readonly string[]) => {
        const modelTypes = new Set<string>()
        for (const floorId of floorIds) {
          const floor = appCtx.studioProject?.floors?.find((entry: any) => entry.id === floorId)
          for (const item of floor?.scene?.items || []) {
            const modelType = externalModelRegistry.modelTypeForItem(item)
            modelType && modelTypes.add(modelType)
          }
        }
        return modelTypes
      }
      ;(appCtx as any).prioritizeFloorModels = (floorIds: readonly string[]) => {
        externalModelRegistry.prioritizeItemTypes([...floorModelTypes(floorIds)])
      }
      ;(appCtx as any).cancelFloorModelWarmup = (keepFloorIds: readonly string[] = []) => {
        const keepTypes = floorModelTypes(keepFloorIds)
        externalModelRegistry.cancelPendingLoads(keepTypes.size ? keepTypes : null)
      }
      /** 楼层文档净化需要的外部状态（见 `scene/studio-document-payload`）：注册表 + 当前项目（只读默认层高）。 */
      // `studioProject` 用 getter 转发：它在 `let` 声明（约 1222 行）之前就可能被这里**构造** deps，取值必须推迟到目标函数真正读它的那一刻，否则会把「只读一次」变成「构造即读」，在声明的 TDZ 里炸（原实现只有 createFloorRecord 那一支会读它）。
      const studioDocumentDeps = () => ({
        externalModelRegistry,
        get studioProject() {
          return appCtx.studioProject
        },
      })
      /** 「材质属性」检查面板的运行态。 */
      appCtx.expandedMaterialSurfaceSlots = new Set()
      const floorGroupCacheByKey = new Map(),
        materialCacheByKey = new Map(),
        geometryCacheByKey = new Map(),
        textureCacheByKey = new Map(),
        instanceTestTypeSet = new Set([
          'airer',
          'fan',
          'speaker',
          'tv',
          'smallcar',
          'suv',
          'scooter',
          'planlabel',
          'downlight',
          'ceilinglight',
          'striplight',
        ]),
        optimizedItemKeySet = new Set(),
        nextTenItemTypeSet = new Set([
          'aquarium',
          'bed',
          'nightstand',
          'curtain',
          'vanity',
          'desk',
          'bookcase',
          'piano',
          'table',
          'rounddiningtable',
        ]),
        optimizationItemTypeSet = new Set([
          // 用户装饰：它的网格**完全**来自外部 GLB（`user-decoration` 没有程序化兜底几何），必须走「挂外部模型」这条链路。不加进这个集合的实际表现是：物品建出来了、也在物品列表里，但场景里什么都看不见。
          'user-decoration',
          'drawer-chest',
          'wardrobe',
          'office-chair',
          'bunk-bed',
          'pool-table',
          'tea-table-set',
          'coffeetable',
          'squarecoffeetable',
          'tvstand',
          'rug',
          'plant',
          'bed',
          'nightstand',
          'vanity',
          'desk',
          'bookcase',
          'aquarium',
          'curtain',
          'table',
          'rounddiningtable',
          'rounddiningtableturntable',
          'chair',
          'bar',
          'sideboard',
          'shoecabinet',
          'cabinet',
          'glasscabinet',
          'shelf',
          'wallcabinet',
          'kitchenbase',
          'kitchensink',
          'kitchencooktop',
          'kitchenisland',
          'basin',
          'toilet',
          'squattoilet',
          'urinal',
          'shower',
          'bathtub',
          'glasspartition',
          'stairs',
          'pillar',
        ]),
        applianceOptimizationTypeSet = new Set([
          'smart-socket-86',
          'router',
          'humidifier',
          'dehumidifier',
          'heater',
          'tv',
          'wallac',
          'floorac',
          'airpurifier',
          'robotvacuum',
          'floorlamp',
          'walllamp',
          'fridge',
          'freezer',
          'rangehood',
          'dishwasher',
          'steamoven',
          'microwave',
          'ricecooker',
          'washer',
          'dryer',
          'storagewaterheater',
          'gaswaterheater',
          'desktop',
          'laptop',
          'nas',
          'printer',
        ])
      const isStudioEntry = isEmbeddedStage || /^\/3d-studio\/?$/.test(window.location.pathname),
        planCanvasRenderer = planCanvasContext(planCanvasElement),
        overlayCanvasElement = document.createElement('canvas'),
        overlayCanvasRenderer = overlayCanvasElement.getContext('2d'),
        {
          drawMetricGrid: drawSelectionRect,
          drawLine: drawGuideSegment,
          drawPoint: drawPointMarker,
          drawOpenEndpointWarning: drawPolygonPath,
          drawFloatingLabel: drawLabelText,
        } = createPlanDrawingTools({
          context: planCanvasRenderer,
          planToScreen: planToScreen,
          screenToPlan: screenToPlan,
          pixelsPerMeter: getPixelsPerMeter,
          getCanvasSize: () => ({
            width: appCtx.planViewWidth,
            height: appCtx.planViewHeight,
          }),
          getViewZoom: () => appCtx.planView.zoom,
        })
      appCtx.studioState = createStudioDocument()
      const activeDoorType = 'solid'
      appCtx.expandedAreaIds = new Set()
      const dirtyFloorIdSet = new Set()
      const wallJoinCacheByWall = new WeakMap()
      const defaultExportWidth = 1852,
        defaultExportHeight = 1293
      appCtx.exportAspectRatio = defaultExportWidth / defaultExportHeight
      appCtx.baseLightingSettings = normalizeBaseLighting(DEFAULT_BASE_LIGHTING)
      try {
        typeof BroadcastChannel == 'function' &&
          (appCtx.lightPreviewWorker = new BroadcastChannel('homeos-studio3d-base-lighting-v1'))
      } catch {
        /* Worker / 广播通道不可用（环境不支持或扩展未加载）：功能降级为单通道，不影响主流程 */
      }
      appCtx.lightGroupCacheByFloor = new Map()
      appCtx.lightGainByFloor = new Map()
      installPlacedItemsPanel(studioRuntime) // 必须在 appCtx 初始化之后：安装时读 runtime.appCtx
      // 侧栏滚动条「滚动时显形」：全局单例监听，与 runtime 无关，放在面板安装之后即可；teardown 时随实例释放。
      const disposeScrollbarReveal = installScrollbarReveal()
      // 组件族空闲分片预取：不阻塞绘制台启动，teardown 时取消剩余调度。
      studioResources.track(prefetchRegistryComponentsIdle())
      installOverlapAndPreview(studioRuntime)
      const disposedMaterialSet = new WeakSet()
      const precompiledMaterialKeySet = new Set(),
        maxPrecompileBatchSize = 16
      const LIST_DRAG_TOUCH_HOLD_MS = 280,
        LIST_DRAG_START_DISTANCE = 6,
        LIST_DRAG_TOUCH_GIVE_UP_DISTANCE = 8,
        LIST_DRAG_CLICK_SUPPRESS_MS = 240
      /** 灯光面板区域顺序的本地记录：HA 提供区域集合，顺序只是前端展示偏好，不写回 HA / 文档。 */
      const LIGHT_AREA_ORDER_STORAGE_KEY = 'homeos3d.studio.light-area-order'
      const DRAWING_LIGHT_NOTICE_THRESHOLD = 6
      /** 灯光性能提示每次进入绘制页只弹一次（`Wh` 语义）。 */
      let hasShownDrawingLightNotice = false
      /* C2/C3 接线（task-8）：文档版本权威 + 保存状态机版本权威从 appCtx.localSaveRevision/remoteSaveRevision（UI 派生值）迁到 StudioDocumentStore；保存流程（防抖 / 退避重试 / 409 / 428 / 退出 / pagehide）迁到 StudioSaveStore，本文件只保留 DOM 闸门、状态文案与冲突三出口的交互。 */
      const studioDocumentStore = new StudioDocumentStore()
      const studioDraftRepository = createStudioDraftRepository()
      let studioSaveStore: StudioSaveStore | null = null
      let studioDraftReadonly = false
      let studioReadonlyBannerElement: HTMLElement | null = null

      /* C5 接线（task-11）：撤销 / 重做改走文档补丁历史栈历史条目是 DocumentPatch（跨楼层 add/remove/update/move 或 batch），选择、相机、切楼层不产生补丁因此不入栈；编辑前快照先挂在 pendingHistoryScene，直到markDocumentDirty（= 一次操作真正落地）才 diff 入栈，于是纯选择 / 切换工具不留条目。 */
      let studioHistoryStore: StudioHistoryStore | null = null
      let pendingHistoryScene: { floorId: string; scene: any } | null = null

      studioHistoryStore = new StudioHistoryStore({
        apply: (documentPatch) => applyDocumentPatch(appCtx.studioProject, documentPatch),
        canApply: canApplyHistoryPatch,
        onApplyFailure: (failedEntry) => showToast('撤销/重做未能应用：' + failedEntry.label, 'error'),
      })

      /** SPA teardown 前置：有未保存改动或正在保存时先等待一次保存（不阻塞渲染回收）。 */
      flushBeforeTeardownRef = flushStudioSaveBeforeTeardown

      const studioSceneSyncController = new StudioSceneSyncController({
        getRuntimeScene: () => appCtx.studioProject,
        isDirty: sceneSyncFlushIsDirty,
        flush: flushSceneSyncRuntime,
        // 全量重建由 stage adopt 流程负责（见 readSceneUpdate 注释），编辑器侧不重复实现：因此**不注入** `replaceScene`（缺省时控制器返回 reload-unavailable，而不是假装重建完成）。
        isEmbedded: () => isEmbeddedStage,
        isPageSuspended: () => !!appCtx.isPageSuspended,
      })

      /** 灯光派生刷新钩子：`ctx` / `trimRetainedFloors` 只存在于渲染循环作用域，由循环内注册。 */
      let refreshSceneSyncLightingDerived: (() => void) | null = null

      /** 轮询游标（服务端 `syncKey`）：仅用于让服务端在无变化时回 204，**不进入**保存文档 / 版本线（因此不写 `loadedDraft.syncKey`，避免把同步载荷当成保存基线）。 */
      let sceneSyncSinceKey: string | null = null
      class StudioApiError extends Error {
        /** HTTP 状态码，调用方按它分支（409 冲突 / 428 需要交互确认）。 */
        status: number
        /** 服务端返回的错误体，detail.code 用来细分失败原因。 */
        payload: any
        constructor(errorMessage: any, errorStatus: any, errorPayload: any) {
          super(errorMessage);
          this.status = errorStatus;
          this.payload = errorPayload;
        }
      }
      /** 退出保护：非重试性保存失败后锁定的版本；自动保存重试状态与退出请求状态。 */
      /** 自动保存节奏：最后一次修改后 3s 合并保存，首次修改后最多 15s 兜底。 */
      /** 等待进行中保存完成的解析器；等待交互结束再落盘的解析器（退出「保存并退出」用）。 */
      const saveWaiterResolvers = new Set<() => void>(),
        exitWaiterResolvers = new Set<() => void>()
      // 409 三出口：加载服务器版本（先导出本地副本）/ 覆盖服务器（显式 currentRevision PUT）/ 导出本地副本。用 document 委托而不是绑死 boot 时的 dialog 节点：Vue HMR / StudioDialogs 重挂后旧 HTMLDialogElement 会游离，直接 addEventListener 的按钮会失效，showModal 还会抛 InvalidStateError。
      const liveSaveConflictDialog = () => {
        const live = selectElement('#save-conflict-dialog')
        return live instanceof HTMLDialogElement && live.isConnected ? live : null
      }
      const closeSaveConflictDialog = () => {
        const dialog = liveSaveConflictDialog()
        if (dialog?.open) dialog.close()
      }
      // 首次挂载时补上导出按钮；之后 openSaveConflictDialog 会在重挂后再次补。
      prepareSaveConflictDialog(saveConflictDialogElement)
      const loadServerVersionFromConflict = async () => {
        const pendingConflictSnapshot = appCtx.pendingConflict
        if (!pendingConflictSnapshot) return
        window.clearTimeout(appCtx.autosaveTimeoutId);
        appCtx.autosaveTimeoutId = null;
        appCtx.pendingConflict = null;
        appCtx.blockedSaveRevision = -1;
        appCtx.firstLocalChangeAt = appCtx.lastLocalChangeAt = null;
        closeSaveConflictDialog();
        // 出口一硬约束：先导出本地副本，再载入服务器版本（本地改动绝不静默丢失）。
        downloadStudioLocalCopy(pendingConflictSnapshot.localScene)
        try {
          const latestConflictPayload = pendingConflictSnapshot.latest || (await fetchStudioApi('/studio3d'))
          await applyLoadedDraft(latestConflictPayload)
          showSaveState('已加载服务器版本', 'saved')
          showToast('已加载另一页面保存的户型，本地副本已导出。', 'success')
        } catch (loadFailure: any) {
          showSaveState('载入失败', 'error');
          showToast(loadFailure?.message || '服务器版本载入失败。', 'error');
        }
      }
      const overwriteServerFromConflict = async () => {
        if (!appCtx.pendingConflict) return
        window.clearTimeout(appCtx.autosaveTimeoutId);
        appCtx.autosaveTimeoutId = null;
        appCtx.pendingConflict = null;
        closeSaveConflictDialog();
        showSaveState('正在确认覆盖…', 'saving');
        // 出口二：显式带 currentRevision 覆盖；local === remote 也必须发一次（markWholeDocumentDirty）。
        studioDocumentStore.markWholeDocumentDirty()
        appCtx.localSaveRevision += 1
        await flushStudioSaveOnce('overwrite')
      }
      const onSaveConflictDialogClick = async (conflictClickEvent: MouseEvent) => {
        const clickTarget = conflictClickEvent.target instanceof Element ? conflictClickEvent.target : null
        const actionButton = clickTarget?.closest(
          '#save-conflict-load, #save-conflict-overwrite, #save-conflict-export',
        ) as HTMLElement | null
        if (!actionButton || !liveSaveConflictDialog()?.contains(actionButton)) return
        if (actionButton.id === 'save-conflict-export') downloadStudioLocalCopy()
        else if (actionButton.id === 'save-conflict-load') await loadServerVersionFromConflict()
        else await overwriteServerFromConflict()
      }
      document.addEventListener('click', onSaveConflictDialogClick)
      // 退出保护三态对话框：返回编辑器前的未保存拦截、等待保存完成后再退出、不保存直接退出。
      studioBackLinkElement.addEventListener('click', (studioBackLinkEvent: any) => {
        if (
          studioBackLinkEvent.button ||
          studioBackLinkEvent.ctrlKey ||
          studioBackLinkEvent.metaKey ||
          studioBackLinkEvent.shiftKey ||
          studioBackLinkEvent.altKey
        )
          return
        // 已保存：交给外壳路由同文档内切回总览（该链接是普通 <a>，不拦截就会整页跳转）。
        if (!hasUnsavedChanges()) {
          studioBackLinkEvent.preventDefault();
          navigateInShell(studioBackLinkElement.href);
          return
        }
        studioBackLinkEvent.preventDefault();
        window.clearTimeout(appCtx.autosaveTimeoutId);
        appCtx.autosaveTimeoutId = null;
        studioExitMessageElement.textContent = appCtx.isSaveInFlight
            ? '户型正在保存。可以等待保存完成后退出，或继续编辑。'
            : '户型还有未保存的修改。保存成功后再退出，或不保存本次待提交的修改。已保存的内容会保留。';
        refreshExitDialogButtons();
        if (!studioExitDialogElement.open) {
          studioExitDialogElement.showModal();
          (studioExitDialogElement.querySelector('[data-initial-focus]') as HTMLElement | null)?.focus();
        }
      })
      studioExitContinueButton.addEventListener('click', closeExitDialog)
      studioExitCloseButton.addEventListener('click', closeExitDialog)
      studioExitDialogElement.addEventListener('keydown', (studioExitKeyEvent: any) =>
        studioExitKeyEvent.stopPropagation(),
      )
      studioExitDialogElement.addEventListener('cancel', (studioExitCancelEvent: any) => {
        studioExitCancelEvent.preventDefault();
        closeExitDialog();
      })
      studioExitDiscardButton.addEventListener('click', () => {
        if (!appCtx.isSaveInFlight && !appCtx.isExitSaveInFlight) leaveStudio()
      })
      studioExitSaveButton.addEventListener('click', async () => {
        if (appCtx.isExitSaveInFlight) return
        const exitSaveRequestToken = ++appCtx.exitSaveRequestId
        ;appCtx.isExitSaveInFlight = true;
        refreshExitDialogButtons();
        studioExitMessageElement.textContent = '正在保存，成功后将返回编辑器。你也可以继续编辑。';
        try {
          saveExportPreset()
          // 退出必须真正 await 保存：save-store 会对在途 PUT 去重，requestExit 遇到可重试失败会立刻再试一次。
          const exitSaveResult = await flushStudioSaveOnce('exit')
          if (exitSaveRequestToken !== appCtx.exitSaveRequestId) return
          if (exitSaveResult.reason === 'conflict') {
            closeExitDialog();
            showToast('请先处理保存冲突，再返回编辑器。', 'error');
            return
          }
          if (exitSaveResult.ok) {
            if (hasUnsavedChanges()) {
              closeExitDialog();
              leaveStudio();
              return
            }
            leaveStudio()
            return
          }
          studioExitMessageElement.textContent =
            exitSaveResult.reason === 'retry-scheduled'
              ? '保存未确认，修改仍保留。请检查连接后重试，或继续编辑。'
              : navigator.onLine === false
                ? '当前网络不可用，修改还未保存。请恢复连接后重试，或继续编辑。'
                : '修改尚未全部保存，已留在当前页面。请重试保存，或继续编辑处理提示。'
        } catch (exitSaveFailure: any) {
          exitSaveRequestToken === appCtx.exitSaveRequestId &&
            (studioExitMessageElement.textContent = '保存未完成，已留在当前页面。请重试或继续编辑。');
          window.HomeOSLog?.error!(exitSaveFailure, {
              phase: 'studio-exit-save',
            })!;
        } finally {
          exitSaveRequestToken === appCtx.exitSaveRequestId &&
            ((appCtx.isExitSaveInFlight = false), refreshExitDialogButtons())
        }
      })
      /** 分组折叠状态：`{ [分组名]: true }` = 该组被折叠，跨会话保留。 */
      const INSPECTOR_GROUP_STORAGE_KEY = 'homeos3d.studio.inspector-groups'
      /** 架构选中项 → 「尺寸与开口」组的标题（同一组在不同选中类型下换个说法）。 */
      const INSPECTOR_GROUP_TITLE_BY_ARCHITECTURE_KIND = {
        wall: '墙体尺寸',
        window: '窗户尺寸',
        door: '门尺寸',
        railing: '栏杆尺寸',
      }
      appCtx.inspectorGroupCollapseState = readInspectorGroupCollapseState()

      /** 个人预设落在 localStorage：跨项目、跨会话复用，但**不进**户型文档（换台机器就没了）。 */
      const MATERIAL_STYLE_CUSTOM_STORAGE_KEY = 'homeos3d.studio.material-styles'
      /** 运行期 facade 转发的「放置装饰」入口（流程在 `ui/user-decoration-placement.ts`）。 */
      function placeUserDecoration(model: { assetId: string; name?: string }): void {
        placeUserDecorationAtViewCenter(model, {
          screenToPlan,
          viewCenter: () => ({ x: appCtx.planViewWidth / 2, y: appCtx.planViewHeight / 2 }),
          createSceneItem: (type, point, options) => createSceneItem(type, point, options),
          showToast,
        })
      }

      /** 当前主题下的视图 / 光照设置：默认值再叠 WARM_WOOD_STYLE（含 warmWood 标记）。 */
      const isRenderStatsTest = new URLSearchParams(window.location.search).has('render-stats-test'),
        isPerformanceDiagnostics = new URLSearchParams(window.location.search).get('performance-diagnostics') === '1',
        meshStatsByType = new Map(),
        maxFrameSampleCount = 240,
        publishIntervalMs = 750,
        maxPendingGpuQueries = 4,
        diagnosticsState = {
          hud: null as any,
          frameIntervals: [] as any[],
          cpuRenderTimes: [] as any[],
          gpuRenderTimes: [] as any[],
          lastMotionRenderAt: 0,
          floorSwitch: null as any,
          lastPublishAt: 0,
          motionActive: false,
          gpuContext: null as any,
          gpuExtension: null as any,
          gpuQueryActive: null as any,
          gpuQueriesPending: [] as any[],
          gpuStatus: '未初始化',
        }
      const lightTransitionMs = 150
      const minCameraNear = 0.02,
        maxCameraNear = 0.6,
        cameraNearFactor = 0.01
      const exportVisibilityByObject = new WeakMap()
      /** 盒子网格构件的外部状态（见 `scene/studio-box-mesh`）：两个缓存 + 主题视图设置。 */
      const studioBoxMeshDeps = () => ({ geometryCacheByKey, textureCacheByKey, backgroundSettings })
      /** 电视模型构件的外部状态（见 `items/model/television-model`）：嵌入舞台标记 + 渲染器（只读）+ 主题视图设置。 */
      const studioTelevisionDeps = () => ({ isEmbeddedStage, threeRenderer: appCtx.threeRenderer, backgroundSettings })
      /** 物品模型总装的外部句柄（见 `items/studio-item-model`）：13 个宿主兄弟构件（圆柱网格 / 灯具 / 铭牌 / 墙面材质 / 释放 / 合批 / 优化 …）+ 12 项只读状态（项目文档 / 当前楼层 / 诊断统计表 / 主题视图 / 类型集合）。 */
      /** 墙体构件族的外部状态（见 `scene/studio-walls`）。 */
      const studioWallsDeps = () => ({
        activeFloorId: appCtx.activeFloorId,
        addArchitectureMesh,
        addWindowFrames,
        backgroundSettings,
        cachedWallJoinExtensions,
        createSelectionRef,
        defaultWallRuntimeProfile,
        doorPartDisplayColor,
        doorPartMeshOptions,
        doorPartThemeColor,
        geometryCacheHandle,
        isEmbedStageMode,
        isEmbeddedStage,
        lampsLayerIndex,
        resolveDoorPartMaterials,
        sceneRootNode: appCtx.sceneRootNode,
        sceneStyle: appCtx.sceneStyle,
        studioState: appCtx.studioState,
        floorRegions: getActiveFloor()?.floorRegions || [],
        wallOpacityValue: appCtx.wallOpacityValue,
      })

      const studioItemModelDeps = () => ({
        addCylinderMesh,
        applyAccentEmissive,
        createSelectionRef,
        createPlanLabel,
        addLightModel,
        addRugMeshes,
        addStripLightPreview,
        disposeObjectTree,
        mergeMeshesByType,
        createWallSideMaterial,
        createWallTopMaterial,
        applyItemOptimization,
        getPixelsPerMeter,
        cachedWallPolygons,
        backgroundSettings,
        studioState: appCtx.studioState,
        studioTelevisionDeps,
        activeFloorId: appCtx.activeFloorId,
        isEmbeddedStage,
        isPerformanceDiagnostics,
        lampsLayerIndex,
        meshStatsByType,
        nextTenItemTypeSet,
        optimizationItemTypeSet,
        applianceOptimizationTypeSet,
      })
      /** 平面图物品绘制的外部句柄（见 `plan/item-drawing`）：平面画布与坐标换算（`planCanvasRenderer` / `planView` / `planToScreen` / `getPixelsPerMeter`）+ 宿主从`createPlanDrawingTools` 解构出的三个画笔别名 + 灯具判据 / 铭牌配色 / 门部件材质通道。 */
      const studioPlanItemDrawingDeps = () => ({
        planCanvasRenderer,
        planView: appCtx.planView,
        planPainter,
        drawGuideSegment,
        drawPointMarker,
        drawLabelText,
        planToScreen,
        getPixelsPerMeter,
        createSelectionRef,
        wallWindowSpan,
        isLampEnabled,
        planLabelAccentColor,
        resolveDoorPartMaterials,
        doorPartDisplayColor,
        backgroundSettings,
        heightBoundsOf: (itemId: string) => exactHeightBoundsOf(studioRuntime, itemId),
      })
      /** 导出图层清单渲染的外部状态（见 `ui/studio-export-layers`）：容器元素 + 三个取数助手。 */
      const studioExportLayerDeps = () => ({
        exportGroupFilesElement,
        getOrderedFloorList,
        listScreenRows,
        listChargingRows,
        listLightGroupRows,
      })
      /** 引导序列的外部状态（见 `boot/studio-boot`）：入口判定 / 取数 / 渲染器与舞台挂载 / 状态提示 / 嵌入契约。 */
      const studioBootDeps = () => ({
        signal: bootAbortController.signal,
        isStudioEntry,
        isEmbeddedStage,
        isAutoDiagramEmbed,
        autoDiagramComponentId,
        projectNameElement,
        stageLoadTiming,
        showSaveState,
        showToast,
        fetchStudioApi: (apiPath: any, options: any, response: any) => {
          const pendingDraftFetch = fetchStudioApi(apiPath, options, response)
          const requestedMethod = options && options.method ? options.method : 'GET'
          if (!isEmbeddedStage && requestedMethod === 'GET' && (!apiPath || String(apiPath).startsWith('/studio3d'))) {
            // 初载 GET 抛错：进入 blocked-readonly（横幅 + 重试 + 导出本地副本），不再谎报可保存。
            pendingDraftFetch.catch((draftLoadError: any) => notifyStudioDraftLoadFailure(draftLoadError))
          }
          return pendingDraftFetch
        },
        createStudioRenderer,
        resizePlanStage,
        applyLoadedDraft,
        runStudioRenderLoop,
        openExportPanel,
        normalizeDocument: (rawDocument: any) => normalizeStudioDocument(rawDocument, studioDocumentDeps()),
      })
      /** 静态合批句柄（同族转发见 `items/batch/static-item-meshes`）：`appCtx` 按引用传（本族只读它的`threeRenderer`），其余三项是宿主闭包里的常量与判定句柄。工厂每次调用现取，快照不外溢。 */
      const studioStaticItemMeshesDeps = (): StudioStaticItemMeshesDeps => ({
        appCtx,
        isEmbeddedStage,
        instanceTestTypeSet,
        createSelectionRef,
      })
      document.addEventListener('visibilitychange', () => {
        !document.hidden && appCtx.isEnvironmentLoading && scheduleLightPrecompile()
      });
      window.addEventListener(
          'pagehide',
          () => {
            ;(appCtx.isPageHidden = true), window.clearTimeout(appCtx.precompileDebounceId)
          },
          {
            once: true,
          },
        );
      // 预览变换缓存仅在交互式平面预览热路径使用：先异步拉取模块，就绪前不缓存基线（消费方自动回退全量重建，语义安全）。
      let previewTransformCacheImpl: any = null
      const previewTransformCache = {
        capture(...args: any[]) {
          return previewTransformCacheImpl ? previewTransformCacheImpl.capture(...args) : false
        },
        planReplacements(...args: any[]) {
          return previewTransformCacheImpl ? previewTransformCacheImpl.planReplacements(...args) : null
        },
        commitReplacements(...args: any[]) {
          return previewTransformCacheImpl ? previewTransformCacheImpl.commitReplacements(...args) : false
        },
        clear(...args: any[]) {
          previewTransformCacheImpl?.clear(...args)
        },
      }
      void import('../render/preview-transforms').then(({ createPreviewTransformCache }) => {
        previewTransformCacheImpl ||= createPreviewTransformCache()
      })
      toolButtons.forEach((toolClickButton) =>
        toolClickButton.addEventListener('click', () => selectStudioTool(toolClickButton.dataset.tool)),
      );
      addFloorButton.addEventListener('click', () => {
          addNewFloor()
        });
      alignFloorButton.addEventListener('click', startFloorAlign);
      previewFloorGapInput.addEventListener('change', updatePreviewFloorGap);
      previewFloorUniformInput.addEventListener('change', updateUniformOverviewStack);
      exportFloorGapInput.addEventListener('change', updateExportFloorGap);
      for (const drawingToolSection of drawingToolSections) {
        const drawingToolToggle = drawingToolSection.querySelector('.drawing-tool-toggle')
        if (!drawingToolToggle) continue
        drawingToolToggle.addEventListener('click', (drawingToolToggleClickEvent) => {
          drawingToolToggleClickEvent.stopPropagation();
          closeDrawingToolGroups(drawingToolSection);
          setDrawingToolGroupOpen(drawingToolSection, !drawingToolSection.classList.contains('open'));
        })
      }
      for (const previewFloorButton of previewFloorControls)
        previewFloorButton.addEventListener('click', () => setPreviewFloor(previewFloorButton.dataset.previewFloor))
      importPlanButton.addEventListener('click', () => planFileInput.click());
      selectElement('#background-import-copy').addEventListener('click', async () => {
          const backgroundImportDetailsField = selectElement('#background-import-details')
          try {
            await copyTextToClipboard(backgroundImportDetailsField.value)
            showToast('诊断信息已复制。')
          } catch {
            ;(backgroundImportDetailsField.closest('details').open = true),
              backgroundImportDetailsField.focus(),
              backgroundImportDetailsField.select(),
              showToast('请长按或按 Ctrl/Cmd+C 复制选中的诊断信息。', 'warning')
          }
        });
      planFileInput.addEventListener('change', async () => {
          await importBackgroundFile(planFileInput.files?.[0]), (planFileInput.value = '')
        });
      toggleBackgroundButton.addEventListener('click', () => {
          appCtx.studioState.background &&
            (deselectAll(),
            (appCtx.studioState.settings.backgroundVisible = !appCtx.studioState.settings.backgroundVisible),
            refreshBackground(),
            refreshStudioView(),
            markDocumentDirty())
        });
      removePlanButton.addEventListener('click', () => {
          appCtx.studioState.background &&
            (deselectAll(),
            (appCtx.studioState.background = null),
            (appCtx.backgroundImageSource = null),
            refreshScopeItems(),
            resetView(),
            markDocumentDirty(),
            showToast('底图引用已移除，现在可以在编辑器中删除这张图片。', 'success'))
        });
      for (const [wallOpacityInput, wallOpacitySetting] of [
        [globalWallHeightInput, commitWallHeight],
        [globalWallThicknessInput, commitWallThickness],
        [globalWallOpacityInput, commitWallOpacity],
      ])
        {
          wallOpacityInput.addEventListener('input', wallOpacitySetting);
          wallOpacityInput.addEventListener('change', () => {
            wallOpacitySetting(), scheduleWallApply()
          });
          wallOpacityInput.addEventListener('blur', () => scheduleWallApply(0));
        }
      toggleFloorEdgeButton.addEventListener('click', () => {
        deselectAll();
        appCtx.studioState.settings.floorEdgeVisible = appCtx.studioState.settings.floorEdgeVisible === false;
        refreshScopeItems();
        markDocumentDirty();
      })
      /* 地面分区检查器的交互。 */
      bindFloorRegionInspector({
        activeFloorId: appCtx.activeFloorId,
        floors: (appCtx.studioProject?.floors || []) as any,
        sceneStyle: () => String(appCtx.sceneStyle || 'default'),
        createId: generateId,
        pushUndoEntry,
        markDocumentDirty,
        notify: showToast,
        refresh: () => refreshSceneRender(),
      })
      // 分组标题在标记里是普通 div：这里补上按钮语义，点标题或按 Enter / 空格都能展开整组。展开态默认全收起（`data-asset-expanded="false"`），且一次只展开一个分组。
      for (const assetCategoryClickButton of assetCategoryButtons)
        assetCategoryClickButton.addEventListener('click', () =>
          setAssetCategory(assetCategoryClickButton.dataset.assetCategory),
        )
      assetSearchInput?.addEventListener('input', filterAssetList);
      assetSearchInput?.addEventListener('search', filterAssetList);
      setAssetCategory('home');
      addLightGroupButton.addEventListener('click', () => {
          deselectAll()
          const assetCategoryClickButtonLightGroupNameSet = new Set(
            appCtx.studioState.lightGroups.map(
              (lightGroupNameSetExistingLightGroup) => lightGroupNameSetExistingLightGroup.name,
            ),
          )
          let nextLightGroupIndex = appCtx.studioState.lightGroups.length + 1
          for (; assetCategoryClickButtonLightGroupNameSet.has('灯组 ' + nextLightGroupIndex); )
            nextLightGroupIndex += 1
          const nextLightGroupIndexNewLightGroupRecord = {
            id: generateId('light-group'),
            name: '灯组 ' + nextLightGroupIndex,
            enabled: true,
            areaId: null as any,
          }
          appCtx.studioState.lightGroups.push(nextLightGroupIndexNewLightGroupRecord),
            (appCtx.activeLightGroupId = nextLightGroupIndexNewLightGroupRecord.id),
            syncLightGroupList(),
            refreshStudioUi(),
            markDocumentDirty()
        });
      lightGroupsOffButton.addEventListener('click', () => setAllLightGroupsEnabled(false));
      for (const lightGroupActionButton of lightGroupActionMenuElement.querySelectorAll('[data-light-group-action]'))
        lightGroupActionButton.addEventListener('click', () => {
          const selectedLightGroup = appCtx.studioState.lightGroups.find(
              (targetLightGroup) => targetLightGroup.id === appCtx.pendingLightGroupId,
            ),
            lightGroupAction = lightGroupActionButton.dataset.lightGroupAction
          hideLightGroupActionMenu();
          selectedLightGroup &&
              (lightGroupAction === 'area'
                ? openLightGroupAreaDialog(selectedLightGroup)
                : lightGroupAction === 'rename'
                  ? ((appCtx.renamingLightGroupId = selectedLightGroup.id),
                    (lightGroupRenameInputElement.value = selectedLightGroup.name),
                    lightGroupRenameDialogElement.showModal(),
                    requestAnimationFrame(() => lightGroupRenameInputElement.select()))
                  : lightGroupAction === 'duplicate'
                    ? duplicateLightGroup(selectedLightGroup)
                    : lightGroupAction === 'delete' && deleteLightGroup(selectedLightGroup));
        })

      lightGroupListElement.addEventListener(
        'click',
        (listClickEvent: any) => {
          Date.now() - appCtx.listDragEndedAt < LIST_DRAG_CLICK_SUPPRESS_MS &&
            (listClickEvent.stopPropagation(), listClickEvent.preventDefault())
        },
        true,
      )
      lightGroupAreaFormElement.addEventListener('submit', (lightGroupAreaSubmitEvent: any) => {
        lightGroupAreaSubmitEvent.preventDefault()

        const assignTargetGroup = (appCtx.studioState.lightGroups || []).find(
          (groupLookupEntry) => groupLookupEntry.id === appCtx.areaAssignGroupId,
        )
        if (assignTargetGroup) {
          const nextAreaId = lightGroupAreaSelectElement.value || null
          if (nextAreaId === null || isKnownLightAreaId(nextAreaId))
            (assignTargetGroup.areaId || null) !== nextAreaId &&
              (deselectAll(),
              (assignTargetGroup.areaId = nextAreaId),
              nextAreaId && appCtx.expandedAreaIds.add(nextAreaId),
              syncLightGroupList(),
              markDocumentDirty())
        }
        closeLightGroupAreaDialog()
      })
      selectElement('#light-group-area-close').addEventListener('click', closeLightGroupAreaDialog)
      selectElement('#light-group-area-cancel').addEventListener('click', closeLightGroupAreaDialog)
      lightGroupAreaDialogElement.addEventListener('cancel', () => {
        appCtx.areaAssignGroupId = ''
      })
      for (const floorActionButton of floorActionMenuElement.querySelectorAll('[data-floor-action]'))
        floorActionButton.addEventListener('click', () => {
          const floorActionButtonSelectedFloor = appCtx.studioProject.floors.find(
              (selectedFloorTargetFloor: any) => selectedFloorTargetFloor.id === appCtx.pendingFloorMenuId,
            ),
            floorAction = floorActionButton.dataset.floorAction
          hideFloorActionMenu();
          floorActionButtonSelectedFloor &&
              (
                {
                  duplicate: () => copyFloor(floorActionButtonSelectedFloor),
                  rename: () => openFloorRenameDialog(floorActionButtonSelectedFloor),
                  delete: () => floorActionHandler(floorActionButtonSelectedFloor),
                } as Record<string, () => unknown>
              )[floorAction || '']?.();
        })
      document.addEventListener('pointerdown', (documentPointerDownEvent) => {
        !lightGroupActionMenuElement.hidden &&
          !lightGroupActionMenuElement.contains(documentPointerDownEvent.target) &&
          hideLightGroupActionMenu();
        !floorActionMenuElement.hidden &&
            !floorActionMenuElement.contains(documentPointerDownEvent.target) &&
            hideFloorActionMenu();
        !snapSettingsPanel.hidden &&
            !(documentPointerDownEvent.target as Element).closest('.snap-control') &&
            setSnapSettingsOpen(false);
        !(documentPointerDownEvent.target as Element).closest('.drawing-tool-section') && closeDrawingToolGroups();
      })
      selectElement('#floor-rename-close').addEventListener('click', closeOpenPopovers);
      selectElement('#floor-rename-cancel').addEventListener('click', closeOpenPopovers);
      floorRenameDialogElement.addEventListener('cancel', () => {
          appCtx.pendingFloorMenuId = ''
        });
      floorRenameFormElement.addEventListener('submit', (floorRenameSubmitEvent: any) => {
          floorRenameSubmitEvent.preventDefault()
          const renamedFloor = appCtx.studioProject.floors.find(
            (renameFloorTarget: any) => renameFloorTarget.id === appCtx.pendingFloorMenuId,
          )
          if (!renamedFloor) {
            closeOpenPopovers()
            return
          }
          const floorRenamePayload = uniqueFloorName(
            normalizeLabelText(floorRenameInputElement.value, renamedFloor.name, 24),
            renamedFloor.id,
          )
          floorRenamePayload !== renamedFloor.name &&
            ((renamedFloor.name = floorRenamePayload),
            syncGlobalControls(),
            renderExportLayers(),
            markDocumentDirty(),
            showToast('已重命名为“' + floorRenamePayload + '”。', 'success')),
            closeOpenPopovers()
        });
      selectElement('#light-group-rename-close').addEventListener('click', applyLightGroupRename);
      selectElement('#light-group-rename-cancel').addEventListener('click', applyLightGroupRename);
      lightGroupRenameDialogElement.addEventListener('cancel', () => {
          appCtx.renamingLightGroupId = ''
        });
      lightGroupRenameFormElement.addEventListener('submit', (lightGroupCreateSubmitEvent: any) => {
          lightGroupCreateSubmitEvent.preventDefault()
          const createdLightGroup = appCtx.studioState.lightGroups.find(
            (createLightGroupTarget) => createLightGroupTarget.id === appCtx.renamingLightGroupId,
          )
          if (!createdLightGroup) {
            applyLightGroupRename()
            return
          }
          const normalizedLightGroupName = normalizeLabelText(
            lightGroupRenameInputElement.value,
            createdLightGroup.name,
            24,
          )
          normalizedLightGroupName !== createdLightGroup.name &&
            (deselectAll(),
            (createdLightGroup.name = normalizedLightGroupName),
            refreshScopeItems('none'),
            markDocumentDirty()),
            applyLightGroupRename()
        });
      for (const lightTargetToggleRow of applyLightPropertyControls)
        lightTargetToggleRow.addEventListener('click', () => {
          const lightTargetPlacedElement = getSelectedObject(),
            applyLightProperty = lightTargetToggleRow.dataset.applyLightProperty,
            lightPropertyBinding = (lightPropertyFields as any)[applyLightProperty!]
          if (
            !lightTargetPlacedElement ||
            appCtx.selectedItem?.kind !== 'item' ||
            !lampItemTypeSet.has(lightTargetPlacedElement.type) ||
            !lightPropertyBinding
          )
            return
          const normalizedLightValue = normalizeLightPropertyValue(
            applyLightProperty,
            selectElement(lightPropertyBinding.input).value,
            lightTargetPlacedElement.type,
          )
          ;appCtx.pendingLightPropertyApply = {
            property: applyLightProperty,
            label: lightPropertyBinding.label,
            value: normalizedLightValue,
          };
          lightPropertyApplyTitleElement.textContent = '应用' + lightPropertyBinding.label;
          lightPropertyApplyValueElement.textContent = formatLightPropertyValue(applyLightProperty, normalizedLightValue);
          buildLightGroupList(applyLightProperty);
          lightPropertyApplyDialogElement.showModal();
          requestAnimationFrame(() => lightPropertyToggleAllButton.focus());
        })
      lightPropertyToggleAllButton.addEventListener('click', () => {
        const allTargetInputs = collectLightTargetInputs(),
          shouldCheckAllTargets = !allTargetInputs.length || !allTargetInputs.every((partialToggleInput: any) => partialToggleInput.checked)
        for (const synchronizedToggleInput of allTargetInputs) synchronizedToggleInput.checked = shouldCheckAllTargets
        syncLightTargetGroups()
      });
      lightPropertyTargetListElement.addEventListener('click', (lightTargetClickEvent: any) => {
          const closest = lightTargetClickEvent.target.closest('[data-light-target-group-toggle]')
          if (!closest) return
          const closestLightTargetRow = closest.closest('[data-light-target-group-id]'),
            groupTargetInputs = collectLightTargetInputs(closestLightTargetRow),
            isAllTargetsChecked = !groupTargetInputs.every((allTargetsInput: any) => allTargetsInput.checked)
          for (const bulkToggleInput of groupTargetInputs) bulkToggleInput.checked = isAllTargetsChecked
          syncLightTargetGroups()
        });
      lightPropertyTargetListElement.addEventListener('change', syncLightTargetGroups);
      selectElement('#light-property-apply-close').addEventListener('click', createLightGroup);
      selectElement('#light-property-apply-cancel').addEventListener('click', createLightGroup);
      lightPropertyApplyDialogElement.addEventListener('cancel', () => {
          appCtx.pendingLightPropertyApply = null
        });
      lightPropertyApplyFormElement.addEventListener('submit', (lightTargetSubmitEvent: any) => {
          if ((lightTargetSubmitEvent.preventDefault(), !appCtx.pendingLightPropertyApply)) {
            createLightGroup()
            return
          }
          const { property: propertyKey, label: propertyLabel, value: propertyValue } = appCtx.pendingLightPropertyApply,
            lightTargetItemIdSet = new Set(
              collectLightTargetInputs()
                .filter((checkedTargetInput: any) => checkedTargetInput.checked)
                .map((targetItemInput: any) => targetItemInput.dataset.lightTargetItemId),
            ),
            lightTargetItems = appCtx.studioState.items.filter(
              (lightTargetItem) =>
                lampItemTypeSet.has(lightTargetItem.type) && lightTargetItemIdSet.has(lightTargetItem.id),
            )
          if (!lightTargetItems.length) {
            showToast('请至少选择一盏灯。', 'error')
            return
          }
          const lightTargetChanges = lightTargetItems
            .map((lightTargetChangeItem) => ({
              item: lightTargetChangeItem,
              value: normalizeLightPropertyValue(propertyKey, propertyValue, lightTargetChangeItem.type),
            }))
            .filter(
              (lightTargetChange) =>
                Math.abs(finite(lightTargetChange.item[propertyKey]) - lightTargetChange.value) > 0.000001,
            )
          if (lightTargetChanges.length) {
            deselectAll()
            for (const appliedLightTargetChange of lightTargetChanges)
              appliedLightTargetChange.item[propertyKey] = appliedLightTargetChange.value
            refreshScopeItems('lights'), markDocumentDirty()
          }
          createLightGroup(), showToast('已将' + propertyLabel + '应用到 ' + lightTargetItems.length + ' 盏灯。', 'success')
        });
      selectElement('#courtyard-gate-style').addEventListener('change', () => {
          const gatePlacedElement = getSelectedObject(),
            courtyardGateStyle = selectElement('#courtyard-gate-style').value
          !isCourtyardGate(gatePlacedElement) ||
            !isCourtyardGate({
              type: courtyardGateStyle,
            }) ||
            (deselectAll(),
            (gatePlacedElement.type = courtyardGateStyle),
            (gardenGateItemType = courtyardGateStyle),
            refreshScopeItems(resolvePreviewScope(gatePlacedElement)),
            markDocumentDirty())
        });
      for (const assetToolbarDragButton of itemTypeButtons)
        {
          assetToolbarDragButton.addEventListener('dragstart', (assetDragStartEvent) => {
          ;(assetDragStartEvent.dataTransfer!.effectAllowed = 'copy'),
            assetDragStartEvent.dataTransfer!.setData(
              'application/x-homeos-item',
              assetToolbarDragButton.dataset.itemType!,
            )
        });
          assetToolbarDragButton.addEventListener('click', () => {
            if (
              isCourtyardGate({
                type: assetToolbarDragButton.dataset.itemType,
              })
            ) {
              ;(gardenGateItemType = assetToolbarDragButton.dataset.itemType!), selectStudioTool('courtyard-gate')
              return
            }
            const planCenter = screenToPlan({
              x: appCtx.planViewWidth / 2,
              y: appCtx.planViewHeight / 2,
            })
            createSceneItem(assetToolbarDragButton.dataset.itemType, planCenter)
          });
        }
      bindModelDragDrop({
        appCtx,
        applyCameraSnapshot,
        applyPlacementChange,
        axisLockedDistance,
        buildingFootprints,
        captureUndoSnapshot,
        cachedWallPolygons,
        courtyardPlanColor,
        createCourtyardDrawingEditor,
        createSceneItem,
        createSelectionRef,
        cursorPositionElement,
        deselectAll,
        ensureCalibrationReady,
        eventToLocalPoint,
        exportDialogElement,
        exportOverwriteDialogElement,
        exportSaveViewButton,
        fixedCameraViewButton,
        fixedOverviewViewButton,
        generateId,
        getDefaultSelectionScope,
        getPixelsPerMeter,
        getSelectedObject,
        handleCanvasWheel,
        handleInteractionEnded,
        handlePointerDown,
        handlePointerMove,
        handlePointerRelease,
        isSnapEnabled,
        itemTypeCatalog,
        markDocumentDirty,
        openExportPanel,
        planCanvasElement,
        planStageElement,
        planToScreen,
        refreshScopeItems,
        refreshStudioView,
        resetView,
        resolveOverwriteChoice,
        restorePreviewAfterExport,
        rotatePlanView,
        saveCameraView,
        saveCameraViewButton,
        saveOverviewViewButton,
        screenToPlan,
        selectElement,
        selectSceneObject,
        selectStudioTool,
        selectionInspectorElement,
        showToast,
        snapIndicatorElement,
        updateCameraView,
        zoomByScale,
        get planPainter() {
          return planPainter
        },
        set planPainter(nextPlanPainter) {
          planPainter = nextPlanPainter
        },
      })
      const closeExportCompleteDialog = () => {
        exportCompleteDialogElement.open && exportCompleteDialogElement.close()
      }
      bindExportDialogWiring({
        appCtx,
        closeExportCompleteDialog,
        closePresetRenameDialog,
        exportDialogElement,
        exportFloorSelectElement,
        exportHeightInput,
        exportLockRatioInput,
        exportPackageButton,
        exportPresetAddButton,
        exportPresetDeleteButton,
        exportPresetRenameButton,
        exportPresetRenameDialogElement,
        exportPresetRenameFormElement,
        exportPresetRenameInputElement,
        exportPresetSlotsElement,
        exportWidthInput,
        formatPresetLabel,
        generateExportBundle,
        handleCanvasSizeInput,
        makeUniquePresetName,
        markDocumentDirty,
        normalizeActiveExportPresetSlot,
        normalizeExportPresetSlots,
        openExportDialog,
        openPresetDeleteDialog,
        openPresetRenameDialog,
        refreshCanvasSizeUi,
        renderExportPresetSlots,
        saveAsNewPreset,
        selectElement,
        selectExportPresetSlot,
        selectPreviewFloor,
        showToast,
        stateViewportAspectGetCanvasSize,
        syncExportControls,
      })
      bindAutoDiagramMessages({
        DEFAULT_BASE_LIGHTING,
        appCtx,
        applyBaseLighting,
        applyCameraFocalLength,
        applyCameraState,
        // 外观（材质主题）落地：预览 iframe 收到主题消息时走同一条重建链路。
        applyEditorMaterialTheme,
        applyMaterialThemeRuntime: studioRuntime,
        autoDiagramComponentId,
        baseLightControlsElement,
        cameraSettings,
        clamp,
        confirmLightingDialog,
        exportDialogElement,
        exportFolderNameInput,
        exportHeightInput,
        exportLockRatioInput,
        exportWidthInput,
        fetchStudioApi,
        finite,
        generateExportBundle,
        getActiveFloor,
        getCameraFocalLength,
        getCameraTopRotation,
        isAutoDiagramEmbed,
        showToast,
        studioDocumentStore,
        getCameraMode,
        getCameraView,
        getPreviewFloorMode,
        captureOverviewCamera,
        openLightingDialog,
        postBridgeFloors,
        postBridgeState,
        refreshCanvasSizeUi,
        refreshSceneRender,
        saveBaseLightingEdit,
        selectPreviewFloor,
        setCameraMode,
        setCameraView,
      })
      const studioChrome = bindStudioChrome(studioRuntime) // 3D 视口编辑 / 预览风格 / 工作区主视图
      for (const previewSyncMenuRow of previewSyncControls)
        previewSyncMenuRow.addEventListener('click', () => {
          const isPreviewSyncEnabled = previewSyncMenuRow.dataset.previewSync !== 'manual'
          isPreviewSyncEnabled !== getPreviewSyncMode() &&
            (deselectAll(),
            (appCtx.studioState.settings.livePreviewEnabled = isPreviewSyncEnabled),
            markDocumentDirty(),
            refreshPreviewSync(),
            isPreviewSyncEnabled
              ? requestSceneRebuild({
                  force: true,
                })
              : discardLightingEdit())
        })
      refreshPreviewButton.addEventListener('click', () =>
        requestSceneRebuild({
          force: true,
        }),
      );
      refreshLightPreviewButton?.addEventListener('click', discardLightingEdit);
      detailsResizerElement.addEventListener('pointerdown', (panelPointerDownEvent: any) => {
          panelPointerDownEvent.button === 0 &&
            ((appCtx.dragStart = {
              pointerId: panelPointerDownEvent.pointerId,
              startX: panelPointerDownEvent.clientX,
              startY: panelPointerDownEvent.clientY,
              startPreviewRatio: appCtx.studioState.settings.previewPanelRatio,
              startWidthRatio: appCtx.studioState.settings.detailsPanelWidthRatio,
            }),
            detailsPanelElement.classList.add('resizing'),
            studioShellElement.classList.add('resizing'),
            (detailsResizerElement.dataset.resizeAxis = 'pending'),
            detailsResizerElement.setPointerCapture(panelPointerDownEvent.pointerId))
        });
      detailsResizerElement.addEventListener('pointermove', (panelPointerMoveEvent: any) => {
          if (appCtx.dragStart?.pointerId === panelPointerMoveEvent.pointerId) {
            if ((panelPointerMoveEvent.buttons & 1) === 0) {
              finishPanelResize(panelPointerMoveEvent)
              return
            }
            applySnapTolerance(panelPointerMoveEvent)
          }
        });
      const finishPanelResize = (panelPointerUpEvent: any = null, shouldPersistPanelSize = true) => {
        if (
          !appCtx.dragStart ||
          (panelPointerUpEvent?.pointerId !== undefined && appCtx.dragStart.pointerId !== panelPointerUpEvent.pointerId)
        )
          return
        const dragSnapshot = appCtx.dragStart
        appCtx.dragStart = null
        const didPanelSizeChange =
          Math.abs(appCtx.studioState.settings.previewPanelRatio - dragSnapshot.startPreviewRatio) > 0.0001 ||
          Math.abs(appCtx.studioState.settings.detailsPanelWidthRatio - dragSnapshot.startWidthRatio) > 0.0001
        if (
          (detailsPanelElement.classList.remove('resizing'),
          studioShellElement.classList.remove('resizing'),
          delete detailsResizerElement.dataset.resizeAxis,
          shouldPersistPanelSize)
        )
          try {
            detailsResizerElement.hasPointerCapture(dragSnapshot.pointerId) &&
              detailsResizerElement.releasePointerCapture(dragSnapshot.pointerId)
          } catch {
            /* 指针捕获：指针已失效（pointercancel / 元素已卸载）时规范要求抛错，忽略即可 */
          }
        didPanelSizeChange && markDocumentDirty()
      }
      detailsResizerElement.addEventListener('pointerup', finishPanelResize);
      detailsResizerElement.addEventListener('pointercancel', finishPanelResize);
      detailsResizerElement.addEventListener('lostpointercapture', (panelLostCaptureEvent: any) =>
          finishPanelResize(panelLostCaptureEvent, false),
        );
      window.addEventListener('pointerup', finishPanelResize, true);
      window.addEventListener('pointercancel', finishPanelResize, true);
      window.addEventListener('blur', () => finishPanelResize());
      detailsResizerElement.addEventListener('keydown', (panelKeyDownEvent: any) => {
          const panelVerticalDelta =
              panelKeyDownEvent.key === 'ArrowUp' ? -0.03 : panelKeyDownEvent.key === 'ArrowDown' ? 0.03 : 0,
            panelHorizontalDelta =
              panelKeyDownEvent.key === 'ArrowLeft' ? 0.03 : panelKeyDownEvent.key === 'ArrowRight' ? -0.03 : 0
          if (!panelVerticalDelta && !panelHorizontalDelta) return
          panelKeyDownEvent.preventDefault()
          const ratioLimits = getPanelRatioLimits()
          ;(appCtx.studioState.settings.previewPanelRatio = clamp(
            appCtx.studioState.settings.previewPanelRatio + panelVerticalDelta,
            ratioLimits.minimumHeightRatio,
            ratioLimits.maximumHeightRatio,
          )),
            (appCtx.studioState.settings.detailsPanelWidthRatio = clamp(
              appCtx.studioState.settings.detailsPanelWidthRatio + panelHorizontalDelta,
              ratioLimits.minimumWidthRatio,
              ratioLimits.maximumWidthRatio,
            )),
            applyPanelRatios(),
            applyDetailsRatio(),
            cachePanelRatios(),
            markDocumentDirty()
        });
      // 焦段可用性（面板本身由 `bindStudioChrome` 安装）。
      syncCameraFocalAvailability(getCameraMode())
      for (const cameraModeOptionRow of cameraModeControls)
        cameraModeOptionRow.addEventListener('click', () => {
          const cameraProjectionMode =
            cameraModeOptionRow.dataset.cameraMode === 'perspective' ? 'perspective' : 'orthographic'
          cameraProjectionMode !== getCameraMode() &&
            // cameraMode 由 `setCameraMode` 写（唯一真源），这里不再预赋值。
            (appCtx.pendingRuntimeSettings || deselectAll(),
            setCameraMode(cameraProjectionMode),
            // 投影切到正交时焦段无效，输入框必须一起置灰（否则用户改了没反应）。
            syncCameraFocalAvailability(cameraProjectionMode),
            appCtx.pendingRuntimeSettings
              ? (exportStatusElement.textContent =
                  cameraProjectionMode === 'perspective' ? '已切换为透视构图' : '已切换为正交构图')
              : markDocumentDirty())
        })
      for (const cameraViewOptionRow of cameraViewControls)
        cameraViewOptionRow.addEventListener('click', () => {
          const cameraViewDirection = cameraViewOptionRow.dataset.cameraView === 'top' ? 'top' : 'free'
          cameraViewDirection !== getCameraView() &&
            (appCtx.pendingRuntimeSettings || deselectAll(),
            (cameraSettings().cameraView = cameraViewDirection),
            setCameraView(cameraViewDirection),
            appCtx.pendingRuntimeSettings
              ? (exportStatusElement.textContent =
                  cameraViewDirection === 'top' ? '已切换为顶视构图' : '已切换为自由构图')
              : markDocumentDirty())
        })
      for (const cameraPresetButton of cameraRotateTopControls)
        cameraPresetButton.addEventListener('click', () => {
          getCameraView() === 'top' &&
            (appCtx.pendingRuntimeSettings || deselectAll(),
            (cameraSettings().cameraTopRotation = (getCameraTopRotation() + 90) % 360),
            setCameraView('top', {
              force: true,
            }),
            appCtx.pendingRuntimeSettings
              ? (exportStatusElement.textContent = '顶视已旋转 ' + getCameraTopRotation() + '°')
              : markDocumentDirty())
        })
      for (const cameraPresetButtonFocalLengthInput of cameraFocalLengthControls)
        cameraPresetButtonFocalLengthInput.addEventListener('change', () => {
          const clampedFocalLength = clampCameraFocalLength(
            finite(cameraPresetButtonFocalLengthInput.value, getCameraFocalLength()),
          )
          for (const focalLengthInputField of cameraFocalLengthControls)
            focalLengthInputField.value = String(Math.round(clampedFocalLength))
          Math.abs(clampedFocalLength - getCameraFocalLength()) < 1e-8 ||
            (appCtx.pendingRuntimeSettings || deselectAll(),
            (cameraSettings().cameraFocalLength = clampedFocalLength),
            applyCameraFocalLength(),
            appCtx.pendingRuntimeSettings
              ? (exportStatusElement.textContent = '焦段已设为 ' + Math.round(clampedFocalLength) + ' mm')
              : markDocumentDirty())
        })
      for (const resetCameraButton of baseLightControlInputs)
        {
          resetCameraButton.addEventListener('input', () => updateBaseLightingFromInput(resetCameraButton));
          resetCameraButton.addEventListener('change', () => {
            updateBaseLightingFromInput(resetCameraButton), syncBaseLightingControls()
          });
        }
      /* 「进阶设置」是**开关**：面板开着再点一次要关掉。这个面板盖在 3D 画布上、又不是 `<dialog>`（没有 Esc / 遮罩点击可退），所以这颗按钮是唯一的开关，必须能关。 */
      for (const baseLightingToggleButton of openBaseLightingButtons)
        baseLightingToggleButton.addEventListener('click', toggleBaseLightingPanel)
      // 首帧把开合态写进 aria（面板初始是 `hidden`）。
      syncBaseLightingToggleState()
      closeBaseLightingButton?.addEventListener('click', openLightingDialog);
      saveBaseLightingButton?.addEventListener('click', confirmLightingDialog);
      resetBaseLightingButton?.addEventListener('click', () => {
          applyBaseLighting(DEFAULT_BASE_LIGHTING)
        });
      baseLightHeaderElement?.addEventListener('pointerdown', (viewportPointerDownEvent: any) => {
          if (viewportPointerDownEvent.button !== 0 || viewportPointerDownEvent.target.closest('button')) return
          const viewportRectBox = baseLightControlsElement.getBoundingClientRect()
          appCtx.pointerDragState = {
            pointerId: viewportPointerDownEvent.pointerId,
            startX: viewportPointerDownEvent.clientX,
            startY: viewportPointerDownEvent.clientY,
            startLeft: viewportRectBox.left,
            startTop: viewportRectBox.top,
            moved: false,
          }
          try {
            baseLightHeaderElement.setPointerCapture(viewportPointerDownEvent.pointerId)
          } catch {
            /* 指针捕获：指针已失效（pointercancel / 元素已卸载）时规范要求抛错，忽略即可 */
          }
        });
      baseLightHeaderElement?.addEventListener('pointermove', (viewportPointerMoveEvent: any) => {
          if (!appCtx.pointerDragState || viewportPointerMoveEvent.pointerId !== appCtx.pointerDragState.pointerId)
            return
          const viewportDragDeltaX = viewportPointerMoveEvent.clientX - appCtx.pointerDragState.startX,
            viewportDragDeltaY = viewportPointerMoveEvent.clientY - appCtx.pointerDragState.startY
          if (!appCtx.pointerDragState.moved && Math.hypot(viewportDragDeltaX, viewportDragDeltaY) < 4) return
          ;(appCtx.pointerDragState.moved = true), viewportPointerMoveEvent.preventDefault()
          const dragViewportRectBox = baseLightControlsElement.getBoundingClientRect(),
            maxViewportLeft = Math.max(8, window.innerWidth - dragViewportRectBox.width - 8),
            maxViewportTop = Math.max(8, window.innerHeight - dragViewportRectBox.height - 8)
          ;(baseLightControlsElement.style.right = 'auto'),
            (baseLightControlsElement.style.left =
              clamp(appCtx.pointerDragState.startLeft + viewportDragDeltaX, 8, maxViewportLeft) + 'px'),
            (baseLightControlsElement.style.top =
              clamp(appCtx.pointerDragState.startTop + viewportDragDeltaY, 8, maxViewportTop) + 'px')
        });
      const finishViewportDrag = (viewportPointerUpEvent: any) => {
        !appCtx.pointerDragState ||
          viewportPointerUpEvent.pointerId !== appCtx.pointerDragState.pointerId ||
          (appCtx.pointerDragState = null)
      }
      baseLightHeaderElement?.addEventListener('pointerup', finishViewportDrag);
      baseLightHeaderElement?.addEventListener('pointercancel', finishViewportDrag);
      appCtx.lightPreviewWorker?.addEventListener('message', (lightingMessageEvent: any) => {
          if (lightingMessageEvent.data?.type !== 'base-lighting-saved') return
          const lightingMessageEventNormalizedBaseLighting = normalizeBaseLighting(lightingMessageEvent.data.lighting)
          appCtx.studioProject && (appCtx.studioProject.baseLighting = lightingMessageEventNormalizedBaseLighting),
            applyBaseLighting(lightingMessageEventNormalizedBaseLighting)
        });
      snapToggleButton.addEventListener('click', () => {
          deselectAll(),
            (appCtx.studioState.settings.snapEnabled = appCtx.studioState.settings.snapEnabled === false),
            syncSnapControls(),
            updateSnapIndicator(),
            refreshStudioView(),
            markDocumentDirty()
        });
      snapSettingsToggleButton.addEventListener('click', (settingsPanelClickEvent: any) => {
          settingsPanelClickEvent.stopPropagation(), setSnapSettingsOpen(snapSettingsPanel.hidden)
        });
      snapSettingsPanel.addEventListener('pointerdown', (settingsPanelPointerDownEvent: any) =>
          settingsPanelPointerDownEvent.stopPropagation(),
        );
      for (const settingsPanelPointerDownEventSnapSettingInput of snapSettingControls)
        settingsPanelPointerDownEventSnapSettingInput.addEventListener('change', () => {
          deselectAll();
          (appCtx.studioState.settings as any)[settingsPanelPointerDownEventSnapSettingInput.dataset.snapSetting!] =
              settingsPanelPointerDownEventSnapSettingInput.checked;
          updateSnapIndicator();
          refreshStudioView();
          markDocumentDirty();
        })
      snapToleranceInput.addEventListener('input', () => {
        ;(snapToleranceValueElement.textContent = snapToleranceInput.value + ' px'),
          syncHtmlRangeProgress(snapToleranceInput)
      });
      snapToleranceInput.addEventListener('change', () => {
          const snapToleranceValue = clamp(Math.round(finite(snapToleranceInput.value, 13)), 6, 24)
          snapToleranceValue !== appCtx.studioState.settings.snapTolerance &&
            (deselectAll(),
            (appCtx.studioState.settings.snapTolerance = snapToleranceValue),
            syncSnapControls(),
            updateSnapIndicator(),
            refreshStudioView(),
            markDocumentDirty())
        });
      finishWallButton.addEventListener('click', () => resetCameraView());
      deleteSelectionButton.addEventListener('click', clearSelection);
      selectElement('#scale-close').addEventListener('click', () => {
          ;(appCtx.measureSpan = null), scaleDialogElement.close(), refreshStudioView()
        });
      selectElement('#scale-cancel').addEventListener('click', () => {
          ;(appCtx.measureSpan = null), scaleDialogElement.close(), selectStudioTool('scale')
        });
      scaleFormElement.addEventListener('submit', (alignmentSubmitEvent: any) => {
          if ((alignmentSubmitEvent.preventDefault(), !appCtx.measureSpan)) return
          const floorOffsetValue = finite(referenceMetersInput.value, 0),
            floorReferenceDistance = distance(appCtx.measureSpan.start, appCtx.measureSpan.end)
          if (floorOffsetValue <= 0 || floorReferenceDistance <= 0) {
            showToast('请输入有效的真实长度。', 'error')
            return
          }
          deselectAll(),
            (() => {
              const nextPpm = floorReferenceDistance / floorOffsetValue,
                candidateScene = {
                  ...appCtx.studioState,
                  calibration: {
                    pixelsPerMeter: nextPpm,
                    reference: { ...appCtx.measureSpan, meters: floorOffsetValue },
                  },
                },
                conflict = validateLevelsScene(
                  (appCtx.studioState as any).floorRegions || [],
                  appCtx.studioState as any,
                  candidateScene as any,
                  nextPpm,
                )
              if (conflict) {
                showToast(conflict, 'error')
                scaleDialogElement.close()
                return
              }
              appCtx.studioState.calibration = {
                pixelsPerMeter: nextPpm,
                reference: {
                  ...appCtx.measureSpan,
                  meters: floorOffsetValue,
                },
              }
            })(),
            (appCtx.measureSpan = null),
            scaleDialogElement.close(),
            selectStudioTool('wall'),
            refreshScopeItems(),
            updateCameraView(),
            markDocumentDirty()
          const floorReferenceDistanceActiveFloorRecord = getActiveFloor()
          appCtx.studioProject.floors.findIndex(
            (alignmentCandidateFloor: any) =>
              alignmentCandidateFloor.id === floorReferenceDistanceActiveFloorRecord?.id,
          ) > 0 && floorReferenceDistanceActiveFloorRecord?.alignmentPending
            ? (requestAnimationFrame(() => startFloorAlign()), showToast('比例已标定，接下来设置上下楼层的参照点。'))
            : showToast('比例已标定，可以沿着底图连续描墙了。')
        });
      for (const doorOptionInput of [
        selectElement('#wall-height'),
        selectElement('#wall-thickness'),
        selectElement('#wall-opacity-mode'),
        selectElement('#wall-opacity'),
        selectElement('#wall-open-end-mode'),
      ])
        doorOptionInput.addEventListener('change', () => applyToolSetting('wall'))
      for (const windowOptionInput of [
        selectElement('#window-width'),
        selectElement('#window-height'),
        selectElement('#window-sill'),
        selectElement('#window-divider'),
      ])
        windowOptionInput.addEventListener('change', () => applyToolSetting('window'))
      for (const doorTypeOptionInput of [
        selectElement('#door-type'),
        selectElement('#door-width'),
        selectElement('#door-height'),
        // 「默认开度」只由 applyToolSetting 读取，漏挂监听会让输入框完全无效。
        selectElement('#door-default-opening'),
      ])
        doorTypeOptionInput.addEventListener('change', () => applyToolSetting('door'))
      // 备注同时服务「物件」和「门」：按当前选中项种类提交，不能固定成某一种。
      selectElement('#model-remark').addEventListener('change', () =>
        applyToolSetting(appCtx.selectedItem?.kind === 'door' ? 'door' : 'item'),
      )
      for (const railingOptionInput of [selectElement('#railing-width'), selectElement('#railing-height')])
        railingOptionInput.addEventListener('change', () => applyToolSetting('railing'))
      for (const furnitureOptionInput of [
        selectElement('#airer-style'),
        selectElement('#airer-extension'),
        selectElement('#airer-preview'),
        selectElement('#fan-model-scale'),
        selectElement('#fan-model-height'),
        selectElement('#item-x'),
        selectElement('#item-y'),
        selectElement('#item-width'),
        selectElement('#item-height'),
        selectElement('#item-depth'),
        selectElement('#vacuum-dock-style'),
        selectElement('#fountain-pad'),
        selectElement('#solarColumns'),
        selectElement('#solarRows'),
        selectElement('#solarTilt'),
        selectElement('#solarBase'),
        selectElement('#solarFinish'),
        selectElement('#item-elevation'),
        selectElement('#item-rotation'),
        selectElement('#item-vertical-rotation'),
        itemStripRollInput,
      ])
        furnitureOptionInput.addEventListener('change', () => applyToolSetting('item'))
      itemLightSourceVisibleInput.addEventListener('change', () => applyToolSetting('item'))
      for (const applianceOptionInput of [
        selectElement('#label-title'),
        selectElement('#label-title-spacing'),
        selectElement('#label-subtitle'),
        selectElement('#label-subtitle-spacing'),
        selectElement('#label-line-length'),
        selectElement('#label-color'),
      ])
        applianceOptionInput.addEventListener('change', () => applyToolSetting('item'))
      for (const courtyardOptionInput of [
        selectElement('#light-group'),
        selectElement('#light-temperature'),
        selectElement('#light-brightness'),
        selectElement('#light-range'),
        selectElement('#light-angle'),
      ])
        courtyardOptionInput.addEventListener('change', () => applyToolSetting('item'))
      selectElement('#curtain-position').addEventListener('change', () => applyToolSetting('item'))
      for (const lightingOptionInput of [
        'curtain-form',
        'curtain-track',
        'curtain-corner',
        'curtain-left-length',
        'curtain-right-length',
        'curtain-meet',
        'curtain-fabric',
        'curtain-preview',
        'curtain-arc-distance',
        'curtain-arc-direction',
      ])
        selectElement('#' + lightingOptionInput).addEventListener('change', () => applyToolSetting('item'))
      for (const bendEdgeButton of document.querySelectorAll<HTMLButtonElement>('[data-curtain-edge]'))
        bendEdgeButton.addEventListener('click', () => {
          const selected = getSelectedObject()
          if (!selected || selected.type !== 'curtain') return
          const edge = bendEdgeButton.dataset.curtainEdge || 'main'
          ;(selectElement('#curtain-bend-edge') as HTMLInputElement).value = edge
          const directionInput = selectElement('#curtain-bend-direction') as HTMLSelectElement
          directionInput.dataset.auto = '0'
          const segment = curtainEdges(normalizeCurtainTrack(selected)).find((item) => item.key === edge)
          directionInput.value = segment?.b && segment.b < 0 ? '-1' : '1'
          refreshStudioView()
        })
      function applyCurtainBend(target: EventTarget | null) {
        const selected = getSelectedObject()
        if (!selected || selected.type !== 'curtain' || !target) return
        const edge = (selectElement('#curtain-bend-edge') as HTMLInputElement).value || 'main'
        const segment = curtainEdges(normalizeCurtainTrack(selected)).find((item) => item.key === edge)
        if (!segment) return
        const directionInput = selectElement('#curtain-bend-direction') as HTMLSelectElement
        const direction = Number(directionInput.value) || 1
        const distanceInput = selectElement('#curtain-bend-distance') as HTMLInputElement
        const rawValue = target === distanceInput || (target as HTMLElement).id === 'curtain-bend-direction'
          ? Math.abs(segment.b)
          : (target as HTMLElement).id === 'curtain-bend-flat'
            ? 0
            : distanceInput.value.trim() === ''
              ? Number.NaN
              : Number(distanceInput.value) / (segment.chord * 50)
        const bend = rawValue * direction
        if (!Number.isFinite(bend) || rawValue < 0 || bend < segment.min - 1e-10 || bend > segment.max + 1e-10) {
          const limit = (direction < 0 ? -segment.min : segment.max) * segment.chord * 50
          showToast(
            (direction < 0 ? '向内' : '向外') +
              '弯曲距离应在 0 至 ' +
              Math.floor(limit * 1000 + 1e-8) / 1000 +
              ' cm 之间，已保留原值。',
            'error',
          )
          directionInput.dataset.auto = '0'
          refreshStudioView()
          return
        }
        const snapshot = captureUndoSnapshot()
        const bends = { ...(selected.curtainBends || {}), [edge]: bend }
        const next = { ...selected, curtainBends: bends, width: bends ? Math.max(0.2, selected.width) : selected.width }
        const normalized = normalizeCurtainTrack(next)
        if (normalized.curtainBends) selected.curtainBends = normalized.curtainBends
        else delete selected.curtainBends
        selected.width = next.width
        selected.depth = curtainFootprintDepth({ ...selected, curtainBends: normalized.curtainBends })
        void snapshot
        markDocumentDirty()
        refreshStudioView()
      }
      for (const bendInput of [
        'curtain-bend-distance',
        'curtain-bend-direction',
        'curtain-bend-flat',
      ])
        selectElement('#' + bendInput).addEventListener('change', (event: Event) => applyCurtainBend(event.currentTarget))
      selectElement('#curtain-arc-fit').addEventListener('click', () => {
        const selected = getSelectedObject()
        if (!selected || selected.type !== 'curtain') return
        const fitted = fitCurtainToNearbyArcWall(selected, appCtx.studioState.walls, getPixelsPerMeter())
        if (!fitted) {
          showToast('附近没有可贴合的弧墙。', 'warning')
          return
        }
        captureUndoSnapshot()
        Object.assign(selected, fitted, normalizeCurtainTrack(fitted))
        selected.depth = curtainFootprintDepth(selected)
        markDocumentDirty()
        refreshStudioView()
      })
      selectElement('#round-table-turntable').addEventListener('change', () => applyToolSetting('item'));
      selectElement('#sofa-chaise-side').addEventListener('change', () => applyToolSetting('item'));
      for (const lightingOptionInputFridgeStyleInput of document.querySelectorAll('input[name="fridge-style"]'))
        lightingOptionInputFridgeStyleInput.addEventListener('change', () => applyToolSetting('item'))
      bindToolOptionWiring({
        appCtx,
        applyMaterialToSameModelItems,
        applyToolSetting,
        deleteCustomMaterialStyle,
        deselectAll,
        getSelectedObject,
        inspectorGroupsElement,
        markDocumentDirty,
        materialApplyCancelButton,
        materialApplyCountElement,
        materialApplyDialogElement,
        materialApplyFormElement,
        materialApplySameButton,
        materialEditModelType,
        materialPresetCancelButton,
        materialPresetDialogElement,
        materialPresetFormElement,
        materialPresetNameInput,
        materialResetAllButton,
        materialSameModelPeerCount,
        materialSavePresetButton,
        materialSlotListElement,
        materialStyleDeleteButton,
        materialStyleGroupFor,
        materialStyleLabel,
        materialStyleStripElement,
        normalizeMaterialStyle,
        refreshScopeItems,
        resetItemMaterialAll,
        resolvePreviewScope,
        saveCurrentItemMaterialStyle,
        selectElement,
        selectedMaterialEditTarget,
        selectionInspectorElement,
        setItemMaterialOverride,
        setItemMaterialStyle,
        setItemMaterialSurfaceOverride,
        shoeCabinetMirrorButton,
        syncHtmlRangeProgress,
        toggleInspectorGroup,
      })
      bindWindowDesignerWiring({
        appCtx,
        applyPlacementChange,
        backgroundSettings,
        captureUndoSnapshot,
        getActiveFloor,
        getPixelsPerMeter,
        getSelectedObject,
        isEmbeddedStage,
        markDocumentDirty,
        refreshScopeItems,
        selectElement,
        showToast,
      })
      // 「贴合台面」：把选中物件的离地高度落到它当前所在的支撑面上（实现在 ui/place-surface-action.ts）。
      selectElement('#item-follow-floor')?.addEventListener('change', () => {
        const selected = getSelectedObject()
        if (!selected || appCtx.selectedItem?.kind !== 'item' || !canFollowFloor(selected)) return
        captureUndoSnapshot()
        unlinkSurface(selected)
        selected.heightBase = selectElement('#item-follow-floor').checked ? 'floor' : 'fixed'
        markDocumentDirty()
        refreshStudioView()
      })
      selectElement('#item-match-rise')?.addEventListener('click', () => {
        const selected = getSelectedObject()
        if (!selected || appCtx.selectedItem?.kind !== 'item' || selected.type !== 'module-steps') return
        const pixelsPerMeter = getPixelsPerMeter() || 100
        const layout = layoutFromRegionsInMeters(getActiveFloor()?.floorRegions || [], pixelsPerMeter)
        const rise = stepPlacement(layout, selected, {
          x: (Number(selected.x) || 0) / pixelsPerMeter,
          z: (Number(selected.y) || 0) / pixelsPerMeter,
        }).rise
        if (!(Number(rise) >= itemMinimumHeight(selected.type))) {
          showToast('请让箭头端接到较高地面，起步端放在低处，高差至少 5 厘米。', 'error')
          return
        }
        captureUndoSnapshot()
        selected.heightBase = 'floor'
        selected.height = rise
        selected.elevation = 0
        markDocumentDirty()
        refreshStudioView()
      })
      itemPlaceSurfaceButton.addEventListener('click', () =>
        placeSelectedItemOnSurface({
          appCtx,
          getSelectedObject,
          captureUndoSnapshot,
          validateSelectionChange,
          applyPlacementChange,
          refreshScopeItems,
          resolvePreviewScope,
          markDocumentDirty,
          refreshStudioView,
          finalizeAddedItem,
          showToast,
          modelLoadState: externalModelRegistry.modelLoadState,
        }),
      )
      for (const rotateControlButton of document.querySelectorAll<StudioControlElement>('[data-rotate]'))
        rotateControlButton.addEventListener('click', () => {
          const rotatePlacedElement = getSelectedObject()
          if (!rotatePlacedElement || appCtx.selectedItem?.kind !== 'item') return
          const elementSnapshot = captureUndoSnapshot(),
            nextRotation = rotatePlacedElement.rotation + Number(rotateControlButton.dataset.rotate)
          if (
            ((rotatePlacedElement.rotation =
              rotatePlacedElement.type === 'striplight' ? normalizeFullRotation(nextRotation) : nextRotation % 360),
            !validateSelectionChange(elementSnapshot))
          ) {
            refreshScopeItems(resolvePreviewScope(rotatePlacedElement))
            return
          }
          applyPlacementChange(elementSnapshot);
          refreshScopeItems(resolvePreviewScope(rotatePlacedElement));
          markDocumentDirty();
        })
      bindGlobalShortcuts({
        resources: studioResources,
        anchorGate,
        appCtx,
        applyPlacementChange,
        buildItemModel,
        cancelFloorAlign,
        captureUndoSnapshot,
        clearSelection,
        closeDrawingToolGroups,
        disposeObjectTree,
        drawingToolSections,
        duplicateSelection,
        endStudioGesture,
        exportDialogElement,
        getCurrentPreviewScope,
        getPixelsPerMeter,
        getPreviewScopeSelection,
        hasUnsavedChanges,
        hideLightGroupActionMenu,
        isCourtyardGate,
        isEmbeddedStage,
        itemTypeCatalog,
        markDocumentDirty,
        mirrorSelection,
        moveStepMeters,
        planCanvasElement,
        planDirectionForScreenArrow,
        redoStudioHistory,
        refreshSceneRender,
        refreshScopeItems,
        refreshSelection,
        refreshStudioUi,
        refreshStudioView,
        resetCameraView,
        rotateSelection,
        scaleDialogElement,
        scheduleAutosave,
        selectStudioTool,
        setPreviewScope,
        setSnapSettingsOpen,
        showToast,
        snapSettingsPanel,
        get studioSaveStore() {
          return studioSaveStore
        },
        undoStudioHistory,
        updateSnapIndicator,
        validateSelectionChange,
      })
      runBootSelfTests({
        appCtx,
        ensureExternalModelLoaded,
        ensureRenderReady,
        applyItemOptimization,
        externalModelRegistry,
        disposeObjectTree,
        batchSharedMeshes,
        itemTypeCatalog,
        ALL_ITEM_MODELS,
        instanceTestTypeSet,
        defaultViewSettings,
      })
      const planStageResizeObserver = new ResizeObserver(resizePlanStage)
      planStageResizeObserver.observe(planStageElement)
      studioResources.observe(planStageResizeObserver)
      const disposeEnhancedSelects = initializeStudioSelects()
      initializeNumberInputs()
      syncBaseLightingControls()
      function runStudioRenderLoop(): any {
        const studioRenderLoop = runStudioRenderLoopImpl(renderLoopDeps())
        setStudioRenderLoop(studioRenderLoop)
        return studioRenderLoop
      }
      function renderLoopDeps(): StudioRenderDeps {
        return {
          appCtx,
          get interactionBatches() {
            return interactionBatches
          },
          set interactionBatches(value: any) {
            interactionBatches = value
          },
          get shouldForceEffectFrame() {
            return shouldForceEffectFrame
          },
          set shouldForceEffectFrame(value: any) {
            shouldForceEffectFrame = value
          },
          get studioReflectionDetailMode() {
            return studioReflectionDetailMode
          },
          set studioReflectionDetailMode(value: any) {
            studioReflectionDetailMode = value
          },
          effectCache,
          stageLoadTiming,
          applyBaseLighting,
          applyCameraFocalLength,
          applyLoadedDraft,
          applyOrthoFrame,
          areLightsEnabled,
          assetLoaderState,
          buildLightCacheMap,
          cameraSettings,
          canBuildScene,
          collectLampEntries,
          composeLightGroupKey,
          computeCourtyardBounds,
          computeRenderPixelRatio,
          computeSceneBounds,
          computeSceneExtent,
          computeVisibleHeight,
          createOrbitControls,
          currentSceneSyncSinceKey,
          diagnosticsState,
          disposeObjectTree,
          emitRuntimeDiagnostic,
          ensureLightCache,
          finishModelLoad,
          flushSceneSyncRuntime,
          geometryCacheHandle,
          getActiveFloor,
          getCameraFocalLength,
          getCameraMode,
          getCameraTopRotation,
          getCameraView,
          getPreviewFloorMode,
          handleOrbitChange,
          handleOrbitEnd,
          handleOrbitStart,
          isEmbedStageMode,
          isEmbeddedStage,
          isPerformanceDiagnostics,
          isRenderStatsTest,
          measureFloorSwitchPhase,
          modelPresentationState,
          planToWorldPoint,
          preloadDefaultModels,
          previewLightCacheCanvasElement,
          rebuildFloorLayers,
          recordFloorSwitchTick,
          refreshAfterSceneSyncOutcome,
          refreshFloorControls,
          refreshSceneRender,
          get refreshSceneSyncLightingDerived() {
            return refreshSceneSyncLightingDerived
          },
          set refreshSceneSyncLightingDerived(value: any) {
            refreshSceneSyncLightingDerived = value
          },
          rememberSceneSyncKey,
          renderStudioFrame,
          requestSceneRebuild,
          requestSceneRender,
          requestStudioRender,
          resetFrameSamples,
          resizeStudioRenderer,
          resolveFrameSize,
          restoreLightVisibility,
          restorePreviewAfterFade,
          scheduleLightPrecompile,
          scheduleStudioRender,
          selectElement,
          setCameraMode,
          setCameraView,
          setFadeOverlay,
          setPreviewFloor,
          setupSceneShadows,
          studioDocumentDeps,
          studioSceneSyncController,
          syncFloorGroups,
          updateCameraPlanes,
          updateCameraView,
          updateFloorPreviewButtons,
          updateShadowState,
          waitForSceneReady,
          waitForSceneRevision,
          waitForStageReady,
        }
      }

      void startupStudio(studioBootDeps())

      registerBootCommandHandlers({
        undoStudioHistory,
        redoStudioHistory,
        clearSelection,
        mirrorSelection,
        rotateSelection,
        selectStudioTool,
        jumpWorkflowStep,
      })
      refreshStepChecklist(appCtx)
      syncStudioHistoryFacade()
      // ── 显式回收：需要访问引导体内作用域的资源
      return () => {
        registerStudioCommandHandler(null)
        studioChrome.dispose()
        naturalWoodRuntimeFor(appCtx).dispose()
        // SPA 内路由不会触发 pagehide / beforeunload（那是整页导航的路径），所以在拆场景之前尽力提交一次未保存修改；「不保存并退出」（isLeavingStudio）时按用户意愿跳过。
        if (!isEmbeddedStage && !appCtx.isLeavingStudio && hasUnsavedChanges()) {
          try {
            void flushAutosave()
          } catch {
            /* 清理期失败无需处理：资源可能已释放 / 上下文已丢失，继续走后续清理 */
          }
        }
        // 灯光渲染缓存写入器（嵌入式 stage 的 WebSocket 通道）
        try {
          renderCacheWriter?.close?.()
        } catch {
          /* 清理期失败无需处理：资源可能已释放 / 上下文已丢失，继续走后续清理 */
        }
        // 渲染循环：取消当前长任务（其内部会摘掉 pagehide/pointerdown/wheel 与控制器监听）
        try {
          appCtx.activeLongTask?.cancel?.()
        } catch {
          /* 清理期失败无需处理：资源可能已释放 / 上下文已丢失，继续走后续清理 */
        }
        appCtx.activeLongTask = null
        if (appCtx.renderLoopFrameId) cancelAnimationFrame(appCtx.renderLoopFrameId)
        appCtx.renderLoopFrameId = 0
        window.clearTimeout(appCtx.renderLoopTimeoutId)
        window.clearTimeout(appCtx.pointerReleaseTimeoutId)
        window.clearTimeout(appCtx.exportPreviewTimeoutId)
        document.removeEventListener('click', onSaveConflictDialogClick)
        window.clearTimeout(appCtx.previewShieldTimeoutId)
        window.clearTimeout(appCtx.modelLoadTimeoutId)
        // 灯光淡入（lightCaptureFrameId）与灯光淡出/缓存预热（cacheWarmFrameId）的帧步进会自行续约：句柄只存在 appCtx 上，不在这里取消就会在实例回收后继续对着已释放的scene 出帧，并每帧调一次 renderStudioFrame（旧的渲染器已被 dispose）。
        if (appCtx.lightCaptureFrameId) cancelAnimationFrame(appCtx.lightCaptureFrameId)
        appCtx.lightCaptureFrameId = 0
        if (appCtx.cacheWarmFrameId) cancelAnimationFrame(appCtx.cacheWarmFrameId)
        appCtx.cacheWarmFrameId = 0
        window.clearTimeout(appCtx.deferredRenderTimeoutId)
        appCtx.deferredRenderTimeoutId = null
        window.clearTimeout(appCtx.precompileDebounceId)
        appCtx.precompileDebounceId = null
        window.clearTimeout(appCtx.precompileTimeoutId)
        appCtx.precompileTimeoutId = null
        window.clearTimeout(appCtx.shadowPrepareTimeoutId)
        appCtx.shadowPrepareTimeoutId = null
        // 尺寸观察者与 three.js 资源
        try {
          appCtx.resizeObserverInstance?.disconnect?.()
        } catch {
          /* 清理期失败无需处理：资源可能已释放 / 上下文已丢失，继续走后续清理 */
        }
        try {
          appCtx.lightPreviewWorker?.close?.()
        } catch {
          /* 清理期失败无需处理：资源可能已释放 / 上下文已丢失，继续走后续清理 */
        }
        try {
          appCtx.lightPrecompileController?.dispose?.()
        } catch {
          /* 清理期失败无需处理：资源可能已释放 / 上下文已丢失，继续走后续清理 */
        }
        try {
          appCtx.backgroundController?.dispose?.()
        } catch {
          /* 清理期失败无需处理：资源可能已释放 / 上下文已丢失，继续走后续清理 */
        }
        try {
          appCtx.lightingScheduler?.dispose?.()
        } catch {
          /* 清理期失败无需处理：资源可能已释放 / 上下文已丢失，继续走后续清理 */
        }
        try {
          planPainter?.dispose?.()
        } catch {
          /* 清理期失败无需处理：资源可能已释放 / 上下文已丢失，继续走后续清理 */
        }
        try {
          interactionBatches?.dispose?.();
          interactionBatches = null;
        } catch {
          /* 清理期失败无需处理：资源可能已释放 / 上下文已丢失，继续走后续清理 */
        }
        try {
          effectCache?.dispose?.();
          effectCache = null;
        } catch {
          /* 清理期失败无需处理：资源可能已释放 / 上下文已丢失，继续走后续清理 */
        }
        try {
          previewResources?.release?.();
          previewResources = null;
        } catch {
          /* 清理期失败无需处理：资源可能已释放 / 上下文已丢失，继续走后续清理 */
        }
        // 模块级状态声明在引导函数之外（跨次引导存活），这里复位到声明时的默认值，避免下一次进入 /3d-studio 时带着上一次的画笔/围栏选择与渲染缓存。
        planPainter = null
        gardenGateItemType = 'garden-gate'
        gardenGateSnapCandidate = null
        shouldForceEffectFrame = false
        shouldTrimSharedGeometry = false
        // createStudioRenderer 的 document / canvas 监听不能只挂 pagehide：SPA 路由切换不触发它，闭包会把 appCtx 一起留住。
        try {
          // 灯光过渡的定时器/句柄也在渲染循环里；必须在 sceneRootNode/renderer 置空之前结算。
          ;(appCtx as { settleLightTransitions?: () => void }).settleLightTransitions?.()
        } catch {
          /* 清理期失败无需处理：资源可能已释放 / 上下文已丢失，继续走后续清理 */
        }
        try {
          // 入场演示 / 地面反射探针 / 总览细节 / 交互批次 + 渲染循环自管的 RAF 与定时器：不能只挂 pagehide：SPA 路由切换时会整批漏掉，必须早于 renderer.dispose()。
          peekStudioRenderLoop()?.dispose?.();
          setStudioRenderLoop(null);
        } catch {
          /* 清理期失败无需处理：资源可能已释放 / 上下文已丢失，继续走后续清理 */
        }
        try {
          const disposePending = sceneRenderImpls.takeDisposeStudioRendererEvents();
          disposePending?.();
          releaseStudioOwnedResources(studioRuntime, externalModelRegistry, studioRuntime);
        } catch {
          /* 清理期失败无需处理：资源可能已释放 / 上下文已丢失，继续走后续清理 */
        }
        sceneRenderImpls.clearDisposeStudioRendererEvents()
        disposeEnhancedSelects()
        disposeNumberInputs() // 数字步进器的禁用状态观察器同理，必须随实例断开 // 下拉框登记表是模块级的：不释放就会跨实例留住整套编辑器 DOM
        disposeScrollbarReveal()
        releaseStudioRenderer(appCtx)
        clearStudioDocumentResidue()
      }
    })
  } catch (error) {
    // 引导中途抛错时 ``disposeActiveStudio`` 还没登记，若不在此收尾，本次已登记的全局监听/定时器/观察器将永久泄漏，且 facade 停留在半初始化状态。
    bootAbortController.abort()
    scope.dispose()
    resetStudioFacade()
    throw error
  }

  const disposeActiveStudio = async () => {
    // 立即中止进行中的启动流程，不要让落盘等待期间继续挂载舞台 / 打开导出面板。
    bootAbortController.abort()
    try {
      // SPA teardown 前置：可等待地落盘一次（不丢未保存改动）；失败不阻塞回收。
      await takeStudioFlush()?.()
    } finally {
      try {
        innerCleanup?.()
      } finally {
        // 已经迁到显式登记的模块先释放；未迁移的仍由 legacy 窗口改写兜底。
        studioResources.dispose()
        // 装饰素材库：它的两条 document 监听注册在「用户点分类页签」时，发生在引导窗口之外，legacy 接管抓不到；同时要复位模块级 bound，否则二次进入路由后新面板绑不上处理。
        disposeDecorationLibrary()
        // 无论显式回收是否成功，登记过的全局监听/定时器/观察器都必须释放
        scope.dispose()
        teardownStageStartup()
        resetStudioFacade()
      }
    }
  }
  registerStudioInstance({
    dispose: disposeActiveStudio,
    flush: flushBeforeTeardownRef,
    abort: () => bootAbortController.abort(),
  })
}

/** 回收户型图绘制（`/3d-studio`、`/stage`）：释放渲染器、观察者与引导期登记的全局副作用。 */
export async function teardownStudio(): Promise<void> {
  await teardownStudioSession({
    onError: (error, phase) => window.HomeOSLog?.error?.(error, { phase }),
  })
}
