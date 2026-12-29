/**
 * 编辑器引导期的弹窗装配与检查器提交表（从 `lifecycle.ts` 拆出，纯移动）。
 *
 * 覆盖：控件菜单动作（复制/成组/显隐/删除/改色）、跨页与跨仪表盘复制控件、
 * 检查器表单 submit 拦截、时间类检查器提交记录、日期提交与实体选择器收起挂载。
 * 所有语句只读宿主闭包句柄、写 `editorCtx` 与草稿文档，与搬出前逐行等价；
 * `bindEditorDialogs` 在 `bootEditor` 闭包内调用，每次引导实例各装配一次。
 */
import { attachDateInspectorSubmit, attachDocumentEntityPickerDismiss } from '../bindings'
import { copyComponentsAcrossDocuments, copyComponentsToTarget } from '../component-transfer'
import { findComponent } from '../component-tree'
import { clone, componentLabel as componentLabelImpl, documentSignature, newId } from '../editor'
import { createInspectorSubmitTables } from '../metadata/input-tables'
import { hasInteractionBindings } from '@/studio/platform/navigation/binding-repair'

export function bindEditorDialogs(deps: Record<string, any>) {
  const {
    componentMenuElement,
    editorCtx,
    handleOperationError,
    closeComponentMenu,
    duplicateComponents,
    groupSelectedComponents,
    ungroupComponent,
    openGroupRenameDialog,
    openCopyComponentDialog,
    setComponentsVisibility,
    deleteComponentIds,
    setComponentsLabelColor,
    copyComponentPageCloseButtonElement,
    copyComponentPageDialogElement,
    copyComponentPageCancelButtonElement,
    copyComponentSuccessStayElement,
    copyComponentSuccessDialogElement,
    copyComponentSuccessGoElement,
    handleCopySuccessConfirm,
    copyComponentPageScopeSelectElement,
    renderCopyComponentDialog,
    copyComponentPageProjectSelectElement,
    copyComponentPageFormElement,
    copyComponentPageTargetElement,
    copyComponentPageSubmitElement,
    setSettingsMessage,
    copyComponentPageMessageElement,
    copyComponentScaleOptionsElement,
    workspaceHistoryDeps,
    requestJson,
    showCopySuccessDialog,
    pageSelectElement,
    projectSummary,
    imageInspectorElement,
    iconButtonEffectInspectorElement,
    titleButtonInspectorElement,
    lightStatisticsInspectorElement,
    iconButtonInspectorElement,
    vacuumMapInspectorElement,
    cameraInspectorElement,
    airConditionerInspectorElement,
    timeInspectorElement,
    dateInspectorElement,
    weatherInspectorElement,
    lineChartInspectorElement,
    panelFrameInspectorFormElement,
    navigationInspectorFormElement,
    homeElements,
    historyEntries,
    refreshDirtyState,
    historyState,
    renderComponentLists,
    writeError,
    syncHistoryButtons,
    initActionPopupConfig,
    mutateDocument,
    entitiesByEntityId,
    devicesByDeviceId,
    removedComponent,
    ensureEditorRenderer,
    closePopupEntityMenus,
    renderPopupEntityOptions,
    positionPopupEntityMenu,
    syncPopupEntityButton,
    iconButtonPreviewDetailsElement,
    airConditionerPreviewDetailsElement,
    imageLayoutOptionsElement,
    imageOpacityInputElement,
    imageLeftInputElement,
    imageTopInputElement,
    imageScaleInputElement,
    imageRotationInputElement,
    imageLabelElement,
    coverMotorButtonElement,
    setComponentsRotation,
  } = deps

  componentMenuElement.addEventListener('click', (menuClickEvent: any) => {
    const menuComponentId = editorCtx.menuComponentId,
      componentAction = menuClickEvent.target.closest('[data-component-action]')?.dataset.componentAction,
      labelColorElement = menuClickEvent.target.closest('[data-label-color]')
    if (!menuComponentId || (!componentAction && !labelColorElement)) return
    const actionComponentIds = editorCtx.selectedComponentIdsSet.has(menuComponentId)
      ? [...editorCtx.selectedComponentIdsSet]
      : [menuComponentId]
    if ((closeComponentMenu(), componentAction === 'copy')) {
      duplicateComponents(actionComponentIds, menuComponentId)
      return
    }
    if (componentAction === 'group') {
      groupSelectedComponents(actionComponentIds)
      return
    }
    if (componentAction === 'ungroup') {
      ungroupComponent(menuComponentId)
      return
    }
    if (componentAction === 'rename-group') {
      openGroupRenameDialog(menuComponentId)
      return
    }
    if (componentAction === 'copy-to-page') {
      openCopyComponentDialog(actionComponentIds)
      return
    }
    if (componentAction === 'visibility') {
      const visibilityFlags = actionComponentIds
        .map(
          (onCopyComponentSuccessGoButtonClick) =>
            findComponent(editorCtx.activeProject?.document, onCopyComponentSuccessGoButtonClick)?.component,
        )
        .filter(Boolean)
        .map((onCopyComponentSuccessDialogClick) => onCopyComponentSuccessDialogClick.style?.visible !== false)
      if (
        visibilityFlags.length !== actionComponentIds.length ||
        !visibilityFlags.length ||
        !visibilityFlags.every((copySuccessBackdropEvent) => copySuccessBackdropEvent === visibilityFlags[0])
      )
        return
      setComponentsVisibility(actionComponentIds, !visibilityFlags[0])
      return
    }
    if (componentAction === 'delete') {
      deleteComponentIds(actionComponentIds)
      return
    }
    labelColorElement && setComponentsLabelColor(actionComponentIds, labelColorElement.dataset.labelColor)
  })
  /* 控件删除已迁 confirmAction，不再绑定 #delete-component-dialog */
  copyComponentPageCloseButtonElement.addEventListener('click', () => copyComponentPageDialogElement.close())
  copyComponentPageCancelButtonElement.addEventListener('click', () => copyComponentPageDialogElement.close())
  copyComponentPageDialogElement.addEventListener('click', (onCopyComponentPageProjectSelectChange: any) => {
    onCopyComponentPageProjectSelectChange.target === copyComponentPageDialogElement &&
      copyComponentPageDialogElement.close()
  })
  copyComponentSuccessStayElement.addEventListener('click', () => {
    ;(editorCtx.copySuccessNavigationTarget = null), copyComponentSuccessDialogElement.close()
  })
  copyComponentSuccessGoElement.addEventListener('click', () => {
    handleCopySuccessConfirm().catch(handleOperationError)
  })
  copyComponentSuccessDialogElement.addEventListener('click', (onCopyComponentPageFormSubmit: any) => {
    onCopyComponentPageFormSubmit.target === copyComponentSuccessDialogElement &&
      ((editorCtx.copySuccessNavigationTarget = null), copyComponentSuccessDialogElement.close())
  })
  copyComponentPageScopeSelectElement.addEventListener('change', () => {
    renderCopyComponentDialog()
  })
  copyComponentPageProjectSelectElement.addEventListener('change', () => {
    copyComponentPageScopeSelectElement.value === 'other' && renderCopyComponentDialog()
  })
  copyComponentPageFormElement.addEventListener('submit', async (copyComponentSubmitEvent: any) => {
    copyComponentSubmitEvent.preventDefault()
    let componentIdsToCopy: any[] = []
    try {
      componentIdsToCopy = JSON.parse(copyComponentPageDialogElement.dataset.componentIds || '[]')
    } catch {
      componentIdsToCopy = []
    }
    const copyTargetValue = copyComponentPageTargetElement.value,
      isCrossProjectCopy = copyComponentPageScopeSelectElement.value === 'other',
      // 检查失效配置是异步的：期间源仪表盘若被改过，再复制会把别人的修改盖回去。
      copySourceProjectId = editorCtx.activeProject?.projectId,
      copySourceSignature = documentSignature(editorCtx.activeProject?.document)
    if (!(!editorCtx.activeProject || !componentIdsToCopy.length || !copyTargetValue)) {
      ;(copyComponentPageSubmitElement.disabled = true),
        setSettingsMessage(copyComponentPageMessageElement, '正在复制控件…')
      try {
        if (isCrossProjectCopy) {
          const copyTargetProjectId = copyComponentPageProjectSelectElement.value
          if (
            !copyTargetProjectId ||
            !editorCtx.copyTargetDraft ||
            editorCtx.copyTargetDraft.projectId !== copyTargetProjectId
          )
            throw new Error('目标仪表盘尚未加载完成，请稍后重试。')
          const targetProjectDraftDocument = clone(editorCtx.copyTargetDraft.document),
            copyScaleMode = copyComponentScaleOptionsElement.hidden
              ? 'none'
              : copyComponentPageFormElement.elements.copyScaleMode.value
          let droppedActionCount = 0
          const copiedComponents = copyComponentsAcrossDocuments(
            editorCtx.activeProject.document,
            targetProjectDraftDocument,
            componentIdsToCopy,
            copyTargetValue,
            {
              cloneValue: clone,
              createId: () => newId('component'),
              componentLabel: componentLabelImpl,
              scaleMode: copyScaleMode,
              onInvalidAction: () => {
                droppedActionCount += 1
              },
            },
          )
          if (!copiedComponents.length) throw new Error('目标页面或源控件已发生变化，请重新操作。')
          // 复制前先清掉目标副本里指向不存在模型的绑定（源控件不动）。
          let copyTargetDocument = targetProjectDraftDocument
          const isCopyStillCurrent = () =>
            !!editorCtx.activeProject &&
            editorCtx.activeProject.projectId === copySourceProjectId &&
            copyComponentPageDialogElement.open
          if (hasInteractionBindings(copiedComponents)) {
            const repairedTarget = await workspaceHistoryDeps().bindingRepair?.prepare({
              panelDocument: copyTargetDocument,
              componentIds: copiedComponents.map((copiedComponentItem: any) => copiedComponentItem.id),
              mode: 'copy',
              isCurrent: isCopyStillCurrent,
            })
            if (!repairedTarget || !isCopyStillCurrent()) {
              isCopyStillCurrent() &&
                setSettingsMessage(copyComponentPageMessageElement, '已取消复制，原配置保持不变。')
              return
            }
            // 检查期间源仪表盘被改过：再复制会把别的修改盖回去。
            if (copySourceSignature !== documentSignature(editorCtx.activeProject.document))
              throw new Error('检查期间源仪表盘已有新修改，请重新复制。')
            copyTargetDocument = repairedTarget.document || copyTargetDocument
          }
          const copyDraftResponse = await requestJson(
            '/projects/' + encodeURIComponent(copyTargetProjectId) + '/draft',
            {
              method: 'PUT',
              body: JSON.stringify({
                revision: editorCtx.copyTargetDraft.revision,
                globalPopupRevision: editorCtx.copyTargetDraft.globalPopupRevision,
                globalPopupsDirty: false,
                popupPagesSupported: true,
                document: copyTargetDocument,
              }),
            },
          )
          editorCtx.copyTargetDraft = copyDraftResponse
          const copyTargetProject = editorCtx.projects.find(
            (copyTargetCandidate: any) => copyTargetCandidate.id === copyTargetProjectId,
          )
          copyTargetProject && (copyTargetProject.draftRevision = copyDraftResponse.revision)
          const copyTargetProjectName = copyTargetProject?.name || '目标仪表盘',
            copyTargetPageLabel = copyComponentPageTargetElement.selectedOptions[0]?.textContent || '目标区域',
            cleanupNotice = droppedActionCount
              ? '（已清理 ' + droppedActionCount + ' 个目标仪表盘不存在的跳转或弹窗动作）'
              : ''
          copyComponentPageDialogElement.close(),
            showCopySuccessDialog(
              '已复制 ' +
                copiedComponents.length +
                ' 个控件到“' +
                copyTargetProjectName +
                '”的“' +
                copyTargetPageLabel +
                '”，并已保存' +
                cleanupNotice +
                '。',
              {
                projectId: copyTargetProjectId,
                pagePath:
                  copyTargetValue === 'shared'
                    ? editorCtx.copyTargetDraft.document.pages?.[0]?.path
                    : copyTargetValue.replace(/^page:/, ''),
                scope: copyTargetValue === 'shared' ? 'shared' : 'page',
              },
            )
          return
        }
        const localDraftDocument = clone(editorCtx.activeProject.document),
          copiedLocalComponents = copyComponentsToTarget(localDraftDocument, componentIdsToCopy, copyTargetValue, {
            cloneValue: clone,
            createId: () => newId('component'),
            componentLabel: componentLabelImpl,
          })
        if (!copiedLocalComponents.length) throw new Error('目标页面或源控件已发生变化，请重新操作。')
        // 先清掉副本里的失效配置；期间文档又被改过就要求重新复制。
        let localCopyDocument = localDraftDocument
        if (hasInteractionBindings(copiedLocalComponents)) {
          const isLocalCopyCurrent = () =>
            !!editorCtx.activeProject &&
            editorCtx.activeProject.projectId === copySourceProjectId &&
            copyComponentPageDialogElement.open
          const repairedLocalCopy = await workspaceHistoryDeps().bindingRepair?.prepare({
            panelDocument: localCopyDocument,
            componentIds: copiedLocalComponents.map((copiedComponentItem: any) => copiedComponentItem.id),
            mode: 'copy',
            isCurrent: isLocalCopyCurrent,
          })
          if (!repairedLocalCopy || !isLocalCopyCurrent()) {
            isLocalCopyCurrent() && setSettingsMessage(copyComponentPageMessageElement, '已取消复制，原配置保持不变。')
            return
          }
          if (copySourceSignature !== documentSignature(editorCtx.activeProject.document))
            throw new Error('检查期间仪表盘已有新修改，请重新复制。')
          localCopyDocument = repairedLocalCopy.document || localCopyDocument
        }
        ;(editorCtx.selectedComponentId = copiedLocalComponents[0].id),
          (editorCtx.selectedComponentIdsSet = new Set(
            copiedLocalComponents.map((copiedComponentItem) => copiedComponentItem.id),
          )),
          (editorCtx.selectionAnchorComponentId = copiedLocalComponents[0].id)
        const renamedPagePath =
            copyTargetValue === 'shared' ? pageSelectElement.value : copyTargetValue.replace(/^page:/, ''),
          localCopyTargetLabel = copyComponentPageTargetElement.selectedOptions[0]?.textContent || '目标区域'
        if (!(await projectSummary(localCopyDocument, renamedPagePath))) return
        copyComponentPageDialogElement.close(),
          showCopySuccessDialog(
            '已复制 ' + copiedLocalComponents.length + ' 个控件到“' + localCopyTargetLabel + '”，并已保存。',
            {
              projectId: editorCtx.activeProject.projectId,
              pagePath: renamedPagePath,
              scope: copyTargetValue === 'shared' ? 'shared' : 'page',
            },
          )
      } catch (onDeleteComponentConfirmButtonClick: any) {
        setSettingsMessage(copyComponentPageMessageElement, onDeleteComponentConfirmButtonClick.message, 'error')
      } finally {
        ;(!isCrossProjectCopy || !copyComponentPageMessageElement.classList.contains('success')) &&
          (copyComponentPageSubmitElement.disabled = false)
      }
    }
  })
  /* 控件删除已迁 confirmAction（deleteComponentIds） */
  imageInspectorElement.addEventListener('submit', (onIconButtonEffectInspectorFormSubmit: any) =>
    onIconButtonEffectInspectorFormSubmit.preventDefault(),
  )
  iconButtonEffectInspectorElement.addEventListener('submit', (iconButtonEffectInspectorSubmitEvent: any) =>
    iconButtonEffectInspectorSubmitEvent.preventDefault(),
  )
  titleButtonInspectorElement.addEventListener('submit', (onTitleButtonInspectorFormSubmit: any) =>
    onTitleButtonInspectorFormSubmit.preventDefault(),
  )
  lightStatisticsInspectorElement.addEventListener('submit', (titleButtonInspectorSubmitEvent: any) =>
    titleButtonInspectorSubmitEvent.preventDefault(),
  )
  iconButtonInspectorElement.addEventListener('submit', (onLightStatisticsInspectorFormSubmit: any) =>
    onLightStatisticsInspectorFormSubmit.preventDefault(),
  )
  vacuumMapInspectorElement.addEventListener('submit', (lightStatisticsInspectorSubmitEvent: any) =>
    lightStatisticsInspectorSubmitEvent.preventDefault(),
  )
  cameraInspectorElement.addEventListener('submit', (onIconButtonInspectorFormSubmit: any) =>
    onIconButtonInspectorFormSubmit.preventDefault(),
  )
  airConditionerInspectorElement.addEventListener('submit', (iconButtonInspectorSubmitEvent: any) =>
    iconButtonInspectorSubmitEvent.preventDefault(),
  )
  timeInspectorElement.addEventListener('submit', (onVacuumMapInspectorFormSubmit: any) =>
    onVacuumMapInspectorFormSubmit.preventDefault(),
  )
  dateInspectorElement.addEventListener('submit', (vacuumMapInspectorSubmitEvent: any) =>
    vacuumMapInspectorSubmitEvent.preventDefault(),
  )
  weatherInspectorElement.addEventListener('submit', (onCameraInspectorFormSubmit: any) =>
    onCameraInspectorFormSubmit.preventDefault(),
  )
  lineChartInspectorElement.addEventListener('submit', (cameraInspectorSubmitEvent: any) =>
    cameraInspectorSubmitEvent.preventDefault(),
  )
  panelFrameInspectorFormElement.addEventListener('submit', (onAirConditionerInspectorFormSubmit: any) =>
    onAirConditionerInspectorFormSubmit.preventDefault(),
  )
  navigationInspectorFormElement.addEventListener('submit', (airConditionerInspectorSubmitEvent: any) =>
    airConditionerInspectorSubmitEvent.preventDefault(),
  )
  const { airConditionerInspectorSubmitEventById, onTimeInspectorFormSubmitById } =
    createInspectorSubmitTables(homeElements)
  for (const [onTimeInspectorFormSubmit, timeInspectorSubmitEvent] of airConditionerInspectorSubmitEventById) {
    onTimeInspectorFormSubmit.addEventListener('focus', () => {
      !editorCtx.activeProject ||
        !editorCtx.selectedComponentId ||
        onTimeInspectorFormSubmitById.set(onTimeInspectorFormSubmit, {
          componentId: editorCtx.selectedComponentId,
          before: historyEntries(),
          historyRecorded: false,
        })
    })
    onTimeInspectorFormSubmit.addEventListener('input', () => {
      if (!editorCtx.activeProject || !editorCtx.selectedComponentId) return
      const timeInspectorSubmitEventState = findComponent(
          editorCtx.activeProject.document,
          editorCtx.selectedComponentId,
        ),
        timeInspectorSubmitEventValue = timeInspectorSubmitEvent.componentTypes || [
          timeInspectorSubmitEvent.componentType,
        ]
      if (
        !timeInspectorSubmitEventState?.component ||
        !timeInspectorSubmitEventValue.includes(timeInspectorSubmitEventState.component.type)
      )
        return
      const onDateInspectorFormSubmitState = timeInspectorSubmitEvent.getValue
          ? timeInspectorSubmitEvent.getValue()
          : onTimeInspectorFormSubmit.value,
        onDateInspectorFormSubmitValue = timeInspectorSubmitEvent.trim
          ? onDateInspectorFormSubmitState.trim()
          : onDateInspectorFormSubmitState
      if (
        String(timeInspectorSubmitEventState.component.properties?.[timeInspectorSubmitEvent.property] || '') ===
        onDateInspectorFormSubmitValue
      )
        return
      let onDateInspectorFormSubmitConfig = onTimeInspectorFormSubmitById.get(onTimeInspectorFormSubmit)
      ;(!onDateInspectorFormSubmitConfig ||
        onDateInspectorFormSubmitConfig.componentId !== editorCtx.selectedComponentId) &&
        ((onDateInspectorFormSubmitConfig = {
          componentId: editorCtx.selectedComponentId,
          before: historyEntries(),
          historyRecorded: false,
        }),
        onTimeInspectorFormSubmitById.set(onTimeInspectorFormSubmit, onDateInspectorFormSubmitConfig)),
        onDateInspectorFormSubmitConfig.historyRecorded ||
          (refreshDirtyState(historyState.undo, onDateInspectorFormSubmitConfig.before),
          (historyState.redo = []),
          (onDateInspectorFormSubmitConfig.historyRecorded = true)),
        (timeInspectorSubmitEventState.component.properties = {
          ...(timeInspectorSubmitEventState.component.properties || {}),
          [timeInspectorSubmitEvent.property]: onDateInspectorFormSubmitValue,
        }),
        timeInspectorSubmitEvent.property === 'label' &&
          (renderComponentLists(),
          editorCtx.editorRenderer?.previewComponentProperties(timeInspectorSubmitEventState.component.id, {
            label: onDateInspectorFormSubmitValue,
          }),
          editorCtx.dashboardPreviewRenderer?.previewComponentProperties(timeInspectorSubmitEventState.component.id, {
            label: onDateInspectorFormSubmitValue,
          })),
        timeInspectorSubmitEvent.componentType === 'navigation-button' &&
          timeInspectorSubmitEvent.property !== 'label' &&
          editorCtx.editorRenderer?.previewComponentProperties(timeInspectorSubmitEventState.component.id, {
            [timeInspectorSubmitEvent.property]: onDateInspectorFormSubmitValue,
          }),
        timeInspectorSubmitEvent.componentType === 'panel-frame' &&
          timeInspectorSubmitEvent.property !== 'label' &&
          editorCtx.editorRenderer?.previewComponentProperties(timeInspectorSubmitEventState.component.id, {
            [timeInspectorSubmitEvent.property]: onDateInspectorFormSubmitValue,
          }),
        timeInspectorSubmitEvent.componentType === 'icon-button-effect' &&
          timeInspectorSubmitEvent.property !== 'label' &&
          editorCtx.editorRenderer?.previewComponentProperties(timeInspectorSubmitEventState.component.id, {
            [timeInspectorSubmitEvent.property]: onDateInspectorFormSubmitValue,
          }),
        ['title-button', 'light-statistics', 'icon-button', 'air-conditioner'].includes(
          timeInspectorSubmitEvent.componentType,
        ) &&
          timeInspectorSubmitEvent.property !== 'label' &&
          editorCtx.editorRenderer?.previewComponentProperties(timeInspectorSubmitEventState.component.id, {
            [timeInspectorSubmitEvent.property]: onDateInspectorFormSubmitValue,
          }),
        writeError(),
        syncHistoryButtons()
    })
    onTimeInspectorFormSubmit.addEventListener('blur', () =>
      onTimeInspectorFormSubmitById.delete(onTimeInspectorFormSubmit),
    )
  }
  initActionPopupConfig()
  attachDateInspectorSubmit({
    get selectedComponentId() {
      return editorCtx.selectedComponentId
    },
    mutateDocument,
    get entities() {
      return editorCtx.entities
    },
    pageSelectElement,
    entitiesByEntityId,
    devicesByDeviceId,
    removedComponent,
    get editorMode() {
      return editorCtx.editorMode
    },
    handleOperationError,
    ensureEditorRenderer,
  })

  attachDocumentEntityPickerDismiss({
    closePopupEntityMenus,
    renderPopupEntityOptions,
    positionPopupEntityMenu,
    syncPopupEntityButton,
    iconButtonPreviewDetailsElement,
    removedComponent,
    ensureEditorRenderer,
    handleOperationError,
    airConditionerPreviewDetailsElement,
    imageLayoutOptionsElement,
    get selectedComponentId() {
      return editorCtx.selectedComponentId
    },
    mutateDocument,
    imageInspectorElement,
    get activeProject() {
      return editorCtx.activeProject
    },
    imageOpacityInputElement,
    get editorRenderer() {
      return editorCtx.editorRenderer
    },
    imageLeftInputElement,
    imageTopInputElement,
    imageScaleInputElement,
    imageRotationInputElement,
    imageLabelElement,
    coverMotorButtonElement,
    setComponentsRotation,
  })

  return { airConditionerInspectorSubmitEventById, onTimeInspectorFormSubmitById }
}
