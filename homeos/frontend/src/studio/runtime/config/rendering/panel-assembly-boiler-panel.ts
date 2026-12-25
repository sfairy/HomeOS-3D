/** 面板总装切片：取暖壁挂炉整面板（配置全在采暖段，不走通用模型列表）。 */

import { createExtraSourcesSection } from './sections'
import { pruneFloorHeating } from './floor-heating-section'
import { createFocusSection } from './focus-section'
import { appendPopupPositionSection } from './panel-assembly-shared'
import type { PanelAssemblyDeps } from './panel-assembly-context'

/** 取暖壁挂炉整面板：配置全在采暖段，不走通用模型列表。 */
export function renderHeatingBoilerPanel(
  deps: PanelAssemblyDeps,
  saveButtonElement: HTMLButtonElement,
  renderPanel: () => unknown,
): void {
  const boiler = deps.renderBoilerSection()
  if (boiler) {
    const extraSourcesSectionElement = createExtraSourcesSection({
      editorHost: deps.editorHost,
      createConfigSection: deps.createConfigSection,
      item: boiler,
      primaryDeviceId: boiler.deviceId || '',
      usesDeviceCatalog: true,
      refreshEditorPreview: deps.refreshEditorPreview,
      renderPanel,
      onExtraControlChanged: (removedEntityId: string | null) => {
        if (!removedEntityId) return
        boiler.extraControls = (boiler.extraControls || []).filter(
          (control: any) => control.entityId !== removedEntityId,
        )
        pruneFloorHeating(boiler)
      },
    })
    deps.editorHost.panelElement.append(extraSourcesSectionElement)
    appendPopupPositionSection(deps, boiler.id || deps.editorHost.text)
    createFocusSection({
      editorHost: deps.editorHost,
      createConfigSection: deps.createConfigSection,
      createNumberRow: deps.createNumberRow,
      refreshEditorPreview: deps.refreshEditorPreview,
      renderPanel,
      item: boiler,
      itemId: boiler.id || deps.editorHost.text,
      cameraPropertyKey: 'focusCamera',
    })
  }
  deps.editorHost.panelElement.append(deps.editorHost.errorMessageElement)
  saveButtonElement.disabled =
    deps.editorHost.isSaving ||
    !deps.editorHost.isAccessAllowed ||
    deps.editorHost.isCameraEditing ||
    deps.editorHost.isCameraCommandPending
  if (deps.editorHost.isCameraEditing || deps.editorHost.isCameraCommandPending) {
    for (const lockedControl of deps.editorHost.panelElement.querySelectorAll('input, select, button'))
      if (!lockedControl.closest('.i3d-focus-settings')) lockedControl.disabled = true
  }
}
