import { validateLevelsScene } from '../plan/levels-trial'
import { normalizeStudioDocument } from '../scene/payload/document-payload'
import { normalizeBaseLightingByTheme } from '../loaders/normalization'
import { normalizeNaturalPhase, normalizeSceneStyle } from '@/studio/shared/scene-styles'
import { readAutoDiagramEmbedAppearance } from '../plan/auto-diagram-state'
import {
  previewNaturalPhaseOrDefault,
  previewStyleOrDefault,
  readPreviewNaturalPhase,
  syncPreviewStyleSelect,
  syncNaturalWoodForAppCtx,
} from '../editor/preview-style'
import { applySharedLightRangeUpdate, syncLightingRow } from '../editor/lighting'
import { matchesStudioWrite, savedLightRangesOnlyChanged } from '@/studio/bridge/scene/update-plan'
import { type StudioAppContext } from './app-context'
import { type StudioAppRuntime } from './runtime/contract'
import { remapOpeningsToWalls } from '../plan/wall-segments'
import { domElement } from '@/studio/shared/util/dom'
import { clampWindowT, mergeCollinearWallSegments, remapWallAttachment } from '../plan/geometry'
import { remapWindowOrientation, type WindowWallSegment } from '@/studio/shared/scene/window/deletion'
import { syncCourtyardGates } from '../plan/courtyard-geometry'
import { navigateInShell } from '@/studio/platform/shell-navigation'
import { urlFlag } from '../render/url-flags'
import { shellNotify } from '@/studio/platform/shell-chrome'
import { patchStudioFacadeState, getStudioFacadeState } from '@/studio/engine/facades'
import { resolveInteractionCleanup } from '../editor/interaction-cleanup'
import { StudioSaveStore, facadeDirtyForSaveState, type FlushResult, type SaveStoreState } from './store'
import { type SceneSyncOutcome } from './store'
import { applyDocumentPatch, canApplyDocumentPatch, type DocumentPatch } from './store'
import { diffDocumentPatches, describeDocumentPatch } from './store'
import { refreshStepChecklist } from '../editor/onboarding'
import { type StudioApiRequestOptions } from './app-types'
import { validatePlacementChange } from '../items/placement/placement'
import { buildStudioHistoryPatch } from '../editor/history'
import { historyChangePreviewScope, itemPreviewScope, type PreviewScope } from '../scene/preview-scope'
import { previewScopeOptions } from '../interaction/picking'

export interface ApplyLoadedDraftDeps {
  appCtx: StudioAppContext
  applyBaseLighting: any
  applyCameraSnapshot: any
  captureCameraView: any
  collectScenePayload: any
  collectSelectedFloors: () => any[]
  ensureExternalModelLoaded: (record: any) => any
  finishModelLoad: any
  floorSelectionId: any
  getActiveFloor: any
  getCameraMode: any
  getStudioSaveStore: any
  hideStudioReadonlyBanner: any
  isAutoDiagramEmbed: any
  isEmbeddedStage: any
  loadBackgroundImage: any
  loadModelsForTypes: (payload: any) => any[]
  pendingHistoryScene: any
  preloadPersistentModels: any
  publishModelLoadState: any
  refreshLightAreasFromHa: any
  refreshPreviewScene: any
  refreshScopeItems: any
  refreshSelection: any
  renderFloorList: any
  requestSceneRebuild: any
  resetView: any
  resizePlanStage: any
  scheduleLightPrecompile: any
  scheduleModelLoadFlush: any
  setCameraMode: any
  stageLoadTiming: any
  studioDocumentDeps: any
  studioDocumentStore: any
  studioDraftReadonly: any
  studioHistoryStore: any
  syncStudioHistoryFacade: any
  updateCameraView: any
  updateFloorPreviewButtons: any
}

/** 草稿加载时生效的基础光照：优先**当前预览风格**那一份，老文档回落到文档级 `baseLighting`。风格来源不直接用 `project.sceneStyle`：编辑器里的预览偏好（localStorage）优先级更高，与 `#editor-scene-style` 的选择保持一致，否则「选了自然木语但打开是默认光照」。 */
function draftBaseLighting(
  runtime: { appCtx: { sceneStyle: string } },
  project: Record<string, unknown> | null | undefined,
  styleOverride?: string | null,
) {
  const style = styleOverride ? normalizeSceneStyle(styleOverride) : previewStyleOrDefault(project?.sceneStyle)
  runtime.appCtx.sceneStyle = style
  const byTheme = normalizeBaseLightingByTheme(project?.baseLightingByTheme)
  return byTheme[normalizeSceneStyle(style)] ?? project?.baseLighting
}

/** 把草稿里的光影模式变成**当前管线**。 */
function applyDraftLightingMode(deps: ApplyLoadedDraftDeps, isEmbeddedStage: boolean): void {
  const appCtx = deps.appCtx,
    draftMode = appCtx.studioState?.settings?.lightingMode === 'region' ? 'region' : 'standard'
  if (((appCtx.previewLightingMode = draftMode), isEmbeddedStage)) return
  // 嵌入舞台的管线由 URL 决定（`isEmbedStageMode`），草稿字段对它无效；在那里调 `applyLightingPipeline` 会把刚刚建好的区域控制器拆了重建，白丢一次接触阴影预热。
  appCtx.applyLightingPipeline?.(draftMode)
  syncLightingRow(deps)
}

