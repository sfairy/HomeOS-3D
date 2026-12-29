/**
 * 编辑器引导期的接线：依赖袋绑定、素材对话框、框选、户型图消息、检查器上下文、导航样式与情景弹窗。
 */
import { AirConditionerInspectorContext } from '../inspectors/home/air-conditioner-inspector'
import { BoundDeps } from '../assets/icons'
import { IconButtonInspectorContext } from '../inspectors/home/icon-button-inspector'
import { LineChartInspectorContext } from '../inspectors/home/line-chart-inspector'
import { LooseImpl } from '../assets/icons'
import { NavigationInspectorContext } from '../inspectors/home/navigation-inspector'
import { applyAutoDiagramCameraState } from '../lifecycle/auto-diagram-camera'
import { autoDiagramCameraSignature } from '../lifecycle/auto-diagram-camera'
import { createScenePopupEditor } from '../editor-tools'
import { normalizeAutoDiagramCamera } from '../lifecycle/auto-diagram-camera'
import { syncAutoDiagramAppearance } from '@/studio/authoring/plan/auto-diagram-state'
import { openScenePopupEntityPicker } from '../canvas/entity'
import { openScenePopupIconPicker } from '../canvas/entity'
import { scenePopupEnabled } from '../../renderer/scene-popup-model'
import { componentFamiliesForTypes, ensureRegistryComponents } from '../../renderer/registry/index'

/**
 * 生成一个「deps 域绑定器」。
 *
 * @param getDeps 每次调用时取当前 deps 快照的工厂（保持旧包装的「延迟读取」语义）
 * @returns 接受实现表、返回同形绑定函数的函数
 */
export function bindDeps<D>(getDeps: () => D) {
  return <M extends Record<string, (deps: D, ...args: never[]) => unknown>>(impls: M): BoundDeps<M> => {
    const bound: Record<string, (...args: never[]) => unknown> = {}
    for (const key of Object.keys(impls) as (keyof M & string)[]) {
      const impl = impls[key] as unknown as LooseImpl<D>
      bound[key] = (...args: never[]) => impl(getDeps(), ...args)
    }
    return bound as unknown as BoundDeps<M>
  }
}

/* 资源/项目/页面/页脚弹窗的按钮与表单装配。
 *
 * 从 `home/lifecycle/boot.ts` 整块搬出：只读 DOM 句柄与实现函数，
 * 写的是 `editorCtx` 与草稿文档，不回写闭包变量。
 */
