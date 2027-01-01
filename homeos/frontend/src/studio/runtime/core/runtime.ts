import { STUDIO_RANGE_SCENE_ID } from '@/studio/shared/scene/studio-light-ranges'
import { createPopupLayoutPreview, createFocusDevicePopup, popupHeightDraft } from './popup-preview'
import { createGraphicsRecovery } from './graphics-recovery'
import { createLightStream } from '../devices/light/light'
import { createPopupExtras } from '../panels/popup-extras'
import { createCoverMemoryClient } from '../devices/cover/cover'
import { interaction3dControlTimeout } from '@/studio/shared/util/control-timeout'
import { GENERIC_DEVICE_KINDS, genericDeviceProfile } from '../devices/device/device'
import { MEDIA_DEVICE_KINDS, isMediaDeviceKind, mediaDeviceBindings, mediaDeviceProfile } from '@/studio/bridge/presets'
import { createSecurityAlarmOverlay, overlayEligibleAlarms, securityAlarmReadings } from '../security/security'
import { cameraSourceConfigured } from '../devices/camera/camera'
import { carTireEntities, carTireModelType } from '../devices/vehicle/vehicle'
import { createWeatherEffects } from '../environment/weather-effects'
import { normalizeSceneStyle } from '@/studio/shared/scene-styles'
import { normalizeGroundQuad, type WeatherGroundQuad } from '../environment/weather/ground-quad'
import { boundWeatherEntityId, weatherEntityIds, weatherEntityState } from '@/studio/platform/weather-settings'
import { createWeatherAtmospherePublisher } from './weather-atmosphere-publish'
import { createWeatherPreview } from './weather-preview'
import { ensureInteraction3dSelectControls } from '../config/select-controls'
import { createLabelConfigPatch } from './state-update-plan'
import { createStateRevision } from './state-revision'
import { createLifecycleReporter } from './lifecycle-reporter'
import { countStateSend } from '@/core/perf/render-counters'
import { applyStageGpuHint, createStageFrameLazyMountGate, scheduleSlowLoadHint } from './stage-frame-lazy-mount'
import { disposeStageFrameElement } from './stage/stage-dispose'
import { hostLoadTiming } from '@/studio/bridge/scene/load-timing'
import { forwardedStageFlags } from '@/studio/bridge/scene/stage-flags'
import { vacuumStatusBinding } from '@/studio/shared/device'
import { normalizeInteraction3dLightingMode } from '@/studio/bridge/definition'
import { entityNumberFormats, temperatureHumidityEntities } from '@/studio/bridge/temperature-humidity'
import { stageFontParams } from '@/studio/shared/dashboard-fonts'
import { describeStageFailure } from '@/studio/shared/util/stage-failure-message'
import { loadDiagnosticText } from '@/studio/shared/util/load-diagnostics'
import { controlErrorText } from '@/studio/shared/util/control-error'
import { extraSourceDevices } from '@/studio/shared/extra-sources'
import { hasControlBinding } from './control-bindings'
import { isHostPopupPreviewCommand, shouldSkipFocusDevicePopup } from './focus-popup-policy'
import { devicePopupSettings } from '@/studio/shared/popup-placement'
import { saverActive } from '@/studio/renderer/display-visibility'
import { DisposeRegistry } from '@/studio/platform/dispose-registry'
import type { RuntimeContextBag, RuntimeEditState, RuntimeMountOptions } from './runtime-contracts'
const INTERACTION3D_API_BASE = '/api/v1/modules/interaction3d',
  HA_SOURCE_SWITCHED_MESSAGE = 'Home Assistant 来源已切换，操作结果未确认。',
  // 配置里出现的实体 id；用于生成 `number-formats` 映射
  ENTITY_ID_VALUE_PATTERN = /^[a-z_]+\.[a-z0-9_]+$/,
  referencedEntityIds = (value: any, collected = new Set<string>()): Set<string> => {
    if (typeof value == 'string') {
      ENTITY_ID_VALUE_PATTERN.test(value) && collected.add(value)
    } else if (Array.isArray(value)) {
      for (const entry of value) referencedEntityIds(entry, collected)
    } else if (value && typeof value == 'object') {
      for (const entry of Object.values(value)) referencedEntityIds(entry, collected)
    }
    return collected
  }