export async function applyLoadedDraft(deps: ApplyLoadedDraftDeps, draftPayload: any, draftScene: any = null) {
  const {
    appCtx,
    applyBaseLighting,
    applyCameraSnapshot,
    captureCameraView,
    collectScenePayload,
    collectSelectedFloors,
    ensureExternalModelLoaded,
    finishModelLoad,
    floorSelectionId,
    getActiveFloor,
    getCameraMode,
    getStudioSaveStore,
    hideStudioReadonlyBanner,
    isAutoDiagramEmbed,
    isEmbeddedStage,
    loadBackgroundImage,
    loadModelsForTypes,
    preloadPersistentModels,
    publishModelLoadState,
    refreshLightAreasFromHa,
    refreshPreviewScene,
    refreshScopeItems,
    refreshSelection,
    renderFloorList,
    requestSceneRebuild,
    resetView,
    resizePlanStage,
    scheduleLightPrecompile,
    scheduleModelLoadFlush,
    setCameraMode,
    stageLoadTiming,
    studioDocumentDeps,
    studioDocumentStore,
    studioHistoryStore,
    syncStudioHistoryFacade,
    updateCameraView,
    updateFloorPreviewButtons,
  } = deps

  stageLoadTiming('draft-normalize-start')
  const draftApplyRequestId = ++appCtx.draftLoadRequestId
  if (
    (window.clearTimeout(appCtx.modelLoadDebounceId),
    (appCtx.modelLoadDebounceId = null),
    (appCtx.deferredModelTypes = []),
    (appCtx.isExternalModelLoadDeferred = false),
    (window.externalModelLoadsDeferred = false),
    (appCtx.loadedDraft = draftPayload),
    // C3：GET / 冲突载入 / 只读重试的草稿在这里成为新的版本权威与干净基线。C4：全量同步载荷（interaction3d 场景）不带 revision —— 保留当前已载入 revision，不把保存版本线打回 0（否则下一次 CAS PUT 必然 409）。
    studioDocumentStore.applyLoaded({
      revision:
        typeof draftPayload?.revision === 'number' ? draftPayload.revision : studioDocumentStore.getLoadedRevision(),
      scene: draftPayload?.scene,
    }),
    getStudioSaveStore().acceptLoaded(),
    (deps.studioDraftReadonly = false),
    hideStudioReadonlyBanner(),
    (appCtx.localSaveRevision = 0),
    (appCtx.remoteSaveRevision = 0),
    (appCtx.firstLocalChangeAt = appCtx.lastLocalChangeAt = null),
    (appCtx.pendingConflict = null),
    (appCtx.isSceneStillLoading = isEmbeddedStage),
    (appCtx.studioProject = draftScene || normalizeStudioDocument(draftPayload.scene, studioDocumentDeps())),
    isEmbeddedStage)
  ) {
    for (const livePreviewFloor of appCtx.studioProject.floors)
      livePreviewFloor.scene.settings.livePreviewEnabled = true
  }
  const embedAppearance = isAutoDiagramEmbed ? readAutoDiagramEmbedAppearance() : null
  const storedNaturalPhase = embedAppearance
    ? normalizeNaturalPhase(embedAppearance.naturalPhase)
    : readPreviewNaturalPhase()
  if (storedNaturalPhase) appCtx.naturalPhase = storedNaturalPhase
  else if (!embedAppearance) appCtx.naturalPhase = previewNaturalPhaseOrDefault(appCtx.naturalPhase)
  if (
    (applyBaseLighting(draftBaseLighting({ appCtx }, appCtx.studioProject, embedAppearance?.sceneStyle)),
    syncPreviewStyleSelect({ appCtx, isEmbeddedStage }),
    // 载入时风格就已经是自然木语的话，也必须补一次启停（否则贴图与环境永远不加载）。
    syncNaturalWoodForAppCtx(
      appCtx,
      normalizeSceneStyle(appCtx.sceneStyle),
      storedNaturalPhase ??
        ((appCtx.studioState?.settings as Record<string, unknown> | undefined)?.warmBackgroundTheme as
          | string
          | undefined),
    ),
    (appCtx.activeFloorId = appCtx.studioProject.activeFloorId),
    isAutoDiagramEmbed && appCtx.studioProject.floors.length > 1 && (appCtx.studioProject.previewFloorMode = 'all'),
    isAutoDiagramEmbed && floorSelectionId !== null)
  ) {
    const floorSelectionRecord = appCtx.studioProject.floors.find(
      (floorSelectionMatch: any) => floorSelectionMatch.id === floorSelectionId,
    )
    floorSelectionId === 'all' && appCtx.studioProject.floors.length > 1
      ? (appCtx.studioProject.previewFloorMode = 'all')
      : floorSelectionRecord &&
        ((appCtx.studioProject.previewFloorMode = 'active'),
        (appCtx.studioProject.activeFloorId = floorSelectionRecord.id),
        (appCtx.activeFloorId = floorSelectionRecord.id))
  }
  appCtx.studioState = getActiveFloor().scene
  applyDraftLightingMode(deps, isEmbeddedStage)
  appCtx.activeLightGroupId = ''
  refreshSelection()
  refreshPreviewScene()
  appCtx.undoRecords = []
  appCtx.redoRecords = []
  studioHistoryStore?.clear()
  deps.pendingHistoryScene = null
  // 整篇载入 = 新基线，旧历史补丁不再适用。
  syncStudioHistoryFacade()

  // HA 区域只喂灯光面板，与模型选型无关：先发请求、先起模型下载，再等区域落地。
  const lightAreasRefresh = refreshLightAreasFromHa()
  const selectedFloorRecords = collectSelectedFloors()
  if (isEmbeddedStage) {
    appCtx.isExternalModelPending = true
    const sceneModelPayload = collectScenePayload(appCtx.studioProject.floors, {
      includeCurtains: true,
    })
    preloadPersistentModels(sceneModelPayload)
    Promise.allSettled(loadModelsForTypes(sceneModelPayload)).then(
      (modelLoadResults) => (stageLoadTiming('initial-models-ready'), modelLoadResults),
    )
    stageLoadTiming('initial-models-start')
  }
  await lightAreasRefresh
  const isDeferredModelLoad = isAutoDiagramEmbed
  isDeferredModelLoad && (appCtx.isModelLoadDeferred = true)
  let preloadModelPromises: any[] = []
  isDeferredModelLoad &&
    (preloadModelPromises = selectedFloorRecords.map((modelRecord) => ensureExternalModelLoaded(modelRecord)))
  appCtx.isExternalModelLoadDeferred = !isDeferredModelLoad && !isEmbeddedStage
  window.externalModelLoadsDeferred = appCtx.isExternalModelLoadDeferred
  appCtx.deferredModelTypes = isDeferredModelLoad ? [] : selectedFloorRecords
  appCtx.isExternalModelLoadDeferred && scheduleModelLoadFlush()
  publishModelLoadState()
  updateFloorPreviewButtons()
  renderFloorList()
  appCtx.planView.rotation = appCtx.studioState.settings.planViewRotation
  stageLoadTiming('background-start')
  const backgroundImage = loadBackgroundImage()
  if (
    (isEmbeddedStage || (await backgroundImage),
    stageLoadTiming('background-end'),
    refreshScopeItems(isDeferredModelLoad ? 'none' : 'all'),
    !isDeferredModelLoad && !isEmbeddedStage && scheduleLightPrecompile(1200),
    isDeferredModelLoad)
  )
    try {
      const allSettled = Promise.allSettled(preloadModelPromises)
      await Promise.race([allSettled, new Promise((raceTimeoutResolve) => window.setTimeout(raceTimeoutResolve, 3500))])
      Promise.allSettled(preloadModelPromises).then(() => {
        draftApplyRequestId === appCtx.draftLoadRequestId && finishModelLoad()
      })
    } finally {
      draftApplyRequestId === appCtx.draftLoadRequestId &&
        (window.clearTimeout(appCtx.modelLoadTimeoutId),
        (appCtx.modelLoadTimeoutId = null),
        (appCtx.isModelLoadDeferred = false),
        publishModelLoadState())
    }
  else {
    requestSceneRebuild({
      force: true,
    })
    preloadModelPromises.length &&
      Promise.allSettled(preloadModelPromises).then(() => {
        draftApplyRequestId === appCtx.draftLoadRequestId && finishModelLoad()
      })
  }
  resizePlanStage()
  resetView()
  !isDeferredModelLoad &&
    !isEmbeddedStage &&
    requestAnimationFrame(() => {
      captureCameraView()
        ? applyCameraSnapshot({
            recordChange: false,
            silent: true,
          })
        : (setCameraMode(getCameraMode(), {
            preserveView: false,
          }),
          updateCameraView())
    })
}

export function markWallsChanged(runtime: StudioAppRuntime) {
  const remappedOpenings = remapOpeningsToWalls(
    runtime.appCtx.studioState.walls,
    runtime.appCtx.studioState.windows,
    runtime.appCtx.studioState.doors,
    runtime.getPixelsPerMeter() || 1,
    runtime.appCtx.studioState.railings,
  )
  runtime.appCtx.studioState.walls = remappedOpenings.walls
  runtime.appCtx.studioState.windows = remappedOpenings.windows
  runtime.appCtx.studioState.doors = remappedOpenings.doors
  runtime.appCtx.studioState.railings = remappedOpenings.railings
}

export function rebuildWallIndex(runtime: StudioAppRuntime) {
  const wallByIdBeforeMerge = new Map(runtime.appCtx.studioState.walls.map((wallEntry) => [wallEntry.id, wallEntry])),
    mergedWallResult = mergeCollinearWallSegments(runtime.appCtx.studioState.walls, 0.000001)
  if (mergedWallResult.walls.length === runtime.appCtx.studioState.walls.length) return 0
  const wallByIdAfterMerge = new Map(
      mergedWallResult.walls.map((mergedWallEntry: any) => [mergedWallEntry.id, mergedWallEntry]),
    ),
    remapAttachmentToMergedWall = (attachmentRecord: any) => {
      const mergedWallId = mergedWallResult.wallIdMap.get(attachmentRecord.wallId),
        sourceWallRecord = wallByIdBeforeMerge.get(attachmentRecord.wallId),
        targetWallRecord = wallByIdAfterMerge.get(mergedWallId)
      if (!mergedWallId || !sourceWallRecord || !targetWallRecord) return attachmentRecord
      const remappedAttachment = remapWallAttachment(attachmentRecord, sourceWallRecord, targetWallRecord)
      return (
        (remappedAttachment.t = clampWindowT(targetWallRecord, remappedAttachment, runtime.getPixelsPerMeter() || 1)),
        remappedAttachment
      )
    },
    /** 窗的 `t` 重算之后还要修正**朝向**：合并可能把墙的 start/end 对调，位置不变但「内开 / 外开」会翻面（见 `remapWindowOrientation`）。只对窗做 —— 门没有 `wallDirection`，栏杆也没有。 */
    remapWindowAttachment = (windowRecord: Record<string, unknown> & { wallId?: string }) => {
      const remappedWindow = remapAttachmentToMergedWall(windowRecord),
        sourceWallRecord = wallByIdBeforeMerge.get(windowRecord.wallId) as WindowWallSegment | undefined,
        targetWallRecord = wallByIdAfterMerge.get(mergedWallResult.wallIdMap.get(windowRecord.wallId)) as
          | WindowWallSegment
          | undefined
      if (!sourceWallRecord || !targetWallRecord) return remappedWindow
      return remapWindowOrientation(remappedWindow as never, sourceWallRecord, targetWallRecord)
    },
    removedWallCount = runtime.appCtx.studioState.walls.length - mergedWallResult.walls.length
  return (
    (runtime.appCtx.studioState.walls = mergedWallResult.walls),
    (runtime.appCtx.studioState.windows = runtime.appCtx.studioState.windows.map(remapWindowAttachment)),
    (runtime.appCtx.studioState.doors = runtime.appCtx.studioState.doors.map(remapAttachmentToMergedWall)),
    (runtime.appCtx.studioState.railings = runtime.appCtx.studioState.railings.map(remapAttachmentToMergedWall)),
    removedWallCount
  )
}

