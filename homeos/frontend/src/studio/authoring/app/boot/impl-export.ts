/** 导出面板 / 导出包生成两组实现绑定（原 `app-boot.ts` 引导体内的 Impl/Deps 对，纯移动）。宿主袋 `BootHosts` 由 `boot/impl-hosts.ts` 提供、`app-boot.ts` 以 getter 惰性转发，保持原「每次调用现取」语义。 */

import type { BootHosts } from './impl-hosts'
import {
  openExportPanel as openExportPanelImpl,
  type OpenExportPanelDeps,
  generateExportBundle as generateExportBundleImpl,
  type GenerateExportBundleDeps,
} from '@/studio/authoring/export/export'

export function bindExportImpls(hosts: BootHosts) {
  function openExportPanel(...args: any[]): any {
    return (openExportPanelImpl as any)(openExportPanelDeps(), ...args)
  }

  function openExportPanelDeps(): OpenExportPanelDeps {
    return {
      appCtx: hosts.appCtx,
      applyExportPreset: hosts.applyExportPreset,
      captureCameraView: hosts.captureCameraView,
      captureOverviewCamera: hosts.captureOverviewCamera,
      ensureSceneRendered: hosts.ensureSceneRendered,
      exportDialogElement: hosts.exportDialogElement,
      exportFolderNameInput: hosts.exportFolderNameInput,
      exportFolderQueryValue: hosts.exportFolderQueryValue,
      exportHeightInput: hosts.exportHeightInput,
      exportLockRatioInput: hosts.exportLockRatioInput,
      exportPackageButton: hosts.exportPackageButton,
      exportPreviewStageElement: hosts.exportPreviewStageElement,
      exportStatusElement: hosts.exportStatusElement,
      exportWidthInput: hosts.exportWidthInput,
      floorSelectionId: hosts.floorSelectionId,
      getActiveFloor: hosts.getActiveFloor,
      getCameraFocalLength: hosts.getCameraFocalLength,
      getCameraMode: hosts.getCameraMode,
      getCameraTopRotation: hosts.getCameraTopRotation,
      getCameraView: hosts.getCameraView,
      getPreviewFloorMode: hosts.getPreviewFloorMode,
      isAutoDiagramEmbed: hosts.isAutoDiagramEmbed,
      listChargingRows: hosts.listChargingRows,
      listLightGroupRows: hosts.listLightGroupRows,
      listScreenRows: hosts.listScreenRows,
      openExportDialog: hosts.openExportDialog,
      prepareFreeCameraCapture: hosts.prepareFreeCameraCapture,
      rebuildFloorLayers: hosts.rebuildFloorLayers,
      refreshCanvasSizeUi: hosts.refreshCanvasSizeUi,
      refreshFloorControls: hosts.refreshFloorControls,
      refreshSelection: hosts.refreshSelection,
      renderExportLayers: hosts.renderExportLayers,
      renderExportPresetSlots: hosts.renderExportPresetSlots,
      selectPreviewFloor: hosts.selectPreviewFloor,
      setCameraMode: hosts.setCameraMode,
      stateViewportAspectGetCanvasSize: hosts.stateViewportAspectGetCanvasSize,
      syncCanvasSizeInputs: hosts.syncCanvasSizeInputs,
      updateCameraView: hosts.updateCameraView,
    }
  }

  function generateExportBundle(...args: any[]): any {
    return (generateExportBundleImpl as any)(generateExportBundleDeps(), ...args)
  }

  function generateExportBundleDeps(): GenerateExportBundleDeps {
    return {
      appCtx: hosts.appCtx,
      applyCameraState: hosts.applyCameraState,
      applyExportVisibility: hosts.applyExportVisibility,
      autoDiagramComponentId: hosts.autoDiagramComponentId,
      beginExportFlow: hosts.beginExportFlow,
      blobToBytes: hosts.blobToBytes,
      buildExportCamera: hosts.buildExportCamera,
      buildLightExportEntry: hosts.buildLightExportEntry,
      captureOverviewCamera: hosts.captureOverviewCamera,
      captureStudioSnapshot: hosts.captureStudioSnapshot,
      captureUndoSnapshot: hosts.captureUndoSnapshot,
      collectSelectedExportFiles: hosts.collectSelectedExportFiles,
      exportFolderNameInput: hosts.exportFolderNameInput,
      exportStatusElement: hosts.exportStatusElement,
      fetchStudioApi: hosts.fetchStudioApi,
      floorElevationFor: hosts.floorElevationFor,
      getOrderedFloorList: hosts.getOrderedFloorList,
      getPreviewFloorMode: hosts.getPreviewFloorMode,
      isAutoDiagramEmbed: hosts.isAutoDiagramEmbed,
      listChargingRows: hosts.listChargingRows,
      listLightGroupRows: hosts.listLightGroupRows,
      listScreenRows: hosts.listScreenRows,
      makeUniqueFileName: hosts.makeUniqueFileName,
      projectItemAnchor: hosts.projectItemAnchor,
      projectLightGroupAnchor: hosts.projectLightGroupAnchor,
      rebuildFloorLayers: hosts.rebuildFloorLayers,
      renderBackgroundLayer: hosts.renderBackgroundLayer,
      renderExportImage: hosts.renderExportImage,
      renderLightDeltaLayer: hosts.renderLightDeltaLayer,
      renderLightShadowLayer: hosts.renderLightShadowLayer,
      reportExportFailure: hosts.reportExportFailure,
      saveExportPreset: hosts.saveExportPreset,
      setExportBusy: hosts.setExportBusy,
      setExportRoleVisibility: hosts.setExportRoleVisibility,
      setShadowQualityHigh: hosts.setShadowQualityHigh,
      showExportResult: hosts.showExportResult,
      showToast: hosts.showToast,
      stateViewportAspectGetCanvasSize: hosts.stateViewportAspectGetCanvasSize,
      syncCanvasSizeInputs: hosts.syncCanvasSizeInputs,
    }
  }

  return { openExportPanel, generateExportBundle }
}
