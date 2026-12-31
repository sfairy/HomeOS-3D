import { createAccessMonitor } from './access-monitor'
import { createInteraction3dCover } from './cover'
import { createInteraction3dFocusLayout } from './presets'
import { hostLoadTiming } from '@/studio/bridge/scene/load-timing'
import { runtimeScriptUrl, runtimeStyleHref } from '@/studio/shared/util/asset-revision'
import { apiResponseErrorCode } from '@/core/base/user-message'
import { loadDiagnosticText, refreshStageResource } from '@/studio/shared/util/load-diagnostics'
/** 在 Error 上挂 HTTP 状态码与结构化错误码：授权校验失败时调用方按它分支。 */
type AccessError = Error & { status?: number; code?: string }

/** 宿主元素上的 bridge 扩展方法：3D 预览块挂在画布 DOM 里，编辑器通过这两个方法控制页面可见性与内容刷新。 */
type Interaction3dHostElement = HTMLElement & {
  isDashboardAppearanceBusy?: () => boolean
  updateDashboardAppearance?: (nextComponent: any, appearanceOptions?: { aborted?: boolean }) => void
  /** 页面可见性（编辑器切页时调用，避免后台空转）。 */
  setInteraction3dPageVisible?: (shouldShowPage: boolean) => void
  /**
   * 编辑开关：2D 编辑器里切换「编辑」时直接改已挂载实例，不重新挂载。
   * 关闭时同时退出视图/范围编辑并清掉弹窗预览。
   */
  setInteraction3dEditable?: (editable: boolean) => void
  /**
   * 内容更新：组件定义、宿主文档或目录元数据变化时调用。
   * `preserveState` 为 true 且非编辑态、所有输入引用都没变时只刷新宿主状态，不重算弹窗。
   */
  updateInteraction3d?: (
    nextComponent: any,
    contentDocument: any,
    entityMetadata?: any,
    entityTranslations?: any,
    entityTranslationSource?: any,
    page?: any,
    preserveState?: boolean,
    deviceMetadata?: any,
  ) => void
  /**
   * 3D 画面是否「已挂载但尚未呈现」（`editor-canvas-welcome.js` 的探针）。
   * 编辑器欢迎叠层据此决定是否继续等这一块 3D 出画面。
   */
  isInteraction3dPresentationPending?: () => boolean
  /** 当前失败短码与重试入口（编辑器/欢迎层可据此就地重试，而不是整页刷新）。 */
  getInteraction3dLoadIssue?: () => { code: string; text: string; retry: () => void } | null | undefined
}

/** 3D 交互实例（runtime.mountInteraction3d 的返回值）。 */
export type Interaction3dEditorView = {
  /** 视图是否已经就绪（不是「已挂载」）。 */
  ready?: boolean
  /** 是否处于视图编辑态。 */
  viewEditing?: boolean
  /** 是否处于导航位置调整态。 */
  navigationEditing?: boolean
  /** 是否处于弹窗位置拖拽调整态。 */
  popupEditing?: boolean
  /** 仪表盘检查器里当前正在拖拽调整的弹窗预设（`general` / `camera`）。 */
  popupEditingPreset?: string
  /** 是否处于范围编辑态。 */
  rangeEditing?: boolean
  setViewEditing?: (editing: boolean) => void
  setNavigationEditing?: (editing: boolean) => void
  setPopupEditing?: (editing: boolean, target?: string) => Promise<unknown> | unknown
  subscribeEdit?: (listener: (editEvent: any) => void) => () => void
  setAuthorized?: (authorized: boolean) => void
  setPageVisible?: (visible: boolean) => void
  closePopupLayoutPreview?: (...args: any[]) => any
  /** 天气效果预览：返回 false 表示当前画布不满足预览条件（正在视角/范围编辑、页面隐藏等）。 */
  previewWeather?: (weatherState: string) => boolean
  /** 订阅预览态：回调参数是正在预览的天气键，空串表示已回到真实天气；返回取消订阅函数。 */
  onWeatherPreviewChange?: (listener: (previewState: string) => void) => (() => void) | undefined
  closeWeatherPreview?: (...args: any[]) => any
  closeRangeEditor?: (...args: any[]) => any
  /** 实例自身可调用：锁定时用它收尾。 */
  (...args: any[]): any
  [memberName: string]: any
}

