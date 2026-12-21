import type { StudioAppRuntime } from '../app/runtime/contract'
import { assessAdaptiveRenderFrames, clamp } from '../plan/geometry'
import { finite } from '../loaders/normalization'
import { idleRenderPixelRatio, interactionResourcePolicy } from '../app/app-resources'
import { inspectShadowReceiverTrial } from './shadow-receiver-trial'

export function resetFrameSamples(runtime: StudioAppRuntime) {
  if (runtime.appCtx.isAdaptiveRenderActive) return
  const renderFrameAssessment = assessAdaptiveRenderFrames(runtime.appCtx.frameDurationSamples)
  if (!renderFrameAssessment.sufficient) return
  const forcedRenderBudget = runtime.assessRenderBudget(),
    renderCostRatio = forcedRenderBudget.cost / Math.max(forcedRenderBudget.budget, 1),
    qualityStepLimit = renderCostRatio >= 1.8 ? 3 : renderCostRatio >= 1 ? 4 : 5
  renderFrameAssessment.severe
    ? (runtime.appCtx.slowFrameStreak = qualityStepLimit)
    : renderFrameAssessment.slow
      ? (runtime.appCtx.slowFrameStreak += 1)
      : renderFrameAssessment.smooth && (runtime.appCtx.slowFrameStreak = 0)
  runtime.appCtx.slowFrameStreak >= qualityStepLimit && runtime.applyAdaptiveQuality(renderFrameAssessment)
}

export function recordFrameTime(runtime: StudioAppRuntime, frameTimestamp = performance.now()) {
  if (
    (!runtime.appCtx.isRenderSuppressed && !(runtime.isEmbeddedStage && runtime.appCtx.isPrewarming)) ||
    runtime.appCtx.pendingRuntimeSettings ||
    runtime.appCtx.isAdaptiveRenderActive ||
    !runtime.collectActiveLightEntries().length
  ) {
    runtime.appCtx.samplingWindowStartMs = 0
    return
  }
  if (runtime.appCtx.samplingWindowStartMs > 0) {
    const frameDeltaMs = frameTimestamp - runtime.appCtx.samplingWindowStartMs
    frameDeltaMs >= 8 &&
      (frameDeltaMs <= 120 || (runtime.isEmbeddedStage && frameDeltaMs <= 2000)) &&
      runtime.appCtx.frameDurationSamples.push(Math.min(frameDeltaMs, 120))
  }
  runtime.appCtx.samplingWindowStartMs = frameTimestamp
  !(runtime.appCtx.frameDurationSamples.length < 24) &&
    // 丢弃最旧的 12 个样本：`copyWithin` + 截断与 `splice(0, 12)` 等价，但不产生返回数组、也不逐个搬移。
    (runtime.resetFrameSamples(),
    runtime.appCtx.frameDurationSamples.copyWithin(0, 12),
    (runtime.appCtx.frameDurationSamples.length -= 12))
}

export function getPreviewSyncMode(runtime: StudioAppRuntime) {
  return runtime.appCtx.studioState.settings?.livePreviewEnabled !== false
}

export function refreshPreviewSync(runtime: StudioAppRuntime) {
  const previewSyncMode = runtime.getPreviewSyncMode()
  for (const previewSyncButton of runtime.previewSyncControls) {
    const isPreviewSyncActive = previewSyncButton.dataset.previewSync === (previewSyncMode ? 'live' : 'manual')
    previewSyncButton.classList.toggle('active', isPreviewSyncActive)
    previewSyncButton.setAttribute('aria-pressed', String(isPreviewSyncActive))
  }
  runtime.refreshPreviewButton.hidden = previewSyncMode
  runtime.refreshPreviewButton.disabled = !runtime.appCtx.isSceneDirty
  runtime.refreshPreviewButton.classList.toggle('is-dirty', runtime.appCtx.isSceneDirty)
  runtime.refreshPreviewButton.textContent = runtime.appCtx.isSceneDirty ? '待更新 · 更新' : '已更新'
}