export function getPixelsPerMeter(runtime: StudioAppRuntime) {
  return runtime.appCtx.studioState.calibration?.pixelsPerMeter || 0
}

export function historyUndoDepth(runtime: StudioAppRuntime): number {
  return runtime.studioHistoryStore?.undoDepth ?? 0
}

export function historyRedoDepth(runtime: StudioAppRuntime): number {
  return runtime.studioHistoryStore?.redoDepth ?? 0
}

export function isStudioDraftReadonly(runtime: StudioAppRuntime): boolean {
  return runtime.studioDraftReadonly
}

/** 保存草稿副本：409 第三出口、只读横幅入口共用（纯本地下载，不动服务器状态）。 */
export function downloadStudioLocalCopy(runtime: StudioAppRuntime, localSceneOverride?: any): boolean {
  try {
    let localScene = localSceneOverride
    if (localScene === undefined) {
      try {
        localScene = runtime.getLocalSaveRevision()
      } catch {
        localScene = runtime.appCtx.studioProject || null
      }
    }
    const exportedCopy = {
      revision: runtime.studioDocumentStore.getLoadedRevision(),
      exportedAt: new Date().toISOString(),
      scene: localScene,
    }
    const localCopyBlob = new Blob([JSON.stringify(exportedCopy, null, 2)], {
      type: 'application/json',
    })
    const localCopyUrl = URL.createObjectURL(localCopyBlob)
    const downloadAnchor = document.createElement('a')
    downloadAnchor.href = localCopyUrl
    downloadAnchor.download = 'studio-draft-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json'
    downloadAnchor.rel = 'noopener'
    document.body.appendChild(downloadAnchor)
    downloadAnchor.click()
    downloadAnchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(localCopyUrl), 1000)
    runtime.showToast('本地副本已导出。', 'success')
    return true
  } catch (exportFailure: any) {
    runtime.showToast(exportFailure?.message || '导出本地副本失败。', 'error')
    return false
  }
}

export function renderStudioReadonlyBanner(runtime: StudioAppRuntime, bannerMessage: string): void {
  if (runtime.isEmbeddedStage) return
  if (!runtime.studioReadonlyBannerElement) {
    const banner = document.createElement('div')
    banner.id = 'studio-readonly-banner'
    banner.setAttribute('role', 'status')
    banner.style.cssText =
      'position:fixed;left:0;right:0;bottom:0;z-index:80;display:flex;gap:12px;align-items:center;' +
      'justify-content:center;padding:8px 16px;background:#7a2e2e;color:#fff;font-size:13px;'
    const bannerLabel = domElement(document, 'span', 'studio-readonly-message')
    const retryLoadButton = document.createElement('button')
    retryLoadButton.type = 'button'
    retryLoadButton.textContent = '重试载入'
    retryLoadButton.addEventListener('click', () => {
      void runtime.retryStudioDraftLoad()
    })
    const exportCopyButton = document.createElement('button')
    exportCopyButton.type = 'button'
    exportCopyButton.textContent = '导出本地副本'
    exportCopyButton.addEventListener('click', () => {
      runtime.downloadStudioLocalCopy()
    })
    banner.append(bannerLabel, retryLoadButton, exportCopyButton)
    document.body.appendChild(banner)
    runtime.studioReadonlyBannerElement = banner
  }
  const bannerMessageElement = runtime.studioReadonlyBannerElement.querySelector('.studio-readonly-message')
  bannerMessageElement && (bannerMessageElement.textContent = bannerMessage)
  runtime.studioReadonlyBannerElement.hidden = false
}

export function hideStudioReadonlyBanner(runtime: StudioAppRuntime): void {
  if (runtime.studioReadonlyBannerElement) runtime.studioReadonlyBannerElement.hidden = true
}

/** 保存状态机 → 旧 header 文案 / appCtx 兼容字段 / 退出按钮 / 只读横幅。 */
export function applyStudioSaveState(runtime: StudioAppRuntime, saveState: SaveStoreState): void {
  runtime.appCtx.isSaveInFlight = saveState.isSaveInFlight
  if (saveState.status === 'saved') {
    runtime.appCtx.remoteSaveRevision = runtime.appCtx.localSaveRevision
    runtime.studioDraftReadonly = false
    runtime.hideStudioReadonlyBanner()
  }
  switch (saveState.status) {
    case 'loading':
      runtime.showSaveState('正在载入…', 'saving')
      break
    case 'blocked-readonly':
      runtime.studioDraftReadonly = true
      runtime.showSaveState('只读：草稿载入失败', 'error')
      runtime.renderStudioReadonlyBanner('草稿载入失败，当前为只读视图：修改不会保存。可重试载入，或导出本地副本。')
      break
    case 'saved':
      runtime.showSaveState('已自动保存', 'saved')
      break
    case 'dirty':
      runtime.showSaveState('有未保存修改', 'saving')
      break
    case 'saving':
      runtime.showSaveState('正在保存…', 'saving')
      break
    case 'retrying':
      runtime.showSaveState(
        saveState.lastError?.name === 'TimeoutError' ? '保存超时，稍后自动重试' : '保存失败，稍后自动重试',
        'error',
      )
      break
    case 'failed':
      runtime.showSaveState('保存失败，修改后重试', 'error')
      break
    case 'offline':
      runtime.showSaveState('网络不可用，修改尚未保存', 'error')
      break
    case 'conflict':
      runtime.showSaveState('等待处理保存冲突', 'error')
      break
    case 'blocked':
      runtime.showSaveState('删除未确认，尚未保存', 'error')
      break
    default:
      break
  }
  runtime.refreshExitDialogButtons()
}

const STUDIO_SAVE_TIMEOUT_MS = 12_000
const STUDIO_SAVE_VERIFY_TIMEOUT_MS = 8_000

/** 带超时的 studio API 请求；超时统一归一化成 `name === 'TimeoutError'`，供状态文案区分。 */
async function fetchStudioApiWithTimeout(
  runtime: StudioAppRuntime,
  apiPath: string,
  requestOptions: StudioApiRequestOptions,
  timeoutMs: number,
) {
  const controller = new AbortController()
  let timedOut = false
  const timerHandle = window.setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  try {
    return await runtime.fetchStudioApi(apiPath, { ...requestOptions, signal: controller.signal })
  } catch (error: any) {
    if (timedOut || error?.name === 'AbortError') {
      const timeoutError = new Error('保存请求超时。') as Error & { name: string }
      timeoutError.name = 'TimeoutError'
      throw timeoutError
    }
    throw error
  } finally {
    window.clearTimeout(timerHandle)
  }
}

function isSaveReceiptPayload(payload: any): boolean {
  return (
    !!payload &&
    typeof payload === 'object' &&
    typeof payload.revision === 'number' &&
    Number.isSafeInteger(payload.revision) &&
    Object.hasOwn(payload, 'scene')
  )
}

/** 读取并核对服务器上的户型草稿（0.9.6：8s 超时 + 回执完整性校验）。 */
async function loadCheckedStudioDraft(runtime: StudioAppRuntime): Promise<any> {
  const draftPayload = await fetchStudioApiWithTimeout(
    runtime,
    '/studio3d',
    { method: 'GET' },
    STUDIO_SAVE_VERIFY_TIMEOUT_MS,
  )
  if (!isSaveReceiptPayload(draftPayload)) throw new Error('未能确认服务器上的户型，请重试。')
  return draftPayload
}

