import type { StudioAppRuntime } from '../app/runtime/contract'
import { assessAdaptiveRenderFrames, clamp } from '../plan/geometry'
import { finite } from '../loaders/normalization'
import { idleRenderPixelRatio } from '../app/app-resources'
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

const INTERACTION_SAMPLE_WINDOW = 30,
  INTERACTION_MIN_WINDOW_SAMPLES = 12,
  INTERACTION_SLOW_P95_MS = 28,
  INTERACTION_SLOW_AVERAGE_MS = 22,
  INTERACTION_LONG_FRAME_MS = 34,
  INTERACTION_SLOW_STREAK_LIMIT = 8,
  INTERACTION_ESCALATION_COOLDOWN_MS = 350,
  INTERACTION_RESTORE_STABLE_MS = 300,
  INTERACTION_PIXEL_RATIO_STEP_FACTOR = 0.85,
  INTERACTION_MAX_LEVEL = 3,
  /** 自适应像素比的下限：即使渲染分辨率只有 25%，最后一级降档仍然有效且不会低到不可读。 */
  INTERACTION_MIN_PIXEL_RATIO = 0.2,
  /** 显式转动分辨率的最小像素比地板：低于该值时不再继续缩小，保证各渲染分辨率档位都能按比例生效。 */
  MIN_MOTION_PIXEL_RATIO = 0.25

function interactionPercentile95(samples: readonly number[]) {
  if (!samples.length) return 0
  const sorted = [...samples].sort((left, right) => left - right),
    index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * 0.95) - 1))
  return sorted[index]
}

/** 新的交互手势开始：重置本手势的诊断计数、滑动窗口与连续超预算计数（已降档的级别沿用，直到松手恢复）。 */
export function beginInteractionQualityGesture(runtime: StudioAppRuntime) {
  const appCtx = runtime.appCtx
  window.clearTimeout(appCtx.interactionRestoreTimerId)
  appCtx.interactionRestoreTimerId = null
  appCtx.interactionFrameSamples = []
  appCtx.interactionLastFrameAtMs = 0
  appCtx.interactionSlowStreak = 0
  appCtx.interactionLongFrameCount = 0
  appCtx.interactionP95Ms = 0
  appCtx.interactionActiveSinceMs = 0
  appCtx.interactionLastEscalationMs = 0
  appCtx.diagnosticPixelRatioChangesDuringInteraction = 0
  appCtx.diagnosticCanvasResizesDuringInteraction = 0
  appCtx.diagnosticReflectionTargetResizesDuringInteraction = 0
}

function applyInteractionQualityLevel(runtime: StudioAppRuntime, level: number) {
  const appCtx = runtime.appCtx
  if (level <= appCtx.interactionQualityLevel || level > INTERACTION_MAX_LEVEL) return
  appCtx.interactionQualityLevel = level
  appCtx.groundReflectionsController?.setInteractionQualityLevel?.(level)
  if (level >= 2 && !appCtx.interactionShadowDegraded) {
    appCtx.interactionShadowDegraded = true
    appCtx.contactShadowController?.setMotion?.(true)
    appCtx.contactShadowController?.setInteractionDegraded?.(true)
  }
  if (level >= INTERACTION_MAX_LEVEL && appCtx.interactionPixelRatioFactor !== INTERACTION_PIXEL_RATIO_STEP_FACTOR) {
    appCtx.interactionPixelRatioFactor = INTERACTION_PIXEL_RATIO_STEP_FACTOR
    setRenderPixelRatio(runtime, computeRenderPixelRatio(runtime, true))
  }
  runtime.refreshSceneRender({
    preserveLightCache: true,
  })
  runtime.scheduleStudioRender(0)
}

/** 每帧调用：只在交互进行中采样真实帧间隔，驱动连续超预算判定与分级降档。 */
export function recordInteractionFrame(runtime: StudioAppRuntime, frameTimestampMs: number, isInteracting: boolean) {
  const appCtx = runtime.appCtx
  if (!appCtx.threeRenderer) return
  if (!isInteracting) {
    appCtx.interactionLastFrameAtMs = 0
    appCtx.interactionSlowStreak = 0
    return
  }
  if (appCtx.pendingRuntimeSettings) {
    appCtx.interactionLastFrameAtMs = frameTimestampMs
    return
  }
  if (appCtx.interactionActiveSinceMs === 0) appCtx.interactionActiveSinceMs = frameTimestampMs
  const previousFrameAtMs = appCtx.interactionLastFrameAtMs
  appCtx.interactionLastFrameAtMs = frameTimestampMs
  if (previousFrameAtMs <= 0) return
  const frameDeltaMs = frameTimestampMs - previousFrameAtMs
  if (frameDeltaMs < 4 || frameDeltaMs > 250) return
  frameDeltaMs > INTERACTION_LONG_FRAME_MS && (appCtx.interactionLongFrameCount += 1)
  const samples = appCtx.interactionFrameSamples
  samples.push(frameDeltaMs)
  samples.length > INTERACTION_SAMPLE_WINDOW && samples.splice(0, samples.length - INTERACTION_SAMPLE_WINDOW)
  if (samples.length < INTERACTION_MIN_WINDOW_SAMPLES) return
  let sampleSum = 0
  for (const sampleValue of samples) sampleSum += sampleValue
  const p95Ms = interactionPercentile95(samples),
    averageMs = sampleSum / samples.length
  appCtx.interactionP95Ms = p95Ms
  if (p95Ms <= INTERACTION_SLOW_P95_MS && averageMs <= INTERACTION_SLOW_AVERAGE_MS) {
    appCtx.interactionSlowStreak = Math.max(0, appCtx.interactionSlowStreak - 1)
    return
  }
  appCtx.interactionSlowStreak += 1
  if (appCtx.interactionSlowStreak < INTERACTION_SLOW_STREAK_LIMIT) return
  if (
    appCtx.interactionLastEscalationMs > 0 &&
    frameTimestampMs - appCtx.interactionLastEscalationMs < INTERACTION_ESCALATION_COOLDOWN_MS
  )
    return
  if (appCtx.interactionQualityLevel >= INTERACTION_MAX_LEVEL) {
    appCtx.interactionSlowStreak = 0
    return
  }
  applyInteractionQualityLevel(runtime, appCtx.interactionQualityLevel + 1)
  appCtx.interactionLastEscalationMs = frameTimestampMs
  appCtx.interactionSlowStreak = 0
  samples.length = 0
}