export function mountInteraction3d(
  hostElement: HTMLElement,
  {
    component: componentDescriptor,
    context: runtimeContext = {} as RuntimeContextBag,
    editing: isEditing = false,
    editingModule: editingModuleKind = 'light',
    editingSecurityKind = '',
    editingVacuumId = '',
    editingShowAllLabels = false,
    rangeEditorOnly: isRangeEditorOnly = false,
    onEdit = (_editState?: RuntimeEditState) => {},
    onReady = (_componentMetadata?: unknown) => {},
    onStates: onStatesUpdate = null,
    onPresented = () => {},
    onLoadError = (_error?: unknown) => {},
    onFocusChange = (_nextFocusActive?: boolean) => {},
  }: RuntimeMountOptions,
) {
  hostElement.className = 'hb-interaction3d-runtime'
  // 3D 图形中断恢复层：上下文丢失且未在宽限期内恢复时给出「重新载入」出口。
  const graphicsRecovery = createGraphicsRecovery({
    host: hostElement,
    // 图形中断/恢复同步到加载短码：`3D-G02` 等恢复、`3D-G01` 为恢复失败。
    onPhase: (recoveryPhase) => {
      if (recoveryPhase === 'lost') currentLoadCode = '3D-G02'
      else if (recoveryPhase === 'failed') currentLoadCode = '3D-G01'
      else if (recoveryPhase === null && currentLoadCode.startsWith('3D-G')) currentLoadCode = ''
    },
    // 「人工重载」要单独记一条生命周期事件（`load-graphics-recovery`）：上报器在下面才创建，这个闭包晚绑定，调用时才取值，所以顺序无碍。
    onReload: () => {
      reportRuntimeLifecycle('load-graphics-recovery')
      window.location.reload()
    },
  })
  // 3D 配置类弹窗里的原生 <select> 统一换自绘下拉：各编辑入口（配置 / 安防 / 存在感应 / 音箱）都从这里挂载运行时，所以在这挂一次就够；装饰器本身幂等，只接管 3D 弹窗内的 select。
  ensureInteraction3dSelectControls()
  let componentProperties = structuredClone(componentDescriptor.properties || {}),
    isDisposed = false,
    isAuthorized = true,
    showAllLabels = editingShowAllLabels === true,
    selectedId = '',
    // 当前加载失败短码（`3D-D01` 等）：屏上提示与 `getLoadIssue` 都读它。
    currentLoadCode = '',
    loadingTimeoutId: any,
    handoffRevealTimeoutId: any = null,
    componentMetadata: any,
    isPageHidden = false
  const canPrewarmStage = () =>
    runtimeContext.prewarmStage === true && !isScenePresented && !hasLoadFailed && !isPreviewSuspended
  let popupLayoutPreview: any = null,
    focusDevicePopup: any = null
  function disposeFocusDevicePopup() {
    focusDevicePopup?.dispose()
    focusDevicePopup = null
  }
  const collectVacuumEntries = () =>
    (componentProperties.devices?.vacuums || []).map((vacuumEntry: any) =>
      vacuumStatusBinding(vacuumEntry, runtimeContext.entityMetadata),
    )
  /** 当前配置里所有可能进入弹窗的附加卡片（上游环境集合 + 设备集合）。 */
  const collectPopupExtraControls = () =>
    [
      ...Object.values(componentProperties.environment || {}).flatMap((collection: any) =>
        Array.isArray(collection) ? collection : [],
      ),
      ...Object.values(componentProperties.devices || {}).flatMap((collection: any) =>
        Array.isArray(collection) ? collection : [],
      ),
      ...(componentProperties.security?.cameras || []),
    ].flatMap((configuredItem: any) =>
      Array.isArray(configuredItem?.extraControls) ? configuredItem.extraControls : [],
    )
  /** 按当前设备目录把附加实体名前置去掉（上游 `ln`）：输出 `popupDeviceNames` / `linkedDeviceNames` 与来源标识。 */
  const popupCatalogContextForExtras = (extraControls: any[] = []) => {
    const catalog = runtimeContext.getPopupCatalog?.() || runtimeContext,
      { entityMetadata, deviceMetadata, entityTranslationSource } = catalog,
      popupDeviceNames: Record<string, string> = {},
      linkedDeviceNames: Record<string, string> = Object.create(null),
      catalogContext = {
        popupCatalogSource: entityTranslationSource,
        popupDeviceNames: popupDeviceNames,
        linkedDeviceNames: linkedDeviceNames,
      }
    if (
      typeof currentHaSource == 'string' &&
      typeof entityTranslationSource == 'string' &&
      entityTranslationSource !== currentHaSource
    )
      return catalogContext
    for (const extraControl of extraControls) {
      if (!extraControl || extraControl.independent) continue
      const extraEntityId = extraControl.entityId,
        extraSourceDeviceId = extraControl.sourceDeviceId
      if (!extraEntityId) continue
      const entityMetadataEntry = entityMetadata?.get?.(extraEntityId),
        extraDeviceEntry = deviceMetadata?.get?.(
          extraSourceDeviceId || entityMetadataEntry?.deviceId || entityMetadataEntry?.device_id,
        ),
        extraDeviceName = extraDeviceEntry?.nameByUser || extraDeviceEntry?.name_by_user || extraDeviceEntry?.name
      if (!extraDeviceName) continue
      extraSourceDeviceId
        ? (linkedDeviceNames[extraSourceDeviceId] = extraDeviceName)
        : (popupDeviceNames[extraEntityId] = extraDeviceName)
    }
    return catalogContext
  }
  /** 摄像头 / 扫地机弹窗里的附加卡片宿主（上游 `jt`）。只在条目配置了 `extraControls` 时创建；控制请求直发 `/control`，不走舞台帧。 */
  function createDeviceExtrasController(kind: 'camera' | 'vacuum', itemTarget: any, editing: boolean) {
    if (!itemTarget?.extraControls?.length) return null
    const controllerDocument = hostElement.ownerDocument || document,
      extrasHostElement = controllerDocument.createElement('div')
    extrasHostElement.className = 'i3d-attached-cards'
    const generation = reloadGeneration
    const findCurrentItem = () =>
      (kind === 'camera' ? componentProperties.security?.cameras : collectVacuumEntries())?.find(
        (candidate: any) => candidate.id === itemTarget.id,
      )
    const extras = createPopupExtras({
      host: extrasHostElement,
      parentStage: true,
      onLayout(layoutItem: any, layout: unknown) {
        if (
          !isDisposed &&
          isEditing &&
          isAuthorized &&
          (selectedId === layoutItem.id || selectedId === kind + ':' + layoutItem.id)
        )
          notifyEditSubscribers({
            action: 'device-layout',
            id: layoutItem.id,
            extraControls: layout,
          })
      },
      onRemove(removeItem: any, entityId: string) {
        if (
          !isDisposed &&
          isEditing &&
          isAuthorized &&
          (selectedId === removeItem.id || selectedId === kind + ':' + removeItem.id)
        )
          notifyEditSubscribers({
            action: 'extra-control-remove',
            id: removeItem.id,
            entityId,
          })
      },
      async onControl(extraCommand: any) {
        const currentItem = findCurrentItem(),
          boundExtraCommand = currentItem
            ? {
                ...extraCommand,
                bindingId: currentItem.id,
                bindingFloorId: currentItem.floorId,
                bindingModelId: currentItem.modelId,
              }
            : extraCommand
        if (
          editing ||
          isDisposed ||
          isEditing ||
          runtimeContext.editable ||
          !isAuthorized ||
          generation !== reloadGeneration ||
          currentItem?.id !== itemTarget.id ||
          !currentItem?.extraControls?.some((entry: any) => entry.entityId === extraCommand.entityId) ||
          !hasControlBinding(componentProperties, boundExtraCommand)
        )
          throw new Error('此附加功能已不可用，请重新打开弹窗。')
        const entityState = getCurrentStates()[extraCommand.entityId],
          expectedHaSource = entityState?.newState?.haSource ?? entityState?.haSource ?? currentHaSource ?? '',
          controlResponse = await fetch(INTERACTION3D_API_BASE + '/control', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              ...boundExtraCommand,
              expectedHaSource: expectedHaSource,
              projectId: hostProjectId,
              componentId: componentDescriptor.id || '',
            }),
          }),
          controlResult = await controlResponse.json().catch(() => ({}))
        if (!controlResponse.ok)
          throw new Error(
            typeof controlResult.detail == 'string'
              ? controlResult.detail
              : controlResult.detail?.message || '设备操作失败。',
          )
        return controlResult.result
      },
    })
    const update = () => {
      if (isDisposed) return
      const currentItem = findCurrentItem()
      if (!currentItem) return
      const extraControls = currentItem.extraControls || [],
        numberFormats = entityNumberFormats(
          extraControls.map((controlEntry: any) => controlEntry.entityId),
          runtimeContext.entityMetadata,
        )
      extras.update({
        item: { ...currentItem, deviceKind: kind },
        haSource: currentHaSource,
        states: getCurrentStates(),
        editing: editing,
        theme: hostElement.dataset.sceneStyle,
        ...popupCatalogContextForExtras(extraControls),
        numberFormats: numberFormats,
      })
    }
    update()
    return {
      host: extrasHostElement,
      update,
      dispose: () => extras.dispose(),
    }
  }
  function openFocusDevicePopup(popupTargetId: any, forcePreview = false) {
    disposeFocusDevicePopup()
    const focusDeviceKind = popupTargetId?.startsWith('camera:')
        ? 'camera'
        : popupTargetId?.startsWith('vacuum:') || editingModuleKind === 'vacuum'
          ? 'vacuum'
          : null,
      focusDeviceId = popupTargetId?.replace(/^(camera|vacuum):/, ''),
      focusDeviceItem = (
        focusDeviceKind === 'camera'
          ? componentProperties.security?.cameras
          : focusDeviceKind === 'vacuum'
            ? collectVacuumEntries()
            : []
      )?.find((deviceCandidate: any) => deviceCandidate.id === focusDeviceId)
    if (!focusDeviceItem) return
    // 0.9.9：扫地机「仅聚焦」不弹控制面板；只有预览/拖拽显式强制时才打开。
    if (shouldSkipFocusDevicePopup(focusDeviceKind, focusDeviceItem.clickAction, forcePreview)) return
    const focusDeviceExtras =
        focusDeviceKind === 'camera' || focusDeviceKind === 'vacuum'
          ? createDeviceExtrasController(focusDeviceKind, focusDeviceItem, true)
          : null,
      createdFocusPopup = createFocusDevicePopup(hostElement, {
        kind: focusDeviceKind,
        item: focusDeviceItem,
        extras: focusDeviceExtras,
        // 摄像头 / 扫地机聚焦弹窗的拖拽把手只在「在画布上拖拽调整」开启时生效。
        layoutEditing: isPopupEditing,
        getLayout: () => presentationLayout,
        getSettings: () => {
          const popupLayout = componentProperties.popupLayout,
            focusDeviceKeys = [focusDeviceId, focusDeviceKind + ':' + focusDeviceId]
          return {
            ...popupLayout,
            general: devicePopupSettings(popupLayout, 'general', focusDeviceKeys) ?? popupLayout?.general,
            camera: devicePopupSettings(popupLayout, 'camera', focusDeviceKeys) ?? popupLayout?.camera,
            opacity: componentProperties.popupOpacity,
          }
        },
        getStates: getCurrentStates,
        panelDocument: runtimeContext.document,
        onPopupPositionChange: (placement: any, final: boolean) => {
          if (isDisposed || !isEditing || !isPopupEditing) return
          const nextX = Math.max(0, Math.min(100, Math.round(Number(placement?.x)))),
            nextY = Math.max(0, Math.min(100, Math.round(Number(placement?.y))))
          if (!Number.isFinite(nextX) || !Number.isFinite(nextY)) return
          notifyEditSubscribers({
            action: 'popup-position',
            id: focusDeviceId,
            keys: [focusDeviceId, focusDeviceKind + ':' + focusDeviceId],
            placement: { custom: true, x: nextX, y: nextY },
            final: final === true,
          })
        },
      })
    focusDevicePopup = createdFocusPopup
    createdFocusPopup.ready.catch((popupReadyError) => {
      focusDevicePopup === createdFocusPopup && (disposeFocusDevicePopup(), onLoadError(popupReadyError))
    })
  }
  function closePopupLayoutPreview() {
    disposeFocusDevicePopup()
    popupLayoutPreview?.dispose()
    popupLayoutPreview = null
    setPopupPresetEditingState('')
    setPopupEditingState(false)
  }
  let isScenePresented = false,
    isViewEditing = false,
    isPopupEditing = false,
    popupEditingTargetId = '',
    popupPresetEditingKind = '' as '' | 'general' | 'camera',
    requestIdCounter = 0,
    configIdCounter = 0,
    defaultCamera: any,
    activeCamera = componentProperties.floorCameras?.[componentProperties.floorSelection] || componentProperties.camera,
    lastConfigJson = '',
    // 上一次成功下发的完整 `config` 主体：标签补丁要拿它做差分基准。补丁失败（结构变了 / 不在白名单）时退回整份下发，两者不会打架。
    lastSentConfigPayload: any = null,
    lastNumberFormatsJson = '',
    // 下一次 `config` 下发要带 `resetPreviewSession`，让舞台侧当成「换了入口」整屏重置一次。
    pendingResetPreviewSession = false,
    isPreviewSuspended = false,
    isFocusActive = false,
    isFocusPanelOpen = false,
    isImmersiveHostActive = false,
    immersiveHostState: any = null,
    isBrowsingView = false,
    isHostPresentedVisible = false,
    hasRetractedLayout = false,
    isStageReady = false,
    hasBeenConnected = false,
    hasLoadFailed = false,
    reloadGeneration = 0,
    isNavigationEditing = false,
    isRangeEditing = false,
    /** 当前装载的舞台地址：503 自动重试沿用它，只追加重试序号。 */
    stageFrameUrl = '',
    /** 503 自动重试预算：已用次数与待触发的定时器。 */
    stageFrameRetryAttempt = 0,
    stageFrameRetryTimeoutId: any = null
  const pendingEditsByRequestId = new Map(),
    pendingRangeRequestsByRequestId = new Map(),
    editSubscribersSet = new Set<(editState: unknown) => void>()
  const STAGE_FRAME_RETRY_DELAYS_MS = [500, 1500, 3000, 5000, 8000]
  /** 判断 iframe 里真正落地的是什么文档。 */
  function readStageFrameOutcome(frameElement: HTMLIFrameElement): {
    kind: 'ok' | 'failed' | 'unknown'
    detail: string
  } {
    try {
      const contentDocument = frameElement.contentDocument
      if (!contentDocument) return { kind: 'unknown', detail: '' }
      if (contentDocument.documentElement?.dataset?.homeosStage === '1') return { kind: 'ok', detail: '' }
      return {
        kind: 'failed',
        detail: (contentDocument.body?.textContent || '').trim().slice(0, 200),
      }
    } catch {
      return { kind: 'unknown', detail: '' }
    }
  }
  /** 是否为「等一会儿就好」的瞬时失败。 */
  function isTransientStageFailure(detail: string) {
    return !detail || /尚未就绪|暂未就绪|Service Unavailable|HomeOS offline|\b503\b/i.test(detail)
  }
  /** 收掉重试预算与待触发的定时器（重载换舞台 / 正常落地时调用）。 */
  function resetStageFrameRetry() {
    stageFrameRetryTimeoutId != null && (clearTimeout(stageFrameRetryTimeoutId), (stageFrameRetryTimeoutId = null))
    stageFrameRetryAttempt = 0
  }
  /** 瞬时失败：退避重载同一个舞台地址；预算用尽才走原有失败提示。 */
  function retryStageFrameLoad(reason: string) {
    if (isDisposed || hasLoadFailed || isStageReady || !stageFrameUrl) return
    if (stageFrameRetryAttempt >= STAGE_FRAME_RETRY_DELAYS_MS.length) {
      failSceneLoad('3D 画面暂时不可用（后端可能正在重启或更新），请稍后重新载入户型。')
      return
    }
    if (stageFrameRetryTimeoutId != null) return
    const retryDelay = STAGE_FRAME_RETRY_DELAYS_MS[stageFrameRetryAttempt++]
    reportRuntimeLifecycle('stage-frame-retry', {
      loadSequence: reloadGeneration,
      attempt: stageFrameRetryAttempt,
      reason,
    })
    loadingElement.hidden = false
    resetLoadingElement('3D 画面正在重新连接…')
    stageFrameRetryTimeoutId = setTimeout(() => {
      stageFrameRetryTimeoutId = null
      if (isDisposed || hasLoadFailed || isStageReady || !stageFrameUrl) return
      // 重试是一次全新的装载：加载超时从这一发重新起算
      stopLoadTimeout()
      isPreviewSuspended || scheduleLoadTimeout()
      // 追加重试序号：既是这一发的区分键，也方便在 Network 面板里认出这几发重试。
      const retryUrl = new URL(stageFrameUrl, location.href)
      retryUrl.searchParams.set('frame-retry', String(stageFrameRetryAttempt))
      stageFrameElement.src = retryUrl.pathname + retryUrl.search
    }, retryDelay)
  }
  /** 重载换 iframe 时先隐藏旧帧、发 dispose 握手，待 ACK/超时再从 DOM 摘除，避免同步移除导致握手消息丢失。 */
  function retireStageFrameForReload() {
    const retiringFrame = stageFrameElement
    retiringFrame.hidden = true
    retiringFrame.style.pointerEvents = 'none'
    for (const childElement of [...hostElement.children])
      if (childElement !== retiringFrame && childElement !== loadingElement) childElement.remove()
    stageFrameElement = createStageFrameElement()
    hostElement.insertBefore(stageFrameElement, loadingElement)
    void disposeStageFrameElement(retiringFrame).finally(() => retiringFrame.remove())
    weatherEffects?.dispose()
    weatherEffects = null
    weatherGroundQuad = null
  }
  function createStageFrameElement() {
    const frameElement = document.createElement('iframe')
    let frameLoadCount = 0,
      lastContentDocument: any
    return (
      frameElement.addEventListener('load', () => {
        if (!(isDisposed || frameElement !== stageFrameElement)) {
          try {
            if (frameElement.contentWindow?.location?.href === 'about:blank') return
            const contentDocument = frameElement.contentDocument
            if (contentDocument && contentDocument === lastContentDocument) return
            lastContentDocument = contentDocument
          } catch {
            /* 跨域 iframe 读取 document / window 会抛 SecurityError：属预期路径，按「无 document」处理 */
          }
          ++frameLoadCount > 1 &&
            reportRuntimeLifecycle('iframe-load-unexpected', {
              frameLoads: frameLoadCount,
              loadSequence: reloadGeneration,
            })
          // 舞台地址本身可能 503（后端热重载 / 产物重建）：此时文档是那段 JSON 而不是舞台外壳，不做处理就会一直停在白底文本上，直到用户手动刷新。
          const stageFrameOutcome = readStageFrameOutcome(frameElement)
          stageFrameOutcome.kind === 'ok'
            ? // 舞台已落地：收掉重试预算，清掉"重新连接"文案
              (resetStageFrameRetry(), resetLoadingElement(''))
            : stageFrameOutcome.kind === 'failed' &&
              isTransientStageFailure(stageFrameOutcome.detail) &&
              retryStageFrameLoad(stageFrameOutcome.detail || 'empty-document')
        }
      }),
      (frameElement.title = '3D 交互户型'),
      (frameElement.className = 'i3d-frame'),
      frameElement.setAttribute('allow', 'fullscreen'),
      runtimeContext.editable &&
        !isEditing &&
        !isViewEditing &&
        !isRangeEditing &&
        !isNavigationEditing &&
        (frameElement.style.pointerEvents = 'none'),
      frameElement
    )
  }
  let stageFrameElement = createStageFrameElement()
  const loadingElement = document.createElement('p')
  loadingElement.className = 'i3d-loading'
  loadingElement.setAttribute('role', 'status')
  hostElement.replaceChildren(stageFrameElement, loadingElement)
  function stopLoadTimeout() {
    if (typeof loadingTimeoutId === 'function') loadingTimeoutId()
    loadingTimeoutId = null
  }
  function resetLoadingElement(text: string) {
    loadingElement.classList.remove('is-load-error', 'is-load-slow')
    loadingElement.setAttribute('role', 'status')
    loadingElement.textContent = text
  }
  function renderLoadFailure(failureText: string) {
    loadingElement.classList.remove('is-load-slow')
    const messageElement = document.createElement('span')
    messageElement.textContent = failureText
    const retryButton = document.createElement('button')
    retryButton.type = 'button'
    retryButton.className = 'i3d-load-retry'
    retryButton.textContent = '重新载入户型'
    retryButton.addEventListener('click', () => reloadStageFrame('load-retry'))
    loadingElement.replaceChildren(messageElement, retryButton)
  }
  const hostProjectId = runtimeContext.document?.projectId || '',
    reportRuntimeLifecycle = createLifecycleReporter(hostProjectId, componentDescriptor.id),
    postToStageFrame = (frameMessage: any) => {
      !isDisposed &&
        stageFrameElement.contentWindow &&
        stageFrameElement.contentWindow.postMessage(
          {
            channel: 'hb-i3d-v1',
            ...frameMessage,
          },
          location.origin,
        )
    }
  function notifyEditSubscribers(editState: any) {
    onEdit(editState)
    for (const subscriber of [...editSubscribersSet]) subscriber(editState)
  }
  function setRangeEditingState(isActive: any, errorMessage = '') {
    const nextRangeEditing = isActive === true
    ;(nextRangeEditing === isRangeEditing && !errorMessage) ||
      ((isRangeEditing = nextRangeEditing),
      hostElement.classList.toggle('is-range-editing', nextRangeEditing),
      runtimeContext.editable &&
        !isEditing &&
        (stageFrameElement.style.pointerEvents =
          nextRangeEditing || isViewEditing || isNavigationEditing ? 'auto' : 'none'),
      notifyEditSubscribers({
        action: 'range-editor-state',
        active: nextRangeEditing,
        ...(errorMessage
          ? {
              error: errorMessage,
            }
          : {}),
      }))
  }

  function setNavigationEditingState(requestedActive: any) {
    const nextNavigationEditing = requestedActive === true
    nextNavigationEditing === isNavigationEditing ||
      ((isNavigationEditing = nextNavigationEditing),
      hostElement.classList.toggle('is-navigation-editing', nextNavigationEditing),
      runtimeContext.editable &&
        !isEditing &&
        (stageFrameElement.style.pointerEvents =
          nextNavigationEditing || isViewEditing || isRangeEditing ? 'auto' : 'none'),
      sendConfigUpdate(),
      notifyEditSubscribers({
        action: 'navigation-editing-state',
        active: nextNavigationEditing,
      }))
  }
  /** 设备配置预览里的「在画布上拖拽调整」开启 / 结束：把开关同步给舞台和宿主的聚焦弹窗。 */
  function setPopupEditingState(requestedActive: any) {
    const nextPopupEditing = requestedActive === true
    nextPopupEditing === isPopupEditing ||
      ((isPopupEditing = nextPopupEditing),
      nextPopupEditing || (popupEditingTargetId = ''),
      hostElement.classList.toggle('is-popup-editing', nextPopupEditing),
      focusDevicePopup?.setLayoutEditing?.(nextPopupEditing),
      sendConfigUpdate(),
      notifyEditSubscribers({
        action: 'popup-editing-state',
        active: nextPopupEditing,
      }))
  }
  /** 把当前预览面板的拖动开关与回调重新挂上（预览 update 后保持可拖动）。 */
  function bindPopupPresetPreviewDrag() {
    if (!popupPresetEditingKind) {
      popupLayoutPreview?.setEditing?.(false)
      return
    }
    popupLayoutPreview?.setEditing?.(true, (placement: any) => {
      if (!popupPresetEditingKind) return
      const x = Math.round(Math.max(0, Math.min(100, Number(placement?.x))) * 100) / 100,
        y = Math.round(Math.max(0, Math.min(100, Number(placement?.y))) * 100) / 100
      if (!Number.isFinite(x) || !Number.isFinite(y)) return
      notifyEditSubscribers({
        action: 'popup-preset-position',
        preset: popupPresetEditingKind,
        x: x,
        y: y,
        final: true,
      })
    })
  }
  /** 仪表盘检查器里的「在画布上拖拽调整」：把预览面板切成可拖动，并广播当前正在调整的预设类型。 */
  function setPopupPresetEditingState(nextKind: any) {
    const normalized: '' | 'general' | 'camera' = nextKind === 'general' || nextKind === 'camera' ? nextKind : ''
    if (normalized === popupPresetEditingKind) return
    const previousKind = popupPresetEditingKind
    popupPresetEditingKind = normalized
    if (normalized) bindPopupPresetPreviewDrag()
    else popupLayoutPreview?.setEditing?.(false)
    if (previousKind)
      notifyEditSubscribers({
        action: 'popup-preset-editing-state',
        preset: previousKind,
        active: false,
      })
    if (normalized)
      notifyEditSubscribers({
        action: 'popup-preset-editing-state',
        preset: normalized,
        active: true,
      })
  }
  let hasPresentedStage = false,
    isReloadPending = false,
    wasStageActive: any,
    wasStageVisible: any,
    lastPresentedVisible = false,
    pendingScreensaverReveal = false,
    isPageFrozen = false,
    lastActivityAtMs = -Infinity,
    /** 上一次页面离开前台的时刻；用于判断回前台时要不要重发场景载荷（WebGL 上下文可能被回收） */
    pageHiddenAtMs = -Infinity
  const heldPointerIdsSet = new Set(),
    heldKeyCodesSet = new Set(),
    hasHeldInput = () => heldPointerIdsSet.size > 0 || heldKeyCodesSet.size > 0
  let isStageIntersecting = typeof IntersectionObserver > 'u'
  /** `refreshActivityState` 算出的「舞台真的在屏幕上」结果，供天气层等热路径读取。 */
  let isStageOnScreenCached = false
  function syncPreviewSuspension() {
    const topOpenPreviewDialog = [...(document.querySelectorAll?.('dialog[data-i3d-preview-scope][open]') || [])].at(
        -1,
      ),
      isOtherPreviewOpen = !!(topOpenPreviewDialog && !topOpenPreviewDialog.contains(hostElement))
    isPreviewSuspended === isOtherPreviewOpen ||
      isDisposed ||
      ((isPreviewSuspended = isOtherPreviewOpen),
      hostElement.setAttribute('data-preview-suspended', String(isOtherPreviewOpen)),
      stopLoadTimeout(),
      isOtherPreviewOpen ||
        (!isScenePresented && componentProperties.sceneId && !hasLoadFailed && scheduleLoadTimeout(),
        isStageReady && publishStates(),
        lightStream && onStatesUpdate?.(getCurrentStates(), currentHaSource),
        focusDevicePopup?.updateStates?.(),
        vacuumPopup?.updateStates?.(getCurrentStates()),
        refreshDevicePopupExtras(),
        sendConfigUpdate()),
      refreshActivityState())
  }
  function isHostActuallyVisible() {
    if (
      hostElement.isConnected === false ||
      hostElement.hidden ||
      hostElement.inert ||
      stageFrameElement.hidden ||
      hostElement.checkVisibility?.({
        opacityProperty: true,
        visibilityProperty: true,
        contentVisibilityAuto: true,
      }) === false
    )
      return false
    for (
      let visibilityProbeElement: HTMLElement | null = hostElement;
      visibilityProbeElement;
      visibilityProbeElement = visibilityProbeElement.parentElement
    ) {
      if (
        visibilityProbeElement.hidden ||
        visibilityProbeElement.inert ||
        visibilityProbeElement.getAttribute?.('aria-hidden') === 'true'
      )
        return false
      const visibilityProbeStyle = window.getComputedStyle?.(visibilityProbeElement)
      if (
        visibilityProbeStyle &&
        (visibilityProbeStyle.display === 'none' ||
          visibilityProbeStyle.visibility === 'hidden' ||
          visibilityProbeStyle.visibility === 'collapse' ||
          Number(visibilityProbeStyle.opacity) === 0)
      )
        return false
    }
    const hostRect = hostElement.getBoundingClientRect(),
      viewportWidthPx = document.documentElement?.clientWidth || window.innerWidth || Infinity,
      viewportHeightPx = document.documentElement?.clientHeight || window.innerHeight || Infinity
    return (
      hostRect.width > 0 &&
      hostRect.height > 0 &&
      (hostRect.left || 0) < viewportWidthPx &&
      (hostRect.top || 0) < viewportHeightPx &&
      (hostRect.right ?? (hostRect.left || 0) + hostRect.width) > 0 &&
      (hostRect.bottom ?? (hostRect.top || 0) + hostRect.height) > 0
    )
  }
  function refreshActivityState(forceRefresh = false) {
    if (isDisposed) return
    syncLightStreamActive()
    const isStageOnScreen =
        isAuthorized &&
        !saverActive() &&
        !isPreviewSuspended &&
        !isPageFrozen &&
        !isPageHidden &&
        document.hidden !== true &&
        document.visibilityState !== 'hidden' &&
        isStageIntersecting &&
        isHostActuallyVisible(),
      isPrewarmAllowed = isAuthorized && canPrewarmStage() && !isPageFrozen && !document.hidden,
      isStageActive =
        hasPresentedStage &&
        isScenePresented &&
        !isEditing &&
        !runtimeContext.editable &&
        !isViewEditing &&
        isStageOnScreen
    isStageOnScreenCached = isStageOnScreen
    isHostPresentedVisible =
      hasPresentedStage &&
      isScenePresented &&
      !isEditing &&
      !runtimeContext.editable &&
      !isPreviewSuspended &&
      !isPageHidden &&
      document.hidden !== true &&
      document.visibilityState !== 'hidden' &&
      isStageOnScreen
    syncRetractedSidebarState()
    isStageActive || (heldPointerIdsSet.clear(), heldKeyCodesSet.clear())
    ;(forceRefresh || isStageActive !== wasStageActive || (isStageOnScreen || isPrewarmAllowed) !== wasStageVisible) &&
      ((wasStageActive = isStageActive),
      (wasStageVisible = isStageOnScreen || isPrewarmAllowed),
      syncSecurityAlarmOverlay(),
      syncWeatherEffects(),
      (lastActivityAtMs = -Infinity),
      postToStageFrame({
        type: 'activity-state',
        visible: isStageActive,
        presentedVisible: isStageOnScreen || isPrewarmAllowed,
      }))
    lastPresentedVisible = isStageOnScreen
    if (isStageOnScreen && isStageActive && pendingScreensaverReveal) handleScreensaverReveal()
    else if (!isStageOnScreen) pendingScreensaverReveal = false
  }
  function handleScreensaverReveal() {
    if (
      isDisposed ||
      !isScenePresented ||
      !isAuthorized ||
      isEditing ||
      runtimeContext.editable ||
      isPreviewSuspended ||
      !lastPresentedVisible ||
      saverActive() ||
      graphicsRecovery.phase !== null
    )
      return
    pendingScreensaverReveal = !wasStageActive
    if (!pendingScreensaverReveal) postToStageFrame({ type: 'screensaver-reveal', configId: configIdCounter })
  }
  function handleScreensaverChange() {
    refreshActivityState()
    if (!saverActive() && !isDisposed && isStageReady) {
      stateRevision.invalidate()
      publishStates()
    }
  }
  function handleActivityInput(inputEvent: any) {
    if (isDisposed || inputEvent.isTrusted === false) return
    if (['pointerdown', 'keydown', 'wheel'].includes(inputEvent.type)) pendingScreensaverReveal = false
    const hasHeldInputAtEntry = hasHeldInput()
    inputEvent.type === 'pointerdown' && heldPointerIdsSet.add(inputEvent.pointerId)
    ;(inputEvent.type === 'pointerup' || inputEvent.type === 'pointercancel') &&
      heldPointerIdsSet.delete(inputEvent.pointerId)
    inputEvent.type === 'keydown' && heldKeyCodesSet.add(inputEvent.code || inputEvent.key)
    inputEvent.type === 'keyup' && heldKeyCodesSet.delete(inputEvent.code || inputEvent.key)
    const inputAtMs = globalThis.performance?.now?.() ?? Date.now()
    ;(hasHeldInput() === hasHeldInputAtEntry && inputAtMs - lastActivityAtMs < 200) ||
      (refreshActivityState(),
      (lastActivityAtMs = inputAtMs),
      wasStageActive &&
        postToStageFrame({
          type: 'user-activity',
          held: hasHeldInput(),
        }))
  }
  /** 松开所有按住的输入并通知舞台（窗口失焦 / 关闭配置窗口时调用，避免舞台误以为仍在拖拽） */
  function releaseHeldInput() {
    if (isDisposed) return
    const hadHeldInput = hasHeldInput()
    heldPointerIdsSet.clear()
    heldKeyCodesSet.clear()
    refreshActivityState()
    hadHeldInput &&
      wasStageActive &&
      ((lastActivityAtMs = globalThis.performance?.now?.() ?? Date.now()),
      postToStageFrame({
        type: 'user-activity',
        held: false,
      }))
  }
  function handlePageHide(pageHideEvent: any) {
    pageHiddenAtMs = globalThis.performance?.now?.() ?? Date.now()
    reportRuntimeLifecycle('page-hide', {
      persisted: pageHideEvent?.persisted === true,
    })
    closePopupLayoutPreview()
    isVacuumPopupOpen && dismissFocus(true)
    isPageFrozen = true
    // 进 bfcache 前主动断开实时通道：浏览器会冻结文档并自己切断 WebSocket，那时既没有close 回调也没有定时器，退避重连一次都不会跑（见 light/light-stream.ts 的 suspend）。
    lightStream?.suspend()
    refreshActivityState()
  }
  /** Page Lifecycle 的 `freeze` / `resume`：移动端切后台被冻结时，`pagehide` / `pageshow` / `visibilitychange` 都可能不来，只有这两个事件。不接管的话冻结期间心跳与重连定时器全部停摆，回到前台只能等 65s 心跳超时，舞台一直停在旧值。 */
  function handlePageLifecycle(isFrozen: boolean) {
    if (isDisposed) return
    reportRuntimeLifecycle('page-lifecycle', { persisted: false, frozen: isFrozen })
    isPageFrozen = isFrozen
    isFrozen ? lightStream?.suspend() : lightStream?.resume()
    refreshActivityState()
  }
  const handlePageFreeze = () => handlePageLifecycle(true),
    handlePageResume = () => handlePageLifecycle(false)
  function handlePageShow(pageShowEvent: any) {
    const resumedAtMs = globalThis.performance?.now?.() ?? Date.now(),
      // 离开超过 2s 才重载：切一下标签页就整帧重载会让预览反复闪。
      resumeNeedsReload = !pageShowEvent?.persisted && resumedAtMs - pageHiddenAtMs > 2000
    reportRuntimeLifecycle('page-show', {
      persisted: pageShowEvent?.persisted === true,
    })
    isPageFrozen = false
    pageShowEvent?.persisted && !isDisposed
      ? (reloadStageFrame('load-bfcache'), lightStream?.resume())
      : // iOS 主屏回前台可能不带 `persisted`，此时舞台里的模型与点位会停在旧值。
        // 整帧重载一次并让实时通道重新订阅，比逐个组件补同步更可靠。
        (resumeNeedsReload && hasPresentedStage && !isDisposed && reloadStageFrame('page-resume'),
        refreshActivityState(),
        lightStream?.resume())
  }
  function handleVisibilityChange() {
    document.hidden && closePopupLayoutPreview()
    refreshActivityState()
  }
  // 状态表「已发布」游标：原地 patch 不改引用，只能靠版本号判断变化（见 `state-revision`）。
  const stateRevision = createStateRevision()
  let latestStatesByEntityId: Record<string, any> = {},
    supportsStatePatches = false
  /** 窗帘姿态记忆：后端攒「上次位置 + 补间样本」，本地状态观测按 `at` 取新合并。没有它，HA 在 `opening` / `closing` 期间不报位置时，3D 帘布只能等到位后跳过去；记忆拿不到时只是动画差一点，所有调用都是 best-effort。 */
  const coverMemoryClient = createCoverMemoryClient({
    projectId: runtimeContext.document?.projectId || '',
    componentId: componentDescriptor?.id || '',
  })
  let currentHaSource = '',
    currentHaEpoch: number | undefined
  const activeRequestsSet = new Set<AbortController>()
  const handleStateRetry = () => lightStream?.retryFailed()
  window.addEventListener('hb-state-retry', handleStateRetry)
  const lightStream =
    typeof window.WebSocket == 'function'
      ? createLightStream({
          onStates(incomingStates, haSource, _haConnected, haEpoch) {
            const nextEpoch = typeof haEpoch === 'number' && Number.isFinite(haEpoch) ? haEpoch : currentHaEpoch,
              haSourceChanged =
                (typeof haSource === 'string' && haSource !== currentHaSource) ||
                (typeof nextEpoch === 'number' && currentHaEpoch !== undefined && nextEpoch !== currentHaEpoch)
            typeof haSource === 'string' && (currentHaSource = haSource)
            if (typeof nextEpoch === 'number') currentHaEpoch = nextEpoch
            if (haSourceChanged) {
              activeRequestsSet.forEach((controller) => controller.abort('source-changed'))
              rejectPendingEdits(HA_SOURCE_SWITCHED_MESSAGE)
              rejectPendingRangeRequests(HA_SOURCE_SWITCHED_MESSAGE)
            }
            latestStatesByEntityId = incomingStates
            stateRevision.bump()
            coverMemoryClient.observe(incomingStates)
            fetchClimateCapabilities()
            // HA 来源切换后目录来源可能暂时不匹配：重发显示精度与弹窗目录上下文，让舞台刷新聚焦弹窗并清理目录缓存。
            haSourceChanged && publishNumberFormats()
            if (isPreviewSuspended) {
              // 预览挂起时 `states` 停发：历史通道原样转发整份状态（同款分支）。
              publishStatusHistory(incomingStates)
              return
            }
            focusDevicePopup?.updateStates?.()
            vacuumPopup?.updateStates?.(incomingStates)
            refreshDevicePopupExtras()
            onStatesUpdate?.(incomingStates, haSource)
            isStageReady && publishStates()
          },
          onPatch(statePatch) {
            // 定点写入而非整表展开（后者每帧 O(N)）；原地写入不改引用，必须 bump 才能让 publishStatesNow 察觉
            for (const entityId of Object.keys(statePatch)) latestStatesByEntityId[entityId] = statePatch[entityId]
            stateRevision.bump()
            coverMemoryClient.observe(statePatch, { patch: true })
            if (isPreviewSuspended) {
              publishStatusHistory(statePatch, true)
              return
            }
            focusDevicePopup?.updateStates?.()
            vacuumPopup?.updateStates?.(latestStatesByEntityId)
            refreshDevicePopupExtras()
            onStatesUpdate?.(latestStatesByEntityId, currentHaSource)
            isStageReady && publishStates(statePatch)
          },
          onInvalidate(invalidatedEntityIds) {
            // 订阅态被重置：让舞台清掉迟滞记忆，避免重连后拼出错误指示灯
            !isStageReady ||
              isDisposed ||
              !invalidatedEntityIds.length ||
              postToStageFrame({
                type: 'status-history-invalidated',
                entityIds: invalidatedEntityIds,
                haSource: currentHaSource,
              })
          },
          onCoverMemory(entityId) {
            // 后端攒了新样本（控制后 / HA 状态变化）：重取快照，单飞 + 40ms 合并。
            coverMemoryClient.notifyChanged(entityId)
          },
        })
      : null
  function syncLightStreamActive() {
    if (!lightStream || isDisposed) return
    hostElement.isConnected === true && (hasBeenConnected = true)
    let isStageVisible =
      isAuthorized &&
      !hasLoadFailed &&
      !!componentProperties.sceneId &&
      !isPageFrozen &&
      !isPageHidden &&
      document.hidden !== true &&
      document.visibilityState !== 'hidden' &&
      !(hasBeenConnected && hostElement.isConnected === false)
    for (
      let ancestorElement: HTMLElement | null = hostElement;
      isStageVisible && ancestorElement;
      ancestorElement = ancestorElement.parentElement
    ) {
      const ancestorStyle = window.getComputedStyle?.(ancestorElement)
      ;(ancestorElement.hidden ||
        ancestorElement.inert ||
        ancestorElement.getAttribute?.('aria-hidden') === 'true' ||
        ancestorStyle?.display === 'none' ||
        ['hidden', 'collapse'].includes(ancestorStyle?.visibility)) &&
        (isStageVisible = false)
    }
    lightStream.setActive(isStageVisible || (isAuthorized && canPrewarmStage() && !isPageFrozen && !document.hidden))
  }
  function findCurtainMotorReverseEntities() {
    const entityMetadata = runtimeContext.entityMetadata
    return !entityMetadata?.get || !entityMetadata?.values
      ? []
      : (componentProperties.environment?.curtains || []).flatMap((curtain: any) => {
          const curtainMetadata = entityMetadata.get(curtain.entityId)
          if (!curtainMetadata?.deviceId) return []
          const motorReverseCandidates = [...entityMetadata.values()].filter(
            (candidateMetadata) =>
              candidateMetadata.deviceId === curtainMetadata.deviceId &&
              (!curtainMetadata.platform ||
                !candidateMetadata.platform ||
                candidateMetadata.platform === curtainMetadata.platform) &&
              ['switch', 'select'].includes(candidateMetadata.domain || candidateMetadata.entityId?.split('.')[0]) &&
              !candidateMetadata.disabledBy &&
              !['disabled', 'missing'].includes(candidateMetadata.status) &&
              /motor_reverse|电机反向/i.test(
                (candidateMetadata.entityId || '') +
                  ' ' +
                  (candidateMetadata.name || '') +
                  ' ' +
                  (candidateMetadata.translationKey || ''),
              ),
          )
          return motorReverseCandidates.length === 1
            ? [
                {
                  entityId: motorReverseCandidates[0].entityId,
                  coverEntityId: curtain.entityId,
                },
              ]
            : []
        })
  }
  /**
   * 空气净化器 / 新风风机同设备的 `select.*` 附属实体（如海信新风把「自动」档放在
   * `select.*_feng_su_dang_wei` 里）：必须随主实体一起订阅，舞台气候面板才能读到 options
   * 并定位「风速档位」，控制白名单也才会放行这条独立实体的指令。
   */
  function collectFreshAirAuxEntityIds() {
    const entityMetadata = runtimeContext.entityMetadata
    const auxEntityIds = new Set<string>()
    for (const purifierEntry of componentProperties.environment?.airPurifiers || []) {
      const purifierEntityId = String(purifierEntry?.entityId || '')
      if (!purifierEntityId) continue
      const purifierMetadata = entityMetadata?.get?.(purifierEntityId)
      const purifierDeviceId = purifierMetadata?.deviceId || String(purifierEntry?.deviceId || '')
      const purifierPlatform = purifierMetadata?.platform || ''
      const purifierObjectId = purifierEntityId.split('.')[1] || ''
      if (entityMetadata?.values)
        for (const [candidateEntityId, candidateMetadata] of entityMetadata.entries()) {
          const candidateDomain = candidateMetadata?.domain || String(candidateEntityId).split('.')[0]
          if (candidateDomain !== 'select') continue
          if (candidateMetadata?.disabledBy || ['disabled', 'missing'].includes(candidateMetadata?.status)) continue
          const sameDevice =
            !!purifierDeviceId &&
            candidateMetadata?.deviceId === purifierDeviceId &&
            (!purifierPlatform || !candidateMetadata?.platform || candidateMetadata.platform === purifierPlatform)
          const candidateObjectId = String(candidateEntityId).split('.')[1] || ''
          const sameObjectId =
            !!purifierObjectId &&
            (candidateObjectId === purifierObjectId || candidateObjectId.startsWith(purifierObjectId + '_'))
          if (sameDevice || sameObjectId) auxEntityIds.add(String(candidateEntityId))
        }
      // 目录还没就绪时仍把已配置的附加实体带上，兼容旧配置。
      for (const extraControl of purifierEntry?.extraControls || [])
        if (extraControl?.entityId) auxEntityIds.add(String(extraControl.entityId))
    }
    return [...auxEntityIds]
  }
  let temperatureUnit: any = null,
    lastCapabilityFetchAtMs = 0,
    isFetchingCapabilities = false
  async function fetchClimateCapabilities() {
    if (
      isDisposed ||
      !isAuthorized ||
      !(
        (componentProperties.environment?.waterHeaters || []).length ||
        (componentProperties.environment?.airConditioners || []).length ||
        (componentProperties.environment?.heatingBoilers || []).length ||
        (componentProperties.environment?.fans || []).length ||
        (componentProperties.environment?.exhaustFans || []).length ||
        (componentProperties.environment?.airPurifiers || []).length
      ) ||
      typeof fetch != 'function' ||
      isFetchingCapabilities ||
      Date.now() - lastCapabilityFetchAtMs < 60000
    )
      return
    isFetchingCapabilities = true
    lastCapabilityFetchAtMs = Date.now()
    const capabilityAbortController = new AbortController()
    activeRequestsSet.add(capabilityAbortController)
    const capabilityTimeoutId = setTimeout(() => capabilityAbortController.abort(), 10000)
    try {
      const capabilityResponse = await fetch(
        INTERACTION3D_API_BASE +
          '/' +
          ((componentProperties.environment?.airConditioners || []).length ||
          (componentProperties.environment?.heatingBoilers || []).length ||
          (componentProperties.environment?.fans || []).length ||
          (componentProperties.environment?.exhaustFans || []).length ||
          (componentProperties.environment?.airPurifiers || []).length
            ? 'climate'
            : 'water-heater') +
          '-capabilities',
        {
          credentials: 'same-origin',
          signal: capabilityAbortController.signal,
        },
      )
      if (!capabilityResponse.ok) return
      const { temperatureUnit: reportedTemperatureUnit } = await capabilityResponse.json()
      if (isDisposed) return
      const normalizedTemperatureUnit = ['°C', '°F', 'K'].includes(reportedTemperatureUnit)
        ? reportedTemperatureUnit
        : null
      normalizedTemperatureUnit !== temperatureUnit &&
        ((temperatureUnit = normalizedTemperatureUnit), stateRevision.invalidate(), publishStates())
    } catch {
      /* 上报 / 观测类调用是 best-effort：观测通道失败不应中断业务主流程 */
    } finally {
      clearTimeout(capabilityTimeoutId)
      activeRequestsSet.delete(capabilityAbortController)
      isFetchingCapabilities = false
    }
  }
  function mergeMotorReverseStates(statesMap: any, patchStates: any = null) {
    const mergedStates: Record<string, any> = {
      ...(patchStates || statesMap),
    }
    for (const [stateEntityId, rawState] of Object.entries(mergedStates)) {
      if (!/^(water_heater|climate)\./.test(stateEntityId) || !rawState || !temperatureUnit) continue
      const stateEntry = rawState.newState || rawState
      mergedStates[stateEntityId] = {
        ...stateEntry,
        attributes: {
          ...stateEntry.attributes,
          temperature_unit: temperatureUnit,
        },
      }
    }
    for (const motorReversePair of findCurtainMotorReverseEntities()) {
      if (
        patchStates &&
        !(motorReversePair.entityId in patchStates) &&
        !(motorReversePair.coverEntityId in patchStates)
      )
        continue
      const coverState = statesMap[motorReversePair.coverEntityId]
      if (!coverState) continue
      const motorReverseState = statesMap[motorReversePair.entityId]?.newState || statesMap[motorReversePair.entityId],
        motorReverseText = String(motorReverseState?.state || '')
          .trim()
          .toLowerCase(),
        isMotorReverseEnabled =
          motorReverseState?.available === false
            ? null
            : ['on', 'true', '1', 'enabled', '开启', '打开', 'reverse', 'reversed', '反向'].includes(motorReverseText)
              ? true
              : ['off', 'false', '0', 'disabled', '关闭', 'normal', 'forward', '正向'].includes(motorReverseText)
                ? false
                : null
      mergedStates[motorReversePair.coverEntityId] = {
        ...(coverState.newState || coverState),
        motorReverse: {
          entityId: motorReversePair.entityId,
          enabled: isMotorReverseEnabled,
        },
      }
    }
    return mergedStates
  }
  const collectGenericDeviceEntries = () =>
      GENERIC_DEVICE_KINDS.flatMap(
        (deviceKind) => componentProperties.devices?.[genericDeviceProfile(deviceKind).collection] || [],
      ),
    collectDeviceExtraEntities = () =>
      collectGenericDeviceEntries().flatMap((genericDeviceEntry) => genericDeviceEntry.extraControls || []),
    collectGenericDeviceEntities = () =>
      collectGenericDeviceEntries().flatMap((deviceEntry) => {
        const genericStatusRules = deviceEntry.statusRules || {},
          genericHealthRules = Array.isArray(genericStatusRules.health)
            ? genericStatusRules.health
            : genericStatusRules.health
              ? [genericStatusRules.health]
              : []
        return [
          ...(deviceEntry.extraControls || []),
          ...[deviceEntry.batteryEntityId, deviceEntry.chargingEntityId].filter(Boolean).map((relatedEntityId) => ({
            entityId: relatedEntityId,
          })),
          // 轮位胎压：订阅侧拿不到绑定带宽的车型，按场景元数据解析（四轮 / 双轮轮位表不同）。
          ...carTireEntities(deviceEntry, carTireModelType(deviceEntry, componentMetadata)).map((tireEntityId) => ({
            entityId: tireEntityId,
          })),
          genericStatusRules.power,
          ...genericHealthRules,
        ].filter(Boolean)
      }),
    collectWaterHeaterEntities = () =>
      (componentProperties.environment?.waterHeaters || []).flatMap((waterHeaterEntry: any) => {
        const waterHeaterStatusRules = waterHeaterEntry.statusRules || {},
          waterHeaterHealthRules = Array.isArray(waterHeaterStatusRules.health)
            ? waterHeaterStatusRules.health
            : [waterHeaterStatusRules.health]
        return [waterHeaterStatusRules.power, ...waterHeaterHealthRules].filter(Boolean)
      }),
    collectEnvironmentExtraEntities = () =>
      [
        ...(componentProperties.environment?.airConditioners || []),
        ...(componentProperties.environment?.heatingBoilers || []),
        ...(componentProperties.environment?.airers || []),
        ...(componentProperties.environment?.fans || []),
        ...(componentProperties.environment?.airPurifiers || []),
        ...(componentProperties.environment?.waterHeaters || []),
        // 排气扇与窗帘也有附加控制卡：不在这里列出来的话，附加卡恒「不可用」。
        ...(componentProperties.environment?.exhaustFans || []),
        ...(componentProperties.environment?.curtains || []),
        ...(componentProperties.environment?.windowOpeners || []),
        ...(componentProperties.environment?.doorOpeners || []),
      ].flatMap((environmentEntry) => environmentEntry.extraControls || []),
    collectLockEntities = () =>
      (componentProperties.security?.locks || []).flatMap((lockEntry: any) =>
        [
          'entityId',
          'doorEntityId',
          'doorEventEntityId',
          'doorOpenEntityId',
          'doorCloseEntityId',
          'batteryEntityId',
          'battery2EntityId',
          'lowBatteryEntityId',
          'tamperEntityId',
        ]
          .map((entityKey) => ({
            entityId: lockEntry[entityKey],
          }))
          .filter((filteredLockEntry) => filteredLockEntry.entityId),
      ),
    collectTrackedEntities = () => [
      ...collectLockEntities(),
      ...collectGenericDeviceEntities(),
      ...collectWaterHeaterEntities(),
      ...findCurtainMotorReverseEntities(),
      ...collectEnvironmentExtraEntities(),
      ...(componentProperties.security?.cameras || []),
      ...(componentProperties.security?.presenceSensors || []),
      ...(componentProperties.security?.alarms || [])
        .filter((alarmEntry: any) => alarmEntry.entityId)
        .map((alarmEntry: any) => ({
          entityId: alarmEntry.entityId,
        })),
      ...(componentProperties.security?.alarms || [])
        .filter((alarmEntry: any) => alarmEntry.secondaryEntityId)
        .map((alarmSprayEntry: any) => ({
          entityId: alarmSprayEntry.secondaryEntityId,
        })),
      ...(componentProperties.security?.alarms || [])
        .filter((alarmEntry: any) => alarmEntry.batteryEntityId)
        .map((alarmBatteryEntry: any) => ({
          entityId: alarmBatteryEntry.batteryEntityId,
        })),
      ...(componentProperties.security?.alarms || [])
        .filter((alarmEntry: any) => alarmEntry.workStateEntityId)
        .map((alarmWorkStateEntry: any) => ({
          entityId: alarmWorkStateEntry.workStateEntityId,
        })),
      ...collectVacuumEntries(),
      ...collectVacuumEntries().flatMap((vacuumConfigEntry: any) =>
        [
          ...(vacuumConfigEntry.relatedEntityIds || []).map((vacuumRelatedEntityId: any) => ({
            entityId: vacuumRelatedEntityId,
          })),
          vacuumConfigEntry.map,
          ...(vacuumConfigEntry.shortcuts || []),
        ].filter(Boolean),
      ),
      ...(componentProperties.lights || []),
      ...(componentProperties.environment?.airConditioners || []),
      ...(componentProperties.environment?.heatingBoilers || []),
      ...(componentProperties.environment?.airers || []),
      ...(componentProperties.environment?.fans || []).flatMap((fanEntry: any) =>
        [
          fanEntry.entityId && { entityId: fanEntry.entityId },
          fanEntry.runEntityId && { entityId: fanEntry.runEntityId },
          fanEntry.speedEntityId && { entityId: fanEntry.speedEntityId },
          fanEntry.directionEntityId && { entityId: fanEntry.directionEntityId },
        ].filter(Boolean),
      ),
      ...(componentProperties.environment?.airPurifiers || []),
      // 同设备风速档位 select：海信新风的「自动」档由独立选择实体承载，不订阅舞台就看不到 options。
      ...collectFreshAirAuxEntityIds().map((auxEntityId) => ({ entityId: auxEntityId })),
      ...(componentProperties.environment?.exhaustFans || [])
        .filter((exhaustFanEntry: any) => exhaustFanEntry.entityId)
        .map((exhaustFanEntry: any) => ({ entityId: exhaustFanEntry.entityId })),
      ...(componentProperties.environment?.waterHeaters || []),
      ...(componentProperties.environment?.curtains || []),
      // 开窗器 / 开门器：电机实体与窗磁/门磁都订阅，否则面板恒「状态未知」、3D 窗扇与门扇不会跟随开合。
      ...(componentProperties.environment?.windowOpeners || []).flatMap((windowOpenerEntry: any) =>
        [
          windowOpenerEntry.entityId && { entityId: windowOpenerEntry.entityId },
          windowOpenerEntry.doorEntityId && { entityId: windowOpenerEntry.doorEntityId },
          windowOpenerEntry.batteryEntityId && { entityId: windowOpenerEntry.batteryEntityId },
        ].filter(Boolean),
      ),
      ...(componentProperties.environment?.doorOpeners || []).flatMap((doorOpenerEntry: any) =>
        [
          doorOpenerEntry.entityId && { entityId: doorOpenerEntry.entityId },
          doorOpenerEntry.batteryEntityId && { entityId: doorOpenerEntry.batteryEntityId },
        ].filter(Boolean),
      ),
      // 安防门窗的检测实体（``security.windows[].doorEntityId``）：不订阅窗磁变化不会驱动 3D 窗扇
      ...(componentProperties.security?.windows || [])
        .filter((securityWindowEntry: any) => securityWindowEntry.doorEntityId)
        .map((securityWindowEntry: any) => ({ entityId: securityWindowEntry.doorEntityId })),
      // 电脑电源与游戏机主实体。
      ...(componentProperties.devices?.computers || [])
        .filter((computerEntry: any) => computerEntry.powerEntityId)
        .map((computerEntry: any) => ({ entityId: computerEntry.powerEntityId })),
      ...[...(componentProperties.devices?.switchConsoles || []), ...(componentProperties.devices?.playstations || [])]
        .filter((consoleEntry: any) => consoleEntry.mainEntityId)
        .map((consoleEntry: any) => ({ entityId: consoleEntry.mainEntityId })),
      // 车辆：在家状态与车门/舱盖。
      ...(componentProperties.devices?.cars || []).flatMap((carEntry: any) => [
        ...(carEntry.presenceEntityId ? [{ entityId: carEntry.presenceEntityId }] : []),
        ...(carEntry.openings || [])
          .filter((carOpeningEntry: any) => carOpeningEntry.openingEntityId)
          .map((carOpeningEntry: any) => ({ entityId: carOpeningEntry.openingEntityId })),
      ]),
      ...temperatureHumidityEntities(componentProperties.environment?.temperatureHumidity),
      ...weatherEntityIds(componentProperties).map((weatherTrackedEntityId) => ({
        entityId: weatherTrackedEntityId,
      })),
      ...(componentProperties.devices?.nas || []),
      ...(componentProperties.devices?.speakers || []),
      // 弹窗里的附加功能卡片实体（上游 `Li()`）：只订阅主实体会让附加卡恒「正在读取… / 设备不可用」。
      ...mediaDeviceBindings(componentProperties.devices).flatMap(
        (mediaExtraEntry: any) => mediaExtraEntry.extraControls || [],
      ),
      ...(componentProperties.devices?.speakers || []).flatMap(
        (speakerExtraEntry: any) => speakerExtraEntry.extraControls || [],
      ),
      ...collectVacuumEntries().flatMap((vacuumExtraEntry: any) => vacuumExtraEntry.extraControls || []),
      ...(componentProperties.security?.cameras || []).flatMap(
        (cameraExtraEntry: any) => cameraExtraEntry.extraControls || [],
      ),
      ...mediaDeviceBindings(componentProperties.devices),
      ...mediaDeviceBindings(componentProperties.devices)
        .filter((mediaEntry) => typeof mediaEntry.powerEntityId === 'string' && mediaEntry.powerEntityId)
        .map((mediaWithPower) => ({
          entityId: mediaWithPower.powerEntityId,
        })),
      ...(componentProperties.devices?.nas || []).flatMap((nasEntry: any) => {
        const nasStatusSource = nasEntry.statusSource
        return (nasStatusSource?.metrics || []).filter(
          (metricEntry: any) =>
            !nasStatusSource.visibleMetrics ||
            nasStatusSource.visibleMetrics.includes(metricEntry.entityId) ||
            metricEntry.entityId === nasStatusSource.primaryEntityId,
        )
      }),
    ]
  // 上游 `Sr(e)`：编辑器里选中的对象，其设备（含主设备、`extraDevices` 关联设备与 `statusSource.metrics`）的全部实体即时订阅。
  // 新勾选的附加功能实体在 `entityMetadata` 里已经存在，但设备配置还没保存成 `extraControls`；
  // 不把同设备实体并入订阅流，附加卡片就会一直停在「正在读取… / 设备不可用」。
  const environmentCollectionByEditingModule: Record<string, string> = {
      climate: 'airConditioners',
      'bath-heater': 'airConditioners',
      'heating-boiler': 'heatingBoilers',
      fan: 'fans',
      'exhaust-fan': 'exhaustFans',
      purifier: 'airPurifiers',
      'water-heater': 'waterHeaters',
      airer: 'airers',
      'window-opener': 'windowOpeners',
      'door-opener': 'doorOpeners',
    },
    collectSelectedDeviceEntities = (selectionId: string, moduleName: string) => {
      if (!selectionId || !moduleName) return []
      const metadata = runtimeContext.entityMetadata
      if (!metadata || typeof metadata.get != 'function' || typeof metadata.values != 'function') return []
      const plainId = selectionId.includes(':') ? selectionId.slice(selectionId.lastIndexOf(':') + 1) : selectionId
      let candidates: any[] = []
      if (moduleName === 'security') {
        candidates = editingSecurityKind === 'camera' ? componentProperties.security?.cameras || [] : []
      } else if (moduleName === 'cover') {
        candidates = [
          ...(componentProperties.environment?.curtains || []),
          ...(componentProperties.environment?.airers || []),
        ]
      } else if (moduleName === 'light') {
        candidates = componentProperties.lights || []
      } else if (moduleName === 'speaker') {
        candidates = componentProperties.devices?.speakers || []
      } else if (moduleName === 'vacuum' || moduleName === 'vacuum-shortcut') {
        candidates = componentProperties.devices?.vacuums || []
      } else if (moduleName === 'nas') {
        candidates = componentProperties.devices?.nas || []
      } else if (isMediaDeviceKind(moduleName)) {
        candidates = componentProperties.devices?.[(mediaDeviceProfile(moduleName) as any)?.collection] || []
      } else if (genericDeviceProfile(moduleName)) {
        candidates = componentProperties.devices?.[genericDeviceProfile(moduleName).collection] || []
      } else {
        const environmentCollection = environmentCollectionByEditingModule[moduleName]
        candidates = environmentCollection ? componentProperties.environment?.[environmentCollection] || [] : []
      }
      const matchSelected = (candidateList: any[]) =>
        candidateList.find(
          (candidateItem: any) =>
            candidateItem &&
            (candidateItem.id === selectionId || candidateItem.id === plainId) &&
            (!candidateItem.floorId || candidateItem.floorId === componentProperties.floorSelection),
        )
      // 有的编辑器（如开窗器/开门器）仍以 `light` 模块挂载预览；按模块取不到时兜底扫一遍全部产品集合。
      const selectedItem =
        matchSelected(candidates) ||
        matchSelected([
          ...(componentProperties.lights || []),
          ...(componentProperties.security?.cameras || []),
          ...(Object.values(componentProperties.environment || {}).flat() as any[]),
          ...(Object.values(componentProperties.devices || {}).flat() as any[]),
        ])
      if (!selectedItem || !selectedItem.entityId) return []
      const selectedEntityMetadata = metadata.get(selectedItem.entityId),
        // go2rtc 视频源没有主设备：上游此时主设备 id 为空，不能再用实体目录的 deviceId 兜底。
        primaryDeviceId =
          selectedItem.cameraSource === 'go2rtc'
            ? ''
            : selectedItem.deviceId ||
              selectedItem.statusSource?.deviceId ||
              selectedEntityMetadata?.deviceId ||
              selectedEntityMetadata?.device_id ||
              '',
        deviceIds = new Set<string>(
          [
            primaryDeviceId,
            ...extraSourceDevices(selectedItem, metadata as any).map((sourceEntry) => sourceEntry.deviceId),
          ].filter(Boolean),
        )
      return [
        ...(deviceIds.size
          ? [...metadata.values()]
              .filter(
                (metadataEntry: any) =>
                  deviceIds.has(metadataEntry?.deviceId || metadataEntry?.device_id) &&
                  !metadataEntry.disabledBy &&
                  !metadataEntry.disabled_by &&
                  metadataEntry.enabled !== false &&
                  !['disabled', 'missing'].includes(metadataEntry.status || metadataEntry.syncStatus),
              )
              .map((metadataEntry: any) => ({
                entityId: metadataEntry.entityId || metadataEntry.entity_id,
              }))
              .filter((mappedEntry: any) => mappedEntry.entityId)
          : []),
        ...(selectedItem.statusSource?.metrics || []).map((metricEntry: any) => ({
          entityId: metricEntry.entityId,
        })),
      ]
    }
  function isKnownSelectionId(selectionId: any) {
    return typeof selectionId != 'string' || !selectionId
      ? false
      : (componentProperties.lights || []).some((lightEntry: any) => lightEntry.id === selectionId) ||
          (componentProperties.lightCombinations || []).some(
            (lightCombinationEntry: any) => lightCombinationEntry.id === selectionId,
          ) ||
          (componentProperties.security?.locks || []).some(
            (lockConfigEntry: any) => selectionId === 'lock:' + lockConfigEntry.id,
          ) ||
          (componentProperties.security?.windows || []).some(
            (windowSecurityEntry: any) => selectionId === 'window:' + windowSecurityEntry.id,
          ) ||
          (componentProperties.security?.cameras || []).some(
            (cameraEntry: any) => selectionId === 'camera:' + cameraEntry.id,
          ) ||
          (componentProperties.security?.presenceSensors || []).some(
            (presenceSensorEntry: any) => selectionId === 'presence:' + presenceSensorEntry.id,
          ) ||
          (componentProperties.security?.alarms || []).some((alarmEntry: any) => {
            const alarmKind = ['moisture', 'smoke', 'gas'].includes(alarmEntry.kind) ? alarmEntry.kind : 'smoke'
            return selectionId === alarmKind + ':' + alarmEntry.id
          }) ||
          (componentProperties.environment?.curtainGroups || []).some(
            (curtainGroupEntry: any) => selectionId === 'cover:curtain-group:' + curtainGroupEntry.id,
          ) ||
          // 舞台的开门器标记沿用配置条目的原始 id（不额外加前缀），也要能通过已知选择校验。
          (componentProperties.environment?.doorOpeners || []).some(
            (doorOpenerEntry: any) => doorOpenerEntry.id === selectionId,
          )
        ? true
        : [
            ['heating-boiler', componentProperties.environment?.heatingBoilers],
            [
              'climate',
              [
                ...(componentProperties.environment?.airConditioners || []),
                ...(componentProperties.environment?.heatingBoilers || []),
                ...(componentProperties.environment?.fans || []),
                ...(componentProperties.environment?.airPurifiers || []),
                ...(componentProperties.environment?.exhaustFans || []),
                ...(componentProperties.environment?.waterHeaters || []),
              ],
            ],
            [
              'cover',
              [
                ...(componentProperties.environment?.curtains || []),
                ...(componentProperties.environment?.airers || []),
              ],
            ],
            // 开窗器 / 开门器：舞台里开窗器默认 id 为 `window-opener:<id>`，开门器为原始 id；
            // 上游同时使用 `cover:window-opener` / `cover:door-opener` 前缀，这里都接受，否则聚焦弹窗会被判为未知选择。
            ['cover:window-opener', componentProperties.environment?.windowOpeners],
            ['window-opener', componentProperties.environment?.windowOpeners],
            ['cover:door-opener', componentProperties.environment?.doorOpeners],
            ['door-opener', componentProperties.environment?.doorOpeners],
            ...GENERIC_DEVICE_KINDS.map((genericDeviceKind) => [
              genericDeviceKind,
              componentProperties.devices?.[genericDeviceProfile(genericDeviceKind).collection],
            ]),
            ['nas', componentProperties.devices?.nas],
            ['speaker', componentProperties.devices?.speakers],
            ...MEDIA_DEVICE_KINDS.map((mediaKind) => [
              mediaKind,
              componentProperties.devices?.[mediaDeviceProfile(mediaKind)!.collection],
            ]),
            ['vacuum', componentProperties.devices?.vacuums],
          ].some(([deviceKey, deviceConfigList]) =>
            (deviceConfigList || []).some(
              (deviceConfigEntry: any) =>
                typeof deviceConfigEntry.id == 'string' &&
                deviceConfigEntry.id &&
                selectionId === deviceKey + ':' + deviceConfigEntry.id,
            ),
          )
  }
  const getCurrentStates = () =>
    lightStream
      ? latestStatesByEntityId
      : Object.fromEntries(
          collectTrackedEntities().map((trackedEntry) => [
            trackedEntry.entityId,
            runtimeContext.states?.get(trackedEntry.entityId) || null,
          ]),
        )
  let securityAlarmOverlay: any = null
  /** 宿主是否在渲染树中（祖先 hidden/inert/aria-hidden/display:none/visibility），对应上游 `Pi`；不含视口相交判断。 */
  const isHostRenderedInTree = () => {
    if (hostElement.isConnected === false) return false
    for (let probe: any = hostElement; probe; probe = probe.parentElement) {
      if (probe.hidden || probe.inert || probe.getAttribute?.('aria-hidden') === 'true') return false
      const probeStyle = window.getComputedStyle?.(probe)
      if (
        probeStyle &&
        (probeStyle.display === 'none' || probeStyle.visibility === 'hidden' || probeStyle.visibility === 'collapse')
      )
        return false
    }
    return true
  }
  /** 宿主是否与 visualViewport 及各层 overflow 裁剪区域相交，对应上游 `Mi`。 */
  const isHostUnclippedInVisualViewport = () => {
    const viewport = window.visualViewport,
      viewportLeft = viewport?.offsetLeft ?? 0,
      viewportTop = viewport?.offsetTop ?? 0,
      viewportWidth = viewport?.width ?? (document.documentElement?.clientWidth || window.innerWidth || Infinity),
      viewportHeight = viewport?.height ?? (document.documentElement?.clientHeight || window.innerHeight || Infinity)
    let clipLeft = viewportLeft,
      clipTop = viewportTop,
      clipRight = viewportLeft + viewportWidth,
      clipBottom = viewportTop + viewportHeight
    const intersectRect = (rect: any, clipX = true, clipY = true) => {
      const rectLeft = rect.left ?? 0,
        rectTop = rect.top ?? 0
      if (clipX) {
        clipLeft = Math.max(clipLeft, rectLeft)
        clipRight = Math.min(clipRight, rect.right ?? rectLeft + rect.width)
      }
      if (clipY) {
        clipTop = Math.max(clipTop, rectTop)
        clipBottom = Math.min(clipBottom, rect.bottom ?? rectTop + rect.height)
      }
    }
    const clipsAxis = (overflowValue: any) => !!overflowValue && overflowValue !== 'visible'
    intersectRect(hostElement.getBoundingClientRect())
    let overflowProbe: any = hostElement
    for (
      ;
      overflowProbe.parentElement && !overflowProbe.matches?.(':modal');
      overflowProbe = overflowProbe.parentElement
    ) {
      const parentElement = overflowProbe.parentElement,
        parentStyle = window.getComputedStyle?.(parentElement),
        clipsX = clipsAxis(parentStyle?.overflowX ?? parentStyle?.overflow),
        clipsY = clipsAxis(parentStyle?.overflowY ?? parentStyle?.overflow)
      if (clipsX || clipsY) intersectRect(parentElement.getBoundingClientRect(), clipsX, clipsY)
    }
    return clipRight > clipLeft && clipBottom > clipTop
  }
  const syncSecurityAlarmOverlay = (states: any = null) => {
    if (isDisposed) return
    // 仪表盘挂 document.body；编辑画布挂宿主。编辑模块内由 security-editor 自管预览。
    if (isEditing || !isAuthorized) {
      securityAlarmOverlay?.update([], false)
      return
    }
    const overlayHost = runtimeContext.editable ? hostElement : hostElement.ownerDocument?.body || document.body
    if (!overlayHost) return
    if (!securityAlarmOverlay) {
      securityAlarmOverlay = createSecurityAlarmOverlay(overlayHost)
    }
    const alarmOwnerActive =
      !isPreviewSuspended &&
      !isPageHidden &&
      !isPageFrozen &&
      stageFrameElement?.hidden !== true &&
      document.hidden !== true &&
      document.visibilityState !== 'hidden' &&
      isHostRenderedInTree()
    const alarmOverlayVisible = alarmOwnerActive && isHostActuallyVisible() && isHostUnclippedInVisualViewport()
    securityAlarmOverlay.update(
      securityAlarmReadings(
        overlayEligibleAlarms(componentProperties.security?.alarms || []),
        states ?? getCurrentStates(),
      ),
      alarmOverlayVisible,
      normalizeSceneStyle(componentProperties.sceneStyle),
      alarmOwnerActive,
    )
  }
  // 天气特效层：只在「绑定了天气实体」或「编辑器正在预览某个天气态」时创建 canvas，其余情况整层不存在、不出帧（按需帧循环见 `weather-effects`）。
  let weatherEffects: any = null
  /** 舞台发来的真实地面投影（归一化屏幕四边形）。没收到过（舞台未就绪 / 相机贴地导致投影退化）时保持 null，天气层用兜底透视带。 */
  let weatherGroundQuad: WeatherGroundQuad | null = null
  const currentWeatherEntityId = () => boundWeatherEntityId(componentProperties)
  /** 天气预览态（12 秒后自动恢复真实天气）。「不可见」不在这里判：这条路径会被每次可见性重算命中，顺手取消预览会让「点预览按钮」在不可见的那一帧自我了断——按钮已高亮、画面却什么都没发生。 */
  const weatherPreview = createWeatherPreview({
    isDisposed: () => isDisposed,
    canPreview: () =>
      isAuthorized &&
      isScenePresented &&
      !!runtimeContext.editable &&
      !isPageHidden &&
      !document.hidden &&
      !isPreviewSuspended &&
      !isRangeEditing &&
      !isViewEditing,
    onSync: () => syncWeatherEffects(),
  })
  /** 天气 → 3D 舞台的唯一出口（预览优先于实体；只在变化时发）。舞台的灯光 / 曝光 / 雾都跟着这条消息走：2D 层在下雨而房间是晴天，是最容易穿帮的组合。 */
  const publishWeatherAtmosphere = createWeatherAtmospherePublisher(postToStageFrame, () =>
    weatherPreview.condition
      ? { state: weatherPreview.condition }
      : weatherEntityState(getCurrentStates(), currentWeatherEntityId()),
  )
  /** 天气层是否该出帧。只读 `refreshActivityState` 缓存的 `isStageOnScreenCached`，不再在这里做`getBoundingClientRect` / 祖先 `getComputedStyle`：这条路径会被每条 HA 状态更新命中，状态风暴时反复强制 reflow 的代价远高于「可见性判断晚一帧生效」。 */
  function weatherEffectsActive() {
    return (
      !isDisposed &&
      isAuthorized &&
      isScenePresented &&
      !isRangeEditorOnly &&
      !isPreviewSuspended &&
      !isPageFrozen &&
      !isPageHidden &&
      document.hidden !== true &&
      isStageIntersecting &&
      isStageOnScreenCached
    )
  }
  /** 同步天气态；`states` 省略时回落到当前订阅快照。 */
  function syncWeatherEffects(states: any = null) {
    if (isDisposed) return
    const weatherTargetId = currentWeatherEntityId()
    // 没绑定、也没在预览：连 canvas 都不建，避免给不关心天气的户型带来任何开销。
    if (!weatherEffects && !weatherTargetId && !weatherPreview.condition) return
    // 解绑（或实体 ID 变成空串）后把已经建过的 canvas 一起收掉：留着它虽然 `hidden`，但会永久占着一个 DOM 节点 + 一份粒子池，而且下次绑定要复用一个「上一次天气」的旧层。
    if (!weatherTargetId && !weatherPreview.condition) {
      weatherEffects?.dispose()
      weatherEffects = null
      publishWeatherAtmosphere()
      return
    }
    const isActive = weatherEffectsActive()
    // 不可见不结束预览：这条路径每次可见性重算都会命中，这里取消会让预览自我了断；预览收尾只交给超时与 setEditable / dispose
    if (!weatherEffects && isActive && (weatherTargetId || weatherPreview.condition)) {
      weatherEffects = createWeatherEffects(hostElement, postToStageFrame)
      weatherEffects.setGround?.(weatherGroundQuad)
    }
    // 风格先下发：浅底图要换一组降水色，否则雨雪肉眼不可见
    weatherEffects?.setSceneStyle?.(normalizeSceneStyle(componentProperties.sceneStyle))
    weatherEffects?.update(
      weatherPreview.condition
        ? { state: weatherPreview.condition }
        : weatherEntityState(states ?? getCurrentStates(), weatherTargetId),
      isActive,
    )
    // 2D 效果与 3D 光照同步：雨在下房间却是晴天会穿帮
    publishWeatherAtmosphere()
  }
  /** 按 HA 显示精度生成 `entityId -> precision` 映射，只在变化时下发 */
  function publishNumberFormats() {
    if (!isStageReady || isDisposed || isPreviewSuspended) return
    const numberFormats = entityNumberFormats(
        [...referencedEntityIds(componentProperties)],
        runtimeContext.entityMetadata,
      ),
      catalogContext = popupCatalogContextForExtras(collectPopupExtraControls()),
      numberFormatsJson = JSON.stringify([numberFormats, catalogContext])
    numberFormatsJson === lastNumberFormatsJson ||
      ((lastNumberFormatsJson = numberFormatsJson),
      postToStageFrame({
        type: 'number-formats',
        formats: numberFormats,
        ...catalogContext,
      }))
  }
  /** 预览态专用的指示灯历史通道（同款）：预览被其他弹窗挂起时 `states` 停发，这条通道把**整份** HA 状态照原样转给舞台，舞台只拿它预热迟滞记忆。 */
  const publishStatusHistory = (incomingStates: any = null, isPatch = false) => {
    if (!lightStream || !isStageReady || isDisposed || !incomingStates) return
    postToStageFrame({
      type: 'status-history-states',
      haSource: currentHaSource,
      ...(currentHaEpoch !== undefined ? { haEpoch: currentHaEpoch } : {}),
      states: coverMemoryClient.hydrate(incomingStates, { fillMissing: !isPatch }),
      ...(isPatch
        ? {
            patch: true,
          }
        : {}),
    })
  }
  /** 立即下发 `states`；返回是否已送达（或因「状态没变」无需再发）。 */
  const publishStatesNow = (incomingPatch: any = null) => {
    const currentStates = getCurrentStates()
    syncSecurityAlarmOverlay(currentStates)
    syncWeatherEffects(currentStates)
    // 与一致：预览挂起时 `states` 直接停发（历史通道由 onStates/onPatch 自己兜底）。
    if (isPreviewSuspended) return false
    if (isPageHidden) return false
    if (lightStream && !stateRevision.changed()) return true
    const shouldSendPatch = !!lightStream && supportsStatePatches && incomingPatch !== null
    const outgoingStates = coverMemoryClient.hydrate(
      mergeMotorReverseStates(currentStates, shouldSendPatch ? incomingPatch : null),
      // patch 是子集：不能给本轮没变的窗帘补 unavailable 占位，否则会盖掉真实状态
      { fillMissing: !shouldSendPatch },
    )
    // 常驻计数：整表下发 vs 增量下发。整表下发次数一旦随批量帧增长，就是「批量帧丢了 patch 标志」的回归信号（见 stage-handlers 的 plan 分支）。
    countStateSend(outgoingStates ? Object.keys(outgoingStates).length : 0, !shouldSendPatch)
    postToStageFrame({
      type: 'states',
      haSource: currentHaSource,
      ...(currentHaEpoch !== undefined ? { haEpoch: currentHaEpoch } : {}),
      states: outgoingStates,
      ...(shouldSendPatch
        ? {
            patch: true,
          }
        : {}),
    })
    stateRevision.markPublished()
    lightStream ||
      (focusDevicePopup?.updateStates?.(), refreshDevicePopupExtras(), onStatesUpdate?.(currentStates, currentHaSource))
    return true
  }
  let pendingStatePatch: any = null,
    isStateFlushQueued = false
  /** patch 的键必须都是实体 id，否则不是「实体→状态」映射（见 `publishStates`）。 */
  const isEntityStateMap = (statePatch: any) =>
    !!statePatch &&
    typeof statePatch == 'object' &&
    Object.keys(statePatch).every((patchedEntityId) => /^[a-z_]+\.[a-z0-9_]+$/.test(patchedEntityId))
  const flushPendingStates = () => {
    isStateFlushQueued = false
    const queuedStatePatch = pendingStatePatch
    pendingStatePatch = null
    if (isDisposed || !queuedStatePatch) return
    // 挂起 / 不可见时没有真正下发：patch 留着，等恢复后随整份状态一起补发。
    publishStatesNow(queuedStatePatch) ||
      (pendingStatePatch = pendingStatePatch ? { ...queuedStatePatch, ...pendingStatePatch } : queuedStatePatch)
  }
  const queueStateFlush = () => {
    isStateFlushQueued ||
      ((isStateFlushQueued = true),
      typeof requestAnimationFrame == 'function'
        ? requestAnimationFrame(flushPendingStates)
        : setTimeout(flushPendingStates, 16))
  }
  const publishStates = (incomingPatch: any = null) => {
    // 只有「实体 id → 状态」的 patch 才谈得上合并；`registerRuntimeStateHandler` 那条通道传下来的是单个实体的状态快照（含 entityId / state / attributes），形状不同，直接照原样下发。
    if (incomingPatch !== null && isEntityStateMap(incomingPatch)) {
      pendingStatePatch = pendingStatePatch ? { ...pendingStatePatch, ...incomingPatch } : { ...incomingPatch }
      queueStateFlush()
      return
    }
    if (incomingPatch !== null) {
      publishStatesNow(incomingPatch)
      return
    }
    // 整份状态覆盖掉还没发出的 patch，避免同一批变化下发两遍
    pendingStatePatch = null
    publishStatesNow(null)
  }
  const registeredStateEntityIdsSet = new Set()
  function configureStateSubscriptions() {
    const selectedDeviceEntityIds = collectSelectedDeviceEntities(selectedId, editingModuleKind).map(
      (selectedDeviceEntity: any) => selectedDeviceEntity.entityId,
    )
    if (lightStream) {
      lightStream.configure(
        [...collectTrackedEntities().map((subscribedEntry) => subscribedEntry.entityId), ...selectedDeviceEntityIds],
        {
          additionalEntityIds: [
            ...selectedDeviceEntityIds,
            ...collectLockEntities().map((lockedEntity: any) => lockedEntity.entityId),
            ...collectGenericDeviceEntities().map((genericDeviceEntity) => genericDeviceEntity.entityId),
            ...collectWaterHeaterEntities().map((waterHeaterEntity: any) => waterHeaterEntity.entityId),
            ...collectEnvironmentExtraEntities().map((environmentExtraEntity) => environmentExtraEntity.entityId),
            ...mediaDeviceBindings(componentProperties.devices).flatMap((mediaExtraEntry: any) =>
              (mediaExtraEntry.extraControls || []).map((extraEntity: any) => extraEntity.entityId),
            ),
            ...(componentProperties.devices?.speakers || []).flatMap((speakerExtraEntry: any) =>
              (speakerExtraEntry.extraControls || []).map((extraEntity: any) => extraEntity.entityId),
            ),
            ...collectVacuumEntries().flatMap((vacuumExtraEntry: any) =>
              (vacuumExtraEntry.extraControls || []).map((extraEntity: any) => extraEntity.entityId),
            ),
            ...(componentProperties.security?.cameras || []).flatMap((cameraExtraEntry: any) =>
              (cameraExtraEntry.extraControls || []).map((extraEntity: any) => extraEntity.entityId),
            ),
            ...findCurtainMotorReverseEntities().map((motorReverseEntity: any) => motorReverseEntity.entityId),
            ...(componentProperties.lights || []).map((lightEntity: any) => lightEntity.entityId),
            ...(componentProperties.security?.presenceSensors || []).map(
              (presenceSensorEntity: any) => presenceSensorEntity.entityId,
            ),
            ...mediaDeviceBindings(componentProperties.devices).map(
              (mediaPowerEntity) => mediaPowerEntity.powerEntityId,
            ),
            ...collectVacuumEntries().flatMap((vacuumEntityEntry: any) => [
              ...(vacuumEntityEntry.relatedEntityIds || []),
              ...(vacuumEntityEntry.shortcuts || []).map((shortcutEntity: any) => shortcutEntity.entityId),
            ]),
            ...(componentProperties.environment?.airers || []).map((airerEntity: any) => airerEntity.entityId),
            ...(componentProperties.environment?.fans || []).flatMap((fanEntity: any) => [
              fanEntity.entityId,
              fanEntity.speedEntityId,
              fanEntity.directionEntityId,
              fanEntity.runEntityId,
            ]),
            ...(componentProperties.environment?.airPurifiers || []).map(
              (airPurifierEntity: any) => airPurifierEntity.entityId,
            ),
            ...(componentProperties.environment?.exhaustFans || []).map(
              (exhaustFanEntity: any) => exhaustFanEntity.entityId,
            ),
            ...(componentProperties.environment?.waterHeaters || []).map(
              (waterHeaterExtraEntity: any) => waterHeaterExtraEntity.entityId,
            ),
            ...(componentProperties.environment?.heatingBoilers || []).map(
              (heatingBoilerEntity: any) => heatingBoilerEntity.entityId,
            ),
            // `lightStream.configure` 按域白名单过滤第一参数，白名单里没有 `weather.*`：天气实体只有走 additionalEntityIds 才会真正订阅。漏了这一步时首帧 snapshot 与后续 patch 都不会带天气实体，天气层永远读不到状态。
            ...weatherEntityIds(componentProperties),
          ],
        },
      )
      syncLightStreamActive()
      return
    }
    for (const registeredEntry of [
      ...collectTrackedEntities(),
      ...collectSelectedDeviceEntities(selectedId, editingModuleKind),
    ])
      registeredEntry.entityId &&
        !registeredStateEntityIdsSet.has(registeredEntry.entityId) &&
        (registeredStateEntityIdsSet.add(registeredEntry.entityId),
        runtimeContext.registerRuntimeStateHandler?.(registeredEntry.entityId, publishStates))
  }
  function sendConfigUpdate() {
    if (!isStageReady || isDisposed || isPreviewSuspended) return
    if (isImmersiveHostActive && (isEditing || runtimeContext.editable || !isHostImmersiveConfigured() || isPageHidden))
      clearImmersiveHost(true)
    syncRetractedSidebarState()
    fetchClimateCapabilities()
    const configPayload = {
        projectId: hostProjectId,
        componentId: componentDescriptor.id || '',
        properties: {
          ...componentProperties,
          devices: {
            ...componentProperties.devices,
            vacuums: collectVacuumEntries(),
          },
          lightingMode: normalizeInteraction3dLightingMode(
            componentProperties.lightingMode,
            componentProperties.lightingModeVersion,
          ),
        },
        editing: isEditing,
        editingModule: editingModuleKind,
        editingSecurityKind: editingSecurityKind,
        editingVacuumId: editingVacuumId,
        showAllLabels: showAllLabels,
        rangeEditorOnly: isRangeEditorOnly,
        viewEditing: isViewEditing,
        navigationEditing: isNavigationEditing,
        popupEditing: isPopupEditing && isEditing,
        editorCanvas: !!runtimeContext.editable && !isEditing,
        allowRangeEditing: isAuthorized && (isEditing || !!runtimeContext.editable),
        interactive: !isEditing && !runtimeContext.editable,
        selectedId: selectedId,
        haSource: currentHaSource,
        ...(currentHaEpoch !== undefined ? { haEpoch: currentHaEpoch } : {}),
      },
      configJson = JSON.stringify(configPayload)
    if (configJson === lastConfigJson) {
      updatePresentationLayout()
      refreshActivityState()
      publishStates()
      publishNumberFormats()
      return
    }
    // 标签类字段（名称/尺寸/位置/显隐…）单独走补丁通道：舞台只需重排受影响的标签，不必走整份 config 分支。结构变了补丁函数会返回 null，自动退回整份下发。
    const labelConfigPatches =
      lastSentConfigPayload && !pendingResetPreviewSession
        ? createLabelConfigPatch(lastSentConfigPayload, configPayload)
        : null
    if (labelConfigPatches) {
      lastConfigJson = configJson
      lastSentConfigPayload = structuredClone(configPayload)
      postToStageFrame({
        type: 'label-config',
        configId: configIdCounter,
        patches: labelConfigPatches,
      })
      updatePresentationLayout()
      refreshActivityState()
      publishNumberFormats()
      return
    }
    lastSentConfigPayload = structuredClone(configPayload)
    lastConfigJson = configJson
    hasPresentedStage = false
    isReloadPending = true
    refreshActivityState(true)
    updatePresentationLayout(true)
    postToStageFrame({
      type: 'config',
      configId: ++configIdCounter,
      ...configPayload,
      // 配置窗口关过一次：即使属性没变，也要让舞台丢掉上一次编辑留下的选中/取景状态。
      ...(pendingResetPreviewSession ? { resetPreviewSession: true } : {}),
      states: mergeMotorReverseStates(getCurrentStates()),
    })
    pendingResetPreviewSession = false
    stateRevision.markPublished()
    publishNumberFormats()
    isScenePresented || refreshActivityState(true)
  }
  function syncBackgroundHidden() {
    hostElement.classList.toggle('is-background-hidden', componentProperties.backgroundVisible === false)
    // 写入真实材质风格 id（default / warm-wood / natural-wood），与 standalone 舞台和弹窗主题判定保持一致。
    hostElement.dataset.sceneStyle = normalizeSceneStyle(componentProperties.sceneStyle)
  }
  function setFocusActive(nextFocusActive: any) {
    isFocusActive = nextFocusActive
    syncRetractedSidebarState()
  }
  function isHostImmersiveConfigured() {
    return (
      componentProperties.immersiveMode === true &&
      componentProperties.layoutMode === 'fill' &&
      !!hostElement.closest?.('.hb-renderer-canvas > .hb-component.layout-fill')
    )
  }
  function canActivateHostImmersive() {
    return (
      isScenePresented &&
      isAuthorized &&
      !isEditing &&
      !runtimeContext.editable &&
      !isPageHidden &&
      !isPreviewSuspended &&
      !hasLoadFailed &&
      document.hidden !== true &&
      document.visibilityState !== 'hidden' &&
      isHostImmersiveConfigured()
    )
  }
  function syncRetractedSidebarState() {
    if (isDisposed) return
    const canBrowseHide =
      isScenePresented &&
      !isEditing &&
      !runtimeContext.editable &&
      !isPageHidden &&
      !isPreviewSuspended &&
      componentProperties.viewGesturesEnabled === true &&
      componentProperties.hideSidebarWhenZoomed === true
    canBrowseHide || (isBrowsingView = false)
    const shouldRetract =
      isFocusActive ||
      isFocusPanelOpen ||
      isImmersiveHostActive ||
      (isBrowsingView && isHostPresentedVisible && document.hidden !== true)
    shouldRetract !== hasRetractedLayout && ((hasRetractedLayout = shouldRetract), onFocusChange(shouldRetract))
  }
  function activateImmersiveHost() {
    if (!canActivateHostImmersive()) {
      postToStageFrame({
        type: 'immersive-reset',
        configId: configIdCounter,
      })
      return false
    }
    const ownerElement = hostElement.closest?.('.hb-component') as HTMLElement | null,
      canvasElement = ownerElement?.parentElement as HTMLElement | null
    if (!ownerElement || !canvasElement || canvasElement.hasAttribute('data-i3d-immersive')) {
      postToStageFrame({
        type: 'immersive-reset',
        configId: configIdCounter,
      })
      return false
    }
    const inertElements = Array.from(canvasElement.children).filter(
      (canvasChildElement) =>
        canvasChildElement !== ownerElement &&
        !(canvasChildElement as HTMLElement).inert &&
        !canvasChildElement.matches?.('.hb-component-page-background, .i3d-alarm-overlay'),
    ) as HTMLElement[]
    immersiveHostState = {
      ownerElement,
      canvasElement,
      inertElements,
    }
    isImmersiveHostActive = true
    syncRetractedSidebarState()
    ownerElement.setAttribute('data-i3d-current', '')
    canvasElement.setAttribute('data-i3d-immersive', '')
    for (const inertElement of inertElements) inertElement.inert = true
    return true
  }
  function clearImmersiveHost(shouldRequestReset = true) {
    if (!isImmersiveHostActive) return
    const clearedHostState = immersiveHostState
    immersiveHostState = null
    isImmersiveHostActive = false
    if (clearedHostState) {
      clearedHostState.canvasElement.removeAttribute('data-i3d-immersive')
      clearedHostState.ownerElement.removeAttribute('data-i3d-current')
      for (const restoredElement of clearedHostState.inertElements) restoredElement.inert = false
    }
    syncRetractedSidebarState()
    shouldRequestReset &&
      postToStageFrame({
        type: 'immersive-reset',
        configId: configIdCounter,
      })
  }
  function rejectPendingEdits(editRejectReason: any) {
    for (const pendingEdit of pendingEditsByRequestId.values()) {
      clearTimeout(pendingEdit.timeout)
      pendingEdit.reject(new Error(editRejectReason))
    }
    pendingEditsByRequestId.clear()
  }
  function rejectPendingRangeRequests(rangeRejectReason: any) {
    for (const pendingRangeRequest of pendingRangeRequestsByRequestId.values()) {
      clearTimeout(pendingRangeRequest.timeout)
      pendingRangeRequest.reject(new Error(rangeRejectReason))
    }
    pendingRangeRequestsByRequestId.clear()
  }
  function dismissFocus(immediate = false) {
    isVacuumPopupOpen = false
    activeCameraSelectionId = activeVacuumSelectionId = ''
    closeCameraPreview()
    closeVacuumPopup()
    isFocusPanelOpen = false
    setFocusActive(false)
    postToStageFrame({
      type: 'dismiss-focus',
      immediate: immediate,
    })
  }
  let cameraPreview: any = null,
    openCameraPreviewId = '',
    activeCameraSelectionId = ''
  const closeCameraPreview = () => {
    const previousCameraPreview = cameraPreview
    cameraPreview = null
    openCameraPreviewId = ''
    previousCameraPreview?.extras?.dispose?.()
    previousCameraPreview?.close?.()
  }
  let vacuumPopup: any = null,
    openVacuumPopupId = '',
    vacuumPopupFitState: { fitId?: number; signature?: string } | null = null,
    activeVacuumSelectionId = '',
    isVacuumPopupOpen = false
  const closeVacuumPopup = () => {
    const previousVacuumPopup = vacuumPopup
    vacuumPopup = null
    openVacuumPopupId = ''
    vacuumPopupFitState = null
    previousVacuumPopup?.extras?.dispose?.()
    previousVacuumPopup?.close?.()
  }
  const refreshDevicePopupExtras = () => {
    cameraPreview?.extras?.update?.()
    vacuumPopup?.extras?.update?.()
  }
  function handleDocumentClickAway(clickEvent: any) {
    cameraPreview?.contains?.(clickEvent.target) ||
      vacuumPopup?.contains?.(clickEvent.target) ||
      ((isFocusActive || isFocusPanelOpen) && !hostElement.contains(clickEvent.target) && dismissFocus())
  }
  function handleDocumentKeyDown(keyEvent: any) {
    // 弹窗/子控件已处理 Escape（defaultPrevented，或事件来自打开的 dialog）时，不再触发舞台级关闭逻辑。
    if (keyEvent.defaultPrevented) return
    const keyTargetElement = keyEvent.target instanceof Element ? keyEvent.target : null
    if (keyTargetElement?.closest?.('dialog[open]')) return
    if (keyEvent.key === 'Escape') {
      closePopupLayoutPreview()
      if (isFocusActive || isFocusPanelOpen) dismissFocus()
      else if (!keyEvent.repeat && isImmersiveHostActive)
        postToStageFrame({
          type: 'immersive-escape',
          configId: configIdCounter,
        })
    }
  }
  /** 把 3D 阶段运行时抛出的技术性异常收敛成用户能看懂的降级文案。headless / 无 GPU / 禁用 WebGL 等场景下，阶段 iframe 会把"Cannot read properties of null (reading 'render')" 之类的原始异常通过 type:"error" 消息透传上来；直接展示在画布中央既不可读也像崩溃。 */
  function friendly3dErrorMessage(failureMessage: any) {
    return describeStageFailure(failureMessage) || '3D 画布初始化失败，请重试或改用 2D 控件。'
  }
  function failSceneLoad(failureMessage: any, code = '3D-D01') {
    const diagnosticText = loadDiagnosticText(code)
    const friendlyMessage = diagnosticText || friendly3dErrorMessage(failureMessage)
    const loadFailureText = friendlyMessage || '3D 户型加载失败，请重新载入户型。'
    currentLoadCode = code
    hasLoadFailed = true
    isScenePresented = false
    hasPresentedStage = false
    isReloadPending = false
    clearImmersiveHost(false)
    isBrowsingView = false
    syncRetractedSidebarState()
    refreshActivityState(true)
    rejectPendingRangeRequests(friendlyMessage || '户型画面已关闭，请重新调整照射范围。')
    postToStageFrame({
      type: 'range-editor',
      open: false,
    })
    setRangeEditingState(false)
    // 场景失败与「连接代次变化」不是同一件事：单独一个 reason，回报时给专属文案。
    activeRequestsSet.forEach((abortableController) => abortableController.abort('scene-failed'))
    rejectPendingEdits('户型加载失败，请重新载入后调整视角。')
    dismissFocus(true)
    stopLoadTimeout()
    hostElement.classList.remove('is-loading')
    hostElement.classList.add('is-load-error')
    loadingElement.hidden = false
    loadingElement.classList.add('is-load-error')
    loadingElement.setAttribute('role', 'alert')
    renderLoadFailure(loadFailureText)
    onLoadError(Object.assign(new Error(loadFailureText), { code }))
  }
  function reloadStageFrame(reloadReason = '') {
    if (
      (resetStageFrameRetry(),
      reloadGeneration &&
        reportRuntimeLifecycle(reloadReason, {
          loadSequence: reloadGeneration + 1,
        }),
      closePopupLayoutPreview(),
      (isVacuumPopupOpen = false),
      (activeCameraSelectionId = activeVacuumSelectionId = ''),
      closeCameraPreview(),
      closeVacuumPopup(),
      (lastConfigJson = ''),
      (lastSentConfigPayload = null),
      (lastLayoutJson = ''),
      (presentationLayout = null),
      reloadGeneration++ && retireStageFrameForReload(),
      setRangeEditingState(false),
      activeRequestsSet.forEach((staleController) => staleController.abort('stale')),
      rejectPendingEdits('户型已切换，请在新户型中重新调整视角。'),
      rejectPendingRangeRequests('户型已切换，请在新户型中重新调整照射范围。'),
      (isFocusPanelOpen = false),
      setFocusActive(false),
      (hasLoadFailed = false),
      (isScenePresented = false),
      (isStageReady = false),
      (hasPresentedStage = false),
      (isReloadPending = false),
      refreshActivityState(true),
      stopLoadTimeout(),
      hostElement.classList.remove('is-ready', 'is-load-error'),
      hostElement.classList.toggle('is-loading', !!componentProperties.sceneId),
      hostElement.setAttribute('aria-busy', String(!!componentProperties.sceneId)),
      syncBackgroundHidden(),
      configureStateSubscriptions(),
      !componentProperties.sceneId)
    ) {
      stageFrameElement.hidden = true
      loadingElement.hidden = false
      resetLoadingElement('请在属性面板中配置 3D 户型')
      return
    }
    stageFrameElement.hidden = false
    loadingElement.hidden = false
    resetLoadingElement('')
    loadingElement.setAttribute('aria-label', '正在准备 3D 户型')
    const pageQuery = new URLSearchParams(window.location.search),
      wallTrialModes = (pageQuery.get('wall-trial') || '')
        .split(',')
        .filter((wallTrialMode) => ['shader', 'single', 'depth', 'merge'].includes(wallTrialMode))
        .join(','),
      stageLightingMode = normalizeInteraction3dLightingMode(
        componentProperties.lightingMode,
        componentProperties.lightingModeVersion,
      ),
      nextStageFrameUrl =
        INTERACTION3D_API_BASE +
        '/stage.html?' +
        new URLSearchParams({
          sceneId: componentProperties.sceneId,
          projectId: hostProjectId,
          componentId: componentDescriptor.id || '',
          ...stageFontParams(runtimeContext.document),
          lighting: stageLightingMode,
          ...(stageLightingMode === 'standard' ? { lightingVersion: '2' } : {}),
          ...(wallTrialModes ? { 'wall-trial': wallTrialModes } : {}),
          ...forwardedStageFlags(pageQuery),
        })
    const assignFrameSrc = () => (
      hostLoadTiming('i3d-frame-src'),
      (stageFrameElement.src = stageFrameUrl),
      isPreviewSuspended || scheduleLoadTimeout()
    )
    stageFrameUrl = nextStageFrameUrl
    stageFrameMountGate?.begin(assignFrameSrc)
  }
  function renderSlowLoadHint() {
    loadingElement.hidden = false
    loadingElement.classList.remove('is-load-error')
    loadingElement.classList.add('is-load-slow')
    loadingElement.setAttribute('role', 'status')
    const messageElement = document.createElement('span')
    messageElement.textContent = '3D 户型加载较慢，请稍候；若一直没有画面，请重新载入户型。'
    const retryButton = document.createElement('button')
    retryButton.type = 'button'
    retryButton.className = 'i3d-load-retry'
    retryButton.textContent = '重新载入户型'
    retryButton.addEventListener('click', () => {
      isDisposed || reloadStageFrame('load-slow-retry')
    })
    loadingElement.replaceChildren(messageElement, retryButton)
  }
  function scheduleLoadTimeout() {
    stopLoadTimeout()
    loadingTimeoutId = scheduleSlowLoadHint(
      loadingElement,
      () => isDisposed || hasLoadFailed || isScenePresented,
      () => {
        if (isDisposed || hasLoadFailed || isScenePresented) return
        // 舞台没出图：报 3D-T02（有响应但画面未准备好）或 3D-T01（完全无响应）
        currentLoadCode = isStageReady ? '3D-T02' : '3D-T01'
        renderSlowLoadHint()
        window.HomeOSLog?.warn?.(new Error('3D 户型加载超过 45 秒仍未出图'), {
          phase: 'interaction3d-slow-load',
          code: currentLoadCode,
          loadSequence: reloadGeneration,
          sceneId: componentProperties.sceneId || '',
          stageReady: isStageReady,
        })
      },
    )
  }
  async function handleStageMessage(messageEvent: any) {
    if (
      isDisposed ||
      messageEvent.origin !== location.origin ||
      messageEvent.source !== stageFrameElement.contentWindow ||
      messageEvent.data?.channel !== 'hb-i3d-v1'
    )
      return
    const stageMessage = messageEvent.data
    // 退出类消息（active=false 的聚焦/跟随状态）必须放行：页面切后台、冻结或宿主不可见时
    // 也要能及时收尾，否则宿主聚焦弹窗会卡在打开态。
    const isFocusInactiveMessage =
      stageMessage.active === false &&
      (stageMessage.type === 'vacuum-follow-state' ||
        (stageMessage.type === 'focus-state' && stageMessage.panelOpen !== true))
    if (
      !isEditing &&
      !runtimeContext.editable &&
      !isFocusInactiveMessage &&
      [
        'control',
        'vacuum-room',
        'camera-popup',
        'vacuum-popup',
        'environment-details',
        'focus-state',
        'vacuum-follow-state',
      ].includes(stageMessage.type) &&
      (isPageHidden ||
        isPageFrozen ||
        isPreviewSuspended ||
        document.hidden ||
        document.visibilityState === 'hidden' ||
        !isHostActuallyVisible())
    )
      return
    if (stageMessage.type === 'runtime-diagnostic') {
      // 舞台自报的加载短码（`3D-S02` 程序未启动）直接采用，其余仍走既有诊断名单。
      typeof stageMessage.code === 'string' &&
        stageMessage.code.startsWith('3D-') &&
        (currentLoadCode = stageMessage.code)
      ;[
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
      ].includes(stageMessage.code) &&
        reportRuntimeLifecycle(stageMessage.code, {
          ...stageMessage.counts,
          loadSequence: reloadGeneration,
        })
      applyStageGpuHint(loadingElement, stageMessage.code)
      stageMessage.code === 'gpu-lost'
        ? ((currentLoadCode = '3D-G02'), resetLoadingElement(loadDiagnosticText('3D-G02')))
        : stageMessage.code === 'gpu-restored'
          ? (currentLoadCode = '')
          : // 主题贴图挂了会静默退回基色：提示一次「已使用基础外观」，但不挡住画面。
            stageMessage.code === 'material-warning' && (currentLoadCode = '3D-M01')
      return
    }
    if (
      stageMessage.type === 'environment-details' &&
      isAuthorized &&
      isScenePresented &&
      !isEditing &&
      !runtimeContext.editable
    ) {
      const environmentDetailEntityId = typeof stageMessage.entityId === 'string' ? stageMessage.entityId.trim() : ''
      if (environmentDetailEntityId && typeof runtimeContext.openEntityDetails === 'function')
        runtimeContext.openEntityDetails(environmentDetailEntityId)
      return
    }
    if (
      (stageMessage.type === 'vacuum-follow-state' &&
        ((isVacuumPopupOpen =
          stageMessage.active === true && isAuthorized && isScenePresented && !isEditing && !runtimeContext.editable),
        isVacuumPopupOpen && closeVacuumPopup(),
        setFocusActive(isVacuumPopupOpen || !!activeCameraSelectionId)),
      stageMessage.type === 'vacuum-popup-close' && closeVacuumPopup(),
      stageMessage.type === 'camera-popup-close' && closeCameraPreview(),
      stageMessage.type === 'presentation-ui' &&
        (popupLayoutPreview?.resize(),
        focusDevicePopup?.resize(),
        vacuumPopup?.updateLayout?.(),
        cameraPreview?.updateLayout?.()),
      stageMessage.type === 'camera-popup' &&
        isAuthorized &&
        isScenePresented &&
        !isEditing &&
        !runtimeContext.editable &&
        activeCameraSelectionId === stageMessage.id)
    ) {
      const cameraConfig = (componentProperties.security?.cameras || []).find(
        (cameraCandidate: any) =>
          'camera:' + cameraCandidate.id === stageMessage.id &&
          cameraCandidate.visible !== false &&
          // go2rtc 来源不需要 HA 实体，判据换成「来源是否配置完整」。
          cameraSourceConfigured(cameraCandidate),
      )
      if (cameraConfig && runtimeContext.openCameraPreview && openCameraPreviewId !== stageMessage.id) {
        closeCameraPreview()
        closeVacuumPopup()
        openCameraPreviewId = stageMessage.id
        const cameraExtras = createDeviceExtrasController('camera', cameraConfig, false)
        try {
          const openedCameraPreview = runtimeContext.openCameraPreview(
            cameraConfig,
            () => {
              cameraExtras?.dispose()
              cameraPreview = null
              openCameraPreviewId = ''
              dismissFocus()
            },
            {
              extrasHost: cameraExtras?.host,
              root: hostElement,
              frame: stageFrameElement,
              // go2rtc 地址从服务端取；把 componentId + cameraId 一起传下去定位摄像头
              projectId: hostProjectId,
              componentId: componentDescriptor.id || '',
              popupOpacity: componentProperties.popupOpacity,
              getPresentationLayout: () => presentationLayout,
              getPopupLayout: () =>
                devicePopupSettings(componentProperties.popupLayout, 'camera', [
                  cameraConfig.id,
                  'camera:' + cameraConfig.id,
                ]),
            },
          )
          if (openedCameraPreview && cameraExtras) openedCameraPreview.extras = cameraExtras
          else cameraExtras?.dispose()
          cameraPreview = openedCameraPreview
        } catch (cameraPreviewError) {
          cameraExtras?.dispose()
          openCameraPreviewId = ''
          throw cameraPreviewError
        }
      } else if (!runtimeContext.openCameraPreview || !cameraConfig) {
        // 选中的摄像头配置缺失 / 已隐藏 / 来源不完整：清掉聚焦选择并回发 dismiss-focus，避免聚焦态卡死无弹窗。
        activeCameraSelectionId = ''
        setFocusActive(isVacuumPopupOpen || !!activeVacuumSelectionId)
        postToStageFrame({ type: 'dismiss-focus', immediate: true })
      }
    }
    if (
      stageMessage.type === 'vacuum-popup' &&
      !isVacuumPopupOpen &&
      isAuthorized &&
      isScenePresented &&
      !isEditing &&
      !runtimeContext.editable &&
      activeVacuumSelectionId === stageMessage.id
    ) {
      const vacuumPopupConfig = collectVacuumEntries().find(
        (vacuumCandidate: any) =>
          'vacuum:' + vacuumCandidate.id === stageMessage.id &&
          vacuumCandidate.visible !== false &&
          vacuumCandidate.entityId,
      )
      if (vacuumPopupConfig && runtimeContext.openVacuumDetails && openVacuumPopupId !== stageMessage.id) {
        closeVacuumPopup()
        openVacuumPopupId = stageMessage.id
        const activeFitState: { fitId?: number; signature?: string } = (vacuumPopupFitState = {
          fitId: stageMessage.fitId,
        })
        const handleVacuumLayout = (bounds: any) => {
          if (
            activeFitState !== vacuumPopupFitState ||
            !activeFitState.fitId ||
            openVacuumPopupId !== stageMessage.id ||
            !bounds
          )
            return
          const signature = JSON.stringify([activeFitState.fitId, bounds])
          if (signature === activeFitState.signature) return
          activeFitState.signature = signature
          postToStageFrame({
            type: 'vacuum-popup-layout',
            id: stageMessage.id,
            fitId: activeFitState.fitId,
            bounds,
          })
        }
        const vacuumExtras = createDeviceExtrasController('vacuum', vacuumPopupConfig, false)
        try {
          const openedVacuumPopup = runtimeContext.openVacuumDetails(
            vacuumPopupConfig,
            () => {
              vacuumExtras?.dispose()
              if (activeFitState === vacuumPopupFitState) vacuumPopupFitState = null
              vacuumPopup = null
              openVacuumPopupId = ''
              dismissFocus()
            },
            {
              states: getCurrentStates(),
              extrasHost: vacuumExtras?.host,
              root: hostElement,
              frame: stageFrameElement,
              onLayout: handleVacuumLayout,
              popupOpacity: componentProperties.popupOpacity,
              getPresentationLayout: () => presentationLayout,
              getPopupLayout: () =>
                devicePopupSettings(componentProperties.popupLayout, 'general', [
                  vacuumPopupConfig.id,
                  'vacuum:' + vacuumPopupConfig.id,
                ]),
            },
          )
          if (openedVacuumPopup && vacuumExtras) openedVacuumPopup.extras = vacuumExtras
          else vacuumExtras?.dispose()
          vacuumPopup = openedVacuumPopup
        } catch (vacuumPreviewError) {
          vacuumExtras?.dispose()
          openVacuumPopupId = ''
          if (activeFitState === vacuumPopupFitState) vacuumPopupFitState = null
          throw vacuumPreviewError
        }
      } else if (
        vacuumPopupFitState &&
        openVacuumPopupId === stageMessage.id &&
        stageMessage.fitId &&
        stageMessage.fitId !== vacuumPopupFitState.fitId
      ) {
        vacuumPopupFitState.fitId = stageMessage.fitId
        vacuumPopupFitState.signature = undefined
        vacuumPopup?.updateLayout?.()
      } else if (!runtimeContext.openVacuumDetails || !vacuumPopupConfig) {
        // 选中的扫地机配置缺失 / 已隐藏 / 实体不可用：清掉聚焦选择并回发 dismiss-focus，避免聚焦态卡死。
        activeVacuumSelectionId = ''
        isFocusPanelOpen = false
        setFocusActive(isVacuumPopupOpen || !!activeCameraSelectionId)
        postToStageFrame({ type: 'dismiss-focus', immediate: true })
      }
    }
    if (
      stageMessage.type === 'vacuum-room' &&
      isAuthorized &&
      isScenePresented &&
      !isEditing &&
      !runtimeContext.editable
    ) {
      const vacuumRoomConfig = collectVacuumEntries().find(
          (vacuumRoomCandidate: any) =>
            vacuumRoomCandidate.id === stageMessage.vacuumId &&
            vacuumRoomCandidate.visible !== false &&
            vacuumRoomCandidate.entityId,
        ),
        vacuumShortcutConfig = vacuumRoomConfig?.shortcuts?.find(
          (shortcutCandidate: any) =>
            shortcutCandidate.id === stageMessage.shortcutId &&
            shortcutCandidate.visible !== false &&
            shortcutCandidate.entityId,
        )
      if (
        !vacuumShortcutConfig ||
        stageMessage.id !== 'vacuum-room:' + vacuumRoomConfig.id + ':' + vacuumShortcutConfig.id
      )
        return
      try {
        if (!runtimeContext.runVacuumRoom) throw new Error('清扫操作入口尚未准备好，请刷新页面。')
        await runtimeContext.runVacuumRoom(vacuumShortcutConfig)
        postToStageFrame({
          type: 'vacuum-room-result',
          id: stageMessage.id,
        })
      } catch (roomError: any) {
        postToStageFrame({
          type: 'vacuum-room-result',
          id: stageMessage.id,
          error: roomError.message,
        })
      }
    }
    if (stageMessage.type === 'focus-state' && !isEditing && !runtimeContext.editable) {
      const isFocusSelectionKnown = isAuthorized && isScenePresented && isKnownSelectionId(stageMessage.id)
      activeCameraSelectionId = isFocusSelectionKnown && stageMessage.active === true ? stageMessage.id : ''
      activeVacuumSelectionId =
        isFocusSelectionKnown &&
        (stageMessage.active === true || stageMessage.panelOpen === true) &&
        stageMessage.id?.startsWith('vacuum:')
          ? stageMessage.id
          : ''
      openCameraPreviewId && openCameraPreviewId !== activeCameraSelectionId && closeCameraPreview()
      openVacuumPopupId && openVacuumPopupId !== activeVacuumSelectionId && closeVacuumPopup()
      isFocusPanelOpen = isFocusSelectionKnown && stageMessage.panelOpen === true
      setFocusActive(isVacuumPopupOpen || (isFocusSelectionKnown && stageMessage.active === true))
    }
    if (stageMessage.type === 'immersive-state') {
      if (
        stageMessage.configId !== configIdCounter ||
        isEditing ||
        runtimeContext.editable ||
        typeof stageMessage.active !== 'boolean'
      )
        return
      if (stageMessage.active) {
        if (!isImmersiveHostActive) activateImmersiveHost()
      } else clearImmersiveHost(false)
      return
    }
    if (stageMessage.type === 'view-browsing') {
      if (
        stageMessage.configId !== configIdCounter ||
        typeof stageMessage.active !== 'boolean' ||
        (stageMessage.active && (!isHostPresentedVisible || isEditing || runtimeContext.editable || isPageHidden))
      )
        return
      isBrowsingView = stageMessage.active
      syncRetractedSidebarState()
      return
    }
    stageMessage.type === 'model-metadata' && ((componentMetadata = stageMessage.metadata), onReady(componentMetadata))
    stageMessage.type === 'ready' &&
      (isStageReady &&
        reportRuntimeLifecycle('stage-ready-repeat', {
          loadSequence: reloadGeneration,
        }),
      (supportsStatePatches = stageMessage.statePatches === true),
      stateRevision.invalidate(),
      (lastConfigJson = ''),
      (lastSentConfigPayload = null),
      (hasLoadFailed = false),
      (isStageReady = true),
      (componentMetadata = stageMessage.metadata),
      (defaultCamera = stageMessage.metadata?.camera),
      (activeCamera =
        componentProperties.floorCameras?.[componentProperties.floorSelection] ||
        componentProperties.camera ||
        defaultCamera),
      sendConfigUpdate(),
      publishWeatherAtmosphere(true),
      isPreviewSuspended && refreshActivityState(true),
      void coverMemoryClient.load(true),
      onReady(stageMessage.metadata))
    if (stageMessage.type === 'presented') {
      if (stageMessage.configId === configIdCounter && (isReloadPending || !isScenePresented)) {
        isReloadPending = false
        if (!isScenePresented) {
          isScenePresented = true
          defaultCamera = stageMessage.camera || defaultCamera
          activeCamera =
            componentProperties.floorCameras?.[componentProperties.floorSelection] ||
            componentProperties.camera ||
            defaultCamera
          stopLoadTimeout()
          resetLoadingElement('')
          hostElement.classList.remove('is-loading', 'is-load-error')
          hostElement.classList.add('is-ready', 'is-handoff-reveal')
          clearTimeout(handoffRevealTimeoutId)
          handoffRevealTimeoutId = setTimeout(() => {
            handoffRevealTimeoutId = null
            hostElement.classList.remove('is-handoff-reveal')
          }, 260)
          hostElement.setAttribute('aria-busy', 'false')
          publishWeatherAtmosphere(true)
          onPresented()
        }
        hasPresentedStage = true
        if (stageMessage.configId === configIdCounter && isStageReady && !isDisposed) {
          if (isImmersiveHostActive && stageMessage.immersiveActive !== true) clearImmersiveHost(false)
          isBrowsingView = stageMessage.browsingView === true
          if (!isImmersiveHostActive && stageMessage.immersiveActive === true) activateImmersiveHost()
          syncRetractedSidebarState()
        }
        refreshActivityState()
      } else if (
        stageMessage.configId !== configIdCounter &&
        isStageReady &&
        !isDisposed &&
        !isPreviewSuspended &&
        (isReloadPending || !isScenePresented)
      ) {
        // 迟到的 presented 带着旧 configId：宿主已经发过更新的配置，直接丢弃会让 isReloadPending 永远保持 true、遮罩永远不撤。清掉缓存强制重发当前配置，让舞台按最新 configId 重新回执。
        window.HomeOSLog?.warn?.(new Error('3D 舞台呈现回执的配置序号与当前配置不一致，正在重新下发配置'), {
          phase: 'interaction3d-presented-resync',
          expectedConfigId: configIdCounter,
          receivedConfigId: stageMessage.configId,
          loadSequence: reloadGeneration,
        })
        lastConfigJson = ''
        lastSentConfigPayload = null
        sendConfigUpdate()
      }
    }
    stageMessage.type === 'error' &&
      failSceneLoad(
        stageMessage.message,
        typeof stageMessage.code === 'string' && stageMessage.code.startsWith('3D-') ? stageMessage.code : '3D-D01',
      )
    const isRangeEditorAvailable =
      isAuthorized &&
      isScenePresented &&
      (isEditing || runtimeContext.editable) &&
      normalizeInteraction3dLightingMode(componentProperties.lightingMode, componentProperties.lightingModeVersion) ===
        'region'
    if (stageMessage.type === 'range-editor-state' && isRangeEditorAvailable) {
      const pendingRangeRequestEntry = pendingRangeRequestsByRequestId.get(stageMessage.requestId)
      if (stageMessage.requestId && !pendingRangeRequestEntry) return
      pendingRangeRequestEntry &&
        (clearTimeout(pendingRangeRequestEntry.timeout),
        pendingRangeRequestsByRequestId.delete(stageMessage.requestId),
        stageMessage.active === pendingRangeRequestEntry.open && !stageMessage.error
          ? pendingRangeRequestEntry.resolve(
              stageMessage.sharedLightRanges &&
                typeof stageMessage.sharedLightRanges === 'object' &&
                !Array.isArray(stageMessage.sharedLightRanges)
                ? structuredClone(stageMessage.sharedLightRanges)
                : (pendingRangeRequestEntry.sharedBase ?? null),
            )
          : pendingRangeRequestEntry.reject(new Error(stageMessage.error || '照射范围编辑未能打开。')))
      setRangeEditingState(stageMessage.active === true && !stageMessage.error, stageMessage.error || '')
    }
    if (
      (stageMessage.type === 'range-overrides' &&
        isRangeEditorAvailable &&
        stageMessage.overrides &&
        typeof stageMessage.overrides == 'object' &&
        !Array.isArray(stageMessage.overrides) &&
        (stageMessage.shared !== true &&
          (componentProperties.lightRegionOverrides = structuredClone(stageMessage.overrides)),
        notifyEditSubscribers({
          action: 'light-region-overrides',
          overrides: structuredClone(stageMessage.overrides),
          ...(Array.isArray(stageMessage.keys) && stageMessage.keys.length
            ? { keys: stageMessage.keys.map(String) }
            : {}),
        })),
      stageMessage.type === 'edit' && stageMessage.action === 'camera' && runtimeContext.editable && isViewEditing)
    ) {
      const pendingEditEntry = pendingEditsByRequestId.get(stageMessage.requestId)
      pendingEditEntry &&
        ((activeCamera = stageMessage.camera),
        clearTimeout(pendingEditEntry.timeout),
        pendingEditsByRequestId.delete(stageMessage.requestId),
        pendingEditEntry.resolve(stageMessage.camera))
    }
    if (stageMessage.type === 'edit' && isEditing && isAuthorized && isScenePresented) {
      if (
        (stageMessage.action === 'focus-exited' && disposeFocusDevicePopup(), stageMessage.action === 'focus-camera')
      ) {
        const respondedEditEntry = pendingEditsByRequestId.get(stageMessage.requestId)
        if (!respondedEditEntry) return
        respondedEditEntry &&
          (clearTimeout(respondedEditEntry.timeout),
          pendingEditsByRequestId.delete(stageMessage.requestId),
          stageMessage.error
            ? respondedEditEntry.reject(new Error(stageMessage.error))
            : (['edit-light-camera', 'preview-light-camera'].includes(respondedEditEntry.command) &&
                openFocusDevicePopup(respondedEditEntry.id),
              ['save-light-camera', 'cancel-light-camera', 'edit-follow-camera'].includes(respondedEditEntry.command) &&
                disposeFocusDevicePopup(),
              respondedEditEntry.resolve(stageMessage)))
      }
      notifyEditSubscribers(stageMessage)
    }
    if (
      stageMessage.type === 'edit' &&
      stageMessage.action === 'navigation-position' &&
      !isEditing &&
      runtimeContext.editable &&
      isAuthorized &&
      isScenePresented
    ) {
      notifyEditSubscribers(stageMessage)
    }
    if (stageMessage.type === 'vacuum-trace-status' && runtimeContext.editable && isAuthorized && isScenePresented) {
      notifyEditSubscribers(stageMessage)
    }
    if (stageMessage.type === 'control' && isAuthorized && isScenePresented && !isEditing && !runtimeContext.editable) {
      const controlEntityId = stageMessage.command?.entityId,
        stageControlCommand = stageMessage.command || {},
        isBoundDoorOpener =
          stageControlCommand.deviceKind === 'door-opener'
            ? (componentProperties.environment?.doorOpeners || []).some(
                (doorOpenerEntry: any) =>
                  doorOpenerEntry.entityId === controlEntityId &&
                  doorOpenerEntry.id === stageControlCommand.bindingId &&
                  doorOpenerEntry.floorId === stageControlCommand.bindingFloorId &&
                  doorOpenerEntry.modelId === stageControlCommand.bindingModelId,
              )
            : true
      if (
        typeof controlEntityId != 'string' ||
        !controlEntityId.trim() ||
        !isBoundDoorOpener ||
        ![
          ...(componentProperties.security?.locks || []),
          ...collectDeviceExtraEntities(),
          ...collectEnvironmentExtraEntities(),
          ...collectFreshAirAuxEntityIds().map((auxEntityId) => ({ entityId: auxEntityId })),
          ...(componentProperties.lights || []),
          ...(componentProperties.environment?.airConditioners || []),
          ...(componentProperties.environment?.heatingBoilers || []),
          ...(componentProperties.environment?.airers || []),
          ...(componentProperties.environment?.fans || []),
          ...(componentProperties.environment?.airPurifiers || []),
          ...(componentProperties.environment?.exhaustFans || []),
          ...(componentProperties.environment?.waterHeaters || []),
          ...(componentProperties.environment?.curtains || []),
          ...(componentProperties.environment?.windowOpeners || []),
          ...(componentProperties.environment?.doorOpeners || []),
          ...(componentProperties.environment?.windowOpeners || []).map((openerConfigEntry: any) => ({
            entityId: openerConfigEntry.doorEntityId,
          })),
          ...(componentProperties.devices?.computers || []).map((computerConfigEntry: any) => ({
            entityId: computerConfigEntry.powerEntityId,
          })),
          ...(componentProperties.devices?.switchConsoles || []).map((consoleConfigEntry: any) => ({
            entityId: consoleConfigEntry.mainEntityId,
          })),
          ...(componentProperties.devices?.playstations || []).map((consoleConfigEntry: any) => ({
            entityId: consoleConfigEntry.mainEntityId,
          })),
          ...(componentProperties.devices?.speakers || []),
          ...mediaDeviceBindings(componentProperties.devices),
          ...mediaDeviceBindings(componentProperties.devices).map((mediaConfigEntry) => ({
            entityId:
              (typeof mediaConfigEntry.powerEntityId === 'string' && mediaConfigEntry.powerEntityId) ||
              mediaConfigEntry.entityId,
          })),
        ].some((controlDeviceEntry) => controlDeviceEntry.entityId === controlEntityId)
      ) {
        postToStageFrame({
          type: 'control-result',
          requestId: stageMessage.requestId,
          error: '此实体未绑定到当前 3D 控件，请检查设备配置。',
        })
        return
      }
      const reloadGenerationSnapshot = reloadGeneration,
        postFrameMessage = (framePayload: any) => {
          reloadGenerationSnapshot === reloadGeneration &&
            isScenePresented &&
            isAuthorized &&
            postToStageFrame(framePayload)
        },
        expectedHaSource =
          stageControlCommand.expectedHaSource ?? stageControlCommand.expected_ha_source ?? currentHaSource ?? '',
        controlAbortController = new AbortController()
      if (
        typeof expectedHaSource === 'string' &&
        expectedHaSource &&
        currentHaSource &&
        expectedHaSource !== currentHaSource
      ) {
        postFrameMessage({
          type: 'control-result',
          requestId: stageMessage.requestId,
          error: HA_SOURCE_SWITCHED_MESSAGE,
        })
        return
      }
      activeRequestsSet.add(controlAbortController)
      const controlTimeoutId = setTimeout(
        () => controlAbortController.abort(),
        interaction3dControlTimeout(stageMessage.command),
      )
      try {
        stageMessage.command?.domain === 'cover' &&
          postFrameMessage({
            type: 'control-dispatched',
            requestId: stageMessage.requestId,
          })
        const controlResponse = await fetch(INTERACTION3D_API_BASE + '/control', {
            method: 'POST',
            credentials: 'same-origin',
            headers: {
              'content-type': 'application/json',
            },
            body: JSON.stringify({
              ...stageMessage.command,
              ...(expectedHaSource ? { expectedHaSource } : {}),
              ...(stageMessage.command?.fanSpeedSelect === true ||
              ['lock', 'climate', 'cover', 'fan', 'water_heater'].includes(stageMessage.command?.domain) ||
              [
                'climate-extra',
                'airer-extra',
                'speaker',
                ...MEDIA_DEVICE_KINDS,
                'fan-extra',
                'purifier-extra',
                'water-heater-extra',
                'device-extra',
                // 排气扇（主实体 + 附加卡）：后端按 exhaustFans 集合查绑定，少了 projectId 会直接 422「缺少仪表盘或控件信息」。
                'exhaust-fan',
                'exhaust-fan-extra',
                // 壁挂炉（主实体 + 附加卡）：后端按 heatingBoilers 集合查绑定。
                'heating-boiler',
                'heating-boiler-extra',
                // 开窗器 / 开门器：后端按 windowOpeners / doorOpeners 集合查绑定。
                'window-opener',
                'window-opener-extra',
                'door-opener',
                // 电脑电源与游戏机主实体：后端 branch 需要 projectId 才能读控件绑定。
                'computer',
                'game-console',
              ].includes(stageMessage.command?.deviceKind)
                ? {
                    projectId: hostProjectId,
                    componentId: componentDescriptor.id,
                  }
                : {}),
            }),
            signal: controlAbortController.signal,
          }),
          controlResult = await controlResponse.json().catch(() => ({}))
        if (!controlResponse.ok) {
          const controlErrorDetail = controlResult.detail
          throw Object.assign(
            new Error(
              typeof controlErrorDetail == 'string'
                ? controlErrorDetail
                : controlErrorDetail?.message || '设备操作失败。',
            ),
            typeof controlErrorDetail == 'object' && controlErrorDetail
              ? { code: controlErrorDetail.code, detail: controlErrorDetail }
              : {},
          )
        }
        postFrameMessage({
          type: 'control-result',
          requestId: stageMessage.requestId,
          ...(controlResult.result === undefined ? {} : { result: controlResult.result }),
          ...(controlResult.momentarySwitchId ? { momentarySwitchId: controlResult.momentarySwitchId } : {}),
        })
      } catch (controlError: any) {
        const abortReason = controlAbortController.signal.reason,
          // 只有「组件已销毁 / 舞台主动收尾」才该静默：此时没有界面可以提示。
          isSilentAbort = controlError.name === 'AbortError' && (isDisposed || abortReason === 'lifecycle')
        /** `stale` = 连接代次已变（舞台重载、场景失败、授权丢失），在途控制被中断。 */
        if (!isSilentAbort) {
          const isAbort = controlError.name === 'AbortError'
          let errorMessage = !isAbort
            ? controlError.message
            : abortReason === 'stale' || abortReason === 'scene-failed' || abortReason === 'source-changed'
              ? abortReason === 'scene-failed'
                ? '户型画面已关闭，请重新打开后再操作。'
                : abortReason === 'source-changed'
                  ? HA_SOURCE_SWITCHED_MESSAGE
                  : controlErrorText({ controlsAvailable: isAuthorized && isScenePresented })
              : '请求超时，请检查设备状态。'
          if (controlError.code === 'HA_SOURCE_CHANGED') errorMessage = HA_SOURCE_SWITCHED_MESSAGE
          if (
            controlError.code === 'INTERACTION3D_BINDING_NOT_FOUND' &&
            typeof runtimeContext.getSavedComponent === 'function'
          ) {
            const savedComponent = runtimeContext.getSavedComponent(componentDescriptor.id),
              deviceLabel = controlError.detail?.deviceLabel
            if (
              deviceLabel &&
              (savedComponent?.type !== 'interaction3d' ||
                !hasControlBinding(savedComponent.properties, stageControlCommand))
            )
              errorMessage = `此${deviceLabel}配置尚未保存，请先保存仪表盘后再操作。`
          }
          postFrameMessage({
            type: 'control-result',
            requestId: stageMessage.requestId,
            error: errorMessage,
            // `stale` / `scene-failed` / `source-changed` 不是超时：别让舞台误判成设备没响应
            timedOut:
              isAbort && abortReason !== 'stale' && abortReason !== 'scene-failed' && abortReason !== 'source-changed',
          })
        }
      } finally {
        clearTimeout(controlTimeoutId)
        activeRequestsSet.delete(controlAbortController)
      }
    }
  }
  /** weather-ground 每帧都可能发，单独拦截：handleStageMessage 分支链已到复杂度上限 */
  function onStageMessage(messageEvent: any) {
    const stageMessage = messageEvent?.data
    if (stageMessage?.channel !== 'hb-i3d-v1' || stageMessage.type !== 'weather-ground')
      return handleStageMessage(messageEvent)
    // 与 handleStageMessage 同一套来源校验，不能只凭 channel 信任
    if (
      isDisposed ||
      messageEvent.origin !== location.origin ||
      messageEvent.source !== stageFrameElement.contentWindow
    )
      return
    const nextGroundQuad = normalizeGroundQuad(stageMessage.quad)
    if (!nextGroundQuad) return
    weatherGroundQuad = nextGroundQuad
    weatherEffects?.setGround?.(nextGroundQuad)
  }
  window.addEventListener('message', onStageMessage)
  window.addEventListener('pointerdown', handleDocumentClickAway)
  window.addEventListener('keydown', handleDocumentKeyDown)
  const listenerTarget = typeof document.addEventListener === 'function' ? document : window
  listenerTarget.addEventListener('hb-i3d-preview-scope', syncPreviewSuspension)
  const activityEventNames = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'wheel', 'keydown', 'keyup'],
    activityListenerOptions = {
      capture: true,
      passive: true,
    }
  for (const activityEventName of activityEventNames)
    listenerTarget.addEventListener(activityEventName, handleActivityInput, activityListenerOptions)
  listenerTarget.addEventListener('hb-screensaver-reveal', handleScreensaverReveal)
  listenerTarget.addEventListener('hb-screensaver-change', handleScreensaverChange)
  listenerTarget.addEventListener('visibilitychange', handleVisibilityChange)
  listenerTarget.addEventListener('transitionend', handleVisibilityChange, true)
  listenerTarget.addEventListener('animationend', handleVisibilityChange, true)
  window.addEventListener('pagehide', handlePageHide)
  window.addEventListener('pageshow', handlePageShow)
  // Page Lifecycle：`freeze` / `resume` 不在 lib.dom 的 DocumentEventMap 里，走 EventTarget 的字符串重载注册。
  ;(listenerTarget as EventTarget).addEventListener('freeze', handlePageFreeze)
  ;(listenerTarget as EventTarget).addEventListener('resume', handlePageResume)
  window.addEventListener('blur', releaseHeldInput)
  const intersectionObserver =
    typeof IntersectionObserver > 'u'
      ? null
      : new IntersectionObserver(
          (observerEntries) => {
            for (const observerEntry of observerEntries)
              observerEntry.target === hostElement &&
                (isStageIntersecting = observerEntry.isIntersecting && observerEntry.intersectionRatio > 0)
            refreshActivityState()
          },
          {
            threshold: [0, 0.001],
          },
        )
  intersectionObserver?.observe(hostElement)
  let observedAncestorList: any = []
  function observeVisibilityAncestors() {
    if (isDisposed) return
    const ancestorChain: any[] = []
    for (let ancestorNode: HTMLElement | null = hostElement; ancestorNode; ancestorNode = ancestorNode.parentElement)
      ancestorChain.push(ancestorNode)
    if (
      !(
        ancestorChain.length === observedAncestorList.length &&
        ancestorChain.every((ancestor, ancestorIndex) => ancestor === observedAncestorList[ancestorIndex])
      )
    ) {
      observedAncestorList = ancestorChain
      mutationObserver?.disconnect()
      for (const observedAncestor of ancestorChain)
        mutationObserver?.observe(observedAncestor, {
          attributes: true,
          childList: true,
          // `data-screensaver-idle` 必须在内：屏保只改这个属性，漏掉它舞台在屏保期间继续全速渲染
          attributeFilter: ['hidden', 'inert', 'aria-hidden', 'style', 'class', 'data-screensaver-idle'],
        })
    }
  }
  const mutationObserver =
    typeof MutationObserver > 'u'
      ? null
      : new MutationObserver(() => {
          observeVisibilityAncestors()
          updatePresentationLayout()
        })
  observeVisibilityAncestors()
  let lastLayoutJson = '',
    presentationLayout: any = null

  function updatePresentationLayout(forceUpdate: unknown = false) {
    refreshActivityState()
    const hostBounds = hostElement.getBoundingClientRect()
    if (!hostBounds.width || !hostElement.clientWidth) return
    const scaleX = hostElement.clientWidth / hostBounds.width,
      scaleY =
        hostElement.clientHeight > 0 && hostBounds.height > 0 ? hostElement.clientHeight / hostBounds.height : scaleX
    stageFrameElement.style.width = hostBounds.width + 'px'
    stageFrameElement.style.height = hostBounds.height + 'px'
    stageFrameElement.style.transform =
      scaleX === scaleY ? 'scale(' + scaleX + ')' : 'scale(' + scaleX + ',' + scaleY + ')'
    const layoutSource =
        componentProperties.layoutMode === 'fill' ? runtimeContext.document?.canvas : componentDescriptor.position,
      layoutScale =
        componentProperties.layoutMode === 'fill'
          ? 1
          : Math.max(0.01, Math.min(5, Number(componentDescriptor.style?.scale) || 1)),
      layoutWidth = Number(layoutSource?.width) * layoutScale,
      layoutHeight = Number(layoutSource?.height) * layoutScale,
      resizeContentScale = Number(runtimeContext.document?.canvas?.resizeContentScale),
      safeContentScale = Number.isFinite(resizeContentScale) && resizeContentScale > 0 ? resizeContentScale : 1,
      layoutPayload = {
        type: 'presentation-layout',
        width:
          (Number.isFinite(layoutWidth) && layoutWidth > 0 ? layoutWidth : hostElement.clientWidth || 1) /
          safeContentScale,
        height:
          (Number.isFinite(layoutHeight) && layoutHeight > 0 ? layoutHeight : hostElement.clientHeight || 1) /
          safeContentScale,
      }
    presentationLayout = layoutPayload
    popupLayoutPreview?.resize()
    focusDevicePopup?.resize()
    vacuumPopup?.updateLayout?.()
    cameraPreview?.updateLayout?.()
    const layoutJson = JSON.stringify(layoutPayload)
    ;(forceUpdate === true || layoutJson !== lastLayoutJson) &&
      ((lastLayoutJson = layoutJson), postToStageFrame(layoutPayload))
  }
  // 预热宿主刻意是 inert / 透明的（不可交互、不可见），isHostActuallyVisible 必然为 false；不放行的话预热永远不赋 src，用户切到该页时只能冷启动。
  const stageFrameMountGate = createStageFrameLazyMountGate({
    hostElement,
    isHostVisible: () => isHostActuallyVisible() || (isAuthorized && canPrewarmStage() && !document.hidden),
  })
  const hostResizeObserver = new ResizeObserver(updatePresentationLayout)
  hostResizeObserver.observe(hostElement)
  window.addEventListener('resize', updatePresentationLayout)
  syncPreviewSuspension()
  reloadStageFrame()
  const initialLayoutFrameId = requestAnimationFrame(updatePresentationLayout),
    runtimeHandle = () => {
      if (!isDisposed) {
        closePopupLayoutPreview()
        hasPresentedStage = false
        clearImmersiveHost(false)
        refreshActivityState(true)
        setFocusActive(false)
        closeCameraPreview()
        closeVacuumPopup()
        window.removeEventListener('hb-state-retry', handleStateRetry)
        lightStream?.dispose()
        coverMemoryClient.dispose()
        securityAlarmOverlay?.dispose()
        securityAlarmOverlay = null
        weatherPreview.dispose()
        weatherEffects?.dispose()
        weatherEffects = null
        weatherGroundQuad = null
        editSubscribersSet.clear()
        isRangeEditing = false
        hostElement.classList.remove('is-range-editing')
        isNavigationEditing = false
        hostElement.classList.remove('is-navigation-editing')
        isDisposed = true
        const runtimeDisposables = new DisposeRegistry('interaction3d-runtime')
        runtimeDisposables.register('stopLoadTimeout', () => stopLoadTimeout())
        runtimeDisposables.register('stageFrameRetryTimeout', () => {
          stageFrameRetryTimeoutId != null && clearTimeout(stageFrameRetryTimeoutId)
        })
        runtimeDisposables.register('initialLayoutFrame', () => cancelAnimationFrame(initialLayoutFrameId))
        runtimeDisposables.register('hostResizeObserver', () => hostResizeObserver.disconnect())
        runtimeDisposables.register('intersectionObserver', () => intersectionObserver?.disconnect())
        runtimeDisposables.register('mutationObserver', () => mutationObserver?.disconnect())
        runtimeDisposables.register('rejectPendingEdits', () => rejectPendingEdits('户型画面已关闭，请重新调整。'))
        runtimeDisposables.register('rejectPendingRangeRequests', () =>
          rejectPendingRangeRequests('户型画面已关闭，请重新调整照射范围。'),
        )
        runtimeDisposables.register('resizeListener', () =>
          window.removeEventListener('resize', updatePresentationLayout),
        )
        runtimeDisposables.register('messageListener', () => window.removeEventListener('message', onStageMessage))
        runtimeDisposables.register('pointerdownListener', () =>
          window.removeEventListener('pointerdown', handleDocumentClickAway),
        )
        runtimeDisposables.register('keydownListener', () =>
          window.removeEventListener('keydown', handleDocumentKeyDown),
        )
        runtimeDisposables.register('activityListeners', () => {
          for (const removedEventName of activityEventNames)
            listenerTarget.removeEventListener(removedEventName, handleActivityInput, activityListenerOptions)
        })
        runtimeDisposables.register('screensaverRevealListener', () =>
          listenerTarget.removeEventListener('hb-screensaver-reveal', handleScreensaverReveal),
        )
        runtimeDisposables.register('screensaverChangeListener', () =>
          listenerTarget.removeEventListener('hb-screensaver-change', handleScreensaverChange),
        )
        runtimeDisposables.register('visibilityListener', () =>
          listenerTarget.removeEventListener('visibilitychange', handleVisibilityChange),
        )
        runtimeDisposables.register('previewScopeListener', () =>
          listenerTarget.removeEventListener('hb-i3d-preview-scope', syncPreviewSuspension),
        )
        runtimeDisposables.register('transitionEndListener', () =>
          listenerTarget.removeEventListener('transitionend', handleVisibilityChange, true),
        )
        runtimeDisposables.register('animationEndListener', () =>
          listenerTarget.removeEventListener('animationend', handleVisibilityChange, true),
        )
        runtimeDisposables.register('pageHideListener', () => window.removeEventListener('pagehide', handlePageHide))
        runtimeDisposables.register('pageShowListener', () => window.removeEventListener('pageshow', handlePageShow))
        runtimeDisposables.register('freezeListener', () =>
          (listenerTarget as EventTarget).removeEventListener('freeze', handlePageFreeze),
        )
        runtimeDisposables.register('resumeListener', () =>
          (listenerTarget as EventTarget).removeEventListener('resume', handlePageResume),
        )
        runtimeDisposables.register('stageFrameMountGate', () => stageFrameMountGate?.dispose())
        runtimeDisposables.register('graphicsRecovery', () => graphicsRecovery.dispose())
        runtimeDisposables.register('blurListener', () => window.removeEventListener('blur', releaseHeldInput))
        runtimeDisposables.register('activeRequests', () =>
          activeRequestsSet.forEach((abortedRequest) => abortedRequest.abort('lifecycle')),
        )
        runtimeDisposables.register('stageFrameElement', () => {
          stageFrameElement.hidden = true
          stageFrameElement.style.pointerEvents = 'none'
          hostElement.replaceChildren(stageFrameElement)
          void disposeStageFrameElement(stageFrameElement).finally(() => stageFrameElement.remove())
        })
        runtimeDisposables.dispose()
      }
    }
  return (
    (runtimeHandle.update = (
      nextProperties: any,
      nextSelectedId = selectedId,
      nextEditing: any = null,
      nextDescriptor = componentDescriptor,
      nextEntityMetadata: any = undefined,
      nextEntityTranslations: any = undefined,
      nextEntityTranslationSource: any = undefined,
      nextDeviceMetadata: any = undefined,
    ) => {
      if (isDisposed) return
      nextDeviceMetadata !== undefined && (runtimeContext.deviceMetadata = nextDeviceMetadata)
      const previousEntityMetadata = runtimeContext.entityMetadata,
        catalogMetadataChanged =
          nextEntityTranslations !== undefined &&
          (runtimeContext.entityTranslations !== nextEntityTranslations ||
            runtimeContext.entityTranslationSource !== nextEntityTranslationSource ||
            (nextEntityMetadata !== undefined && runtimeContext.entityMetadata !== nextEntityMetadata))
      if (nextEntityTranslations !== undefined) {
        runtimeContext.entityTranslations = nextEntityTranslations
        runtimeContext.entityTranslationSource = nextEntityTranslationSource
      }
      if (nextEntityMetadata !== undefined) {
        runtimeContext.entityMetadata = nextEntityMetadata
        previousEntityMetadata !== nextEntityMetadata && (lastNumberFormatsJson = '')
      }
      if (nextDeviceMetadata !== undefined || catalogMetadataChanged) {
        lastNumberFormatsJson = ''
        focusDevicePopup?.refreshExtras?.()
      }
      componentDescriptor = nextDescriptor
      isEditing && nextEditing && nextEditing.module === 'security'
        ? ((editingModuleKind = 'security'),
          // 烟雾/水浸/天然气各自为 securityKind，不能收敛成 alarm
          (editingSecurityKind = ['camera', 'presence', 'lock', 'window', 'moisture', 'smoke', 'gas'].includes(
            nextEditing.securityKind,
          )
            ? nextEditing.securityKind
            : ''),
          (editingVacuumId = ''))
        : isEditing &&
          nextEditing &&
          [
            'light',
            'climate',
            'bath-heater',
            'heating-boiler',
            'fan',
            'exhaust-fan',
            'purifier',
            'water-heater',
            'airer',
            'cover',
            'window-opener',
            'door-opener',
            'nas',
            ...MEDIA_DEVICE_KINDS,
            'speaker',
            'vacuum',
            'vacuum-shortcut',
            'temperature-humidity',
            ...GENERIC_DEVICE_KINDS,
          ].includes(nextEditing.module) &&
          ((editingModuleKind = nextEditing.module),
          (editingSecurityKind = ''),
          (editingVacuumId = editingModuleKind === 'vacuum-shortcut' ? String(nextEditing.vacuumId || '') : ''))
      isEditing && nextEditing && (showAllLabels = nextEditing.showAllLabels === true)
      // 弹窗位置调整期间，配置面板的每次刷新都会带着当前设备 id 调 update：
      // 目标设备没换就保持拖拽态（否则拖完一次就被收掉），换设备 / 换楼层才结束调整。
      const popupEditingTargetMatches =
        isPopupEditing &&
        !!popupEditingTargetId &&
        nextProperties.floorSelection === componentProperties.floorSelection &&
        (nextSelectedId === popupEditingTargetId ||
          String(nextSelectedId || '').replace(/^(camera|vacuum):/, '') ===
            String(popupEditingTargetId).replace(/^(camera|vacuum):/, ''))
      if (nextSelectedId !== selectedId || nextProperties.floorSelection !== componentProperties.floorSelection) {
        if (popupEditingTargetMatches) selectedId = nextSelectedId
        else closePopupLayoutPreview()
      }
      const previousSceneId = componentProperties.sceneId,
        previousCameraJson = JSON.stringify(componentProperties.camera),
        previousLightingMode = normalizeInteraction3dLightingMode(
          componentProperties.lightingMode,
          componentProperties.lightingModeVersion,
        ),
        previousCameraPreviewJson = JSON.stringify(
          (componentProperties.security?.cameras || []).find(
            (previewCameraCandidate: any) => 'camera:' + previewCameraCandidate.id === openCameraPreviewId,
          ),
        ),
        previousVacuumPopupJson = JSON.stringify(
          (componentProperties.devices?.vacuums || []).find(
            (previewVacuumCandidate: any) => 'vacuum:' + previewVacuumCandidate.id === openVacuumPopupId,
          ),
        ),
        previousFloorSelection = componentProperties.floorSelection
      // 只做浅拷贝承接顶层的可变写入（如 lightRegionOverrides 重赋值），避免每次状态刷新都整树 structuredClone。
      componentProperties = { ...(nextProperties || {}) }
      selectedId = nextSelectedId
      configureStateSubscriptions()
      syncBackgroundHidden()
      cameraPreview?.updateLayout?.()
      vacuumPopup?.updateLayout?.()
      focusDevicePopup?.refreshExtras?.()
      cameraPreview &&
        (previousFloorSelection !== componentProperties.floorSelection ||
          previousCameraPreviewJson !==
            JSON.stringify(
              (componentProperties.security?.cameras || []).find(
                (refreshedCameraCandidate: any) => 'camera:' + refreshedCameraCandidate.id === openCameraPreviewId,
              ),
            )) &&
        dismissFocus(true)
      vacuumPopup &&
        (previousFloorSelection !== componentProperties.floorSelection ||
          previousVacuumPopupJson !==
            JSON.stringify(
              (componentProperties.devices?.vacuums || []).find(
                (refreshedVacuumCandidate: any) => 'vacuum:' + refreshedVacuumCandidate.id === openVacuumPopupId,
              ),
            )) &&
        dismissFocus(true)
      isViewEditing &&
        (previousSceneId !== componentProperties.sceneId ||
          previousLightingMode !==
            normalizeInteraction3dLightingMode(
              componentProperties.lightingMode,
              componentProperties.lightingModeVersion,
            ) ||
          previousCameraJson !== JSON.stringify(componentProperties.camera)) &&
        ((isViewEditing = false),
        (activeCamera =
          componentProperties.floorCameras?.[componentProperties.floorSelection] ||
          componentProperties.camera ||
          defaultCamera),
        hostElement.classList.remove('is-view-editing'),
        (stageFrameElement.style.pointerEvents = 'none'))
      isNavigationEditing && previousSceneId !== componentProperties.sceneId && setNavigationEditingState(false)
      previousSceneId !== componentProperties.sceneId ||
      previousLightingMode !==
        normalizeInteraction3dLightingMode(componentProperties.lightingMode, componentProperties.lightingModeVersion)
        ? reloadStageFrame(previousSceneId !== componentProperties.sceneId ? 'load-scene-change' : 'load-mode-change')
        : sendConfigUpdate()
      // 天气绑定变了立刻重建/更新特效层，不等下一次 HA 状态推送或可见性变化
      syncWeatherEffects()
    }),
    (runtimeHandle.previewLockMotion = (lockEntityId: any, shouldOpen = true) =>
      isDisposed || !isEditing || editingModuleKind !== 'security' || editingSecurityKind !== 'lock' || !lockEntityId
        ? false
        : (postToStageFrame({
            type: 'editor-command',
            command: 'preview-lock-motion',
            id: lockEntityId,
            value: shouldOpen === false ? 'closed' : 'open',
          }),
          true)),
    (runtimeHandle.previewWindowMotion = (windowEntityId: any, shouldOpen = true) =>
      isDisposed ||
      !isEditing ||
      editingModuleKind !== 'security' ||
      !['window', 'window-opener'].includes(editingSecurityKind) ||
      !windowEntityId
        ? false
        : (postToStageFrame({
            type: 'editor-command',
            command: 'preview-window-motion',
            id: windowEntityId,
            value: shouldOpen === false ? 'closed' : 'open',
          }),
          true)),
    (runtimeHandle.setPageVisible = (isVisible: any) => {
      isDisposed ||
        isPageHidden === !isVisible ||
        ((isPageHidden = !isVisible),
        (hostElement.inert = isPageHidden || !isAuthorized),
        isPageHidden && (clearImmersiveHost(true), closePopupLayoutPreview(), dismissFocus(true)),
        refreshActivityState(true),
        isPageHidden || (updatePresentationLayout(), lightStream || publishStates()))
    }),
    /** 关闭配置窗口收尾：不销毁运行时，只撤销本次编辑留下的临时状态（隐藏页面、关编辑器、拒请求、松开输入、重置取景） */
    (runtimeHandle.resetPreviewSession = () => {
      runtimeHandle.setPageVisible(false)
      runtimeHandle.closeRangeEditor()
      rejectPendingEdits('配置窗口已关闭。')
      rejectPendingRangeRequests('配置窗口已关闭。')
      activeRequestsSet.forEach((activeRequest) => activeRequest.abort())
      releaseHeldInput()
      closePopupLayoutPreview()
      isPopupEditing = false
      hostElement.classList.remove('is-popup-editing')
      isViewEditing = false
      hostElement.classList.remove('is-view-editing')
      lastConfigJson = ''
      lastSentConfigPayload = null
      pendingResetPreviewSession = true
    }),
    /** 借用的宿主元素：配置预览会把 `header` / 面板骨架临时挂到这里。编辑器页挂载的是 `<dialog open>`，正好能就地切成配置弹窗（`is-borrowed-editor`）。 */
    Object.defineProperty(runtimeHandle, 'editorPreviewHost', {
      get: () => hostElement,
    }),
    /** 能否把当前运行时借给配置预览（`canBorrowEditorPreview`）。只有「同一个组件、画面已就绪、页面没被隐藏」才允许；调用方还要自己确认户型自上次同步后没变（服务端 204）。 */
    (runtimeHandle.canBorrowEditorPreview = (previewComponent: any, panelDocument: any) =>
      !isDisposed &&
      isScenePresented &&
      isAuthorized &&
      !isPageHidden &&
      !!previewComponent &&
      previewComponent.id === componentDescriptor?.id &&
      (!panelDocument?.projectId ||
        !runtimeContext?.document?.projectId ||
        panelDocument.projectId === runtimeContext.document.projectId)),
    /** 借用会话结束时重算一次画面布局（上游 `editorView.resize`）。 */
    (runtimeHandle.resize = () => updatePresentationLayout(true)),
    /** 借用编辑器（`beginEditorPreview`）：把当前运行时临时切到"配置预览"会话。 */
    (runtimeHandle.beginEditorPreview = (previewOptions: any = {}, viewportElement: any, _onCancel?: any) => {
      if (isDisposed) throw new Error('3D 运行时已销毁。')
      // 借用前再核一次「同一组件、同一仪表盘、画面就绪」—— 池里挑中之后到真正挂载之间，编辑器可能已经切走组件或重载户型。
      if (
        !runtimeHandle.canBorrowEditorPreview(
          previewOptions.component || componentDescriptor,
          previewOptions.context?.document,
        )
      )
        throw new Error('编辑器画面已变化，请重新打开配置。')
      // 借用前先收掉编辑器画布上开着的弹窗预览 / 弹窗拖拽态，避免叠在配置预览弹窗上。
      closePopupLayoutPreview()
      const savedSession = {
          component: componentDescriptor,
          properties: componentProperties,
          isEditing,
          editingModuleKind,
          editingSecurityKind,
          editingVacuumId,
          showAllLabels,
          isRangeEditorOnly,
          selectedId,
          onEdit,
          onReady,
          onStatesUpdate,
          onPresented,
          onLoadError,
          onFocusChange,
        },
        previewComponent = previewOptions.component || componentDescriptor,
        savedPointerEvents = hostElement.style.pointerEvents
      let isSessionClosed = false
      viewportElement?.setAttribute?.('data-i3d-preview-scope', '')
      // 编辑器里非编辑态会禁用 iframe 指针事件；借来当配置预览时要能点。
      hostElement.style.pointerEvents = ''
      componentDescriptor = previewComponent
      componentProperties = structuredClone(previewComponent.properties || {})
      selectedId = previewOptions.selectedId || ''
      isEditing = true
      editingModuleKind = previewOptions.editingModule || 'light'
      editingSecurityKind = previewOptions.editingSecurityKind || ''
      editingVacuumId = previewOptions.editingVacuumId || ''
      showAllLabels = previewOptions.showAllLabels === true
      isRangeEditorOnly = previewOptions.rangeEditorOnly === true
      onEdit = previewOptions.onEdit || (() => {})
      onReady = previewOptions.onReady || (() => {})
      onStatesUpdate = previewOptions.onStates || null
      onPresented = previewOptions.onPresented || (() => {})
      onLoadError = previewOptions.onLoadError || (() => {})
      onFocusChange = previewOptions.onFocusChange || (() => {})
      configureStateSubscriptions()
      // 借画面预览会换一套组件属性，天气实体可能完全没绑 / 绑的是别的实体；必须重新同步
      syncWeatherEffects()
      syncBackgroundHidden()
      lastConfigJson = ''
      lastSentConfigPayload = null
      pendingResetPreviewSession = true
      sendConfigUpdate()
      return () => {
        if (isSessionClosed) return
        isSessionClosed = true
        componentDescriptor = savedSession.component
        componentProperties = savedSession.properties
        isEditing = savedSession.isEditing
        editingModuleKind = savedSession.editingModuleKind
        editingSecurityKind = savedSession.editingSecurityKind
        editingVacuumId = savedSession.editingVacuumId
        showAllLabels = savedSession.showAllLabels
        isRangeEditorOnly = savedSession.isRangeEditorOnly
        selectedId = savedSession.selectedId
        onEdit = savedSession.onEdit
        onReady = savedSession.onReady
        onStatesUpdate = savedSession.onStatesUpdate
        onPresented = savedSession.onPresented
        onLoadError = savedSession.onLoadError
        onFocusChange = savedSession.onFocusChange
        isPopupEditing = false
        hostElement.classList.remove('is-popup-editing')
        hostElement.style.pointerEvents = savedPointerEvents
        viewportElement?.removeAttribute?.('data-i3d-preview-scope')
        configureStateSubscriptions()
        // 归还画面：天气层要跟着恢复成宿主自己的绑定（对应上面开场的同步）。
        syncWeatherEffects()
        syncBackgroundHidden()
        lastConfigJson = ''
        lastSentConfigPayload = null
        pendingResetPreviewSession = true
        sendConfigUpdate()
      }
    }),
    (runtimeHandle.closePopupLayoutPreview = closePopupLayoutPreview),
    (runtimeHandle.closeWeatherPreview = weatherPreview.close),
    /** 舞台**当前实际生效**的材质风格（`default` / `warm-wood` / `natural-wood`）。 */
    (runtimeHandle.getSceneStyle = () => String(hostElement.dataset.sceneStyle || '')),
    /** 加载失败短码与就地重试（上游 `getLoadIssue`）。没有失败返回 `null`，调用方据此决定是否显示「重试」。 */
    (runtimeHandle.getLoadIssue = () =>
      currentLoadCode
        ? {
            code: currentLoadCode,
            text: loadDiagnosticText(currentLoadCode),
            retry: () => reloadStageFrame('load-retry'),
          }
        : null),
    (runtimeHandle.previewWeather = weatherPreview.preview),
    (runtimeHandle.onWeatherPreviewChange = (listener: unknown) =>
      typeof listener === 'function' ? weatherPreview.subscribe(listener as (state: string) => void) : () => {}),
    (runtimeHandle.previewPopupLayout = (
      layoutKind: string,
      layoutOptions: Record<string, unknown> = {},
      layoutPreviewOptions: { showHeightLimit?: boolean } = {},
    ) =>
      isDisposed ||
      !isAuthorized ||
      !runtimeContext.editable ||
      isPageHidden ||
      document.hidden ||
      isPreviewSuspended ||
      isViewEditing ||
      isRangeEditing ||
      !['general', 'camera'].includes(layoutKind)
        ? false
        : (popupLayoutPreview ||
            (dismissFocus(true),
            (popupLayoutPreview = createPopupLayoutPreview(
              hostElement,
              () => presentationLayout,
              closePopupLayoutPreview,
            ))),
          popupLayoutPreview.update(layoutKind, layoutOptions, layoutPreviewOptions),
          bindPopupPresetPreviewDrag(),
          true)),
    /* 「最大高度」滑条拖动时的高度草稿：保持面板中心不动，换算成 y 百分比。 */
    (runtimeHandle.previewPopupHeightDraft = (
      layoutKind: string,
      layoutOptions: Record<string, unknown> = {},
      maxHeight: unknown,
    ) =>
      ['general', 'camera'].includes(layoutKind) && presentationLayout
        ? popupHeightDraft(layoutKind, presentationLayout.width, presentationLayout.height, layoutOptions, maxHeight)
        : null),
    /* 布局预览的不透明度：滑条在拖动途中调它，就地刷新已开着的预览（没开预览时是空操作，也不需要调用方知道当前预览的是「通用」还是「摄像头」）。 */
    (runtimeHandle.previewPopupOpacity = (opacity: any) => popupLayoutPreview?.setOpacity(opacity)),
    (runtimeHandle.command = (command: any) =>
      postToStageFrame({
        type: 'editor-command',
        command: command,
      })),
    (runtimeHandle.subscribeEdit = (listener: any) =>
      isDisposed || typeof listener != 'function'
        ? () => {}
        : (editSubscribersSet.add(listener), () => editSubscribersSet.delete(listener))),
    (runtimeHandle.openRangeEditor = (fixtureId: any = '') => {
      if ((closePopupLayoutPreview(), isDisposed || !isAuthorized || !(isEditing || runtimeContext.editable)))
        return Promise.reject(new Error('请在已授权的控件编辑器中调整照射范围。'))
      if (!isScenePresented) return Promise.reject(new Error('户型还在加载，请稍候再调整照射范围。'))
      if (
        normalizeInteraction3dLightingMode(
          componentProperties.lightingMode,
          componentProperties.lightingModeVersion,
        ) !== 'region'
      )
        return Promise.reject(new Error('请先选择轻量柔光模式。'))
      if (isRangeEditing)
        return Promise.resolve(
          String(componentProperties.sceneId || '') === STUDIO_RANGE_SCENE_ID
            ? structuredClone(componentProperties.lightRegionOverrides || {})
            : null,
        )
      const existingRangeRequest = pendingRangeRequestsByRequestId.values().next().value
      if (existingRangeRequest) return existingRangeRequest.promise
      const sharedBase =
        String(componentProperties.sceneId || '') === STUDIO_RANGE_SCENE_ID
          ? structuredClone(componentProperties.lightRegionOverrides || {})
          : null
      isViewEditing && runtimeHandle.setViewEditing(false)
      const rangeRequestId = 'range-' + ++requestIdCounter
      let rangeRequestResolve, rangeRequestReject: any
      const rangeRequestPromise = new Promise((rangeResolve, rangeReject) => {
          rangeRequestResolve = rangeResolve
          rangeRequestReject = rangeReject
        }),
        rangeRequestTimeoutId = setTimeout(() => {
          pendingRangeRequestsByRequestId.delete(rangeRequestId)
          postToStageFrame({
            type: 'range-editor',
            open: false,
          })
          setRangeEditingState(false)
          rangeRequestReject(new Error('打开照射范围编辑超时，请重试。'))
        }, 5000)
      return (
        pendingRangeRequestsByRequestId.set(rangeRequestId, {
          resolve: rangeRequestResolve,
          reject: rangeRequestReject,
          timeout: rangeRequestTimeoutId,
          promise: rangeRequestPromise,
          open: true,
          sharedBase,
        }),
        postToStageFrame({
          type: 'range-editor',
          open: true,
          requestId: rangeRequestId,
          ...(fixtureId ? { fixtureId } : {}),
        }),
        rangeRequestPromise
      )
    }),
    (runtimeHandle.flushRangeEditor = () => {
      if (isDisposed || !isAuthorized || !isScenePresented || !isRangeEditing)
        return Promise.reject(new Error('请先打开照射范围编辑。'))
      const flushRequestId = 'range-' + ++requestIdCounter
      return new Promise((flushResolve, flushReject) => {
        const flushTimeoutId = setTimeout(() => {
          pendingRangeRequestsByRequestId.delete(flushRequestId)
          flushReject(new Error('读取照射范围超时，请重试。'))
        }, 5000)
        pendingRangeRequestsByRequestId.set(flushRequestId, {
          resolve: flushResolve,
          reject: flushReject,
          timeout: flushTimeoutId,
          open: true,
        })
        postToStageFrame({
          type: 'range-editor',
          flush: true,
          requestId: flushRequestId,
        })
      })
    }),
    (runtimeHandle.closeRangeEditor = ({ flush: shouldFlush = false } = {}) => {
      if ((rejectPendingRangeRequests('照射范围编辑已取消。'), !shouldFlush)) {
        postToStageFrame({
          type: 'range-editor',
          open: false,
        })
        setRangeEditingState(false)
        return
      }
      if (isDisposed || !isAuthorized || !isScenePresented)
        return Promise.reject(new Error('户型画面暂不可用，请重新打开照射范围。'))
      const closeRequestId = 'range-' + ++requestIdCounter
      return new Promise((closeResolve, closeReject) => {
        const closeTimeoutId = setTimeout(() => {
          pendingRangeRequestsByRequestId.delete(closeRequestId)
          closeReject(new Error('读取照射范围超时，请重试。'))
        }, 5000)
        pendingRangeRequestsByRequestId.set(closeRequestId, {
          resolve: closeResolve,
          reject: closeReject,
          timeout: closeTimeoutId,
          open: false,
        })
        postToStageFrame({
          type: 'range-editor',
          open: false,
          requestId: closeRequestId,
        })
      })
    }),
    (runtimeHandle.setAuthorized = (nextAuthorized: any) => {
      const authorizedChanged = isAuthorized !== (nextAuthorized === true)
      isAuthorized = nextAuthorized === true
      hostElement.inert = !isAuthorized || isPageHidden
      refreshActivityState()
      isAuthorized ||
        (clearImmersiveHost(true),
        closePopupLayoutPreview(),
        runtimeHandle.closeRangeEditor(),
        rejectPendingEdits('授权验证暂不可用，请恢复后重新调整。'),
        dismissFocus(true),
        activeRequestsSet.forEach((activeRequest) => activeRequest.abort('stale')))
      authorizedChanged && (isEditing || runtimeContext.editable) && sendConfigUpdate()
    }),
    Object.defineProperty(runtimeHandle, 'metadata', {
      get: () => componentMetadata,
    }),
    Object.defineProperty(runtimeHandle, 'presentationLayout', {
      get: () => presentationLayout,
    }),
    Object.defineProperty(runtimeHandle, 'ready', {
      get: () => isScenePresented && !isDisposed && isAuthorized,
    }),
    Object.defineProperty(runtimeHandle, 'viewEditing', {
      get: () => isViewEditing,
    }),
    /** 页面当前是否可见（借用预览结束后要恢复成借用前的状态）。 */
    Object.defineProperty(runtimeHandle, 'pageVisible', {
      get: () => !isDisposed && !isPageHidden,
    }),
    Object.defineProperty(runtimeHandle, 'navigationEditing', {
      get: () => isNavigationEditing,
    }),
    /** 是否处于「弹窗位置拖拽调整」态（配置预览里的单设备弹窗，或仪表盘检查器里的预设弹窗）。 */
    Object.defineProperty(runtimeHandle, 'popupEditing', {
      get: () => !isDisposed && isAuthorized && (isEditing ? isPopupEditing : popupPresetEditingKind !== ''),
    }),
    /** 仪表盘检查器里当前正在拖拽调整的弹窗预设类型（`general` / `camera`，未调整时为空串）。 */
    Object.defineProperty(runtimeHandle, 'popupEditingPreset', {
      get: () => popupPresetEditingKind,
    }),
    Object.defineProperty(runtimeHandle, 'viewCamera', {
      get: () => activeCamera,
    }),
    Object.defineProperty(runtimeHandle, 'rangeEditing', {
      get: () => isRangeEditing && !isDisposed && isAuthorized,
    }),
    (runtimeHandle.setViewEditing = (nextViewEditing: any) => {
      if ((nextViewEditing && closePopupLayoutPreview(), !runtimeContext.editable || isDisposed))
        throw new Error('请在编辑器中调整户型视角。')
      if (nextViewEditing && !isScenePresented) throw new Error('户型还在加载，请稍候再调整视角。')
      nextViewEditing && (isRangeEditing || pendingRangeRequestsByRequestId.size) && runtimeHandle.closeRangeEditor()
      nextViewEditing && isNavigationEditing && setNavigationEditingState(false)
      isViewEditing = nextViewEditing === true
      isViewEditing ||
        (activeCamera =
          componentProperties.floorCameras?.[componentProperties.floorSelection] ||
          componentProperties.camera ||
          defaultCamera)
      hostElement.classList.toggle('is-view-editing', isViewEditing)
      stageFrameElement.style.pointerEvents = isViewEditing || isRangeEditing || isNavigationEditing ? 'auto' : 'none'
      sendConfigUpdate()
    }),
    (runtimeHandle.setNavigationEditing = (nextNavigationEditing: any) => {
      const isNavigationEditingEnabled = nextNavigationEditing === true
      if (isNavigationEditingEnabled && (!runtimeContext.editable || isEditing || isDisposed))
        throw new Error('请在仪表盘编辑器里调整导航位置。')
      if (isNavigationEditingEnabled && !isScenePresented) throw new Error('3D 画面还在加载，请稍候再调整导航位置。')
      if (isNavigationEditingEnabled && (isViewEditing || isRangeEditing))
        throw new Error('请先结束视角调整或照射范围编辑，再调整导航位置。')
      // 两种画布调整模式互斥：进入导航调整前先收掉弹窗位置调整 / 布局预览。
      if (isNavigationEditingEnabled && (popupPresetEditingKind || popupLayoutPreview || isPopupEditing))
        closePopupLayoutPreview()
      setNavigationEditingState(isNavigationEditingEnabled)
    }),
    /**
     * 「在画布上拖拽调整」弹窗位置：
     * - 配置预览（`isEditing`）：开启后聚焦并打开目标设备弹窗，舞台 / 聚焦弹窗进入可拖动状态；
     * - 仪表盘检查器（`runtimeContext.editable`）：`popupTargetId` 为预设类型（`general` / `camera`），预览面板进入可拖动状态。
     * 关闭时退出拖拽态（说明文字与百分比输入框的写入由调用方自行完成）。
     */
    (runtimeHandle.setPopupEditing = (nextPopupEditing: any, popupTargetId: any = '') => {
      const popupEditingEnabled = nextPopupEditing === true
      if (isDisposed || !isAuthorized) throw new Error('3D 画面还未就绪，请稍候再调整弹窗位置。')
      if (isEditing) {
        if (!popupEditingEnabled) {
          setPopupEditingState(false)
          focusDevicePopup?.setLayoutEditing?.(false)
          // 「完成调整」同时关闭正在调整的弹窗：宿主层聚焦弹窗直接销毁，舞台内设备弹窗退出聚焦态收起。
          disposeFocusDevicePopup()
          dismissFocus(true)
          return Promise.resolve()
        }
        if (!isScenePresented) throw new Error('3D 画面还在加载，请稍候再调整弹窗位置。')
        if (isViewEditing) throw new Error('请先结束视角调整，再调整弹窗位置。')
        if (isRangeEditing || pendingRangeRequestsByRequestId.size)
          throw new Error('请先结束照射范围编辑，再调整弹窗位置。')
        if (isNavigationEditing) setNavigationEditingState(false)
        if (popupLayoutPreview) {
          popupLayoutPreview.dispose()
          popupLayoutPreview = null
        }
        setPopupEditingState(true)
        const targetDeviceId = popupTargetId || selectedId
        popupEditingTargetId = targetDeviceId || ''
        if (!targetDeviceId) return Promise.resolve()
        return runtimeHandle
          .focusCommand('preview-device-panel', targetDeviceId, undefined)
          .then((focusResult: any) => {
            if (isDisposed || !isPopupEditing) return focusResult
            // 宿主层弹窗（摄像头 / 扫地机）兜底：舞台未回传打开弹窗时，这里也要把弹窗调出来。
            const isHostPopupKind =
              targetDeviceId.startsWith('camera:') ||
              targetDeviceId.startsWith('vacuum:') ||
              editingModuleKind === 'vacuum'
            if (isHostPopupKind && !focusDevicePopup) openFocusDevicePopup(targetDeviceId, true)
            return focusResult
          })
          .catch((focusError: any) => {
            if (isPopupEditing) setPopupEditingState(false)
            throw focusError
          })
      }
      if (runtimeContext.editable) {
        const presetKind = popupTargetId === 'general' || popupTargetId === 'camera' ? popupTargetId : ''
        if (!popupEditingEnabled) {
          setPopupPresetEditingState('')
          return Promise.resolve()
        }
        if (!isScenePresented) throw new Error('3D 画面还在加载，请稍候再调整弹窗位置。')
        if (isViewEditing) throw new Error('请先结束视角调整，再调整弹窗位置。')
        if (isRangeEditing || pendingRangeRequestsByRequestId.size)
          throw new Error('请先结束照射范围编辑，再调整弹窗位置。')
        if (isNavigationEditing) setNavigationEditingState(false)
        if (!presetKind) throw new Error('请选择要调整的弹窗类型。')
        setPopupPresetEditingState(presetKind)
        bindPopupPresetPreviewDrag()
        return Promise.resolve()
      }
      throw new Error('请在配置窗口中调整弹窗位置。')
    }),
    (runtimeHandle.setEditable = (nextEditable: any) => {
      const editableEnabled = nextEditable === true
      if (isDisposed || runtimeContext.editable === editableEnabled) return
      /* 切换画布模式等同一次预览会话重置——在途编辑/范围请求全部按「画布模式已切换，请重新调整。」拒绝，编辑态一次性收干净。 */
      rejectPendingEdits('画布模式已切换，请重新调整。')
      rejectPendingRangeRequests('画布模式已切换，请重新调整。')
      runtimeHandle.closeRangeEditor?.()
      isViewEditing && runtimeHandle.setViewEditing(false)
      isNavigationEditing && setNavigationEditingState(false)
      closePopupLayoutPreview()
      weatherPreview.close()
      runtimeContext.editable = editableEnabled
      editableEnabled && clearImmersiveHost(true)
      selectedId = ''
      stageFrameElement.style.pointerEvents = editableEnabled && !isEditing ? 'none' : ''
      sendConfigUpdate()
    }),
    (runtimeHandle.isDashboardAppearanceBusy = () =>
      !isDisposed &&
      (Boolean(selectedId) ||
        isViewEditing ||
        isRangeEditing ||
        isNavigationEditing ||
        Boolean(popupPresetEditingKind) ||
        Boolean(popupLayoutPreview))),
    (runtimeHandle.updateDashboardAppearance = (nextComponent: any) => {
      if (isDisposed || !nextComponent) return
      componentDescriptor = nextComponent
      componentProperties = nextComponent.properties || componentProperties
      runtimeHandle.update?.(nextComponent.properties || {}, undefined, null, nextComponent)
    }),
    (runtimeHandle.viewCommand = (viewCommandName: any, viewCommandValue: any = undefined) =>
      new Promise((viewResolve, viewReject) => {
        if (!runtimeContext.editable || !isViewEditing || !isScenePresented || isDisposed) {
          viewReject(new Error('请先进入户型视角调整。'))
          return
        }
        const viewRequestId = 'view-' + ++requestIdCounter,
          viewTimeoutId = setTimeout(() => {
            pendingEditsByRequestId.delete(viewRequestId)
            viewReject(new Error('读取视角超时，请重试。'))
          }, 5000)
        pendingEditsByRequestId.set(viewRequestId, {
          resolve: viewResolve,
          reject: viewReject,
          timeout: viewTimeoutId,
        })
        postToStageFrame({
          type: 'editor-command',
          command: viewCommandName,
          value: viewCommandValue,
          requestId: viewRequestId,
        })
      })),
    (runtimeHandle.captureView = () => runtimeHandle.viewCommand('save-camera')),
    (runtimeHandle.focusCommand = (focusCommandName: any, focusTargetId = selectedId, focusCommandValue: any) =>
      new Promise((focusResolve, focusReject) => {
        if (!isEditing || !isScenePresented || isDisposed || !isAuthorized) {
          focusReject(new Error('户型还在加载，请稍候再设置聚焦视角。'))
          return
        }
        // 宿主持有弹窗（摄像头 / 扫地机）的实时预览不绕舞台，直接强制打开宿主弹窗（0.9.9 同口径）。
        if (isHostPopupPreviewCommand(focusCommandName, editingModuleKind, editingSecurityKind)) {
          openFocusDevicePopup(focusTargetId, true)
          focusResolve(undefined)
          return
        }
        const focusRequestId = 'focus-' + ++requestIdCounter,
          focusTimeoutId = setTimeout(() => {
            pendingEditsByRequestId.delete(focusRequestId)
            focusReject(new Error('读取聚焦视角超时，请重试。'))
          }, 5000)
        pendingEditsByRequestId.set(focusRequestId, {
          resolve: focusResolve,
          reject: focusReject,
          timeout: focusTimeoutId,
          command: focusCommandName,
          id: focusTargetId,
        })
        postToStageFrame({
          type: 'editor-command',
          command: focusCommandName,
          id: focusTargetId,
          value: focusCommandValue,
          requestId: focusRequestId,
        })
      })),
    runtimeHandle
  )
}
