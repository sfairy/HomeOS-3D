/**
 * 工作区历史与恢复：撤销栈、脏标记、恢复快照、草稿冲突与保存、HA 连接与实体加载状态。
 */
import { AlignMode } from '../editor'
import { EditorContext } from '../canvas/editor-context'
import { PanelRenderer } from '../../panel-renderer/renderer'
import { applyEditorZoomCss } from '../editor'
import { beginEditorCanvasWelcome } from '../canvas/welcome'
import { clearCoverMotorDirectionValueById } from '../inspectors/home/cover-motor-inspector'
import { clone } from '../editor'
import { computeAlignedPositions } from '../editor'
import { confirmAction } from '../../shared/ui'
import { documentSignature } from '../editor'
import { duplicateComponent } from '../editor'
import { findComponent } from '../component-tree'
import { guardInteraction3dChanges } from '../../bridge/editor'
import { nasProfiles } from '../../bridge/catalog/nas-catalog'
import { patchEditorFacadeState } from '@/studio/engine/facades'
import { reconcileNasDocument } from '../../bridge/catalog/nas-catalog'
import { recordRecoverySaveAttempt } from '../editor'
import { recoveryStorageKey } from '../editor'
import { rememberEditorProject } from '../editor'
import { resolveUnsavedRecovery } from '../editor'
import { restoredEditorProject } from '../editor'
import { roundField } from '../editor'
import { shellNotify } from '@/studio/platform/shell-chrome'
import { validateGo2rtcDocument } from '@/studio/platform/go2rtc-url'

/** 对齐上游 `editor-history.js#rebasePopupEdits`：把本地相对基线的弹窗修改叠加到远端弹窗列表上。 */
export function rebasePopupEdits(base: any[] = [], local: any[] = [], remote: any[] = []): any[] {
  const baseSignature = documentSignature(base)
  if (baseSignature === documentSignature(local)) return clone(remote)
  if (baseSignature === documentSignature(remote)) return clone(local)
  const baseById = new Map(base.map((popup: any) => [popup?.id, popup]))
  const localById = new Map(local.map((popup: any) => [popup?.id, popup]))
  const result = new Map(remote.map((popup: any) => [popup?.id, popup]))
  for (const popupId of new Set([...baseById.keys(), ...localById.keys()])) {
    const localPopup = localById.get(popupId)
    if (documentSignature(localPopup) !== documentSignature(baseById.get(popupId))) {
      if (localPopup) result.set(popupId, localPopup)
      else result.delete(popupId)
    }
  }
  return clone([...result.values()])
}

/** 对齐上游 `$E`：保存/撤销回显后，按远端弹窗修订 rebase 当前文档与撤销栈里的弹窗编辑。 */
export function reconcilePopupHistory(
  deps: WorkspaceHistoryDeps,
  baseDocument: any,
  serverDocument: any,
  localDocument: any = null,
) {
  const basePopups = baseDocument?.customPopups || []
  const serverPopups = serverDocument?.customPopups || []
  if (documentSignature(basePopups) === documentSignature(serverPopups)) return
  if (localDocument) {
    localDocument.customPopups = rebasePopupEdits(basePopups, localDocument.customPopups || [], serverPopups)
  }
  for (const entry of [...deps.historyState.undo, ...deps.historyState.redo]) {
    if (entry?.document) {
      entry.document.customPopups = rebasePopupEdits(basePopups, entry.document.customPopups || [], serverPopups)
    }
  }
}

/** 收集文档里会被清理器回收的私有预览与不可变场景编号。 */
export function collectDraftLeaseReferences(document: any): { scenes: Set<string>; exports: Set<string> } {
  const scenes = new Set<string>()
  const exports = new Set<string>()
  const visit = (node: any) => {
    if (!node || typeof node !== 'object') return
    for (const [key, value] of Object.entries<any>(node)) {
      if (typeof value === 'string') {
        if (key === 'sceneId' && /^[0-9a-f]{32}$/.test(value)) scenes.add(value)
        else if (key.toLowerCase().endsWith('assetid') && value.startsWith('studio3d-preview:')) {
          const token = value.slice('studio3d-preview:'.length).split('/')[0]
          if (token) exports.add(token)
        }
      } else if (value && typeof value === 'object') visit(value)
    }
  }
  visit(document)
  return { scenes, exports }
}

/** 收集撤销/重做恢复的历史条目可能引用到的场景与素材编号。 */
export function collectHistoryLeaseReferences(document: any): { scenes: Set<string>; assets: Set<string> } {
  const scenes = new Set<string>()
  const assets = new Set<string>()
  const visit = (node: any) => {
    if (!node || typeof node !== 'object') return
    for (const [key, value] of Object.entries<any>(node)) {
      if (typeof value === 'string') {
        if (key === 'sceneId' && /^[a-f0-9]{32}$/.test(value)) scenes.add(value)
        else if (key.toLowerCase().endsWith('assetid') && /^(user|studio3d|studio3d-preview):/.test(value))
          assets.add(value)
        else if (key === 'materialThemeId' && value.startsWith('mtheme:')) assets.add(value)
        else if ((key === 'chinese' || key === 'latin') && value.startsWith('font:')) assets.add(value)
      } else if (value && typeof value === 'object') visit(value)
    }
  }
  visit(document)
  return { scenes, assets }
}

async function renewDraftPreviewLease(deps: WorkspaceHistoryDeps, document: any) {
  if (!deps.editorCtx.activeProject) return
  const projectId = deps.editorCtx.activeProject.projectId
  const { scenes, exports } = collectDraftLeaseReferences(document)
  if (!scenes.size && !exports.size) return
  try {
    await deps.requestJson('/projects/' + encodeURIComponent(projectId) + '/draft-preview-lease', {
      method: 'POST',
      body: JSON.stringify({ scenes: [...scenes], exports: [...exports] }),
    })
  } catch {
    // 续期失败不打断保存；真正的引用在下次保存或撤销时仍会被严格校验。
  }
}

export interface WorkspaceHistoryDeps {
  editorCtx: EditorContext
  MAX_HISTORY_ENTRIES: any
  RECOVERY_STORAGE_PREFIX: any
  airConditionerAirflowOffsetXElement: any
  airConditionerAirflowOffsetYElement: any
  airConditionerAirflowRotationElement: any
  airConditionerAirflowScaleElement: any
  airConditionerBaselineByComponentId: any
  applyTransformToInspector: any
  clearComponentSelection: any
  collectChangedComponents: any
  collectPageComponentBounds: (...args: any[]) => any[]
  coverMotorButtonElement: any
  currentPage: any
  dashboardPreviewElement: any
  discardRecoverySnapshot: (...args: any[]) => any
  editorCanvasElement: any
  ensureEditorRenderer: (...args: any[]) => any
  ensureEntitiesLoaded: any
  entryStateRecord: any
  handleOperationError: any
  historyEntries: (...args: any[]) => any
  historyEntry: any
  historySeriesCacheById: any
  historyState: any
  iconButtonBaselineByComponentId: any
  iconButtonEffectBaselineByComponentId: any
  interaction3dEntryActive: (...args: any[]) => any
  lineChartBaselineByComponentId: any
  loadHaConnection: (...args: any[]) => any
  loadNavigationIconOptions: any
  mutateDocument: any
  navigationButtonSavedSettingsByComponentId: any
  navigationLabelTextInputElement: any
  onImageAssetUploadButtonClick: any
  pageSelectElement: any
  panelFrameBaselineByComponentId: any
  popupActionsButtonElement: any
  popupListElement: any
  popupSelectElement: any
  projectSelectElement: any
  projectSummary: (...args: any[]) => any
  readRecoverySnapshot: (...args: any[]) => any
  recoverDraftConflict: (...args: any[]) => any
  recoveryDialogElement: any
  recoveryMessageTitleElement: any
  recoveryMessageDetailElement: any
  recoveryDownloadElement: any
  recoveryRestoreElement: any
  recoveryWriter: any
  /** 本会话的「保存尝试」记录（revision + 文档指纹），随恢复快照一起落盘。 */
  recoverySaveAttempts: any[]
  setRecoverySaveAttempts: (saveAttempts: any[]) => void
  redoElement: any
  refreshDirtyState: (...args: any[]) => any
  removedComponent: any
  renderComponentLists: any
  renderCustomPopupEditor: any
  renderEditorWorkspace: (...args: any[]) => any
  renderPageSelect: any
  renderWorkspaceResolution: any
  requestJson: any
  /** 失效配置检查（`binding-repair`）；缺省时跳过检查。 */
  bindingRepair?: any
  resizeWorkspaceCanvas: any
  retainExistingSelection: any
  renderDashboardPreview: any
  syncPopupEntityInputs: any
  resetHistoryState: any
  renderCustomPopupSelector: any
  syncWorkspaceEmptyState: any
  destroyDashboardPreviewRenderer: any
  renderLightStatisticsEntityList: any
  runtimeStateCacheById: any
  saveButtonElement: any
  saveDraft: (...args: any[]) => any
  scheduleRecoverySnapshot: (...args: any[]) => any
  setPageControlsEnabled: any
  syncHistoryButtons: (...args: any[]) => any
  undoElement: any
  virtualEntityStateCacheById: any
  writeError: (...args: any[]) => any
}