import { appendLightStatistics3dEntities, LIGHT_STATISTICS_ENTITY_LIMIT } from '@/studio/shared/light-statistics-import'
export function bindAssetDialogWiring(deps: Record<string, any>): void {
  const {
    addComponentButtonElement,
    applyAssetNaturalSize,
    applyCollectionLayerOrder,
    clone,
    closeOtherPickerMenus,
    componentTemplateCloseElement,
    componentTemplateDialogElement,
    componentTemplateListElement,
    coverMotorButtonElement,
    createComponentFromTemplate,
    discardRecoverySnapshot,
    documentSource,
    editorCtx,
    entityLoadError,
    errorDialogCloseButtonElement,
    errorDialogCloseElement,
    errorDialogConfirmElement,
    closeProjectMenu,
    findAssetById,
    findComponent,
    handleOperationError,
    hideAssetLargePreview,
    historyEntry,
    historyState,
    ibeAssetButtonElement,
    ibeAssetFolderElement,
    ibeAssetMenuElement,
    ibeAssetOptionsElement,
    ibeAssetSearchElement,
    imageAssetButtonElement,
    imageAssetFolderSelectElement,
    imageAssetMenuElement,
    imageAssetOptionsElement,
    imageAssetSearchInputElement,
    leftFolderName,
    loadNavigationIconOptions,
    measureAssetImageSize,
    mutateDocument,
    newId,
    nextTemplateInstanceName,
    pageBackgroundAssetButtonElement,
    pageSelectElement,
    positionEffectAssetMenu,
    positionImageAssetMenu,
    projectSelectElement,
    recoveryDialogElement,
    recoveryDiscardElement,
    recoveryDownloadElement,
    recoveryRestoreElement,
    setRecoverySaveAttempts,
    redoElement,
    refreshComponentDialogScale,
    reloadAssetCatalog,
    renderComponentLists,
    renderComponentTemplates,
    renderEditorWorkspace,
    renderEffectAssetOptions,
    renderImageAssetOptions,
    scheduleAssetPreview,
    selectComponent,
    setComponentScope,
    setEditorMode,
    settleAutoDiagramDialog,
    showDashboardPreviewButtonElement,
    showEditorPreviewButtonElement,
    showPageComponentsElement,
    showPageEditorElement,
    showPopupEditorElement,
    showSharedComponentsElement,
    syncAssetFolderOptions,
    syncDefaultPageAction,
    syncHistoryButtons,
    syncSharedComponentReferenceOrder,
    undoElement,
    value,
    writeError,
  } = deps
  /**
   * 把选中的资产写进**页面背景**组件（同一份拾取器、不同落点）。
   *
   * 只写 `assetId`，不改 `backgroundSource`：来源由检查器的「内置背景 / 图片」
   * 分段按钮决定，选图入口本身只在来源为 `image` 时可见（与 `onSelect` 同口径）。
   * 页面背景不需要 `fit` / 原始尺寸，所以返回 `true` 让调用方跳过图片控件的尺寸探测。
   */
  const applyPageBackgroundAssetId = (componentId: string, nextAssetId: string): boolean => {
    const selectedComponent = findComponent(editorCtx.activeProject?.document, componentId)?.component
    if (selectedComponent?.type !== 'page-background') return false
    if (selectedComponent.properties?.backgroundSource !== 'image') return true
    mutateDocument((assetDraftDocument: any) => {
      const backgroundComponent = findComponent(assetDraftDocument, componentId)?.component
      if (backgroundComponent?.type !== 'page-background') return
      backgroundComponent.properties = {
        ...(backgroundComponent.properties || {}),
        assetId: nextAssetId,
      }
    })
    return true
  }
  /* 图片 / 导图文件夹删除已迁 confirmAction（requestDeleteUserAsset / requestDeleteAssetFolder） */
  /**
   * 开 / 关图片资产拾取器。
   *
   * 抽成函数是为了两个锚点共用：图片检查器（`#image-asset-button`）与页面背景检查器
   * （`#page-background-asset-button`）。里页面背景的「选择图片」用的就是同一个
   * 资产列表，只是锚点换成背景检查器那一格。
   */
  const setImageAssetMenuOpen = async (anchorElement: any, open: boolean) => {
    closeOtherPickerMenus(open ? 'asset' : null)
    imageAssetMenuElement.hidden = !open
    anchorElement.setAttribute('aria-expanded', String(open))
    if (!open) return
    try {
      await reloadAssetCatalog({ refreshInspector: false })
      leftFolderName('image')
    } catch (existingPopupModule: any) {
      handleOperationError(existingPopupModule)
    }
    renderImageAssetOptions(imageAssetSearchInputElement.value)
    positionImageAssetMenu(anchorElement)
    window.requestAnimationFrame(() => {
      positionImageAssetMenu(anchorElement)
      imageAssetSearchInputElement.focus({ preventScroll: true })
    })
  }
  imageAssetButtonElement.addEventListener('click', () => {
    void setImageAssetMenuOpen(imageAssetButtonElement, imageAssetMenuElement.hidden)
  })
  pageBackgroundAssetButtonElement?.addEventListener('click', () => {
    void setImageAssetMenuOpen(pageBackgroundAssetButtonElement, imageAssetMenuElement.hidden)
  })
  imageAssetFolderSelectElement.addEventListener('change', () => {
    ;(editorCtx.imageAssetFolderState = imageAssetFolderSelectElement.value),
      (imageAssetSearchInputElement.value = ''),
      syncAssetFolderOptions('image'),
      renderImageAssetOptions()
  })
  imageAssetSearchInputElement.addEventListener('input', () =>
    renderImageAssetOptions(imageAssetSearchInputElement.value),
  )
  imageAssetOptionsElement.addEventListener('pointerover', (popupModuleDraftDocument: any) => {
    const popupModuleDraftPopupElement = popupModuleDraftDocument.target.closest('[data-asset-id]')
    if (!popupModuleDraftPopupElement || popupModuleDraftPopupElement.contains(popupModuleDraftDocument.relatedTarget))
      return
    const popupAsset = findAssetById(popupModuleDraftPopupElement.dataset.assetId)
    scheduleAssetPreview(popupAsset, popupModuleDraftPopupElement)
  })
  imageAssetOptionsElement.addEventListener('pointerleave', hideAssetLargePreview)
  imageAssetOptionsElement.addEventListener('scroll', hideAssetLargePreview)
  imageAssetOptionsElement.addEventListener('click', async (popupModulePopupMatch: any) => {
    const popupModuleExistingElement = popupModulePopupMatch.target.closest('[data-asset-id]')
    if (!popupModuleExistingElement || !editorCtx.selectedComponentId) return
    const popupModuleMatchState = editorCtx.selectedComponentId,
      assetId = popupModuleExistingElement.dataset.assetId
    if ((hideAssetLargePreview(), closeOtherPickerMenus(), !assetId)) {
      mutateDocument((popupModuleMatch: any) => {
        const removedDeviceType = findComponent(popupModuleMatch, popupModuleMatchState)?.component
        // 页面背景：只是清掉自己的 assetId，不动图片控件的 fit / 原始尺寸。
        removedDeviceType?.type === 'page-background' &&
          (removedDeviceType.properties = {
            ...(removedDeviceType.properties || {}),
            assetId: '',
          })
        !removedDeviceType ||
          removedDeviceType.type !== 'image' ||
          ((removedDeviceType.properties = {
            ...(removedDeviceType.properties || {}),
            fit: 'contain',
          }),
          delete removedDeviceType.properties.assetId,
          delete removedDeviceType.properties.naturalWidth,
          delete removedDeviceType.properties.naturalHeight)
      })
      return
    }
    if (applyPageBackgroundAssetId(popupModuleMatchState, assetId)) return
    const selectedAsset = findAssetById(assetId)
    if (selectedAsset)
      try {
        const assetImageSize = await measureAssetImageSize(selectedAsset)
        mutateDocument((remainingPopupPropertiesState: any) => {
          const remainingPopupProperties = findComponent(
            remainingPopupPropertiesState,
            popupModuleMatchState,
          )?.component
          !remainingPopupProperties ||
            remainingPopupProperties.type !== 'image' ||
            applyAssetNaturalSize(remainingPopupProperties, assetId, assetImageSize)
        })
      } catch (caughtErrorFlag: any) {
        handleOperationError(caughtErrorFlag)
      }
  })
  ibeAssetButtonElement.addEventListener('click', async () => {
    const ibeAssetMenuWasHidden = ibeAssetMenuElement.hidden
    if (
      (closeOtherPickerMenus(ibeAssetMenuWasHidden ? 'ibe-asset' : null),
      (ibeAssetMenuElement.hidden = !ibeAssetMenuWasHidden),
      ibeAssetButtonElement.setAttribute('aria-expanded', String(ibeAssetMenuWasHidden)),
      !!ibeAssetMenuWasHidden)
    ) {
      try {
        await reloadAssetCatalog({
          refreshInspector: false,
        }),
          leftFolderName('ibe')
      } catch (caughtErrorSlot: any) {
        handleOperationError(caughtErrorSlot)
      }
      renderEffectAssetOptions(ibeAssetSearchElement.value),
        positionEffectAssetMenu(),
        window.requestAnimationFrame(() => {
          positionEffectAssetMenu(),
            ibeAssetSearchElement.focus({
              preventScroll: true,
            })
        })
    }
  })
  ibeAssetFolderElement.addEventListener('change', () => {
    ;(editorCtx.effectAssetFolderState = ibeAssetFolderElement.value),
      (ibeAssetSearchElement.value = ''),
      syncAssetFolderOptions('ibe'),
      renderEffectAssetOptions()
  })
  ibeAssetSearchElement.addEventListener('input', () => renderEffectAssetOptions(ibeAssetSearchElement.value))
  ibeAssetOptionsElement.addEventListener('pointerover', (bindDocumentPointerSectionState: any) => {
    const bindDocumentPointerSectionElement = bindDocumentPointerSectionState.target.closest('[data-asset-id]')
    !bindDocumentPointerSectionElement ||
      bindDocumentPointerSectionElement.contains(bindDocumentPointerSectionState.relatedTarget) ||
      scheduleAssetPreview(
        findAssetById(bindDocumentPointerSectionElement.dataset.assetId),
        bindDocumentPointerSectionElement,
        ibeAssetMenuElement,
      )
  })
  ibeAssetOptionsElement.addEventListener('pointerleave', hideAssetLargePreview)
  ibeAssetOptionsElement.addEventListener('scroll', hideAssetLargePreview)
  ibeAssetOptionsElement.addEventListener('click', async (bindDocumentPointerSection: any) => {
    const popupMenuRectElementElement = bindDocumentPointerSection.target.closest('[data-asset-id]'),
      entryStateKey = editorCtx.selectedComponentId
    if (!popupMenuRectElementElement || !entryStateKey) return
    const menuAssetId = popupMenuRectElementElement.dataset.assetId
    hideAssetLargePreview(), closeOtherPickerMenus()
    const targetAsset = menuAssetId ? findAssetById(menuAssetId) : null
    let entryStatePath: any = null
    if (targetAsset)
      try {
        entryStatePath = await measureAssetImageSize(targetAsset)
      } catch (entryStateText: any) {
        handleOperationError(entryStateText)
        return
      }
    mutateDocument((entryStateCount: any) => {
      const onDocumentPointerdownState = findComponent(entryStateCount, entryStateKey)?.component
      !onDocumentPointerdownState ||
        onDocumentPointerdownState.type !== 'icon-button-effect' ||
        ((onDocumentPointerdownState.properties = {
          ...(onDocumentPointerdownState.properties || {}),
        }),
        menuAssetId && entryStatePath
          ? ((onDocumentPointerdownState.properties.effectAssetId = menuAssetId),
            (onDocumentPointerdownState.properties.effectNaturalWidth = entryStatePath.width),
            (onDocumentPointerdownState.properties.effectNaturalHeight = entryStatePath.height),
            delete onDocumentPointerdownState.properties.effectWidth,
            delete onDocumentPointerdownState.properties.effectHeight)
          : (delete onDocumentPointerdownState.properties.effectAssetId,
            delete onDocumentPointerdownState.properties.effectNaturalWidth,
            delete onDocumentPointerdownState.properties.effectNaturalHeight))
    })
  })
  undoElement.addEventListener('click', () => entityLoadError('undo'))
  redoElement.addEventListener('click', () => entityLoadError('redo'))
  recoveryRestoreElement.addEventListener('click', () => {
    // 冲突态不允许直接恢复：服务器已有别处更新，直接盖回去会丢别人的编辑。
    if (editorCtx.recoveryConflict) return
    if (!editorCtx.recoverySnapshot || !editorCtx.activeProject) {
      recoveryDialogElement.close()
      return
    }
    const recoverySnapshot = editorCtx.recoverySnapshot
    // 恢复时把快照里记录的保存尝试接回来，后续保存继续累积指纹。
    setRecoverySaveAttempts(Array.isArray(recoverySnapshot.saveAttempts) ? clone(recoverySnapshot.saveAttempts) : [])
    ;(editorCtx.recoverySnapshot = null),
      (editorCtx.recoveryConflict = false),
      (editorCtx.activeProject = {
        ...editorCtx.activeProject,
        document: clone(recoverySnapshot.document),
      }),
      (editorCtx.selectedComponentId = findComponent(
        editorCtx.activeProject.document,
        recoverySnapshot.selectedComponentId,
      )
        ? recoverySnapshot.selectedComponentId
        : null)
    const onDocumentPointerdownValue = Array.isArray(recoverySnapshot.selectedComponentIds)
      ? recoverySnapshot.selectedComponentIds.filter((filteredItemsKey: any) =>
          findComponent(editorCtx.activeProject.document, filteredItemsKey),
        )
      : []
    ;(editorCtx.selectedComponentIdsSet = new Set(
      onDocumentPointerdownValue.length
        ? onDocumentPointerdownValue
        : editorCtx.selectedComponentId
          ? [editorCtx.selectedComponentId]
          : [],
    )),
      (editorCtx.selectionAnchorComponentId = editorCtx.selectedComponentId),
      (historyState.undo = Array.isArray(recoverySnapshot.undo) ? clone(recoverySnapshot.undo) : []),
      (historyState.redo = Array.isArray(recoverySnapshot.redo) ? clone(recoverySnapshot.redo) : []),
      recoveryDialogElement.close(),
      renderEditorWorkspace(recoverySnapshot.selectedPath || null),
      writeError(),
      syncHistoryButtons()
  })
  recoveryDiscardElement.addEventListener('click', () => {
    discardRecoverySnapshot(editorCtx.activeProject?.projectId),
      (editorCtx.recoverySnapshot = null),
      (editorCtx.recoveryConflict = false),
      setRecoverySaveAttempts([]),
      recoveryDialogElement.close(),
      writeError(),
      syncHistoryButtons()
  })
  recoveryDownloadElement.addEventListener('click', () => {
    // 冲突时唯一的「保底」出口：把整份未保存副本下载成 JSON，让用户自己核对。
    const downloadedRecovery = editorCtx.recoverySnapshot
    if (!downloadedRecovery || downloadedRecovery.projectId !== editorCtx.activeProject?.projectId) return
    const downloadUrl = URL.createObjectURL(
        new Blob([JSON.stringify({ format: 'ha-bridge-unsaved-recovery-v1', ...downloadedRecovery }, null, 2)], {
          type: 'application/json',
        }),
      ),
      downloadLink = document.createElement('a')
    ;(downloadLink.href = downloadUrl),
      (downloadLink.download = 'HA-Bridge-未保存副本.json'),
      document.body.append(downloadLink),
      downloadLink.click(),
      downloadLink.remove(),
      setTimeout(() => URL.revokeObjectURL(downloadUrl), 0)
  })
  recoveryDialogElement.addEventListener('cancel', (onDocumentPointerdownConfig: any) =>
    onDocumentPointerdownConfig.preventDefault(),
  )
  errorDialogCloseElement.addEventListener('click', () => errorDialogCloseButtonElement.close())
  errorDialogConfirmElement.addEventListener('click', () => errorDialogCloseButtonElement.close())
  errorDialogCloseButtonElement.addEventListener('click', (onDocumentPointerdownRef: any) => {
    onDocumentPointerdownRef.target === errorDialogCloseButtonElement && errorDialogCloseButtonElement.close()
  })
  showSharedComponentsElement.addEventListener('click', () => setComponentScope('shared'))
  showPageComponentsElement.addEventListener('click', () => setComponentScope('page'))
  addComponentButtonElement.addEventListener('click', () => {
    addComponentButtonElement.disabled ||
      (renderComponentTemplates(), componentTemplateDialogElement.showModal(), refreshComponentDialogScale())
  })
  componentTemplateCloseElement.addEventListener('click', () => componentTemplateDialogElement.close())
  componentTemplateDialogElement.addEventListener('click', (onDocumentPointerdown: any) => {
    onDocumentPointerdown.target === componentTemplateDialogElement && componentTemplateDialogElement.close()
  })
  componentTemplateListElement.addEventListener('click', (documentPointerDownEvent: any) => {
    const deleteAssetFolderClosestElement = documentPointerDownEvent.target.closest('[data-template-id]'),
      imageAssetFolderMenuElement = pageSelectElement.value
    if (!deleteAssetFolderClosestElement || deleteAssetFolderClosestElement.disabled || !imageAssetFolderMenuElement)
      return
    const componentScopeBeforeInsert = editorCtx.componentScopeState,
      componentScope = editorCtx.componentScope,
      effectAssetFolderMenuElement = editorCtx.activeGroupId
        ? findComponent(editorCtx.activeProject?.document, editorCtx.activeGroupId)
        : null,
      targetGroupComponent =
        effectAssetFolderMenuElement?.component?.type === 'group' ? effectAssetFolderMenuElement.component : null,
      targetComponentScope = targetGroupComponent ? effectAssetFolderMenuElement!.scope : componentScope,
      scaleInputElements = newId('component')
    componentTemplateDialogElement.close(),
      (editorCtx.selectedComponentId = scaleInputElements),
      (editorCtx.selectedComponentIdsSet = new Set([scaleInputElements])),
      (editorCtx.selectionAnchorComponentId = scaleInputElements)
    const scaleInputElementsState = mutateDocument((onPopupActionsMenuClickState: any) => {
      const scaleInputCaptureEventState = onPopupActionsMenuClickState.pages.find(
        (scaleInputCaptureEvent: any) => scaleInputCaptureEvent.path === imageAssetFolderMenuElement,
      )
      if (!scaleInputCaptureEventState) throw new Error('当前页面不存在。')
      const popupActionNameState = targetGroupComponent
          ? findComponent(onPopupActionsMenuClickState, targetGroupComponent.id)
          : null,
        templateGroupComponent =
          popupActionNameState?.component?.type === 'group' ? popupActionNameState.component : null,
        templateFallbackChildren =
          componentScope === 'shared'
            ? onPopupActionsMenuClickState.sharedComponents
            : scaleInputCaptureEventState.components,
        templateGroupChildren = templateGroupComponent
          ? templateGroupComponent.children || (templateGroupComponent.children = [])
          : templateFallbackChildren,
        popupActionTargetIdConfig =
          deleteAssetFolderClosestElement.dataset.templateId === 'flow-line'
            ? '流水线条'
            : deleteAssetFolderClosestElement.dataset.templateId === 'scene-mode'
              ? '情景模式'
              : deleteAssetFolderClosestElement.dataset.templateId === 'navigation-button'
                ? '导航按钮'
                : deleteAssetFolderClosestElement.dataset.templateId === 'interaction3d'
                  ? '3D 交互'
                  : deleteAssetFolderClosestElement.dataset.templateId === 'floorplan-auto-diagram'
                    ? '户型图自动导图'
                    : deleteAssetFolderClosestElement.dataset.templateId === 'icon-button-effect'
                      ? '图标按钮（效果）'
                      : deleteAssetFolderClosestElement.dataset.templateId === 'title-button'
                        ? '标题按钮'
                        : deleteAssetFolderClosestElement.dataset.templateId === 'light-statistics'
                          ? '数量统计'
                          : deleteAssetFolderClosestElement.dataset.templateId === 'icon-button'
                            ? '图标按钮'
                            : deleteAssetFolderClosestElement.dataset.templateId === 'device-button'
                              ? '设备按钮'
                              : deleteAssetFolderClosestElement.dataset.templateId === 'presence-sensor'
                                ? '传感器'
                                : deleteAssetFolderClosestElement.dataset.templateId === 'air-conditioner'
                                  ? '空调 / 浴霸'
                                  : deleteAssetFolderClosestElement.dataset.templateId === 'vacuum-map'
                                    ? '扫地机器人实时地图'
                                    : deleteAssetFolderClosestElement.dataset.templateId === 'camera'
                                      ? '摄像头实时预览'
                                      : deleteAssetFolderClosestElement.dataset.templateId === 'time'
                                        ? '时间'
                                        : deleteAssetFolderClosestElement.dataset.templateId === 'date'
                                          ? '日期'
                                          : deleteAssetFolderClosestElement.dataset.templateId === 'weather'
                                            ? '天气'
                                            : deleteAssetFolderClosestElement.dataset.templateId === 'percentage-bar'
                                              ? '百分比柱状图'
                                              : deleteAssetFolderClosestElement.dataset.templateId === 'line-chart'
                                                ? '折线图'
                                                : deleteAssetFolderClosestElement.dataset.templateId === 'panel-frame'
                                                  ? '底图框'
                                                  : deleteAssetFolderClosestElement.dataset.templateId ===
                                                      'event-log-wall'
                                                    ? '即时消息墙'
                                                    : deleteAssetFolderClosestElement.dataset.templateId ===
                                                        'page-background'
                                                      ? '页面背景'
                                                      : '图片',
        scaleInputCaptureEventValue = nextTemplateInstanceName(templateGroupChildren, popupActionTargetIdConfig),
        scaleInputValueState = createComponentFromTemplate(deleteAssetFolderClosestElement.dataset.templateId, {
          id: scaleInputElements,
          instanceName: scaleInputCaptureEventValue,
          canvas: onPopupActionsMenuClickState.canvas,
        })
      if (templateGroupComponent) {
        const measuredBoundsOrigin = Number(templateGroupComponent.position?.width || 100),
          measuredBoundsDraft = Number(templateGroupComponent.position?.height || 100),
          scaleInputValue = Number(scaleInputValueState.position?.width || 100),
          scaledPlacements = Number(scaleInputValueState.position?.height || 100)
        scaleInputValueState.position = {
          ...(scaleInputValueState.position || {}),
          x: (measuredBoundsOrigin - scaleInputValue) / 2,
          y: (measuredBoundsDraft - scaledPlacements) / 2,
        }
      }
      if (
        (templateGroupChildren.unshift(scaleInputValueState),
        applyCollectionLayerOrder(templateGroupChildren),
        targetComponentScope === 'shared' && !templateGroupComponent)
      ) {
        for (const documentChangeEventState of onPopupActionsMenuClickState.pages)
          documentChangeEventState.sharedComponentIds = [
            scaleInputValueState.id,
            ...(documentChangeEventState.sharedComponentIds || []).filter(
              (documentChangeEvent: any) => documentChangeEvent !== scaleInputValueState.id,
            ),
          ]
        syncSharedComponentReferenceOrder(onPopupActionsMenuClickState)
      }
    }, imageAssetFolderMenuElement)
    void Promise.resolve(scaleInputElementsState)
      .then(async () => {
        const templateId = deleteAssetFolderClosestElement.dataset.templateId
        try {
          await ensureRegistryComponents(componentFamiliesForTypes([templateId]))
          editorCtx.editorRenderer?.renderComponents?.(true)
        } catch (error) {
          handleOperationError(error)
        }
        if (
          templateId === 'floorplan-auto-diagram' &&
          editorCtx.componentScopeState === componentScopeBeforeInsert &&
          findComponent(editorCtx.activeProject?.document, scaleInputElements)
        ) {
          settleAutoDiagramDialog(scaleInputElements, {
            cancelRemovesComponent: true,
          })
        }
      })
      .catch(handleOperationError)
  })
  showEditorPreviewButtonElement.addEventListener('click', () => setEditorMode('edit'))
  showDashboardPreviewButtonElement.addEventListener('click', () => setEditorMode('dashboard'))
  showPageEditorElement.addEventListener('click', () => setEditorMode('edit'))
  showPopupEditorElement.addEventListener('click', () => setEditorMode('popup'))
  projectSelectElement.addEventListener('change', () => {
    if (
      (closeProjectMenu(),
      editorCtx.hasUnsavedChanges &&
        editorCtx.activeProject &&
        projectSelectElement.value !== editorCtx.activeProject.projectId)
    ) {
      ;(projectSelectElement.value = editorCtx.activeProject.projectId),
        loadNavigationIconOptions(projectSelectElement),
        documentSource()
      return
    }
    projectSelectElement.value && historyEntry(projectSelectElement.value).catch(handleOperationError)
  })
  pageSelectElement.addEventListener('change', () => {
    value(),
      syncDefaultPageAction(),
      (editorCtx.activeGroupId = null),
      editorCtx.editorMode === 'popup' && setEditorMode('edit'),
      editorCtx.editorRenderer?.navigate(pageSelectElement.value),
      editorCtx.dashboardPreviewRenderer?.navigate(pageSelectElement.value)
    const changedScaledPlacements = findComponent(editorCtx.activeProject?.document, editorCtx.selectedComponentId)
    changedScaledPlacements?.scope === 'page' &&
      changedScaledPlacements.page?.path !== pageSelectElement.value &&
      selectComponent(null),
      renderComponentLists(),
      coverMotorButtonElement()
  })
}

/* 画布框选（pointerdown/move/up）与工作区尺寸观察器。
 *
 * 从 `home/lifecycle/boot.ts` 整块搬出：只读 `editorCtx` 与画布句柄，
 * 写入都落在 `editorCtx.marqueeState` / `editorCtx.selectedComponentIdsSet` 等对象上。
 * 返回 `workspaceResizeObserver`，引导体卸载时仍由 boot 负责断连。
 */

