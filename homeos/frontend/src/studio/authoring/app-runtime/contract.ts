/**
 * 创作态应用运行时的**契约**：`StudioAppRuntime` 的形状 + 少量只依赖它类型的助手。
 *
 * 文件名用 `contract` 而不是 `runtime`：它导出的主体是接口（运行时的实现由
 * `app-boot.ts` 装配），叫 `runtime` 会让人以为这里是入口。
 */
import { type StudioAppContext } from '../app-context'
import { type defaultViewSettings } from '../scene/payload/studio-view-settings'
import { type doorTypeCatalog } from '../scene/payload/studio-scene-payload'
import { patchStudioFacadeState } from '@/studio/engine/facades'

export type BackgroundViewSettings = typeof defaultViewSettings & Record<string, any>

export interface StudioAppRuntime {
  readonly appCtx: StudioAppContext
  readonly DRAWING_LIGHT_NOTICE_THRESHOLD: any
  readonly INSPECTOR_GROUP_STORAGE_KEY: any
  readonly INSPECTOR_GROUP_TITLE_BY_ARCHITECTURE_KIND: any
  readonly LIGHT_AREA_ORDER_STORAGE_KEY: any
  readonly LIST_DRAG_START_DISTANCE: any
  readonly LIST_DRAG_TOUCH_GIVE_UP_DISTANCE: any
  readonly LIST_DRAG_TOUCH_HOLD_MS: any
  readonly MATERIAL_STYLE_CUSTOM_STORAGE_KEY: any
  readonly StudioApiError: any
  readonly activateListDrag: any
  readonly activeDoorType: keyof typeof doorTypeCatalog
  readonly activeToolLabel: any
  readonly addLightModel: any
  readonly adjustFrameSize: any
  readonly alignFloorButton: any
  readonly applyAdaptiveQuality: any
  readonly applyBaseLighting: any
  readonly applyCameraFocalLength: any
  readonly applyCameraSnapshot: any
  readonly applyCameraState: any
  readonly applyDetailsRatio: any
  readonly applyExportPreset: any
  readonly applyListDragDropIndicator: any
  readonly applyLoadedDraft: any
  readonly applyOrthoFrame: any
  readonly applyPanelRatios: any
  readonly applyPlacementChange: any
  readonly applyPreviewTransforms: any
  readonly applySavedLightAreaOrder: any
  readonly applyStudioHistoryDirection: any
  readonly applyStudioSaveState: any
  readonly applyWallHeightInput: any
  readonly applyWallOpacityInput: any
  readonly applyWallThicknessInput: any
  readonly scheduleWallApply: (delayMs: number) => void
  readonly areLightsEnabled: any
  readonly assessRenderBudget: any
  readonly assetCategoryButtons: any
  readonly assetGridElement: any
  readonly assetHeadingCategoryControls: any
  readonly assetLoaderState: any
  readonly assetSearchEmptyElement: any
  readonly assetSearchInput: any
  readonly autoDiagramComponentId: any
  readonly axisLockedDistance: any
  readonly backgroundSettings: any
  readonly baseLightControlInputs: any
  readonly baseLightControlsElement: any
  readonly batchSharedMeshes: any
  readonly beginLightingPreview: any
  readonly beginListRowDrag: any
  readonly boundsFromCorners: any
  readonly buildArchitectureLayer: any
  readonly buildCameraUpVector: any
  readonly buildCourtyardFoundation: any
  readonly buildExportPreset: any
  readonly buildFloorAtIndex: any
  readonly buildFloorsAsync: any
  readonly buildHandleGeometry: any
  readonly buildInteriorScene: any
  readonly buildItemModel: any
  readonly buildItemsLayer: any
  readonly buildLayerForFloor: any
  readonly buildLayerGroup: any
  readonly buildLightCacheMap: any
  readonly buildLightsLayer: any
  readonly buildRugGeometry: any
  readonly buildSceneLayers: any
  readonly buildShapesWithHoles: any
  readonly buildSnapIndex: any
  readonly buildStudioScene: any
  readonly cameraFocalLengthControls: any
  readonly cameraModeControls: any
  readonly cameraNearFactor: any
  readonly cameraRotateTopControls: any
  readonly cameraSettings: any
  readonly cameraViewControls: any
  readonly canRenderScene: any
  readonly cancelFloorAlign: any
  readonly cancelPointerDrag: any
  readonly canvasEmptyElement: any
  readonly canvasToBlob: any
  readonly captureCameraView: any
  readonly captureLightSnapshot: any
  readonly captureOverviewCamera: any
  readonly capturePreviewTransforms: any
  readonly captureStudioSnapshot: any
  readonly captureUndoSnapshot: any
  readonly classifySelectionScope: any
  readonly clearDropIndicator: any
  readonly clearLightGroupDropIndicator: any
  readonly closeDrawingToolGroups: any
  readonly cachedWallPolygons: any
  readonly collectActiveLightEntries: any
  readonly collectActiveLightGroupKeys: any
  readonly collectLampEntries: any
  readonly collectLightSourceSpecs: any
  readonly collectLightTargetInputs: any
  readonly collectListDragDropTargets: any
  readonly collectPatchFloorIds: any
  readonly collectScenePayload: any
  readonly collectSelectedExportFiles: any
  readonly collectSelectedFloors: any
  readonly collectSelectedPlanItems: any
  readonly collectShadowCandidates: any
  readonly collectSharedMaterials: any
  readonly commitItemMaterialEdit: any
  readonly composeLightGroupKey: any
  readonly computeCourtyardBounds: any
  readonly computeFrameSize: any
  readonly computeRenderPixelRatio: any
  readonly computeSceneBounds: any
  readonly computeSceneExtent: any
  readonly computeVisibleHeight: any
  readonly cachedWallIntersections: any
  readonly configureLightSourcePreview: any
  readonly countInspectorGroupFields: any
  readonly countMaterialTextures: any
  readonly createAreaSection: any
  readonly createFloorMaterial: any
  readonly createFloorWorldMapper: any
  readonly createLightGroupRow: any
  readonly createMaterialSlotRow: any
  readonly createOrbitControls: any
  readonly createOutlinePath: any
  readonly createRugMaterial: any
  readonly createSceneItem: any
  /**
   * 把一件「自定义」放进户型。
   *
   * 会先按 assetId 注册模型 URL，再在视图中心建物品 —— 少了注册那一步，
   * 物品能建出来但画不出任何网格（`user-decoration` 没有程序化兜底几何）。
   */
  readonly placeUserDecoration: ((model: { assetId: string; name?: string }) => void) | undefined
  readonly createSelectionRef: any
  readonly cursorPositionElement: any
  readonly defaultExportHeight: any
  readonly defaultExportWidth: any
  readonly deselectAll: any
  readonly detailsPanelElement: any
  readonly detailsResizerElement: any
  readonly diagnosticsState: any
  readonly dirtyFloorIdSet: any
  readonly disposeFloorScene: any
  readonly disposeObjectTree: any
  readonly disposeShadowAtlas: any
  readonly disposedMaterialSet: any
  readonly doorMaterialPeerCount: any
  readonly downloadStudioLocalCopy: any
  readonly drawGuideSegment: any
  readonly drawLabelText: any
  readonly drawPointMarker: any
  readonly drawingToolSections: any
  readonly effectCache: any
  readonly emitRuntimeDiagnostic: any
  /** 自然木语启停（贴图预载 + PMREM 环境）：由风格切换调用。 */
  readonly naturalWoodSync: (sceneStyle: string, backgroundTheme?: string) => void
  readonly endStudioGesture: any
  readonly ensureCalibrationReady: any
  readonly ensureCustomMaterialStylesLoaded: any
  readonly ensureExternalModelLoaded: any
  readonly ensureRenderReady: any
  readonly ensureSceneRendered: any
  readonly eventToLocalPoint: any
  readonly exitWaiterResolvers: any
  readonly expandPolygonOutward: any
  readonly exportAspectLabelElement: any
  readonly exportCompleteDialogElement: any
  readonly exportCompleteMessageElement: any
  readonly exportCompletePathElement: any
  readonly exportCompleteTitleElement: any
  readonly exportDialogElement: any
  readonly exportFloorGapControlElement: any
  readonly exportFloorGapInput: any
  readonly exportFloorSelectElement: any
  readonly exportFolderNameInput: any
  readonly exportHeightInput: any
  readonly exportLockRatioInput: any
  readonly exportOverwriteDialogElement: any
  readonly exportOverwriteNameElement: any
  readonly exportPackageButton: any
  readonly exportPresetAddButton: any
  readonly exportPresetDeleteButton: any
  readonly exportPresetEmptyStateElement: any
  readonly exportPresetEmptyTitleElement: any
  readonly exportPresetRenameButton: any
  readonly exportPresetRenameDialogElement: any
  readonly exportPresetRenameInputElement: any
  readonly exportPresetSlotsElement: any
  readonly exportPreviewFrameElement: any
  readonly exportPreviewStageElement: any
  readonly exportResolutionLabelElement: any
  readonly exportSaveViewButton: any
  readonly exportStatusElement: any
  readonly exportVisibilityByObject: any
  readonly exportWidthInput: any
  readonly externalModelRegistry: any
  readonly fadeLightsIn: any
  readonly fadeLightsOut: any
  readonly fetchStudioApi: any
  readonly filterAssetList: any
  readonly finalizeAddedItem: any
  readonly findLightGroup: any
  readonly findMaxMaterialTextures: any
  readonly finishListDrag: any
  readonly finishModelLoad: any
  readonly finishPointerDrag: any
  readonly finishWallButton: any
  readonly fixedCameraViewButton: any
  readonly fixedOverviewViewButton: any
  readonly floorActionMenuElement: any
  readonly floorCameraActionsElement: any
  readonly floorElevationFor: any
  readonly floorGroupCacheByKey: any
  readonly floorListElement: any
  readonly floorRenameDialogElement: any
  readonly floorRenameInputElement: any
  readonly flushAutosave: any
  readonly flushGpuQueries: any
  readonly flushPendingHistory: any
  readonly formatMeasurement: any
  readonly formatPresetLabel: any
  readonly gardenGateItemType: any
  gardenGateSnapCandidate: any
  readonly geometryCacheByKey: any
  /** 材质缓存（历史命名：里面放的是 `MeshStandardMaterial`，不是纹理）。 */
  readonly textureCacheByKey: Map<unknown, unknown>
  readonly getActiveFloor: any
  readonly getActiveWalls: any
  readonly getCameraFocalLength: any
  readonly getCameraMode: any
  readonly getCameraTopRotation: any
  readonly getCameraView: any
  readonly getCanvasSize: any
  readonly getChargingLightGroups: any
  readonly getCurrentPreviewScope: any
  readonly getDefaultSelectionScope: any
  readonly getLightGroups: any
  readonly getLocalSaveRevision: any
  readonly getMaxTextureUnits: any
  readonly getOrderedFloorList: any
  readonly getPanelRatioLimits: any
  readonly getPixelsPerMeter: any
  readonly getPreviewFloorMode: any
  readonly getPreviewScopeSelection: any
  readonly getPreviewSyncMode: any
  readonly getSceneContentBounds: any
  readonly getScreenLightGroups: any
  readonly getSelectedObject: any
  readonly getStudioSaveStore: any
  readonly globalWallHeightInput: any
  readonly globalWallOpacityInput: any
  readonly globalWallThicknessInput: any
  readonly handleInteractionEnded: any
  readonly handleListDragPointerCancel: any
  readonly handleListDragPointerMove: any
  readonly handleListDragPointerUp: any
  readonly handleListDragTouchMove: any
  readonly handleOrbitChange: any
  readonly handleOrbitEnd: any
  readonly handleOrbitStart: any
  readonly handlePointerUp: any
  readonly hasPendingSceneWork: any
  hasShownDrawingLightNotice: any
  readonly hideLightGroupActionMenu: any
  readonly hideStudioReadonlyBanner: any
  readonly historyFailureMessage: any
  readonly historyRedoDepth: any
  readonly historyUndoDepth: any
  readonly hitTestHandle: any
  readonly importCameraPreset: any
  readonly importPlanButton: any
  readonly inspectorGroupHasVisibleField: any
  readonly inspectorGroupsElement: any
  readonly instanceTestTypeSet: any
  readonly isAutoDiagramEmbed: any
  readonly isDescendantOfRoot: any
  readonly isEffectCacheReady: any
  readonly isEmbedStageMode: any
  readonly isEmbeddedStage: any
  readonly isInteractionBusy: any
  readonly isLampEnabled: any
  readonly isPerformanceDiagnostics: any
  readonly isPlanItemVisible: any
  readonly isRenderStatsTest: any
  readonly isSelectionAllowed: any
  readonly isSnapEnabled: any
  readonly isStudioDraftReadonly: any
  readonly itemTypeButtons: any
  readonly lampsLayerIndex: any
  readonly libraryNameScroll: any
  readonly lightAssetRowElement: any
  readonly lightGroupActionMenuElement: any
  readonly lightGroupAreaDialogElement: any
  readonly lightGroupAreaNameElement: any
  readonly lightGroupAreaSelectElement: any
  readonly lightGroupListElement: any
  readonly lightGroupRenameDialogElement: any
  readonly lightLayerPanelElement: any
  readonly lightPropertyApplyDialogElement: any
  readonly lightPropertySelectionCountElement: any
  readonly lightPropertyTargetListElement: any
  readonly lightPropertyToggleAllButton: any
  readonly lightTransitionMs: any
  readonly listChargingRows: any
  readonly listLightGroupRows: any
  readonly listScreenRows: any
  readonly loadBackgroundImage: any
  readonly loadCustomMaterialStyles: any
  readonly loadModelsForTypes: any
  readonly makeUniquePresetName: any
  readonly markDocumentDirty: any
  readonly marqueeDelta: any
  readonly materialApplySameButton: any
  readonly materialCacheByKey: any
  readonly materialCoverageSummary: any
  readonly materialEditModelType: any
  readonly materialFieldsElement: any
  readonly materialLoadOptionsForItem: any
  readonly materialResetAllButton: any
  readonly materialSameModelPeerCount: any
  readonly materialSameModelPeerRecords: any
  readonly materialSavePresetButton: any
  readonly materialSlotGroupsElement: any
  readonly materialSlotListElement: any
  readonly materialSlotMetaText: any
  readonly materialSlotPanelSignatureFor: any
  readonly materialStyleDeleteButton: any
  readonly materialStyleFieldElement: any
  readonly materialStyleStripElement: any
  readonly materialStyleSwatchColors: any
  readonly materialSummaryElement: any
  readonly maxCameraNear: any
  readonly maxFrameSampleCount: any
  readonly maxPendingGpuQueries: any
  readonly maxPrecompileBatchSize: any
  readonly maybeShowDrawingLightNotice: any
  readonly mergeStaticItemMeshes: any
  readonly minCameraNear: any
  readonly modelLoadingStatusElement: any
  readonly modelPresentationState: any
  readonly modelTypeForItem: any
  readonly moveAreaRow: any
  readonly moveFloorRow: any
  readonly moveLightGroupToArea: any
  readonly needsMotionPresentation: any
  readonly notifyStudioDraftLoadFailure: any
  readonly openExportDialog: any
  readonly openExportPanel: any
  readonly openLightingDialog: any
  readonly optimizedItemKeySet: any
  readonly overlayCanvasElement: any
  readonly overlayCanvasRenderer: any
  readonly overviewCameraActionsElement: any
  pendingHistoryScene: any
  readonly persistLightAreaOrder: any
  readonly planCanvasElement: any
  readonly planCanvasRenderer: any
  readonly planLabelAccentColor: any
  readonly planLightPrecompileBatches: any
  readonly planPainter: any
  readonly planStageElement: any
  readonly planToScreen: any
  readonly planToWorldPoint: any
  readonly positionLightFromAngles: any
  readonly precompiledMaterialKeySet: any
  readonly preloadDefaultModels: any
  readonly prepareExportRender: any
  readonly prepareFreeCameraCapture: any
  readonly prepareShadowAtlas: any
  readonly previewFloorControls: any
  readonly previewFloorGapControlElement: any
  readonly previewFloorGapInput: any
  readonly previewFloorUniformControlElement: any
  readonly previewFloorUniformInput: any
  readonly previewLightCacheCanvasElement: any
  readonly previewQualityStatusElement: any
  readonly previewRenderShieldElement: any
  readonly previewResources: any
  readonly previewSyncControls: any
  readonly previewTransformCache: any
  readonly previewTransformContext: any
  readonly primeHistorySnapshot: any
  readonly projectItemAnchor: any
  readonly projectNameElement: any
  readonly publishModelLoadState: any
  readonly publishRenderStats: any
  readonly pushBoundedSample: any
  readonly pushUndoEntry: any
  readonly readSavedLightAreaOrder: any
  readonly readStoredCustomMaterialStyles: any
  readonly rebuildFloorLayers: any
  readonly rebuildWallIndex: any
  readonly recordSaveConflict: any
  readonly recordSaveConflictFromServer: any
  readonly refreshAfterHistoryChange: any
  readonly refreshBackground: any
  readonly refreshBaseLighting: any
  readonly refreshCanvasSizeUi: any
  readonly refreshExitDialogButtons: any
  readonly refreshFloorControls: any
  readonly refreshLightPreviewButton: any
  readonly refreshPreviewButton: any
  readonly refreshPreviewScene: any
  readonly refreshPreviewSync: any
  readonly refreshSceneRender: any
  readonly refreshSceneSyncLightingDerived: any
  readonly refreshScopeItems: any
  readonly refreshSelection: any
  readonly refreshStudioUi: any
  readonly refreshStudioUiInner: any
  readonly refreshStudioView: any
  /** 工作区主视图条刷新（切层 / 切全楼后更新提示）。 */
  readonly refreshWorkspaceView: () => void
  readonly removePlanButton: any
  readonly renderCacheWriter: any
  readonly renderExportImage: any
  readonly renderExportLayers: any
  readonly renderExportPresetSlots: any
  readonly renderFloorList: any
  readonly renderMaterialSlotGroupChips: any
  readonly renderMaterialSlotPanel: any
  readonly renderStudioFrame: any
  readonly renderStudioReadonlyBanner: any
  readonly requestSceneRebuild: any
  readonly requestSceneRender: any
  readonly requestStudioRender: any
  readonly resetFrameSamples: any
  readonly resetPlanInteraction: any
  readonly resetView: any
  /** 按当前 `#plan-stage` 的 DOM 尺寸重设画布（切换工作区主视图后必须先量再适应）。 */
  readonly resizePlanStage: () => void
  readonly resizeRenderCanvas: any
  readonly resizeStudioRenderer: any
  readonly resolveFloorDefaultGroup: any
  readonly resolveFrameSize: any
  readonly resolveLightGroup: any
  readonly resolveOverwriteChoice: any
  readonly resolvePixelRatio: any
  readonly resolvePreviewScope: any
  readonly restoreLightVisibility: any
  readonly retryStudioDraftLoad: any
  readonly rotateLocalPoint: any
  readonly runStudioSaveOnce: any
  readonly saveConflictDialogElement: any
  readonly saveExportPreset: any
  readonly saveStateElement: any
  readonly saveWaiterResolvers: any
  readonly sceneCountsElement: any
  sceneSyncSinceKey: any
  readonly scheduleAutosave: any
  readonly scheduleDragUpdate: any
  readonly scheduleExternalPrecompile: any
  readonly scheduleLightPrecompile: any
  readonly scheduleModelLoadFlush: any
  readonly schedulePointerMove: any
  readonly scheduleStudioRender: any
  readonly screenToPlan: any
  readonly screenToPlanPoint: any
  readonly selectElement: any
  readonly selectFloor: any
  readonly selectPreviewFloor: any
  readonly selectSceneObject: any
  readonly selectStudioTool: any
  readonly selectedMaterialEditTarget: any
  readonly setAssetCategory: any
  readonly setCameraMode: any
  readonly setCameraView: any
  readonly setDrawingToolGroupOpen: any
  readonly setFadeOverlay: any
  readonly setItemMaterialStyle: any
  readonly setMaterialSlotGroupFilter: any
  readonly setPreviewScope: any
  readonly settleStudioSaveResult: any
  readonly setupSceneShadows: any
  readonly shouldDeferSceneWork: any
  shouldForceEffectFrame: any
  readonly shouldSuspendSceneWork: any
  shouldTrimSharedGeometry: any
  readonly showConflictDialog: any
  readonly showFloorActionMenu: any
  readonly showLightGroupActionMenu: any
  readonly showSaveState: any
  readonly showToast: any
  readonly snapIndicatorElement: any
  readonly snapSettingControls: any
  readonly snapSettingsPanel: any
  readonly snapSettingsToggleButton: any
  readonly snapToggleButton: any
  readonly snapToggleStateElement: any
  readonly snapToleranceInput: any
  readonly snapToleranceValueElement: any
  readonly stageLoadTiming: any
  readonly stateViewportAspectGetCanvasSize: any
  readonly storeFixedCameraView: any
  readonly studioBackLinkElement: any
  readonly studioBoxMeshDeps: any
  readonly studioDocumentDeps: any
  readonly studioDocumentStore: any
  studioDraftReadonly: any
  readonly studioDraftRepository: any
  readonly studioExitDialogElement: any
  readonly studioExitDiscardButton: any
  readonly studioExitSaveButton: any
  readonly studioExportLayerDeps: any
  readonly studioHistoryStore: any
  readonly studioItemModelDeps: any
  readonly studioPlanItemDrawingDeps: any
  studioReadonlyBannerElement: any
  readonly studioReflectionDetailMode: any
  studioSaveStore: any
  readonly studioShellElement: any
  readonly studioStaticItemMeshesDeps: any
  readonly studioWallsDeps: any
  readonly syncAreaAssignOptions: any
  readonly syncBaseLightingControls: any
  readonly syncCameraFocalLengthControl: any
  readonly syncCameraModeControls: any
  readonly syncCameraViewControls: any
  readonly syncCanvasSizeInputs: any
  readonly syncChargingLayers: any
  readonly syncDraftPayloadAfterSave: any
  readonly syncDrawingToolGroupStates: any
  readonly syncExportControls: any
  readonly syncFloorGroups: any
  readonly syncGlobalControls: any
  readonly syncInspectorGroups: any
  readonly syncLightCache: any
  readonly syncLightGroupList: any
  readonly syncLightTargetGroups: any
  readonly syncMaterialStyleStrip: any
  readonly syncScreenLayers: any
  readonly syncSnapControls: any
  readonly syncStudioClipboardFacade: () => void
  readonly syncStudioHistoryFacade: any
  readonly toggleAreaExpanded: any
  readonly toggleBackgroundButton: any
  readonly toggleFloorEdgeButton: any
  readonly toolButtons: any
  readonly toolHelpElement: any
  readonly toolHelpMessages: any
  readonly transitionLightGroups: any
  readonly undoStudioHistory: any
  readonly uniqueFloorName: any
  readonly uniqueLightGroupName: any
  readonly updateCameraPlanes: any
  readonly updateCameraView: any
  readonly updateExternalModelDataset: any
  readonly updateFloorPreviewButtons: any
  readonly updateLightCache: any
  readonly updateModelLoadIndicator: any
  readonly updateRenderStatsHud: any
  readonly updateShadowState: any
  readonly updateSnapIndicator: any
  readonly validateSelectionChange: any
  readonly waitForIdleFrame: any
  readonly waitForStudioInteractionIdle: any
  readonly wallJoinCacheByWall: any
  readonly wallWindowSpan: any
  readonly worldPointForFloor: any
  readonly worldToPlanPoint: any
  readonly writeInspectorGroupCollapseState: any
  readonly writeStoredCustomMaterialStyles: any
  readonly zoomByScale: any
}