/** 交互结束：回闲稳定 300ms 后再恢复全质量，避免手势内反复升降档。 */
export function scheduleInteractionQualityRestore(runtime: StudioAppRuntime) {
  const appCtx = runtime.appCtx
  window.clearTimeout(appCtx.interactionRestoreTimerId)
  appCtx.interactionRestoreTimerId = window.setTimeout(() => {
    appCtx.interactionRestoreTimerId = null
    restoreInteractionQuality(runtime)
  }, INTERACTION_RESTORE_STABLE_MS)
}

export function restoreInteractionQuality(runtime: StudioAppRuntime) {
  const appCtx = runtime.appCtx
  if (appCtx.isDisposed) return
  if (appCtx.isRenderSuppressed) {
    scheduleInteractionQualityRestore(runtime)
    return
  }
  appCtx.interactionLastFrameAtMs = 0
  appCtx.interactionFrameSamples = []
  appCtx.interactionSlowStreak = 0
  if (appCtx.interactionQualityLevel === 0 && appCtx.interactionPixelRatioFactor === 1) return
  appCtx.interactionQualityLevel = 0
  appCtx.groundReflectionsController?.setInteractionQualityLevel?.(0)
  if (appCtx.interactionShadowDegraded) {
    appCtx.interactionShadowDegraded = false
    appCtx.contactShadowController?.setInteractionDegraded?.(false)
    appCtx.contactShadowController?.setMotion?.(false)
  }
  if (appCtx.interactionPixelRatioFactor !== 1) {
    appCtx.interactionPixelRatioFactor = 1
    setRenderPixelRatio(runtime, computeRenderPixelRatio(runtime, false))
  }
  runtime.refreshSceneRender({
    preserveLightCache: true,
  })
  runtime.scheduleStudioRender(0)
}

export function recordFrameTime(runtime: StudioAppRuntime, frameTimestamp = performance.now()) {
  // 交互期（拖动中）`isRenderSuppressed` 会跳过下面的静置帧采样，这里单独采样真实帧间隔并驱动分级降档。
  recordInteractionFrame(runtime, frameTimestamp, runtime.appCtx.isRenderSuppressed)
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
  // 静置与运动默认同为 idle 像素比（100% 即原生分辨率），不再在 legacy 光影管线下把运动档固定截到 1.5×：
  // 那会让 DPR 2 屏在拖动起步/收尾各重分配一次 canvas 绘制缓冲，并造成交互期明显变糊。
  const idleRatio = idleRenderPixelRatio(runtime.isEmbeddedStage ? runtime.appCtx.basePixelRatio : 1),
    isMotionWindow = isMotionQuality || (runtime.isEmbeddedStage && runtime.appCtx.isPrewarming)
  if (!isMotionWindow) return idleRatio
  let ratio = idleRatio
  const explicitMotionScale = runtime.appCtx.adaptivePixelRatio
  if (
    runtime.isEmbeddedStage &&
    explicitMotionScale !== null &&
    (!runtime.appCtx.isPrewarming || runtime.appCtx.isRenderSuppressed)
  )
    // 下限用绝对值 0.25×，而不是旧的 `min(idleRatio, 1)`：否则 80%/75%/50%/25% 以及 DPR 1 的 100%
    // 这些像素比 ≤1 的档位里，用户显式设置的转动分辨率会被完全吞掉（50% 与实际 100% 没区别）。
    ratio = Math.max(idleRatio * explicitMotionScale, Math.min(idleRatio, MIN_MOTION_PIXEL_RATIO))
  // 只有真实帧耗时持续超预算后，交互期分级自适应才会给出 <1 的单次量化像素比系数；默认 1（不降档）。
  // 同样按绝对值设下限并量化到 0.05 档，保证 50%/25% 或 DPR 1 的 100% 也能真正触发最后一级降档。
  const interactionFactor = runtime.appCtx.interactionPixelRatioFactor
  if (interactionFactor > 0 && interactionFactor < 1)
    ratio = Math.min(ratio, Math.max(Math.round(ratio * interactionFactor * 20) / 20, INTERACTION_MIN_PIXEL_RATIO))
  // 嵌入舞台同样不再硬砍到 1×；仅在预算超支时温和下调，地板不低于 0.85×idle。
  if (runtime.isEmbeddedStage && (isMotionQuality || runtime.appCtx.isPrewarming)) {
    const { cost: budgetCost, budget: budgetLimit } = runtime.assessRenderBudget()
    budgetCost > budgetLimit &&
      (ratio = Math.min(ratio, clamp(Math.sqrt(budgetLimit / budgetCost) * idleRatio, idleRatio * 0.85, idleRatio)))
  }
  return ratio
}

