import { type StudioAppRuntime } from '../app-runtime/contract'
import { armEditor3D, disposeEditor3D } from './editor-3d'
import { bindPreviewStyleSelect } from './preview-style'
import { openEditorMaterialThemeStudio, restoreEditorMaterialTheme } from '../materials/material-theme-binding'
import { bindWorkspaceView } from './workspace'
import { installPreviewCameraPanel } from './preview-panels'
import { installLightingRow } from './lighting'
import { type StudioControlElement } from '../app-types'
import { clampWindowT as clampWindowT2, closedWallFloorPolygons, doorInteriorSide } from '../plan/geometry'
import { isCustomWindow, windowWallLimits } from '@/studio/shared/scene/window/layout'
import { windowSceneError } from '../window-designer/window-scene-guard'

/** 编辑器壳层绑定：3D 视口叠层、预览风格、工作区视图、相机面板、工具选项与窗口设计器。 */

/**
 * 编辑器壳层里「挂 DOM」的几件事，集中在一个入口完成：
 * 3D 视口编辑叠层、预览风格选择器、工作区主视图切换、相机设置折叠面板。
 *
 * 为什么抽出来：`boot.ts` 触到行数预算（4200）。这三者都属于「绑定页面元素」，
 * 与引导流程本身无关；合成一个 `bindStudioChrome` 后 boot 只留一行，
 * 回收也只有一行，不会再因为加一个绑定就顶破预算。
 */

/**
 * 相机设置面板的焦段可用性同步（摄影模式切换时调用）。
 *
 * 从本模块转出而不是让 `boot.ts` 直接 import 新文件：boot 的 import 已经很多，
 * 「新增一个 UI 绑定」不该继续扩大它的扇出。
 */
export { syncCameraFocalAvailability } from './preview-panels'

/**
 * 用户装饰模型的动态注册。
 *
 * 从本模块转出而不是让 `boot.ts` 直接 import 新文件：boot 的 import 已经很多，
 * 「多一个加载期常量」不该继续扩大它的扇出。
 */
export {
  decorationPlacementFields,
  registerUserDecorationModel,
  setUserDecorationStageContext,
} from '../loaders/external-models/user-decoration-models'

interface StudioChromeBindings {
  dispose: () => void
}

export function bindStudioChrome(runtime: StudioAppRuntime): StudioChromeBindings {
  armEditor3D(runtime)
  bindPreviewStyleSelect(runtime)
  bindMaterialThemeStudio(runtime)
  // 相机设置折叠面板（点击 / Esc / aria-expanded 三处同步都在模块内）。
  installPreviewCameraPanel()
  // 标准光影 / 轻量柔光切换（换渲染管线 + 重建灯光层，见 lighting-row-install）。
  installLightingRow(runtime)
  const workspaceView = bindWorkspaceView(runtime)
  return {
    dispose: () => {
      disposeEditor3D(runtime.appCtx)
      workspaceView.dispose()
    },
  }
}

/**
 * 「DIY 材质主题」入口：工具栏按钮 + 打开工作台。
 *
 * 选择器每次 boot 重新渲染，所以每次重新绑定；`dataset` 上打标记避免重复挂监听。
 */
function bindMaterialThemeStudio(runtime: StudioAppRuntime): void {
  const button = globalThis.document.getElementById('open-material-theme-studio')
  if (!button || button.dataset.bound === '1') return
  button.dataset.bound = '1'
  button.addEventListener('click', () => {
    if (runtime.isEmbeddedStage) return
    openEditorMaterialThemeStudio(runtime)
  })
  // 首屏恢复：文档优先，其次本机偏好。异步且失败静默，不阻塞编辑。
  void restoreEditorMaterialTheme(runtime)
}

/* 工具面板选项（门/窗/栏杆/家具/电器/庭院/灯光/楼梯…）与「轻量变更」入口。 *
 * 从 `studio-app/boot.ts` 整块搬出：读 `appCtx` 与 DOM 句柄，写 `appCtx.*` / 文档，
 * 不回写闭包里的可变绑定。
 */