/** 首次 409 仅共享柔光范围变化时，采纳服务器最新版本作为保存基线，保留本地待保存场景。 */
function adoptSharedLightRangeBaseline(runtime: StudioAppRuntime, latestPayload: any): void {
  const revision = Math.max(0, Math.trunc(Number(latestPayload?.revision) || 0))
  const scene = latestPayload?.scene
  runtime.studioDocumentStore.acceptSavedWhileDirty({ revision, scene })
  runtime.appCtx.loadedDraft = {
    ...(runtime.appCtx.loadedDraft || {}),
    revision,
    scene,
  }
}

/** 保存状态机（transport 走 fetchStudioApi，保留 401/403 跳转与错误归一化；beacon 走 keepalive）。 */
export function getStudioSaveStore(runtime: StudioAppRuntime): StudioSaveStore {
  if (runtime.studioSaveStore) return runtime.studioSaveStore
  runtime.studioSaveStore = new StudioSaveStore({
    documentStore: runtime.studioDocumentStore,
    transport: {
      load: async () => {
        try {
          const draftPayload = await loadCheckedStudioDraft(runtime)
          return {
            ok: true,
            payload: {
              revision: Math.max(0, Math.trunc(Number(draftPayload.revision) || 0)),
              scene: draftPayload.scene ?? null,
              updatedAt: draftPayload.updatedAt ?? null,
            },
          }
        } catch (loadError: any) {
          return {
            ok: false,
            error: {
              status: typeof loadError?.status === 'number' ? loadError.status : undefined,
              detail: loadError?.payload?.detail ?? loadError?.detail,
              message: loadError?.message || '草稿载入失败。',
              name: loadError?.name,
            },
          }
        }
      },
      put: async (saveRequest) => {
        let requestRevision = saveRequest.revision
        const putOnce = async (interactionConfirmation: string) => {
          const sentRevision = requestRevision
          const savedPayload = await fetchStudioApiWithTimeout(
            runtime,
            '/studio3d',
            {
              method: 'PUT',
              hbLogContext: { phase: 'studio-save' },
              headers: {
                'X-Studio-Wall-Arcs': '1',
                'X-Studio-Curtain-Arcs': '1',
                'X-Studio-Height-Bases': '1',
                'X-Studio-Curtain-Bends': '1',
              },
              body: JSON.stringify({
                revision: sentRevision,
                scene: saveRequest.scene,
                interactionConfirmation,
              }),
            },
            STUDIO_SAVE_TIMEOUT_MS,
          )
          if (
            !savedPayload ||
            typeof savedPayload !== 'object' ||
            !savedPayload.scene ||
            savedPayload.revision !== sentRevision + 1
          ) {
            throw new Error('户型保存回执无效。')
          }
          return savedPayload
        }
        const putWithVerify = async (interactionConfirmation: string) => {
          try {
            return await putOnce(interactionConfirmation)
          } catch (putError: any) {
            const status = typeof putError?.status === 'number' ? putError.status : undefined
            const statusIsDefinitive =
              status !== undefined && status !== 408 && status !== 425 && status !== 429 && status < 500
            const canVerify = !statusIsDefinitive && navigator.onLine !== false && !runtime.appCtx.isPageSuspended
            if (!canVerify) throw putError
            // 响应丢失/超时：可能是服务端已落盘但回执没收到。重新 GET 核对服务器上的 revision 与场景。
            runtime.showSaveState('正在核对保存结果…', 'saving')
            let verifiedPayload: any = null
            try {
              verifiedPayload = await loadCheckedStudioDraft(runtime)
            } catch {
              verifiedPayload = null
            }
            // 忽略 lightRegionOverrides：保存期间共享柔光 PATCH 并发推进覆盖时，仍能确认本次保存已落盘。
            const savedOnServer =
              !!verifiedPayload &&
              matchesStudioWrite({ revision: requestRevision, scene: saveRequest.scene }, verifiedPayload)
            if (!savedOnServer) throw putError
            return verifiedPayload
          }
        }
        const originalConfirmation = saveRequest.interactionConfirmation || ''
        try {
          let savedPayload: any
          try {
            savedPayload = await putWithVerify(originalConfirmation)
          } catch (putError: any) {
            const status = typeof putError?.status === 'number' ? putError.status : undefined
            if (status !== 409) throw putError
            // 首次 409：若服务器只推进了共享柔光范围，采纳最新 revision 作为保存基线后重试一次。
            let latestPayload: any = null
            try {
              latestPayload = await loadCheckedStudioDraft(runtime)
            } catch {
              latestPayload = null
            }
            const previousBaselineScene = runtime.appCtx.loadedDraft?.scene ?? runtime.studioDocumentStore.getDocument()
            if (!latestPayload || !savedLightRangesOnlyChanged(previousBaselineScene, latestPayload.scene))
              throw putError
            adoptSharedLightRangeBaseline(runtime, latestPayload)
            requestRevision = Math.max(0, Math.trunc(Number(latestPayload.revision) || 0))
            savedPayload = await putWithVerify(originalConfirmation)
          }
          return {
            ok: true,
            payload: {
              revision: Math.max(0, Math.trunc(Number((savedPayload as any).revision) || 0)),
              scene: (savedPayload as any).scene ?? saveRequest.scene,
              updatedAt: (savedPayload as any).updatedAt ?? null,
            },
          }
        } catch (saveError: any) {
          const failureDetail = saveError?.payload?.detail ?? saveError?.detail
          const status = typeof saveError?.status === 'number' ? saveError.status : undefined
          return {
            ok: false,
            error: {
              status,
              detail: failureDetail,
              message: saveError?.message || '保存失败。',
              name: saveError?.name,
            },
          }
        }
      },
      beacon: (beaconRequest) =>
        runtime.studioDraftRepository.beacon ? runtime.studioDraftRepository.beacon(beaconRequest) : false,
    },
    timers: {
      setTimeout: (timerHandler, delayMs) => window.setTimeout(timerHandler, delayMs),
      clearTimeout: (timerHandle) => window.clearTimeout(timerHandle),
    },
    isEmbedded: () => runtime.isEmbeddedStage,
    isPageSuspended: () => !!runtime.appCtx.isPageSuspended,
    isOnline: () => navigator.onLine !== false,
    getScene: () => (runtime.appCtx.loadedDraft ? runtime.getLocalSaveRevision() : null),
    exportLocalCopy: (localScene) => {
      runtime.downloadStudioLocalCopy(localScene)
    },
    onStateChange: runtime.applyStudioSaveState,
  })
  return runtime.studioSaveStore
}

/** PUT 成功：document store 已 applySaved，把 appCtx.loadedDraft 对齐成服务器返回的 revision/scene。 */
export function syncDraftPayloadAfterSave(runtime: StudioAppRuntime): void {
  runtime.appCtx.loadedDraft = {
    ...(runtime.appCtx.loadedDraft || {}),
    revision: runtime.studioDocumentStore.getLoadedRevision(),
    scene: runtime.studioDocumentStore.getDocument(),
  }
}

/** 409 冲突：取服务器最新版本并打开三出口对话框（GET 失败也打开，载入按钮会重取）。 */
export async function recordSaveConflictFromServer(runtime: StudioAppRuntime): Promise<void> {
  try {
    const latestConflictPayload = await loadCheckedStudioDraft(runtime)
    runtime.recordSaveConflict(
      latestConflictPayload,
      runtime.getLocalSaveRevision(),
      runtime.studioDocumentStore.getLoadedRevision(),
    )
  } catch (conflictLoadFailure: any) {
    runtime.recordSaveConflict(null, runtime.getLocalSaveRevision(), runtime.studioDocumentStore.getLoadedRevision())
    window.HomeOSLog?.error!(conflictLoadFailure, { phase: 'studio-save-conflict-load' })
  }
}