export function collectPageComponentBounds(deps: WorkspaceHistoryDeps): Array<{
  id: string
  x: number
  y: number
  width: number
  height: number
}> {
  const page = deps.currentPage()
  return (page?.components || [])
    .map((componentEntry: any) => ({
      id: componentEntry.id,
      x: Number(componentEntry.position?.x || 0),
      y: Number(componentEntry.position?.y || 0),
      width: Number(componentEntry.position?.width || 100),
      height: Number(componentEntry.position?.height || 100),
    }))
    .filter((bounds: any) => bounds.id)
}

export function alignSelectedComponents(deps: WorkspaceHistoryDeps, mode: AlignMode) {
  const selectedBounds = deps
    .collectPageComponentBounds()
    .filter((bounds) => deps.editorCtx.selectedComponentIdsSet.has(bounds.id))
  const nextPositions = computeAlignedPositions(selectedBounds, mode)
  if (!nextPositions.length) return
  deps.mutateDocument((alignDocument: any) => {
    for (const position of nextPositions) {
      const component = findComponent(alignDocument, position.id)?.component
      if (!component) continue
      component.position = {
        ...(component.position || {}),
        x: position.x,
        y: position.y,
      }
    }
  })
}

export function ensureEditorRenderer(deps: WorkspaceHistoryDeps) {
  return (
    deps.editorCtx.editorRenderer ||
    ((deps.editorCtx.editorRenderer = new PanelRenderer(deps.editorCanvasElement, {
      editable: true,
      editorWorkspace: true,
      getSavedComponent: (componentId: any) =>
        findComponent(deps.editorCtx.baselineDocument, componentId)?.component ?? null,
      historySeriesCache: deps.historySeriesCacheById,
      runtimeStateCache: deps.runtimeStateCacheById,
      virtualEntityStateCache: deps.virtualEntityStateCacheById,
      onSelectionChange(nextIds: string[], primaryId: string | null) {
        deps.editorCtx.selectedComponentIdsSet = new Set(nextIds || [])
        deps.editorCtx.selectedComponentId = primaryId || null
        deps.editorCtx.selectionAnchorComponentId = deps.editorCtx.selectedComponentId
        deps.renderComponentLists()
        deps.coverMotorButtonElement()
        deps.syncHistoryButtons()
      },
      onComponentTransform(transformedComponentId: any, componentTransform: any) {
        ;(deps.editorCtx.selectedComponentId = transformedComponentId),
          (deps.editorCtx.selectedComponentIdsSet = new Set([transformedComponentId])),
          deps.mutateDocument((transformDocument: any) => {
            const draftComponent = findComponent(transformDocument, transformedComponentId)?.component
            if (!draftComponent) return
            const widthEntry = deps.entryStateRecord(draftComponent, 'width'),
              heightEntry = deps.entryStateRecord(draftComponent, 'height'),
              scaleEntry = deps.entryStateRecord(draftComponent, 'scale'),
              rotationEntry = deps.entryStateRecord(draftComponent, 'rotation'),
              {
                scale: nextScale,
                airflowOffsetX: nextAirflowOffsetX,
                airflowOffsetY: nextAirflowOffsetY,
                ...positionPatch
              } = componentTransform
            ;(draftComponent.position = {
              ...(draftComponent.position || {}),
              ...positionPatch,
            }),
              Number.isFinite(nextScale) &&
                (draftComponent.style = {
                  ...(draftComponent.style || {}),
                  scale: nextScale,
                }),
              draftComponent.type === 'air-conditioner' &&
                (Number.isFinite(nextAirflowOffsetX) || Number.isFinite(nextAirflowOffsetY)) &&
                (draftComponent.properties = {
                  ...(draftComponent.properties || {}),
                  ...(Number.isFinite(nextAirflowOffsetX)
                    ? {
                        airflowOffsetX: nextAirflowOffsetX,
                      }
                    : {}),
                  ...(Number.isFinite(nextAirflowOffsetY)
                    ? {
                        airflowOffsetY: nextAirflowOffsetY,
                      }
                    : {}),
                }),
              deps.navigationLabelTextInputElement(draftComponent) &&
                Number.isFinite(componentTransform.width) &&
                deps.onImageAssetUploadButtonClick(
                  transformedComponentId,
                  'width',
                  widthEntry,
                  deps.entryStateRecord(draftComponent, 'width'),
                ),
              deps.navigationLabelTextInputElement(draftComponent) &&
                Number.isFinite(componentTransform.height) &&
                deps.onImageAssetUploadButtonClick(
                  transformedComponentId,
                  'height',
                  heightEntry,
                  deps.entryStateRecord(draftComponent, 'height'),
                ),
              deps.navigationLabelTextInputElement(draftComponent) &&
                Number.isFinite(componentTransform.scale) &&
                deps.onImageAssetUploadButtonClick(
                  transformedComponentId,
                  'scale',
                  scaleEntry,
                  deps.entryStateRecord(draftComponent, 'scale'),
                ),
              deps.navigationLabelTextInputElement(draftComponent) &&
                Number.isFinite(componentTransform.rotation) &&
                deps.onImageAssetUploadButtonClick(
                  transformedComponentId,
                  'rotation',
                  rotationEntry,
                  deps.entryStateRecord(draftComponent, 'rotation'),
                )
          })
      },
      onComponentsTransform(leadComponentId: any, transformDraftDocument: any) {
        ;(deps.editorCtx.selectedComponentId = transformDraftDocument),
          deps.mutateDocument((transformEntry: any) => {
            for (const vector of leadComponentId) {
              const entryComponent = findComponent(transformEntry, vector.componentId)?.component
              entryComponent &&
                ((entryComponent.position = {
                  ...(entryComponent.position || {}),
                  ...(Number.isFinite(vector.x)
                    ? {
                        x: vector.x,
                      }
                    : {}),
                  ...(Number.isFinite(vector.y)
                    ? {
                        y: vector.y,
                      }
                    : {}),
                  ...(Number.isFinite(vector.rotation)
                    ? {
                        rotation: vector.rotation,
                      }
                    : {}),
                }),
                Number.isFinite(vector.scale) &&
                  (entryComponent.style = {
                    ...(entryComponent.style || {}),
                    scale: vector.scale,
                  }))
            }
          })
      },
      onComponentDuplicate(sourceComponentIdState: any, sourceComponentId: any) {
        ;(deps.editorCtx.selectedComponentId = sourceComponentId.id),
          (deps.editorCtx.selectedComponentIdsSet = new Set([sourceComponentId.id])),
          (deps.editorCtx.selectionAnchorComponentId = sourceComponentId.id),
          deps.mutateDocument((copiedComponent: any) => {
            duplicateComponent(copiedComponent, sourceComponentIdState, sourceComponentId, false)
          })
      },
      onComponentsDuplicate(duplicateDraftDocument: any, _copiedComponentEntries: any, draggedCopyId: any) {
        const copiedComponentIds = duplicateDraftDocument.map(
          (copiedComponentEntry: any) => copiedComponentEntry.copiedComponent.id,
        )
        ;(deps.editorCtx.selectedComponentId = draggedCopyId || copiedComponentIds[0] || null),
          (deps.editorCtx.selectedComponentIdsSet = new Set(copiedComponentIds)),
          (deps.editorCtx.selectionAnchorComponentId = deps.editorCtx.selectedComponentId),
          deps.mutateDocument((duplicateApplyDocument: any) => {
            for (const duplicateEntry of duplicateDraftDocument)
              duplicateComponent(
                duplicateApplyDocument,
                duplicateEntry.sourceComponentId,
                duplicateEntry.copiedComponent,
                false,
              )
          })
      },
      onComponentTransformPreview(previewedComponentId: any, previewedTransformPatch: any) {
        deps.applyTransformToInspector(previewedComponentId, previewedTransformPatch)
      },
      onComponentProperties(propertyComponentId: any, propertyPatch: any) {
        deps.mutateDocument((propertyDraftDocument: any) => {
          const propertyComponent = findComponent(propertyDraftDocument, propertyComponentId)?.component
          !propertyComponent ||
            !['air-conditioner', 'presence-sensor'].includes(propertyComponent.type) ||
            (propertyComponent.type === 'presence-sensor' &&
              propertyComponent.properties?.sensorKind !== 'door-window') ||
            (propertyComponent.properties = {
              ...(propertyComponent.properties || {}),
              ...propertyPatch,
            })
        })
      },
      onComponentPropertiesPreview(previewPropertyComponentId: any, previewPropertyPatch: any) {
        previewPropertyComponentId === deps.editorCtx.selectedComponentId &&
          (Number.isFinite(previewPropertyPatch.airflowScale) &&
            (deps.airConditionerAirflowScaleElement.value = roundField(previewPropertyPatch.airflowScale * 100)),
          Number.isFinite(previewPropertyPatch.airflowRotation) &&
            (deps.airConditionerAirflowRotationElement.value = roundField(previewPropertyPatch.airflowRotation)),
          Number.isFinite(previewPropertyPatch.airflowOffsetX) &&
            (deps.airConditionerAirflowOffsetXElement.value = roundField(previewPropertyPatch.airflowOffsetX)),
          Number.isFinite(previewPropertyPatch.airflowOffsetY) &&
            (deps.airConditionerAirflowOffsetYElement.value = roundField(previewPropertyPatch.airflowOffsetY)))
      },
      onComponentsTransformPreview(previewTransformList: any, previewLeadComponentId: any) {
        deps.editorCtx.selectedComponentId = previewLeadComponentId
        const matchedTransformPreview = previewTransformList.find(
          (candidateTransformEntry: any) => candidateTransformEntry.componentId === previewLeadComponentId,
        )
        matchedTransformPreview && deps.applyTransformToInspector(previewLeadComponentId, matchedTransformPreview)
      },
      onError: deps.handleOperationError,
      onRuntimeStateChange() {
        // 情景弹窗编辑器开着时，把新状态推给它的弹窗预览，否则阶段预览里的
        // 「已开启 / 已关闭 / 不可用」会一直停在打开那一刻。
        ;(deps as any).scenePopupEditor?.syncStates?.()
        const runtimeSelectedComponent = deps.removedComponent()
        runtimeSelectedComponent?.type === 'light-statistics' &&
          deps.renderLightStatisticsEntityList(runtimeSelectedComponent)
      },
      onPageChange(pageSelection: any) {
        ;(deps.pageSelectElement.value = pageSelection.path),
          deps.loadNavigationIconOptions(deps.pageSelectElement),
          deps.retainExistingSelection(deps.editorCtx.activeProject?.document, pageSelection.path),
          deps.editorCtx.editorRenderer?.setSelectedComponents(
            [...deps.editorCtx.selectedComponentIdsSet],
            deps.editorCtx.selectedComponentId,
          ),
          deps.renderComponentLists(),
          deps.coverMotorButtonElement()
      },
    })),
    deps.editorCtx.editorRenderer.setEntityCatalog(
      deps.editorCtx.entities,
      deps.editorCtx.entityResourcesByDeviceId,
      deps.editorCtx.devices,
    ),
    deps.editorCtx.editorRenderer)
  )
}

