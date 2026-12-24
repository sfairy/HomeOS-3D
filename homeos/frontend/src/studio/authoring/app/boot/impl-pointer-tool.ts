/** 场景物品创建 / 指针输入 / 工具选择两组实现绑定（原 `app-boot.ts` 引导体内的 Impl/Deps 对，纯移动）。宿主袋 `BootHosts` 由 `boot/impl-hosts.ts` 提供、`app-boot.ts` 以 getter 惰性转发，保持原「每次调用现取」语义。 */

import type { BootHosts } from './impl-hosts'
import { overlapDragTarget } from '../../editor/overlap-and-preview'
import {
  createSceneItem as createSceneItemImpl,
  type CreateSceneItemDeps,
} from '@/studio/authoring/interaction/create-scene-item'
import {
  handlePointerDown as handlePointerDownImpl,
  type HandlePointerDownDeps,
  handlePointerUp as handlePointerUpImpl,
  type HandlePointerUpDeps,
} from '@/studio/authoring/interaction/pointer-input'
import {
  applyToolSetting as applyToolSettingImpl,
  type ApplyToolSettingDeps,
} from '@/studio/authoring/interaction/tool-selection'

export function bindPointerToolImpls(hosts: BootHosts) {
  const studioRuntime = hosts.studioRuntime
  function createSceneItem(...args: any[]): any {
    return (createSceneItemImpl as any)(createSceneItemDeps(), ...args)
  }

  function createSceneItemDeps(): CreateSceneItemDeps {
    return {
      appCtx: hosts.appCtx,
      applyPlacementChange: hosts.applyPlacementChange,
      captureUndoSnapshot: hosts.captureUndoSnapshot,
      ensureCalibrationReady: hosts.ensureCalibrationReady,
      finalizeAddedItem: hosts.finalizeAddedItem,
      getChargingLightGroups: hosts.getChargingLightGroups,
      getLightGroups: hosts.getLightGroups,
      getPixelsPerMeter: hosts.getPixelsPerMeter,
      getScreenLightGroups: hosts.getScreenLightGroups,
      markDocumentDirty: hosts.markDocumentDirty,
      pushUndoEntry: hosts.pushUndoEntry,
      refreshScopeItems: hosts.refreshScopeItems,
      resolvePreviewScope: hosts.resolvePreviewScope,
      selectSceneObject: hosts.selectSceneObject,
      selectStudioTool: hosts.selectStudioTool,
      showToast: hosts.showToast,
      validateSelectionChange: hosts.validateSelectionChange,
    }
  }

  function handlePointerDown(...args: any[]): any {
    return (handlePointerDownImpl as any)(handlePointerDownDeps(), ...args)
  }

  function handlePointerDownDeps(): HandlePointerDownDeps {
    return {
      activeDoorType: hosts.activeDoorType,
      appCtx: hosts.appCtx,
      applyPlacementChange: hosts.applyPlacementChange,
      axisLockedDistance: hosts.axisLockedDistance,
      captureUndoSnapshot: hosts.captureUndoSnapshot,
      createSceneItem: hosts.createSceneItem,
      createSelectionRef: hosts.createSelectionRef,
      deselectAll: hosts.deselectAll,
      endStudioGesture: hosts.endStudioGesture,
      ensureCalibrationReady: hosts.ensureCalibrationReady,
      eventToLocalPoint: hosts.eventToLocalPoint,
      finishWallButton: hosts.finishWallButton,
      gardenGateItemType: hosts.gardenGateItemType,
      getCurrentPreviewScope: hosts.getCurrentPreviewScope,
      getPixelsPerMeter: hosts.getPixelsPerMeter,
      getPreviewScopeSelection: hosts.getPreviewScopeSelection,
      hitTestHandle: hosts.hitTestHandle,
      hitTestPlanItem: hosts.hitTestPlanItem,
      overlapDragTarget: (planPoint: unknown) => overlapDragTarget(studioRuntime, planPoint),
      isSameAlignmentFloor: hosts.isSameAlignmentFloor,
      markDocumentDirty: hosts.markDocumentDirty,
      markWallsChanged: hosts.markWallsChanged,
      planCanvasElement: hosts.planCanvasElement,
      pushUndoEntry: hosts.pushUndoEntry,
      referenceMetersInput: hosts.referenceMetersInput,
      referencePixelsElement: hosts.referencePixelsElement,
      refreshPreviewScene: hosts.refreshPreviewScene,
      refreshScopeItems: hosts.refreshScopeItems,
      refreshSelection: hosts.refreshSelection,
      refreshStudioUi: hosts.refreshStudioUi,
      refreshStudioView: hosts.refreshStudioView,
      resetPlanInteraction: hosts.resetPlanInteraction,
      scaleDialogElement: hosts.scaleDialogElement,
      screenToPlan: hosts.screenToPlan,
      screenToPlanPoint: hosts.screenToPlanPoint,
      selectSceneObject: hosts.selectSceneObject,
      setPreviewScope: hosts.setPreviewScope,
      showToast: hosts.showToast,
      updateMarqueeOverlay: hosts.updateMarqueeOverlay,
      validateSelectionChange: hosts.validateSelectionChange,
    }
  }

  function handlePointerUp(...args: any[]): any {
    return (handlePointerUpImpl as any)(handlePointerUpDeps(), ...args)
  }

  function handlePointerUpDeps(): HandlePointerUpDeps {
    return {
      appCtx: hosts.appCtx,
      drawMarqueeOverlay: hosts.drawMarqueeOverlay,
      eventToLocalPoint: hosts.eventToLocalPoint,
      getPixelsPerMeter: hosts.getPixelsPerMeter,
      getSelectedObject: hosts.getSelectedObject,
      isSnapEnabled: hosts.isSnapEnabled,
      refreshStudioView: hosts.refreshStudioView,
      renderPlanScene: hosts.renderPlanScene,
      screenToPlan: hosts.screenToPlan,
      screenToPlanPoint: hosts.screenToPlanPoint,
      toggleSnapSetting: hosts.toggleSnapSetting,
    }
  }

  function applyToolSetting(...args: any[]): any {
    return (applyToolSettingImpl as any)(applyToolSettingDeps(), ...args)
  }

  function applyToolSettingDeps(): ApplyToolSettingDeps {
    return {
      appCtx: hosts.appCtx,
      applyPlacementChange: hosts.applyPlacementChange,
      captureUndoSnapshot: hosts.captureUndoSnapshot,
      getLightGroups: hosts.getLightGroups,
      getPixelsPerMeter: hosts.getPixelsPerMeter,
      getSelectedObject: hosts.getSelectedObject,
      isSelectionAllowed: hosts.isSelectionAllowed,
      itemLightSourceVisibleInput: hosts.itemLightSourceVisibleInput,
      itemStripRollInput: hosts.itemStripRollInput,
      markDocumentDirty: hosts.markDocumentDirty,
      refreshScopeItems: hosts.refreshScopeItems,
      refreshStudioUi: hosts.refreshStudioUi,
      resolvePreviewScope: hosts.resolvePreviewScope,
      selectElement: hosts.selectElement,
      validateSelectionChange: hosts.validateSelectionChange,
    }
  }

  return { createSceneItem, handlePointerDown, handlePointerUp, applyToolSetting }
}