export function bindCanvasMarquee(deps: Record<string, any>): {
  workspaceResizeObserver: ResizeObserver
} {
  const {
    clearComponentSelection,
    clientPointToCanvas,
    collectPageComponentBounds,
    coverMotorButtonElement,
    displayDeviceCountElement,
    editorCanvasElement,
    editorCtx,
    ensureMarqueeOverlay,
    normalizeMarquee,
    pickComponentsInMarquee,
    renderComponentLists,
    resizeWorkspaceCanvas,
    syncCustomPopupStage,
    syncHistoryButtons,
    syncRendererSelection,
  } = deps
  const workspaceResizeObserver = new ResizeObserver(() => {
    resizeWorkspaceCanvas()
    syncCustomPopupStage()
    editorCtx.dashboardPreviewRenderer?.resize()
  })
  workspaceResizeObserver.observe(displayDeviceCountElement)

  /** 空白画布框选 */
  editorCanvasElement.addEventListener('pointerdown', (marqueeDownEvent: PointerEvent) => {
    if (
      editorCtx.editorMode !== 'edit' ||
      marqueeDownEvent.button !== 0 ||
      editorCtx.editorSpacePanning ||
      (marqueeDownEvent.target as Element).closest(
        '.editable, .hb-transform-handle, .hb-multi-selection, button, input, select, a',
      )
    )
      return
    const canvasWidth = Number(editorCtx.activeProject?.document?.canvas?.width || 2778)
    const canvasHeight = Number(editorCtx.activeProject?.document?.canvas?.height || 1940)
    const start = clientPointToCanvas(
      marqueeDownEvent.clientX,
      marqueeDownEvent.clientY,
      editorCanvasElement,
      canvasWidth,
      canvasHeight,
    )
    const overlay = ensureMarqueeOverlay()
    editorCtx.marqueeState = { startX: start.x, startY: start.y, overlay }
    overlay.hidden = false
    overlay.style.cssText = 'left:0;top:0;width:0;height:0;'
    try {
      editorCanvasElement.setPointerCapture(marqueeDownEvent.pointerId)
    } catch {
      /* ignore */
    }
    marqueeDownEvent.preventDefault()
  })
  editorCanvasElement.addEventListener('pointermove', (marqueeMoveEvent: PointerEvent) => {
    if (!editorCtx.marqueeState || !editorCtx.activeProject) return
    const canvasWidth = Number(editorCtx.activeProject.document.canvas.width || 2778)
    const canvasHeight = Number(editorCtx.activeProject.document.canvas.height || 1940)
    const current = clientPointToCanvas(
      marqueeMoveEvent.clientX,
      marqueeMoveEvent.clientY,
      editorCanvasElement,
      canvasWidth,
      canvasHeight,
    )
    const box = normalizeMarquee(editorCtx.marqueeState.startX, editorCtx.marqueeState.startY, current.x, current.y)
    const scaleX = editorCanvasElement.clientWidth / canvasWidth
    const scaleY = editorCanvasElement.clientHeight / canvasHeight
    editorCtx.marqueeState.overlay.style.left = box.x * scaleX + 'px'
    editorCtx.marqueeState.overlay.style.top = box.y * scaleY + 'px'
    editorCtx.marqueeState.overlay.style.width = box.width * scaleX + 'px'
    editorCtx.marqueeState.overlay.style.height = box.height * scaleY + 'px'
  })
  editorCanvasElement.addEventListener('pointerup', (marqueeUpEvent: PointerEvent) => {
    if (!editorCtx.marqueeState || !editorCtx.activeProject) return
    const canvasWidth = Number(editorCtx.activeProject.document.canvas.width || 2778)
    const canvasHeight = Number(editorCtx.activeProject.document.canvas.height || 1940)
    const end = clientPointToCanvas(
      marqueeUpEvent.clientX,
      marqueeUpEvent.clientY,
      editorCanvasElement,
      canvasWidth,
      canvasHeight,
    )
    const box = normalizeMarquee(editorCtx.marqueeState.startX, editorCtx.marqueeState.startY, end.x, end.y)
    editorCtx.marqueeState.overlay.hidden = true
    editorCtx.marqueeState = null
    try {
      editorCanvasElement.releasePointerCapture(marqueeUpEvent.pointerId)
    } catch {
      /* ignore */
    }
    if (box.width < 4 && box.height < 4) {
      clearComponentSelection()
      syncRendererSelection()
      renderComponentLists()
      coverMotorButtonElement()
      return
    }
    const hitIds = pickComponentsInMarquee(collectPageComponentBounds(), box)
    editorCtx.selectedComponentIdsSet = new Set(hitIds)
    editorCtx.selectedComponentId = hitIds[0] || null
    editorCtx.selectionAnchorComponentId = editorCtx.selectedComponentId
    syncRendererSelection()
    renderComponentLists()
    coverMotorButtonElement()
    syncHistoryButtons()
  })
  return { workspaceResizeObserver }
}

/* 户型图自动导图的 iframe 回传消息分发（ready / floor-state / stopped / error / export）。
 *
 * 从 `home/lifecycle/boot.ts` 整块搬出：661 行 iframe postMessage 处理，只读 DOM 句柄、
 * `editorCtx` 与几个纯函数，不与引导期其余状态共享可变绑定（写入都落在对象/Map 上）。
 * 依赖以单个 deps 袋注入，避免把半个闭包导出成公共类型。
 */

/**
 * 已落盘的构图签名（按组件 id）。iframe 拖动时会持续回传，靠它压掉重复的 `mutateDocument`
 * —— 每次写入都会进撤销栈，不压的话拖一下能塞进几十条历史。
 */
const savedAutoDiagramCameraSignatures = new Map<string, string>()

/**
 * 内嵌自动导图「基础光照」面板的状态文案（原文）。
 *
 * `error` 不在这里：它的文案来自 iframe 回传的 `message`，缺省才回落到通用失败提示。
 */
const BASE_LIGHTING_STATUS_TEXT: Record<string, string> = {
  saved: '当前户型主题光照已保存并同步到导图。',
  saving: '正在保存并同步…',
  ready: '修改会实时同步到当前3D预览。',
}