/** 统一收尾：成功同步 loadedDraft；冲突开对话框；428 先确认交互清理；失败只 toast 一次。 */
export async function settleStudioSaveResult(runtime: StudioAppRuntime, saveResult: FlushResult): Promise<FlushResult> {
  const saveStore = runtime.getStudioSaveStore()
  if (saveResult.ok) {
    const previousLightRegionOverrides = runtime.appCtx.loadedDraft?.scene?.lightRegionOverrides
    runtime.syncDraftPayloadAfterSave()
    runtime.appCtx.pendingConflict = null
    // 保存成功回执若改动了柔光覆盖（例如核对时合并了并发共享 PATCH），立刻刷新 3D 预览与逐灯状态。
    if (
      JSON.stringify(previousLightRegionOverrides) !==
      JSON.stringify(runtime.appCtx.loadedDraft?.scene?.lightRegionOverrides)
    ) {
      applySharedLightRangeUpdate(runtime)
    }
    return saveResult
  }
  if (saveResult.reason === 'conflict') {
    await runtime.recordSaveConflictFromServer()
    return saveResult
  }
  if (saveResult.reason === 'confirmation-required') {
    const pendingConfirmation = saveStore.getState().pendingConfirmation
    const confirmationDetail = {
      code: 'STUDIO3D_INTERACTION_CONFIRMATION',
      token: pendingConfirmation?.token || saveResult.token,
      message: pendingConfirmation?.message || '',
      impacts: pendingConfirmation?.impacts ?? null,
      projects: pendingConfirmation?.projects ?? null,
    }
    const shouldConfirmCleanup = await resolveInteractionCleanup(
      confirmationDetail,
      runtime.undoStudioHistory,
      runtime.showToast,
    )
    if (!shouldConfirmCleanup) {
      saveStore.cancelConfirmation()
      runtime.showSaveState('删除未确认，尚未保存', 'error')
      return { ok: false, reason: 'blocked' }
    }
    return runtime.settleStudioSaveResult(await saveStore.confirmInteraction(confirmationDetail.token))
  }
  if (saveResult.reason === 'fatal') {
    runtime.showToast(saveResult.error?.message || '3D 草稿保存失败。', 'error')
  } else if (saveResult.reason === 'retry-scheduled' && saveStore.getState().attempt === 1) {
    runtime.showToast(saveResult.error?.message || '3D 草稿保存失败，稍后自动重试。', 'error')
  }
  return saveResult
}

/** 退出保存要等交互结束（拖拽 / 画墙期间的场景快照不稳定）。 */
export async function waitForStudioInteractionIdle(runtime: StudioAppRuntime): Promise<void> {
  if (!runtime.isInteractionBusy()) return
  await new Promise<void>((resolve) => runtime.exitWaiterResolvers.add(resolve))
}

export async function flushStudioSaveOnce(
  runtime: StudioAppRuntime,
  saveTrigger: 'autosave' | 'exit' | 'overwrite',
): Promise<FlushResult> {
  const saveStore = runtime.getStudioSaveStore()
  if (saveTrigger === 'exit') {
    await runtime.waitForStudioInteractionIdle()
    // 等待交互期间用户可能已取消退出：不要再偷偷保存一次。
    if (!runtime.studioExitDialogElement.open) return { ok: false, reason: 'deferred' }
    return runtime.settleStudioSaveResult(await saveStore.requestExit())
  }
  const rawResult =
    saveTrigger === 'overwrite' ? await saveStore.resolveConflictOverwrite() : await saveStore.flushNow()
  return runtime.settleStudioSaveResult(rawResult)
}

/** 初载失败（boot 的 GET 抛错）：进入只读，横幅提示重试 / 导出本地副本，不谎报待保存。 */
export function notifyStudioDraftLoadFailure(runtime: StudioAppRuntime, loadError: any): void {
  if (runtime.isEmbeddedStage) return
  runtime.studioDraftReadonly = true
  runtime.getStudioSaveStore().markLoadFailed({
    status: typeof loadError?.status === 'number' ? loadError.status : undefined,
    detail: loadError?.payload?.detail ?? loadError?.detail,
    message: loadError?.message || '草稿载入失败。',
  })
  // boot 的 catch 会随后写「载入失败」，这里补一次只读状态，确保最终文案是只读。
  window.setTimeout(() => {
    runtime.isStudioDraftReadonly() && runtime.showSaveState('只读：草稿载入失败', 'error')
  }, 0)
}

export async function retryStudioDraftLoad(runtime: StudioAppRuntime): Promise<void> {
  try {
    const latestDraftPayload = await loadCheckedStudioDraft(runtime)
    await runtime.applyLoadedDraft(latestDraftPayload)
    runtime.getStudioSaveStore().acceptLoaded()
    runtime.studioDraftReadonly = false
    runtime.hideStudioReadonlyBanner()
    runtime.showSaveState('已自动保存', 'saved')
    runtime.showToast('草稿已重新载入。', 'success')
  } catch (retryFailure: any) {
    runtime.notifyStudioDraftLoadFailure(retryFailure)
    runtime.showToast(retryFailure?.message || '草稿载入失败，可稍后重试。', 'error')
  }
}

export async function flushStudioSaveBeforeTeardown(runtime: StudioAppRuntime): Promise<void> {
  if (runtime.isEmbeddedStage || runtime.appCtx.isLeavingStudio || runtime.isStudioDraftReadonly()) return
  const pendingSaveStore = runtime.studioSaveStore
  if (!pendingSaveStore) return
  if (!pendingSaveStore.hasUnsavedChanges() && !pendingSaveStore.getState().isSaveInFlight) return
  try {
    await pendingSaveStore.requestExit()
  } catch (flushFailure: any) {
    window.HomeOSLog?.error!(flushFailure, { phase: 'studio-teardown-save' })
    // 用户必须看得到：此前只写日志就继续 teardown，这一轮编辑直接消失且毫无提示。
    shellNotify(String(flushFailure?.message || '户型保存失败，本次修改可能未落盘'), 'error')
    // 必须向上抛：让调用方（StudioView 的 teardown 链）知道这次保存没成功，而不是当作已落盘静默释放实例。
    throw flushFailure
  }
}

export function showToast(_runtime: StudioAppRuntime, toastMessage: any, toastKind = '') {
  // 走外壳 chrome toast（App 根挂载的 VNotification），不再操作本页 .toast DOM。
  shellNotify(String(toastMessage ?? ''), String(toastKind ?? ''))
}

export function showSaveState(runtime: StudioAppRuntime, saveStateText: any, saveStateKind = '') {
  runtime.saveStateElement.className = ('save-state ' + saveStateKind).trim()
  runtime.saveStateElement.replaceChildren(
    domElement(document, 'i'),
    document.createTextNode(String(saveStateText ?? '')),
  )
  const mapped =
    saveStateKind === 'saving'
      ? 'saving'
      : saveStateKind === 'error'
        ? 'error'
        : saveStateKind === 'saved'
          ? 'saved'
          : saveStateText?.includes?.('未保存') || saveStateKind === 'saving'
            ? 'dirty'
            : 'idle'
  patchStudioFacadeState({
    dirty: facadeDirtyForSaveState(runtime.studioDocumentStore?.isDirty() === true, mapped),
    saveState: mapped as any,
    history: {
      canUndo: runtime.historyUndoDepth() > 0,
      canRedo: runtime.historyRedoDepth() > 0,
      undoDepth: runtime.historyUndoDepth(),
      redoDepth: runtime.historyRedoDepth(),
    },
    activeTool: runtime.appCtx.activeToolName,
  })
}

export function markDocumentDirty(runtime: StudioAppRuntime) {
  if (runtime.isEmbeddedStage) {
    runtime.pendingHistoryScene = null
    return
  }
  if (runtime.isStudioDraftReadonly()) {
    runtime.pendingHistoryScene = null
    runtime.showSaveState('只读：草稿载入失败，修改不会保存', 'error')
    return
  }
  // C5：编辑真正落地时才把编辑前快照 diff 成 DocumentPatch 入栈。
  runtime.flushPendingHistory()
  syncCourtyardGates(runtime.appCtx.studioState.items, runtime.getPixelsPerMeter() || 100)
  runtime.appCtx.isExporting = false
  runtime.appCtx.localSaveRevision += 1
  runtime.appCtx.firstLocalChangeAt ??= Date.now()
  runtime.appCtx.lastLocalChangeAt = Date.now()
  // C3：版本权威在 document store；marked 不产生补丁，但必须让 isDirty 为真。
  runtime.studioDocumentStore.markWholeDocumentDirty()
  runtime.getStudioSaveStore().markDirty()
  runtime.showSaveState('有未保存修改', 'saving')
  runtime.scheduleAutosave()
  refreshStepChecklist(runtime.appCtx)
}

