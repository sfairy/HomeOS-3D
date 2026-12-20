import { sanitizeCounts } from './lifecycle-counts'
import { createBreadcrumbStore } from './reload-breadcrumbs'

type HostLogger = HomeOSLog & {
  report?: (level: string, category?: string, message?: string, details?: unknown, detailsText?: string) => void
}

const mountDiagnosticsByInstance = new Map(),
  reportThrottleState = {
    started: 0,
    count: 0,
  },
  runtimeInstanceToken = Date.now() + '-' + Math.random().toString(36).slice(2),
  ACCEPTED_EVENT_CODES = new Set([
    'mount-initial',
    'mount-repeat',
    'category-switch-start',
    'category-switch-applied',
    'page-hide',
    'page-show',
    'gpu-lost',
    'gpu-restored',
  ])
const BREADCRUMB_CODE_MESSAGES = Object.freeze({
  'mount-initial': ['info', '3D 组件首次挂载'],
  'mount-repeat': ['warning', '3D 组件在当前页面重新挂载'],
  'category-switch-start': ['info', '3D 开始切换分类'],
  'category-switch-applied': ['info', '3D 分类状态已应用'],
  'page-hide': ['info', '3D 所在页面离开'],
  'page-show': ['info', '3D 所在页面显示'],
  'page-lifecycle': ['info', '3D 所在页面冻结状态变化'],
  'load-scene-change': ['info', '3D 户型切换，重新载入舞台'],
  'load-mode-change': ['info', '3D 灯光模式切换，重新载入舞台'],
  'load-bfcache': ['info', '3D 页面从返回缓存恢复，重新载入已释放的舞台'],
  'iframe-load-unexpected': ['warning', '3D 子页面出现非主动载入'],
  'stage-ready-repeat': ['warning', '3D 子页面重复初始化'],
  'source-adopt-start': ['info', '3D 开始采纳保存的户型修改'],
  'source-adopt-complete': ['info', '3D 已采纳保存的户型修改'],
  'source-adopt-failed': ['warning', '3D 户型修改采纳失败，尝试恢复原场景'],
  'gpu-lost': ['warning', '3D 图形上下文丢失'],
  'gpu-restored': ['info', '3D 图形上下文恢复'],
  'models-loading-resumed': ['info', '3D 已展示后再次加载模型'],
  'models-completion-resumed': ['info', '3D 已展示后再次完成模型替换'],
  // 分类过渡的性能采样（`category-transition-diagnostics`）。不在这里登记就会被 `reportLifecycleEvent` 的 hasOwnProperty 门禁直接丢掉。
  'category-transition-profile': ['info', '3D 分类过渡耗时'],
  'category-transition-slow': ['warning', '3D 分类过渡出现慢帧'],
  // 图形中断后用户点「重新加载 3D」：和自动恢复分开记，才能区分「自己好了」和「人工救回」。
  'load-graphics-recovery': ['warning', '用户重新载入图形中断的 3D 舞台'],
})
export function createLifecycleReporter(projectId: any, componentId: any) {
  try {
    const sanitizeIdSegment = (rawIdSegment: any) =>
        /^[\w-]{1,80}$/.test(String(rawIdSegment || '')) ? String(rawIdSegment) : '',
      reportContext = {
        projectId: sanitizeIdSegment(projectId),
        componentId: sanitizeIdSegment(componentId),
        phase: 'interaction3d-lifecycle',
      },
      readNowMs = () => globalThis.performance?.now?.() ?? Date.now(),
      nowMs = readNowMs(),
      diagnosticsKey = JSON.stringify([reportContext.projectId, reportContext.componentId])
    for (const [staleKey, staleDiagnostics] of mountDiagnosticsByInstance)
      nowMs - staleDiagnostics.at > 900000 && mountDiagnosticsByInstance.delete(staleKey)
    const mountDiagnostics = mountDiagnosticsByInstance.get(diagnosticsKey) || {
      at: nowMs,
      mounts: 0,
      events: new Map(),
    }
    for (
      mountDiagnostics.at = nowMs,
        mountDiagnostics.mounts = Math.min(1000000, mountDiagnostics.mounts + 1),
        mountDiagnosticsByInstance.delete(diagnosticsKey),
        mountDiagnosticsByInstance.set(diagnosticsKey, mountDiagnostics);
      mountDiagnosticsByInstance.size > 64;
    )
      mountDiagnosticsByInstance.delete(mountDiagnosticsByInstance.keys().next().value)
    const mountCount = mountDiagnostics.mounts,
      breadcrumbStore = createBreadcrumbStore(runtimeInstanceToken, ACCEPTED_EVENT_CODES),
      previousEvents = mountCount === 1 ? breadcrumbStore.previous(diagnosticsKey) : [],
      reportLifecycleEvent = (lifecycleEventCode: any, lifecycleEventCounts: Record<string, any> = {}) => {
        try {
          if (!Object.hasOwn(BREADCRUMB_CODE_MESSAGES, lifecycleEventCode)) return
          breadcrumbStore.remember(diagnosticsKey, lifecycleEventCode, lifecycleEventCounts)
          const hostLogger = window.HomeOSLog as HostLogger | undefined
          if (typeof hostLogger?.report != 'function') return
          const eventAtMs = readNowMs(),
            lastReportAtMs = mountDiagnostics.events.get(lifecycleEventCode)
          if (
            (lastReportAtMs !== undefined && eventAtMs - lastReportAtMs < 5000) ||
            ((eventAtMs - reportThrottleState.started >= 60000 || eventAtMs < reportThrottleState.started) &&
              ((reportThrottleState.started = eventAtMs), (reportThrottleState.count = 0)),
            reportThrottleState.count >= 30)
          )
            return
          mountDiagnostics.events.set(lifecycleEventCode, eventAtMs)
          reportThrottleState.count++

          const reportPayload: Record<string, any> = {
            build: '20260927-reload-diagnostics-v2',
            mountCount: mountCount,
            ...sanitizeCounts(lifecycleEventCounts),
          }
          lifecycleEventCode === 'mount-initial' &&
            previousEvents.length &&
            (reportPayload.previousEvents = previousEvents)
          const navigationType = (
            globalThis.performance?.getEntriesByType?.('navigation')?.[0] as PerformanceNavigationTiming | undefined
          )?.type
          ;['navigate', 'reload', 'back_forward', 'prerender'].includes(navigationType as string) &&
            (reportPayload.navigation = navigationType)
          const [reportLevel, eventMessage] = (BREADCRUMB_CODE_MESSAGES as any)[lifecycleEventCode]
          Promise.resolve(
            hostLogger.report(
              reportLevel,
              '3D 运行生命周期',
              eventMessage,
              {
                ...reportContext,
                code: lifecycleEventCode,
              },
              JSON.stringify(reportPayload),
            ),
          ).catch(() => {})
        } catch {
          /* 上报 / 观测类调用是 best-effort：观测通道失败不应中断业务主流程 */
        }
      }
    return (reportLifecycleEvent(mountCount === 1 ? 'mount-initial' : 'mount-repeat'), reportLifecycleEvent)
  } catch {
    return () => {}
  }
}
