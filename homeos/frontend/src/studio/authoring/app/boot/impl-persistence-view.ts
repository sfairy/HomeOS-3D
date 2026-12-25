/** 持久化 / 视图刷新 / 命中测试 / 检查器 UI两组实现绑定（原 `app-boot.ts` 引导体内的 Impl/Deps 对，纯移动）。宿主袋 `BootHosts` 由 `boot/impl-hosts.ts` 提供、`app-boot.ts` 以 getter 惰性转发，保持原「每次调用现取」语义。 */

import type { BootHosts } from './impl-hosts'
import { refreshDistanceRulers } from '../../editor/distance-rulers'
import { exactHeightBoundsOf } from '../../editor/editor-3d'
import { applyLoadedDraft as applyLoadedDraftImpl, type ApplyLoadedDraftDeps } from '../persistence'
import {
  refreshStudioView as refreshStudioViewImpl,
  type RefreshStudioViewDeps,
  refreshStudioUiInner as refreshStudioUiInnerImpl,
  type RefreshStudioUiInnerDeps,
} from '@/studio/authoring/editor/refresh-view'
import {
  hitTestPlanItem as hitTestPlanItemImpl,
  type HitTestPlanItemDeps,
} from '@/studio/authoring/interaction/picking'

export function bindPersistenceViewImpls(hosts: BootHosts) {
  const studioRuntime = hosts.studioRuntime
  function applyLoadedDraft(...args: any[]): any {
    return (applyLoadedDraftImpl as any)(applyLoadedDraftDeps(), ...args)
  }

  function applyLoadedDraftDeps(): ApplyLoadedDraftDeps {
    return {
      appCtx: hosts.appCtx,
      applyBaseLighting: hosts.applyBaseLighting,
      applyCameraSnapshot: hosts.applyCameraSnapshot,
      captureCameraView: hosts.captureCameraView,
      collectScenePayload: hosts.collectScenePayload,
      collectSelectedFloors: hosts.collectSelectedFloors,
      ensureExternalModelLoaded: hosts.ensureExternalModelLoaded,
      finishModelLoad: hosts.finishModelLoad,
      floorSelectionId: hosts.floorSelectionId,
      getActiveFloor: hosts.getActiveFloor,
      getCameraMode: hosts.getCameraMode,
      getStudioSaveStore: hosts.getStudioSaveStore,
      hideStudioReadonlyBanner: hosts.hideStudioReadonlyBanner,
      isAutoDiagramEmbed: hosts.isAutoDiagramEmbed,
      isEmbeddedStage: hosts.isEmbeddedStage,
      loadBackgroundImage: hosts.loadBackgroundImage,
      loadModelsForTypes: hosts.loadModelsForTypes,
      get pendingHistoryScene() {
        return hosts.pendingHistoryScene
      },
      set pendingHistoryScene(value: any) {
        hosts.pendingHistoryScene = value
      },
      preloadPersistentModels: hosts.preloadPersistentModels,
      publishModelLoadState: hosts.publishModelLoadState,
      refreshLightAreasFromHa: hosts.refreshLightAreasFromHa,
      refreshPreviewScene: hosts.refreshPreviewScene,
      refreshScopeItems: hosts.refreshScopeItems,
      refreshSelection: hosts.refreshSelection,
      renderFloorList: hosts.renderFloorList,
      requestSceneRebuild: hosts.requestSceneRebuild,
      resetView: hosts.resetView,
      resizePlanStage: hosts.resizePlanStage,
      scheduleLightPrecompile: hosts.scheduleLightPrecompile,
      scheduleModelLoadFlush: hosts.scheduleModelLoadFlush,
      setCameraMode: hosts.setCameraMode,
      stageLoadTiming: hosts.stageLoadTiming,
      studioDocumentDeps: hosts.studioDocumentDeps,
      studioDocumentStore: hosts.studioDocumentStore,
      get studioDraftReadonly() {
        return hosts.studioDraftReadonly
      },
      set studioDraftReadonly(value: any) {
        hosts.studioDraftReadonly = value
      },
      studioHistoryStore: hosts.studioHistoryStore,
      syncStudioHistoryFacade: hosts.syncStudioHistoryFacade,
      updateCameraView: hosts.updateCameraView,
      updateFloorPreviewButtons: hosts.updateFloorPreviewButtons,
    }
  }

  function refreshStudioView(...args: any[]): any {
    return (refreshStudioViewImpl as any)(refreshStudioViewDeps(), ...args)
  }

  function refreshStudioViewDeps(): RefreshStudioViewDeps {
    return {
      activeDoorType: hosts.activeDoorType,
      appCtx: hosts.appCtx,
      refreshDistanceRulers: () => refreshDistanceRulers(studioRuntime),
      computeWallPolygons: hosts.computeWallPolygons,
      createSelectionRef: hosts.createSelectionRef,
      drawCourtyardArea: hosts.drawCourtyardArea,
      drawDoor: hosts.drawDoor,
      drawGuideSegment: hosts.drawGuideSegment,
      drawLabelText: hosts.drawLabelText,
      drawPointMarker: hosts.drawPointMarker,
      drawPolygonPath: hosts.drawPolygonPath,
      drawRailing: hosts.drawRailing,
      drawSelectionRect: hosts.drawSelectionRect,
      formatMeasurement: hosts.formatMeasurement,
      gardenGateSnapCandidate: hosts.gardenGateSnapCandidate,
      getActiveFloor: hosts.getActiveFloor,
      getActiveWalls: hosts.getActiveWalls,
      getPixelsPerMeter: hosts.getPixelsPerMeter,
      planCanvasRenderer: hosts.planCanvasRenderer,
      planPainter: hosts.planPainter,
      planToScreen: hosts.planToScreen,
      renderPlanScene: hosts.renderPlanScene,
      wallWindowSpan: hosts.wallWindowSpan,
      worldPointForFloor: hosts.worldPointForFloor,
      zoomValueElement: hosts.zoomValueElement,
      buildHandleGeometry: studioRuntime.buildHandleGeometry,
    }
  }

  function hitTestPlanItem(...args: any[]): any {
    return (hitTestPlanItemImpl as any)(hitTestPlanItemDeps(), ...args)
  }

  function hitTestPlanItemDeps(): HitTestPlanItemDeps {
    return {
      appCtx: hosts.appCtx,
      cachedWallPolygons: hosts.cachedWallPolygons,
      getPixelsPerMeter: hosts.getPixelsPerMeter,
      isPlanItemVisible: hosts.isPlanItemVisible,
      wallWindowSpan: hosts.wallWindowSpan,
    }
  }

  function refreshStudioUiInner(...args: any[]): any {
    return (refreshStudioUiInnerImpl as any)(refreshStudioUiInnerDeps(), ...args)
  }

  function refreshStudioUiInnerDeps(): RefreshStudioUiInnerDeps {
    return {
      appCtx: hosts.appCtx,
      applyLightPropertyControls: hosts.applyLightPropertyControls,
      curtainPositionFieldElement: hosts.curtainPositionFieldElement,
      deleteSelectionButton: hosts.deleteSelectionButton,
      doorFieldsElement: hosts.doorFieldsElement,
      getLightGroups: hosts.getLightGroups,
      getPixelsPerMeter: hosts.getPixelsPerMeter,
      getActiveFloor: hosts.getActiveFloor,
      getSelectedObject: hosts.getSelectedObject,
      heightBoundsOf: (id: string) => exactHeightBoundsOf(studioRuntime, id),
      inspectorEmptyElement: hosts.inspectorEmptyElement,
      itemDepthLabelElement: hosts.itemDepthLabelElement,
      itemElevationFieldElement: hosts.itemElevationFieldElement,
      itemFieldsElement: hosts.itemFieldsElement,
      itemHeightFieldElement: hosts.itemHeightFieldElement,
      itemHeightLabelElement: hosts.itemHeightLabelElement,
      itemLightSourceVisibilityFieldElement: hosts.itemLightSourceVisibilityFieldElement,
      itemLightSourceVisibleInput: hosts.itemLightSourceVisibleInput,
      itemRotationActionsElement: hosts.itemRotationActionsElement,
      itemRotationFieldElement: hosts.itemRotationFieldElement,
      itemStripOrientationHeadingElement: hosts.itemStripOrientationHeadingElement,
      itemStripRollFieldElement: hosts.itemStripRollFieldElement,
      itemStripRollInput: hosts.itemStripRollInput,
      itemVerticalRotationFieldElement: hosts.itemVerticalRotationFieldElement,
      itemVerticalRotationLabelElement: hosts.itemVerticalRotationLabelElement,
      itemWidthLabelElement: hosts.itemWidthLabelElement,
      labelTextFieldsElement: hosts.labelTextFieldsElement,
      lightFieldsElement: hosts.lightFieldsElement,
      lightPreviewNoteElement: hosts.lightPreviewNoteElement,
      pillarAxisFieldElement: hosts.pillarAxisFieldElement,
      pillarShapeFieldElement: hosts.pillarShapeFieldElement,
      planPainter: hosts.planPainter,
      railingFieldsElement: hosts.railingFieldsElement,
      renderDoorMaterialPanel: hosts.renderDoorMaterialPanel,
      renderMaterialSlotPanel: hosts.renderMaterialSlotPanel,
      resolveLightGroup: hosts.resolveLightGroup,
      roundTableTurntableFieldElement: hosts.roundTableTurntableFieldElement,
      selectElement: hosts.selectElement,
      selectionHeadingElement: hosts.selectionHeadingElement,
      selectionIdElement: hosts.selectionIdElement,
      selectionInspectorElement: hosts.selectionInspectorElement,
      shoeCabinetActionsElement: hosts.shoeCabinetActionsElement,
      shoeCabinetMirrorButton: hosts.shoeCabinetMirrorButton,
      stairDirectionFieldElement: hosts.stairDirectionFieldElement,
      stripAxisFieldElement: hosts.stripAxisFieldElement,
      syncLightGroupList: hosts.syncLightGroupList,
      syncLightGroupSelect: hosts.syncLightGroupSelect,
      tvMountStyleFieldElement: hosts.tvMountStyleFieldElement,
      wallFieldsElement: hosts.wallFieldsElement,
      windowFieldsElement: hosts.windowFieldsElement,
    }
  }

  return { applyLoadedDraft, refreshStudioView, hitTestPlanItem, refreshStudioUiInner }
}
