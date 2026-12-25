import { StudioAppRuntime } from '../app/runtime/contract'
import { markReleasingDeferredModels, setExternalModelLoadsDeferred } from '@/studio/shared/window-contract'
import { ALL_ITEM_MODELS } from '../loaders/studio-external-models'
import { userDecorationModelDefinition } from '../loaders/external-models/user-decoration-models'
import { STORAGE_SECTION_TYPES, storageSectionModelType } from '../items/storage-sections'
import { tvMountStyleSet } from '../items/item-catalog'
import { normalizePillarShape } from '../items/item-posture'

export function checkModelInUse(runtime: StudioAppRuntime, modelKey: any) {
  return !!runtime.appCtx.studioProject?.floors?.some((floorSelection: any) =>
    floorSelection.scene?.items?.some((floorItem: any) => {
      /** 两节柜是同一 `type` 的变体模型：按实际解析出的模型类型反查“已放置”。 */
      if (STORAGE_SECTION_TYPES.has(floorItem.type) && storageSectionModelType(floorItem) === modelKey) return true
      if (modelKey.startsWith('tv_')) {
        const tvMountStyle = tvMountStyleSet.has(floorItem.tvMountStyle) ? floorItem.tvMountStyle : 'standard'
        return floorItem.type === 'tv' && modelKey === 'tv_' + tvMountStyle
      }
      if (modelKey.startsWith('pillar_')) {
        const pillarShape = modelKey.slice('pillar_'.length)
        return floorItem.type === 'pillar' && normalizePillarShape(floorItem.pillarShape) === pillarShape
      }
      return floorItem.type === modelKey
    }),
  )
}

export function collectScenePayload(
  runtime: StudioAppRuntime,
  floorRecords: any[] = [],
  { includeCurtains: includeCurtainFlag = false } = {},
) {
  return [
    ...new Set(
      floorRecords.flatMap((floorEntry) =>
        (floorEntry?.scene?.items || [])
          .filter((itemEntry: any) => includeCurtainFlag || itemEntry.type !== 'curtain')
          .map((itemRecord: any) => runtime.modelTypeForItem(itemRecord))
          // 用户装饰的键是 `model:<assetId>`，不在静态清单里。只按静态清单过滤会让
          // 装饰模型**永远进不了预加载列表** —— 舞台（仪表盘 3D 控件）里于是什么都看不到。
          .filter(
            (assetModelKey: any) =>
              (ALL_ITEM_MODELS as any)[assetModelKey] || userDecorationModelDefinition(assetModelKey),
          ),
      ),
    ),
  ]
}

export function collectSelectedFloors(runtime: StudioAppRuntime) {
  const activeFloorRecords =
    runtime.getPreviewFloorMode() === 'all'
      ? runtime.appCtx.studioProject?.floors || []
      : [runtime.getActiveFloor()].filter(Boolean)
  return runtime.collectScenePayload(activeFloorRecords)
}

export function scheduleModelLoadFlush(runtime: StudioAppRuntime, flushDelayMs = 900) {
  window.clearTimeout(runtime.appCtx.modelLoadDebounceId)
  runtime.appCtx.modelLoadDebounceId = window.setTimeout(
    () => {
      if (
        ((runtime.appCtx.modelLoadDebounceId = null),
        !runtime.appCtx.isExternalModelLoadDeferred ||
          document.hidden ||
          runtime.appCtx.isWindowHidden ||
          runtime.appCtx.isRenderSuppressed)
      ) {
        runtime.appCtx.isExternalModelLoadDeferred && runtime.scheduleModelLoadFlush(300)
        return
      }
      const uniqueModelTypes = [...new Set(runtime.appCtx.deferredModelTypes)]
      ;(runtime.appCtx.deferredModelTypes = []), Promise.allSettled(runtime.loadModelsForTypes(uniqueModelTypes))
    },
    Math.max(0, flushDelayMs),
  )
}