/** renderInteraction3d 的渲染上下文（由编辑器传入）。 */
type Interaction3dRenderOptions = {
  /** 预热：先不加载，等页面真正可见再挂载。 */
  prewarmStage?: boolean
  /** 可编辑：挂进 editorViewsById 并对外派发视图事件。 */
  editable?: boolean
  /** 内容文档（编辑器注入，更新时回填）。 */
  document?: any
  /** 清理钩子：bridge 把「停止交互」的收尾回调交给调用方保存。 */
  cleanup?: (stopInteraction: () => void) => void
  [optionName: string]: any
}

/**
 * 取一次 3D 交互授权。
 *
 * @param lifecycle 授权监视器 / 页面生命周期的取消信号：页面切走或重新校验时，
 * 这次请求要能被主动放弃，而不是留一个 12 秒的悬挂连接。
 *
 * 超时从 5s 放宽到 12s：墙屏/平板上首帧渲染会把主线程占满几百毫秒到数秒，
 * 5 秒在这个窗口里误判超时的概率不低，而误判的代价是「授权暂时无法验证」把户型盖住。
 */
export async function requestInteraction3dAccess(lifecycle?: AbortSignal) {
  const abortController = new AbortController(),
    accessTimeoutId = setTimeout(() => abortController.abort(), 12000),
    forwardAbort = () => {
      abortController.abort(lifecycle?.reason || 'lifecycle')
      prefetched?.controller?.abort(lifecycle?.reason || 'lifecycle')
    },
    accessSignal = abortController.signal
  const prefetched = window.HomeOSDisplayStartup?.take?.('/modules/interaction3d/access')
  const authStartedAt = Number(prefetched?.started || 0)
  lifecycle?.addEventListener('abort', forwardAbort, { once: true })
  prefetched?.controller?.signal.addEventListener('abort', () => abortController.abort('prefetch-aborted'), {
    once: true,
  })
  try {
    if (lifecycle?.aborted) throw new Error('3D access request cancelled')
    const accessResponse = prefetched
      ? await prefetched.result.then((entry: any) => entry.response)
      : await fetch('/api/v1/modules/interaction3d/access', {
          cache: 'no-store',
          credentials: 'same-origin',
          signal: accessSignal,
        })
    if (!accessResponse.ok) {
      const accessStatus = accessResponse.status,
        accessBody =
          accessStatus === 401 || accessStatus === 403 ? await accessResponse.json().catch(() => null) : null,
        accessError = new Error(
          accessStatus === 403
            ? '3D 交互授权不可用，请在授权信息中查看。'
            : accessStatus === 401
              ? '登录状态已失效，请重新登录。'
              : '暂时无法验证 3D 交互授权，请稍候重试。',
        ) as AccessError
      accessError.status = accessStatus
      accessError.code = apiResponseErrorCode(accessResponse, accessBody)
      throw accessError
    }
    const responseBody = prefetched
      ? await prefetched.result.then((entry: any) => entry.payload)
      : await accessResponse.json()
    if (responseBody && authStartedAt > 0) {
      const consumedSeconds = Math.max(0, Date.now() - authStartedAt) / 1000
      responseBody.validForSeconds = Number(responseBody.validForSeconds) - consumedSeconds
    }
    if (
      responseBody?.allowed !== true ||
      !Number.isFinite(Number(responseBody.validForSeconds)) ||
      Number(responseBody.validForSeconds) <= 0
    ) {
      const accessGrantError = new Error('暂时无法验证 3D 交互授权，请稍候重试。')
      throw (((accessGrantError as AccessError).status = responseBody?.allowed === false ? 403 : 502), accessGrantError)
    }
    return responseBody
  } finally {
    lifecycle?.removeEventListener('abort', forwardAbort)
    clearTimeout(accessTimeoutId)
  }
}
/** runtime 模块的动态 import 缓存：并发挂载只加载一次；加载失败时清空缓存，下次可重试。 */
let interaction3dRuntimePromise: any
let interaction3dRuntimeAttempt = 0
function resetInteraction3dRuntimeCache() {
  interaction3dRuntimeAttempt += 1
  interaction3dRuntimePromise = null
}
function loadInteraction3dRuntime() {
  return (
    interaction3dRuntimePromise ||
      (interaction3dRuntimePromise = import(/* @vite-ignore */ runtimeScriptUrl(interaction3dRuntimeAttempt)).catch(
        (runtimeImportError) => {
          // 浏览器模块映射会记住同一 URL 的失败结果：递增 retry 序号后再试，才能绕开坏缓存。
          throw ((interaction3dRuntimePromise = null), (interaction3dRuntimeAttempt += 1), runtimeImportError)
        },
      )),
    interaction3dRuntimePromise
  )
}
const BRIDGE_STATE_KEY = Symbol.for('homeos.interaction3d-bridge-state')
type Interaction3dBridgeState = {
  accessMonitor: any
  editorViewsById: Map<string, Interaction3dEditorView>
  viewListenersById: Map<string, Set<(viewError?: any) => void>>
}
/**
 * 主应用与 `modules/runtime/*` 是两套独立构建，`bridge.ts` 会在两边各打包一份。
 * 模块级状态必须挂到 `globalThis` 共享，否则动态模块里的 `getInteraction3dEditorView`
 * 永远查不到主应用挂载的 3D 实例（表现为点击「户型渲染」没反应或提示「户型还在加载」）。
 */