export function bindFloorplanAutoDiagramMessages(deps: Record<string, any>): void {
  // 依赖名见 boot.ts 的调用点；此处解构一次，正文保持与搬出前逐字一致。
  const {
    AUTO_DIAGRAM_LAYOUT_VERSION,
    applyCollectionLayerOrder,
    clampNumber,
    clone,
    coverMotorButtonElement,
    createComponentFromTemplate,
    editorCtx,
    findComponent,
    findComponentLocation,
    floorplanAutoDiagramFloorSelectElement,
    floorplanAutoDiagramFolderTextInputElement,
    floorplanAutoDiagramOpenStudioButtonElement,
    floorplanAutoDiagramStateByComponentId,
    floorplanAutoDiagramStatusElement,
    floorplanAutoLightingPanelElement,
    floorplanAutoLightingStatusElement,
    handleOperationError,
    lightingPayload,
    mutateDocument,
    newId,
    normalizeBaseLighting,
    onWindowMessage,
    openLightingPanel,
    pageSelectElement,
    removeComponent,
    renderComponentLists,
    syncSharedComponentReferenceOrder,
  } = deps
  /*
   * 构图回传单独一个监听器。
   *
   * 不并进上面那个按 `type` 串联的大 listener：主 listener 已经很长，
   * 再加一种消息会让它同时承担两段无关的解析。这里只认一种消息，分支极少。
   */
  window.addEventListener('message', (cameraStateMessageEvent) => {
    if (cameraStateMessageEvent.origin !== window.location.origin) return
    const cameraStateMessage = cameraStateMessageEvent.data
    if (cameraStateMessage?.type !== 'homeos-floorplan-auto-diagram-camera-state') return
    applyAutoDiagramCameraState(
      {
        componentId: String(cameraStateMessage.componentId || ''),
        source: cameraStateMessageEvent.source,
        camera: cameraStateMessage.camera,
        signatureOf: (snapshot) =>
          autoDiagramCameraSignature(String(cameraStateMessage.floorSelection || ''), snapshot),
        document: () => editorCtx.activeProject?.document,
        findComponent,
        mutate: mutateDocument,
      },
      savedAutoDiagramCameraSignatures,
    )
  })
  function applyBaseLightingStateMessage(data: Record<string, unknown>) {
    const status = String(data.status || '')
    if (status === 'ready' || status === 'saved') {
      editorCtx.baseLightingSettings = normalizeBaseLighting(data.savedLighting || data.lighting)
      openLightingPanel(data.lighting || editorCtx.baseLightingSettings)
    }
    floorplanAutoLightingPanelElement.setAttribute('aria-busy', status === 'saving' ? 'true' : 'false')
    const statusText =
      status === 'error' ? String(data.message || '光照保存失败，请重试。') : BASE_LIGHTING_STATUS_TEXT[status]
    if (statusText) floorplanAutoLightingStatusElement.textContent = statusText
  }
  window.addEventListener('message', (lightingStateFrameState) => {
    if (lightingStateFrameState.origin !== window.location.origin) return
    const data = lightingStateFrameState.data
    if (data?.type === 'homeos-floorplan-auto-diagram-base-lighting-state') {
      const lightingStateFrame = String(data.componentId || ''),
        lightingPayloadValue = lightingPayload(lightingStateFrame)
      if (
        !lightingPayloadValue ||
        lightingStateFrameState.source !== lightingPayloadValue.contentWindow ||
        lightingStateFrame !== editorCtx.baseLightingComponentId
      )
        return
      applyBaseLightingStateMessage(data)
      return
    }
    if (data?.type === 'homeos-floorplan-auto-diagram-ready') {
      const readyComponentId = String(data.componentId || ''),
        readyFrame = document.querySelector<HTMLIFrameElement>(
          '.hb-component[data-component-id="' + CSS.escape(readyComponentId) + '"] .hb-floorplan-auto-diagram-preview',
        )
      if (!readyFrame || lightingStateFrameState.source !== readyFrame.contentWindow) return
      readyFrame.classList.add('is-ready')
      readyFrame.dataset.regionLighting = String(data.regionLighting === true)
      readyFrame.parentElement?.querySelector('.hb-floorplan-auto-diagram-loading')?.remove()
      const readyComponent = findComponent(editorCtx.activeProject?.document, readyComponentId)?.component
      if (readyComponent?.type === 'floorplan-auto-diagram') {
        syncAutoDiagramAppearance(readyFrame, readyComponent, window.location.origin)
        const reportedFloors = (Array.isArray(data.floors) ? data.floors : [])
            .map((floorEntry: any) => ({
              id: String(floorEntry?.id || ''),
              name: String(floorEntry?.name || ''),
            }))
            .filter((validFloor: any) => validFloor.id),
          reportedFloorSelection = String(data.floorSelection || '')
        floorplanAutoDiagramStateByComponentId.set(readyComponentId, {
          floors: reportedFloors,
          selected: reportedFloorSelection,
        })
        const readyProperties = readyComponent.properties || {}
        Object.hasOwn(readyProperties, 'floorSelection') &&
          reportedFloorSelection &&
          readyProperties.floorSelection !== reportedFloorSelection &&
          mutateDocument((floorSyncDraftDocument: any) => {
            const floorSyncComponent = findComponent(floorSyncDraftDocument, readyComponentId)?.component
            floorSyncComponent?.type === 'floorplan-auto-diagram' &&
              (floorSyncComponent.properties = {
                ...(floorSyncComponent.properties || {}),
                floorSelection: reportedFloorSelection,
              })
          })
        coverMotorButtonElement()
        readyFrame.contentWindow!.postMessage(
          {
            type: 'homeos-floorplan-auto-diagram-camera',
            componentId: readyComponentId,
            command: 'restore',
            value: {
              view: readyComponent.properties?.cameraView || 'free',
              mode: readyComponent.properties?.cameraMode || 'orthographic',
              topRotation: Number(readyComponent.properties?.cameraTopRotation || 0),
              focalLength: Number(readyComponent.properties?.cameraFocalLength || 50),
              // 把保存过的构图一并送进 iframe，重开 / 撤销后才回到原视角。
              snapshot: normalizeAutoDiagramCamera(readyComponent.properties?.cameraSnapshot),
            },
          },
          window.location.origin,
        )
      }
      return
    }
    if (data?.type === 'homeos-floorplan-auto-diagram-floor-state') {
      const floorStateComponentId = String(data.componentId || ''),
        floorStateFrame = document.querySelector<HTMLIFrameElement>(
          '.hb-component[data-component-id="' +
            CSS.escape(floorStateComponentId) +
            '"] .hb-floorplan-auto-diagram-preview',
        )
      if (!floorStateFrame || lightingStateFrameState.source !== floorStateFrame.contentWindow) return
      const floorStateFloors = (Array.isArray(data.floors) ? data.floors : [])
          .map((floorStateEntry: any) => ({
            id: String(floorStateEntry?.id || ''),
            name: String(floorStateEntry?.name || ''),
          }))
          .filter((validFloorState: any) => validFloorState.id),
        floorStateSelection = String(data.floorSelection || '')
      floorplanAutoDiagramStateByComponentId.set(floorStateComponentId, {
        floors: floorStateFloors,
        selected: floorStateSelection,
      })
      const floorStateComponent = findComponent(editorCtx.activeProject?.document, floorStateComponentId)?.component
      floorStateComponent?.type === 'floorplan-auto-diagram' &&
        floorStateSelection &&
        floorStateComponent.properties?.floorSelection !== floorStateSelection &&
        mutateDocument((floorStateDraftDocument: any) => {
          const floorStateComponentInDraft = findComponent(floorStateDraftDocument, floorStateComponentId)?.component
          floorStateComponentInDraft?.type === 'floorplan-auto-diagram' &&
            (floorStateComponentInDraft.properties = {
              ...(floorStateComponentInDraft.properties || {}),
              floorSelection: floorStateSelection,
            })
        })
      floorStateComponentId === editorCtx.selectedComponentId && coverMotorButtonElement()
      return
    }
    if (data?.type === 'homeos-floorplan-auto-diagram-stopped') {
      const stoppedComponentId = String(data.componentId || ''),
        stoppedFrame = document.querySelector<HTMLIFrameElement>(
          '.hb-component[data-component-id="' +
            CSS.escape(stoppedComponentId) +
            '"] .hb-floorplan-auto-diagram-preview',
        )
      if (!stoppedFrame || lightingStateFrameState.source !== stoppedFrame.contentWindow) return
      floorplanAutoDiagramOpenStudioButtonElement.disabled = false
      stoppedComponentId === editorCtx.selectedComponentId && (floorplanAutoDiagramFloorSelectElement.disabled = false)
      floorplanAutoDiagramOpenStudioButtonElement.textContent = '确定位置大小并后台生成'
      floorplanAutoDiagramStatusElement.textContent = data.message || '已停止本次生成。'
      data.reason === 'rename' && floorplanAutoDiagramFolderTextInputElement.focus()
      return
    }
    if (data?.type === 'homeos-floorplan-auto-diagram-error') {
      const errorComponentId = String(data.componentId || ''),
        errorFrame = document.querySelector<HTMLIFrameElement>(
          '.hb-component[data-component-id="' + CSS.escape(errorComponentId) + '"] .hb-floorplan-auto-diagram-preview',
        )
      if (!errorFrame || lightingStateFrameState.source !== errorFrame.contentWindow) return
      floorplanAutoDiagramOpenStudioButtonElement.disabled = false
      errorComponentId === editorCtx.selectedComponentId && (floorplanAutoDiagramFloorSelectElement.disabled = false)
      floorplanAutoDiagramOpenStudioButtonElement.textContent = '确定位置大小并后台生成'
      floorplanAutoDiagramStatusElement.textContent = data.message || '后台生成失败，请重试。'
      return
    }
    if (!data || data.type !== 'homeos-floorplan-auto-diagram-export') return
    const exportComponentId = String(data.componentId || ''),
      exportFrame = document.querySelector<HTMLIFrameElement>(
        '.hb-component[data-component-id="' + CSS.escape(exportComponentId) + '"] .hb-floorplan-auto-diagram-preview',
      )
    if (!exportFrame || lightingStateFrameState.source !== exportFrame.contentWindow) return
    const manifest = data.manifest,
      exportFolderId = String(data.folderName || manifest?.exportName || '').trim(),
      exportComponentElementState = data.saved || {
        relativePath: 'exports/' + exportFolderId,
        overwritten: false,
      },
      previewId = /^[a-f0-9]{32}$/.test(String(data.saved?.previewId || '')) ? String(data.saved.previewId) : '',
      assetPrefix = previewId ? 'studio3d-preview:' + previewId + '/' : 'studio3d:' + exportFolderId + '/'
    if (!exportComponentId || !manifest || !exportFolderId) return
    floorplanAutoDiagramOpenStudioButtonElement.disabled = false
    floorplanAutoDiagramOpenStudioButtonElement.textContent = '确定位置大小并后台生成'
    floorplanAutoDiagramStatusElement.textContent = '已生成，正在置换到仪表盘…'
    const exportComponentElement = exportFrame.closest<HTMLElement>('.hb-component')
    exportComponentElement && (exportComponentElement.hidden = true)
    mutateDocument(
      (exportDraftDocument: any) => {
        let componentLocation = findComponentLocation(exportDraftDocument, exportComponentId)
        const diagramPage = componentLocation?.component
        if (!diagramPage || diagramPage.type !== 'floorplan-auto-diagram') return null
        const componentLocationScope = componentLocation.scope,
          root = componentLocationScope === 'shared' && componentLocation.root,
          scopeComponents =
            componentLocationScope === 'shared'
              ? exportDraftDocument.sharedComponents
              : componentLocation.page?.components || componentLocation.collection,
          autoDiagramComponents: any = [],
          collectAutoDiagramComponents = (componentBranch: any) => {
            for (const branchComponent of componentBranch || [])
              branchComponent?.properties?.autoDiagramFolder === exportFolderId &&
                autoDiagramComponents.push(branchComponent),
                collectAutoDiagramComponents(branchComponent?.children)
          }
        collectAutoDiagramComponents(scopeComponents)
        const baseImagesByRole = new Map<string, any>(
            autoDiagramComponents
              .filter((imageCandidate: any) => imageCandidate.type === 'image')
              .map((imageComponentEntry: any) => [
                imageComponentEntry.properties?.autoDiagramRole === 'base'
                  ? 'background-with-plan'
                  : String(imageComponentEntry.properties?.autoDiagramRole || ''),
                imageComponentEntry,
              ]),
          ),
          lightEffectsByKey = new Map<string, any>(
            autoDiagramComponents
              .filter((effectCandidate: any) => effectCandidate.type === 'icon-button-effect')
              .map((lightEffectComponent: any) => {
                const effectRoleKey = String(lightEffectComponent.properties?.autoDiagramRole || 'light-group'),
                  effectLayerId = String(
                    lightEffectComponent.properties?.autoDiagramLayerId ||
                      lightEffectComponent.properties?.autoDiagramGroupId ||
                      '',
                  )
                return [effectRoleKey + ':' + effectLayerId, lightEffectComponent]
              }),
          )
        for (const staleComponent of autoDiagramComponents) removeComponent(exportDraftDocument, staleComponent.id)
        if (((componentLocation = findComponentLocation(exportDraftDocument, exportComponentId)), !componentLocation))
          return null
        const documentWidthPx = Number(exportDraftDocument.canvas?.width || 2778),
          documentHeightPx = Number(exportDraftDocument.canvas?.height || 1940),
          resolutionWidth = Math.max(1, Number(manifest.resolution?.width || diagramPage.position?.width || 1)),
          resolutionHeight = Math.max(1, Number(manifest.resolution?.height || diagramPage.position?.height || 1)),
          sourceLayoutMode = diagramPage.properties?.layoutMode === 'fill' ? 'fill' : 'free',
          diagramPositionValue = diagramPage.position || {},
          diagramScale =
            sourceLayoutMode === 'fill' ? 1 : Math.max(0.01, Math.min(5, Number(diagramPage.style?.scale || 1))),
          sourceWidth = sourceLayoutMode === 'fill' ? documentWidthPx : Number(diagramPositionValue.width || 100),
          sourceHeight = sourceLayoutMode === 'fill' ? documentHeightPx : Number(diagramPositionValue.height || 100),
          scaledWidth = sourceWidth * diagramScale,
          scaledHeight = sourceHeight * diagramScale,
          diagramX =
            sourceLayoutMode === 'fill' ? 0 : Number(diagramPositionValue.x || 0) - (scaledWidth - sourceWidth) / 2,
          diagramY =
            sourceLayoutMode === 'fill' ? 0 : Number(diagramPositionValue.y || 0) - (scaledHeight - sourceHeight) / 2,
          diagramRotation = sourceLayoutMode === 'fill' ? 0 : Number(diagramPositionValue.rotation || 0),
          imageLayerComponents = [
            {
              role: 'background',
              file: manifest.backgroundImage,
              label: '00底图',
              visible: true,
            },
            {
              role: 'floor-plan',
              file: manifest.floorPlanImage,
              label: '00户型图',
              visible: true,
            },
            {
              role: 'background-with-plan',
              file: manifest.baseImage,
              label: '00底图带户型',
              visible: false,
            },
          ]
            .filter((imageSpec) => imageSpec.file)
            .map((layerSpec) => {
              const existingLayerComponent = baseImagesByRole.get(layerSpec.role),
                layerComponent = existingLayerComponent
                  ? clone(existingLayerComponent)
                  : createComponentFromTemplate('image', {
                      id: newId('component'),
                      instanceName: layerSpec.label,
                      canvas: exportDraftDocument.canvas,
                    })
              return (
                (layerComponent.position = {
                  ...(layerComponent.position || {}),
                  x: diagramX,
                  y: diagramY,
                  width: scaledWidth,
                  height: scaledHeight,
                  rotation: diagramRotation,
                }),
                (layerComponent.style = {
                  ...(layerComponent.style || {}),
                  scale: 1,
                  visible: existingLayerComponent ? existingLayerComponent.style?.visible !== false : layerSpec.visible,
                }),
                (layerComponent.bindings = {}),
                (layerComponent.actions = {}),
                (layerComponent.properties = {
                  ...(layerComponent.properties || {}),
                  instanceName: layerSpec.label,
                  label: layerSpec.label,
                  assetId: assetPrefix + layerSpec.file,
                  naturalWidth: resolutionWidth,
                  naturalHeight: resolutionHeight,
                  opacity: 1,
                  fit: 'contain',
                  layoutMode: sourceLayoutMode,
                  autoDiagramFolder: exportFolderId,
                  autoDiagramRole: layerSpec.role,
                  autoDiagramCamera: manifest.camera || null,
                }),
                layerComponent
              )
            }),
          backgroundLayer = imageLayerComponents.find(
            (backgroundCandidate) => backgroundCandidate.properties?.autoDiagramRole === 'background',
          ),
          floorPlanLayer = imageLayerComponents.find(
            (floorPlanCandidate) => floorPlanCandidate.properties?.autoDiagramRole === 'floor-plan',
          ),
          baseWithPlanLayer = imageLayerComponents.find(
            (baseWithPlanCandidate) => baseWithPlanCandidate.properties?.autoDiagramRole === 'background-with-plan',
          ),
          preferredBaseLayer = baseWithPlanLayer || floorPlanLayer || backgroundLayer,
          lightGroupSpecs = (Array.isArray(manifest.groups) ? manifest.groups : [])
            .filter((groupEntry: any) => String(groupEntry?.id || groupEntry?.groupId || '') && groupEntry?.file)
            .map((groupSpec: any) => ({
              role: 'light-group',
              id: String(groupSpec.id || groupSpec.groupId || ''),
              name: String(groupSpec.name || groupSpec.note || '灯组'),
              note: String(groupSpec.note || groupSpec.name || '灯组'),
              file: groupSpec.file,
              icon: 'mdi:lightbulb-outline',
              anchor: groupSpec.anchor,
            })),
          screenSpecs = (Array.isArray(manifest.screens) ? manifest.screens : [])
            .filter((screenEntry: any) => String(screenEntry?.id || screenEntry?.itemId || '') && screenEntry?.file)
            .map((screenSpec: any) => ({
              role: 'television',
              id: String(screenSpec.id || screenSpec.itemId || ''),
              name: String(screenSpec.name || '电视画面'),
              note: String(screenSpec.name || '电视画面'),
              file: screenSpec.file,
              icon: 'mdi:television',
              anchor: screenSpec.anchor,
            })),
          vehicleSpecs = (Array.isArray(manifest.vehicles) ? manifest.vehicles : [])
            .filter((vehicleEntry: any) => String(vehicleEntry?.id || vehicleEntry?.itemId || '') && vehicleEntry?.file)
            .map((vehicleSpec: any) => ({
              role: 'vehicle',
              id: String(vehicleSpec.id || vehicleSpec.itemId || ''),
              name: String(vehicleSpec.name || '汽车充电'),
              note: String(vehicleSpec.name || '汽车充电'),
              file: vehicleSpec.file,
              icon: 'mdi:car-electric',
              anchor: vehicleSpec.anchor,
            })),
          overlaySpecs = [...screenSpecs, ...vehicleSpecs, ...lightGroupSpecs],
          diagramCenterX = diagramX + scaledWidth / 2,
          diagramCenterY = diagramY + scaledHeight / 2,
          diagramRotationRad = (diagramRotation * Math.PI) / 180,
          overlayScale = Math.min(scaledWidth / resolutionWidth, scaledHeight / resolutionHeight),
          overlaySourceWidth = resolutionWidth * overlayScale,
          overlaySourceHeight = resolutionHeight * overlayScale,
          placedOverlayAnchors: any = [],
          placeOverlayAnchor = (overlaySpecItem: any, overlayIndex: any, overlayWidthPx: any, overlayHeightPx: any) => {
            const anchorX = Number(overlaySpecItem.anchor?.x),
              anchorY = Number(overlaySpecItem.anchor?.y),
              defaultState = {
                x: overlaySpecs.length > 1 ? (overlayIndex + 1) / (overlaySpecs.length + 1) : 0.5,
                y: 0.9,
              },
              preferredAnchor =
                Number.isFinite(anchorX) && Number.isFinite(anchorY)
                  ? {
                      x: anchorX,
                      y: anchorY,
                    }
                  : defaultState,
              anchorSpacingX = Math.max(0.035, (overlayWidthPx / Math.max(overlaySourceWidth, 1)) * 1.08),
              anchorSpacingY = Math.max(0.045, (overlayHeightPx / Math.max(overlaySourceHeight, 1)) * 1.08),
              anchorCandidates = [[0, 0]]
            for (let ringIndex = 1; ringIndex <= 4; ringIndex += 1)
              anchorCandidates.push(
                [0, -anchorSpacingY * ringIndex],
                [anchorSpacingX * ringIndex, 0],
                [0, anchorSpacingY * ringIndex],
                [-anchorSpacingX * ringIndex, 0],
                [anchorSpacingX * ringIndex, -anchorSpacingY * ringIndex],
                [anchorSpacingX * ringIndex, anchorSpacingY * ringIndex],
                [-anchorSpacingX * ringIndex, anchorSpacingY * ringIndex],
                [-anchorSpacingX * ringIndex, -anchorSpacingY * ringIndex],
              )
            let chosenAnchor: any = null
            for (const [offsetX, offsetY] of anchorCandidates) {
              const candidateState = {
                x: clampNumber(preferredAnchor.x + offsetX, anchorSpacingX / 2, 1 - anchorSpacingX / 2),
                y: clampNumber(preferredAnchor.y + offsetY, anchorSpacingY / 2, 1 - anchorSpacingY / 2),
              }
              if (
                !placedOverlayAnchors.some(
                  (placedAnchor: any) =>
                    Math.abs(candidateState.x - placedAnchor.x) < (anchorSpacingX + placedAnchor.spacingX) / 2 &&
                    Math.abs(candidateState.y - placedAnchor.y) < (anchorSpacingY + placedAnchor.spacingY) / 2,
                )
              ) {
                chosenAnchor = candidateState
                break
              }
            }
            return (
              (chosenAnchor ||= {
                x: clampNumber(defaultState.x, anchorSpacingX / 2, 1 - anchorSpacingX / 2),
                y: clampNumber(defaultState.y, anchorSpacingY / 2, 1 - anchorSpacingY / 2),
              }),
              placedOverlayAnchors.push({
                ...chosenAnchor,
                spacingX: anchorSpacingX,
                spacingY: anchorSpacingY,
              }),
              chosenAnchor
            )
          },
          placedEffectComponents = overlaySpecs.map((overlaySpec, overlaySpecIndex) => {
            const existingEffectComponent = lightEffectsByKey.get(overlaySpec.role + ':' + overlaySpec.id),
              effectComponentToPlace = existingEffectComponent
                ? clone(existingEffectComponent)
                : createComponentFromTemplate('icon-button-effect', {
                    id: newId('component'),
                    instanceName: overlaySpec.name,
                    canvas: exportDraftDocument.canvas,
                  }),
              savedSceneAnchor = existingEffectComponent?.properties?.autoDiagramSceneAnchor,
              sceneAnchorChanged =
                !savedSceneAnchor ||
                Math.abs(Number(savedSceneAnchor.x) - Number(overlaySpec.anchor?.x)) > 0.002 ||
                Math.abs(Number(savedSceneAnchor.y) - Number(overlaySpec.anchor?.y)) > 0.002,
              layoutVersionStale =
                !!existingEffectComponent &&
                Number(existingEffectComponent.properties?.autoDiagramLayoutVersion || 0) < AUTO_DIAGRAM_LAYOUT_VERSION,
              needsLayoutRefresh =
                !existingEffectComponent ||
                layoutVersionStale ||
                (overlaySpec.role === 'light-group' && sceneAnchorChanged)
            let buttonAnchor = existingEffectComponent?.properties?.autoDiagramButtonAnchor || null
            if (needsLayoutRefresh) {
              const placedEffectWidth = Number(effectComponentToPlace.position?.width || documentWidthPx * 0.075),
                placedEffectHeight = Number(effectComponentToPlace.position?.height || placedEffectWidth),
                effectScale = Math.max(0.01, Math.min(5, Number(effectComponentToPlace.style?.scale || 1)))
              buttonAnchor = placeOverlayAnchor(
                overlaySpec,
                overlaySpecIndex,
                placedEffectWidth * effectScale,
                placedEffectHeight * effectScale,
              )
              const sourceAnchorX = -overlaySourceWidth / 2 + buttonAnchor.x * overlaySourceWidth,
                sourceAnchorY = -overlaySourceHeight / 2 + buttonAnchor.y * overlaySourceHeight,
                rotatedAnchorX =
                  sourceAnchorX * Math.cos(diagramRotationRad) - sourceAnchorY * Math.sin(diagramRotationRad),
                rotatedAnchorY =
                  sourceAnchorX * Math.sin(diagramRotationRad) + sourceAnchorY * Math.cos(diagramRotationRad)
              effectComponentToPlace.position = {
                ...(effectComponentToPlace.position || {}),
                x: diagramCenterX + rotatedAnchorX - placedEffectWidth / 2,
                y: diagramCenterY + rotatedAnchorY - placedEffectHeight / 2,
                rotation: diagramRotation,
              }
            } else {
              if (Number.isFinite(Number(buttonAnchor?.x)) && Number.isFinite(Number(buttonAnchor?.y))) {
                const existingEffectWidth = Number(effectComponentToPlace.position?.width || documentWidthPx * 0.075),
                  existingEffectHeight = Number(effectComponentToPlace.position?.height || existingEffectWidth),
                  existingEffectScale = Math.max(0.01, Math.min(5, Number(effectComponentToPlace.style?.scale || 1)))
                placedOverlayAnchors.push({
                  x: Number(buttonAnchor.x),
                  y: Number(buttonAnchor.y),
                  spacingX: Math.max(
                    0.035,
                    ((existingEffectWidth * existingEffectScale) / Math.max(overlaySourceWidth, 1)) * 1.08,
                  ),
                  spacingY: Math.max(
                    0.045,
                    ((existingEffectHeight * existingEffectScale) / Math.max(overlaySourceHeight, 1)) * 1.08,
                  ),
                })
              }
            }
            if (
              ((effectComponentToPlace.style = {
                ...(effectComponentToPlace.style || {}),
                visible: true,
              }),
              (effectComponentToPlace.bindings = {
                ...(effectComponentToPlace.bindings || {}),
              }),
              !existingEffectComponent && overlaySpec.role === 'light-group')
            ) {
              const lightGroupBinding = diagramPage.bindings?.['lightGroup:' + overlaySpec.id]
              lightGroupBinding?.entityId &&
                (effectComponentToPlace.bindings.entity = {
                  entityId: lightGroupBinding.entityId,
                })
            }
            return (
              (effectComponentToPlace.actions = Object.keys(effectComponentToPlace.actions || {}).length
                ? {
                    ...(effectComponentToPlace.actions || {}),
                  }
                : {
                    tap: {
                      type: 'toggle',
                    },
                  }),
              (effectComponentToPlace.properties = {
                ...(effectComponentToPlace.properties || {}),
                instanceName: overlaySpec.name,
                label: overlaySpec.name,
                note: overlaySpec.note,
                icon: existingEffectComponent?.properties?.icon || overlaySpec.icon,
                effectAssetId: assetPrefix + overlaySpec.file,
                effectNaturalWidth: resolutionWidth,
                effectNaturalHeight: resolutionHeight,
                effectReferenceImageId: preferredBaseLayer?.id || '',
                effectLayoutMode: sourceLayoutMode,
                effectLeft: (diagramCenterX / documentWidthPx) * 100,
                effectTop: (diagramCenterY / documentHeightPx) * 100,
                effectScale: 1,
                effectRotation: diagramRotation,
                autoDiagramFolder: exportFolderId,
                autoDiagramRole: overlaySpec.role,
                autoDiagramLayerId: overlaySpec.id,
                autoDiagramSceneAnchor: overlaySpec.anchor || null,
                autoDiagramButtonAnchor: buttonAnchor,
                autoDiagramLayoutVersion: AUTO_DIAGRAM_LAYOUT_VERSION,
                ...(overlaySpec.role === 'light-group'
                  ? {
                      autoDiagramGroupId: overlaySpec.id,
                    }
                  : {}),
              }),
              effectComponentToPlace
            )
          }),
          filteredItemsRef = [floorPlanLayer, backgroundLayer, baseWithPlanLayer].filter(Boolean),
          baseLayerComponents = [...placedEffectComponents, ...filteredItemsRef],
          removedComponentIndex = componentLocation.index
        if (
          (componentLocation.collection.splice(removedComponentIndex, 1, ...baseLayerComponents),
          applyCollectionLayerOrder(componentLocation.collection),
          root)
        ) {
          const mappedItemsTarget = baseLayerComponents.map((mappedItemsSource) => mappedItemsSource.id)
          for (const spliceResult of exportDraftDocument.pages || []) {
            const selectedPlacedId = spliceResult.sharedComponentIds || [],
              selectedPlacedIndex = selectedPlacedId.indexOf(exportComponentId)
            selectedPlacedIndex < 0 ||
              (selectedPlacedId.splice(selectedPlacedIndex, 1, ...mappedItemsTarget),
              (spliceResult.sharedComponentIds = [...new Set(selectedPlacedId)]))
          }
          syncSharedComponentReferenceOrder(exportDraftDocument)
        }
        return {
          removed: true,
          selectedId: (backgroundLayer || floorPlanLayer || baseWithPlanLayer || placedEffectComponents[0])?.id || null,
          buttonCount: placedEffectComponents.length,
          imageCount: filteredItemsRef.length,
        }
      },
      pageSelectElement.value,
      {
        throwOnError: true,
      },
    )
      .then((selectedPlacedIdState: any) => {
        if (!selectedPlacedIdState?.removed) {
          exportComponentElement?.isConnected && (exportComponentElement.hidden = false),
            (floorplanAutoDiagramStatusElement.textContent = '图片已生成，但控件置换失败，请重试。')
          return
        }
        const selectedId = selectedPlacedIdState.selectedId
        ;(editorCtx.selectedComponentId = selectedId),
          (editorCtx.selectedComponentIdsSet = selectedId ? new Set([selectedId]) : new Set()),
          (editorCtx.selectionAnchorComponentId = selectedId),
          editorCtx.editorRenderer?.setSelectedComponents(selectedId ? [selectedId] : [], selectedId),
          renderComponentLists(),
          coverMotorButtonElement(),
          onWindowMessage(exportComponentElementState, selectedPlacedIdState)
      })
      .catch((caughtErrorEntry: any) => {
        exportComponentElement?.isConnected && (exportComponentElement.hidden = false),
          (floorplanAutoDiagramStatusElement.textContent = '图片已生成，但控件置换失败，请重试。'),
          handleOperationError(caughtErrorEntry)
      })
  })
}