export function loadModelsForTypes(runtime: StudioAppRuntime, requestedModelTypes: any[] = []) {
  window.clearTimeout(runtime.appCtx.modelLoadDebounceId)
  runtime.appCtx.modelLoadDebounceId = null
  runtime.appCtx.isExternalModelLoadDeferred = false
  setExternalModelLoadsDeferred(false)
  const filter = [...new Set(requestedModelTypes)].filter(
    (modelTypeFilterKey) =>
      (ALL_ITEM_MODELS as any)[modelTypeFilterKey] || userDecorationModelDefinition(modelTypeFilterKey),
  )
  if (!filter.length) return []
  markReleasingDeferredModels(true)
  const map = filter.map((modelTypeEntry) => runtime.ensureExternalModelLoaded(modelTypeEntry))
  return (markReleasingDeferredModels(false), map)
}

export function preloadDefaultModels(runtime: StudioAppRuntime) {
  return runtime.loadModelsForTypes(runtime.collectSelectedFloors())
}

export function requestSceneRender(runtime: StudioAppRuntime) {
  if (typeof runtime.appCtx.isExternalModelPending < 'u' && runtime.appCtx.isExternalModelPending) {
    runtime.appCtx.isModelLoadPending = true
    return
  }
  if (runtime.isAutoDiagramEmbed || runtime.appCtx.isModelLoadDeferred) {
    runtime.publishModelLoadState()
    return
  }
  runtime.appCtx.isModelLoadPending = true
  runtime.publishModelLoadState()
  runtime.appCtx.isModelLoadPending &&
    (runtime.appCtx.isWindowHidden ||
      runtime.appCtx.isRenderSuppressed ||
      (runtime.appCtx.modelLoadTimeoutId === null &&
        (runtime.appCtx.modelLoadTimeoutId = window.setTimeout(() => {
          ;(runtime.appCtx.modelLoadTimeoutId = null),
            !(runtime.appCtx.isWindowHidden || runtime.appCtx.isRenderSuppressed) && runtime.finishModelLoad()
        }, 500))))
}

export function finishModelLoad(runtime: StudioAppRuntime) {
  ;(!runtime.appCtx.isModelLoadPending && !runtime.isAutoDiagramEmbed && !runtime.appCtx.isModelLoadDeferred) ||
    ((runtime.appCtx.isModelLoadPending = false),
    window.clearTimeout(runtime.appCtx.modelLoadTimeoutId),
    (runtime.appCtx.modelLoadTimeoutId = null),
    (runtime.appCtx.replacementFrameCount += 1),
    runtime.publishModelLoadState(),
    typeof runtime.appCtx.isRuntimeWarmupDone < 'u' &&
      runtime.isEmbeddedStage &&
      runtime.appCtx.sceneRootNode?.children?.length &&
      (runtime.appCtx.isRuntimeWarmupDone = true),
    // 每个模型落地都会调一次这里。40 个类型在 ~10s 内陆续到达时，过去会各自触发一次
    // 「整层 items 重建」（每次 8–20ms，合计 150–400ms 抖动）。这里合并成一次尾随重建：
    // 静默 800ms 后执行，并给一个 2s 的总上限，避免持续有模型到达时永远不重建。
    scheduleCoalescedExternalModelRebuild(runtime),
    window.requestAnimationFrame(() => {
      runtime.appCtx.replacementFrameCount -= 1
      runtime.publishModelLoadState()
    }))
}

/** 合并窗口：静默这么久没有新模型落地才真正重建。 */
const EXTERNAL_MODEL_REBUILD_QUIET_MS = 800
/** 总上限：避免模型持续到达时始终不重建。 */
const EXTERNAL_MODEL_REBUILD_MAX_WAIT_MS = 2000
let externalModelRebuildTimer: ReturnType<typeof setTimeout> | number | null = null
let externalModelRebuildFirstAtMs = 0