function sharedBridgeState(): Interaction3dBridgeState {
  const target = globalThis as unknown as Record<symbol, Interaction3dBridgeState | undefined>
  return (target[BRIDGE_STATE_KEY] ||= {
    accessMonitor: null,
    editorViewsById: new Map(),
    viewListenersById: new Map(),
  })
}
const bridgeState = sharedBridgeState(),
  editorViewsById = bridgeState.editorViewsById,
  viewListenersById = bridgeState.viewListenersById
const floorMetadataById = new Map<string, any>()
const floorMetadataListenersById = new Map<string, Set<(metadata: any, failed?: boolean) => void>>()
function emitFloorMetadata(editorId: string, failed = false) {
  for (const listener of floorMetadataListenersById.get(editorId) || [])
    listener(getInteraction3dFloorMetadata(editorId), failed)
}
function getInteraction3dFloorMetadata(editorId: string) {
  const metadata = floorMetadataById.get(editorId)?.metadata
  if (!metadata) return
  const { floorGap, uniformOverviewStack, floors = [] } = metadata
  return {
    floorGap,
    uniformOverviewStack,
    floors: floors.map(({ id, name, number }: any) => ({ id, name, number })),
  }
}
export function observeInteraction3dFloors(
  editorId: string,
  listener: (metadata: any, failed?: boolean) => void,
  signal: AbortSignal,
) {
  if (signal.aborted) return
  floorMetadataListenersById.has(editorId) || floorMetadataListenersById.set(editorId, new Set())
  const listeners = floorMetadataListenersById.get(editorId)!
  listeners.add(listener)
  listener(getInteraction3dFloorMetadata(editorId))
  signal.addEventListener(
    'abort',
    () => {
      listeners.delete(listener)
      listeners.size || floorMetadataListenersById.delete(editorId)
    },
    { once: true },
  )
}
function emitEditorViewEvent(editorViewId: string, listenerError: any = null) {
  for (const viewListener of viewListenersById.get(editorViewId) || []) viewListener(listenerError)
}
export function getInteraction3dEditorView(editorId: string) {
  return editorViewsById.get(editorId)
}
/**
 * 2D 编辑开关直接作用到已挂载实例：打开时进入视图编辑，关闭时同时收掉
 * 位置/范围编辑与弹窗预览，避免切回浏览态后仍残留可拖拽的把手。
 */