export function requestStudioRender(runtime: StudioAppRuntime) {
  if (!runtime.appCtx.orbitControls) return
  // 有新内容要画：静态帧缓存作废，下一次整帧重新捕获。
  runtime.effectCache?.invalidate()
  const lightsOn = runtime.areLightsEnabled(),
    prewarmReady = runtime.isEmbeddedStage && runtime.appCtx.prewarmState && !runtime.appCtx.isCapturingLights
  runtime.appCtx.lightPrecompileController?.setEnabled(runtime.isEmbeddedStage || !lightsOn || !!prewarmReady)
  runtime.appCtx.orbitControls.enableRotate = runtime.getCameraView() !== 'top'
  /** 预览状态徽标：**每次重绘都强制隐藏并清空**，与上游 `qt` 一致（那边同样是 `hidden = true; title = ''; textContent = ''`）。 */
  runtime.previewQualityStatusElement &&
    ((runtime.previewQualityStatusElement.hidden = true),
    (runtime.previewQualityStatusElement.title = ''),
    (runtime.previewQualityStatusElement.textContent = ''))
  runtime.refreshLightPreviewButton &&
    ((runtime.refreshLightPreviewButton.hidden = true), (runtime.refreshLightPreviewButton.disabled = true))
}

export function computeRenderPixelRatio(runtime: StudioAppRuntime, isMotionQuality = false) {
  // 参数名历史遗留：true = 运动/交互中的质量档，false = 静置高清档。
  const idleRatio = idleRenderPixelRatio(runtime.isEmbeddedStage ? runtime.appCtx.basePixelRatio : 1)
  if (
    runtime.isEmbeddedStage &&
    isMotionQuality &&
    runtime.appCtx.adaptivePixelRatio !== null &&
    (!runtime.appCtx.isPrewarming || runtime.appCtx.isRenderSuppressed)
  )
    return Math.max(idleRatio * runtime.appCtx.adaptivePixelRatio, Math.min(idleRatio, 1))
  if (runtime.isEmbedStageMode) {
    return isMotionQuality ? Math.min(idleRatio, interactionResourcePolicy.motion.maxPixelRatio) : idleRatio
  }
  const isEmbeddedPrewarming = runtime.isEmbeddedStage && runtime.appCtx.isPrewarming
  let ratio = idleRatio
  // 运动期不再把 DPR 硬砍到 1；仅在超预算时温和下调，地板不低于 0.85×idle。
  if (runtime.isEmbeddedStage && (isMotionQuality || isEmbeddedPrewarming)) {
    const { cost: budgetCost, budget: budgetLimit } = runtime.assessRenderBudget()
    budgetCost > budgetLimit &&
      (ratio = Math.min(ratio, clamp(Math.sqrt(budgetLimit / budgetCost) * idleRatio, idleRatio * 0.85, idleRatio)))
  }
  return ratio
}

let renderStatsOutputElement: HTMLOutputElement | null = null

export function updateRenderStatsHud(runtime: StudioAppRuntime) {
  if (!runtime.isRenderStatsTest || !runtime.appCtx.threeRenderer) return
  runtime.updateExternalModelDataset()
  const domElement = runtime.appCtx.threeRenderer.domElement,
    renderStatsPayload = {
      calls: Number(domElement.dataset.renderCalls || 0),
      triangles: Number(domElement.dataset.renderTriangles || 0),
      instanceSaved: Number(domElement.dataset.instanceDrawCallsSaved || 0),
      staticItemSaved: Number(domElement.dataset.staticItemDrawCallsSaved || 0),
    }
  if (!renderStatsOutputElement?.isConnected) {
    renderStatsOutputElement =
      (document.querySelector('#homeos-render-stats-test-output') as HTMLOutputElement | null) ||
      document.createElement('output')
    renderStatsOutputElement.id = 'homeos-render-stats-test-output'
    if (!renderStatsOutputElement.isConnected) document.body.append(renderStatsOutputElement)
  }
  renderStatsOutputElement.textContent =
    '渲染统计：' +
    renderStatsPayload.calls +
    ' 次调用，' +
    renderStatsPayload.triangles +
    ' 个三角面；重复实例节省 ' +
    renderStatsPayload.instanceSaved +
    ' 次，跨模型材质合批节省 ' +
    renderStatsPayload.staticItemSaved +
    ' 次。'
  document.documentElement.dataset.renderStatsTest = JSON.stringify(renderStatsPayload)
}

export function pushBoundedSample(runtime: StudioAppRuntime, sampleList: any, sampleValue: any) {
  Number.isFinite(sampleValue) &&
    (sampleList.push(sampleValue),
    sampleList.length > runtime.maxFrameSampleCount &&
      sampleList.splice(0, sampleList.length - runtime.maxFrameSampleCount))
}