function scheduleCoalescedExternalModelRebuild(runtime: StudioAppRuntime) {
  const nowMs = performance.now()
  externalModelRebuildFirstAtMs ||= nowMs
  if (externalModelRebuildTimer !== null) clearTimeout(externalModelRebuildTimer as any)
  const remainingMaxWaitMs = EXTERNAL_MODEL_REBUILD_MAX_WAIT_MS - (nowMs - externalModelRebuildFirstAtMs)
  externalModelRebuildTimer = setTimeout(
    () => {
      externalModelRebuildTimer = null
      externalModelRebuildFirstAtMs = 0
      runtime.requestSceneRebuild({
        force: true,
        precompile: true,
        externalModelsOnly: true,
      })
    },
    Math.max(0, Math.min(EXTERNAL_MODEL_REBUILD_QUIET_MS, remainingMaxWaitMs)),
  )
}

export function publishModelLoadState(
  runtime: StudioAppRuntime,
  modelLoaderEntry = runtime.externalModelRegistry.modelLoadState(),
) {
  const pending = modelLoaderEntry.pending ?? modelLoaderEntry.active + modelLoaderEntry.queued,
    isModelLoadSettled = runtime.appCtx.isModelLoadActive && pending === 0
  if (
    ((runtime.appCtx.isModelLoadActive = pending > 0),
    !pending &&
      runtime.appCtx.isModelLoadPending &&
      !runtime.isAutoDiagramEmbed &&
      !runtime.appCtx.isModelLoadDeferred &&
      !runtime.appCtx.isWindowHidden &&
      !runtime.appCtx.isRenderSuppressed &&
      (typeof runtime.appCtx.isExternalModelPending > 'u' || !runtime.appCtx.isExternalModelPending))
  ) {
    runtime.finishModelLoad()
    return
  }
  isModelLoadSettled &&
    !runtime.appCtx.isModelLoadPending &&
    runtime.appCtx.replacementFrameCount === 0 &&
    runtime.renderStudioFrame()
  const hasPendingModels = pending > 0 || runtime.appCtx.isModelLoadPending || runtime.appCtx.replacementFrameCount > 0
  runtime.updateModelLoadIndicator(modelLoaderEntry, hasPendingModels)
  runtime.modelLoadingStatusElement &&
    (runtime.appCtx.orbitControls &&
      !runtime.appCtx.isInteractionLocked &&
      (runtime.appCtx.orbitControls.enabled = !hasPendingModels),
    (runtime.modelLoadingStatusElement.hidden = !hasPendingModels),
    runtime.modelLoadingStatusElement
      .querySelector('span:last-child')
      ?.replaceChildren(
        document.createTextNode(pending > 0 ? '正在加载模型… ' + pending : hasPendingModels ? '正在完成模型…' : ''),
      ))

  runtime.appCtx.isMaterialSlotPanelPending &&
    runtime.appCtx.selectedItem?.kind === 'item' &&
    runtime.renderMaterialSlotPanel(runtime.getSelectedObject())
}