export function renderEditorWorkspace(deps: WorkspaceHistoryDeps, activePagePath: any = null) {
  deps.renderWorkspaceResolution(),
    deps.renderCustomPopupSelector(deps.editorCtx.activeProject.document, deps.editorCtx.selectedPopupId)
  const renderedPage = deps.renderPageSelect(deps.editorCtx.activeProject.document, activePagePath)
  if ((deps.setPageControlsEnabled(renderedPage), deps.resizeWorkspaceCanvas(), !renderedPage)) {
    deps.clearComponentSelection(),
      deps.editorCtx.editorRenderer?.destroy(),
      (deps.editorCtx.editorRenderer = null),
      (deps.editorCanvasElement.innerHTML = '<div class="canvas-message"><strong>请从左侧新建页面。</strong></div>'),
      deps.renderComponentLists(),
      deps.coverMotorButtonElement(),
      deps.renderDashboardPreview(activePagePath),
      deps.editorCtx.editorMode === 'popup' && deps.renderCustomPopupEditor()
    return
  }
  deps.retainExistingSelection(deps.editorCtx.activeProject.document, deps.pageSelectElement.value),
    deps.editorCtx.editorMode === 'edit'
      ? (deps.ensureEditorRenderer().setDocument(deps.editorCtx.activeProject.document, deps.pageSelectElement.value),
        deps.editorCtx.editorRenderer.setActiveGroup(deps.editorCtx.activeGroupId),
        deps.editorCtx.editorRenderer.setSelectedComponents(
          [...deps.editorCtx.selectedComponentIdsSet],
          deps.editorCtx.selectedComponentId,
        ))
      : (deps.editorCtx.editorRenderer?.destroy(), (deps.editorCtx.editorRenderer = null)),
    deps.renderComponentLists(),
    deps.coverMotorButtonElement(),
    deps.editorCtx.editorMode === 'dashboard'
      ? deps.renderDashboardPreview(deps.pageSelectElement.value)
      : deps.editorCtx.editorMode === 'popup'
        ? deps.renderCustomPopupEditor()
        : deps.destroyDashboardPreviewRenderer()
}

export function syncHistoryButtons(deps: WorkspaceHistoryDeps) {
  ;(deps.undoElement.disabled =
    deps.editorCtx.isSaving ||
    deps.historyState.busy ||
    !deps.historyState.undo.length ||
    !deps.editorCtx.activeProject),
    (deps.redoElement.disabled =
      deps.editorCtx.isSaving ||
      deps.historyState.busy ||
      !deps.historyState.redo.length ||
      !deps.editorCtx.activeProject)
  patchEditorFacadeState({
    dirty: deps.editorCtx.hasUnsavedChanges,
    saveState: deps.editorCtx.isSaving ? 'saving' : deps.editorCtx.hasUnsavedChanges ? 'dirty' : 'idle',
    projectId: deps.editorCtx.activeProject?.projectId || null,
    projectName: deps.editorCtx.activeProject?.name || deps.editorCtx.activeProject?.title || '',
    pagePath: deps.pageSelectElement?.value || null,
    canvasZoom: deps.editorCtx.editorCanvasZoom,
    history: {
      canUndo: !deps.undoElement.disabled,
      canRedo: !deps.redoElement.disabled,
      undoDepth: deps.historyState.undo.length,
      redoDepth: deps.historyState.redo.length,
    },
    selection: {
      ids: [...deps.editorCtx.selectedComponentIdsSet],
      primaryId: deps.editorCtx.selectedComponentId || null,
    },
  })
}

