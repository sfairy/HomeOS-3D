/**
 * `studioRuntime` 字面量工厂（从 `app-boot.ts` 拆出）：创作态应用运行时转发面的全部成员。
 * 数据源是引导闭包登记的槽袋 `refs`（`bindModuleVars` 写入），getter 每次现取，
 * 与原闭包字面量语义一致；常量成员（`stageLoadTiming` / `toolHelpMessages`）同样走槽袋。
 */
import type { StudioAppRuntime } from './runtime/contract'
import type { BootModuleRefs } from './app-boot-vars'

export function createStudioRuntimeLiteral(refs: BootModuleRefs): StudioAppRuntime {
  return {
    get appCtx() {
      return refs.appCtx
    },
    get DRAWING_LIGHT_NOTICE_THRESHOLD() {
      return refs.DRAWING_LIGHT_NOTICE_THRESHOLD
    },
    get INSPECTOR_GROUP_STORAGE_KEY() {
      return refs.INSPECTOR_GROUP_STORAGE_KEY
    },
    get INSPECTOR_GROUP_TITLE_BY_ARCHITECTURE_KIND() {
      return refs.INSPECTOR_GROUP_TITLE_BY_ARCHITECTURE_KIND
    },
    get LIGHT_AREA_ORDER_STORAGE_KEY() {
      return refs.LIGHT_AREA_ORDER_STORAGE_KEY
    },
    get LIST_DRAG_START_DISTANCE() {
      return refs.LIST_DRAG_START_DISTANCE
    },
    get LIST_DRAG_TOUCH_GIVE_UP_DISTANCE() {
      return refs.LIST_DRAG_TOUCH_GIVE_UP_DISTANCE
    },
    get LIST_DRAG_TOUCH_HOLD_MS() {
      return refs.LIST_DRAG_TOUCH_HOLD_MS
    },
    get MATERIAL_STYLE_CUSTOM_STORAGE_KEY() {
      return refs.MATERIAL_STYLE_CUSTOM_STORAGE_KEY
    },
    get StudioApiError() {
      return refs.StudioApiError
    },
    get activeDoorType() {
      return refs.activeDoorType as keyof typeof import('../scene/payload/scene-payload').doorTypeCatalog
    },
    get activeToolLabel() {
      return refs.activeToolLabel
    },
    get addLightModel() {
      return refs.addLightModel
    },
    get alignFloorButton() {
      return refs.alignFloorButton
    },
    get applyLoadedDraft() {
      return refs.applyLoadedDraft
    },
    get assetCategoryButtons() {
      return refs.assetCategoryButtons
    },
    get assetGridElement() {
      return refs.assetGridElement
    },
    get assetHeadingCategoryControls() {
      return refs.assetHeadingCategoryControls
    },
    get assetLoaderState() {
      return refs.assetLoaderState
    },
    get assetSearchEmptyElement() {
      return refs.assetSearchEmptyElement
    },
    get assetSearchInput() {
      return refs.assetSearchInput
    },
    get autoDiagramComponentId() {
      return refs.autoDiagramComponentId
    },
    get baseLightControlInputs() {
      return refs.baseLightControlInputs
    },
    get baseLightControlsElement() {
      return refs.baseLightControlsElement
    },
    get beginLightingPreview() {
      return refs.beginLightingPreview
    },
    get buildStudioScene() {
      return refs.buildStudioScene
    },
    get cameraFocalLengthControls() {
      return refs.cameraFocalLengthControls
    },
    get cameraModeControls() {
      return refs.cameraModeControls
    },
    get cameraNearFactor() {
      return refs.cameraNearFactor
    },
    get cameraRotateTopControls() {
      return refs.cameraRotateTopControls
    },
    get cameraViewControls() {
      return refs.cameraViewControls
    },
    get canvasEmptyElement() {
      return refs.canvasEmptyElement
    },
    get createSceneItem() {
      return refs.createSceneItem
    },
    get placeUserDecoration() {
      return refs.placeUserDecoration
    },
    get cursorPositionElement() {
      return refs.cursorPositionElement
    },
    get defaultExportHeight() {
      return refs.defaultExportHeight
    },
    get defaultExportWidth() {
      return refs.defaultExportWidth
    },
    get detailsPanelElement() {
      return refs.detailsPanelElement
    },
    get detailsResizerElement() {
      return refs.detailsResizerElement
    },
    get diagnosticsState() {
      return refs.diagnosticsState
    },
    get dirtyFloorIdSet() {
      return refs.dirtyFloorIdSet
    },
    get disposedMaterialSet() {
      return refs.disposedMaterialSet
    },
    get drawGuideSegment() {
      return refs.drawGuideSegment
    },
    get drawLabelText() {
      return refs.drawLabelText
    },
    get drawPointMarker() {
      return refs.drawPointMarker
    },
    get drawingToolSections() {
      return refs.drawingToolSections
    },
    get effectCache() {
      return refs.effectCache
    },
    get naturalWoodSync() {
      return refs.naturalWoodSync
    },
    get ensureExternalModelLoaded() {
      return refs.ensureExternalModelLoaded
    },
    get exitWaiterResolvers() {
      return refs.exitWaiterResolvers
    },
    get exportAspectLabelElement() {
      return refs.exportAspectLabelElement
    },
    get exportCompleteDialogElement() {
      return refs.exportCompleteDialogElement
    },
    get exportCompleteMessageElement() {
      return refs.exportCompleteMessageElement
    },
    get exportCompletePathElement() {
      return refs.exportCompletePathElement
    },
    get exportCompleteTitleElement() {
      return refs.exportCompleteTitleElement
    },
    get exportDialogElement() {
      return refs.exportDialogElement
    },
    get exportFloorGapControlElement() {
      return refs.exportFloorGapControlElement
    },
    get exportFloorGapInput() {
      return refs.exportFloorGapInput
    },
    get exportFloorSelectElement() {
      return refs.exportFloorSelectElement
    },
    get exportFolderNameInput() {
      return refs.exportFolderNameInput
    },
    get exportHeightInput() {
      return refs.exportHeightInput
    },
    get exportLockRatioInput() {
      return refs.exportLockRatioInput
    },
    get exportOverwriteDialogElement() {
      return refs.exportOverwriteDialogElement
    },
    get exportOverwriteNameElement() {
      return refs.exportOverwriteNameElement
    },
    get exportPackageButton() {
      return refs.exportPackageButton
    },
    get exportPresetAddButton() {
      return refs.exportPresetAddButton
    },
    get exportPresetDeleteButton() {
      return refs.exportPresetDeleteButton
    },
    get exportPresetEmptyStateElement() {
      return refs.exportPresetEmptyStateElement
    },
    get exportPresetEmptyTitleElement() {
      return refs.exportPresetEmptyTitleElement
    },
    get exportPresetRenameButton() {
      return refs.exportPresetRenameButton
    },
    get exportPresetRenameDialogElement() {
      return refs.exportPresetRenameDialogElement
    },
    get exportPresetRenameInputElement() {
      return refs.exportPresetRenameInputElement
    },
    get exportPresetSlotsElement() {
      return refs.exportPresetSlotsElement
    },
    get exportPreviewFrameElement() {
      return refs.exportPreviewFrameElement
    },
    get exportPreviewStageElement() {
      return refs.exportPreviewStageElement
    },
    get exportResolutionLabelElement() {
      return refs.exportResolutionLabelElement
    },
    get exportSaveViewButton() {
      return refs.exportSaveViewButton
    },
    get exportStatusElement() {
      return refs.exportStatusElement
    },
    get exportVisibilityByObject() {
      return refs.exportVisibilityByObject
    },
    get exportWidthInput() {
      return refs.exportWidthInput
    },
    get externalModelRegistry() {
      return refs.externalModelRegistry
    },
    get finishWallButton() {
      return refs.finishWallButton
    },
    get fixedCameraViewButton() {
      return refs.fixedCameraViewButton
    },
    get fixedOverviewViewButton() {
      return refs.fixedOverviewViewButton
    },
    get floorActionMenuElement() {
      return refs.floorActionMenuElement
    },
    get floorCameraActionsElement() {
      return refs.floorCameraActionsElement
    },
    get floorGroupCacheByKey() {
      return refs.floorGroupCacheByKey
    },
    get floorListElement() {
      return refs.floorListElement
    },
    get floorRenameDialogElement() {
      return refs.floorRenameDialogElement
    },
    get floorRenameInputElement() {
      return refs.floorRenameInputElement
    },
    get gardenGateItemType() {
      return refs.gardenGateItemType
    },
    get gardenGateSnapCandidate() {
      return refs.gardenGateSnapCandidate
    },
    set gardenGateSnapCandidate(value: any) {
      refs.gardenGateSnapCandidate = value
    },
    get geometryCacheByKey() {
      return refs.geometryCacheByKey
    },
    get textureCacheByKey() {
      return refs.textureCacheByKey
    },
    get globalWallHeightInput() {
      return refs.globalWallHeightInput
    },
    get globalWallOpacityInput() {
      return refs.globalWallOpacityInput
    },
    get globalWallThicknessInput() {
      return refs.globalWallThicknessInput
    },
    get handlePointerUp() {
      return refs.handlePointerUp
    },
    get hasShownDrawingLightNotice() {
      return refs.hasShownDrawingLightNotice
    },
    set hasShownDrawingLightNotice(value: any) {
      refs.hasShownDrawingLightNotice = value
    },
    get importPlanButton() {
      return refs.importPlanButton
    },
    get inspectorGroupsElement() {
      return refs.inspectorGroupsElement
    },
    get instanceTestTypeSet() {
      return refs.instanceTestTypeSet
    },
    get isAutoDiagramEmbed() {
      return refs.isAutoDiagramEmbed
    },
    get isEmbedStageMode() {
      return refs.isEmbedStageMode
    },
    get isEmbeddedStage() {
      return refs.isEmbeddedStage
    },
    get isPerformanceDiagnostics() {
      return refs.isPerformanceDiagnostics
    },
    get isRenderStatsTest() {
      return refs.isRenderStatsTest
    },
    get itemTypeButtons() {
      return refs.itemTypeButtons
    },
    get lampsLayerIndex() {
      return refs.lampsLayerIndex
    },
    get libraryNameScroll() {
      return refs.libraryNameScroll
    },
    get lightAssetRowElement() {
      return refs.lightAssetRowElement
    },
    get lightGroupActionMenuElement() {
      return refs.lightGroupActionMenuElement
    },
    get lightGroupAreaDialogElement() {
      return refs.lightGroupAreaDialogElement
    },
    get lightGroupAreaNameElement() {
      return refs.lightGroupAreaNameElement
    },
    get lightGroupAreaSelectElement() {
      return refs.lightGroupAreaSelectElement
    },
    get lightGroupListElement() {
      return refs.lightGroupListElement
    },
    get lightGroupRenameDialogElement() {
      return refs.lightGroupRenameDialogElement
    },
    get lightLayerPanelElement() {
      return refs.lightLayerPanelElement
    },
    get lightPropertyApplyDialogElement() {
      return refs.lightPropertyApplyDialogElement
    },
    get lightPropertySelectionCountElement() {
      return refs.lightPropertySelectionCountElement
    },
    get lightPropertyTargetListElement() {
      return refs.lightPropertyTargetListElement
    },
    get lightPropertyToggleAllButton() {
      return refs.lightPropertyToggleAllButton
    },
    get lightTransitionMs() {
      return refs.lightTransitionMs
    },
    get materialApplySameButton() {
      return refs.materialApplySameButton
    },
    get materialCacheByKey() {
      return refs.materialCacheByKey
    },
    get materialFieldsElement() {
      return refs.materialFieldsElement
    },
    get materialResetAllButton() {
      return refs.materialResetAllButton
    },
    get materialSavePresetButton() {
      return refs.materialSavePresetButton
    },
    get materialSlotGroupsElement() {
      return refs.materialSlotGroupsElement
    },
    get materialSlotListElement() {
      return refs.materialSlotListElement
    },
    get materialStyleDeleteButton() {
      return refs.materialStyleDeleteButton
    },
    get materialStyleFieldElement() {
      return refs.materialStyleFieldElement
    },
    get materialStyleStripElement() {
      return refs.materialStyleStripElement
    },
    get materialSummaryElement() {
      return refs.materialSummaryElement
    },
    get maxCameraNear() {
      return refs.maxCameraNear
    },
    get maxFrameSampleCount() {
      return refs.maxFrameSampleCount
    },
    get maxPendingGpuQueries() {
      return refs.maxPendingGpuQueries
    },
    get maxPrecompileBatchSize() {
      return refs.maxPrecompileBatchSize
    },
    get minCameraNear() {
      return refs.minCameraNear
    },
    get modelLoadingStatusElement() {
      return refs.modelLoadingStatusElement
    },
    get modelPresentationState() {
      return refs.modelPresentationState
    },
    get modelTypeForItem() {
      return refs.modelTypeForItem
    },
    get openExportPanel() {
      return refs.openExportPanel
    },
    get optimizedItemKeySet() {
      return refs.optimizedItemKeySet
    },
    get overlayCanvasElement() {
      return refs.overlayCanvasElement
    },
    get overlayCanvasRenderer() {
      return refs.overlayCanvasRenderer
    },
    get overviewCameraActionsElement() {
      return refs.overviewCameraActionsElement
    },
    get pendingHistoryScene() {
      return refs.pendingHistoryScene
    },
    set pendingHistoryScene(value: any) {
      refs.pendingHistoryScene = value
    },
    get planCanvasElement() {
      return refs.planCanvasElement
    },
    get planCanvasRenderer() {
      return refs.planCanvasRenderer
    },
    get planPainter() {
      return refs.planPainter
    },
    get planStageElement() {
      return refs.planStageElement
    },
    get precompiledMaterialKeySet() {
      return refs.precompiledMaterialKeySet
    },
    get previewFloorControls() {
      return refs.previewFloorControls
    },
    get previewFloorGapControlElement() {
      return refs.previewFloorGapControlElement
    },
    get previewFloorGapInput() {
      return refs.previewFloorGapInput
    },
    get previewFloorUniformControlElement() {
      return refs.previewFloorUniformControlElement
    },
    get previewFloorUniformInput() {
      return refs.previewFloorUniformInput
    },
    get previewLightCacheCanvasElement() {
      return refs.previewLightCacheCanvasElement
    },
    get previewQualityStatusElement() {
      return refs.previewQualityStatusElement
    },
    get previewRenderShieldElement() {
      return refs.previewRenderShieldElement
    },
    get previewResources() {
      return refs.previewResources
    },
    get previewSyncControls() {
      return refs.previewSyncControls
    },
    get previewTransformCache() {
      return refs.previewTransformCache
    },
    get projectNameElement() {
      return refs.projectNameElement
    },
    get publishRenderStats() {
      return refs.publishRenderStats
    },
    get refreshLightPreviewButton() {
      return refs.refreshLightPreviewButton
    },
    get refreshPreviewButton() {
      return refs.refreshPreviewButton
    },
    get refreshSceneSyncLightingDerived() {
      return refs.refreshSceneSyncLightingDerived
    },
    get refreshStudioUiInner() {
      return refs.refreshStudioUiInner
    },
    get refreshStudioView() {
      return refs.refreshStudioView
    },
    get refreshWorkspaceView() {
      return () => refs.refreshWorkspaceView()
    },
    get removePlanButton() {
      return refs.removePlanButton
    },
    get renderCacheWriter() {
      return refs.renderCacheWriter
    },
    get saveConflictDialogElement() {
      return refs.saveConflictDialogElement
    },
    get saveStateElement() {
      return refs.saveStateElement
    },
    get saveWaiterResolvers() {
      return refs.saveWaiterResolvers
    },
    get sceneCountsElement() {
      return refs.sceneCountsElement
    },
    get sceneSyncSinceKey() {
      return refs.sceneSyncSinceKey
    },
    set sceneSyncSinceKey(value: any) {
      refs.sceneSyncSinceKey = value
    },
    get selectElement() {
      return refs.selectElement
    },
    get shouldForceEffectFrame() {
      return refs.shouldForceEffectFrame
    },
    set shouldForceEffectFrame(value: any) {
      refs.shouldForceEffectFrame = value
    },
    get shouldTrimSharedGeometry() {
      return refs.shouldTrimSharedGeometry
    },
    set shouldTrimSharedGeometry(value: any) {
      refs.shouldTrimSharedGeometry = value
    },
    get snapIndicatorElement() {
      return refs.snapIndicatorElement
    },
    get snapSettingControls() {
      return refs.snapSettingControls
    },
    get snapSettingsPanel() {
      return refs.snapSettingsPanel
    },
    get snapSettingsToggleButton() {
      return refs.snapSettingsToggleButton
    },
    get snapToggleButton() {
      return refs.snapToggleButton
    },
    get snapToggleStateElement() {
      return refs.snapToggleStateElement
    },
    get snapToleranceInput() {
      return refs.snapToleranceInput
    },
    get snapToleranceValueElement() {
      return refs.snapToleranceValueElement
    },
    stageLoadTiming: refs.stageLoadTiming,
    get studioBackLinkElement() {
      return refs.studioBackLinkElement
    },
    get studioBoxMeshDeps() {
      return refs.studioBoxMeshDeps
    },
    get studioDocumentDeps() {
      return refs.studioDocumentDeps
    },
    get studioDocumentStore() {
      return refs.studioDocumentStore
    },
    get studioDraftReadonly() {
      return refs.studioDraftReadonly
    },
    set studioDraftReadonly(value: any) {
      refs.studioDraftReadonly = value
    },
    get studioDraftRepository() {
      return refs.studioDraftRepository
    },
    get studioExitDialogElement() {
      return refs.studioExitDialogElement
    },
    get studioExitDiscardButton() {
      return refs.studioExitDiscardButton
    },
    get studioExitSaveButton() {
      return refs.studioExitSaveButton
    },
    get studioExportLayerDeps() {
      return refs.studioExportLayerDeps
    },
    get studioHistoryStore() {
      return refs.studioHistoryStore
    },
    get studioItemModelDeps() {
      return refs.studioItemModelDeps
    },
    get studioPlanItemDrawingDeps() {
      return refs.studioPlanItemDrawingDeps
    },
    get studioReadonlyBannerElement() {
      return refs.studioReadonlyBannerElement
    },
    set studioReadonlyBannerElement(value: any) {
      refs.studioReadonlyBannerElement = value
    },
    get studioReflectionDetailMode() {
      return refs.studioReflectionDetailMode
    },
    get studioSaveStore() {
      return refs.studioSaveStore
    },
    set studioSaveStore(value: any) {
      refs.studioSaveStore = value
    },
    get studioShellElement() {
      return refs.studioShellElement
    },
    get studioStaticItemMeshesDeps() {
      return refs.studioStaticItemMeshesDeps
    },
    get studioWallsDeps() {
      return refs.studioWallsDeps
    },
    get toggleBackgroundButton() {
      return refs.toggleBackgroundButton
    },
    get toggleFloorEdgeButton() {
      return refs.toggleFloorEdgeButton
    },
    get toolButtons() {
      return refs.toolButtons
    },
    get toolHelpElement() {
      return refs.toolHelpElement
    },
    toolHelpMessages: refs.toolHelpMessages,
    get wallJoinCacheByWall() {
      return refs.wallJoinCacheByWall
    },
  } as StudioAppRuntime
}