export function emitRuntimeDiagnostic(
  runtime: StudioAppRuntime,
  eventName: any,
  timingRecord: Record<string, any> = {},
) {
  try {
    if (!runtime.isEmbeddedStage && ['gpu-lost', 'gpu-restored'].includes(eventName)) {
      const isContextRestored = eventName === 'gpu-restored',
        contextCanvas = runtime.appCtx.threeRenderer?.domElement
      ;(window.HomeOSLog?.report as any)?.(
        isContextRestored ? 'success' : 'warning',
        '3D 图形',
        isContextRestored
          ? '3D 图形上下文已恢复，正在重建画面与阴影缓存'
          : '3D 图形上下文已丢失，预览暂时停止，等待浏览器恢复',
        {
          phase: 'studio-webgl-context',
          code: eventName,
        },
        '画布像素：' +
          (contextCanvas?.width || 0) +
          ' × ' +
          (contextCanvas?.height || 0) +
          '\n像素比：' +
          (runtime.appCtx.threeRenderer?.getPixelRatio?.() || 1),
      )
      return
    }
    if (
      !runtime.isEmbeddedStage ||
      window.parent === window ||
      ![
        'category-switch-start',
        'category-switch-applied',
        'source-adopt-start',
        'source-adopt-complete',
        'source-adopt-failed',
        'gpu-lost',
        'gpu-restored',
        'models-loading-resumed',
        'models-completion-resumed',
        'material-warning',
      ].includes(eventName)
    )
      return
    const options: Record<string, any> = {}
    for (const timingKey of [
      'sourceRevision',
      'floorCount',
      'durationMs',
      'pending',
      'active',
      'queued',
      'replacementFrames',
      'fromCategory',
      'toCategory',
      'mapPixels',
      'mapTextures',
    ])
      typeof timingRecord?.[timingKey] == 'number' &&
        Number.isFinite(timingRecord[timingKey]) &&
        (options[timingKey] = Math.max(0, Math.min(1000000000, timingRecord[timingKey])))
    if (
      (eventName.startsWith('gpu-') || eventName.startsWith('category-switch-')) &&
      typeof runtime.appCtx.threeRenderer < 'u'
    ) {
      if (eventName.startsWith('category-switch-')) {
        const rendererSnapshot = runtime.appCtx.threeRenderer?.info
        for (const [metricKey, metricValue] of Object.entries({
          geometries: rendererSnapshot?.memory?.geometries,
          textures: rendererSnapshot?.memory?.textures,
          programs: rendererSnapshot?.programs?.length,
        }))
          typeof metricValue == 'number' &&
            Number.isFinite(metricValue) &&
            (options[metricKey] = Math.max(0, Math.min(1000000000, metricValue)))
      }
      const runtimeStatsReport = {
        width: runtime.appCtx.threeRenderer?.domElement?.width,
        height: runtime.appCtx.threeRenderer?.domElement?.height,
        dpr: runtime.appCtx.threeRenderer?.getPixelRatio?.(),
      }
      for (const [statKey, statValue] of Object.entries(runtimeStatsReport))
        typeof statValue == 'number' &&
          Number.isFinite(statValue) &&
          (options[statKey] = Math.max(0, Math.min(1000000000, statValue)))
    }
    typeof timingRecord?.replacementPending == 'boolean' &&
      (options.replacementPending = timingRecord.replacementPending)
    window.parent.postMessage(
      {
        channel: 'hb-i3d-v1',
        type: 'runtime-diagnostic',
        code: eventName,
        counts: options,
      },
      window.location.origin,
    )
  } catch {
    /* Worker / 广播通道不可用（环境不支持或扩展未加载）：功能降级为单通道，不影响主流程 */
  }
}

export function updateModelLoadIndicator(
  runtime: StudioAppRuntime,
  loadStateSnapshot: any,
  isPresentationPending: any,
) {
  try {
    const presentationPending = runtime.modelPresentationState.pending
    if (
      ((runtime.modelPresentationState.pending = isPresentationPending),
      !runtime.modelPresentationState.presented || presentationPending || !isPresentationPending)
    )
      return
    const pendingModelCount = loadStateSnapshot.pending ?? loadStateSnapshot.active + loadStateSnapshot.queued
    runtime.emitRuntimeDiagnostic(pendingModelCount > 0 ? 'models-loading-resumed' : 'models-completion-resumed', {
      pending: pendingModelCount,
      active: loadStateSnapshot.active,
      queued: loadStateSnapshot.queued,
      replacementPending: runtime.appCtx.isModelLoadPending,
      replacementFrames: runtime.appCtx.replacementFrameCount,
    })
  } catch {
    /* 诊断上报 best-effort：加载状态快照上报失败不应中断加载流程 */
  }
}
