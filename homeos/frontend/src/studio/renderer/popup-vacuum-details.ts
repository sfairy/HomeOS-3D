/** 交互 3D 扫地机详情弹窗切片（从 popups.ts 拆出，行为不变）。 */

import type { PanelRenderer, ComponentPayload } from './renderer-types'

export function openInteraction3dVacuumDetails(
  self: PanelRenderer,
  vacuumDetailsOptions: any,
  onDialogClose: any,
  {
    states: stateSnapshot = {},
    extrasHost: extrasHostElement,
    root: rootHost,
    frame: frameHost,
    popupOpacity: popupOpacity = 74,
    getPresentationLayout: getPresentationLayout,
    getPopupLayout: getPopupLayout,
    popupLayoutEditing: popupLayoutEditing = false,
    onPopupPositionChange: onPopupPositionChange,
    onLayout: onVacuumLayout,
  }: {
    states?: ComponentPayload
    extrasHost?: HTMLElement
    root?: any
    frame?: any
    popupOpacity?: number
    getPresentationLayout?: any
    getPopupLayout?: any
    popupLayoutEditing?: boolean
    onPopupPositionChange?: (placement: { x: number; y: number }, final: boolean) => void
    onLayout?: (bounds: { left: number; top: number; right: number; bottom: number }) => void
  } = {},
): any {
  const statusEntityIdSet = new Set([vacuumDetailsOptions.entityId, ...(vacuumDetailsOptions.relatedEntityIds || [])])
  let vacuumDialogElement: any = null
  const updateVacuumStates = (stateMap: any) => {
    for (const statusEntityId of statusEntityIdSet) {
      const entityState = stateMap[statusEntityId] || {
        entityId: statusEntityId,
        state: 'unavailable',
        attributes: {} as Record<string, any>,
      }
      if ((self.states.set(statusEntityId, entityState), self.detailsStateSync?.dialog === vacuumDialogElement)) {
        for (const stateHandler of self.detailsStateSync!.handlers.get(statusEntityId) || []) stateHandler(entityState)
      }
    }
  }
  updateVacuumStates(stateSnapshot)
  const findVacuumComponent = (componentList: any) => {
      for (const componentRecordCandidate of componentList || []) {
        if (
          componentRecordCandidate.type === 'vacuum-control' &&
          componentRecordCandidate.bindings?.entity?.entityId === vacuumDetailsOptions.entityId
        )
          return componentRecordCandidate
        const nestedComponent: any = findVacuumComponent(componentRecordCandidate.children)
        if (nestedComponent) return nestedComponent
      }
      return null
    },
    pageComponent = (self.document?.pages || [])
      .map((documentPage: any) => findVacuumComponent(documentPage.components))
      .find(Boolean),
    selectedStatusEntityIds =
      pageComponent?.properties?.relatedEntities?.mode === 'selected'
        ? (pageComponent.properties.relatedEntities.entityIds || []).filter((selectedEntityId: any) =>
            statusEntityIdSet.has(selectedEntityId),
          )
        : [],
    vacuumSnapshotOptions = {
      id: 'vacuum:' + vacuumDetailsOptions.id,
      type: 'vacuum-control',
      properties: {
        label: vacuumDetailsOptions.label,
        relatedEntities: {
          mode: 'selected',
          entityIds: selectedStatusEntityIds,
        },
      },
      bindings: {
        entity: {
          entityId: vacuumDetailsOptions.entityId,
        },
      },
    }
  return (
    (() => {
      vacuumDialogElement?.removeEventListener('close', onDialogClose)
      self.showVacuumDetails(vacuumSnapshotOptions, {
        preview: !!self.options.editable,
        interaction3d: {
          extrasHost: extrasHostElement,
          root: rootHost,
          frame: frameHost,
          popupOpacity: popupOpacity,
          getPresentationLayout: getPresentationLayout,
          getPopupLayout: getPopupLayout,
          popupLayoutEditing: popupLayoutEditing,
          onPopupPositionChange: onPopupPositionChange,
          onLayout: onVacuumLayout,
          statusEntities: [...statusEntityIdSet]
            .filter((sensorEntityId) => sensorEntityId.startsWith('sensor.'))
            .map((statusSensorEntityId) => ({
              entityId: statusSensorEntityId,
              role: vacuumDetailsOptions.statusEntityRoles
                ? vacuumDetailsOptions.statusEntityRoles[statusSensorEntityId] || ''
                : undefined,
            })),
        },
      })
      vacuumDialogElement = self.detailsDialog
      vacuumDialogElement?.addEventListener('close', onDialogClose, {
        once: true,
      })
    })(),
    {
      updateStates: updateVacuumStates,
      updateLayout: () => vacuumDialogElement?.resizeInteraction3d?.(),
      close: () => {
        vacuumDialogElement?.removeEventListener('close', onDialogClose)
        vacuumDialogElement?.close()
      },
      contains: (containedEntityId: any) => vacuumDialogElement?.contains(containedEntityId),
    }
  )
}