export function applyEditorCanvasZoom(deps: WorkspaceHistoryDeps, nextZoom: number) {
  deps.editorCtx.editorCanvasZoom = applyEditorZoomCss(nextZoom, [
    deps.editorCanvasElement,
    deps.dashboardPreviewElement,
  ])
  patchEditorFacadeState({ canvasZoom: deps.editorCtx.editorCanvasZoom })
  deps.resizeWorkspaceCanvas()
}

export function selectAllPageComponents(deps: WorkspaceHistoryDeps) {
  const page = deps.currentPage()
  const ids = (page?.components || []).map((componentEntry: any) => componentEntry.id).filter(Boolean)
  if (!ids.length) return
  deps.editorCtx.selectedComponentIdsSet = new Set(ids)
  deps.editorCtx.selectedComponentId = ids[0]
  deps.editorCtx.selectionAnchorComponentId = deps.editorCtx.selectedComponentId
  deps.coverMotorButtonElement()
  deps.syncHistoryButtons()
}

export function discardRecoverySnapshot(
  deps: WorkspaceHistoryDeps,
  recoveryProjectId = deps.editorCtx.activeProject?.projectId,
) {
  if (recoveryProjectId) {
    deps.recoveryWriter.cancel(recoveryProjectId)
    try {
      sessionStorage.removeItem(recoveryStorageKey(deps.RECOVERY_STORAGE_PREFIX, recoveryProjectId))
    } catch {
      /* 存储写入是 best-effort：隐私模式 / 配额 / 序列化失败都不应影响本次渲染 */
    }
  }
}

export function readRecoverySnapshot(deps: WorkspaceHistoryDeps, snapshotProjectId: any) {
  try {
    const item = sessionStorage.getItem(recoveryStorageKey(deps.RECOVERY_STORAGE_PREFIX, snapshotProjectId))
    if (!item) return null
    const parsedRecoverySnapshot = JSON.parse(item)
    return !parsedRecoverySnapshot?.document || parsedRecoverySnapshot.projectId !== snapshotProjectId
      ? null
      : parsedRecoverySnapshot
  } catch {
    return null
  }
}

/**
 * 恢复快照里保留的历史条数。
 *
 * 完整历史是最多 50+50 **整份文档**：44KB 的仪表盘实测序列化 2.19MB / 4.5ms，
 * 150KB 就冲到 7–10MB 并触发配额失败（代码里原本就有降级分支，说明这是预期内的）。
 * 恢复快照的用途是「刷新后能接着改」，只需要最近几步，取最近 5 条即可把体积降一个数量级。
 */
const RECOVERY_HISTORY_KEEP = 5

export function scheduleRecoverySnapshot(deps: WorkspaceHistoryDeps) {
  if (!deps.editorCtx.activeProject || !deps.editorCtx.hasUnsavedChanges) return
  const recoveryFailureNotifiedProjectId = {
    projectId: deps.editorCtx.activeProject.projectId,
    revision: deps.editorCtx.activeProject.revision,
    globalPopupRevision: deps.editorCtx.activeProject.globalPopupRevision,
    // 保存尝试必须一起落盘：刷新后靠它区分「这份快照其实已经保存过」与真冲突。
    saveAttempts: deps.recoverySaveAttempts.map((saveAttempt: any) => ({ ...saveAttempt })),
    document: deps.editorCtx.activeProject.document,
    selectedPath: deps.pageSelectElement.value,
    selectedComponentId: deps.editorCtx.selectedComponentId,
    selectedComponentIds: [...deps.editorCtx.selectedComponentIdsSet],
    undo: deps.historyState.undo.slice(-RECOVERY_HISTORY_KEEP),
    redo: deps.historyState.redo.slice(-RECOVERY_HISTORY_KEEP),
    savedAt: new Date().toISOString(),
  }
  deps.recoveryWriter.schedule(recoveryFailureNotifiedProjectId)
}

export function persistRecoverySnapshot(deps: WorkspaceHistoryDeps, recoveryState: any): boolean {
  const storageKey = recoveryStorageKey(deps.RECOVERY_STORAGE_PREFIX, recoveryState.projectId)
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(recoveryState))
    return true
  } catch {
    try {
      sessionStorage.setItem(
        storageKey,
        JSON.stringify({
          projectId: recoveryState.projectId,
          revision: recoveryState.revision,
          globalPopupRevision: recoveryState.globalPopupRevision,
          saveAttempts: recoveryState.saveAttempts,
          document: recoveryState.document,
          selectedPath: recoveryState.selectedPath,
          selectedComponentId: recoveryState.selectedComponentId,
          selectedComponentIds: recoveryState.selectedComponentIds,
          undo: [] as any[],
          redo: [] as any[],
          savedAt: recoveryState.savedAt,
        }),
      )
      // 降级版丢掉了 undo/redo，但文档本身还在，仍算「能恢复」。
      return true
    } catch {
      // 两次都失败（隐私模式 / 配额 / 序列化）：**必须让调用方知道**，
      // 它负责提示用户立即手动保存。
      return false
    }
  }
}

export function writeError(
  deps: WorkspaceHistoryDeps,
  { preserveRecovery: notifyRecoveryWriteFailure = false, signature: signatureOverride = null }: any = {},
) {
  ;(deps.editorCtx.hasUnsavedChanges =
    !!deps.editorCtx.activeProject &&
    (signatureOverride ?? documentSignature(deps.editorCtx.activeProject.document)) !==
      deps.editorCtx.savedDocumentSignature),
    (deps.saveButtonElement.disabled =
      !deps.editorCtx.activeProject || !deps.editorCtx.hasUnsavedChanges || deps.editorCtx.isSaving),
    deps.editorCtx.hasUnsavedChanges
      ? deps.scheduleRecoverySnapshot()
      : notifyRecoveryWriteFailure || deps.discardRecoverySnapshot()
}

export function resetHistoryState(deps: WorkspaceHistoryDeps) {
  ;(deps.historyState.undo = []),
    (deps.historyState.redo = []),
    (deps.historyState.busy = false),
    deps.syncHistoryButtons()
}

export function refreshDirtyState(deps: WorkspaceHistoryDeps, keepRecovery: any, signatureOverride: any) {
  for (
    keepRecovery.push(signatureOverride);
    keepRecovery.filter((resetHistoryState: any) => resetHistoryState.kind !== 'save').length >
    deps.MAX_HISTORY_ENTRIES;
  ) {
    const pushHistoryEntryState = keepRecovery.findIndex((pushHistoryEntry: any) => pushHistoryEntry.kind !== 'save')
    if (pushHistoryEntryState < 0) break
    keepRecovery.splice(pushHistoryEntryState, 1)
  }
  keepRecovery.length > deps.MAX_HISTORY_ENTRIES * 2 &&
    keepRecovery.splice(0, keepRecovery.length - deps.MAX_HISTORY_ENTRIES * 2)
}

export function historyEntries(deps: WorkspaceHistoryDeps) {
  return {
    kind: 'edit',
    // 条目必须带归属项目：否则 A→B 切项目后按 Ctrl-Z 会把 A 的文档写进 B。
    projectId: deps.editorCtx.activeProject?.projectId ?? null,
    document: clone(deps.editorCtx.activeProject.document),
    selectedPath: deps.pageSelectElement.value,
    selectedComponentId: deps.editorCtx.selectedComponentId,
    selectedComponentIds: [...deps.editorCtx.selectedComponentIdsSet],
  }
}