/** 统一的像素比应用入口：值未变化时跳过 `setPixelRatio`，并统计交互期切换次数用于诊断。 */
export function setRenderPixelRatio(runtime: Pick<StudioAppRuntime, 'appCtx'>, targetPixelRatio: number) {
  const threeRenderer = runtime.appCtx.threeRenderer
  if (!threeRenderer || Math.abs(threeRenderer.getPixelRatio() - targetPixelRatio) <= 0.000001) return false
  runtime.appCtx.isRenderSuppressed && (runtime.appCtx.diagnosticPixelRatioChangesDuringInteraction += 1)
  threeRenderer.setPixelRatio(targetPixelRatio)
  return true
}

let renderStatsOutputElement: HTMLOutputElement | null = null

/** 诊断 JSON：静置/运动像素比、画布与反射目标尺寸、捕获预算与交互期重分配计数（仅诊断开关下输出）。 */
export function publishRenderPipelineDiagnostics(runtime: StudioAppRuntime) {
  if ((!runtime.isPerformanceDiagnostics && !runtime.isRenderStatsTest) || !runtime.appCtx.threeRenderer) return
  const domElement = runtime.appCtx.threeRenderer.domElement,
    appCtx = runtime.appCtx
  let reflectionStats: any = null
  if (domElement.dataset.reflectionStats)
    try {
      reflectionStats = JSON.parse(domElement.dataset.reflectionStats)
    } catch {
      reflectionStats = null
    }
  const pipelineDiagnostics = JSON.stringify({
    configuredRenderScale: roundToDigits(runtime, appCtx.basePixelRatio, 3),
    configuredMotionRenderScale: roundToDigits(runtime, appCtx.adaptivePixelRatio, 3),
    effectiveReflectionResolution: appCtx.groundReflectionsController?.settings?.resolution ?? null,
    idlePixelRatio: roundToDigits(runtime, computeRenderPixelRatio(runtime, false), 3),
    motionPixelRatio: roundToDigits(runtime, computeRenderPixelRatio(runtime, true), 3),
    currentPixelRatio: roundToDigits(runtime, appCtx.threeRenderer.getPixelRatio(), 3),
    canvasWidth: domElement.width,
    canvasHeight: domElement.height,
    reflectionTargetWidth: appCtx.diagnosticReflectionTargetWidth || reflectionStats?.targetWidth || 0,
    reflectionTargetHeight: appCtx.diagnosticReflectionTargetHeight || reflectionStats?.targetHeight || 0,
    reflectionCaptures: reflectionStats?.captures ?? 0,
    reflectionFrameCaptures: reflectionStats?.frameCaptures ?? 0,
    reflectionRenders: reflectionStats?.renders ?? 0,
    reflectionCaptureMs: roundToDigits(runtime, Number(reflectionStats?.lastMs ?? 0), 2),
    reflectionFrameMs: roundToDigits(runtime, Number(reflectionStats?.frameMs ?? 0), 2),
    reflectionWindowPixels: reflectionStats?.windowPixels ?? 0,
    reflectionFilterPasses: reflectionStats?.filterPasses ?? 0,
    interactionQualityLevel: appCtx.interactionQualityLevel,
    interactionP95Ms: roundToDigits(runtime, appCtx.interactionP95Ms, 2),
    interactionLongFrames: appCtx.interactionLongFrameCount,
    pixelRatioChangesDuringInteraction: appCtx.diagnosticPixelRatioChangesDuringInteraction,
    canvasResizesDuringInteraction: appCtx.diagnosticCanvasResizesDuringInteraction,
    reflectionTargetResizesDuringInteraction: appCtx.diagnosticReflectionTargetResizesDuringInteraction,
  })
  domElement.dataset.renderPipelineDiagnostics !== pipelineDiagnostics &&
    (domElement.dataset.renderPipelineDiagnostics = pipelineDiagnostics)
}

export function updateRenderStatsHud(runtime: StudioAppRuntime) {
  if (!runtime.appCtx.threeRenderer) return
  publishRenderPipelineDiagnostics(runtime)
  if (!runtime.isRenderStatsTest) return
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