/* 四份检查器上下文（图标按钮 / 导航 / 折线图 / 空调）。
 *
 * deps 是引导体传入的 `{ ...homeElements, ...依赖 }`：DOM 句柄与 Map/Set 容器在引导期
 * 就已就绪且不再替换，按值拷贝即可；只有编辑器状态（当前工程、选中集、渲染器）会变，
 * 必须走 getter 实时读取 editorCtx。检查器只读上下文，四份互不共享对象。
 */

interface InspectorContextsBootResult {
  iconButtonInspectorContext: IconButtonInspectorContext
  navigationInspectorContext: NavigationInspectorContext
  lineChartInspectorContext: LineChartInspectorContext
  airConditionerInspectorContext: AirConditionerInspectorContext
}

export function createInspectorContexts(deps: Record<string, any>): InspectorContextsBootResult {
  const { editorCtx } = deps
  const withEditorState = () =>
    ({
      ...deps,
      get activeProject() {
        return editorCtx.activeProject
      },
      get selectedComponentIdsSet() {
        return editorCtx.selectedComponentIdsSet
      },
      get editorRenderer() {
        return editorCtx.editorRenderer
      },
    }) as IconButtonInspectorContext &
      NavigationInspectorContext &
      LineChartInspectorContext &
      AirConditionerInspectorContext
  return {
    iconButtonInspectorContext: withEditorState(),
    navigationInspectorContext: withEditorState(),
    lineChartInspectorContext: withEditorState(),
    airConditionerInspectorContext: withEditorState(),
  }
}

/* 导航/页框/相机/标题按钮/灯光统计的「套用样式」入口与共享引用表。
 *
 * 从 `home/lifecycle/boot.ts` 整块搬出：只读 DOM 句柄与实现函数，
 * 事件处理里写的是 `editorCtx` / 文档对象，不回写闭包变量。
 */