export function waitInteraction3dEditorView(targetEditorId: string): Promise<Interaction3dEditorView> {
  return new Promise((resolveView, rejectView) => {
    const removeViewWaiter = () => {
        clearTimeout(waitTimeoutId)
        viewListenersById.get(targetEditorId)?.delete(handleViewUpdate)
        viewListenersById.get(targetEditorId)?.size || viewListenersById.delete(targetEditorId)
      },
      handleViewUpdate = (viewError: any = null) => {
        const editorView = editorViewsById.get(targetEditorId)
        viewError
          ? (removeViewWaiter(), rejectView(viewError))
          : editorView?.ready && editorView.metadata && (removeViewWaiter(), resolveView(editorView))
      },
      waitTimeoutId = setTimeout(() => {
        removeViewWaiter()
        rejectView(new Error('户型准备较慢，请稍候重试。'))
      }, 25000)
    viewListenersById.has(targetEditorId) || viewListenersById.set(targetEditorId, new Set<(viewError?: any) => void>())
    viewListenersById.get(targetEditorId)!.add(handleViewUpdate)
    handleViewUpdate()
  })
}
export function cancelOtherInteraction3dViews(currentEditorId: string) {
  for (const [otherEditorId, otherEditorView] of editorViewsById) {
    otherEditorId !== currentEditorId && otherEditorView.viewEditing && otherEditorView.setViewEditing!(false)
    otherEditorId !== currentEditorId &&
      otherEditorView.navigationEditing &&
      otherEditorView.setNavigationEditing?.(false)
    otherEditorId !== currentEditorId && otherEditorView.popupEditing && otherEditorView.setPopupEditing?.(false)
    otherEditorId !== currentEditorId && otherEditorView.closePopupLayoutPreview?.()
    otherEditorId !== currentEditorId && otherEditorView.rangeEditing && otherEditorView.closeRangeEditor?.()
  }
}
function getAccessMonitor() {
  if (bridgeState.accessMonitor) return bridgeState.accessMonitor
  const monitor = createAccessMonitor({
    requestGrant: requestInteraction3dAccess,
  })
  bridgeState.accessMonitor = monitor
  document.addEventListener('visibilitychange', () => (document.hidden ? monitor.suspend() : monitor.resume()))
  window.addEventListener('pagehide', () => monitor.suspend())
  window.addEventListener('pageshow', () => {
    document.hidden || monitor.resume()
  })
  document.hidden && monitor.suspend()
  return monitor
}
export function subscribeInteraction3dAccess(onAccessChange: any) {
  return getAccessMonitor().subscribe(onAccessChange)
}