export async function historyEntry(deps: WorkspaceHistoryDeps, prunedEntry: any, pruneCandidate: any = null) {
  const createEditHistoryEntryState = ++deps.editorCtx.activeProjectState
  deps.recoveryWriter.flush()
  let createEditHistoryEntry
  try {
    if (
      ((createEditHistoryEntry = await deps.requestJson('/projects/' + prunedEntry + '/draft')),
      createEditHistoryEntryState !== deps.editorCtx.activeProjectState)
    )
      return
  } catch (openProjectDraft: any) {
    if (createEditHistoryEntryState !== deps.editorCtx.activeProjectState) return
    throw openProjectDraft
  }
  deps.recoveryWriter.flush(),
    (deps.editorCtx.activeProject = createEditHistoryEntry),
    (deps.editorCtx.componentScopeState += 1),
    window.HomeOSLog?.setContext!({
      projectId: prunedEntry,
    })!,
    deps.navigationButtonSavedSettingsByComponentId.clear(),
    clearCoverMotorDirectionValueById(),
    deps.panelFrameBaselineByComponentId.clear(),
    deps.lineChartBaselineByComponentId.clear(),
    deps.iconButtonEffectBaselineByComponentId.clear(),
    deps.iconButtonBaselineByComponentId.clear(),
    deps.airConditionerBaselineByComponentId.clear()
  const mappedItemByIdByKey = new Map(
    nasProfiles(deps.editorCtx.entities, deps.editorCtx.devices).map((requestedProjectId) => [
      requestedProjectId.deviceId,
      requestedProjectId,
    ]),
  )
  reconcileNasDocument(deps.editorCtx.activeProject.document, mappedItemByIdByKey),
    (deps.editorCtx.baselineDocument = clone(deps.editorCtx.activeProject.document)),
    (deps.editorCtx.savedDocumentSignature = documentSignature(deps.editorCtx.activeProject.document)),
    // 加载项目时清空本机会话的保存尝试；只有点「恢复修改」才从快照接回来。
    deps.setRecoverySaveAttempts([]),
    (deps.editorCtx.recoverySnapshot = deps.readRecoverySnapshot(prunedEntry)),
    deps.editorCtx.recoverySnapshot &&
      reconcileNasDocument(deps.editorCtx.recoverySnapshot.document, mappedItemByIdByKey),
    (() => {
      // 四态：discard（无价值）/ restore（可直接恢复）/ restored（已保存但快照没清）/
      // conflict（服务器已被别处改过，只能下载副本或丢弃）。
      const recoveryResolution = deps.editorCtx.recoverySnapshot
        ? resolveUnsavedRecovery(deps.editorCtx.recoverySnapshot, deps.editorCtx.activeProject)
        : { status: 'discard' as const, recovery: null }
      ;(deps.editorCtx.recoverySnapshot = recoveryResolution.recovery),
        (deps.editorCtx.recoveryConflict = recoveryResolution.status === 'conflict'),
        deps.editorCtx.recoverySnapshot || deps.discardRecoverySnapshot(prunedEntry)
    })(),
    deps.clearComponentSelection(),
    deps.resetHistoryState(),
    deps.writeError({
      preserveRecovery: !!deps.editorCtx.recoverySnapshot,
    }),
    deps.syncWorkspaceEmptyState(true),
    (deps.projectSelectElement.value = prunedEntry),
    deps.loadNavigationIconOptions(deps.projectSelectElement),
    deps.renderEditorWorkspace(pruneCandidate),
    rememberEditorProject(prunedEntry),
    // 换项目必须换历史：条目里的 document 属于上一个项目，留着就是跨项目撤销。
    // 同项目重载（如「加载远端」丢弃本地修改）也一并清空 —— 那份历史指向的是被丢弃的版本。
    resetHistoryState(deps),
    deps.editorCtx.recoverySnapshot &&
      !deps.editorCtx.isAreEntitiesLoaded &&
      (await deps.ensureEntitiesLoaded().catch(() => {})),
    createEditHistoryEntryState === deps.editorCtx.activeProjectState &&
      deps.editorCtx.recoverySnapshot &&
      deps.editorCtx.activeProject?.projectId === prunedEntry &&
      !deps.recoveryDialogElement.open &&
      ((deps.recoveryRestoreElement.hidden = deps.editorCtx.recoveryConflict),
      (deps.recoveryDownloadElement.hidden = !deps.editorCtx.recoveryConflict),
      (deps.recoveryMessageTitleElement.textContent = deps.editorCtx.recoveryConflict
        ? '已保存的内容有更新，本机修改仍已保留'
        : '检测到刷新前的编辑内容'),
      (deps.recoveryMessageDetailElement.textContent = deps.editorCtx.recoveryConflict
        ? '仪表盘或共享弹窗已有其他更新，无法安全地直接恢复。请先下载未保存副本以便核对；丢弃修改后将使用当前已保存的内容。'
        : '这些修改尚未保存到仪表盘。可以继续编辑，或丢弃并使用上次已保存的内容。'),
      deps.recoveryDialogElement.showModal())
}

export async function initialPagePath(deps: WorkspaceHistoryDeps, loadProjects: unknown = null) {
  // 欢迎叠层：载入期间铺在画布上，收尾时若还有「已挂载但未呈现」的 3D 宿主，
  // `finish` 会等画面就绪再淡出（含可见 3D 户型的仪表盘不再先白屏再跳一下）。
  const finishWelcome = beginEditorCanvasWelcome()
  try {
    await initialPagePathInner(deps, loadProjects)
  } finally {
    finishWelcome(deps.editorCanvasElement ?? null)
  }
}

async function initialPagePathInner(deps: WorkspaceHistoryDeps, loadProjects: unknown = null) {
  if (
    ((deps.editorCtx.projects = (await deps.requestJson('/projects')).items || []),
    deps.projectSelectElement.replaceChildren(),
    !deps.editorCtx.projects.length)
  ) {
    ;(deps.editorCtx.activeProjectState += 1),
      (deps.editorCtx.componentScopeState += 1),
      deps.editorCtx.editorRenderer?.destroy(),
      (deps.editorCtx.editorRenderer = null),
      deps.destroyDashboardPreviewRenderer(),
      (deps.editorCtx.activeProject = null),
      deps.navigationButtonSavedSettingsByComponentId.clear(),
      clearCoverMotorDirectionValueById(),
      deps.panelFrameBaselineByComponentId.clear(),
      deps.lineChartBaselineByComponentId.clear(),
      deps.iconButtonEffectBaselineByComponentId.clear(),
      deps.iconButtonBaselineByComponentId.clear(),
      deps.airConditionerBaselineByComponentId.clear(),
      deps.clearComponentSelection(),
      (deps.editorCtx.baselineDocument = null),
      (deps.editorCtx.savedDocumentSignature = ''),
      (deps.editorCtx.recoverySnapshot = null),
      deps.resetHistoryState(),
      deps.writeError(),
      deps.syncWorkspaceEmptyState(false),
      deps.setPageControlsEnabled(false),
      deps.projectSelectElement.append(new Option('暂无仪表盘', '')),
      deps.pageSelectElement.replaceChildren(new Option('暂无页面', '')),
      deps.popupSelectElement.replaceChildren(new Option('暂无组合弹窗', '')),
      (deps.popupListElement.innerHTML = '<div class="popup-list-empty">还没有组合弹窗</div>'),
      (deps.projectSelectElement.disabled = true),
      (deps.pageSelectElement.disabled = true),
      (deps.popupSelectElement.disabled = true),
      (deps.popupActionsButtonElement.disabled = true),
      deps.loadNavigationIconOptions(deps.projectSelectElement),
      deps.loadNavigationIconOptions(deps.pageSelectElement),
      deps.loadNavigationIconOptions(deps.popupSelectElement),
      deps.renderComponentLists(),
      deps.renderDashboardPreview()
    return
  }
  for (const preferredProjectId of deps.editorCtx.projects)
    deps.projectSelectElement.append(new Option(preferredProjectId.name, preferredProjectId.id))
  ;(deps.projectSelectElement.disabled = false), deps.loadNavigationIconOptions(deps.projectSelectElement)
  const projectSummaryState = restoredEditorProject(deps.editorCtx.projects, loadProjects)
  await deps.historyEntry(projectSummaryState)
}