/** 自动保存调度：宿主只保留闸门，防抖 / 首次 15s 兜底 / 退避重试全部交给 save-store。 */
export function scheduleAutosave(runtime: StudioAppRuntime, explicitDelayMs?: number) {
  const pendingSaveStore = runtime.studioSaveStore
  if (
    runtime.isEmbeddedStage ||
    runtime.appCtx.isPageSuspended ||
    navigator.onLine === false ||
    !runtime.appCtx.loadedDraft ||
    runtime.isStudioDraftReadonly() ||
    !pendingSaveStore ||
    !runtime.studioDocumentStore.isDirty() ||
    pendingSaveStore.getState().isSaveInFlight ||
    pendingSaveStore.getState().status === 'conflict' ||
    pendingSaveStore.getState().status === 'blocked' ||
    runtime.studioExitDialogElement.open
  )
    return
  if (document.hidden && pendingSaveStore.getState().nextRetryAt !== null) return
  pendingSaveStore.scheduleAutosave(explicitDelayMs)
}

/** 交互（平面拖拽 / 渲染抑制 / 庭院绘制）结束后：释放退出等待者，并补一次被推迟的自动保存。 */
export function handleInteractionEnded(runtime: StudioAppRuntime) {
  if (!runtime.isInteractionBusy()) {
    for (const exitWaiter of runtime.exitWaiterResolvers) exitWaiter()
    runtime.exitWaiterResolvers.clear()
    runtime.appCtx.isInteractionDeferredSave &&
      ((runtime.appCtx.isInteractionDeferredSave = false), runtime.scheduleAutosave())
  }
}

export function isInteractionBusy(runtime: StudioAppRuntime) {
  return runtime.appCtx.isWindowHidden || runtime.appCtx.isRenderSuppressed || !!runtime.planPainter?.isDragging?.()
}

/** 退出前的未保存判定：以 save-store / document-store 为权威；只读载入失败时不谎报待保存。 */
export function hasUnsavedChanges(runtime: StudioAppRuntime) {
  const pendingSaveStore = runtime.studioSaveStore
  const saveState = pendingSaveStore?.getState()
  return (
    runtime.appCtx.isExportPresetDirty ||
    !!runtime.appCtx.marqueeBox?.moved ||
    !!runtime.planPainter?.hasPendingChange?.() ||
    !!(
      pendingSaveStore &&
      (pendingSaveStore.hasUnsavedChanges() || saveState?.isSaveInFlight || saveState?.status === 'conflict')
    )
  )
}

export function refreshExitDialogButtons(runtime: StudioAppRuntime) {
  const isSavingNow = !!runtime.appCtx.isSaveInFlight || !!runtime.studioSaveStore?.getState().isSaveInFlight
  runtime.studioExitSaveButton.disabled = runtime.appCtx.isExitSaveInFlight
  runtime.studioExitDiscardButton.disabled = isSavingNow || runtime.appCtx.isExitSaveInFlight
  runtime.studioExitSaveButton.textContent = runtime.appCtx.isExitSaveInFlight ? '正在保存…' : '保存并退出'
}

/** 「继续编辑」/ Esc：作废当前退出请求，释放等待者并关闭对话框。 */
export function closeExitDialog(runtime: StudioAppRuntime) {
  runtime.appCtx.exitSaveRequestId += 1
  runtime.appCtx.isExitSaveInFlight = false
  for (const exitWaiter of runtime.exitWaiterResolvers) exitWaiter()
  runtime.exitWaiterResolvers.clear()
  runtime.studioExitDialogElement.close()
  runtime.refreshExitDialogButtons()
  runtime.scheduleAutosave()
}

/** 「不保存并退出」：标记离开状态并跳转回编辑器。 */
export function leaveStudio(runtime: StudioAppRuntime) {
  runtime.appCtx.isLeavingStudio = true
  window.clearTimeout(runtime.appCtx.autosaveTimeoutId)
  runtime.appCtx.autosaveTimeoutId = null
  navigateInShell(runtime.studioBackLinkElement.href)
}

/** 立即保存（自动保存 / 退出 / 手动保存共用）：闸门在本文件，状态机与退避在 save-store。在途 PUT 由 save-store 去重；409 / 428 的结果统一在 settleStudioSaveResult 里处理。 */
export async function flushAutosave(runtime: StudioAppRuntime): Promise<void> {
  if (
    runtime.isEmbeddedStage ||
    runtime.appCtx.isPageSuspended ||
    !runtime.appCtx.loadedDraft ||
    runtime.isStudioDraftReadonly()
  )
    return
  if (runtime.isInteractionBusy()) {
    runtime.appCtx.isInteractionDeferredSave = true
    return
  }
  runtime.appCtx.isInteractionDeferredSave = false
  window.clearTimeout(runtime.appCtx.autosaveTimeoutId)
  runtime.appCtx.autosaveTimeoutId = null
  try {
    await runtime.flushStudioSaveOnce('autosave')
  } finally {
    for (const saveWaiter of runtime.saveWaiterResolvers) saveWaiter()
    runtime.saveWaiterResolvers.clear()
    runtime.scheduleAutosave()
  }
}

/** C4 —— 场景同步接线（task-11）。轮询只读运行时快照 `appCtx.studioProject`，**绝不读写** `loadedDraft` / document-store 的`loadedRevision` / `dirty`：非全量推送只就地更新楼层内容、baseLighting 与楼层名。 */
export function sceneSyncFlushIsDirty(runtime: StudioAppRuntime): boolean {
  if (runtime.studioDocumentStore.isDirty()) return true
  const runtimeSaveStore = runtime.studioSaveStore
  return !!runtimeSaveStore && (runtimeSaveStore.hasUnsavedChanges() || runtimeSaveStore.getState().isSaveInFlight)
}

export async function flushSceneSyncRuntime(runtime: StudioAppRuntime): Promise<'saved' | 'conflict' | 'failed'> {
  try {
    const sceneSyncFlushResult = await runtime.flushStudioSaveOnce('autosave')
    if (sceneSyncFlushResult.ok) return 'saved'
    return sceneSyncFlushResult.reason === 'conflict' || sceneSyncFlushResult.reason === 'confirmation-required'
      ? 'conflict'
      : 'failed'
  } catch (sceneSyncFlushError: any) {
    window.HomeOSLog?.error!(sceneSyncFlushError, { phase: 'studio-scene-sync-flush' })
    return 'failed'
  }
}

export function currentSceneSyncSinceKey(runtime: StudioAppRuntime): string {
  if (runtime.sceneSyncSinceKey !== null) return runtime.sceneSyncSinceKey
  return typeof runtime.appCtx.loadedDraft?.syncKey === 'string' ? runtime.appCtx.loadedDraft.syncKey : ''
}

export function rememberSceneSyncKey(runtime: StudioAppRuntime, sceneUpdateResponse: any): void {
  if (typeof sceneUpdateResponse?.syncKey === 'string' && sceneUpdateResponse.syncKey)
    runtime.sceneSyncSinceKey = sceneUpdateResponse.syncKey
}

/** 非全量同步后就地刷新派生视图（不触碰保存版本线）。 */
export function refreshAfterSceneSyncOutcome(runtime: StudioAppRuntime, sceneSyncOutcome: SceneSyncOutcome) {
  if (sceneSyncOutcome.kind === 'merge-floors') {
    if (sceneSyncOutcome.floorIds.length > 0) {
      const activeFloorRecord = runtime.getActiveFloor()
      if (activeFloorRecord && sceneSyncOutcome.floorIds.includes(activeFloorRecord.id))
        runtime.appCtx.studioState = activeFloorRecord.scene
      runtime.syncFloorGroups(new Set(sceneSyncOutcome.floorIds))
      Promise.allSettled(runtime.preloadDefaultModels())
      runtime.refreshSelection()
      runtime.refreshPreviewScene()
      runtime.refreshScopeItems()
    }
    if (sceneSyncOutcome.lighting) runtime.refreshSceneSyncLightingDerived?.()
  } else if (sceneSyncOutcome.kind === 'lighting-only') {
    if (sceneSyncOutcome.lighting) runtime.refreshSceneSyncLightingDerived?.()
  }
  if (
    (sceneSyncOutcome.kind === 'metadata-only' ||
      sceneSyncOutcome.kind === 'lighting-only' ||
      sceneSyncOutcome.kind === 'merge-floors') &&
    sceneSyncOutcome.floorNameChanges.length > 0
  )
    runtime.renderFloorList()
}