export function bindNavigationStyleWiring(deps: Record<string, any>): void {
  const {
    actionNeedsCurrentEntity,
    addLightStatisticsEntity,
    airConditionerApplyStyleElement,
    airConditionerBaselineByComponentId,
    applyCameraDimensionChange,
    applyEffectAssetDimensionChange,
    applyFlowLineStyle,
    applyLineChartDimensionChange,
    applyPercentageBarChange,
    cameraApplyStyleElement,
    closeOtherPickerMenus,
    closePickerMenu,
    copyTextToClipboard,
    coverMotorButtonElement,
    devicesByDeviceId,
    editorCtx,
    effectIconName,
    entitiesByEntityId,
    entryStateRecord,
    findComponent,
    findElement,
    handleOperationError,
    ibeApplyStyleElement,
    ibeIconButtonElement,
    ibeIconCopyElement,
    ibeIconMenuElement,
    ibeIconOptionsElement,
    ibeIconSearchElement,
    iconButtonApplyStyleElement,
    iconButtonBaselineByComponentId,
    iconButtonEffectBaselineByComponentId,
    iconButtonIconButtonElement,
    iconButtonIconCopyElement,
    iconButtonIconMenuElement,
    iconButtonIconOptionsElement,
    iconButtonIconSearchElement,
    iconTooltipElementBuffer,
    iconTooltipElementCount,
    iconTooltipElementFlag,
    iconTooltipElementStep,
    iconTooltipElementStore,
    imageAssetClickEvent,
    imageAssetMeasureError,
    imageEntityButtonElement,
    imageEntityMenuElement,
    imageEntityOptionsElement,
    imageEntitySearchElement,
    layoutTitleButtonIconMenu,
    lightStatisticsEntityButtonElement,
    lightStatisticsEntityConfirmElement,
    lightStatisticsEntityListElement,
    lightStatisticsEntityMenuElement,
    lightStatisticsEntityOptionsElement,
    lightStatisticsEntityPendingElement,
    lightStatisticsEntitySearchElement,
    lightStatisticsIconButtonElement,
    lightStatisticsIconCopyElement,
    lightStatisticsIconMenuElement,
    lightStatisticsIconOptionsElement,
    lightStatisticsIconSearchElement,
    lineChartApplyStyleButtonElement,
    manualRelatedEntityConfig,
    mutateDocument,
    navigationApplyStyleElement,
    navigationButtonSavedSettingsByComponentId,
    navigationIconButtonElement,
    navigationIconCopyElement,
    navigationIconMenuElement,
    navigationIconOptionsElement,
    navigationIconSearchElement,
    navigationLabelTextInputElement,
    navigationStyleApplyCancelElement,
    navigationStyleApplyCloseElement,
    navigationStyleApplyConfirmElement,
    navigationStyleApplyDialogElement,
    navigationStyleApplyMessageElement,
    navigationStyleApplyPropertiesElement,
    navigationStyleApplyTargetsElement,
    normalizeSensorKind,
    onComponentTemplateDialogClick,
    onErrorDialogCloseButtonClick,
    onIconButtonEffectAssetFolderSelectChange,
    onImageAssetUploadButtonClick,
    onShowSharedComponentsButtonClick,
    openAirConditionerStyleApplyDialog,
    openCameraStyleApplyDialog,
    openIconButtonEffectStyleApplyDialog,
    openIconButtonStyleApplyDialog,
    openNavigationStyleApplyDialog,
    openTitleButtonStyleApplyDialog,
    panelFrameApplyStyleButtonElement,
    panelFrameBaselineByComponentId,
    percentageBarDefaults,
    positionIbeIconMenu,
    positionIconButtonIconMenu,
    positionLightStatisticsEntityMenu,
    positionLightStatisticsIconMenu,
    positionNavigationIconMenu,
    recoveredComponentId,
    refreshImageAssetPickerPreview,
    relatedPopupContext,
    removeLightStatisticsEntityAt,
    removedComponent,
    renderLightStatisticsEntityOptions,
    renderRelatedPopupEntityOptions,
    resetStyleApplyBaselines,
    setPickerButtonLabel,
    showLightStatisticsMessage,
    titleButtonApplyStyleElement,
    titleButtonIconButtonElement,
    titleButtonIconCopyElement,
    titleButtonIconMenuElement,
    titleButtonIconOptionsElement,
    titleButtonIconSearchElement,
  } = deps
  navigationApplyStyleElement.addEventListener('click', openNavigationStyleApplyDialog)
  panelFrameApplyStyleButtonElement.addEventListener('click', imageAssetClickEvent)
  cameraApplyStyleElement.addEventListener('click', openCameraStyleApplyDialog)
  titleButtonApplyStyleElement.addEventListener('click', openTitleButtonStyleApplyDialog)
  lineChartApplyStyleButtonElement.addEventListener('click', imageAssetMeasureError)
  ibeApplyStyleElement.addEventListener('click', openIconButtonEffectStyleApplyDialog)
  iconButtonApplyStyleElement.addEventListener('click', openIconButtonStyleApplyDialog)
  airConditionerApplyStyleElement.addEventListener('click', openAirConditionerStyleApplyDialog)
  navigationStyleApplyCloseElement.addEventListener('click', () => navigationStyleApplyDialogElement.close())
  navigationStyleApplyCancelElement.addEventListener('click', () => navigationStyleApplyDialogElement.close())
  navigationStyleApplyDialogElement.addEventListener('click', (onImageAssetButtonClickState: any) => {
    onImageAssetButtonClickState.target === navigationStyleApplyDialogElement &&
      navigationStyleApplyDialogElement.close()
  })
  navigationStyleApplyDialogElement.addEventListener('close', () => {
    // 结束会话：清 5 张 baseline，避免下次打开沿用旧控件快照。
    resetStyleApplyBaselines(
      {
        editorCtx,
        airConditionerBaselineByComponentId,
        iconButtonBaselineByComponentId,
        iconButtonEffectBaselineByComponentId,
        navigationButtonSavedSettingsByComponentId,
        panelFrameBaselineByComponentId,
      },
      navigationStyleApplyDialogElement,
    )
  })
  navigationStyleApplyConfirmElement.addEventListener('click', () => {
    // 会话守卫：异步写入回来时若已经切项目，就不能再对旧控件打脉冲/改选中态。
    const styleApplySessionProjectId = editorCtx.activeProject?.projectId,
      templateItemElementState = editorCtx.appliedStyleRecord?.sourceId,
      isImageAssetMenuHiddenState = editorCtx.appliedStyleRecord?.type,
      mappedItemsMode = [
        ...navigationStyleApplyPropertiesElement.querySelectorAll('[data-navigation-style-property]:checked'),
      ].map((imageAssetCatalogErrorElement) => imageAssetCatalogErrorElement.dataset.navigationStyleProperty),
      mappedItemsLevel = [
        ...navigationStyleApplyTargetsElement.querySelectorAll('[data-navigation-target-id]:checked'),
      ].map((onImageAssetFolderSelectChangeElement) => onImageAssetFolderSelectChangeElement.dataset.navigationTargetId)
    if (!templateItemElementState || !mappedItemsMode.length || !mappedItemsLevel.length) {
      const templatePagePathState =
        isImageAssetMenuHiddenState === 'percentage-bar'
          ? '百分比柱状图'
          : isImageAssetMenuHiddenState === 'flow-line'
            ? '流水线条'
            : isImageAssetMenuHiddenState === 'panel-frame'
              ? '底图框'
              : isImageAssetMenuHiddenState === 'camera'
                ? '摄像头实时预览'
                : isImageAssetMenuHiddenState === 'title-button'
                  ? '标题按钮'
                  : isImageAssetMenuHiddenState === 'air-conditioner'
                    ? '空调'
                    : isImageAssetMenuHiddenState === 'line-chart'
                      ? '折线图'
                      : isImageAssetMenuHiddenState === 'icon-button-effect'
                        ? '图标按钮（效果）'
                        : isImageAssetMenuHiddenState === 'icon-button'
                          ? '图标按钮'
                          : isImageAssetMenuHiddenState === 'device-button'
                            ? '设备按钮'
                            : isImageAssetMenuHiddenState === 'presence-sensor'
                              ? '传感器'
                              : isImageAssetMenuHiddenState === 'scene-mode'
                                ? '情景模式'
                                : '导航按钮'
      ;(navigationStyleApplyMessageElement.textContent = '请至少选择一项修改和一个目标' + templatePagePathState + '。'),
        (navigationStyleApplyMessageElement.hidden = false)
      return
    }
    navigationStyleApplyDialogElement.close(),
      mutateDocument((onImageAssetSearchInputInputState: any) => {
        const templatePagePath = findComponent(onImageAssetSearchInputInputState, templateItemElementState)?.component
        if (!(!templatePagePath || templatePagePath.type !== isImageAssetMenuHiddenState))
          for (const onImageAssetOptionsPointeroverState of mappedItemsLevel) {
            const currentComponentScope = findComponent(
              onImageAssetSearchInputInputState,
              onImageAssetOptionsPointeroverState,
            )?.component
            if (
              !(!currentComponentScope || currentComponentScope.type !== isImageAssetMenuHiddenState) &&
              !(
                isImageAssetMenuHiddenState === 'presence-sensor' &&
                normalizeSensorKind(currentComponentScope) !== normalizeSensorKind(templatePagePath)
              )
            ) {
              for (const imageAssetPointerOverEventState of mappedItemsMode)
                isImageAssetMenuHiddenState === 'flow-line'
                  ? applyFlowLineStyle(templatePagePath, currentComponentScope, [imageAssetPointerOverEventState])
                  : isImageAssetMenuHiddenState === 'panel-frame'
                    ? applyEffectAssetDimensionChange(
                        templatePagePath,
                        currentComponentScope,
                        imageAssetPointerOverEventState,
                      )
                    : isImageAssetMenuHiddenState === 'camera'
                      ? applyCameraDimensionChange(
                          templatePagePath,
                          currentComponentScope,
                          imageAssetPointerOverEventState,
                        )
                      : isImageAssetMenuHiddenState === 'title-button'
                        ? onErrorDialogCloseButtonClick(
                            templatePagePath,
                            currentComponentScope,
                            imageAssetPointerOverEventState,
                          )
                        : isImageAssetMenuHiddenState === 'line-chart'
                          ? applyLineChartDimensionChange(
                              templatePagePath,
                              currentComponentScope,
                              imageAssetPointerOverEventState,
                            )
                          : isImageAssetMenuHiddenState === 'percentage-bar'
                            ? applyPercentageBarChange(
                                currentComponentScope,
                                {
                                  property: imageAssetPointerOverEventState,
                                  value:
                                    templatePagePath.properties?.[imageAssetPointerOverEventState] ??
                                    (percentageBarDefaults as any)[imageAssetPointerOverEventState],
                                },
                                onImageAssetSearchInputInputState.canvas,
                              )
                            : isImageAssetMenuHiddenState === 'icon-button-effect'
                              ? recoveredComponentId(
                                  templatePagePath,
                                  currentComponentScope,
                                  imageAssetPointerOverEventState,
                                )
                              : isImageAssetMenuHiddenState === 'air-conditioner'
                                ? onComponentTemplateDialogClick(
                                    templatePagePath,
                                    currentComponentScope,
                                    imageAssetPointerOverEventState,
                                  )
                                : ['icon-button', 'device-button', 'presence-sensor'].includes(
                                      isImageAssetMenuHiddenState,
                                    )
                                  ? onShowSharedComponentsButtonClick(
                                      templatePagePath,
                                      currentComponentScope,
                                      imageAssetPointerOverEventState,
                                    )
                                  : onIconButtonEffectAssetFolderSelectChange(
                                      templatePagePath,
                                      currentComponentScope,
                                      imageAssetPointerOverEventState,
                                    )
            }
          }
      }).then(() => {
        if (editorCtx.activeProject?.projectId !== styleApplySessionProjectId) return
        if (isImageAssetMenuHiddenState === 'flow-line') {
          const flowLineApplyStyleElement = findElement('#flow-line-apply-style'),
            stylePulseByButton = (editorCtx.styleApplyPulseByButton ??= new Map()),
            previousFlowPulse = flowLineApplyStyleElement
              ? stylePulseByButton.get(flowLineApplyStyleElement)
              : undefined
          previousFlowPulse && window.clearTimeout(previousFlowPulse),
            flowLineApplyStyleElement?.classList.add('applied'),
            flowLineApplyStyleElement &&
              stylePulseByButton.set(
                flowLineApplyStyleElement,
                window.setTimeout(() => {
                  stylePulseByButton.delete(flowLineApplyStyleElement),
                    flowLineApplyStyleElement.classList.remove('applied'),
                    editorCtx.selectedComponentId === templateItemElementState && coverMotorButtonElement()
                }, 1800),
              )
          return
        }
        if (isImageAssetMenuHiddenState === 'percentage-bar') {
          coverMotorButtonElement()
          return
        }
        const applyStyleButton =
          isImageAssetMenuHiddenState === 'panel-frame'
            ? panelFrameApplyStyleButtonElement
            : isImageAssetMenuHiddenState === 'camera'
              ? cameraApplyStyleElement
              : isImageAssetMenuHiddenState === 'title-button'
                ? titleButtonApplyStyleElement
                : isImageAssetMenuHiddenState === 'air-conditioner'
                  ? airConditionerApplyStyleElement
                  : isImageAssetMenuHiddenState === 'line-chart'
                    ? lineChartApplyStyleButtonElement
                    : isImageAssetMenuHiddenState === 'icon-button-effect'
                      ? ibeApplyStyleElement
                      : ['icon-button', 'device-button', 'presence-sensor'].includes(isImageAssetMenuHiddenState)
                        ? iconButtonApplyStyleElement
                        : navigationApplyStyleElement
        {
          const stylePulseByButton = (editorCtx.styleApplyPulseByButton ??= new Map()),
            previousPulse = stylePulseByButton.get(applyStyleButton)
          previousPulse && window.clearTimeout(previousPulse), applyStyleButton.classList.add('applied')
          stylePulseByButton.set(
            applyStyleButton,
            window.setTimeout(() => {
              stylePulseByButton.delete(applyStyleButton),
                applyStyleButton.classList.remove('applied'),
                editorCtx.selectedComponentId === templateItemElementState && coverMotorButtonElement()
            }, 1800),
          )
        }
      })
  })
  navigationIconButtonElement.addEventListener('click', () => {
    const navigationIconMenuWasHidden = navigationIconMenuElement.hidden
    closeOtherPickerMenus(navigationIconMenuWasHidden ? 'navigation-icon' : null),
      (navigationIconMenuElement.hidden = !navigationIconMenuWasHidden),
      navigationIconButtonElement.setAttribute('aria-expanded', String(navigationIconMenuWasHidden)),
      navigationIconMenuWasHidden &&
        iconTooltipElementCount(navigationIconSearchElement.value)
          .then(() => {
            positionNavigationIconMenu(),
              navigationIconSearchElement.focus({
                preventScroll: true,
              })
          })
          .catch(handleOperationError)
  })
  navigationIconCopyElement.addEventListener('click', async () => {
    const activeGroupEntry = removedComponent()?.properties?.icon || ''
    if (activeGroupEntry)
      try {
        await copyTextToClipboard(activeGroupEntry),
          window.clearTimeout(editorCtx.navigationIconCopiedTimeoutId),
          navigationIconCopyElement.classList.add('copied'),
          (editorCtx.navigationIconCopiedTimeoutId = window.setTimeout(
            () => navigationIconCopyElement.classList.remove('copied'),
            1200,
          ))
      } catch (caughtErrorRecord: any) {
        handleOperationError(caughtErrorRecord)
      }
  })
  navigationIconSearchElement.addEventListener('input', () => {
    window.clearTimeout(editorCtx.navigationIconSearchDebounceTimeoutId),
      (editorCtx.navigationIconSearchDebounceTimeoutId = window.setTimeout(() => {
        iconTooltipElementCount(navigationIconSearchElement.value).catch(handleOperationError)
      }, 160))
  })
  navigationIconOptionsElement.addEventListener('click', (onImageAssetOptionsClickState: any) => {
    const activeGroupChildComponentElement = onImageAssetOptionsClickState.target.closest('[data-icon-name]'),
      activeGroupChildComponent = editorCtx.selectedComponentId
    if (!activeGroupChildComponentElement || !activeGroupChildComponent) return
    const iconName = activeGroupChildComponentElement.dataset.iconName
    closeOtherPickerMenus(),
      mutateDocument((imageAssetClickEventState: any) => {
        const templateTargetScope = findComponent(imageAssetClickEventState, activeGroupChildComponent)?.component
        if (!templateTargetScope || !navigationLabelTextInputElement(templateTargetScope)) return
        const previousIconEntry = entryStateRecord(templateTargetScope, 'icon'),
          newComponentId = entryStateRecord(templateTargetScope, 'iconVisible')
        ;(templateTargetScope.properties = {
          ...(templateTargetScope.properties || {}),
          icon: iconName,
          iconVisible: !!iconName,
        }),
          onImageAssetUploadButtonClick(
            activeGroupChildComponent,
            'icon',
            previousIconEntry,
            entryStateRecord(templateTargetScope, 'icon'),
          ),
          onImageAssetUploadButtonClick(
            activeGroupChildComponent,
            'iconVisible',
            newComponentId,
            entryStateRecord(templateTargetScope, 'iconVisible'),
          )
      })
  })
  ibeIconButtonElement.addEventListener('click', () => {
    const ibeIconMenuWasHidden = ibeIconMenuElement.hidden
    closeOtherPickerMenus(ibeIconMenuWasHidden ? 'ibe-icon' : null),
      (ibeIconMenuElement.hidden = !ibeIconMenuWasHidden),
      ibeIconButtonElement.setAttribute('aria-expanded', String(ibeIconMenuWasHidden)),
      ibeIconMenuWasHidden &&
        iconTooltipElementFlag(ibeIconSearchElement.value)
          .then(() => {
            positionIbeIconMenu(),
              ibeIconSearchElement.focus({
                preventScroll: true,
              })
          })
          .catch(handleOperationError)
  })
  ibeIconCopyElement.addEventListener('click', async () => {
    const createdInstanceTotal = removedComponent()?.properties?.icon || ''
    if (createdInstanceTotal)
      try {
        await copyTextToClipboard(createdInstanceTotal),
          window.clearTimeout(editorCtx.effectIconCopiedTimeoutId),
          ibeIconCopyElement.classList.add('copied'),
          (editorCtx.effectIconCopiedTimeoutId = window.setTimeout(
            () => ibeIconCopyElement.classList.remove('copied'),
            1200,
          ))
      } catch (createComponentPromise: any) {
        handleOperationError(createComponentPromise)
      }
  })
  ibeIconSearchElement.addEventListener('input', () => {
    window.clearTimeout(editorCtx.effectIconSearchDebounceTimeoutId),
      (editorCtx.effectIconSearchDebounceTimeoutId = window.setTimeout(
        () => iconTooltipElementFlag(ibeIconSearchElement.value).catch(handleOperationError),
        160,
      ))
  })
  ibeIconOptionsElement.addEventListener('click', (createComponentPromiseState: any) => {
    const createComponentPromiseElement = createComponentPromiseState.target.closest('[data-icon-name]'),
      imageAssetIdState = editorCtx.selectedComponentId
    if (!createComponentPromiseElement || !imageAssetIdState) return
    const promiseIconName = createComponentPromiseElement.dataset.iconName
    closeOtherPickerMenus(),
      mutateDocument((imageAssetDraftDocumentState: any) => {
        const templateDraftDocumentState = findComponent(imageAssetDraftDocumentState, imageAssetIdState)?.component
        !templateDraftDocumentState ||
          templateDraftDocumentState.type !== 'icon-button-effect' ||
          (templateDraftDocumentState.properties = {
            ...(templateDraftDocumentState.properties || {}),
            icon: promiseIconName,
          })
      })
  })
  iconButtonIconButtonElement.addEventListener('click', () => {
    const iconButtonIconMenuWasHidden = iconButtonIconMenuElement.hidden
    closeOtherPickerMenus(iconButtonIconMenuWasHidden ? 'icon-button-icon' : null),
      (iconButtonIconMenuElement.hidden = !iconButtonIconMenuWasHidden),
      iconButtonIconButtonElement.setAttribute('aria-expanded', String(iconButtonIconMenuWasHidden)),
      iconButtonIconMenuWasHidden &&
        iconTooltipElementStep(iconButtonIconSearchElement.value)
          .then(() => {
            positionIconButtonIconMenu(),
              iconButtonIconSearchElement.focus({
                preventScroll: true,
              })
          })
          .catch(handleOperationError)
  })
  iconButtonIconCopyElement.addEventListener('click', async () => {
    const createdInstanceFlag = removedComponent()?.properties?.icon || ''
    if (createdInstanceFlag)
      try {
        await copyTextToClipboard(createdInstanceFlag),
          window.clearTimeout(editorCtx.deviceIconCopiedTimeoutId),
          iconButtonIconCopyElement.classList.add('copied'),
          (editorCtx.deviceIconCopiedTimeoutId = window.setTimeout(
            () => iconButtonIconCopyElement.classList.remove('copied'),
            1200,
          ))
      } catch (caughtErrorName: any) {
        handleOperationError(caughtErrorName)
      }
  })
  iconButtonIconSearchElement.addEventListener('input', () => {
    window.clearTimeout(editorCtx.deviceIconSearchDebounceTimeoutId),
      (editorCtx.deviceIconSearchDebounceTimeoutId = window.setTimeout(
        () => iconTooltipElementStep(iconButtonIconSearchElement.value).catch(handleOperationError),
        160,
      ))
  })
  iconButtonIconOptionsElement.addEventListener('click', (templateDraftDocument: any) => {
    const templateTargetPageElement = templateDraftDocument.target.closest('[data-icon-name]'),
      templatePageMatchState = editorCtx.selectedComponentId
    if (!templateTargetPageElement || !templatePageMatchState) return
    const templatePageIconName = templateTargetPageElement.dataset.iconName
    closeOtherPickerMenus(),
      mutateDocument((templatePageMatch: any) => {
        const draftGroupEntry = findComponent(templatePageMatch, templatePageMatchState)?.component
        !draftGroupEntry ||
          !['icon-button', 'device-button', 'presence-sensor'].includes(draftGroupEntry.type) ||
          (draftGroupEntry.properties = {
            ...(draftGroupEntry.properties || {}),
            icon: templatePageIconName,
          })
      })
  })
  titleButtonIconButtonElement.addEventListener('click', (draftGroupComponentState: any) => {
    draftGroupComponentState.preventDefault(), draftGroupComponentState.stopPropagation()
    const titleButtonIconMenuWasHidden = titleButtonIconMenuElement.hidden
    closeOtherPickerMenus(titleButtonIconMenuWasHidden ? 'title-button-icon' : null),
      titleButtonIconMenuWasHidden &&
        titleButtonIconMenuElement.parentElement !== document.body &&
        document.body.append(titleButtonIconMenuElement),
      (titleButtonIconMenuElement.hidden = !titleButtonIconMenuWasHidden),
      (titleButtonIconMenuElement.style.position = 'fixed'),
      (titleButtonIconMenuElement.style.zIndex = '760'),
      titleButtonIconButtonElement.setAttribute('aria-expanded', String(titleButtonIconMenuWasHidden)),
      titleButtonIconMenuWasHidden &&
        (layoutTitleButtonIconMenu(),
        iconTooltipElementStore(titleButtonIconSearchElement.value)
          .then(() => {
            layoutTitleButtonIconMenu(),
              titleButtonIconSearchElement.focus({
                preventScroll: true,
              })
          })
          .catch(handleOperationError))
  })
  titleButtonIconCopyElement.addEventListener('click', async () => {
    const draftGroupComponent = removedComponent()?.properties?.icon || ''
    if (draftGroupComponent)
      try {
        await copyTextToClipboard(draftGroupComponent),
          window.clearTimeout(editorCtx.titleButtonIconCopiedTimeoutId),
          titleButtonIconCopyElement.classList.add('copied'),
          (editorCtx.titleButtonIconCopiedTimeoutId = window.setTimeout(
            () => titleButtonIconCopyElement.classList.remove('copied'),
            1200,
          ))
      } catch (caughtErrorKey: any) {
        handleOperationError(caughtErrorKey)
      }
  })
  titleButtonIconSearchElement.addEventListener('input', () => {
    window.clearTimeout(editorCtx.titleButtonIconSearchDebounceTimeoutId),
      (editorCtx.titleButtonIconSearchDebounceTimeoutId = window.setTimeout(
        () => iconTooltipElementStore(titleButtonIconSearchElement.value).catch(handleOperationError),
        160,
      ))
  })
  titleButtonIconOptionsElement.addEventListener('click', (imageAssetSizeDraftDocumentState: any) => {
    const targetComponentCollectionElement = imageAssetSizeDraftDocumentState.target.closest('[data-icon-name]'),
      targetComponentCollection = editorCtx.selectedComponentId
    if (!targetComponentCollectionElement || !targetComponentCollection) return
    const collectionIconName = targetComponentCollectionElement.dataset.iconName
    closeOtherPickerMenus(),
      mutateDocument((imageAssetMeasureErrorState: any) => {
        const insertionCollection = findComponent(imageAssetMeasureErrorState, targetComponentCollection)?.component
        !insertionCollection ||
          insertionCollection.type !== 'title-button' ||
          (insertionCollection.properties = {
            ...(insertionCollection.properties || {}),
            icon: collectionIconName,
            iconVisible: !!collectionIconName,
          })
      })
  })
  lightStatisticsIconButtonElement.addEventListener('click', (onIconButtonEffectAssetButtonClickState: any) => {
    onIconButtonEffectAssetButtonClickState.preventDefault(), onIconButtonEffectAssetButtonClickState.stopPropagation()
    const lightStatisticsIconMenuWasHidden = lightStatisticsIconMenuElement.hidden
    closeOtherPickerMenus(lightStatisticsIconMenuWasHidden ? 'light-statistics-icon' : null),
      lightStatisticsIconMenuWasHidden &&
        lightStatisticsIconMenuElement.parentElement !== document.body &&
        document.body.append(lightStatisticsIconMenuElement),
      (lightStatisticsIconMenuElement.hidden = !lightStatisticsIconMenuWasHidden),
      (lightStatisticsIconMenuElement.style.position = 'fixed'),
      (lightStatisticsIconMenuElement.style.zIndex = '760'),
      lightStatisticsIconButtonElement.setAttribute('aria-expanded', String(lightStatisticsIconMenuWasHidden)),
      lightStatisticsIconMenuWasHidden &&
        (positionLightStatisticsIconMenu(),
        iconTooltipElementBuffer(lightStatisticsIconSearchElement.value)
          .then(() => {
            positionLightStatisticsIconMenu(),
              lightStatisticsIconSearchElement.focus({
                preventScroll: true,
              })
          })
          .catch(handleOperationError))
  })
  lightStatisticsIconCopyElement.addEventListener('click', async () => {
    const templateLabel = removedComponent()?.properties?.icon || ''
    if (templateLabel)
      try {
        await copyTextToClipboard(templateLabel),
          window.clearTimeout(editorCtx.lightStatisticsIconCopiedTimeoutId),
          lightStatisticsIconCopyElement.classList.add('copied'),
          (editorCtx.lightStatisticsIconCopiedTimeoutId = window.setTimeout(
            () => lightStatisticsIconCopyElement.classList.remove('copied'),
            1200,
          ))
      } catch (caughtErrorPath: any) {
        handleOperationError(caughtErrorPath)
      }
  })
  lightStatisticsIconSearchElement.addEventListener('input', () => {
    window.clearTimeout(editorCtx.lightStatisticsIconSearchDebounceTimeoutId),
      (editorCtx.lightStatisticsIconSearchDebounceTimeoutId = window.setTimeout(
        () => iconTooltipElementBuffer(lightStatisticsIconSearchElement.value).catch(handleOperationError),
        160,
      ))
  })
  lightStatisticsIconOptionsElement.addEventListener('click', (onIconButtonEffectAssetFolderSelectChangeState: any) => {
    const templateInstanceNameElement = onIconButtonEffectAssetFolderSelectChangeState.target.closest(
        '[data-light-statistics-icon-name]',
      ),
      templateInstanceName = editorCtx.selectedComponentId
    if (!templateInstanceNameElement || !templateInstanceName) return
    const lightStatisticsIconName = templateInstanceNameElement.dataset.lightStatisticsIconName
    closeOtherPickerMenus(),
      mutateDocument((onIconButtonEffectAssetSearchInputInputState: any) => {
        const createdComponent = findComponent(
          onIconButtonEffectAssetSearchInputInputState,
          templateInstanceName,
        )?.component
        !createdComponent ||
          createdComponent.type !== 'light-statistics' ||
          (createdComponent.properties = {
            ...(createdComponent.properties || {}),
            icon: lightStatisticsIconName,
          })
      })
  })
  lightStatisticsEntityButtonElement.addEventListener(
    'click',
    (onIconButtonEffectAssetOptionsPointeroverState: any) => {
      onIconButtonEffectAssetOptionsPointeroverState.preventDefault(),
        onIconButtonEffectAssetOptionsPointeroverState.stopPropagation()
      const lightStatisticsEntityMenuWasHidden = lightStatisticsEntityMenuElement.hidden
      closeOtherPickerMenus(lightStatisticsEntityMenuWasHidden ? 'light-statistics-entity' : null),
        lightStatisticsEntityMenuWasHidden &&
          lightStatisticsEntityMenuElement.parentElement !== document.body &&
          document.body.append(lightStatisticsEntityMenuElement),
        (lightStatisticsEntityMenuElement.hidden = !lightStatisticsEntityMenuWasHidden),
        (lightStatisticsEntityMenuElement.style.position = 'fixed'),
        (lightStatisticsEntityMenuElement.style.zIndex = '760'),
        lightStatisticsEntityButtonElement.setAttribute('aria-expanded', String(lightStatisticsEntityMenuWasHidden)),
        lightStatisticsEntityMenuWasHidden &&
          (renderLightStatisticsEntityOptions(lightStatisticsEntitySearchElement.value),
          positionLightStatisticsEntityMenu(),
          window.requestAnimationFrame(() => {
            positionLightStatisticsEntityMenu(),
              lightStatisticsEntitySearchElement.focus({
                preventScroll: true,
              })
          }))
    },
  )
  lightStatisticsEntitySearchElement.addEventListener('input', () =>
    renderLightStatisticsEntityOptions(lightStatisticsEntitySearchElement.value),
  )
  lightStatisticsEntityOptionsElement.addEventListener('click', (effectAssetPointerOverEventState: any) => {
    const createdComponentElement = effectAssetPointerOverEventState.target.closest('[data-light-statistics-entity-id]')
    createdComponentElement &&
      (closePickerMenu(lightStatisticsEntityMenuElement, lightStatisticsEntityButtonElement),
      addLightStatisticsEntity(createdComponentElement.dataset.lightStatisticsEntityId))
  })
  lightStatisticsEntityConfirmElement.addEventListener('click', () => effectIconName())
  const lightStatisticsInspectorForm = lightStatisticsEntityButtonElement.closest('#light-statistics-inspector')
  const lightStatisticsSourceSelect = lightStatisticsInspectorForm?.querySelector(
    '#light-statistics-source',
  ) as HTMLSelectElement | null
  for (const importButton of Array.from(
    lightStatisticsInspectorForm?.querySelectorAll('[data-statistics-import]') || [],
  ) as HTMLButtonElement[]) {
    importButton.addEventListener('click', () => {
      const selectedId = editorCtx.selectedComponentId
      const kind = importButton.dataset.statisticsImport || 'lights'
      const kindLabel = importButton.textContent?.trim() || ''
      const sourceId = lightStatisticsSourceSelect?.value || ''
      editorCtx.statisticsEntityId = ''
      editorCtx.statisticsReplaceIndex = -1
      editorCtx.statisticsComponentId = ''
      lightStatisticsEntityPendingElement.hidden = true
      setPickerButtonLabel(lightStatisticsEntityButtonElement, '选择一个实体')
      showLightStatisticsMessage('')
      if (!sourceId) {
        showLightStatisticsMessage(
          lightStatisticsSourceSelect?.options.length
            ? '请先选择要带入的 3D 交互来源。'
            : '请先在当前仪表盘添加 3D 交互控件。',
          true,
        )
        return
      }
      const owner = lightStatisticsSourceSelect?.dataset.owner
      void mutateDocument((draftDocument: any) => {
        const statistics = findComponent(draftDocument, selectedId)?.component
        const interaction = findComponent(draftDocument, sourceId)?.component
        const entities: any[] = editorCtx.entities || []
        return appendLightStatistics3dEntities(statistics, interaction, kind, (entityId, fallbackLabel) => {
          const entity = entities.find((item: any) => item.entityId === entityId)
          if (!entity) return fallbackLabel || entityId
          return entity.name || entity.originalName || entity.attributes?.friendly_name || fallbackLabel || entityId
        })
      }).then((result: any) => {
        if (
          result === undefined ||
          editorCtx.selectedComponentId !== selectedId ||
          (lightStatisticsSourceSelect && lightStatisticsSourceSelect.dataset.owner !== owner) ||
          (lightStatisticsSourceSelect && lightStatisticsSourceSelect.value !== sourceId)
        )
          return
        if (!result) {
          showLightStatisticsMessage('控件已发生变化，请重新选择。', true)
          return
        }
        if (result.overflow) {
          showLightStatisticsMessage(
            `带入后将超过 ${LIGHT_STATISTICS_ENTITY_LIMIT} 个实体，本次未添加。请先移除部分实体。`,
            true,
          )
          return
        }
        const parts = [result.added ? `已带入 ${result.added} 个${kindLabel}实体` : `没有可新增的${kindLabel}实体`]
        if (result.duplicate) parts.push(`${result.duplicate} 个重复`)
        if (result.unbound) parts.push(`${result.unbound} 个未绑定`)
        if (result.unsupported) parts.push(`${result.unsupported} 个不支持统计`)
        showLightStatisticsMessage(parts.join('，') + '。')
      })
    })
  }
  lightStatisticsEntityListElement.addEventListener('click', (onIconButtonEffectAssetOptionsClickState: any) => {
    const groupWidthElement = onIconButtonEffectAssetOptionsClickState.target.closest(
        '[data-light-statistics-replace-index]',
      ),
      groupHeightElement = onIconButtonEffectAssetOptionsClickState.target.closest(
        '[data-light-statistics-remove-index]',
      )
    if (groupHeightElement) {
      removeLightStatisticsEntityAt(Number(groupHeightElement.dataset.lightStatisticsRemoveIndex))
      return
    }
    groupWidthElement &&
      ((editorCtx.statisticsEntityId = ''),
      (editorCtx.statisticsReplaceIndex = Number(groupWidthElement.dataset.lightStatisticsReplaceIndex)),
      (editorCtx.statisticsComponentId = editorCtx.selectedComponentId || ''),
      (lightStatisticsEntityPendingElement.hidden = true),
      showLightStatisticsMessage('请选择新的实体。'),
      setPickerButtonLabel(lightStatisticsEntityButtonElement, '选择替换实体'),
      lightStatisticsEntityButtonElement.click())
  })
  imageEntityButtonElement.addEventListener('click', () => {
    const imageEntityMenuWasHidden = imageEntityMenuElement.hidden
    closeOtherPickerMenus(imageEntityMenuWasHidden ? 'entity' : null),
      (imageEntityMenuElement.hidden = !imageEntityMenuWasHidden),
      imageEntityButtonElement.setAttribute('aria-expanded', String(imageEntityMenuWasHidden)),
      imageEntityMenuWasHidden &&
        (renderRelatedPopupEntityOptions(imageEntitySearchElement.value),
        refreshImageAssetPickerPreview(),
        window.requestAnimationFrame(() => {
          refreshImageAssetPickerPreview(),
            imageEntitySearchElement.focus({
              preventScroll: true,
            })
        }))
  })
  imageEntitySearchElement.addEventListener('input', () =>
    renderRelatedPopupEntityOptions(imageEntitySearchElement.value),
  )
  imageEntityOptionsElement.addEventListener('click', (effectAssetClickEventState: any) => {
    const createdWidthElement = effectAssetClickEventState.target.closest('[data-entity-id]')
    if (!createdWidthElement || !editorCtx.selectedComponentId) return
    const createdWidth = editorCtx.selectedComponentId,
      entityId = createdWidthElement.dataset.entityId
    closeOtherPickerMenus(),
      mutateDocument((createdHeightState: any) => {
        const effectAssetComponentId = findComponent(createdHeightState, createdWidth)?.component
        if (!effectAssetComponentId || effectAssetComponentId.type !== 'image') return
        const createdHeight = String(effectAssetComponentId.bindings?.entity?.entityId || '')
        if (
          ((effectAssetComponentId.bindings = {
            ...(effectAssetComponentId.bindings || {}),
          }),
          (effectAssetComponentId.properties = {
            ...(effectAssetComponentId.properties || {}),
            fit: 'contain',
          }),
          entityId)
        )
          effectAssetComponentId.bindings.entity = {
            entityId: entityId,
          }
        else {
          delete effectAssetComponentId.bindings.entity
          for (const sharedReferencePage of ['tap', 'doubleTap', 'hold'])
            actionNeedsCurrentEntity(effectAssetComponentId.actions?.[sharedReferencePage]) &&
              delete effectAssetComponentId.actions[sharedReferencePage]
        }
        entityId !== createdHeight &&
          ((entityId ? relatedPopupContext(effectAssetComponentId, entitiesByEntityId(), devicesByDeviceId()) : null)
            ? (effectAssetComponentId.properties.relatedEntities = manualRelatedEntityConfig([]))
            : delete effectAssetComponentId.properties.relatedEntities)
      })
  })
}