export async function waitForStageReady(runtime: StudioAppRuntime) {
  if (!runtime.areLightsEnabled()) return
  runtime.scheduleStudioRender(0)
  const stageReadyDeadline = performance.now() + 1800
  for (
    ;
    runtime.areLightsEnabled() &&
    (!runtime.appCtx.isCacheReady || runtime.appCtx.isFrameDirty || runtime.previewLightCacheCanvasElement.hidden) &&
    performance.now() < stageReadyDeadline;
  )
    await new Promise(requestAnimationFrame)
}

export function jumpWorkflowStep(runtime: StudioAppRuntime, step: string) {
  patchStudioFacadeState({ workflowStep: step })
  if (step === 'background') {
    runtime.importPlanButton?.focus?.()
    runtime.importPlanButton?.click?.()
    return
  }
  if (step === 'scale') {
    runtime.selectStudioTool('scale')
    return
  }
  if (step === 'walls') {
    runtime.selectStudioTool('wall')
    return
  }
  if (step === 'items') {
    try {
      runtime.setAssetCategory?.('home')
    } catch {
      /* 可选注入钩子未提供或抛错：调用方继续后续流程 */
    }
    runtime.selectStudioTool('select')
    return
  }
  if (step === 'lights') {
    try {
      runtime.setAssetCategory?.('light')
    } catch {
      /* 可选注入钩子未提供或抛错：调用方继续后续流程 */
    }
    runtime.selectStudioTool('select')
    return
  }
  if (step === 'export') {
    runtime.openExportPanel()
  }
}