export async function fetchStudioApi(
  runtime: StudioAppRuntime,
  apiPath: any,
  requestOptions: StudioApiRequestOptions = {},
  responsePromise: any = null,
) {
  if (runtime.isEmbeddedStage && requestOptions.method && requestOptions.method !== 'GET')
    throw new Error('交互户型为只读视图。')
  const httpResponse = await (responsePromise ||
      fetch('/api/v1' + apiPath, {
        cache: 'no-store',
        ...requestOptions,
        headers: requestOptions.body
          ? {
              'Content-Type': 'application/json',
              ...(requestOptions.headers || {}),
            }
          : requestOptions.headers,
      })),
    responseTextBody = httpResponse.status === 204 ? '' : await httpResponse.text()
  let errorBody: any = null
  if (responseTextBody)
    try {
      errorBody = JSON.parse(responseTextBody)
    } catch {
      errorBody = null
    }
  if (httpResponse.status === 401) {
    navigateInShell('/login?next=' + encodeURIComponent(window.location.pathname))
    const authApiError = new runtime.StudioApiError('登录状态已失效。', httpResponse.status, errorBody)
    throw window.HomeOSLog?.linkError!(authApiError, httpResponse)! || authApiError
  }
  if (httpResponse.status === 403 && errorBody?.detail?.code === 'LICENSE_RESTRICTED') {
    navigateInShell('/activate')
    const floorplanApiError = new runtime.StudioApiError('当前授权无法使用户型图绘制。', httpResponse.status, errorBody)
    throw window.HomeOSLog?.linkError!(floorplanApiError, httpResponse)! || floorplanApiError
  }
  if (!httpResponse.ok) {
    const errorDetail = errorBody?.detail,
      apiError = new runtime.StudioApiError(
        typeof errorDetail == 'string'
          ? errorDetail
          : errorDetail?.message || '请求失败（HTTP ' + httpResponse.status + '）',
        httpResponse.status,
        errorBody,
      )
    throw window.HomeOSLog?.linkError!(apiError, httpResponse)! || apiError
  }
  return errorBody
}

export function syncStudioHistoryFacade(runtime: StudioAppRuntime) {
  patchStudioFacadeState({
    history: buildStudioHistoryPatch(runtime.historyUndoDepth(), runtime.historyRedoDepth()),
    activeTool: runtime.appCtx.activeToolName,
  })
}

/** 复制 / 粘贴按钮的可用性。 */
export function syncStudioClipboardFacade(runtime: StudioAppRuntime) {
  const canCopy = runtime.collectSelectedPlanItems().length > 0
  const canPaste = runtime.appCtx.clipboardItems.length > 0
  const currentClipboard = getStudioFacadeState().clipboard
  if (currentClipboard?.canCopy === canCopy && currentClipboard?.canPaste === canPaste) return
  patchStudioFacadeState({ clipboard: { canCopy, canPaste } })
}

/** 撤销 / 重做：先 canApply 再出栈；失败不出栈，应用失败由历史 store 压回并回调提示。 */
export function historyFailureMessage(_runtime: StudioAppRuntime, direction: 'undo' | 'redo', reason: string): string {
  const historyActionName = direction === 'undo' ? '撤销' : '重做'
  return reason === 'not-applicable'
    ? '无法' + historyActionName + '：该操作与后续改动冲突（例如合并墙上新增了门窗或栏杆）。'
    : historyActionName + '失败：历史状态已失效，未做修改。'
}

export async function undoStudioHistory(runtime: StudioAppRuntime) {
  await runtime.applyStudioHistoryDirection('undo')
}

export async function redoStudioHistory(runtime: StudioAppRuntime) {
  await runtime.applyStudioHistoryDirection('redo')
}

export async function applyStudioHistoryDirection(runtime: StudioAppRuntime, direction: 'undo' | 'redo') {
  const historyStore = runtime.studioHistoryStore
  if (!historyStore) return
  if (runtime.isStudioDraftReadonly()) {
    runtime.showToast('只读：草稿载入失败，无法撤销 / 重做。', 'error')
    return
  }
  runtime.pendingHistoryScene = null
  // 补丁是在 `undo()` / `redo()` 内部就地应用的，所以「改前」必须提前拍快照，否则撤销重做只能保守地整屏重建（`historyChangePreviewScope` 需要前后两份场景）。
  const previousScene = captureHistoryScene(runtime)
  const historyResult = direction === 'undo' ? historyStore.undo() : historyStore.redo()
  if (!historyResult.ok) {
    if (historyResult.reason !== 'empty')
      runtime.showToast(runtime.historyFailureMessage(direction, historyResult.reason), 'warning')
    runtime.syncStudioHistoryFacade()
    return
  }
  runtime.refreshAfterHistoryChange(historyResult.entry.patch, previousScene)
  runtime.syncStudioHistoryFacade()
}

/** 撤销 / 重做前的场景快照；克隆失败时返回 null，调用方退回整屏重建。 */
function captureHistoryScene(runtime: StudioAppRuntime): Record<string, unknown> | null {
  const scene = runtime.appCtx.studioState
  if (!scene) return null
  try {
    return structuredClone(scene) as unknown as Record<string, unknown>
  } catch {
    return null
  }
}

/** 补丁影响到的楼层 id（batch 递归展开），用于刷新楼层缩略图与楼层组。 */
export function collectPatchFloorIds(
  runtime: StudioAppRuntime,
  documentPatch: DocumentPatch,
  affectedFloorIds = new Set<string>(),
): Set<string> {
  if (documentPatch.kind === 'batch') {
    for (const nestedPatch of documentPatch.patches) runtime.collectPatchFloorIds(nestedPatch, affectedFloorIds)
    return affectedFloorIds
  }
  if (documentPatch.floorId) affectedFloorIds.add(documentPatch.floorId)
  return affectedFloorIds
}

/** 合并墙保护：撤销会改写活动楼层的墙，而当前墙上已有新增门窗 / 栏杆时判定不可应用。 */
export function canApplyHistoryPatch(runtime: StudioAppRuntime, documentPatch: DocumentPatch): boolean {
  try {
    const currentProject = runtime.appCtx.studioProject
    if (!currentProject || !canApplyDocumentPatch(currentProject, documentPatch)) return false
    const targetProject = structuredClone(currentProject)
    if (!applyDocumentPatch(targetProject, documentPatch)) return false
    const activeFloor = runtime.getActiveFloor()
    const targetFloor = targetProject.floors?.find(
      (floorRecord: any) => floorRecord.id === (activeFloor?.id ?? runtime.appCtx.activeFloorId),
    )
    if (!activeFloor?.scene || !targetFloor?.scene) return true
    const targetWallById = new Map<string, any>(
      (targetFloor.scene.walls || []).map((targetWall: any) => [targetWall.id, targetWall]),
    )
    const changedWallIds = new Set<string>()
    for (const currentWall of activeFloor.scene.walls || []) {
      const targetWall = targetWallById.get(currentWall?.id)
      if (
        targetWall &&
        (targetWall.start?.x !== currentWall.start?.x ||
          targetWall.start?.y !== currentWall.start?.y ||
          targetWall.end?.x !== currentWall.end?.x ||
          targetWall.end?.y !== currentWall.end?.y)
      )
        changedWallIds.add(currentWall.id)
    }
    if (!changedWallIds.size) return true
    for (const attachmentKey of ['windows', 'doors', 'railings']) {
      const targetAttachmentIds = new Set(
        (targetFloor.scene[attachmentKey] || []).map((attachmentRecord: any) => attachmentRecord.id),
      )
      if (
        (activeFloor.scene[attachmentKey] || []).some(
          (attachmentRecord: any) =>
            changedWallIds.has(attachmentRecord.wallId) && !targetAttachmentIds.has(attachmentRecord.id),
        )
      )
        return false
    }
    return true
  } catch {
    return false
  }
}