export function computeAverage(_runtime: StudioAppRuntime, numberList: any) {
  return numberList.length
    ? numberList.reduce((sumAccumulator: any, numberValue: any) => sumAccumulator + numberValue, 0) / numberList.length
    : null
}

export function computePercentile(_runtime: StudioAppRuntime, sampleSeries: any, percentileRatio: any) {
  if (!sampleSeries.length) return null
  const sort = [...sampleSeries].sort((leftSample, rightSample) => leftSample - rightSample),
    percentileIndex = Math.min(sort.length - 1, Math.max(0, Math.ceil(sort.length * percentileRatio) - 1))
  return sort[percentileIndex]
}

export function roundToDigits(_runtime: StudioAppRuntime, numericValue: any, digitCount = 1) {
  return Number.isFinite(numericValue) ? Number(numericValue.toFixed(digitCount)) : null
}

export function ensureDiagnosticsHud(runtime: StudioAppRuntime) {
  if (!runtime.isPerformanceDiagnostics || !runtime.appCtx.threeRenderer || runtime.diagnosticsState.hud) return
  const diagnosticsOutputElement = document.createElement('output')
  diagnosticsOutputElement.id = 'performance-diagnostics'
  diagnosticsOutputElement.className = 'performance-diagnostics'
  diagnosticsOutputElement.setAttribute('aria-label', '3D 性能诊断')
  diagnosticsOutputElement.setAttribute('aria-live', 'off')
  diagnosticsOutputElement.textContent = '性能诊断初始化中…'
  runtime.selectElement('#preview-3d')?.append(diagnosticsOutputElement)
  runtime.diagnosticsState.hud = diagnosticsOutputElement
  runtime.diagnosticsState.gpuContext = runtime.appCtx.threeRenderer.getContext?.() || null
  runtime.diagnosticsState.gpuExtension =
    runtime.diagnosticsState.gpuContext?.getExtension?.('EXT_disjoint_timer_query_webgl2') || null
  runtime.diagnosticsState.gpuStatus = runtime.diagnosticsState.gpuExtension ? '等待样本' : '不可用'
}

export function flushGpuQueries(runtime: StudioAppRuntime) {
  if (!runtime.isPerformanceDiagnostics) return
  const diagnostics = runtime.diagnosticsState,
    queriesGpuContext = diagnostics.gpuContext,
    timerQueryExtension = diagnostics.gpuExtension
  if (!queriesGpuContext || !timerQueryExtension || !diagnostics.gpuQueriesPending.length) return
  if (queriesGpuContext.getParameter(timerQueryExtension.GPU_DISJOINT_EXT)) {
    for (const gpuQueryHandle of diagnostics.gpuQueriesPending.splice(0)) queriesGpuContext.deleteQuery(gpuQueryHandle)
    diagnostics.gpuRenderTimes.length = 0
    diagnostics.gpuStatus = '采样失效'
    return
  }
  const pendingGpuQueryHandles: any = []
  for (const pendingGpuQuery of diagnostics.gpuQueriesPending) {
    if (!queriesGpuContext.getQueryParameter(pendingGpuQuery, queriesGpuContext.QUERY_RESULT_AVAILABLE)) {
      pendingGpuQueryHandles.push(pendingGpuQuery)
      continue
    }
    const queryParameter = queriesGpuContext.getQueryParameter(pendingGpuQuery, queriesGpuContext.QUERY_RESULT)
    runtime.pushBoundedSample(diagnostics.gpuRenderTimes, queryParameter / 1000000)
    queriesGpuContext.deleteQuery(pendingGpuQuery)
    diagnostics.gpuStatus = '可用'
  }
  diagnostics.gpuQueriesPending = pendingGpuQueryHandles
}

export function measureFloorSwitchPhase(runtime: StudioAppRuntime, phaseName: any, phaseTask: any) {
  const floorSwitch = runtime.isPerformanceDiagnostics && runtime.diagnosticsState.floorSwitch
  if (!floorSwitch || performance.now() > floorSwitch.until) return phaseTask()
  const now = performance.now()
  try {
    return phaseTask()
  } finally {
    const phaseElapsedMs = performance.now() - now
    floorSwitch.phases ||= {}
    floorSwitch.pendingPhases ||= {}
    const phaseStats = (floorSwitch.phases[phaseName] ||= {
      calls: 0,
      totalMs: 0,
      maxMs: 0,
    })
    phaseStats.calls++
    phaseStats.totalMs += phaseElapsedMs
    phaseStats.maxMs = Math.max(phaseStats.maxMs, phaseElapsedMs)
    floorSwitch.pendingPhases[phaseName] = (floorSwitch.pendingPhases[phaseName] || 0) + phaseElapsedMs
  }
}