/**
 * 情景弹窗编辑器接线：弹窗生命周期、控件模式切换与预览弹窗收发。
 *
 * 弹窗实例与预览 dialog 仍住在宿主 `boot.ts`：其它切片通过 deps 的
 * `getScenePopupEditor` 读它，状态必须留在宿主里才能保持一致。本模块只搬
 * 「怎么开、怎么关、和画布渲染器怎么配合」这一层编排，依赖袋由
 * `boot.ts` 的 `scenePopupEditorDeps` 提供（键名与宿主侧一一对应）。
 */

export function bindScenePopupEditorBoot(deps: any): void {
  const closeScenePopupEditor = () => {
    deps.getScenePopupEditor()?.close()
  }
  const openScenePopupEditor = () => {
    const editorCtx = deps.getEditorCtx(),
      scenePopupOwnerId = editorCtx.selectedComponentId,
      scenePopupProjectId = editorCtx.activeProject?.projectId,
      scenePopupPagePath = deps.getPageSelectElement().value,
      // 宿主就是 `document.querySelector("main")`：编辑器绝对定位铺满整个编辑器区域，
      // 左右侧栏一起被盖住。挂在工作区里会只剩画布宽度，三栏布局直接被挤变形。
      scenePopupEditorHostElement = deps.getHostElement()
    const resolveScenePopupOwner = () =>
      editorCtx.activeProject?.projectId === scenePopupProjectId &&
      editorCtx.editorMode === 'edit' &&
      deps.getPageSelectElement().value === scenePopupPagePath &&
      editorCtx.selectedComponentId === scenePopupOwnerId
        ? deps.findComponent(editorCtx.activeProject?.document, scenePopupOwnerId)?.component || null
        : null
    const scenePopupOwner = resolveScenePopupOwner()
    if (!scenePopupOwner || !scenePopupEnabled(scenePopupOwner) || !scenePopupEditorHostElement) return
    closeScenePopupEditor()
    deps.setScenePopupEditor(
      createScenePopupEditor({
        host: scenePopupEditorHostElement,
        getOwner: resolveScenePopupOwner,
        // 与一致：编辑态取编辑渲染器的实时状态（仪表盘预览渲染器此时通常还没创建）。
        states: () => editorCtx.editorRenderer?.states || editorCtx.dashboardPreviewRenderer?.states || new Map(),
        sceneStyle: () => {
          const renderer = editorCtx.editorRenderer || editorCtx.dashboardPreviewRenderer
          return (
            renderer?.runtimeDialogTheme?.() ||
            deps.weatherSceneStyle(
              editorCtx.activeProject?.document,
              deps.currentPage(),
              renderer?.dayNightRuntime?.phase ?? null,
              renderer?.dayNightRuntime?.painted,
            )
          )
        },
        entityName: (entityId: any) => {
          if (!entityId) return ''
          const matchedEntity = editorCtx.entities.find((candidateEntity: any) => candidateEntity.entityId === entityId)
          const resolvedName = matchedEntity ? deps.formatEntityLabel(matchedEntity) : ''
          // 名字解析不到（实体已删除 / 只有 ID）时给占位文案：`light.xxx` 对用户没有语义。
          return resolvedName && resolvedName !== entityId ? resolvedName : '已绑定实体'
        },
        status: () => ({
          dirty: !!editorCtx.hasUnsavedChanges,
          canSave: !!editorCtx.hasUnsavedChanges,
          canUndo: deps.historyState().undo.length > 0,
          canRedo: deps.historyState().redo.length > 0,
        }),
        change: (scenePopupMutator: (owner: any) => void) =>
          Promise.resolve(
            deps.mutateDocument(
              (workingDocument: any) => {
                const scenePopupTarget = deps.findComponent(workingDocument, scenePopupOwnerId)?.component
                scenePopupTarget && scenePopupMutator(scenePopupTarget)
              },
              undefined,
              { throwOnError: true },
            ),
          ) as Promise<any>,
        undo: () => deps.entityLoadError('undo'),
        redo: () => deps.entityLoadError('redo'),
        save: () => deps.saveDraft(),
        preview: () => {
          const previewOwner = resolveScenePopupOwner()
          if (!previewOwner) return
          // 与一致：预览弹窗必须挂在**编辑画布**的渲染器上（上游 `_i` = ensureEditorRenderer）。
          // 退回 `dashboardPreviewRenderer` 会把弹窗塞进隐藏的「仪表盘」面板，点了什么也看不到。
          const previewRenderer = deps.ensureEditorRenderer()
          if (!previewRenderer) return
          const previewDialog = previewRenderer.showScenePopup(previewOwner, { preview: true })
          if (!previewDialog) return
          deps.setPreviewDialog(previewDialog)
          deps.getScenePopupEditor()?.setPreviewing(true)
          previewDialog.addEventListener(
            'close',
            () => {
              deps.getPreviewDialog() === previewDialog && deps.setPreviewDialog(null)
              deps.getScenePopupEditor()?.setPreviewing(false)
            },
            { once: true },
          )
        },
        pickEntity: (triggerButton: HTMLElement, popupItem: any, onPick: any) =>
          openScenePopupEntityPicker(
            deps.copyBackupPickers(),
            triggerButton,
            popupItem.bindings?.entity?.entityId || '',
            onPick,
          ),
        pickIcon: (triggerButton: HTMLElement, popupItem: any, onPick: any) =>
          openScenePopupIconPicker(deps.copyBackupPickers(), triggerButton, popupItem.properties.icon || '', onPick),
        pickGesture: deps.pickGesture
          ? (triggerButton: HTMLElement, trigger: string, popupItem: any, onPick: any) =>
              deps.pickGesture(triggerButton, trigger, popupItem, onPick)
          : undefined,
        onError: deps.handleOperationError,
        onClose: () => {
          deps.setScenePopupEditor(null)
          // 预览弹窗挂在画布渲染器上，编辑器关掉时必须一起收走，否则会留下一个没人管的弹窗。
          deps.getPreviewDialog()?.open && deps.getPreviewDialog().close()
          deps.setPreviewDialog(null)
          document.getElementById('scene-popup-contents')?.focus({ preventScroll: true })
        },
      }),
    )
  }
  document.getElementById('scene-popup-mode')?.addEventListener('click', (scenePopupModeEvent: any) => {
    const popupModeButton = scenePopupModeEvent.target.closest('[data-scene-popup-enabled]')
    if (!popupModeButton) return
    const popupModeOwnerId = deps.getEditorCtx().selectedComponentId
    deps.mutateDocument((popupModeDocument: any) => {
      const popupModeComponent = deps.findComponent(popupModeDocument, popupModeOwnerId)?.component
      popupModeComponent?.type === 'scene-mode' &&
        (popupModeComponent.properties.popupEnabled = popupModeButton.dataset.scenePopupEnabled === 'true')
    })
  })
  document.getElementById('scene-popup-contents')?.addEventListener('click', () => openScenePopupEditor())
}