export function syncInteraction3dUiScale(hostElement: any) {
  const layoutWidth = Number(hostElement?.offsetWidth) || 0,
    visualWidth = Number(hostElement?.getBoundingClientRect?.().width) || 0
  if (!layoutWidth || !visualWidth) return

  hostElement.style.setProperty('--i3d-visual-scale', String(Math.min(6, Math.max(1, layoutWidth / visualWidth))))
}
export function renderInteraction3d(component: any, options: Interaction3dRenderOptions = {}) {
  const hostElement: Interaction3dHostElement = document.createElement('section')
  hostElement.className = 'hb-interaction3d-host'
  hostElement.setAttribute('role', 'region')
  hostElement.setAttribute('aria-label', '3D 交互')
  let isDisposed = false,
    isMounting = false,
    isMounted = false,
    isPresented = false,
    operationCount = 0,
    interaction3dInstance: any,
    isPageVisible = options.prewarmStage !== true
  // 欢迎叠层的探针：只有「已挂载 + 还没呈现」才算待定。授权中/失败、已销毁都返回 false，
  // 否则授权被拒时欢迎层会一直盖着画布（上游同样只在真正等画面时返回 true）。
  hostElement.isInteraction3dPresentationPending = () => isMounted && !isPresented
  hostElement.getInteraction3dLoadIssue = describeLoadIssue
  hostElement.isDashboardAppearanceBusy = () => !!interaction3dInstance?.isDashboardAppearanceBusy?.()
  hostElement.updateDashboardAppearance = (nextComponent, appearanceOptions = {}) => {
    if (isDisposed || appearanceOptions.aborted) return
    component = nextComponent
    interaction3dInstance?.updateDashboardAppearance?.(nextComponent, appearanceOptions)
  }
  hostElement.setInteraction3dPageVisible = (shouldShowPage) => {
    isPageVisible = shouldShowPage !== false
    interaction3dInstance?.setPageVisible?.(isPageVisible)
  }
  let styleLinkElement: any
  hostLoadTiming('i3d-host-created')
  // 授权校验与 runtime 模块下载互不依赖：先把模块请求发出去，授权通过时多半已在缓存里。
  loadInteraction3dRuntime().catch(() => {})
  const focusLayout = createInteraction3dFocusLayout(hostElement, options)
  hostElement.setInteraction3dEditable = (nextEditable) => {
    const isEditableEnabled = nextEditable === true
    if (!!options.editable === isEditableEnabled) return
    isEditableEnabled && interaction3dInstance?.setEditable
      ? interaction3dInstance.setEditable(isEditableEnabled)
      : (options.editable = isEditableEnabled)
    isEditableEnabled && interaction3dInstance
      ? editorViewsById.set(component.id, interaction3dInstance)
      : editorViewsById.get(component.id) === interaction3dInstance && editorViewsById.delete(component.id)
    emitEditorViewEvent(component.id, isEditableEnabled ? undefined : new Error('已切换到仪表盘。'))
    focusLayout.refresh()
  }
  hostElement.classList.toggle('is-background-hidden', component.properties?.backgroundVisible === false)
  hostElement.updateInteraction3d = (
    nextComponent,
    contentDocument,
    entityMetadata = options.entityMetadata,
    entityTranslations = options.entityTranslations,
    entityTranslationSource = options.entityTranslationSource,
    page = options.page,
    preserveState = false,
    deviceMetadata = options.deviceMetadata,
  ) => {
    if (
      preserveState &&
      !options.editable &&
      nextComponent === component &&
      contentDocument === options.document &&
      page === options.page &&
      entityMetadata === options.entityMetadata &&
      deviceMetadata === options.deviceMetadata &&
      entityTranslations === options.entityTranslations &&
      entityTranslationSource === options.entityTranslationSource
    ) {
      interaction3dInstance?.refreshHostStates?.()
      return
    }
    ;(component = nextComponent),
      (options.document = contentDocument),
      (options.page = page),
      hostElement.classList.toggle('is-background-hidden', component.properties?.backgroundVisible === false),
      interaction3dInstance?.update(
        component.properties || {},
        undefined,
        null,
        component,
        entityMetadata,
        entityTranslations,
        entityTranslationSource,
        deviceMetadata,
      ),
      Object.assign(options, { entityMetadata, deviceMetadata, entityTranslations, entityTranslationSource }),
      focusLayout.refresh()
  }
  // 当前失败短码：屏上提示、编辑器欢迎层与客服工单都读它，而不是原始英文错误。
  let loadIssueCode = ''
  function describeLoadIssue() {
    return loadIssueCode
      ? { code: loadIssueCode, text: loadDiagnosticText(loadIssueCode), retry: retryLoadIssue }
      : interaction3dInstance?.getLoadIssue?.()
  }
  /**
   * 就地重试：样式/程序/舞台类失败先带 integrity 复核资源再重新挂载；
   * 授权类失败重新走一次授权校验。重试成功后订阅回调会重新触发挂载。
   */
  function retryLoadIssue() {
    const issueCode = loadIssueCode
    if (!issueCode) return
    loadIssueCode = ''
    if (issueCode === '3D-H01' || issueCode === '3D-H02' || issueCode === '3D-S01' || issueCode === '3D-S02') {
      // 资源复核按失败环节选目标：样式 → style，程序 → studio，舞台页面/程序 → startup。
      const kind =
        issueCode === '3D-H01' ? 'style' : issueCode === '3D-S01' || issueCode === '3D-S02' ? 'startup' : 'studio'
      void refreshStageResource(hostElement.ownerDocument, kind)
        .catch(() => false)
        .then(() => {
          // chunk 可能被缓存成坏副本：换 URL 序号并清掉动态 import 缓存再挂载。
          resetInteraction3dRuntimeCache()
          getAccessMonitor().retry()
        })
      return
    }
    getAccessMonitor().retry()
  }
  /** 渲染「失败 + 短码 + 重试此户型」，并同步给编辑器。 */
  function renderLoadError(code: string, detail?: any) {
    loadIssueCode = code
    const messageText = loadDiagnosticText(code) || '户型暂时无法载入，请稍候重试。'
    const errorElement = document.createElement('div')
    errorElement.className = 'i3d-access-pending is-load-error'
    errorElement.textContent = messageText
    errorElement.setAttribute('role', 'status')
    const retryButton = document.createElement('button')
    retryButton.type = 'button'
    retryButton.className = 'i3d-load-retry'
    retryButton.textContent = '重试此户型'
    retryButton.onclick = (retryEvent: Event) => {
      retryEvent.stopPropagation(), retryLoadIssue()
    }
    errorElement.append(retryButton)
    syncInteraction3dUiScale(hostElement)
    hostElement.replaceChildren(errorElement)
    hostElement.dataset.access = 'pending'
    hostElement.setAttribute('aria-busy', 'false')
    try {
      window.HomeOSLog?.error?.(
        detail instanceof Error ? detail : new Error(messageText),
        {
          projectId: options.document?.projectId || '',
          componentId: component.id,
          phase: 'interaction3d-load',
          code,
        },
        messageText,
      )
    } catch {
      /* 错误上报 best-effort：上报失败不应掩盖原始加载失败 */
    }
    isDisposed || !options.editable || emitEditorViewEvent(component.id, new Error(messageText))
  }
  function lockInteraction3d(lockCode = '3D-A02') {
    loadIssueCode = lockCode
    focusLayout.setActive(false)
    operationCount += 1
    isMounting = false
    isMounted = false
    isPresented = false
    editorViewsById.get(component.id) === interaction3dInstance && editorViewsById.delete(component.id)
    isDisposed ||
      emitEditorViewEvent(
        component.id,
        new Error(loadDiagnosticText(lockCode) || '3D 户型暂不可用，请检查授权或重新载入。'),
      )
    interaction3dInstance?.()
    interaction3dInstance = null
    styleLinkElement?.remove()
    styleLinkElement = null
    hostElement.dataset.access !== 'locked' &&
      hostElement.replaceChildren(
        createInteraction3dCover({
          lines: [loadDiagnosticText(lockCode) || '请移步商店购买3D交互包', '购买后请重启本项目'],
        }),
      )
    hostElement.dataset.access = 'locked'
    hostElement.setAttribute('aria-busy', 'false')
  }
  const unsubscribeAccess = subscribeInteraction3dAccess(async (accessState: any) => {
    if (isDisposed) return
    if (!accessState.allowed) {
      if (accessState.status === 'denied') return lockInteraction3d(accessState.code || '3D-A02')
      if ((interaction3dInstance?.setAuthorized(false), hostElement.dataset.access === 'locked')) {
        hostElement.setAttribute('aria-busy', accessState.status === 'checking' ? 'true' : 'false')
        return
      }
      // 「暂时无法验证」是临时态：已经呈现出来的户型不能被错误块盖掉，
      // 只有还没呈现时才需要告诉用户「稍后重试」以及给一个重试入口。
      hostElement.dataset.access = 'pending'
      hostElement.setAttribute('aria-busy', accessState.status === 'checking' ? 'true' : 'false')
      if (accessState.status === 'unavailable') {
        if (!isPresented) renderLoadError('3D-A03')
        return
      }
      if (!isMounted) {
        operationCount += 1
        isMounting = false
        const pendingElement = document.createElement('div')
        pendingElement.className = 'i3d-access-pending'
        pendingElement.setAttribute('role', 'status')
        pendingElement.setAttribute('aria-label', accessState.message || '正在准备 3D 户型')
        pendingElement.textContent = accessState.message || '正在准备 3D 户型…'
        syncInteraction3dUiScale(hostElement)
        hostElement.replaceChildren(pendingElement)
      }
      return
    }
    if (isMounted) {
      loadIssueCode = ''
      interaction3dInstance?.setAuthorized(true)
      hostElement.dataset.access = 'allowed'
      hostElement.setAttribute('aria-busy', 'false')
      options.editable && emitEditorViewEvent(component.id)
      return
    }
    if (isMounting) return
    isMounting = true
    // 2D 编辑器会在双击/回车后再补一次挂载请求；用宿主标记挡住重复进入。
    hostElement.dataset.interaction3dEntryPending = 'true'
    const operationToken = ++operationCount
    hostLoadTiming('i3d-access-granted')
    try {
      const runtimeModule = await loadInteraction3dRuntime()
      hostLoadTiming('i3d-runtime-loaded')
      if (isDisposed || operationToken !== operationCount || document.hidden) return
      styleLinkElement = document.createElement('link')
      styleLinkElement.rel = 'stylesheet'
      styleLinkElement.href = runtimeStyleHref(interaction3dRuntimeAttempt)
      styleLinkElement.onload = () => {
        styleLinkElement.isConnected && (hostElement.dataset.styleState = 'ready')
      }
      styleLinkElement.onerror = () => {
        if (isDisposed || !styleLinkElement?.isConnected) return
        ;(operationCount += 1), (isMounting = false), (isMounted = false)
        const mountedInstance = interaction3dInstance
        interaction3dInstance?.(),
          (interaction3dInstance = null),
          mountedInstance &&
            editorViewsById.get(component.id) === mountedInstance &&
            editorViewsById.delete(component.id),
          (hostElement.dataset.styleState = 'error')
        renderLoadError('3D-H01')
      }
      hostElement.append(styleLinkElement)
      // 编辑器/编辑工作区里用 <dialog open> 承载，供读屏与焦点语义；只读预览仍是普通 div。
      const isEditorMount = options.editable === true || options.editorWorkspace === true,
        mountElement = document.createElement(isEditorMount ? 'dialog' : 'div')
      isEditorMount &&
        (mountElement.setAttribute('open', ''),
        mountElement.setAttribute('role', 'region'),
        mountElement.setAttribute('aria-label', '3D 交互户型'))
      ;[...hostElement.childNodes].forEach((childNode) => {
        childNode !== styleLinkElement && childNode.remove()
      })
      hostElement.append(mountElement)
      isPresented = false
      interaction3dInstance = runtimeModule.mountInteraction3d(mountElement, {
        component: component,
        context: options,
        onPresented: () => {
          ;(isPresented = true), focusLayout.refresh(), options.editable && emitEditorViewEvent(component.id)
          options.editorWorkspace &&
            (floorMetadataById.set(component.id, interaction3dInstance), emitFloorMetadata(component.id))
        },
        onLoadError: (loadError: any) => {
          options.editable && emitEditorViewEvent(component.id, loadError)
          options.editorWorkspace && emitFloorMetadata(component.id, true)
        },
        onFocusChange: (isFocused: any) => focusLayout.setActive(isFocused),
      })
      interaction3dInstance.setPageVisible?.(isPageVisible)
      options.editable && editorViewsById.set(component.id, interaction3dInstance)
      hostElement.dataset.access = 'allowed'
      hostElement.setAttribute('aria-busy', 'false')
      isMounted = true
      isMounted = true
    } catch (runtimeLoadError: any) {
      if (!isDisposed && operationToken === operationCount) {
        styleLinkElement?.remove()
        styleLinkElement = null
        renderLoadError('3D-H02', runtimeLoadError)
      }
    } finally {
      if (operationToken === operationCount) {
        isMounting = false
        delete hostElement.dataset.interaction3dEntryPending
      }
    }
  })
  /**
   * 页面重新可见时自动重试（上游 `3D-A03` 这类「暂时无法验证」会自愈）。
   *
   * 只重试**可恢复**的短码：授权暂时不可用、样式/程序/舞台资源失败。
   * `3D-A01`/`3D-A02` 是确定性拒绝（登录失效 / 授权未开放），自动重试只会刷失败请求；
   * `3D-G01` 是设备没有图形能力，重试无用。
   */
  const AUTO_RETRY_CODES = new Set(['3D-A03', '3D-H01', '3D-H02', '3D-S01', '3D-S02'])
  const retryWhenVisible = () => {
    if (isDisposed || document.hidden || !AUTO_RETRY_CODES.has(loadIssueCode)) return
    retryLoadIssue()
  }
  document.addEventListener('visibilitychange', retryWhenVisible)
  window.addEventListener('pageshow', retryWhenVisible)
  window.addEventListener('online', retryWhenVisible)
  return (
    options.cleanup?.(() => {
      // 组件被删除/卸载时广播，编辑器借此收掉借用的 3D 预览会话。
      hostElement.ownerDocument?.dispatchEvent?.(
        new CustomEvent('hb-i3d-component-removed', {
          detail: {
            componentId: component.id,
            projectId: options.document?.projectId || '',
          },
        }),
      )
      isDisposed = true
      floorMetadataById.delete(component.id)
      emitFloorMetadata(component.id, true)
      unsubscribeAccess()
      document.removeEventListener('visibilitychange', retryWhenVisible)
      window.removeEventListener('pageshow', retryWhenVisible)
      window.removeEventListener('online', retryWhenVisible)
      lockInteraction3d('3D 交互已停止。')
      focusLayout.dispose()
    }),
    hostElement
  )
}