export function recordFloorSwitchTick(runtime: StudioAppRuntime, tickTimestamp: any, shouldTrackLongFrame = true) {
  const floorSwitchState = runtime.isPerformanceDiagnostics && runtime.diagnosticsState.floorSwitch
  if (!(!floorSwitchState || performance.now() > floorSwitchState.until)) {
    if (!shouldTrackLongFrame) {
      floorSwitchState.lastTick = null
      return
    }
    if (floorSwitchState.lastTick != null) {
      const tickDeltaMs = tickTimestamp - floorSwitchState.lastTick
      floorSwitchState.maxTickMs = Math.max(floorSwitchState.maxTickMs || 0, tickDeltaMs)
      tickDeltaMs > 50 && (floorSwitchState.tickLongFrames = (floorSwitchState.tickLongFrames || 0) + 1)
    }
    floorSwitchState.lastTick = tickTimestamp
    floorSwitchState.checksSinceRender = (floorSwitchState.checksSinceRender || 0) + 1
  }
}

export function recordRenderTiming(
  runtime: StudioAppRuntime,
  renderTimestamp: any,
  cpuRenderMs: any,
  motionActive: any,
) {
  if (!runtime.isPerformanceDiagnostics) return
  const diagnostics = runtime.diagnosticsState,
    floorSwitchDiagnostics = diagnostics.floorSwitch,
    renderNowMs = performance.now()
  if (floorSwitchDiagnostics && renderNowMs <= floorSwitchDiagnostics.until) {
    const renderGapMs = renderNowMs - floorSwitchDiagnostics.last
    floorSwitchDiagnostics.last = renderNowMs
    floorSwitchDiagnostics.frames++
    renderGapMs > floorSwitchDiagnostics.maxMs &&
      (floorSwitchDiagnostics.worstFrame = {
        renderGapMs: renderGapMs,
        cpuRenderMs: cpuRenderMs,
        checksSinceRender: floorSwitchDiagnostics.checksSinceRender,
        phases: {
          ...floorSwitchDiagnostics.pendingPhases,
        },
        programs: runtime.appCtx.threeRenderer.info.programs?.length,
        geometries: runtime.appCtx.threeRenderer.info.memory.geometries,
        contact: runtime.appCtx.contactShadowController
          ? {
              ...runtime.appCtx.contactShadowController.stats,
            }
          : null,
      })
    floorSwitchDiagnostics.pendingPhases = {}
    floorSwitchDiagnostics.checksSinceRender = 0
    floorSwitchDiagnostics.maxMs = Math.max(floorSwitchDiagnostics.maxMs, renderGapMs)
    renderGapMs > 50 && floorSwitchDiagnostics.longFrames++
    floorSwitchDiagnostics.cpuMs += cpuRenderMs
    floorSwitchDiagnostics.maxRenderCpuMs = Math.max(floorSwitchDiagnostics.maxRenderCpuMs || 0, cpuRenderMs)
    cpuRenderMs > 50 && (floorSwitchDiagnostics.slowRenderCount = (floorSwitchDiagnostics.slowRenderCount || 0) + 1)
  }
  if (motionActive) {
    if ((runtime.pushBoundedSample(diagnostics.cpuRenderTimes, cpuRenderMs), diagnostics.lastMotionRenderAt > 0)) {
      const frameIntervalMs = renderTimestamp - diagnostics.lastMotionRenderAt
      frameIntervalMs >= 2 &&
        frameIntervalMs <= 250 &&
        runtime.pushBoundedSample(diagnostics.frameIntervals, frameIntervalMs)
    }
    diagnostics.lastMotionRenderAt = renderTimestamp
  } else diagnostics.lastMotionRenderAt = 0
}

