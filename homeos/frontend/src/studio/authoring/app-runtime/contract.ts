/**
 * 创作态应用运行时的**契约**：`StudioAppRuntime` 的形状 + 少量只依赖它类型的助手。
 *
 * 文件名用 `contract` 而不是 `runtime`：它导出的主体是接口（运行时的实现由
 * `app-boot.ts` 装配），叫 `runtime` 会让人以为这里是入口。
 */
import { type StudioAppContext } from '../app-context'
import { type defaultViewSettings } from '../scene/payload/view-settings'
import { type doorTypeCatalog } from '../scene/payload/scene-payload'
import { patchStudioFacadeState } from '@/studio/engine/facades'

export type BackgroundViewSettings = typeof defaultViewSettings & Record<string, any>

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
  readonly activateListDrag: (...args: any[]) => any
  readonly activeDoorType: keyof typeof doorTypeCatalog
  readonly activeToolLabel: any
  readonly addLightModel: (...args: any[]) => any
  readonly adjustFrameSize: (...args: any[]) => any
  readonly alignFloorButton: any
  readonly applyAdaptiveQuality: (...args: any[]) => any
  readonly applyBaseLighting: (...args: any[]) => any
  readonly applyCameraFocalLength: (...args: any[]) => any
  readonly applyCameraSnapshot: (...args: any[]) => any
  readonly applyCameraState: (...args: any[]) => any
  readonly applyDetailsRatio: (...args: any[]) => any
  readonly applyExportPreset: (...args: any[]) => any
  readonly applyListDragDropIndicator: (...args: any[]) => any
  readonly applyLoadedDraft: (...args: any[]) => any
  readonly applyOrthoFrame: (...args: any[]) => any
  readonly applyPanelRatios: (...args: any[]) => any
  readonly applyPlacementChange: (...args: any[]) => any
  readonly applyPreviewTransforms: (...args: any[]) => any
  readonly applySavedLightAreaOrder: (...args: any[]) => any
  readonly applyStudioHistoryDirection: (...args: any[]) => any
  readonly applyStudioSaveState: any
  readonly applyWallHeightInput: (...args: any[]) => any
  readonly applyWallOpacityInput: (...args: any[]) => any
  readonly applyWallThicknessInput: (...args: any[]) => any
  readonly scheduleWallApply: (delayMs: number) => void
  readonly areLightsEnabled: (...args: any[]) => any
  readonly assessRenderBudget: (...args: any[]) => any
  readonly assetCategoryButtons: any
  readonly assetGridElement: any
  readonly assetHeadingCategoryControls: any
  readonly assetLoaderState: any
  readonly assetSearchEmptyElement: any
  readonly assetSearchInput: any
  readonly autoDiagramComponentId: any
  readonly axisLockedDistance: (...args: any[]) => any
  readonly backgroundSettings: (...args: any[]) => any
  readonly baseLightControlInputs: any
  readonly baseLightControlsElement: any
  readonly batchSharedMeshes: (...args: any[]) => any
  readonly beginLightingPreview: (...args: any[]) => any
  readonly beginListRowDrag: (...args: any[]) => any
  readonly boundsFromCorners: (...args: any[]) => any
  readonly buildArchitectureLayer: (...args: any[]) => any
  readonly buildCameraUpVector: (...args: any[]) => any
  readonly buildCourtyardFoundation: (...args: any[]) => any
  readonly buildExportPreset: (...args: any[]) => any
  readonly buildFloorAtIndex: (...args: any[]) => any
  readonly buildFloorsAsync: (...args: any[]) => any
  readonly buildHandleGeometry: (...args: any[]) => any
  readonly buildInteriorScene: (...args: any[]) => any
  readonly buildItemModel: (...args: any[]) => any
  readonly buildItemsLayer: (...args: any[]) => any
  readonly buildLayerForFloor: (...args: any[]) => any
  readonly buildLayerGroup: (...args: any[]) => any
  readonly buildLightCacheMap: (...args: any[]) => any
  readonly buildLightsLayer: (...args: any[]) => any
  readonly buildRugGeometry: (...args: any[]) => any
  readonly buildSceneLayers: (...args: any[]) => any
  readonly buildShapesWithHoles: (...args: any[]) => any
  readonly buildSnapIndex: (...args: any[]) => any
  readonly buildStudioScene: (...args: any[]) => any
  readonly cameraFocalLengthControls: any
  readonly cameraModeControls: any
  readonly cameraNearFactor: number
  readonly cameraRotateTopControls: any
  readonly cameraSettings: (...args: any[]) => any
  readonly cameraViewControls: any
  readonly canRenderScene: (...args: any[]) => any
  readonly cancelFloorAlign: (...args: any[]) => any
  readonly cancelPointerDrag: (...args: any[]) => any
  readonly canvasEmptyElement: any
  readonly canvasToBlob: (...args: any[]) => any
  readonly captureCameraView: (...args: any[]) => any
  readonly captureLightSnapshot: (...args: any[]) => any
  readonly captureOverviewCamera: (...args: any[]) => any
  readonly capturePreviewTransforms: (...args: any[]) => any
  readonly captureStudioSnapshot: (...args: any[]) => any
  readonly captureUndoSnapshot: (...args: any[]) => any
  readonly classifySelectionScope: (...args: any[]) => any
  readonly clearDropIndicator: (...args: any[]) => any
  readonly clearLightGroupDropIndicator: (...args: any[]) => any
  readonly closeDrawingToolGroups: (...args: any[]) => any
  readonly cachedWallPolygons: (...args: any[]) => any
  readonly collectActiveLightEntries: (...args: any[]) => any
  readonly collectActiveLightGroupKeys: (...args: any[]) => any
  readonly collectLampEntries: (...args: any[]) => any
  readonly collectLightSourceSpecs: (...args: any[]) => any
  readonly collectLightTargetInputs: (...args: any[]) => any
  readonly collectListDragDropTargets: (...args: any[]) => any
  readonly collectPatchFloorIds: (...args: any[]) => any
  readonly collectScenePayload: (...args: any[]) => any
  readonly collectSelectedExportFiles: (...args: any[]) => any
  readonly collectSelectedFloors: (...args: any[]) => any
  readonly collectSelectedPlanItems: (...args: any[]) => any
  readonly collectShadowCandidates: (...args: any[]) => any
  readonly collectSharedMaterials: (...args: any[]) => any
  readonly commitItemMaterialEdit: (...args: any[]) => any
  readonly composeLightGroupKey: (...args: any[]) => any
  readonly computeCourtyardBounds: (...args: any[]) => any
  readonly computeFrameSize: (...args: any[]) => any
  readonly computeRenderPixelRatio: (...args: any[]) => any
  readonly computeSceneBounds: (...args: any[]) => any
  readonly computeSceneExtent: (...args: any[]) => any
  readonly computeVisibleHeight: (...args: any[]) => any
  readonly cachedWallIntersections: (...args: any[]) => any
  readonly configureLightSourcePreview: (...args: any[]) => any
  readonly countInspectorGroupFields: any
  readonly countMaterialTextures: (...args: any[]) => any
  readonly createAreaSection: (...args: any[]) => any
  readonly createFloorMaterial: (...args: any[]) => any
  readonly createFloorWorldMapper: (...args: any[]) => any
  readonly createLightGroupRow: (...args: any[]) => any
  readonly createMaterialSlotRow: (...args: any[]) => any
  readonly createOrbitControls: (...args: any[]) => any
  readonly createOutlinePath: (...args: any[]) => any
  readonly createRugMaterial: (...args: any[]) => any
  readonly createSceneItem: (...args: any[]) => any
  /**
   * 把一件「自定义」放进户型。
   *
   * 会先按 assetId 注册模型 URL，再在视图中心建物品 —— 少了注册那一步，
   * 物品能建出来但画不出任何网格（`user-decoration` 没有程序化兜底几何）。
   */
  readonly placeUserDecoration: ((model: { assetId: string; name?: string }) => void) | undefined
  readonly createSelectionRef: (...args: any[]) => any
  readonly cursorPositionElement: any
  readonly defaultExportHeight: number
  readonly defaultExportWidth: number
  readonly deselectAll: (...args: any[]) => any
  readonly detailsPanelElement: any
  readonly detailsResizerElement: any
  readonly diagnosticsState: any
  readonly dirtyFloorIdSet: any
  readonly disposeFloorScene: (...args: any[]) => any
  readonly disposeObjectTree: (...args: any[]) => any
  readonly disposeShadowAtlas: (...args: any[]) => any
  readonly disposedMaterialSet: any
  readonly doorMaterialPeerCount: (...args: any[]) => any
  readonly downloadStudioLocalCopy: (...args: any[]) => any
  readonly drawGuideSegment: (...args: any[]) => any
  readonly drawLabelText: (...args: any[]) => any
  readonly drawPointMarker: (...args: any[]) => any
  readonly drawingToolSections: any
  readonly effectCache: any
  readonly emitRuntimeDiagnostic: (...args: any[]) => any
  /** 自然木语启停（贴图预载 + PMREM 环境）：由风格切换调用。 */
  readonly naturalWoodSync: (sceneStyle: string, backgroundTheme?: string) => void
  readonly endStudioGesture: (...args: any[]) => any
  readonly ensureCalibrationReady: (...args: any[]) => any
  readonly ensureCustomMaterialStylesLoaded: (...args: any[]) => any
  readonly ensureExternalModelLoaded: (...args: any[]) => any
  readonly ensureRenderReady: (...args: any[]) => any
  readonly ensureSceneRendered: (...args: any[]) => any
  readonly eventToLocalPoint: (...args: any[]) => any
  readonly exitWaiterResolvers: any
  readonly expandPolygonOutward: (...args: any[]) => any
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
  readonly fadeLightsIn: (...args: any[]) => any
  readonly fadeLightsOut: (...args: any[]) => any
  readonly fetchStudioApi: (...args: any[]) => any
  readonly filterAssetList: (...args: any[]) => any
  readonly finalizeAddedItem: (...args: any[]) => any
  readonly findLightGroup: (...args: any[]) => any
  readonly findMaxMaterialTextures: (...args: any[]) => any
  readonly finishListDrag: (...args: any[]) => any
  readonly finishModelLoad: (...args: any[]) => any
  readonly finishPointerDrag: (...args: any[]) => any
  readonly finishWallButton: any
  readonly fixedCameraViewButton: any
  readonly fixedOverviewViewButton: any
  readonly floorActionMenuElement: any
  readonly floorCameraActionsElement: any
  readonly floorElevationFor: (...args: any[]) => any
  readonly floorGroupCacheByKey: any
  readonly floorListElement: any
  readonly floorRenameDialogElement: any
  readonly floorRenameInputElement: any
  readonly flushAutosave: (...args: any[]) => any
  readonly flushGpuQueries: (...args: any[]) => any
  readonly flushPendingHistory: (...args: any[]) => any
  readonly formatMeasurement: (...args: any[]) => any
  readonly formatPresetLabel: (...args: any[]) => any
  readonly gardenGateItemType: any
  gardenGateSnapCandidate: any
  readonly geometryCacheByKey: any
  /** 材质缓存（历史命名：里面放的是 `MeshStandardMaterial`，不是纹理）。 */
  readonly textureCacheByKey: Map<unknown, unknown>
  readonly getActiveFloor: (...args: any[]) => any
  readonly getActiveWalls: (...args: any[]) => any
  readonly getCameraFocalLength: (...args: any[]) => any
  readonly getCameraMode: (...args: any[]) => any
  readonly getCameraTopRotation: (...args: any[]) => any
  readonly getCameraView: (...args: any[]) => any
  readonly getCanvasSize: (...args: any[]) => any
  readonly getChargingLightGroups: (...args: any[]) => any
  readonly getCurrentPreviewScope: (...args: any[]) => any
  readonly getDefaultSelectionScope: (...args: any[]) => any
  readonly getLightGroups: (...args: any[]) => any
  readonly getLocalSaveRevision: (...args: any[]) => any
  readonly getMaxTextureUnits: (...args: any[]) => any
  readonly getOrderedFloorList: (...args: any[]) => any
  readonly getPanelRatioLimits: (...args: any[]) => any
  readonly getPixelsPerMeter: (...args: any[]) => any
  readonly getPreviewFloorMode: (...args: any[]) => any
  readonly getPreviewScopeSelection: (...args: any[]) => any
  readonly getPreviewSyncMode: (...args: any[]) => any
  readonly getSceneContentBounds: (...args: any[]) => any
  readonly getScreenLightGroups: (...args: any[]) => any
  readonly getSelectedObject: (...args: any[]) => any
  readonly getStudioSaveStore: (...args: any[]) => any
  readonly globalWallHeightInput: any
  readonly globalWallOpacityInput: any
  readonly globalWallThicknessInput: any
  readonly handleInteractionEnded: (...args: any[]) => any
  readonly handleListDragPointerCancel: any
  readonly handleListDragPointerMove: any
  readonly handleListDragPointerUp: any
  readonly handleListDragTouchMove: any
  readonly handleOrbitChange: (...args: any[]) => any
  readonly handleOrbitEnd: any
  readonly handleOrbitStart: any
  readonly handlePointerUp: (...args: any[]) => any
  readonly hasPendingSceneWork: (...args: any[]) => any
  hasShownDrawingLightNotice: any
  readonly hideLightGroupActionMenu: (...args: any[]) => any
  readonly hideStudioReadonlyBanner: (...args: any[]) => any
  readonly historyFailureMessage: (...args: any[]) => any
  readonly historyRedoDepth: (...args: any[]) => any
  readonly historyUndoDepth: (...args: any[]) => any
  readonly hitTestHandle: (...args: any[]) => any
  readonly importCameraPreset: (...args: any[]) => any
  readonly importPlanButton: any
  readonly inspectorGroupHasVisibleField: (...args: any[]) => any
  readonly inspectorGroupsElement: any
  readonly instanceTestTypeSet: any
  readonly isAutoDiagramEmbed: any
  readonly isDescendantOfRoot: (...args: any[]) => any
  readonly isEffectCacheReady: (...args: any[]) => any
  readonly isEmbedStageMode: any
  readonly isEmbeddedStage: any
  readonly isInteractionBusy: (...args: any[]) => any
  readonly isLampEnabled: (...args: any[]) => any
  readonly isPerformanceDiagnostics: any
  readonly isPlanItemVisible: (...args: any[]) => any
  readonly isRenderStatsTest: any
  readonly isSelectionAllowed: (...args: any[]) => any
  readonly isSnapEnabled: (...args: any[]) => any
  readonly isStudioDraftReadonly: (...args: any[]) => any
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
  readonly listChargingRows: (...args: any[]) => any
  readonly listLightGroupRows: (...args: any[]) => any
  readonly listScreenRows: (...args: any[]) => any
  readonly loadBackgroundImage: (...args: any[]) => any
  readonly loadCustomMaterialStyles: (...args: any[]) => any
  readonly loadModelsForTypes: (...args: any[]) => any
  readonly makeUniquePresetName: (...args: any[]) => any
  readonly markDocumentDirty: (...args: any[]) => any
  readonly marqueeDelta: (...args: any[]) => any
  readonly materialApplySameButton: any
  readonly materialCacheByKey: any
  readonly materialCoverageSummary: (...args: any[]) => any
  readonly materialEditModelType: (...args: any[]) => any
  readonly materialFieldsElement: any
  readonly materialLoadOptionsForItem: (...args: any[]) => any
  readonly materialResetAllButton: any
  readonly materialSameModelPeerCount: (...args: any[]) => any
  readonly materialSameModelPeerRecords: (...args: any[]) => any
  readonly materialSavePresetButton: any
  readonly materialSlotGroupsElement: any
  readonly materialSlotListElement: any
  readonly materialSlotMetaText: (...args: any[]) => any
  readonly materialSlotPanelSignatureFor: (...args: any[]) => any
  readonly materialStyleDeleteButton: any
  readonly materialStyleFieldElement: any
  readonly materialStyleStripElement: any
  readonly materialStyleSwatchColors: (...args: any[]) => any
  readonly materialSummaryElement: any
  readonly maxCameraNear: number
  readonly maxFrameSampleCount: number
  readonly maxPendingGpuQueries: number
  readonly maxPrecompileBatchSize: number
  readonly maybeShowDrawingLightNotice: (...args: any[]) => any
  readonly mergeStaticItemMeshes: (...args: any[]) => any
  readonly minCameraNear: number
  readonly modelLoadingStatusElement: any
  readonly modelPresentationState: any
  readonly modelTypeForItem: (...args: any[]) => any
  readonly moveAreaRow: (...args: any[]) => any
  readonly moveFloorRow: (...args: any[]) => any
  readonly moveLightGroupToArea: (...args: any[]) => any
  readonly needsMotionPresentation: (...args: any[]) => any
  readonly notifyStudioDraftLoadFailure: (...args: any[]) => any
  readonly openExportDialog: (...args: any[]) => any
  readonly openExportPanel: (...args: any[]) => any
  readonly openLightingDialog: (...args: any[]) => any
  readonly optimizedItemKeySet: any
  readonly overlayCanvasElement: any
  readonly overlayCanvasRenderer: any
  readonly overviewCameraActionsElement: any
  pendingHistoryScene: any
  readonly persistLightAreaOrder: (...args: any[]) => any
  readonly planCanvasElement: any
  readonly planCanvasRenderer: any
  readonly planLabelAccentColor: (...args: any[]) => any
  readonly planLightPrecompileBatches: (...args: any[]) => any
  readonly planPainter: any
  readonly planStageElement: any
  readonly planToScreen: (...args: any[]) => any
  readonly planToWorldPoint: (...args: any[]) => any
  readonly positionLightFromAngles: (...args: any[]) => any
  readonly precompiledMaterialKeySet: any
  readonly preloadDefaultModels: (...args: any[]) => any
  readonly prepareExportRender: (...args: any[]) => any
  readonly prepareFreeCameraCapture: (...args: any[]) => any
  readonly prepareShadowAtlas: (...args: any[]) => any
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
  readonly previewTransformContext: (...args: any[]) => any
  readonly primeHistorySnapshot: (...args: any[]) => any
  readonly projectItemAnchor: (...args: any[]) => any
  readonly projectNameElement: any
  readonly publishModelLoadState: (...args: any[]) => any
  readonly publishRenderStats: (...args: any[]) => any
  readonly pushBoundedSample: (...args: any[]) => any
  readonly pushUndoEntry: (...args: any[]) => any
  readonly readSavedLightAreaOrder: (...args: any[]) => any
  readonly readStoredCustomMaterialStyles: (...args: any[]) => any
  readonly rebuildFloorLayers: (...args: any[]) => any
  readonly rebuildWallIndex: (...args: any[]) => any
  readonly recordSaveConflict: (...args: any[]) => any
  readonly recordSaveConflictFromServer: (...args: any[]) => any
  readonly refreshAfterHistoryChange: (...args: any[]) => any
  readonly refreshBackground: (...args: any[]) => any
  readonly refreshBaseLighting: (...args: any[]) => any
  readonly refreshCanvasSizeUi: (...args: any[]) => any
  readonly refreshExitDialogButtons: (...args: any[]) => any
  readonly refreshFloorControls: (...args: any[]) => any
  readonly refreshLightPreviewButton: any
  readonly refreshPreviewButton: any
  readonly refreshPreviewScene: (...args: any[]) => any
  readonly refreshPreviewSync: (...args: any[]) => any
  readonly refreshSceneRender: (...args: any[]) => any
  readonly refreshSceneSyncLightingDerived: any
  readonly refreshScopeItems: (...args: any[]) => any
  readonly refreshSelection: (...args: any[]) => any
  readonly refreshStudioUi: (...args: any[]) => any
  readonly refreshStudioUiInner: (...args: any[]) => any
  readonly refreshStudioView: (...args: any[]) => any
  /** 工作区主视图条刷新（切层 / 切全楼后更新提示）。 */
  readonly refreshWorkspaceView: () => void
  readonly removePlanButton: any
  readonly renderCacheWriter: any
  readonly renderExportImage: (...args: any[]) => any
  readonly renderExportLayers: (...args: any[]) => any
  readonly renderExportPresetSlots: (...args: any[]) => any
  readonly renderFloorList: (...args: any[]) => any
  readonly renderMaterialSlotGroupChips: (...args: any[]) => any
  readonly renderMaterialSlotPanel: (...args: any[]) => any
  readonly renderStudioFrame: (...args: any[]) => any
  readonly renderStudioReadonlyBanner: (...args: any[]) => any
  readonly requestSceneRebuild: (...args: any[]) => any
  readonly requestSceneRender: (...args: any[]) => any
  readonly requestStudioRender: (...args: any[]) => any
  readonly resetFrameSamples: (...args: any[]) => any
  readonly resetPlanInteraction: (...args: any[]) => any
  readonly resetView: (...args: any[]) => any
  /** 按当前 `#plan-stage` 的 DOM 尺寸重设画布（切换工作区主视图后必须先量再适应）。 */
  readonly resizePlanStage: () => void
  readonly resizeRenderCanvas: (...args: any[]) => any
  readonly resizeStudioRenderer: (...args: any[]) => any
  readonly resolveFloorDefaultGroup: (...args: any[]) => any
  readonly resolveFrameSize: (...args: any[]) => any
  readonly resolveLightGroup: (...args: any[]) => any
  readonly resolveOverwriteChoice: (...args: any[]) => any
  readonly resolvePixelRatio: (...args: any[]) => any
  readonly resolvePreviewScope: (...args: any[]) => any
  readonly restoreLightVisibility: (...args: any[]) => any
  readonly retryStudioDraftLoad: (...args: any[]) => any
  readonly rotateLocalPoint: (...args: any[]) => any
  readonly flushStudioSaveOnce: (...args: any[]) => any
  readonly saveConflictDialogElement: any
  readonly saveExportPreset: (...args: any[]) => any
  readonly saveStateElement: any
  readonly saveWaiterResolvers: any
  readonly sceneCountsElement: any
  sceneSyncSinceKey: any
  readonly scheduleAutosave: (...args: any[]) => any
  readonly scheduleDragUpdate: (...args: any[]) => any
  readonly scheduleExternalPrecompile: (...args: any[]) => any
  readonly scheduleLightPrecompile: (...args: any[]) => any
  readonly scheduleModelLoadFlush: (...args: any[]) => any
  readonly schedulePointerMove: (...args: any[]) => any
  readonly scheduleStudioRender: (...args: any[]) => any
  readonly screenToPlan: (...args: any[]) => any
  readonly screenToPlanPoint: (...args: any[]) => any
  readonly selectElement: (...args: any[]) => any
  readonly selectFloor: (...args: any[]) => any
  readonly selectPreviewFloor: (...args: any[]) => any
  readonly selectSceneObject: (...args: any[]) => any
  readonly selectStudioTool: (...args: any[]) => any
  readonly selectedMaterialEditTarget: (...args: any[]) => any
  readonly setAssetCategory: (...args: any[]) => any
  readonly setCameraMode: (...args: any[]) => any
  readonly setCameraView: (...args: any[]) => any
  readonly setDrawingToolGroupOpen: (...args: any[]) => any
  readonly setFadeOverlay: (...args: any[]) => any
  readonly setItemMaterialStyle: (...args: any[]) => any
  readonly setMaterialSlotGroupFilter: (...args: any[]) => any
  readonly setPreviewScope: (...args: any[]) => any
  readonly settleStudioSaveResult: (...args: any[]) => any
  readonly setupSceneShadows: (...args: any[]) => any
  readonly shouldDeferSceneWork: (...args: any[]) => any
  shouldForceEffectFrame: any
  readonly shouldSuspendSceneWork: (...args: any[]) => any
  shouldTrimSharedGeometry: any
  readonly showConflictDialog: (...args: any[]) => any
  readonly showFloorActionMenu: (...args: any[]) => any
  readonly showLightGroupActionMenu: (...args: any[]) => any
  readonly showSaveState: (...args: any[]) => any
  readonly showToast: (...args: any[]) => any
  readonly snapIndicatorElement: any
  readonly snapSettingControls: any
  readonly snapSettingsPanel: any
  readonly snapSettingsToggleButton: any
  readonly snapToggleButton: any
  readonly snapToggleStateElement: any
  readonly snapToleranceInput: any
  readonly snapToleranceValueElement: any
  readonly stageLoadTiming: (...args: any[]) => any
  readonly stateViewportAspectGetCanvasSize: (...args: any[]) => any
  readonly storeFixedCameraView: (...args: any[]) => any
  readonly studioBackLinkElement: any
  readonly studioBoxMeshDeps: (...args: any[]) => any
  readonly studioDocumentDeps: (...args: any[]) => any
  readonly studioDocumentStore: any
  studioDraftReadonly: any
  readonly studioDraftRepository: any
  readonly studioExitDialogElement: any
  readonly studioExitDiscardButton: any
  readonly studioExitSaveButton: any
  readonly studioExportLayerDeps: (...args: any[]) => any
  readonly studioHistoryStore: any
  readonly studioItemModelDeps: (...args: any[]) => any
  readonly studioPlanItemDrawingDeps: (...args: any[]) => any
  studioReadonlyBannerElement: any
  readonly studioReflectionDetailMode: any
  studioSaveStore: any
  readonly studioShellElement: any
  readonly studioStaticItemMeshesDeps: (...args: any[]) => any
  readonly studioWallsDeps: (...args: any[]) => any
  readonly syncAreaAssignOptions: (...args: any[]) => any
  readonly syncBaseLightingControls: (...args: any[]) => any
  readonly syncCameraFocalLengthControl: (...args: any[]) => any
  readonly syncCameraModeControls: (...args: any[]) => any
  readonly syncCameraViewControls: (...args: any[]) => any
  readonly syncCanvasSizeInputs: (...args: any[]) => any
  readonly syncChargingLayers: (...args: any[]) => any
  readonly syncDraftPayloadAfterSave: (...args: any[]) => any
  readonly syncDrawingToolGroupStates: (...args: any[]) => any
  readonly syncExportControls: (...args: any[]) => any
  readonly syncFloorGroups: (...args: any[]) => any
  readonly syncGlobalControls: (...args: any[]) => any
  readonly syncInspectorGroups: (...args: any[]) => any
  readonly syncLightCache: (...args: any[]) => any
  readonly syncLightGroupList: (...args: any[]) => any
  readonly syncLightTargetGroups: (...args: any[]) => any
  readonly syncMaterialStyleStrip: (...args: any[]) => any
  readonly syncScreenLayers: (...args: any[]) => any
  readonly syncSnapControls: (...args: any[]) => any
  readonly syncStudioClipboardFacade: () => void
  readonly syncStudioHistoryFacade: (...args: any[]) => any
  readonly toggleAreaExpanded: (...args: any[]) => any
  readonly toggleBackgroundButton: any
  readonly toggleFloorEdgeButton: any
  readonly toolButtons: any
  readonly toolHelpElement: any
  readonly toolHelpMessages: any
  readonly transitionLightGroups: (...args: any[]) => any
  readonly undoStudioHistory: any
  readonly uniqueFloorName: (...args: any[]) => any
  readonly uniqueLightGroupName: (...args: any[]) => any
  readonly updateCameraPlanes: (...args: any[]) => any
  readonly updateCameraView: (...args: any[]) => any
  readonly updateExternalModelDataset: (...args: any[]) => any
  readonly updateFloorPreviewButtons: (...args: any[]) => any
  readonly updateLightCache: (...args: any[]) => any
  readonly updateModelLoadIndicator: (...args: any[]) => any
  readonly updateRenderStatsHud: (...args: any[]) => any
  readonly updateShadowState: (...args: any[]) => any
  readonly updateSnapIndicator: (...args: any[]) => any
  readonly validateSelectionChange: (...args: any[]) => any
  readonly waitForIdleFrame: (...args: any[]) => any
  readonly waitForStudioInteractionIdle: (...args: any[]) => any
  readonly wallJoinCacheByWall: any
  readonly wallWindowSpan: (...args: any[]) => any
  readonly worldPointForFloor: (...args: any[]) => any
  readonly worldToPlanPoint: (...args: any[]) => any
  readonly writeInspectorGroupCollapseState: (...args: any[]) => any
  readonly writeStoredCustomMaterialStyles: (...args: any[]) => any
  readonly zoomByScale: (...args: any[]) => any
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