export async function projectSummary(
  deps: WorkspaceHistoryDeps,
  applyDocumentChange: any,
  updatedDocument = deps.pageSelectElement.value,
  { recordHistory = true, expectedSignature = null }: any = {},
) {
  // 旧解构把 boolean 命名成「目标页路径」、签名命名成「是否记历史」：调用方传 `{ expectedSignature: "…" }` 时被当成布尔用，单调校验失效。
  if (!deps.editorCtx.activeProject) throw new Error('请先选择仪表盘。')
  const projectId = deps.editorCtx.activeProject.projectId,
    componentScopeBeforeAutosave = deps.editorCtx.componentScopeState,
    startDocument = deps.editorCtx.activeProject.document,
    currentDocument = expectedSignature ?? documentSignature(startDocument),
    updatedSignature = () => {
      if (documentSignature(deps.editorCtx.activeProject.document) !== currentDocument)
        throw new Error('等待期间产生了新编辑，已保留最新内容，请重试刚才的操作。')
    }
  updatedSignature()
  const editHistoryEntry = documentSignature(applyDocumentChange)
  if (currentDocument === editHistoryEntry) return deps.editorCtx.activeProject
  try {
    await guardInteraction3dChanges(startDocument, applyDocumentChange)
  } catch (caughtErrorValue: any) {
    if (
      deps.editorCtx.componentScopeState !== componentScopeBeforeAutosave ||
      deps.editorCtx.activeProject?.projectId !== projectId
    )
      return null
    throw caughtErrorValue
  }
  if (
    deps.editorCtx.componentScopeState !== componentScopeBeforeAutosave ||
    deps.editorCtx.activeProject?.projectId !== projectId
  )
    return null
  updatedSignature()
  const changedComponents = deps.collectChangedComponents(startDocument, applyDocumentChange, updatedDocument),
    historySnapshot = deps.historyEntries()
  ;(deps.editorCtx.activeProject = {
    ...deps.editorCtx.activeProject,
    document: clone(applyDocumentChange),
  }),
    recordHistory && (deps.refreshDirtyState(deps.historyState.undo, historySnapshot), (deps.historyState.redo = []))
  const matchingProject = deps.editorCtx.projects.find(
    (candidateProject: any) => candidateProject.id === deps.editorCtx.activeProject.projectId,
  )
  matchingProject && (matchingProject.name = deps.editorCtx.activeProject.document.name)
  const selectedProjectOption = deps.projectSelectElement.selectedOptions[0]
  return (
    selectedProjectOption && (selectedProjectOption.textContent = deps.editorCtx.activeProject.document.name),
    deps.loadNavigationIconOptions(deps.projectSelectElement),
    changedComponents &&
    deps.editorCtx.editorRenderer?.applyEditorComponentUpdates(
      deps.editorCtx.activeProject.document,
      updatedDocument,
      changedComponents,
    )
      ? (deps.renderComponentLists(), deps.coverMotorButtonElement())
      : deps.interaction3dEntryActive() || deps.renderEditorWorkspace(updatedDocument),
    deps.writeError({
      signature: editHistoryEntry,
    }),
    deps.syncHistoryButtons(),
    deps.editorCtx.activeProject
  )
}

export async function recoverDraftConflict(
  deps: WorkspaceHistoryDeps,
  draftProjectId: any,
  kind: 'project' | 'popup' = 'project',
) {
  let latestDraft
  try {
    latestDraft = await deps.requestJson('/projects/' + draftProjectId + '/draft')
  } catch (refreshLatestError: any) {
    deps.handleOperationError(refreshLatestError)
    return
  }
  if (!deps.editorCtx.activeProject || deps.editorCtx.activeProject.projectId !== draftProjectId) return
  const popupConflict = kind === 'popup'
  const useRemote = await confirmAction({
    kicker: 'REVISION CONFLICT',
    title: popupConflict ? '全局组合弹窗已在其它仪表盘更新' : '草稿已在其它页面被更新',
    message: popupConflict
      ? '其它仪表盘修改了共享的组合弹窗，当前会话拿着的弹窗版本号已无法直接保存。'
      : '服务器上的这份草稿比你打开的更新，当前版本号已无法直接保存。',
    detail: popupConflict
      ? '「加载远端」丢弃本页未保存的修改并采用最新弹窗；「保留本地并重试」保留当前编辑，但会用本页的组合弹窗覆盖对方的修改。'
      : '「加载远端」丢弃本页未保存的修改；「保留本地并重试」保留当前编辑，改用最新版本号重新保存。',
    confirmLabel: '加载远端',
    cancelLabel: '保留本地并重试',
    tone: 'warning',
  })
  if (!deps.editorCtx.activeProject || deps.editorCtx.activeProject.projectId !== draftProjectId) return
  if (useRemote) {
    // 用户已经明确选择丢弃本地修改：先清掉 sessionStorage 的恢复快照，
    // 否则 `historyEntry` 读回来的还是同一份旧快照，会再弹一次「检测到刷新前的编辑内容」。
    deps.discardRecoverySnapshot(draftProjectId)
    await deps.historyEntry(draftProjectId)
    return
  }

  deps.editorCtx.activeProject = {
    ...deps.editorCtx.activeProject,
    revision: latestDraft.revision,
    globalPopupRevision: latestDraft.globalPopupRevision,
  }
  ;(deps.editorCtx.isSaving = false), deps.writeError(), deps.syncHistoryButtons()
  await deps.saveDraft()
}