export function snapshotRenderStats(runtime: StudioAppRuntime) {
  const materialSet = new Set(),
    meshTypeStats: Record<string, { meshes: number; triangles: number }> = {},
    itemTypeByModelId = new Map(
      (runtime.appCtx.studioProject?.floors || []).flatMap((sceneFloor: any) =>
        (sceneFloor.scene?.items || []).map((snapshotRenderStatsSceneItem: any) => [
          snapshotRenderStatsSceneItem.id,
          snapshotRenderStatsSceneItem.type,
        ]),
      ),
    ),
    furnitureStatsByKind = {
      before: 0,
      after: 0,
      triangles: 0,
    }
  let meshCount = 0,
    lightCount = 0,
    visibleLightCount = 0,
    activeSpotShadowCount = 0
  runtime.appCtx.threeScene?.traverse((snapshotRenderStatsSceneObject: any) => {
    if (snapshotRenderStatsSceneObject.isMesh) {
      meshCount += 1
      let instanceItemType = snapshotRenderStatsSceneObject.userData.instanceItemType
      for (
        let objectNode = snapshotRenderStatsSceneObject;
        objectNode && !instanceItemType;
        objectNode = objectNode.parent
      )
        instanceItemType =
          itemTypeByModelId.get(objectNode.userData.editorModelId) || objectNode.userData.environmentModelType
      instanceItemType ||= snapshotRenderStatsSceneObject.userData.reflectionOverlay
        ? 'reflection'
        : snapshotRenderStatsSceneObject.userData.exportRole || 'other'
      const typeMeshStats = (meshTypeStats[instanceItemType] ||= {
        meshes: 0,
        triangles: 0,
      })
      if (
        (typeMeshStats.meshes++,
        (typeMeshStats.triangles +=
          ((snapshotRenderStatsSceneObject.geometry?.index?.count ??
            snapshotRenderStatsSceneObject.geometry?.attributes.position?.count ??
            0) /
            3) *
          (snapshotRenderStatsSceneObject.isInstancedMesh ? snapshotRenderStatsSceneObject.count : 1)),
        snapshotRenderStatsSceneObject.userData.runtimeFurnitureStats)
      ) {
        for (const furnitureStatKey of Object.keys(furnitureStatsByKind))
          (furnitureStatsByKind as any)[furnitureStatKey] +=
            snapshotRenderStatsSceneObject.userData.runtimeFurnitureStats[furnitureStatKey]
      }
      const material = Array.isArray(snapshotRenderStatsSceneObject.material)
        ? snapshotRenderStatsSceneObject.material
        : [snapshotRenderStatsSceneObject.material]
      for (const sceneMaterial of material) sceneMaterial && materialSet.add(sceneMaterial)
    }
    snapshotRenderStatsSceneObject.isLight &&
      ((lightCount += 1),
      snapshotRenderStatsSceneObject.visible !== false &&
        finite(snapshotRenderStatsSceneObject.intensity, 0) > 0 &&
        (visibleLightCount += 1),
      snapshotRenderStatsSceneObject.isSpotLight &&
        snapshotRenderStatsSceneObject.castShadow &&
        snapshotRenderStatsSceneObject.visible !== false &&
        (activeSpotShadowCount += 1))
  })
  runtime.appCtx.threeRenderer?.domElement?.dataset.spotShadowMode === 'atlas' &&
    (activeSpotShadowCount = Math.max(
      activeSpotShadowCount,
      Math.floor(finite(runtime.appCtx.threeRenderer.domElement.dataset.activeSpotShadows, 0)),
    ))
  const activeUserLightEntries = runtime
    .collectLampEntries()
    .filter(
      ({ item: lightItemEntry, group: lightGroupEntry }: any) =>
        lightGroupEntry?.enabled !== false && finite(lightItemEntry.lightBrightness, 0) > 0,
    ).length
  // 阴影接收试验（`?shadow-receiver-trial=non-casters`）只做诊断上报，默认关闭。
  const shadowReceiverTrialStats = inspectShadowReceiverTrial(runtime.appCtx.sceneRootNode),
    shadowReceiverTrial = shadowReceiverTrialStats.mode ? shadowReceiverTrialStats : null,
    diagnosticsDataset = runtime.appCtx.threeRenderer?.domElement?.ownerDocument?.documentElement?.dataset
  diagnosticsDataset &&
    (shadowReceiverTrial
      ? (diagnosticsDataset.shadowReceiverTrial = JSON.stringify(shadowReceiverTrial))
      : delete diagnosticsDataset.shadowReceiverTrial)
  return {
    meshes: meshCount,
    materials: materialSet.size,
    lights: lightCount,
    visibleLights: visibleLightCount,
    activeUserFixtures: activeUserLightEntries,
    activeSpotShadows: activeSpotShadowCount,
    shadowReceiverTrial,
    runtimeFurniture: furnitureStatsByKind,
    meshTypes: meshTypeStats,
  }
}
