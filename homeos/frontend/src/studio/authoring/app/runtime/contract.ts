/** 创作态应用运行时的**契约**：`StudioAppRuntime` 的形状 + 少量只依赖它类型的助手。文件名用 `contract` 而不是 `runtime`：它导出的主体是接口（运行时的实现由`app-boot.ts` 装配），叫 `runtime` 会让人以为这里是入口。 */
import { type StudioAppContext } from '../app-context'
import { type defaultViewSettings } from '../../scene/payload/view-settings'
import { type doorTypeCatalog } from '../../scene/payload/scene-payload'
import { patchStudioFacadeState } from '@/studio/engine/facades'
import { nextAnimationFrame } from '@/studio/shared/viewport-transition'

export type BackgroundViewSettings = typeof defaultViewSettings & Record<string, any>

/** 运行时方法边界：各实现模块自行声明参数 / 返回值，此处在契约层集中标注，避免 `any` 在 500+ 个成员上逐行扩散。 */
type RuntimeMethod = (...args: any[]) => any

export interface StudioAppRuntime {
  readonly appCtx: StudioAppContext
  readonly DRAWING_LIGHT_NOTICE_THRESHOLD: number
  readonly INSPECTOR_GROUP_STORAGE_KEY: string
  readonly INSPECTOR_GROUP_TITLE_BY_ARCHITECTURE_KIND: any
  readonly LIGHT_AREA_ORDER_STORAGE_KEY: string
  readonly LIST_DRAG_START_DISTANCE: number
  readonly LIST_DRAG_TOUCH_GIVE_UP_DISTANCE: number
  readonly LIST_DRAG_TOUCH_HOLD_MS: number
  readonly MATERIAL_STYLE_CUSTOM_STORAGE_KEY: string
  readonly StudioApiError: new (...args: any[]) => any
  readonly activateListDrag: RuntimeMethod
  readonly activeDoorType: keyof typeof doorTypeCatalog
  readonly activeToolLabel: any
  readonly addLightModel: RuntimeMethod
  readonly adjustFrameSize: RuntimeMethod
  readonly alignFloorButton: any
  readonly applyAdaptiveQuality: RuntimeMethod
  readonly applyBaseLighting: RuntimeMethod
  readonly applyCameraFocalLength: RuntimeMethod
  readonly applyCameraSnapshot: RuntimeMethod
  readonly applyCameraState: RuntimeMethod
  readonly applyDetailsRatio: RuntimeMethod
  readonly applyExportPreset: RuntimeMethod
  readonly applyListDragDropIndicator: RuntimeMethod
  readonly applyLoadedDraft: RuntimeMethod
  readonly applyOrthoFrame: RuntimeMethod
  readonly applyPanelRatios: RuntimeMethod
  readonly applyPlacementChange: RuntimeMethod
  readonly applyPreviewTransforms: RuntimeMethod
  readonly applySavedLightAreaOrder: RuntimeMethod
  readonly applyStudioHistoryDirection: RuntimeMethod
  readonly applyStudioSaveState: any
  readonly applyWallHeightInput: RuntimeMethod
  readonly applyWallOpacityInput: RuntimeMethod
  readonly applyWallThicknessInput: RuntimeMethod
  readonly scheduleWallApply: (delayMs: number) => void
  readonly areLightsEnabled: RuntimeMethod
  readonly assessRenderBudget: RuntimeMethod
  readonly assetCategoryButtons: any
  readonly assetGridElement: any
  readonly assetHeadingCategoryControls: any
  readonly assetLoaderState: any
  readonly assetSearchEmptyElement: any
  readonly assetSearchInput: any
  readonly autoDiagramComponentId: any
  readonly axisLockedDistance: RuntimeMethod
  readonly backgroundSettings: RuntimeMethod
  readonly baseLightControlInputs: any
  readonly baseLightControlsElement: any
  readonly batchSharedMeshes: RuntimeMethod
  readonly beginLightingPreview: RuntimeMethod
  readonly beginListRowDrag: RuntimeMethod
  readonly boundsFromCorners: RuntimeMethod
  readonly buildArchitectureLayer: RuntimeMethod
  readonly buildCameraUpVector: RuntimeMethod
  readonly buildCourtyardFoundation: RuntimeMethod
  readonly buildExportPreset: RuntimeMethod
  readonly buildFloorAtIndex: RuntimeMethod
  readonly buildFloorsAsync: RuntimeMethod
  readonly buildHandleGeometry: RuntimeMethod
  readonly buildInteriorScene: RuntimeMethod
  readonly buildItemModel: RuntimeMethod
  readonly buildItemsLayer: RuntimeMethod
  readonly buildLayerForFloor: RuntimeMethod
  readonly buildLayerGroup: RuntimeMethod
  readonly buildLightCacheMap: RuntimeMethod
  readonly buildLightsLayer: RuntimeMethod
  readonly buildRugGeometry: RuntimeMethod
  readonly buildSceneLayers: RuntimeMethod
  readonly buildShapesWithHoles: RuntimeMethod
  readonly buildSnapIndex: RuntimeMethod
  readonly buildStudioScene: RuntimeMethod
  readonly cameraFocalLengthControls: any
  readonly cameraModeControls: any
  readonly cameraNearFactor: number
  readonly cameraRotateTopControls: any
  readonly cameraSettings: RuntimeMethod
  readonly cameraViewControls: any
  readonly canRenderScene: RuntimeMethod
  readonly cancelFloorAlign: RuntimeMethod
  readonly cancelPointerDrag: RuntimeMethod
  readonly canvasEmptyElement: any
  readonly canvasToBlob: RuntimeMethod
  readonly captureCameraView: RuntimeMethod
  readonly captureLightSnapshot: RuntimeMethod
  readonly captureOverviewCamera: RuntimeMethod
  readonly capturePreviewTransforms: RuntimeMethod
  readonly captureStudioSnapshot: RuntimeMethod
  readonly captureUndoSnapshot: RuntimeMethod
  readonly classifySelectionScope: RuntimeMethod
  readonly clearDropIndicator: RuntimeMethod
  readonly clearLightGroupDropIndicator: RuntimeMethod
  readonly closeDrawingToolGroups: RuntimeMethod
  readonly cachedWallPolygons: RuntimeMethod
  readonly collectActiveLightEntries: RuntimeMethod
  readonly collectActiveLightGroupKeys: RuntimeMethod
  readonly collectLampEntries: RuntimeMethod
  readonly collectLightSourceSpecs: RuntimeMethod
  readonly collectLightTargetInputs: RuntimeMethod
  readonly collectListDragDropTargets: RuntimeMethod
  readonly collectPatchFloorIds: RuntimeMethod
  readonly collectScenePayload: RuntimeMethod
  readonly collectSelectedExportFiles: RuntimeMethod
  readonly collectSelectedFloors: RuntimeMethod
  readonly collectSelectedPlanItems: RuntimeMethod
  readonly collectShadowCandidates: RuntimeMethod
  readonly collectSharedMaterials: RuntimeMethod
  readonly commitItemMaterialEdit: RuntimeMethod
  readonly composeLightGroupKey: RuntimeMethod
  readonly computeCourtyardBounds: RuntimeMethod
  readonly computeFrameSize: RuntimeMethod
  readonly computeRenderPixelRatio: RuntimeMethod
  readonly computeSceneBounds: RuntimeMethod
  readonly computeSceneExtent: RuntimeMethod
  readonly computeVisibleHeight: RuntimeMethod
  readonly cachedWallIntersections: RuntimeMethod
  readonly configureLightSourcePreview: RuntimeMethod
  readonly countInspectorGroupFields: any
  readonly countMaterialTextures: RuntimeMethod
  readonly createAreaSection: RuntimeMethod
  readonly createFloorMaterial: RuntimeMethod
  readonly createFloorWorldMapper: RuntimeMethod
  readonly createLightGroupRow: RuntimeMethod
  readonly createMaterialSlotRow: RuntimeMethod
  readonly createOrbitControls: RuntimeMethod
  readonly createOutlinePath: RuntimeMethod
  readonly createRugMaterial: RuntimeMethod
  readonly createSceneItem: RuntimeMethod
  /** 把一件「自定义」放进户型。会先按 assetId 注册模型 URL，再在视图中心建物品 —— 少了注册那一步，物品能建出来但画不出任何网格（`user-decoration` 没有程序化兜底几何）。 */
  readonly placeUserDecoration: ((model: { assetId: string; name?: string }) => void) | undefined
  readonly createSelectionRef: RuntimeMethod
  readonly cursorPositionElement: any
  readonly defaultExportHeight: number
  readonly defaultExportWidth: number
  readonly deselectAll: RuntimeMethod
  readonly detailsPanelElement: any
  readonly detailsResizerElement: any
  readonly diagnosticsState: any
  readonly dirtyFloorIdSet: any
  readonly disposeFloorScene: RuntimeMethod
  readonly disposeObjectTree: RuntimeMethod
  readonly disposeShadowAtlas: RuntimeMethod
  readonly disposedMaterialSet: any
  readonly doorMaterialPeerCount: RuntimeMethod
  readonly downloadStudioLocalCopy: RuntimeMethod
  readonly drawGuideSegment: RuntimeMethod
  readonly drawLabelText: RuntimeMethod
  readonly drawPointMarker: RuntimeMethod
  readonly drawingToolSections: any
  readonly effectCache: any
  readonly emitRuntimeDiagnostic: RuntimeMethod
  /** 自然木语启停（贴图预载 + PMREM 环境）：由风格切换调用。 */
  readonly naturalWoodSync: (sceneStyle: string, backgroundTheme?: string) => void
  readonly endStudioGesture: RuntimeMethod
  readonly ensureCalibrationReady: RuntimeMethod
  readonly ensureCustomMaterialStylesLoaded: RuntimeMethod
  readonly ensureExternalModelLoaded: RuntimeMethod
  readonly ensureRenderReady: RuntimeMethod
  readonly ensureSceneRendered: RuntimeMethod
  readonly eventToLocalPoint: RuntimeMethod
  readonly exitWaiterResolvers: any
  readonly expandPolygonOutward: RuntimeMethod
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
  readonly fadeLightsIn: RuntimeMethod
  readonly fadeLightsOut: RuntimeMethod
  readonly fetchStudioApi: RuntimeMethod
  readonly filterAssetList: RuntimeMethod
  readonly finalizeAddedItem: RuntimeMethod
  readonly findLightGroup: RuntimeMethod
  readonly findMaxMaterialTextures: RuntimeMethod
  readonly finishListDrag: RuntimeMethod
  readonly finishModelLoad: RuntimeMethod
  readonly finishPointerDrag: RuntimeMethod
  readonly finishWallButton: any
  readonly fixedCameraViewButton: any
  readonly fixedOverviewViewButton: any
  readonly floorActionMenuElement: any
  readonly floorCameraActionsElement: any
  readonly floorElevationFor: RuntimeMethod
  readonly floorGroupCacheByKey: any
  readonly floorListElement: any
  readonly floorRenameDialogElement: any
  readonly floorRenameInputElement: any
  readonly flushAutosave: RuntimeMethod
  readonly flushGpuQueries: RuntimeMethod
  readonly flushPendingHistory: RuntimeMethod
  readonly formatMeasurement: RuntimeMethod
  readonly formatPresetLabel: RuntimeMethod
  readonly gardenGateItemType: any
  gardenGateSnapCandidate: any
  readonly geometryCacheByKey: any
  /** 材质缓存（历史命名：里面放的是 `MeshStandardMaterial`，不是纹理）。 */
  readonly textureCacheByKey: Map<unknown, unknown>
  readonly getActiveFloor: RuntimeMethod
  readonly getActiveWalls: RuntimeMethod
  readonly getCameraFocalLength: RuntimeMethod
  readonly getCameraMode: RuntimeMethod
  readonly getCameraTopRotation: RuntimeMethod
  readonly getCameraView: RuntimeMethod
  readonly getCanvasSize: RuntimeMethod
  readonly getChargingLightGroups: RuntimeMethod
  readonly getCurrentPreviewScope: RuntimeMethod
  readonly getDefaultSelectionScope: RuntimeMethod
  readonly getLightGroups: RuntimeMethod
  readonly getLocalSaveRevision: RuntimeMethod
  readonly getMaxTextureUnits: RuntimeMethod
  readonly getOrderedFloorList: RuntimeMethod
  readonly getPanelRatioLimits: RuntimeMethod
  readonly getPixelsPerMeter: RuntimeMethod
  readonly getPreviewFloorMode: RuntimeMethod
  readonly getPreviewScopeSelection: RuntimeMethod
  readonly getPreviewSyncMode: RuntimeMethod
  readonly getSceneContentBounds: RuntimeMethod
  readonly getScreenLightGroups: RuntimeMethod
  readonly getSelectedObject: RuntimeMethod
  readonly getStudioSaveStore: RuntimeMethod
  readonly globalWallHeightInput: any
  readonly globalWallOpacityInput: any
  readonly globalWallThicknessInput: any
  readonly handleInteractionEnded: RuntimeMethod
  readonly handleListDragPointerCancel: any
  readonly handleListDragPointerMove: any
  readonly handleListDragPointerUp: any
  readonly handleListDragTouchMove: any
  readonly handleOrbitChange: RuntimeMethod
  readonly handleOrbitEnd: any
  readonly handleOrbitStart: any
  readonly handlePointerUp: RuntimeMethod
  readonly hasPendingSceneWork: RuntimeMethod
  hasShownDrawingLightNotice: any
  readonly hideLightGroupActionMenu: RuntimeMethod
  readonly hideStudioReadonlyBanner: RuntimeMethod
  readonly historyFailureMessage: RuntimeMethod
  readonly historyRedoDepth: RuntimeMethod
  readonly historyUndoDepth: RuntimeMethod
  readonly hitTestHandle: RuntimeMethod
  readonly importCameraPreset: RuntimeMethod
  readonly importPlanButton: any
  readonly inspectorGroupHasVisibleField: RuntimeMethod
  readonly inspectorGroupsElement: any
  readonly instanceTestTypeSet: any
  readonly isAutoDiagramEmbed: any
  readonly isDescendantOfRoot: RuntimeMethod
  readonly isEffectCacheReady: RuntimeMethod
  readonly isEmbedStageMode: any
  readonly isEmbeddedStage: any
  readonly isInteractionBusy: RuntimeMethod
  readonly isLampEnabled: RuntimeMethod
  readonly isPerformanceDiagnostics: any
  readonly isPlanItemVisible: RuntimeMethod
  readonly isRenderStatsTest: any
  readonly isSelectionAllowed: RuntimeMethod
  readonly isSnapEnabled: RuntimeMethod
  readonly isStudioDraftReadonly: RuntimeMethod
  readonly itemTypeButtons: any
  readonly lampsLayerIndex: number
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
  readonly lightTransitionMs: number
  readonly listChargingRows: RuntimeMethod
  readonly listLightGroupRows: RuntimeMethod
  readonly listScreenRows: RuntimeMethod
  readonly loadBackgroundImage: RuntimeMethod
  readonly loadCustomMaterialStyles: RuntimeMethod
  readonly loadModelsForTypes: RuntimeMethod
  readonly makeUniquePresetName: RuntimeMethod
  readonly markDocumentDirty: RuntimeMethod
  readonly marqueeDelta: RuntimeMethod
  readonly materialApplySameButton: any
  readonly materialCacheByKey: any
  readonly materialCoverageSummary: RuntimeMethod
  readonly materialEditModelType: RuntimeMethod
  readonly materialFieldsElement: any
  readonly materialLoadOptionsForItem: RuntimeMethod
  readonly materialResetAllButton: any
  readonly materialSameModelPeerCount: RuntimeMethod
  readonly materialSameModelPeerRecords: RuntimeMethod
  readonly materialSavePresetButton: any
  readonly materialSlotGroupsElement: any
  readonly materialSlotListElement: any
  readonly materialSlotMetaText: RuntimeMethod
  readonly materialSlotPanelSignatureFor: RuntimeMethod
  readonly materialStyleDeleteButton: any
  readonly materialStyleFieldElement: any
  readonly materialStyleStripElement: any
  readonly materialStyleSwatchColors: RuntimeMethod
  readonly materialSummaryElement: any
  readonly maxCameraNear: number
  readonly maxFrameSampleCount: number
  readonly maxPendingGpuQueries: number
  readonly maxPrecompileBatchSize: number
  readonly maybeShowDrawingLightNotice: RuntimeMethod
  readonly mergeStaticItemMeshes: RuntimeMethod
  readonly minCameraNear: number
  readonly modelLoadingStatusElement: any
  readonly modelPresentationState: any
  readonly modelTypeForItem: RuntimeMethod
  readonly moveAreaRow: RuntimeMethod
  readonly moveFloorRow: RuntimeMethod
  readonly moveLightGroupToArea: RuntimeMethod
  readonly needsMotionPresentation: RuntimeMethod
  readonly notifyStudioDraftLoadFailure: RuntimeMethod
  readonly openExportDialog: RuntimeMethod
  readonly openExportPanel: RuntimeMethod
  readonly openLightingDialog: RuntimeMethod
  readonly optimizedItemKeySet: any
  readonly overlayCanvasElement: any
  readonly overlayCanvasRenderer: any
  readonly overviewCameraActionsElement: any
  pendingHistoryScene: any
  readonly persistLightAreaOrder: RuntimeMethod
  readonly planCanvasElement: any
  readonly planCanvasRenderer: any
  readonly planLabelAccentColor: RuntimeMethod
  readonly planLightPrecompileBatches: RuntimeMethod
  readonly planPainter: any
  readonly planStageElement: any
  readonly planToScreen: RuntimeMethod
  readonly planToWorldPoint: RuntimeMethod
  readonly positionLightFromAngles: RuntimeMethod
  readonly precompiledMaterialKeySet: any
  readonly preloadDefaultModels: RuntimeMethod
  readonly prepareExportRender: RuntimeMethod
  readonly prepareFreeCameraCapture: RuntimeMethod
  readonly prepareShadowAtlas: RuntimeMethod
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
  readonly previewTransformContext: RuntimeMethod
  readonly primeHistorySnapshot: RuntimeMethod
  readonly projectItemAnchor: RuntimeMethod
  readonly projectNameElement: any
  readonly publishModelLoadState: RuntimeMethod
  readonly publishRenderStats: RuntimeMethod
  readonly pushBoundedSample: RuntimeMethod
  readonly pushUndoEntry: RuntimeMethod
  readonly readSavedLightAreaOrder: RuntimeMethod
  readonly readStoredCustomMaterialStyles: RuntimeMethod
  readonly rebuildFloorLayers: RuntimeMethod
  readonly rebuildWallIndex: RuntimeMethod
  readonly recordSaveConflict: RuntimeMethod
  readonly recordSaveConflictFromServer: RuntimeMethod
  readonly refreshAfterHistoryChange: RuntimeMethod
  readonly refreshBackground: RuntimeMethod
  readonly refreshBaseLighting: RuntimeMethod
  readonly refreshCanvasSizeUi: RuntimeMethod
  readonly refreshExitDialogButtons: RuntimeMethod
  readonly refreshFloorControls: RuntimeMethod
  readonly refreshLightPreviewButton: any
  readonly refreshPreviewButton: any
  readonly refreshPreviewScene: RuntimeMethod
  readonly refreshPreviewSync: RuntimeMethod
  readonly refreshSceneRender: RuntimeMethod
  readonly refreshSceneSyncLightingDerived: any
  readonly refreshScopeItems: RuntimeMethod
  readonly refreshSelection: RuntimeMethod
  readonly refreshStudioUi: RuntimeMethod
  readonly refreshStudioUiInner: RuntimeMethod
  readonly refreshStudioView: RuntimeMethod
  /** 工作区主视图条刷新（切层 / 切全楼后更新提示）。 */
  readonly refreshWorkspaceView: () => void
  readonly removePlanButton: any
  readonly renderCacheWriter: any
  readonly renderExportImage: RuntimeMethod
  readonly renderExportLayers: RuntimeMethod
  readonly renderExportPresetSlots: RuntimeMethod
  readonly renderFloorList: RuntimeMethod
  readonly renderMaterialSlotGroupChips: RuntimeMethod
  readonly renderMaterialSlotPanel: RuntimeMethod
  readonly renderStudioFrame: RuntimeMethod
  readonly renderStudioReadonlyBanner: RuntimeMethod
  readonly requestSceneRebuild: RuntimeMethod
  readonly requestSceneRender: RuntimeMethod
  readonly requestStudioRender: RuntimeMethod
  readonly resetFrameSamples: RuntimeMethod
  readonly resetPlanInteraction: RuntimeMethod
  readonly resetView: RuntimeMethod
  /** 按当前 `#plan-stage` 的 DOM 尺寸重设画布（切换工作区主视图后必须先量再适应）。 */
  readonly resizePlanStage: () => void
  readonly resizeRenderCanvas: RuntimeMethod
  readonly resizeStudioRenderer: RuntimeMethod
  readonly resolveFloorDefaultGroup: RuntimeMethod
  readonly resolveFrameSize: RuntimeMethod
  readonly resolveLightGroup: RuntimeMethod
  readonly resolveOverwriteChoice: RuntimeMethod
  readonly resolvePixelRatio: RuntimeMethod
  readonly resolvePreviewScope: RuntimeMethod
  readonly restoreLightVisibility: RuntimeMethod
  readonly retryStudioDraftLoad: RuntimeMethod
  readonly rotateLocalPoint: RuntimeMethod
  readonly flushStudioSaveOnce: RuntimeMethod
  readonly saveConflictDialogElement: any
  readonly saveExportPreset: RuntimeMethod
  readonly saveStateElement: any
  readonly saveWaiterResolvers: any
  readonly sceneCountsElement: any
  sceneSyncSinceKey: any
  readonly scheduleAutosave: RuntimeMethod
  readonly scheduleDragUpdate: RuntimeMethod
  readonly scheduleExternalPrecompile: RuntimeMethod
  readonly scheduleLightPrecompile: RuntimeMethod
  readonly scheduleModelLoadFlush: RuntimeMethod
  readonly schedulePointerMove: RuntimeMethod
  readonly scheduleStudioRender: RuntimeMethod
  readonly screenToPlan: RuntimeMethod
  readonly screenToPlanPoint: RuntimeMethod
  readonly selectElement: RuntimeMethod
  readonly selectFloor: RuntimeMethod
  readonly selectPreviewFloor: RuntimeMethod
  readonly selectSceneObject: RuntimeMethod
  readonly selectStudioTool: RuntimeMethod
  readonly selectedMaterialEditTarget: RuntimeMethod
  readonly setAssetCategory: RuntimeMethod
  readonly setCameraMode: RuntimeMethod
  readonly setCameraView: RuntimeMethod
  readonly setDrawingToolGroupOpen: RuntimeMethod
  readonly setFadeOverlay: RuntimeMethod
  readonly setItemMaterialStyle: RuntimeMethod
  readonly setMaterialSlotGroupFilter: RuntimeMethod
  readonly setPreviewScope: RuntimeMethod
  readonly settleStudioSaveResult: RuntimeMethod
  readonly setupSceneShadows: RuntimeMethod
  readonly shouldDeferSceneWork: RuntimeMethod
  shouldForceEffectFrame: any
  readonly shouldSuspendSceneWork: RuntimeMethod
  shouldTrimSharedGeometry: any
  readonly showConflictDialog: RuntimeMethod
  readonly showFloorActionMenu: RuntimeMethod
  readonly showLightGroupActionMenu: RuntimeMethod
  readonly showSaveState: RuntimeMethod
  readonly showToast: RuntimeMethod
  readonly snapIndicatorElement: any
  readonly snapSettingControls: any
  readonly snapSettingsPanel: any
  readonly snapSettingsToggleButton: any
  readonly snapToggleButton: any
  readonly snapToggleStateElement: any
  readonly snapToleranceInput: any
  readonly snapToleranceValueElement: any
  readonly stageLoadTiming: RuntimeMethod
  readonly stateViewportAspectGetCanvasSize: RuntimeMethod
  readonly storeFixedCameraView: RuntimeMethod
  readonly studioBackLinkElement: any
  readonly studioBoxMeshDeps: RuntimeMethod
  readonly studioDocumentDeps: RuntimeMethod
  readonly studioDocumentStore: any
  studioDraftReadonly: any
  readonly studioDraftRepository: any
  readonly studioExitDialogElement: any
  readonly studioExitDiscardButton: any
  readonly studioExitSaveButton: any
  readonly studioExportLayerDeps: RuntimeMethod
  readonly studioHistoryStore: any
  readonly studioItemModelDeps: RuntimeMethod
  readonly studioPlanItemDrawingDeps: RuntimeMethod
  studioReadonlyBannerElement: any
  readonly studioReflectionDetailMode: any
  studioSaveStore: any
  readonly studioShellElement: any
  readonly studioStaticItemMeshesDeps: RuntimeMethod
  readonly studioWallsDeps: RuntimeMethod
  readonly syncAreaAssignOptions: RuntimeMethod
  readonly syncBaseLightingControls: RuntimeMethod
  readonly syncCameraFocalLengthControl: RuntimeMethod
  readonly syncCameraModeControls: RuntimeMethod
  readonly syncCameraViewControls: RuntimeMethod
  readonly syncCanvasSizeInputs: RuntimeMethod
  readonly syncChargingLayers: RuntimeMethod
  readonly syncDraftPayloadAfterSave: RuntimeMethod
  readonly syncDrawingToolGroupStates: RuntimeMethod
  readonly syncExportControls: RuntimeMethod
  readonly syncFloorGroups: RuntimeMethod
  readonly syncGlobalControls: RuntimeMethod
  readonly syncInspectorGroups: RuntimeMethod
  readonly syncLightCache: RuntimeMethod
  readonly syncLightGroupList: RuntimeMethod
  readonly syncLightTargetGroups: RuntimeMethod
  readonly syncMaterialStyleStrip: RuntimeMethod
  readonly syncScreenLayers: RuntimeMethod
  readonly syncSnapControls: RuntimeMethod
  readonly syncStudioClipboardFacade: () => void
  readonly syncStudioHistoryFacade: RuntimeMethod
  readonly toggleAreaExpanded: RuntimeMethod
  readonly toggleBackgroundButton: any
  readonly toggleFloorEdgeButton: any
  readonly toolButtons: any
  readonly toolHelpElement: any
  readonly toolHelpMessages: any
  readonly transitionLightGroups: RuntimeMethod
  readonly undoStudioHistory: any
  readonly uniqueFloorName: RuntimeMethod
  readonly uniqueLightGroupName: RuntimeMethod
  readonly updateCameraPlanes: RuntimeMethod
  readonly updateCameraView: RuntimeMethod
  readonly updateExternalModelDataset: RuntimeMethod
  readonly updateFloorPreviewButtons: RuntimeMethod
  readonly updateLightCache: RuntimeMethod
  readonly updateModelLoadIndicator: RuntimeMethod
  readonly updateRenderStatsHud: RuntimeMethod
  readonly updateShadowState: RuntimeMethod
  readonly updateSnapIndicator: RuntimeMethod
  readonly validateSelectionChange: RuntimeMethod
  readonly waitForIdleFrame: RuntimeMethod
  readonly waitForStudioInteractionIdle: RuntimeMethod
  readonly wallJoinCacheByWall: any
  readonly wallWindowSpan: RuntimeMethod
  readonly worldPointForFloor: RuntimeMethod
  readonly worldToPlanPoint: RuntimeMethod
  readonly writeInspectorGroupCollapseState: RuntimeMethod
  readonly writeStoredCustomMaterialStyles: RuntimeMethod
  readonly zoomByScale: RuntimeMethod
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
    await nextAnimationFrame()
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