/** 历史补丁已就地改完文档，这里只同步运行时派生视图（活动楼层场景 / 旋转 / 预览 / 楼层组）。 */
export function refreshAfterHistoryChange(
  runtime: StudioAppRuntime,
  documentPatch: DocumentPatch,
  previousScene?: Record<string, unknown> | null,
) {
  const affectedFloorIds = runtime.collectPatchFloorIds(documentPatch)
  const activeFloor = runtime.getActiveFloor()
  if (activeFloor && affectedFloorIds.has(activeFloor.id)) {
    runtime.appCtx.studioState = activeFloor.scene
    runtime.appCtx.planView.rotation =
      runtime.appCtx.studioState?.settings?.planViewRotation ?? runtime.appCtx.planView.rotation
  }
  runtime.selectStudioTool('select')
  runtime.refreshSelection()
  runtime.refreshPreviewScene()
  runtime.refreshScopeItems(resolveHistoryPreviewScope(runtime, previousScene))
  void runtime.loadBackgroundImage()
  runtime.syncFloorGroups(affectedFloorIds)
  runtime.renderFloorList()
  runtime.markDocumentDirty()
}

/** 撤销 / 重做需要重绘的作用域；快照缺失或判定失败时保守返回 `'all'`。 */
function resolveHistoryPreviewScope(
  runtime: StudioAppRuntime,
  previousScene?: Record<string, unknown> | null,
): PreviewScope {
  const nextScene = runtime.appCtx.studioState as unknown as Record<string, unknown> | undefined
  if (!previousScene || !nextScene) return 'all'
  try {
    const options = previewScopeOptions(runtime)
    return historyChangePreviewScope(previousScene, nextScene, {
      itemScope: (item) => itemPreviewScope(item, options),
      selectionScope: () => runtime.getCurrentPreviewScope(),
    })
  } catch {
    return 'all'
  }
}

export function validateSelectionChange(runtime: StudioAppRuntime, placementChange: any) {
  const pixelsPerMeter = runtime.getPixelsPerMeter() || 100,
    currentScene = runtime.appCtx.studioState as any,
    placementError =
      validatePlacementChange(placementChange, runtime.appCtx.studioState, pixelsPerMeter) ||
      validateLevelsScene(
        currentScene.floorRegions || [],
        placementChange || currentScene,
        currentScene,
        pixelsPerMeter,
      )
  return placementError
    ? (runtime.showToast(placementError, 'error'),
      runtime.appCtx.selectedItem && !runtime.getSelectedObject() && runtime.refreshSelection(),
      (runtime.appCtx.selectedItems = runtime.appCtx.selectedItems.filter(
        (selectionEntry: any) =>
          selectionEntry.kind !== 'item' ||
          runtime.appCtx.studioState.items.some((selectedItemMatch) => selectedItemMatch.id === selectionEntry.id),
      )),
      false)
    : true
}

/** 编辑前快照：同一楼层只保留最早一份（一次操作 = 一个事务）；切楼层后按新楼层重挂。 */
export function primeHistorySnapshot(runtime: StudioAppRuntime, snapshotScene: any = undefined) {
  const floorId = runtime.getActiveFloor()?.id ?? runtime.appCtx.activeFloorId
  if (!floorId) return
  if (runtime.pendingHistoryScene?.floorId === floorId) return
  runtime.pendingHistoryScene = {
    floorId,
    scene: snapshotScene === undefined ? runtime.captureUndoSnapshot() : snapshotScene,
  }
}

export function deselectAll(runtime: StudioAppRuntime) {
  runtime.primeHistorySnapshot()
}

export function applyPlacementChange(runtime: StudioAppRuntime, undoSnapshot: any) {
  runtime.primeHistorySnapshot(undoSnapshot)
}

/** markDocumentDirty 时把「编辑前快照 → 当前文档」的差异记成一条历史；纯选择没有 diff 条目。 */
export function flushPendingHistory(runtime: StudioAppRuntime) {
  const pendingSnapshot = runtime.pendingHistoryScene
  runtime.pendingHistoryScene = null
  const historyStore = runtime.studioHistoryStore
  if (!pendingSnapshot || !historyStore) return
  const currentProject = runtime.appCtx.studioProject
  if (!currentProject?.floors?.some((floorRecord: any) => floorRecord.id === pendingSnapshot.floorId)) return
  let beforeDocument: any
  try {
    beforeDocument = structuredClone(currentProject)
  } catch {
    return
  }
  const beforeFloor = beforeDocument.floors.find((floorRecord: any) => floorRecord.id === pendingSnapshot.floorId)
  if (!beforeFloor) return
  beforeFloor.scene = pendingSnapshot.scene
  const documentPatch = diffDocumentPatches(beforeDocument, currentProject)
  if (!documentPatch) return
  historyStore.record(documentPatch, describeDocumentPatch(documentPatch))
  runtime.syncStudioHistoryFacade()
}

/** `persistence` 域的对外出口：本目录各文件的导出在此汇总。域内文件之间仍直接相对 import，不经 barrel（避免环与无谓的间接层）。 */

/** Q03：首帧后闲时对近场 lite→full（聚焦类型若有则优先）。从 `scene-layers-and-floor-build.ts` 的 waitForSceneReady 拆出。 */

type NearbyUpgradeRuntime = {
  /** 嵌入舞台（仪表盘里的 3D）走「近场升级」；编辑器否则走「全量升级」。 */
  isEmbeddedStage?: boolean
  appCtx: {
    selectedItems?: unknown[]
    scheduleNearbyModelUpgrades?: (() => void) | null
  }
  externalModelRegistry?: {
    modelTypeForItem?: (item: unknown) => string | null | undefined
    upgradeModelsNearCamera?: (opts: {
      camera: unknown
      root: unknown
      nearDistance: number
      maxUpgrades: number
      focusTypes: string[]
    }) => Promise<string[] | void> | undefined
    /** 编辑器：把场景里用到的模型全部升 full（分批）。 */
    upgradeAllModelsInScene?: (opts?: {
      root?: unknown
      batchSize?: number
      isStillWanted?: () => boolean
    }) => Promise<string[] | void> | undefined
  }
  requestSceneRebuild?: (opts: { force: boolean; externalModelsOnly: boolean; scope: string }) => void
}

/** 绑定模型变体升级调度；并把同一函数挂到 appCtx 供「运动静止后」复用。 */
export function scheduleNearbyModelUpgradesAfterReady(params: {
  runtime: NearbyUpgradeRuntime
  isSceneStable: () => boolean
  camera: unknown
  sceneRoot: unknown
}): void {
  const { runtime, isSceneStable, camera, sceneRoot } = params
  const registry = runtime.externalModelRegistry
  // `?models=full` / `?models=lite` 强制两档：调画质时不必改代码（与 `?dpr-cap` 同风格）。
  const modelsFlag = (urlFlag('models') || '').toLowerCase()
  const isEditorMode = modelsFlag === 'full' || (modelsFlag !== 'lite' && runtime.isEmbeddedStage !== true)
  const idleCycle = (callback: () => void) => {
    const idleWindow = globalThis.window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
    }
    if (typeof idleWindow?.requestIdleCallback === 'function')
      idleWindow.requestIdleCallback(callback, { timeout: 4000 })
    else globalThis.window?.setTimeout?.(callback, 400)
  }
  const rebuildItems = () => runtime.requestSceneRebuild?.({ force: true, externalModelsOnly: true, scope: 'items' })

  /** 编辑器：一轮升几个，没有新的就停；期间场景变了（重新构建）也停。 */
  const upgradeEditorModels = () => {
    if (!isSceneStable()) return
    registry
      ?.upgradeAllModelsInScene?.({ root: sceneRoot, batchSize: 3, isStillWanted: isSceneStable })
      ?.then?.((upgraded: string[] | void) => {
        if (!upgraded?.length) return
        rebuildItems()
        // 还有剩的就继续下一轮 idle；`isSceneStable` 会在重建期间返回 false，自动收口。
        idleCycle(upgradeEditorModels)
      })
  }

  const scheduleNearbyUpgrades = () => {
    if (!isSceneStable()) return
    if (isEditorMode) return upgradeEditorModels()
    const focusTypes = (runtime.appCtx.selectedItems || [])
      .map((item) => registry?.modelTypeForItem?.(item))
      .filter(Boolean) as string[]
    registry
      ?.upgradeModelsNearCamera?.({
        camera,
        root: sceneRoot,
        nearDistance: 4,
        maxUpgrades: 2,
        focusTypes,
      })
      ?.then?.((upgraded: string[] | void) => {
        upgraded?.length && rebuildItems()
      })
  }
  idleCycle(scheduleNearbyUpgrades)
  runtime.appCtx.scheduleNearbyModelUpgrades = scheduleNearbyUpgrades
}