export async function saveDraft(deps: WorkspaceHistoryDeps) {
  if (
    !deps.editorCtx.activeProject ||
    !deps.editorCtx.hasUnsavedChanges ||
    deps.editorCtx.isSaving ||
    deps.historyState.busy
  )
    return
  const draftProjectId = deps.editorCtx.activeProject.projectId,
    componentScopeDuringSave = deps.editorCtx.componentScopeState,
    baselineBeforeSave = clone(deps.editorCtx.baselineDocument)
  let draftBeforeSave = clone(deps.editorCtx.activeProject.document)
  let draftSignatureBeforeSave = documentSignature(draftBeforeSave),
    isPopupsDirty =
      documentSignature(draftBeforeSave.customPopups || []) !==
      documentSignature(deps.editorCtx.baselineDocument.customPopups || [])
  ;(deps.editorCtx.isSaving = true), deps.writeError(), deps.syncHistoryButtons()
  try {
    // 地址框不必先失焦：保存前先本地校验，非法地址不把整份草稿发上去。
    validateGo2rtcDocument(draftBeforeSave)
    // 保存前先查失效配置（模型被删/复制后残留的绑定），确认后连同清理结果一起保存。
    if (deps.bindingRepair) {
      const repairedDraft = await deps.bindingRepair.prepare({
        panelDocument: draftBeforeSave,
        mode: 'repair',
        isCurrent: () =>
          deps.editorCtx.componentScopeState === componentScopeDuringSave &&
          deps.editorCtx.activeProject?.projectId === draftProjectId,
      })
      if (!repairedDraft) return
      draftBeforeSave = repairedDraft.document || draftBeforeSave
      draftSignatureBeforeSave = documentSignature(draftBeforeSave)
      isPopupsDirty =
        documentSignature(draftBeforeSave.customPopups || []) !==
        documentSignature(deps.editorCtx.baselineDocument.customPopups || [])
      validateGo2rtcDocument(draftBeforeSave)
    }
    // 把这次「保存尝试」记进恢复快照（revision + 文档指纹）。
    // 刷新后若服务器 revision 正好推进一格，指纹能证明本地这份内容其实已保存成功，
    // 从而判定为 `restored` 而不是误报冲突。
    deps.setRecoverySaveAttempts(
      recordRecoverySaveAttempt(deps.recoverySaveAttempts, deps.editorCtx.activeProject.revision, draftBeforeSave),
    )
    deps.scheduleRecoverySnapshot()
    deps.recoveryWriter.flush()
    const saveResponse = await deps.requestJson('/projects/' + draftProjectId + '/draft', {
      method: 'PUT',
      hbLogContext: { projectId: draftProjectId, phase: 'save-draft' },
      body: JSON.stringify({
        revision: deps.editorCtx.activeProject.revision,
        globalPopupRevision: deps.editorCtx.activeProject.globalPopupRevision,
        globalPopupsDirty: isPopupsDirty,
        document: draftBeforeSave,
        // 声明「这份文档里的实体 id 是按哪台 HA 的目录选的」。切换 HA 后旧标签页
        // 再保存会被服务端 409（HA_SOURCE_CHANGED）拒绝，而不是把旧来源的绑定写进新机器。
        // 空串表示未声明（旧后端 / 单源部署），服务端一律放行。
        ...(deps.editorCtx.haSource ? { expectedHaSource: deps.editorCtx.haSource } : {}),
      }),
    })
    if (
      deps.editorCtx.componentScopeState !== componentScopeDuringSave ||
      deps.editorCtx.activeProject?.projectId !== draftProjectId
    )
      return
    const savedProjectSummary = documentSignature(deps.editorCtx.activeProject.document),
      /**
       * 相对**发出去的那份**（`draftBeforeSave`）有没有再改过。
       *
       * PUT 用的是发起时快照；这段时间的编辑（含组合弹窗）不在服务器上。为 true 时必须
       * 保留本地 mergedDocument、不能按响应回填，并按「仍未保存」提示 —— 否则界面跳回保存前
       * 或谎报全部已存，用户关页就丢。
       */
      changedDuringSave = savedProjectSummary !== draftSignatureBeforeSave,
      isPopupsChanged = changedDuringSave,
      mergedDocument = changedDuringSave ? clone(deps.editorCtx.activeProject.document) : saveResponse.document
    reconcilePopupHistory(deps, draftBeforeSave, saveResponse.document, changedDuringSave ? mergedDocument : null)
    isPopupsChanged &&
      documentSignature(mergedDocument.customPopups || []) === documentSignature(draftBeforeSave.customPopups || []) &&
      (mergedDocument.customPopups = clone(saveResponse.document.customPopups || [])),
      (deps.editorCtx.activeProject = {
        ...saveResponse,
        document: mergedDocument,
      }),
      (deps.editorCtx.baselineDocument = clone(saveResponse.document)),
      (deps.editorCtx.savedDocumentSignature = documentSignature(saveResponse.document)),
      isPopupsChanged ||
        (deps.panelFrameBaselineByComponentId.clear(),
        deps.lineChartBaselineByComponentId.clear(),
        deps.iconButtonEffectBaselineByComponentId.clear(),
        deps.iconButtonBaselineByComponentId.clear(),
        deps.airConditionerBaselineByComponentId.clear()),
      deps.refreshDirtyState(deps.historyState.undo, {
        kind: 'save',
        popupUndo: saveResponse.popupUndo,
        replacedDiagramFolders: saveResponse.replacedDiagramFolders,
        beforeSavedDocument: baselineBeforeSave,
        afterSavedDocument: clone(saveResponse.document),
      }),
      (deps.historyState.redo = [])
    const currentDraftDocument = deps.editorCtx.projects.find(
      (historyStepDirection: any) => historyStepDirection.id === deps.editorCtx.activeProject.projectId,
    )
    currentDraftDocument && (currentDraftDocument.name = deps.editorCtx.activeProject.document.name)
    const validComponentIds = deps.projectSelectElement.selectedOptions[0]
    validComponentIds && (validComponentIds.textContent = deps.editorCtx.activeProject.document.name),
      deps.loadNavigationIconOptions(deps.projectSelectElement),
      documentSignature(deps.editorCtx.activeProject.document) !== savedProjectSummary &&
        deps.renderEditorWorkspace(deps.pageSelectElement.value)
    // 保存期间的新编辑仍留在本地（mergedDocument 与回显不同）：明确告诉用户这批改动**还没存**，
    // 否则「看到『已保存』提示 + 内容也是新的」会让人以为全部落库，关掉页面就丢。
    changedDuringSave && shellNotify('已保存到点击保存时的内容；保存期间的新修改尚未保存，请再保存一次。', 'warning')
    void renewDraftPreviewLease(deps, saveResponse.document)
  } catch (refreshAuthSession: any) {
    if (refreshAuthSession?.code === 'PROJECT_REVISION_CONFLICT') {
      await deps.recoverDraftConflict(draftProjectId, 'project')
      return
    }
    if (refreshAuthSession?.code === 'GLOBAL_POPUP_REVISION_CONFLICT') {
      await deps.recoverDraftConflict(draftProjectId, 'popup')
      return
    }
    // 切换 HA 之后旧标签页再保存。服务端 409 拒绝是**正确**行为（不能把旧来源的
    // 实体绑定写进新机器）；这里要做的是把原因说清并刷新实体目录，让用户重新映射失效项，
    // 而不是丢进通用「保存失败」里让人反复点保存。
    if (refreshAuthSession?.code === 'HA_SOURCE_CHANGED') {
      deps.handleOperationError(
        new Error(
          'HA 来源已变化：本页的实体目录来自切换前的连接，这次保存已被拒绝。' +
            '正在刷新实体目录，请重新选择受影响控件绑定的实体后再保存。',
        ),
      )
      void deps.ensureEntitiesLoaded({ afterCurrent: true }).catch(() => {})
      return
    }
    deps.handleOperationError(refreshAuthSession)
  } finally {
    ;(deps.editorCtx.isSaving = false), deps.writeError(), deps.syncHistoryButtons()
  }
}

export function interaction3dEntryActive(_deps: WorkspaceHistoryDeps) {
  return (
    !!document.querySelector('[data-interaction3d-entry-pending="true"]') ||
    !!document.activeElement?.closest?.(
      '.inspector-form, .i3d-editor, .i3d-floor-entry-dialog, [data-i3d-preview-scope]',
    ) ||
    !!document.querySelector(
      'dialog.i3d-editor[open], dialog.i3d-floor-entry-dialog[open], dialog[data-i3d-preview-scope][open]',
    )
  )
}

export async function loadHaConnection(deps: WorkspaceHistoryDeps, keepHaForm: any, refreshHaSyncStatus: any) {
  const activeProjectId = deps.editorCtx.activeProject.projectId,
    componentScopeBeforeReconnect = deps.editorCtx.componentScopeState,
    beforeSavedDocument =
      refreshHaSyncStatus === 'undo' ? keepHaForm.beforeSavedDocument : keepHaForm.afterSavedDocument,
    isPopupsChangedActive =
      documentSignature(beforeSavedDocument.customPopups || []) !==
      documentSignature(deps.editorCtx.baselineDocument.customPopups || []),
    connectedSignature = documentSignature(deps.editorCtx.activeProject.document.customPopups || []),
    previousConnectedSignature = await deps.requestJson('/projects/' + activeProjectId + '/draft', {
      method: 'PUT',
      body: JSON.stringify({
        revision: deps.editorCtx.activeProject.revision,
        globalPopupRevision: deps.editorCtx.activeProject.globalPopupRevision,
        globalPopupsDirty: isPopupsChangedActive,
        ...(keepHaForm.popupUndo ? { popupUndo: keepHaForm.popupUndo } : {}),
        document: beforeSavedDocument,
      }),
    })
  if (
    deps.editorCtx.componentScopeState !== componentScopeBeforeReconnect ||
    deps.editorCtx.activeProject?.projectId !== activeProjectId
  )
    return false
  const entityLoadErrorState = clone(deps.editorCtx.activeProject.document)
  if (previousConnectedSignature.popupUndo !== undefined) keepHaForm.popupUndo = previousConnectedSignature.popupUndo
  if (
    Array.isArray(previousConnectedSignature.popupUndoSkipped) &&
    previousConnectedSignature.popupUndoSkipped.length
  ) {
    shellNotify(
      '以下仪表盘已变更或撤销记录已过期，未恢复弹窗入口：' + previousConnectedSignature.popupUndoSkipped.join('、'),
      'error',
    )
  }
  reconcilePopupHistory(deps, beforeSavedDocument, previousConnectedSignature.document, entityLoadErrorState)
  return (
    (deps.editorCtx.baselineDocument = clone(previousConnectedSignature.document)),
    (deps.editorCtx.savedDocumentSignature = documentSignature(previousConnectedSignature.document)),
    !isPopupsChangedActive &&
      documentSignature(entityLoadErrorState.customPopups || []) === connectedSignature &&
      (entityLoadErrorState.customPopups = clone(previousConnectedSignature.document.customPopups || [])),
    (deps.editorCtx.activeProject = {
      ...previousConnectedSignature,
      document: entityLoadErrorState,
    }),
    deps.interaction3dEntryActive() || deps.renderEditorWorkspace(deps.pageSelectElement.value),
    deps.writeError(),
    true
  )
}

