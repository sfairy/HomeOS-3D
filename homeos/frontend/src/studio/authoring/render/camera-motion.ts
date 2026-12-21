/** Motion measurement helpers extracted from render.ts (2026-12-10). */
import type { StudioAppRuntime } from '../app/runtime/contract'

export function beginMotionMeasurement(runtime: StudioAppRuntime, motionActivity: any) {
  if (!runtime.isPerformanceDiagnostics || !motionActivity) return false
  const diagnostics = runtime.diagnosticsState,
    gpuContext = diagnostics.gpuContext,
    gpuExtension = diagnostics.gpuExtension
  if (
    !gpuContext ||
    !gpuExtension ||
    diagnostics.gpuQueryActive ||
    diagnostics.gpuQueriesPending.length >= runtime.maxPendingGpuQueries
  )
    return false
  try {
    const query = gpuContext.createQuery()
    return query
      ? (gpuContext.beginQuery(gpuExtension.TIME_ELAPSED_EXT, query),
        (diagnostics.gpuQueryActive = query),
        (diagnostics.gpuStatus = '采样中'),
        true)
      : false
  } catch {
    return ((diagnostics.gpuStatus = '不可用'), false)
  }
}

export function endMotionMeasurement(runtime: StudioAppRuntime, motionSession: any) {
  if (!motionSession) return
  const diagnostics = runtime.diagnosticsState,
    gpuContextHandle = diagnostics.gpuContext,
    gpuTimerExtension = diagnostics.gpuExtension,
    gpuQueryActive = diagnostics.gpuQueryActive
  if (((diagnostics.gpuQueryActive = null), !(!gpuContextHandle || !gpuTimerExtension || !gpuQueryActive)))
    try {
      gpuContextHandle.endQuery(gpuTimerExtension.TIME_ELAPSED_EXT)
      diagnostics.gpuQueriesPending.push(gpuQueryActive)
    } catch {
      gpuContextHandle.deleteQuery?.(gpuQueryActive)
      diagnostics.gpuStatus = '不可用'
    }
}

export function needsMotionPresentation(runtime: StudioAppRuntime) {
  return !runtime.appCtx.isDisposed && !document.hidden && runtime.appCtx.isHighDetailQuality
}