/**
 * 天气组件检查器的开关接线：可见性四按钮 + 预报开关。
 *
 * 两者都是「点一下改 weather 组件属性」，与 `attachLineChartInspectorInput` 那类
 * 绑处理器同一层，搬出宿主是为了让 `editor/home/lifecycle/boot.ts` 保持在拆分预算内。
 * 依赖袋由 `boot.ts` 原地提供（DOM 常量、编辑上下文与写库入口都留在宿主）。
 */
export function bindWeatherInspectorToggles(deps: any): void {
  for (const weatherVisibilityElement of deps.visibilityElements)
    weatherVisibilityElement.addEventListener('click', (weatherVisibilityEvent: any) => {
      const weatherVisibilityComponentId = deps.getSelectedComponentId(),
        weatherVisibilityButtonElement = weatherVisibilityEvent.target.closest('button')
      if (!weatherVisibilityComponentId || !weatherVisibilityButtonElement) return
      const weatherVisibilityEntry = [
        ['weatherIconVisible', 'iconVisible'],
        ['weatherTemperatureVisible', 'temperatureVisible'],
        ['weatherConditionVisible', 'conditionVisible'],
        ['weatherHumidityVisible', 'humidityVisible'],
      ].find(
        ([weatherVisibilityDatasetKey]: any) =>
          weatherVisibilityButtonElement.dataset[weatherVisibilityDatasetKey] !== undefined,
      )
      if (!weatherVisibilityEntry) return
      const [weatherVisibilityDatasetKeyName, weatherVisibilityPropertyName] = weatherVisibilityEntry
      deps.mutateDocument((weatherVisibilityDraftDocument: any) => {
        const weatherVisibilityComponent = deps.findComponent(
          weatherVisibilityDraftDocument,
          weatherVisibilityComponentId,
        )?.component
        !weatherVisibilityComponent ||
          weatherVisibilityComponent.type !== 'weather' ||
          ((weatherVisibilityComponent.properties = {
            ...(weatherVisibilityComponent.properties || {}),
            [weatherVisibilityPropertyName]:
              weatherVisibilityButtonElement.dataset[weatherVisibilityDatasetKeyName] === 'on',
          }),
          deps.fitWeatherComponent(weatherVisibilityComponent, weatherVisibilityComponent.properties))
      })
    })
  deps.forecastEnabledElement.addEventListener('click', (weatherForecastEvent: any) => {
    const weatherForecastComponentId = deps.getSelectedComponentId(),
      weatherForecastButtonElement = weatherForecastEvent.target.closest('[data-weather-forecast-enabled]')
    if (!weatherForecastComponentId || !weatherForecastButtonElement) return
    const weatherForecastEnabledValue = weatherForecastButtonElement.dataset.weatherForecastEnabled === 'on'
    deps.mutateDocument((weatherForecastDraftDocument: any) => {
      const weatherForecastComponent = deps.findComponent(
        weatherForecastDraftDocument,
        weatherForecastComponentId,
      )?.component
      weatherForecastComponent?.type === 'weather' &&
        (weatherForecastComponent.properties = {
          ...(weatherForecastComponent.properties || {}),
          forecastEnabled: weatherForecastEnabledValue,
        })
    })
  })
}

/* 编辑器壳层与弹层控制（视口、下拉、实体/颜色选择器、错误提示） */