export async function entityLoadError(deps: WorkspaceHistoryDeps, syncHaConnectionUi: any) {
  const haActiveUrl = deps.editorCtx.activeProject?.projectId,
    componentScopeBeforeHaSync = deps.editorCtx.componentScopeState,
    haDetailWarningHandler = () =>
      deps.editorCtx.componentScopeState === componentScopeBeforeHaSync &&
      deps.editorCtx.activeProject?.projectId === haActiveUrl
  if (
    (await deps.editorCtx.writeQueuePromise.catch(() => {}),
    !haDetailWarningHandler() || deps.editorCtx.isSaving || deps.historyState.busy || !deps.editorCtx.activeProject)
  )
    return
  // 本次操作对应的栈 / 反向栈。每次重新取而不能缓存：切项目 / 切页面会
  // `resetHistoryState` 换掉数组，缓存的引用会指向已经被丢弃的那一份历史。
  const stackNow = () => (syncHaConnectionUi === 'undo' ? deps.historyState.undo : deps.historyState.redo)
  const oppositeNow = () => (syncHaConnectionUi === 'undo' ? deps.historyState.redo : deps.historyState.undo)
  const stack = stackNow(),
    pop = stack.pop()
  const restorePopped = () => {
    if (stackNow() !== stack) return
    oppositeNow().push(pop)
  }
  if (pop) {
    // 归属校验：历史条目只在它自己的项目里有效。之前 undo/redo 数组在切项目时
    // 从不重置（`resetHistoryState` 没有调用点），A 项目的历史会被应用进 B 项目，
    // 表现为「撤销一下，页面变成另一个项目的」—— 数据损坏，不只是性能问题。
    const poppedProjectId = pop.projectId ?? null
    if (poppedProjectId && poppedProjectId !== deps.editorCtx.activeProject?.projectId) {
      // 丢弃不属于当前项目的条目，并清掉整份历史，避免后面的条目继续串项目。
      resetHistoryState(deps)
      return
    }
    ;(deps.historyState.busy = true),
      deps.syncHistoryButtons(),
      deps.panelFrameBaselineByComponentId.clear(),
      deps.lineChartBaselineByComponentId.clear(),
      deps.iconButtonEffectBaselineByComponentId.clear(),
      deps.iconButtonBaselineByComponentId.clear(),
      deps.airConditionerBaselineByComponentId.clear()
    try {
      if (pop.kind === 'save') {
        if (!(await deps.loadHaConnection(pop, syncHaConnectionUi))) {
          restorePopped()
          return
        }
        deps.refreshDirtyState(oppositeNow(), pop)
      } else {
        // 撤销/重做恢复旧文档前，先为这份历史里新出现的场景、私有预览与历史素材续期；
        // 否则被清理器判定为无引用的文件会在恢复瞬间变成 404。
        const currentLease = collectHistoryLeaseReferences(deps.editorCtx.activeProject?.document)
        const targetLease = collectHistoryLeaseReferences(pop.document)
        const newScenes = [...targetLease.scenes].filter((sceneId) => !currentLease.scenes.has(sceneId))
        const newAssets = [...targetLease.assets].filter((assetId) => !currentLease.assets.has(assetId))
        if (newScenes.length || newAssets.length) {
          const leaseProjectId = deps.editorCtx.activeProject.projectId
          const leaseScope = deps.editorCtx.componentScopeState
          const leaseSignature = documentSignature(deps.editorCtx.activeProject.document)
          const isLeaseCurrent = () =>
            deps.editorCtx.activeProject?.projectId === leaseProjectId &&
            deps.editorCtx.componentScopeState === leaseScope
          await deps.requestJson('/projects/' + encodeURIComponent(leaseProjectId) + '/draft-preview-lease', {
            method: 'POST',
            body: JSON.stringify({ scenes: newScenes, historyAssets: newAssets }),
          })
          if (!isLeaseCurrent()) return
          if (documentSignature(deps.editorCtx.activeProject.document) !== leaseSignature) {
            throw new Error('已保留等待期间的新编辑，请重试。')
          }
        }
        const historySnapshot = deps.historyEntries(),
          deadlineTime = Array.isArray(pop.selectedComponentIds)
            ? pop.selectedComponentIds.filter((collectHaConnectionInput: any) =>
                findComponent(pop.document, collectHaConnectionInput),
              )
            : []
        if (
          ((deps.editorCtx.selectedComponentId = findComponent(pop.document, pop.selectedComponentId)
            ? pop.selectedComponentId
            : deadlineTime[0] || null),
          (deps.editorCtx.selectedComponentIdsSet = new Set(
            deadlineTime.length
              ? deadlineTime
              : deps.editorCtx.selectedComponentId
                ? [deps.editorCtx.selectedComponentId]
                : [],
          )),
          (deps.editorCtx.selectionAnchorComponentId = deps.editorCtx.selectedComponentId),
          !(await deps.projectSummary(pop.document, pop.selectedPath, {
            recordHistory: false,
          })))
        ) {
          restorePopped()
          return
        }
        deps.refreshDirtyState(oppositeNow(), historySnapshot)
      }
    } catch (requireToken: any) {
      haDetailWarningHandler() && (deps.refreshDirtyState(stackNow(), pop), deps.handleOperationError(requireToken))
    } finally {
      deps.historyState.busy = false
      deps.syncHistoryButtons()
      haDetailWarningHandler() && deps.editorCtx.hasUnsavedChanges && deps.scheduleRecoverySnapshot()
    }
  }
}

export async function reuseTokenForNewUrl(deps: WorkspaceHistoryDeps) {
  await deps.requestJson('/auth/me')
}

export async function syncAspectLockButton(deps: WorkspaceHistoryDeps) {
  const isAspectLockActive = await deps.requestJson('/ha/sync/status')
  const pendingResizeResolve = isAspectLockActive.counts || {
    entities: 0,
    devices: 0,
    areas: 0,
  }
  if (!isAspectLockActive.configured) {
    ;(deps.editorCtx.lastConnectedSignature = null),
      (deps.editorCtx.isAreEntitiesLoaded = false),
      (deps.editorCtx.entities.length ||
        deps.editorCtx.devices.length ||
        Object.keys(deps.editorCtx.entityResourcesByDeviceId).length) &&
        ((deps.editorCtx.entities = []),
        (deps.editorCtx.devices = []),
        (deps.editorCtx.deviceNamesByDeviceId = new Map()),
        (deps.editorCtx.entityResourcesByDeviceId = {}),
        deps.editorCtx.editorRenderer?.setEntityCatalog([], {}, []),
        deps.editorCtx.dashboardPreviewRenderer?.setEntityCatalog([], {}, []),
        deps.syncPopupEntityInputs(),
        deps.interaction3dEntryActive() ||
          document.activeElement?.closest?.('.inspector-form') ||
          deps.coverMotorButtonElement())
    return
  }
  const stringify = JSON.stringify([
    Number.isFinite(Number(isAspectLockActive.catalogRevision))
      ? Number(isAspectLockActive.catalogRevision)
      : isAspectLockActive.lastFullSyncAt || '',
    Number(pendingResizeResolve.entities || 0),
    Number(pendingResizeResolve.devices || 0),
    Number(pendingResizeResolve.areas || 0),
  ])
  if (
    (isAspectLockActive.connected || isAspectLockActive.status === 'connected') &&
    stringify !== deps.editorCtx.lastConnectedSignature
  ) {
    const previousConnectedSignature = deps.editorCtx.lastConnectedSignature
    deps.editorCtx.lastConnectedSignature = stringify
    try {
      await deps.ensureEntitiesLoaded({
        afterCurrent: true,
      })
    } catch (openPageDialog: any) {
      throw (
        deps.editorCtx.lastConnectedSignature === stringify &&
          (deps.editorCtx.lastConnectedSignature = previousConnectedSignature),
        openPageDialog
      )
    }
  }
}