export function bindToolOptionWiring(deps: Record<string, any>): void {
  const {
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
    syncHtmlRangeProgress2,
    toggleInspectorGroup,
  } = deps
  selectElement('#stair-direction').addEventListener('change', () => applyToolSetting('item')),
    selectElement('#tv-mount-style').addEventListener('change', () => applyToolSetting('item')),
    selectElement('#smart-display-mount').addEventListener('change', () => applyToolSetting('item')),
    selectElement('#storage-section').addEventListener('change', () => applyToolSetting('item')),
    selectElement('#pillar-shape').addEventListener('change', () => applyToolSetting('item')),
    selectElement('#pillar-axis').addEventListener('change', () => applyToolSetting('item')),
    selectElement('#pipeline-dispenser-style').addEventListener('change', () => applyToolSetting('item')),
    selectElement('#strip-mount').addEventListener('change', () => applyToolSetting('item')),
    selectElement('#mural-style').addEventListener('change', () => applyToolSetting('item')),
    selectElement('#featurewall-style').addEventListener('change', () => applyToolSetting('item')),
    materialSlotListElement.addEventListener('input', (materialColorInputEvent: any) => {
      const materialColorInput = materialColorInputEvent.target.closest('[data-material-slot-color]'),
        materialSlotRow = materialColorInput?.closest('.material-slot'),
        materialHexInput = materialSlotRow?.querySelector('[data-material-slot-hex]')
      materialHexInput &&
        materialColorInput &&
        ((materialHexInput.value = String(materialColorInput.value).toLowerCase()),
        materialHexInput.classList.remove('is-invalid'))

      const materialSurfaceRange = materialColorInputEvent.target.closest('[data-material-slot-surface-key]')
      if (materialSurfaceRange) {
        const materialSurfaceOutput = materialSurfaceRange
          .closest('.material-slot-surface-field')
          ?.querySelector('output')
        materialSurfaceOutput && (materialSurfaceOutput.textContent = Number(materialSurfaceRange.value).toFixed(2))
        /* 拖拽时轨道上的金色段要跟着圆点走，否则读数变了、填充还停在旧位置。 */
        syncHtmlRangeProgress2(materialSurfaceRange)
      }
    }),
    materialSlotListElement.addEventListener('change', (materialSlotChangeEvent: any) => {
      const materialColorInput = materialSlotChangeEvent.target.closest('[data-material-slot-color]')
      if (materialColorInput) {
        setItemMaterialOverride(materialColorInput.dataset.materialSlotColor, materialColorInput.value)
        return
      }

      const materialHexInput = materialSlotChangeEvent.target.closest('[data-material-slot-hex]')
      if (materialHexInput) {
        const hexColorValue = String(materialHexInput.value).trim().toLowerCase(),
          normalizedHexValue = /^[0-9a-f]{6}$/.test(hexColorValue) ? '#' + hexColorValue : hexColorValue
        if (!/^#[0-9a-f]{6}$/.test(normalizedHexValue)) {
          const materialRowColorInput =
            materialHexInput.closest('.material-slot-variant')?.querySelector('[data-material-slot-color]') ||
            materialHexInput.closest('.material-slot')?.querySelector('[data-material-slot-color]')
          materialHexInput.classList.add('is-invalid'),
            materialRowColorInput && (materialHexInput.value = String(materialRowColorInput.value).toLowerCase())
          return
        }
        materialHexInput.classList.remove('is-invalid'),
          (materialHexInput.value = normalizedHexValue),
          setItemMaterialOverride(materialHexInput.dataset.materialSlotHex, normalizedHexValue)
        return
      }
      const materialSurfaceRange = materialSlotChangeEvent.target.closest('[data-material-slot-surface-key]')
      materialSurfaceRange &&
        setItemMaterialSurfaceOverride(
          materialSurfaceRange.dataset.materialSlotSurfaceName,
          materialSurfaceRange.dataset.materialSlotSurfaceKey,
          Number(materialSurfaceRange.value),
        )
    }),
    materialSlotListElement.addEventListener('click', (materialSlotClickEvent: any) => {
      const materialResetButton = materialSlotClickEvent.target.closest('[data-material-slot-reset]')
      if (materialResetButton) {
        setItemMaterialOverride(materialResetButton.dataset.materialSlotReset, '')
        return
      }
      const materialSurfaceResetButton = materialSlotClickEvent.target.closest('[data-material-slot-surface-reset]')
      if (materialSurfaceResetButton) {
        const surfaceResetSlotName = materialSurfaceResetButton.dataset.materialSlotSurfaceReset
        setItemMaterialSurfaceOverride(surfaceResetSlotName, 'roughness', null)
        setItemMaterialSurfaceOverride(surfaceResetSlotName, 'metalness', null)
        return
      }
      const materialSurfaceToggle = materialSlotClickEvent.target.closest('[data-material-slot-surface-toggle]')
      if (!materialSurfaceToggle) return

      const surfaceToggleSlotName = materialSurfaceToggle.dataset.materialSlotSurfaceToggle
      appCtx.expandedMaterialSurfaceSlots.has(surfaceToggleSlotName)
        ? appCtx.expandedMaterialSurfaceSlots.delete(surfaceToggleSlotName)
        : appCtx.expandedMaterialSurfaceSlots.add(surfaceToggleSlotName)
      const materialSlotRow = materialSurfaceToggle.closest('.material-slot'),
        materialSurfacePanel = materialSlotRow?.querySelector('[data-material-slot-surface]'),
        isSurfaceExpanded = appCtx.expandedMaterialSurfaceSlots.has(surfaceToggleSlotName)
      materialSurfaceToggle.setAttribute('aria-expanded', String(isSurfaceExpanded)),
        materialSurfacePanel && (materialSurfacePanel.hidden = !isSurfaceExpanded)
    }),
    materialStyleStripElement.addEventListener('click', (materialStyleClickEvent: any) => {
      const materialStyleChip = materialStyleClickEvent.target.closest('[data-material-style-id]')
      materialStyleChip && setItemMaterialStyle(materialStyleChip.dataset.materialStyleId)
    }),
    materialStyleDeleteButton.addEventListener('click', () => {
      const materialEditTarget = selectedMaterialEditTarget(),
        selectedModelType = materialEditModelType(materialEditTarget?.record, materialEditTarget?.kind),
        selectedStyle = normalizeMaterialStyle(selectedModelType, materialEditTarget?.record?.materialStyle)
      selectedStyle.startsWith('custom:') && deleteCustomMaterialStyle(selectedStyle)
    }),
    materialResetAllButton.addEventListener('click', () => resetItemMaterialAll()),
    materialSavePresetButton.addEventListener('click', () => {
      const materialEditTarget = selectedMaterialEditTarget(),
        modelType = materialEditModelType(materialEditTarget?.record, materialEditTarget?.kind)
      if (!materialEditTarget || !materialStyleGroupFor(modelType)) return
      materialPresetNameInput &&
        (materialPresetNameInput.value = materialStyleLabel(modelType, materialEditTarget.record.materialStyle)),
        materialPresetDialogElement?.showModal(),
        materialPresetNameInput?.focus(),
        materialPresetNameInput?.select()
    }),
    materialPresetFormElement.addEventListener('submit', () => {
      const presetLabel = String(materialPresetNameInput?.value || '').trim()
      presetLabel && saveCurrentItemMaterialStyle(presetLabel.slice(0, 16))
    }),
    materialPresetCancelButton.addEventListener('click', () => materialPresetDialogElement?.close()),
    materialApplySameButton.addEventListener('click', () => {
      const peerCount = materialSameModelPeerCount(selectedMaterialEditTarget())
      if (!peerCount) return
      materialApplyCountElement && (materialApplyCountElement.textContent = peerCount + ' 件同类物件'),
        materialApplyDialogElement?.showModal()
    }),
    materialApplyFormElement.addEventListener('submit', () => {
      materialApplyDialogElement?.close()
      applyMaterialToSameModelItems()
    }),
    materialApplyCancelButton.addEventListener('click', () => materialApplyDialogElement?.close()),
    inspectorGroupsElement.forEach((inspectorGroupElement: StudioControlElement) => {
      const inspectorGroupHeader = inspectorGroupElement.querySelector('.inspector-group-header')
      inspectorGroupHeader?.addEventListener('click', () => toggleInspectorGroup(inspectorGroupElement))
    }),
    shoeCabinetMirrorButton.addEventListener('click', () => {
      const shoeCabinetElement = getSelectedObject()
      !shoeCabinetElement ||
        appCtx.selectedItem?.kind !== 'item' ||
        shoeCabinetElement.type !== 'shoecabinet' ||
        (deselectAll(),
        (shoeCabinetElement.shoeCabinetMirrored = shoeCabinetElement.shoeCabinetMirrored !== true),
        refreshScopeItems(resolvePreviewScope(shoeCabinetElement)),
        markDocumentDirty())
    }),
    selectionInspectorElement.addEventListener('submit', (optionsSubmitEvent: any) =>
      optionsSubmitEvent.preventDefault(),
    ),
    selectElement('#door-hinge').addEventListener('click', () => {
      const doorElement = getSelectedObject()
      !doorElement ||
        appCtx.selectedItem?.kind !== 'door' ||
        ['double', 'roller-shutter', 'frame-only'].includes(doorElement.doorType) ||
        (deselectAll(),
        (doorElement.hinge = doorElement.hinge === 'right' ? 'left' : 'right'),
        refreshScopeItems('architecture'),
        markDocumentDirty())
    }),
    selectElement('#door-swing').addEventListener('click', () => {
      const swingDoorElement = getSelectedObject()
      !swingDoorElement ||
        appCtx.selectedItem?.kind !== 'door' ||
        ['sliding-glass', 'frame-only'].includes(swingDoorElement.doorType) ||
        (deselectAll(),
        (swingDoorElement.swing = swingDoorElement.swing === -1 ? 1 : -1),
        refreshScopeItems('architecture'),
        markDocumentDirty())
    })
}

