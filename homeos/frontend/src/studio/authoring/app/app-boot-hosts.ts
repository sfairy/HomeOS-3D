/**
 * Impl 宿主袋工厂（从 `app-boot.ts` 拆出）：把原引导闭包 / 模块级变量以惰性访问器暴露给
 * 已迁移的 Impl 模块（`bind*Impls`）。数据源是引导闭包登记的槽袋 `refs`（`bindModuleVars`
 * 写入）：getter 每次现取、setter 写回槽位，与原「闭包内直接引用」的求值时机一致。
 */
import type { BootHosts } from './boot/impl-hosts'
import type { BootModuleRefs } from './app-boot-vars'

export function createImplHosts(refs: BootModuleRefs): BootHosts {
  return {
    get studioRuntime() {
      return refs.studioRuntime
    },
    get acquireRenderSurface() {
      return refs.acquireRenderSurface
    },
    get createSceneItem() {
      return refs.createSceneItem
    },
    get hitTestPlanItem() {
      return refs.hitTestPlanItem
    },
    get publishRenderStats() {
      return refs.publishRenderStats
    },
    get refreshStudioView() {
      return refs.refreshStudioView
    },
    get activeDoorType() {
      return refs.activeDoorType
    },
    get appCtx() {
      return refs.appCtx
    },
    get applyBaseLighting() {
      return refs.applyBaseLighting
    },
    get applyCameraSnapshot() {
      return refs.applyCameraSnapshot
    },
    get applyCameraState() {
      return refs.applyCameraState
    },
    get applyExportPreset() {
      return refs.applyExportPreset
    },
    get applyExportVisibility() {
      return refs.applyExportVisibility
    },
    get applyLightPropertyControls() {
      return refs.applyLightPropertyControls
    },
    get applyPlacementChange() {
      return refs.applyPlacementChange
    },
    get areLightsEnabled() {
      return refs.areLightsEnabled
    },
    get autoDiagramComponentId() {
      return refs.autoDiagramComponentId
    },
    get awaitNextFramePair() {
      return refs.awaitNextFramePair
    },
    get axisLockedDistance() {
      return refs.axisLockedDistance
    },
    get backgroundSettings() {
      return refs.backgroundSettings
    },
    get batchSharedMeshes() {
      return refs.batchSharedMeshes
    },
    get beginExportFlow() {
      return refs.beginExportFlow
    },
    get beginMotionMeasurement() {
      return refs.beginMotionMeasurement
    },
    get bindFrameDriver() {
      return refs.bindFrameDriver
    },
    get blobToBytes() {
      return refs.blobToBytes
    },
    get buildCourtyardFoundation() {
      return refs.buildCourtyardFoundation
    },
    get buildExportCamera() {
      return refs.buildExportCamera
    },
    get buildGroundShadow() {
      return refs.buildGroundShadow
    },
    get buildInteriorScene() {
      return refs.buildInteriorScene
    },
    get buildItemModel() {
      return refs.buildItemModel
    },
    get buildLightCacheMap() {
      return refs.buildLightCacheMap
    },
    get buildLightExportEntry() {
      return refs.buildLightExportEntry
    },
    get buildShapesWithHoles() {
      return refs.buildShapesWithHoles
    },
    get cachedWallPolygons() {
      return refs.cachedWallPolygons
    },
    get canBuildScene() {
      return refs.canBuildScene
    },
    get captureCameraView() {
      return refs.captureCameraView
    },
    get captureFramePixels() {
      return refs.captureFramePixels
    },
    get captureOverviewCamera() {
      return refs.captureOverviewCamera
    },
    get captureStudioSnapshot() {
      return refs.captureStudioSnapshot
    },
    get captureUndoSnapshot() {
      return refs.captureUndoSnapshot
    },
    get clampShadowMapSize() {
      return refs.clampShadowMapSize
    },
    get collectLampEntries() {
      return refs.collectLampEntries
    },
    get collectLightSourceSpecs() {
      return refs.collectLightSourceSpecs
    },
    get collectScenePayload() {
      return refs.collectScenePayload
    },
    get collectSelectedExportFiles() {
      return refs.collectSelectedExportFiles
    },
    get collectSelectedFloors() {
      return refs.collectSelectedFloors
    },
    get computeAverage() {
      return refs.computeAverage
    },
    get computePercentile() {
      return refs.computePercentile
    },
    get computeRenderPixelRatio() {
      return refs.computeRenderPixelRatio
    },
    get computeWallPolygons() {
      return refs.computeWallPolygons
    },
    get createFloorMaterial() {
      return refs.createFloorMaterial
    },
    get createOrbitControls() {
      return refs.createOrbitControls
    },
    get createSelectionRef() {
      return refs.createSelectionRef
    },
    get curtainPositionFieldElement() {
      return refs.curtainPositionFieldElement
    },
    get defaultWallRuntimeProfile() {
      return refs.defaultWallRuntimeProfile
    },
    get deleteSelectionButton() {
      return refs.deleteSelectionButton
    },
    get deselectAll() {
      return refs.deselectAll
    },
    get diagnosticsState() {
      return refs.diagnosticsState
    },
    get disposeFloorScene() {
      return refs.disposeFloorScene
    },
    get disposeShadowAtlas() {
      return refs.disposeShadowAtlas
    },
    get doorFieldsElement() {
      return refs.doorFieldsElement
    },
    get drawCourtyardArea() {
      return refs.drawCourtyardArea
    },
    get drawDoor() {
      return refs.drawDoor
    },
    get drawGuideSegment() {
      return refs.drawGuideSegment
    },
    get drawLabelText() {
      return refs.drawLabelText
    },
    get drawMarqueeOverlay() {
      return refs.drawMarqueeOverlay
    },
    get drawPointMarker() {
      return refs.drawPointMarker
    },
    get drawPolygonPath() {
      return refs.drawPolygonPath
    },
    get drawRailing() {
      return refs.drawRailing
    },
    get drawSelectionRect() {
      return refs.drawSelectionRect
    },
    get drawToActiveSurface() {
      return refs.drawToActiveSurface
    },
    get effectCache() {
      return refs.effectCache
    },
    set effectCache(value: any) {
      refs.effectCache = value
    },
    get endMotionMeasurement() {
      return refs.endMotionMeasurement
    },
    get endStudioGesture() {
      return refs.endStudioGesture
    },
    get ensureCalibrationReady() {
      return refs.ensureCalibrationReady
    },
    get ensureDiagnosticsHud() {
      return refs.ensureDiagnosticsHud
    },
    get ensureExternalModelLoaded() {
      return refs.ensureExternalModelLoaded
    },
    get ensureLightCache() {
      return refs.ensureLightCache
    },
    get ensureRenderReady() {
      return refs.ensureRenderReady
    },
    get ensureSceneRendered() {
      return refs.ensureSceneRendered
    },
    get eventToLocalPoint() {
      return refs.eventToLocalPoint
    },
    get exportDialogElement() {
      return refs.exportDialogElement
    },
    get exportFolderNameInput() {
      return refs.exportFolderNameInput
    },
    get exportFolderQueryValue() {
      return refs.exportFolderQueryValue
    },
    get exportHeightInput() {
      return refs.exportHeightInput
    },
    get exportLockRatioInput() {
      return refs.exportLockRatioInput
    },
    get exportPackageButton() {
      return refs.exportPackageButton
    },
    get exportPreviewStageElement() {
      return refs.exportPreviewStageElement
    },
    get exportStatusElement() {
      return refs.exportStatusElement
    },
    get exportWidthInput() {
      return refs.exportWidthInput
    },
    get externalModelRegistry() {
      return refs.externalModelRegistry
    },
    get fetchStudioApi() {
      return refs.fetchStudioApi
    },
    get finalizeAddedItem() {
      return refs.finalizeAddedItem
    },
    get finishModelLoad() {
      return refs.finishModelLoad
    },
    get finishWallButton() {
      return refs.finishWallButton
    },
    get floorElevationFor() {
      return refs.floorElevationFor
    },
    get floorSelectionId() {
      return refs.floorSelectionId
    },
    get formatMeasurement() {
      return refs.formatMeasurement
    },
    get gardenGateItemType() {
      return refs.gardenGateItemType
    },
    get gardenGateSnapCandidate() {
      return refs.gardenGateSnapCandidate
    },
    get geometryCacheHandle() {
      return refs.geometryCacheHandle
    },
    get getActiveFloor() {
      return refs.getActiveFloor
    },
    get getActiveWalls() {
      return refs.getActiveWalls
    },
    get getCameraFocalLength() {
      return refs.getCameraFocalLength
    },
    get getCameraMode() {
      return refs.getCameraMode
    },
    get getCameraTopRotation() {
      return refs.getCameraTopRotation
    },
    get getCameraView() {
      return refs.getCameraView
    },
    get getChargingLightGroups() {
      return refs.getChargingLightGroups
    },
    get getCurrentPreviewScope() {
      return refs.getCurrentPreviewScope
    },
    get getLightGroups() {
      return refs.getLightGroups
    },
    get getOrderedFloorList() {
      return refs.getOrderedFloorList
    },
    get getPixelsPerMeter() {
      return refs.getPixelsPerMeter
    },
    get getPreviewFloorMode() {
      return refs.getPreviewFloorMode
    },
    get getPreviewScopeSelection() {
      return refs.getPreviewScopeSelection
    },
    get getSceneContentBounds() {
      return refs.getSceneContentBounds
    },
    get getScreenLightGroups() {
      return refs.getScreenLightGroups
    },
    get getSelectedObject() {
      return refs.getSelectedObject
    },
    get getStudioSaveStore() {
      return refs.getStudioSaveStore
    },
    get hasPendingSceneWork() {
      return refs.hasPendingSceneWork
    },
    get hideStudioReadonlyBanner() {
      return refs.hideStudioReadonlyBanner
    },
    get hitTestHandle() {
      return refs.hitTestHandle
    },
    get inspectorEmptyElement() {
      return refs.inspectorEmptyElement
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
    get isLampEnabled() {
      return refs.isLampEnabled
    },
    get isPerformanceDiagnostics() {
      return refs.isPerformanceDiagnostics
    },
    get isPlanItemVisible() {
      return refs.isPlanItemVisible
    },
    get isRenderStatsTest() {
      return refs.isRenderStatsTest
    },
    get isSameAlignmentFloor() {
      return refs.isSameAlignmentFloor
    },
    get isSelectionAllowed() {
      return refs.isSelectionAllowed
    },
    get isSnapEnabled() {
      return refs.isSnapEnabled
    },
    get itemDepthLabelElement() {
      return refs.itemDepthLabelElement
    },
    get itemElevationFieldElement() {
      return refs.itemElevationFieldElement
    },
    get itemFieldsElement() {
      return refs.itemFieldsElement
    },
    get itemHeightFieldElement() {
      return refs.itemHeightFieldElement
    },
    get itemHeightLabelElement() {
      return refs.itemHeightLabelElement
    },
    get itemLightSourceVisibilityFieldElement() {
      return refs.itemLightSourceVisibilityFieldElement
    },
    get itemLightSourceVisibleInput() {
      return refs.itemLightSourceVisibleInput
    },
    get itemRotationActionsElement() {
      return refs.itemRotationActionsElement
    },
    get itemRotationFieldElement() {
      return refs.itemRotationFieldElement
    },
    get itemStripOrientationHeadingElement() {
      return refs.itemStripOrientationHeadingElement
    },
    get itemStripRollFieldElement() {
      return refs.itemStripRollFieldElement
    },
    get itemStripRollInput() {
      return refs.itemStripRollInput
    },
    get itemVerticalRotationFieldElement() {
      return refs.itemVerticalRotationFieldElement
    },
    get itemVerticalRotationLabelElement() {
      return refs.itemVerticalRotationLabelElement
    },
    get itemWidthLabelElement() {
      return refs.itemWidthLabelElement
    },
    get labelTextFieldsElement() {
      return refs.labelTextFieldsElement
    },
    get lampsLayerIndex() {
      return refs.lampsLayerIndex
    },
    get lightFieldsElement() {
      return refs.lightFieldsElement
    },
    get lightPreviewNoteElement() {
      return refs.lightPreviewNoteElement
    },
    get listChargingRows() {
      return refs.listChargingRows
    },
    get listLightGroupRows() {
      return refs.listLightGroupRows
    },
    get listScreenRows() {
      return refs.listScreenRows
    },
    get loadBackgroundImage() {
      return refs.loadBackgroundImage
    },
    get loadModelsForTypes() {
      return refs.loadModelsForTypes
    },
    get makeUniqueFileName() {
      return refs.makeUniqueFileName
    },
    get markDocumentDirty() {
      return refs.markDocumentDirty
    },
    get markWallsChanged() {
      return refs.markWallsChanged
    },
    get mergeStaticItemMeshes() {
      return refs.mergeStaticItemMeshes
    },
    get meshStatsByType() {
      return refs.meshStatsByType
    },
    get needsMotionPresentation() {
      return refs.needsMotionPresentation
    },
    get openExportDialog() {
      return refs.openExportDialog
    },
    get pendingHistoryScene() {
      return refs.pendingHistoryScene
    },
    set pendingHistoryScene(value: any) {
      refs.pendingHistoryScene = value
    },
    get pillarAxisFieldElement() {
      return refs.pillarAxisFieldElement
    },
    get pillarShapeFieldElement() {
      return refs.pillarShapeFieldElement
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
    get planToScreen() {
      return refs.planToScreen
    },
    get planToWorldPoint() {
      return refs.planToWorldPoint
    },
    get preloadPersistentModels() {
      return refs.preloadPersistentModels
    },
    get prepareFreeCameraCapture() {
      return refs.prepareFreeCameraCapture
    },
    get previewLightCacheCanvasElement() {
      return refs.previewLightCacheCanvasElement
    },
    get previewResources() {
      return refs.previewResources
    },
    set previewResources(value: any) {
      refs.previewResources = value
    },
    get projectItemAnchor() {
      return refs.projectItemAnchor
    },
    get projectLightGroupAnchor() {
      return refs.projectLightGroupAnchor
    },
    get publishIntervalMs() {
      return refs.publishIntervalMs
    },
    get publishModelLoadState() {
      return refs.publishModelLoadState
    },
    get pushUndoEntry() {
      return refs.pushUndoEntry
    },
    get railingFieldsElement() {
      return refs.railingFieldsElement
    },
    get rebuildFloorLayers() {
      return refs.rebuildFloorLayers
    },
    get recordFrameTime() {
      return refs.recordFrameTime
    },
    get recordRenderTiming() {
      return refs.recordRenderTiming
    },
    get referenceMetersInput() {
      return refs.referenceMetersInput
    },
    get referencePixelsElement() {
      return refs.referencePixelsElement
    },
    get refreshBaseLighting() {
      return refs.refreshBaseLighting
    },
    get refreshCanvasSizeUi() {
      return refs.refreshCanvasSizeUi
    },
    get refreshFloorControls() {
      return refs.refreshFloorControls
    },
    get refreshLightAreasFromHa() {
      return refs.refreshLightAreasFromHa
    },
    get refreshPreviewScene() {
      return refs.refreshPreviewScene
    },
    get refreshSceneRender() {
      return refs.refreshSceneRender
    },
    get refreshScopeItems() {
      return refs.refreshScopeItems
    },
    get refreshSelection() {
      return refs.refreshSelection
    },
    get refreshStudioUi() {
      return refs.refreshStudioUi
    },
    get renderBackgroundLayer() {
      return refs.renderBackgroundLayer
    },
    get renderCacheWriter() {
      return refs.renderCacheWriter
    },
    get renderDoorMaterialPanel() {
      return refs.renderDoorMaterialPanel
    },
    get renderExportImage() {
      return refs.renderExportImage
    },
    get renderExportLayers() {
      return refs.renderExportLayers
    },
    get renderExportPresetSlots() {
      return refs.renderExportPresetSlots
    },
    get renderFloorList() {
      return refs.renderFloorList
    },
    get renderLightDeltaLayer() {
      return refs.renderLightDeltaLayer
    },
    get renderLightShadowLayer() {
      return refs.renderLightShadowLayer
    },
    get renderMaterialSlotPanel() {
      return refs.renderMaterialSlotPanel
    },
    get renderPlanScene() {
      return refs.renderPlanScene
    },
    get renderStudioFrame() {
      return refs.renderStudioFrame
    },
    get reportExportFailure() {
      return refs.reportExportFailure
    },
    get requestSceneRebuild() {
      return refs.requestSceneRebuild
    },
    get requestStudioRender() {
      return refs.requestStudioRender
    },
    get rerenderScene() {
      return refs.rerenderScene
    },
    get resetPlanInteraction() {
      return refs.resetPlanInteraction
    },
    get resetView() {
      return refs.resetView
    },
    get resizePlanStage() {
      return refs.resizePlanStage
    },
    get resizeStudioRenderer() {
      return refs.resizeStudioRenderer
    },
    get resolveLightGroup() {
      return refs.resolveLightGroup
    },
    get resolvePreviewScope() {
      return refs.resolvePreviewScope
    },
    get restoreLightVisibility() {
      return refs.restoreLightVisibility
    },
    get restorePreviewAfterFade() {
      return refs.restorePreviewAfterFade
    },
    get roundTableTurntableFieldElement() {
      return refs.roundTableTurntableFieldElement
    },
    get roundToDigits() {
      return refs.roundToDigits
    },
    get saveExportPreset() {
      return refs.saveExportPreset
    },
    get scaleDialogElement() {
      return refs.scaleDialogElement
    },
    get sceneCacheDescriptor() {
      return refs.sceneCacheDescriptor
    },
    get scheduleLightPrecompile() {
      return refs.scheduleLightPrecompile
    },
    get scheduleModelLoadFlush() {
      return refs.scheduleModelLoadFlush
    },
    get scheduleStudioRender() {
      return refs.scheduleStudioRender
    },
    get screenToPlan() {
      return refs.screenToPlan
    },
    get screenToPlanPoint() {
      return refs.screenToPlanPoint
    },
    get selectElement() {
      return refs.selectElement
    },
    get selectPreviewFloor() {
      return refs.selectPreviewFloor
    },
    get selectSceneObject() {
      return refs.selectSceneObject
    },
    get selectStudioTool() {
      return refs.selectStudioTool
    },
    get selectionHeadingElement() {
      return refs.selectionHeadingElement
    },
    get selectionIdElement() {
      return refs.selectionIdElement
    },
    get selectionInspectorElement() {
      return refs.selectionInspectorElement
    },
    get setCameraMode() {
      return refs.setCameraMode
    },
    get setExportBusy() {
      return refs.setExportBusy
    },
    get setExportRoleVisibility() {
      return refs.setExportRoleVisibility
    },
    get setFadeOverlay() {
      return refs.setFadeOverlay
    },
    get setPreviewScope() {
      return refs.setPreviewScope
    },
    get setShadowFreeze() {
      return refs.setShadowFreeze
    },
    get setShadowQualityHigh() {
      return refs.setShadowQualityHigh
    },
    get setupSceneShadows() {
      return refs.setupSceneShadows
    },
    get shoeCabinetActionsElement() {
      return refs.shoeCabinetActionsElement
    },
    get shoeCabinetMirrorButton() {
      return refs.shoeCabinetMirrorButton
    },
    get showCachedLights() {
      return refs.showCachedLights
    },
    get showExportResult() {
      return refs.showExportResult
    },
    get showLightCacheFor() {
      return refs.showLightCacheFor
    },
    get showToast() {
      return refs.showToast
    },
    get snapshotRenderStats() {
      return refs.snapshotRenderStats
    },
    get stageLoadTiming() {
      return refs.stageLoadTiming
    },
    get stairDirectionFieldElement() {
      return refs.stairDirectionFieldElement
    },
    get stateViewportAspectGetCanvasSize() {
      return refs.stateViewportAspectGetCanvasSize
    },
    get stripAxisFieldElement() {
      return refs.stripAxisFieldElement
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
    get studioHistoryStore() {
      return refs.studioHistoryStore
    },
    get syncCameraModeControls() {
      return refs.syncCameraModeControls
    },
    get syncCameraViewControls() {
      return refs.syncCameraViewControls
    },
    get syncCanvasSizeInputs() {
      return refs.syncCanvasSizeInputs
    },
    get syncLightGroupList() {
      return refs.syncLightGroupList
    },
    get syncLightGroupSelect() {
      return refs.syncLightGroupSelect
    },
    get syncStudioHistoryFacade() {
      return refs.syncStudioHistoryFacade
    },
    get toggleSnapSetting() {
      return refs.toggleSnapSetting
    },
    get tvMountStyleFieldElement() {
      return refs.tvMountStyleFieldElement
    },
    get updateCameraView() {
      return refs.updateCameraView
    },
    get updateFloorPreviewButtons() {
      return refs.updateFloorPreviewButtons
    },
    get updateMarqueeOverlay() {
      return refs.updateMarqueeOverlay
    },
    get updateMotionStats() {
      return refs.updateMotionStats
    },
    get updateRenderStatsHud() {
      return refs.updateRenderStatsHud
    },
    get validateSelectionChange() {
      return refs.validateSelectionChange
    },
    get waitForIdleFrame() {
      return refs.waitForIdleFrame
    },
    get wallFieldsElement() {
      return refs.wallFieldsElement
    },
    get wallWindowSpan() {
      return refs.wallWindowSpan
    },
    get windowFieldsElement() {
      return refs.windowFieldsElement
    },
    get worldPointForFloor() {
      return refs.worldPointForFloor
    },
    get zoomValueElement() {
      return refs.zoomValueElement
    },
  }
}