export function bindWindowDesignerWiring(deps: Record<string, any>): void {
  const {
    appCtx,
    applyPlacementChange,
    captureUndoSnapshot,
    getActiveFloor,
    getPixelsPerMeter,
    getSelectedObject,
    isEmbeddedStage,
    markDocumentDirty,
    refreshScopeItems,
    selectElement,
    showToast,
  } = deps

  let designerHandle: any = null
  let openingDesigner = false

  const currentFloorId = () => getActiveFloor?.()?.id ?? appCtx.activeFloorId
  const pixelsPerMeter = () => getPixelsPerMeter() || 100

  /**
   * 把绘制结果写回当前场景。抛错时绘制器留在原地并把 message 显示在自己的提示条里。
   * 快照不一致说明期间改过楼层或这扇窗，继续写回会把别的改动覆盖掉。
   *
   * 这里**不能**用 `showToast` 报错：绘制器是模态 `<dialog>`（top layer），外壳通知层
   * 在 backdrop 后面，用户只会看到「点了应用窗型没反应」。
   */
  const applyWindowDesign = (draft: any, openedWindow: any) => {
    if (currentFloorId() !== openedWindow.floorId) throw Error('窗户或楼层已变化，请关闭后重新打开窗型绘制。')
    const sceneState = appCtx.studioState,
      targetWindow = sceneState.windows.find((windowEntry: any) => windowEntry.id === openedWindow.id)
    if (!targetWindow || JSON.stringify(targetWindow) !== openedWindow.snapshot)
      throw Error('窗户或楼层已变化，请关闭后重新打开窗型绘制。')

    // 先按候选对象验证整场景，通过了才真的落改动（失败时不留半截状态）。
    const candidateWindow = {
        ...targetWindow,
        width: draft.width,
        height: draft.height,
        windowDesign: structuredClone(draft.windowDesign),
      },
      anchorWall = sceneState.walls.find((wall: any) => wall.id === targetWindow.wallId)
    if (anchorWall) candidateWindow.t = clampWindowT2(anchorWall, candidateWindow, pixelsPerMeter())
    const sceneError = windowSceneError(
      {
        walls: sceneState.walls,
        windows: sceneState.windows.map((windowEntry: any) =>
          windowEntry === targetWindow ? candidateWindow : windowEntry,
        ),
      },
      pixelsPerMeter(),
    )
    if (sceneError) throw Error(sceneError)
    if (JSON.stringify(candidateWindow) === JSON.stringify(targetWindow)) return true

    const undoSnapshot = captureUndoSnapshot()
    Object.assign(targetWindow, candidateWindow)
    applyPlacementChange(undoSnapshot), refreshScopeItems('architecture'), markDocumentDirty()
    return true
  }

  selectElement('#window-customize').addEventListener('click', () => {
    if (openingDesigner || designerHandle?.isOpen) return
    const selectedWindow = getSelectedObject()
    if (appCtx.selectedItem?.kind !== 'window' || !selectedWindow) return
    // 只有「这扇窗自己越界」时**不能**拦：绘制器正是修它的地方（缩窄窗宽 / 降窗高）。
    // 拦在这里会让用户无路可走 —— 检查器改尺寸同样要过 `validateSelectionChange`，
    // 而后者会因为同一处越界把改动回滚。
    const selectedError = windowSceneError(
      { walls: appCtx.studioState.walls, windows: [selectedWindow] },
      pixelsPerMeter(),
    )
    if (!selectedError) {
      // 这扇窗没问题，但户型里别的窗越界：提前说明（文案已指名是哪一扇），
      // 免得用户画完才在「应用窗型」被拒。
      const sceneError = windowSceneError(appCtx.studioState, pixelsPerMeter())
      if (sceneError) {
        showToast(sceneError, 'error')
        return
      }
    }
    const openedWindow = {
        id: selectedWindow.id,
        floorId: currentFloorId(),
        snapshot: JSON.stringify(selectedWindow),
      },
      anchorWall = appCtx.studioState.walls.find((wall: any) => wall.id === selectedWindow.wallId),
      interiorSide =
        (anchorWall &&
          doorInteriorSide(
            anchorWall,
            selectedWindow,
            closedWallFloorPolygons(appCtx.studioState.walls, 1),
            pixelsPerMeter(),
          )) ||
        1
    openingDesigner = true
    import('../window-designer/designer')
      .then(({ openWindowDesigner }) => {
        const latestWindow = appCtx.studioState.windows.find((windowEntry: any) => windowEntry.id === openedWindow.id)
        if (
          isEmbeddedStage ||
          currentFloorId() !== openedWindow.floorId ||
          appCtx.selectedItem?.kind !== 'window' ||
          appCtx.selectedItem.id !== openedWindow.id ||
          !latestWindow ||
          JSON.stringify(latestWindow) !== openedWindow.snapshot
        )
          return
        designerHandle = openWindowDesigner({
          record: latestWindow,
          style: deps.backgroundSettings?.(),
          interiorSide,
          wallLimits: windowWallLimits(latestWindow, anchorWall, pixelsPerMeter()),
          onApply: (appliedDraft: any) => applyWindowDesign(appliedDraft, openedWindow),
          onClose: () => {
            designerHandle = null
            selectElement('#window-customize').focus()
          },
        })
      })
      .catch((designerError: any) => {
        showToast(designerError?.message || '窗型绘制器加载失败。', 'error')
      })
      .finally(() => {
        openingDesigner = false
      })
  })

  selectElement('#window-ordinary').addEventListener('click', () => {
    const selectedWindow = getSelectedObject()
    if (appCtx.selectedItem?.kind !== 'window' || !selectedWindow || !isCustomWindow(selectedWindow)) return
    // 只把模式切回普通窗：分格树留着，下次「编辑自定义窗型…」还能接着改。
    const undoSnapshot = captureUndoSnapshot()
    selectedWindow.windowDesign = {
      ...structuredClone(selectedWindow.windowDesign),
      mode: 'ordinary',
    }
    applyPlacementChange(undoSnapshot), refreshScopeItems('architecture'), markDocumentDirty()
  })
}
