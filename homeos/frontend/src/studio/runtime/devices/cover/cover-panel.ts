import { createPurifierExtras, popupCatalogContext } from '../climate/climate-extras'
import { airerMapControlPosition, airerMapControlService } from './airer-bridge'
import { domElement } from '@/studio/shared/util/dom'
import { applyRangeProgressCss } from '@/studio/shared/util/range-progress'
import { createStageDeviceVisual } from '../../core/stage-device-visual'
import { createPopupFeedback } from '@/studio/shared/util/popup-feedback'
import { doorContactMismatchNotice } from './door-panel-state'
import { coverState, coverStateLabel, coverCanAdjustBlades, coverControl, airerState } from './cover-states'
import { doorOpenerDomain, doorSwitchState, doorSwitchControl } from './cover-door'
import { coverOperationLabel } from './cover-operation'
import { setValueTone, type ValueTone } from '../device/semantic-resolver'

/** cover 面板的宿主元素与回调； */
type CoverPanelOptions = {
  element?: any
  onControl?: (...args: any[]) => any
  onPreview?: (...args: any[]) => any
  onExtraControl?: (...args: any[]) => any
  onLayout?: (...args: any[]) => any
  /** 宿主已经装好的反馈聚合区（`createPopupFeedback` 实例）；缺省时面板自建。 */
  feedbackSlot?: any
}

/** 面板视图模型由 stage 的 update() 注入：字段来自运行时设备状态（动态属性袋），这里按实际访问到的键显式列出并全部保持可选，不做窄化假设。 */
type CoverPanelViewModel = {
  item?: any
  states?: any
  editing?: any
  state?: any
  presentation?: any
  error?: any
  /** 实体 → HA 显示精度（`number-formats` 通道）。 */
  numberFormats?: Record<string, number>
  /** 弹窗目录上下文（设备目录名 + HA 来源 + 精度），由舞台随状态/目录消息下发。 */
  catalogContext?: Record<string, any>
  /** 开窗器专属提示（关联窗扇缺失等），由舞台下发。 */
  windowNotice?: string
  /** 横向双帘中含梦幻帘时，普通帘一侧显示“开合位置”提示。 */
  showPositionHint?: boolean
}

export function createCoverPanel({
  element: hostElement,
  feedbackSlot: hostFeedbackSlot,
  onControl: onControl = async () => {},
  onPreview: onPreview = () => {},
  onExtraControl: onExtraControl = async () => {},
  onLayout: onLayout = () => {},
}: CoverPanelOptions = {}) {
  const ownerDocument = hostElement?.ownerDocument || globalThis.document,
    createElement = (tagName: any, className = '', textContent = '') =>
      domElement(ownerDocument, tagName, className, textContent),
    replaceChildren = (hostNode: any, ...childNodes: any[]) => {
      if (typeof hostNode.replaceChildren == 'function') hostNode.replaceChildren(...childNodes)
      else {
        for (const existingChildElement of [...(hostNode.children || [])]) existingChildElement.remove?.()
        hostNode.append(...childNodes)
      }
    },
    rootElement = hostElement || createElement('section')
  rootElement.classList.add('i3d-cover-panel')
  const headingElement = createElement('div', 'i3d-cover-heading i3d-popup-heading'),
    titleElement = createElement('h3', '', '窗帘'),
    statusElement = createElement('p', '', '尚未绑定设备'),
    headingTextElement = createElement('div', 'i3d-cover-heading-text i3d-popup-heading-text')
  const deviceVisual = createStageDeviceVisual({
    kind: 'cover',
    document: ownerDocument,
    onActivate: () => {
      if (!canControl()) return
      const presentation = resolvePresentation()
      if (
        presentation.moving ||
        (pendingIntent &&
          !pendingIntent.confirmed &&
          ['open_cover', 'close_cover', 'set_cover_position'].includes(pendingIntent.service))
      ) {
        deviceState.stopSupported && requestControl('stop_cover')
        return
      }
      // 梦幻帘点击角标切换整体轨道开合，不用叶片角度判断
      const isDream = viewModel.item?.coverKind === 'dream'
      const currentPosition =
        draftPosition ?? presentation.position ?? deviceState.position ?? (presentation.on ? 100 : 0)
      const isOpen = isDream
        ? !!(
            presentation.on ||
            presentation.state === 'open' ||
            presentation.state === 'opening' ||
            (presentation.position ?? 0) > 0
          )
        : !!(
            presentation.on ||
            currentPosition > 0 ||
            presentation.state === 'open' ||
            presentation.state === 'opening'
          )
      requestControl(isOpen ? 'close_cover' : 'open_cover')
    },
  })
  headingTextElement.append(titleElement, statusElement)
  headingElement.append(headingTextElement, deviceVisual.root)
  let lastVisualState: any = null
  const syncDeviceVisual = (patch: Record<string, any> = {}) => {
    if (!lastVisualState) return
    lastVisualState = { ...lastVisualState, ...patch }
    deviceVisual.sync(lastVisualState)
  }
  const controlsSlotElement = createElement('div', 'i3d-cover-controls-slot'),
    controlsElement = createElement('section', 'hb-cover-details-controls'),
    positionLabelElement = createElement('label', 'hb-cover-details-position'),
    positionHeadingElement = createElement('span', 'hb-cover-details-position-heading'),
    positionNameElement = createElement('span', 'hb-cover-details-position-name', '开合位置'),
    positionOutputElement = createElement('output')
  positionOutputElement.setAttribute('aria-label', '当前开合位置')
  positionHeadingElement.append(positionNameElement, positionOutputElement)
  const positionSliderElement = createElement('input')
  positionSliderElement.type = 'range'
  positionSliderElement.classList.add('hb-range')
  positionSliderElement.min = '0'
  positionSliderElement.max = '100'
  positionSliderElement.step = '1'
  positionSliderElement.setAttribute('aria-label', '目标开合位置')
  const positionLegendElement = createElement('span', 'hb-cover-details-position-legend')
  positionLegendElement.append(createElement('small', '', '关闭'), createElement('small', '', '打开'))
  positionLabelElement.append(positionHeadingElement, positionSliderElement, positionLegendElement)
  const actionsElement = createElement('div', 'hb-cover-details-actions'),
    actionButtons: any = []
  for (const [actionLabel, controlService, capabilityKey] of [
    ['关闭', 'close_cover', 'closeSupported'],
    ['暂停', 'stop_cover', 'stopSupported'],
    ['打开', 'open_cover', 'openSupported'],
  ]) {
    const buttonElement = createElement('button')
    buttonElement.type = 'button'
    buttonElement.dataset.coverAction = controlService
    buttonElement.setAttribute('aria-label', actionLabel)
    buttonElement.append(createElement('strong', '', actionLabel))
    buttonElement.addEventListener('click', () => requestControl(controlService))
    actionButtons.push({
      button: buttonElement,
      service: controlService,
      capability: capabilityKey,
    })
    actionsElement.append(buttonElement)
  }
  controlsElement.append(positionLabelElement, actionsElement)
  controlsSlotElement.append(controlsElement)
  // 开窗器的状态提示（关联窗扇缺失 / 行程未知等），由舞台随载荷下发 `windowNotice`。
  const windowNoticeElement = createElement('p', 'i3d-note i3d-window-opener-notice')
  windowNoticeElement.hidden = true
  // 开门器与门磁读数矛盾时的提示；没有矛盾就整行收起。
  const doorContactNoticeElement = createElement('p', 'i3d-note i3d-door-contact-notice')
  doorContactNoticeElement.hidden = true
  const feedbackElement = createElement('p', 'i3d-cover-feedback')
  feedbackElement.hidden = true
  feedbackElement.setAttribute('role', 'status')
  feedbackElement.setAttribute('aria-live', 'polite')
  const extrasPanelElement = createElement('div', 'i3d-climate-panel i3d-airer-extras'),
    extrasGridElement = createElement('div', 'i3d-purifier-extras i3d-extra-grid')
  extrasPanelElement.append(extrasGridElement)
  // 宿主没有反馈聚合区时自建（`cover-panel.js`）。
  const ownFeedbackSlot = hostFeedbackSlot ? null : createPopupFeedback({ element: rootElement }),
    feedbackSlot = hostFeedbackSlot || ownFeedbackSlot
  const purifierExtrasController = createPurifierExtras({
      element: extrasGridElement,
      feedbackSlot,
      onControl: onExtraControl,
      onLayout: onLayout,
    }),
    popupBodyElement = createElement('div', 'i3d-popup-body')
  popupBodyElement.append(
    controlsSlotElement,
    windowNoticeElement,
    doorContactNoticeElement,
    feedbackElement,
    extrasPanelElement,
  )
  replaceChildren(rootElement, headingElement, popupBodyElement)
  let viewModel: CoverPanelViewModel = {},
    deviceState = coverState('', null),
    isDisposed = false,
    instanceId = 0,
    ticketCounter = 0,
    isRailUnconfirmed = false,
    nativeTiltElement: any = null,
    tiltActionButtons: any[] = [],
    tiltPositionSliderElement: any = null,
    tiltPositionOutputElement: any = null,
    tiltNoteElement: any = null,
    draftTiltPosition: any = null,
    tiltTicketCounter = 0,
    pendingIntent: any = null,
    doorSwitchPending: { sending: boolean; target: boolean; pulseId?: any } | null = null,
    doorSwitchTimeoutId: any = null,
    intentTimeoutId: any = null,
    draftPosition: any = null,
    isDragging = false,
    errorText = '',
    stateRevision = 0,
    stateSignature = ''
  const AIRER_NO_FEEDBACK_MESSAGE = '设备未回报升降状态，请检查设备。',
    RANGE_NO_FEEDBACK_MESSAGE = '设备未响应，请重试。'
  const releaseFeedback = feedbackSlot.attach(feedbackElement, {
    source: () => viewModel.item?.entityId || '',
    label: () => titleElement.textContent || '',
  })
  const airerPendingFeedbackMessage = () => {
    if (!viewModel.item?.airer || !pendingIntent || pendingIntent.confirmed) return ''
    if (pendingIntent.sending) return '正在发送升降指令…'
    if (pendingIntent.service === 'stop_cover') return '等待暂停回报…'
    if (pendingIntent.service === 'open_cover') return '等待上升回报…'
    if (pendingIntent.service === 'close_cover') return '等待下降回报…'
    return '等待目标高度回报…'
  }
  /**
   * 门磁读数（三态）：按 `contactEntityIds` 依次找第一个有读数的实体。
   *
   * `binary_sensor` 的 `on` / `off` 与 `switch` 同构；门磁整体实体常见是
   * `door`/`garage_door` 域（`open`/`closed`）。两套都要认，否则「只在安防配了门磁」
   * 的门会永远显示「未确认」。
   */
  function readDoorContactOpen(): boolean | null {
    const contactEntityIds: string[] = viewModel.item?.contactEntityIds || []
    for (const contactEntityId of contactEntityIds) {
      const contactState = viewModel.states?.[contactEntityId]
      const contactRaw = contactState?.newState || contactState
      const normalizedContactState = String(contactRaw?.state ?? '')
        .trim()
        .toLowerCase()
      if (!normalizedContactState || contactRaw?.available === false) continue
      if (['on', 'open', 'opening', 'detected'].includes(normalizedContactState)) return true
      if (['off', 'closed', 'closing', 'clear'].includes(normalizedContactState)) return false
    }
    return null
  }
  function readDoorSwitchStatus() {
    if (!viewModel.item?.doorOpener || doorOpenerDomain(viewModel.item) !== 'switch') return null
    return doorSwitchState(viewModel.item, viewModel.state ?? null, readDoorContactOpen())
  }
  function clearDoorSwitchPending() {
    doorSwitchTimeoutId !== null && clearTimeout(doorSwitchTimeoutId)
    doorSwitchTimeoutId = null
    doorSwitchPending = null
  }
  function doorSwitchConfirmed(
    pending: { target: boolean; pulseId?: any },
    switchStatus: ReturnType<typeof doorSwitchState> | null,
  ) {
    if (!switchStatus) return false
    if (switchStatus.momentary) {
      const pulse = switchStatus.pulse
      return !!(pending.pulseId && pulse?.id >= pending.pulseId && !pulse?.waitingForReset)
    }
    return switchStatus.contactOpen !== null && switchStatus.contactOpen === pending.target
  }
  function doorSwitchCanControl() {
    const switchStatus = readDoorSwitchStatus()
    return (
      !isDisposed &&
      !viewModel.editing &&
      viewModel.item?.modelAvailable !== false &&
      !!switchStatus?.ready &&
      !(doorSwitchPending && (switchStatus.momentary || doorSwitchPending.sending))
    )
  }
  const canControl = () =>
      !isDisposed && !viewModel.editing && viewModel.item?.modelAvailable !== false && deviceState.available,
    resolveTargetPosition = () =>
      draftPosition ??
      viewModel.presentation?.targetPosition ??
      viewModel.presentation?.position ??
      (pendingIntent?.confirmed ? deviceState.position : (pendingIntent?.target ?? deviceState.position)),
    resolvePresentation = () =>
      viewModel.presentation || {
        ...deviceState,
        closedConfirmed: deviceState.closedConfirmed && !isRailUnconfirmed,
      },
    dreamMotorReversed = () =>
      viewModel.item?.coverMotorDirection === 'reversed' || viewModel.item?.motorReversed === true,
    // 主滑杆永远控制整体轨道（普通帘 / 梦幻帘一致），不再被叶片联锁拦下。
    canAdjustSlider = () => canControl() && deviceState.positionSupported,
    // 梦幻帘的叶片角度是独立副滑杆：仅在设备有原生叶片通道、轨道停稳且完全关闭时可用。
    canAdjustTiltSlider = () =>
      canControl() && coverCanAdjustBlades(deviceState, resolvePresentation(), dreamMotorReversed()),
    hasNativeTiltCapability = () =>
      !!(
        deviceState.tiltSupported ||
        deviceState.tiltOpenSupported ||
        deviceState.tiltCloseSupported ||
        deviceState.tiltStopSupported
      )
  function clearPendingIntent() {
    intentTimeoutId !== null && clearTimeout(intentTimeoutId)
    intentTimeoutId = null
    pendingIntent = null
  }
  function syncSlider() {
    // 主滑杆统一是「整体轨道开合位置」（含梦幻帘），叶片角度只在独立的副滑杆里调节。
    const sliderPosition = draftPosition ?? resolveTargetPosition()
    positionSliderElement.value = String(sliderPosition ?? 0)
    applyRangeProgressCss(positionSliderElement, (sliderPosition ?? 0) + '%')
    positionSliderElement.setAttribute(
      'aria-valuetext',
      sliderPosition === null
        ? '当前位置未知，滑动设置目标'
        : '目标 ' +
            Math.round(sliderPosition) +
            '%，当前位置' +
            (deviceState.position === null ? '未知' : Math.round(deviceState.position) + '%'),
    )
    rootElement.setAttribute('aria-invalid', String(!!(viewModel.error || errorText)))
  }
  async function sendControl(command: any) {
    if (!deviceState.dream && command.service.includes('_tilt')) {
      const instanceAtSend = instanceId,
        tiltTicket = ++tiltTicketCounter
      draftTiltPosition = null
      errorText = ''
      render()
      try {
        await onControl(command, viewModel.item)
      } catch (error: any) {
        !isDisposed &&
          instanceId === instanceAtSend &&
          tiltTicketCounter === tiltTicket &&
          ((errorText = error?.message || '叶片控制失败，请重试。'), render())
      }
      return
    }
    const instanceAtSend = instanceId,
      ticket = ++ticketCounter,
      // ``presentation`` 只是**本地预览**（含乐观补间），它不代表设备回报过状态。
      // 用它来跳过 15s 未回报超时，等于「设备没动也先播完动画、且永不提示」——
      // 舞台恒传 presentation，所以这条分支以前从不生效。只有 presentation 明确
      // 标记为已确认时才抑制超时。
      hasPresentation = !!viewModel.presentation && (viewModel.presentation as any).confirmed === true
    clearPendingIntent()
    draftPosition = null
    isDragging = false
    errorText = ''
    deviceState.dream &&
      ['open_cover', 'close_cover', 'stop_cover'].includes(command.service) &&
      (isRailUnconfirmed ||= command.service === 'open_cover' || !deviceState.closedConfirmed)
    pendingIntent = {
      blade:
        viewModel.item?.coverKind === 'dream' &&
        ['set_cover_tilt_position', 'open_cover_tilt', 'close_cover_tilt'].includes(command.service),
      ticket: ticket,
      revision: stateRevision,
      initialState: deviceState.state,
      initialPosition: deviceState.position,
      confirmed: false,
      wasMoving: false,
      service: command.service,
      target:
        command.service === 'set_cover_position'
          ? command.data.position
          : command.service === 'open_cover'
            ? 100
            : command.service === 'close_cover'
              ? 0
              : null,
      sending: true,
    }
    hasPresentation ||
      (intentTimeoutId = setTimeout(() => {
        if (isDisposed || instanceId !== instanceAtSend || pendingIntent?.ticket !== ticket) return
        intentTimeoutId = null
        pendingIntent = null
        errorText = viewModel.item?.airer ? AIRER_NO_FEEDBACK_MESSAGE : RANGE_NO_FEEDBACK_MESSAGE
        render()
      }, 15000))
    render()
    try {
      await onControl(command, viewModel.item)
    } catch (error: any) {
      !isDisposed &&
        instanceId === instanceAtSend &&
        ticketCounter === ticket &&
        (clearPendingIntent(),
        (errorText =
          error?.message ||
          // 按设备类型分开三条：门窗是「开门器控制失败」，升降是「晾衣架」，
          // 其余归到「窗帘」。混用会让门机用户以为是窗帘配错了。
          (viewModel.item?.airer
            ? '晾衣架控制失败，请重试。'
            : viewModel.item?.doorOpener === true
              ? '开门器控制失败，请重试。'
              : '窗帘控制失败，请重试。')),
        render())
    } finally {
      !isDisposed &&
        instanceId === instanceAtSend &&
        ticketCounter === ticket &&
        (hasPresentation ? clearPendingIntent() : pendingIntent && (pendingIntent.sending = false), render())
    }
  }
  async function triggerDoorSwitch(requestedService: any) {
    const openerStatus = readDoorSwitchStatus()
    if (
      isDisposed ||
      viewModel.editing ||
      viewModel.item?.modelAvailable === false ||
      !openerStatus?.ready ||
      (doorSwitchPending && (openerStatus.momentary || doorSwitchPending.sending))
    )
      return
    const instanceAtSend = instanceId
    let doorCommand: any
    try {
      doorCommand = doorSwitchControl(
        viewModel.item,
        { ready: true, momentary: openerStatus.momentary, domain: 'switch' },
        requestedService,
      )
    } catch (controlError: any) {
      errorText = controlError?.message || '开门器不支持此操作。'
      render()
      return
    }
    const pending = { sending: true, target: requestedService === 'open_cover', pulseId: null }
    clearDoorSwitchPending()
    doorSwitchPending = pending
    doorSwitchTimeoutId = setTimeout(() => {
      doorSwitchTimeoutId = null
      if (isDisposed || instanceId !== instanceAtSend || doorSwitchPending !== pending) return
      clearDoorSwitchPending()
      errorText = '开门器未回报状态，请检查设备。'
      render()
    }, 10000)
    errorText = ''
    render()
    try {
      const controlResult = await onControl(doorCommand, viewModel.item)
      if (isDisposed || instanceId !== instanceAtSend || doorSwitchPending !== pending) return
      pending.sending = false
      pending.pulseId =
        controlResult && typeof controlResult === 'object' && controlResult.pulseId !== undefined
          ? controlResult.pulseId
          : controlResult
      if (doorSwitchConfirmed(pending, readDoorSwitchStatus())) clearDoorSwitchPending()
    } catch (controlError: any) {
      if (isDisposed || instanceId !== instanceAtSend || doorSwitchPending !== pending) return
      clearDoorSwitchPending()
      errorText = controlError?.message || '开门器控制失败，请重试。'
    }
    render()
  }
  function requestControl(requestedService: any, controlValue: any = undefined) {
    if (viewModel.item?.airer) {
      requestedService = airerMapControlService(requestedService, viewModel.item)
      if (requestedService === 'set_cover_position' && controlValue !== undefined && controlValue !== null)
        controlValue = airerMapControlPosition(controlValue, viewModel.item)
    }
    // 门机绑定的是 switch 实体时走两步态 + 极性换算（``doorSwitchControl``）：
    // 用窗帘那套 ``cover.*`` 服务名发给 switch 实体，HA 一定回 400。
    if (viewModel.item?.doorOpener === true && doorOpenerDomain(viewModel.item) === 'switch') {
      void triggerDoorSwitch(requestedService)
      return
    }
    if (canControl())
      try {
        return sendControl(
          coverControl(
            {
              ...deviceState,
              ...resolvePresentation(),
              // 叶片联锁以设备原始回报为准：presentation 只提供在途状态，不能用动画里的位置
              // 或摘要去覆盖 raw 属性里的 state / current_position。
              raw: deviceState.raw,
              position: deviceState.positionKnown ? deviceState.position : resolvePresentation().position,
              motorReversed: dreamMotorReversed(),
            },
            requestedService,
            controlValue,
          ),
        )
      } catch (controlError: any) {
        errorText = controlError.message
        render()
      }
  }
  positionSliderElement.addEventListener('pointerdown', () => {
    canAdjustSlider() && (isDragging = true)
  })
  positionSliderElement.addEventListener('input', () => {
    if (!canAdjustSlider()) return
    const sliderValue = Number(positionSliderElement.value)
    if (!Number.isFinite(sliderValue)) return
    ;(isDragging = true), (draftPosition = Math.max(0, Math.min(100, Math.round(sliderValue))))
    syncDeviceVisual({
      position: draftPosition,
      on: draftPosition > 0,
      moving: true,
      progress: draftPosition / 100,
    })
    const previewPresentation = onPreview(viewModel.item?.entityId, draftPosition, viewModel.item)
    previewPresentation &&
      (viewModel = {
        ...viewModel,
        presentation: previewPresentation,
      }),
      render()
  })
  positionSliderElement.addEventListener('change', () => {
    if (draftPosition === null) {
      ;(isDragging = false), syncSlider()
      return
    }
    const committedPosition = draftPosition
    if (((draftPosition = null), (isDragging = false), canAdjustSlider()))
      return requestControl('set_cover_position', committedPosition)
    syncSlider()
  })
  function cancelPreview() {
    draftPosition = null
    isDragging = false
    const clearedPreview = onPreview(viewModel.item?.entityId, null, viewModel.item)
    clearedPreview &&
      (viewModel = {
        ...viewModel,
        presentation: clearedPreview,
      })
    render()
  }
  positionSliderElement.addEventListener('pointercancel', cancelPreview)
  positionSliderElement.addEventListener('blur', () => {
    draftPosition !== null && cancelPreview()
  })
  function syncTiltSection() {
    const hasNativeTilt = hasNativeTiltCapability(),
      isDreamItem = !!(viewModel.item?.coverKind === 'dream' || deviceState.dream),
      showTiltSection = !viewModel.item?.airer && (hasNativeTilt || isDreamItem)
    if (!showTiltSection) {
      if (nativeTiltElement) {
        nativeTiltElement.hidden = true
        tiltPositionSliderElement.disabled = true
        for (const tiltButton of tiltActionButtons) tiltButton.disabled = true
      }
      draftTiltPosition = null
      return
    }
    if (!nativeTiltElement) {
      nativeTiltElement = createElement('section', 'i3d-cover-native-tilt')
      const tiltLabelElement = createElement('label', 'hb-cover-details-position'),
        tiltHeadingElement = createElement('span', 'hb-cover-details-position-heading')
      tiltPositionOutputElement = createElement('output')
      tiltPositionOutputElement.setAttribute('aria-label', '当前叶片位置')
      tiltHeadingElement.append(
        createElement('span', 'hb-cover-details-position-name', '叶片角度'),
        tiltPositionOutputElement,
      )
      tiltPositionSliderElement = createElement('input')
      tiltPositionSliderElement.type = 'range'
      tiltPositionSliderElement.classList.add('hb-range')
      tiltPositionSliderElement.min = '0'
      tiltPositionSliderElement.max = '100'
      tiltPositionSliderElement.step = '1'
      tiltPositionSliderElement.setAttribute('aria-label', '目标叶片角度')
      const tiltLegendElement = createElement('span', 'hb-cover-details-position-legend')
      const tiltLegendStart = createElement('small', '', '一侧闭合'),
        tiltLegendCenter = createElement('small', 'is-center', '90° 打开'),
        tiltLegendEnd = createElement('small', '', '反向闭合')
      tiltLegendElement.append(tiltLegendStart, tiltLegendCenter, tiltLegendEnd)
      tiltPositionSliderElement.addEventListener('input', () => {
        if (!canAdjustTiltSlider() || !deviceState.tiltSupported) return
        draftTiltPosition = Number(tiltPositionSliderElement.value)
        syncDeviceVisual({ tiltPosition: draftTiltPosition })
        const tiltPreviewPresentation = onPreview(viewModel.item?.entityId, draftTiltPosition, viewModel.item, 'blade')
        tiltPreviewPresentation &&
          (viewModel = {
            ...viewModel,
            presentation: tiltPreviewPresentation,
          })
        render()
      })
      tiltPositionSliderElement.addEventListener('change', () => {
        const committedTiltPosition = draftTiltPosition
        draftTiltPosition = null
        committedTiltPosition !== null && canAdjustTiltSlider() && deviceState.tiltSupported
          ? requestControl('set_cover_tilt_position', committedTiltPosition)
          : (onPreview(viewModel.item?.entityId, null, viewModel.item, 'blade'), syncTiltSection())
      })
      const cancelTiltPreview = () => {
        draftTiltPosition = null
        onPreview(viewModel.item?.entityId, null, viewModel.item, 'blade')
        syncTiltSection()
      }
      tiltPositionSliderElement.addEventListener('pointercancel', cancelTiltPreview)
      tiltPositionSliderElement.addEventListener('blur', cancelTiltPreview)
      tiltLabelElement.append(tiltHeadingElement, tiltPositionSliderElement, tiltLegendElement)
      const tiltActionsElement = createElement('div', 'hb-cover-details-actions')
      tiltActionButtons = []
      for (const [tiltLabel, tiltService, tiltCapability] of [
        ['关闭叶片', 'close_cover_tilt', 'tiltCloseSupported'],
        ['暂停叶片', 'stop_cover_tilt', 'tiltStopSupported'],
        ['打开叶片', 'open_cover_tilt', 'tiltOpenSupported'],
      ]) {
        const tiltButtonElement = createElement('button')
        tiltButtonElement.type = 'button'
        tiltButtonElement.dataset.coverAction = tiltService
        tiltButtonElement.dataset.capability = tiltCapability
        tiltButtonElement.setAttribute('aria-label', tiltLabel)
        tiltButtonElement.append(createElement('strong', '', tiltLabel))
        tiltButtonElement.addEventListener('click', () => ((draftTiltPosition = null), requestControl(tiltService)))
        tiltActionButtons.push(tiltButtonElement)
        tiltActionsElement.append(tiltButtonElement)
      }
      tiltNoteElement = createElement('p', 'i3d-cover-tilt-note')
      tiltNoteElement.hidden = true
      nativeTiltElement.append(tiltLabelElement, tiltActionsElement, tiltNoteElement)
      nativeTiltElement._legendStart = tiltLegendStart
      nativeTiltElement._legendCenter = tiltLegendCenter
      nativeTiltElement._legendEnd = tiltLegendEnd
      nativeTiltElement._tiltActionsElement = tiltActionsElement
      // 梦幻帘 / 原生叶片统一排在整体动作按钮之后：先「整体开合 + 动作」，再「叶片角度」。
      controlsElement.append(nativeTiltElement)
    }
    nativeTiltElement.hidden = false
    nativeTiltElement.classList.toggle('is-dream', isDreamItem)
    nativeTiltElement.classList.toggle('is-unsupported', isDreamItem && !hasNativeTilt)
    if (nativeTiltElement._legendStart) nativeTiltElement._legendStart.textContent = isDreamItem ? '一侧闭合' : '关闭'
    if (nativeTiltElement._legendCenter) nativeTiltElement._legendCenter.hidden = !isDreamItem
    if (nativeTiltElement._legendEnd) nativeTiltElement._legendEnd.textContent = isDreamItem ? '反向闭合' : '打开'
    if (nativeTiltElement._tiltActionsElement)
      // 有连续调光滑杆时，梦幻帘不再重复显示开/关/停叶片按钮；若设备只提供
      // open/close tilt 能力位（没有 set_tilt_position），仍要保留这两个按钮。
      nativeTiltElement._tiltActionsElement.hidden = isDreamItem && deviceState.tiltSupported
    if (isDreamItem && !hasNativeTilt) {
      // 设备配置为梦幻帘但没有独立叶片通道：保留「叶片角度」布局位并明确置灰，
      // 不再隐藏整个区块（也不会把整体轨道位置伪装成叶片角度）。
      draftTiltPosition = null
      tiltPositionOutputElement.classList.remove('is-remembered')
      tiltPositionOutputElement.textContent = '—'
      tiltPositionOutputElement.setAttribute('aria-label', '当前叶片角度')
      setValueTone(tiltPositionOutputElement, 'muted', 'number')
      tiltPositionSliderElement.value = '50'
      tiltPositionSliderElement.disabled = true
      tiltPositionSliderElement.title = '此设备未提供独立叶片角度通道，仅支持整体开合'
      tiltPositionSliderElement.setAttribute('aria-valuetext', '设备未提供独立叶片角度通道')
      applyRangeProgressCss(tiltPositionSliderElement, '0%')
      tiltPositionSliderElement.parentElement && (tiltPositionSliderElement.parentElement.hidden = false)
      for (const tiltButton of tiltActionButtons) {
        tiltButton.hidden = true
        tiltButton.disabled = true
      }
      if (tiltNoteElement) {
        tiltNoteElement.textContent = deviceState.available ? '此设备未提供独立叶片角度通道，仅支持整体开合' : ''
        tiltNoteElement.hidden = !tiltNoteElement.textContent
      }
      return
    }
    // 叶片角度同样支持记忆值：设备没报 current_tilt_position 时显示「上次 N%」。
    const presentationTilt = viewModel.presentation?.tiltTarget ?? viewModel.presentation?.tiltPosition ?? null,
      tiltRemembered =
        draftTiltPosition === null && presentationTilt === null && deviceState.tiltPosition === null
          ? (deviceState.tiltMemory?.position ?? null)
          : null,
      tiltPosition = draftTiltPosition ?? presentationTilt ?? deviceState.tiltPosition ?? tiltRemembered
    tiltPositionOutputElement.classList.toggle('is-remembered', tiltRemembered !== null && draftTiltPosition === null)
    tiltPositionOutputElement.textContent =
      tiltPosition === null
        ? '未知'
        : (tiltRemembered !== null && draftTiltPosition === null ? '上次\n' : '') + Math.round(tiltPosition) + '%'
    tiltPositionOutputElement.setAttribute('aria-label', deviceState.dream ? '当前叶片角度' : '当前叶片位置')
    setValueTone(
      tiltPositionOutputElement,
      tiltPosition === null || (tiltRemembered !== null && draftTiltPosition === null) ? 'muted' : 'active',
      'number',
    )
    tiltPositionSliderElement.value = String(tiltPosition ?? 0)
    const tiltAllowed = canAdjustTiltSlider(),
      tiltSliderAllowed = tiltAllowed && deviceState.tiltSupported
    tiltPositionSliderElement.disabled = !tiltSliderAllowed
    const tiltLockNote =
      isDreamItem && !viewModel.editing && deviceState.available && !tiltSliderAllowed
        ? deviceState.moving || resolvePresentation().moving
          ? '轨道运行中，停稳后可调节叶片'
          : dreamMotorReversed()
            ? '请先将窗帘整体完全开启并停稳后再调节叶片'
            : '请先将窗帘整体完全关闭并停稳后再调节叶片'
        : ''
    tiltPositionSliderElement.title =
      isDreamItem && !tiltSliderAllowed && deviceState.available
        ? deviceState.moving || resolvePresentation().moving
          ? '轨道运行过程中不可调节叶片，请等待停稳'
          : dreamMotorReversed()
            ? '请先将窗帘整体停在完全开启并停稳后再调节叶片'
            : '请先将窗帘整体完全关闭并停稳后再调节叶片'
        : isDreamItem
          ? '叶片角度：0% 一侧闭合，50% 为 90° 打开，100% 反向闭合'
          : ''
    if (tiltNoteElement) {
      tiltNoteElement.textContent = tiltLockNote
      tiltNoteElement.hidden = !tiltLockNote
    }
    applyRangeProgressCss(tiltPositionSliderElement, (tiltPosition ?? 0) + '%')
    tiltPositionSliderElement.parentElement &&
      (tiltPositionSliderElement.parentElement.hidden = !deviceState.tiltSupported)
    for (const tiltButton of tiltActionButtons) {
      tiltButton.hidden = !(deviceState as any)[tiltButton.dataset.capability]
      tiltButton.disabled = !tiltAllowed || !(deviceState as any)[tiltButton.dataset.capability]
    }
  }
  function renderDoorSwitchPanel(doorSwitchStatus: ReturnType<typeof readDoorSwitchStatus>) {
    const pending = doorSwitchPending,
      momentary = !!doorSwitchStatus?.momentary,
      available = !!doorSwitchStatus?.available,
      contactOpen = doorSwitchStatus?.contactOpen ?? null,
      contactLabel = contactOpen === true ? '门已打开' : contactOpen === false ? '门已关闭' : '门状态未知',
      waitingReset = momentary && available && !pending?.sending && (!doorSwitchStatus?.ready || !!pending)
    statusElement.textContent = viewModel.editing
      ? '控制预览'
      : !available
        ? `${contactLabel} · 开关不可用`
        : waitingReset
          ? `${contactLabel} · 等待开关复位`
          : contactLabel
    statusElement.title = statusElement.textContent
    const doorSwitchTone: ValueTone =
      viewModel.editing || !available ? 'muted' : waitingReset ? 'warning' : contactOpen === true ? 'info' : 'muted'
    setValueTone(statusElement, doorSwitchTone, 'state')
    rootElement.classList.add('is-door-opener')
    rootElement.classList.remove('is-dream')
    positionLabelElement.hidden = true
    windowNoticeElement.textContent = ''
    windowNoticeElement.hidden = true
    doorContactNoticeElement.textContent = ''
    doorContactNoticeElement.hidden = true
    const controlReady = doorSwitchCanControl()
    for (const { button: actionButton, service: actionService } of actionButtons) {
      const actionTitle =
        actionService === 'stop_cover'
          ? '停止'
          : actionService === 'close_cover'
            ? '关门'
            : momentary
              ? '触发门机'
              : '开门'
      actionButton.hidden = actionService === 'stop_cover' || (momentary && actionService !== 'open_cover')
      actionButton.title = actionTitle
      actionButton.children[0].textContent = actionTitle
      actionButton.setAttribute('aria-label', actionTitle)
      actionButton.disabled = actionButton.hidden || !controlReady
      actionButton.setAttribute('aria-busy', String(!!(!actionButton.hidden && pending?.sending)))
      actionButton.classList.remove('is-active')
    }
    const doorError = viewModel.error || errorText,
      sendingHint = pending?.sending
        ? '正在发送'
        : pending && !momentary
          ? contactOpen === null
            ? '已发送 · 门状态未知'
            : '已发送 · 等待门磁回报'
          : '',
      feedbackMessage = doorError || sendingHint
    feedbackElement.textContent = feedbackMessage
    feedbackElement.hidden = !feedbackMessage
    feedbackElement.classList.toggle('is-error', !!doorError)
    rootElement.setAttribute('aria-busy', String(!!pending?.sending))
    rootElement.setAttribute('aria-invalid', String(!!doorError))
    lastVisualState = {
      kind: 'cover',
      dream: false,
      on: contactOpen === true,
      available,
      disabled: !controlReady || !!pending?.sending,
      interactive: controlReady && !pending?.sending,
      busy: !!pending?.sending,
      label: titleElement.textContent || '开门器',
      position: contactOpen === null ? null : contactOpen ? 100 : 0,
      tiltPosition: null,
      moving: !!pending?.sending,
      coverDirection: viewModel.item?.coverDirection || viewModel.item?.direction || 'split',
      lightOn: false,
    }
    deviceVisual.sync(lastVisualState)
  }
  function render() {
    if (isDisposed) return
    const isDoorSwitchItem = viewModel.item?.doorOpener === true && doorOpenerDomain(viewModel.item) === 'switch',
      doorSwitchStatus = isDoorSwitchItem ? readDoorSwitchStatus() : null
    titleElement.textContent =
      viewModel.item?.label ||
      (isDoorSwitchItem ? doorSwitchStatus?.name || '' : '') ||
      deviceState.name ||
      (viewModel.item?.airer ? '晾衣架' : '窗帘')
    titleElement.title = titleElement.textContent
    if (isDoorSwitchItem) {
      renderDoorSwitchPanel(doorSwitchStatus)
      return
    }
    const presentation = resolvePresentation()
    statusElement.textContent = viewModel.editing
      ? '控制预览'
      : viewModel.item?.entityId
        ? deviceState.available
          ? // unknown 不等于「设备不可用」：瞬态被停滞看门狗降级、或尚未拿到可信整体反馈都属于这一档，
            // 说成不可用会误导，统一回落「在线」。
            presentation.state === 'unknown'
            ? '在线'
            : coverStateLabel(presentation.state, {
                airer: !!viewModel.item?.airer,
              })
          : '设备不可用'
        : '尚未绑定设备'
    const isDreamCover = viewModel.item?.coverKind === 'dream',
      isAirerItem = viewModel.item?.airer,
      isWindowOpenerItem = viewModel.item?.windowOpener === true,
      /*
       * 门面板：门机常不回报位置，所以文案要同时表达「开没开」「开度知不知道」
       * 「指令受理没受理」「开门器能不能用」。判定与文案都在 `door-panel-state.ts`，
       * 这里只负责把面板现有数据喂给它。
       */
      isDoorOpenerItem = viewModel.item?.doorOpener === true,
      doorRawState = (deviceState as any)?.state as string | undefined,
      doorContactOpen = readDoorContactOpen(),
      doorOpenFromPosition =
        deviceState.position === null
          ? doorRawState === 'open' || doorRawState === 'opening'
            ? true
            : doorRawState === 'closed' || doorRawState === 'closing'
              ? false
              : null
          : (deviceState.position as number) > 0,
      doorPanelInput = {
        doorOpen: doorOpenFromPosition,
        // 门机只有 `cover` 域才给百分比；`switch` 门机只知道开/关。
        positionKnown: deviceState.position !== null,
        openerAvailable: deviceState.available,
        // 把「门没配好」与「开关实体掉线」分成两档文案：
        // 前者是 `门已打开 · 开门器不可用`，后者在标题后追加 ` · 开关不可用`。
        switchAvailable: deviceState.available,
        waitingForReset: (deviceState as any)?.momentarySwitch?.waitingForReset === true,
        // 面板已经在用 `pendingIntent` 表达「指令已下发、等回报」。
        awaitingReport: !!pendingIntent && !pendingIntent.confirmed,
        momentary: viewModel.item?.switchMode === 'momentary',
        targetPosition: pendingIntent?.target ?? null,
        // 门磁读数：`doorPanelLabel` 用 `doorOpen`（开门器/门机自报），这里单独带一份给
        // 「不一致」判定用 —— 两者语义不同，混用会让「门已打开 · 开度未知」误报。
        contactOpen: doorContactOpen,
      } as const,
      // 「部分开启」只看设备实际回报的位置：设备刚报 全开/100 时，本地位置还在做收尾平滑动画，
      // 拿动画中的中间值判断会让卡片先闪一下「整体部分开启」再跳「整体已开启」。
      railReportedPosition = deviceState.position ?? presentation.position,
      dreamStateLabel = (
        {
          open: '整体已开启',
          closed: '整体已关闭',
          opening: '整体正在开启',
          closing: '整体正在关闭',
        } as any
      )[presentation.state]
    // 指令受理状态：这里先算出来（纯函数，只读 `pendingIntent` + `presentation`），
    // 下面的链式赋值里才有东西可用 —— 链内不能再声明变量。
    const operationStatusLabel = coverOperationLabel(pendingIntent, deviceState, presentation, {
        airer: !!isAirerItem,
        editing: !!viewModel.editing,
      }),
      doorCoverStatusOverride =
        isDoorOpenerItem && !viewModel.editing && viewModel.item?.entityId && !presentation.moving
          ? !deviceState.available && doorContactOpen !== null
            ? doorContactOpen
              ? '门已打开 · 开门器不可用'
              : '门已关闭 · 开门器不可用'
            : deviceState.available && (deviceState as any).assumed && !(presentation as any).progress?.status
              ? doorContactOpen === true
                ? '门已打开 · 开度未知'
                : doorContactOpen === false
                  ? '门已关闭'
                  : '门状态未确认'
              : null
          : null
    rootElement.classList.toggle('is-dream', isDreamCover)
    rootElement.classList.toggle('is-door-opener', isDoorOpenerItem)
    positionNameElement.textContent = isAirerItem
      ? '升降位置'
      : isDreamCover
        ? '整体开合'
        : isWindowOpenerItem
          ? '开窗位置'
          : '开合位置'
    positionLabelElement.hidden = false
    isDreamCover &&
      !viewModel.editing &&
      deviceState.available &&
      dreamStateLabel &&
      (statusElement.textContent = dreamStateLabel)
    !viewModel.editing &&
      deviceState.available &&
      presentation.state === 'open' &&
      railReportedPosition !== null &&
      railReportedPosition > 0 &&
      railReportedPosition < 100 &&
      (statusElement.textContent = isDreamCover ? '整体部分开启' : '部分开启')
    isAirerItem &&
      !viewModel.editing &&
      deviceState.available &&
      (statusElement.textContent = presentation.opening
        ? '正在上升'
        : presentation.closing
          ? '正在下降'
          : presentation.position === 100
            ? '已收起'
            : presentation.position === 0
              ? '已放下'
              : presentation.moving
                ? presentation.closing
                  ? '正在下降…'
                  : presentation.opening
                    ? '正在上升…'
                    : '等待停稳…'
                : presentation.preview && presentation.targetPosition !== null
                  ? '正在前往 ' + Math.round(presentation.targetPosition) + '%'
                  : '已暂停')
    // 晾衣架回报 unknown 时不能靠 position 猜状态，直接写「升降状态未知」。
    isAirerItem &&
      !viewModel.editing &&
      deviceState.available &&
      deviceState.state === 'unknown' &&
      (statusElement.textContent = '升降状态未知')
    // 开窗器回报 unknown 时不猜开合，直接写「开窗状态未知」。
    isWindowOpenerItem &&
      !viewModel.editing &&
      deviceState.available &&
      (statusElement.textContent =
        deviceState.state === 'unknown' ? '开窗状态未知' : coverStateLabel(deviceState.state))
    // 门机本身是 cover 域时仍按普通窗帘面板渲染，但状态与按钮文案换成门的说法。
    isDoorOpenerItem &&
      !viewModel.editing &&
      deviceState.available &&
      (statusElement.textContent = deviceState.state === 'unknown' ? '门状态未知' : coverStateLabel(deviceState.state))
    // 把「升降位置未知 / 指令受理状态」合成一处覆盖 —— 两条都是**覆盖普通状态**
    // 的高优先级文案，拆成两条 `&&` 链会把 render 的圈复杂度推过门禁阈值。
    !viewModel.editing &&
      deviceState.available &&
      !errorText &&
      (operationStatusLabel || '') !== '' &&
      (statusElement.textContent = operationStatusLabel)
    doorCoverStatusOverride !== null && (statusElement.textContent = doorCoverStatusOverride)
    const statusText = statusElement.textContent || '',
      coverTone: ValueTone = viewModel.editing
        ? 'muted'
        : !viewModel.item?.entityId || !deviceState.available
          ? 'muted'
          : /正在|等待|前往/.test(statusText)
            ? 'active'
            : /未知|不可用|尚未|已暂停|已收起|已放下|已关闭|关闭/.test(statusText)
              ? 'muted'
              : /已开启|部分开启|打开/.test(statusText)
                ? 'info'
                : /在线|正常/.test(statusText)
                  ? 'positive'
                  : 'neutral'
    setValueTone(statusElement, coverTone, 'state')
    positionSliderElement.setAttribute(
      'aria-label',
      isAirerItem ? '目标升降位置' : isDreamCover ? '目标整体开合位置' : '目标开合位置',
    )
    positionLegendElement.children[0].textContent = isAirerItem ? '最低' : '关闭'
    positionLegendElement.children[1].textContent = isAirerItem ? '最高' : '打开'
    // 主滑杆统一控制整体轨道；设备不报位置时退回记忆值（cover-memory 客户端合进 deviceStates）：
    // 面板显示「上次 N%」，滑杆标 is-remembered（同口径）。
    const rememberedPosition =
      draftPosition !== null ? null : deviceState.position !== null ? null : (deviceState.memory?.position ?? null)
    const displayPosition = resolveTargetPosition() ?? rememberedPosition
    const railPending =
      !!pendingIntent &&
      !pendingIntent.confirmed &&
      !pendingIntent.blade &&
      ['open_cover', 'close_cover', 'set_cover_position'].includes(pendingIntent.service)
    // 右上角图标只在「轨道真的在动」时播开合动画：调叶片（blade 意图 / 拖动叶片草稿）不算，
    // 也不会因为设备卡在 closing/opening 上就一直播（看门狗会把那一档降级，presentation.moving 随之归零）。
    const visualMoving = !!(presentation.moving || railPending)
    const visualRailPosition =
      displayPosition ?? presentation.position ?? (presentation.on || pendingIntent?.service === 'open_cover' ? 100 : 0)
    const tiltDraftOrState =
      draftTiltPosition ??
      viewModel.presentation?.tiltTarget ??
      viewModel.presentation?.tiltPosition ??
      deviceState.tiltPosition ??
      deviceState.tiltMemory?.position ??
      null
    const visualTiltPosition = isDreamCover ? (tiltDraftOrState ?? 50) : null
    const visualOn = !!(
      deviceState.available &&
      (isDreamCover
        ? railPending
          ? pendingIntent!.service === 'open_cover' ||
            (pendingIntent!.service === 'set_cover_position' && (pendingIntent!.target ?? 0) > 0)
          : pendingIntent?.service === 'close_cover' && !pendingIntent.blade
            ? false
            : presentation.on ||
              presentation.state === 'open' ||
              presentation.state === 'opening' ||
              (presentation.position ?? 0) > 0
        : pendingIntent?.service === 'open_cover' ||
          (pendingIntent?.service === 'set_cover_position' && (pendingIntent.target ?? 0) > 0) ||
          (pendingIntent?.service === 'close_cover'
            ? false
            : presentation.on ||
              presentation.position > 0 ||
              presentation.state === 'open' ||
              presentation.state === 'opening' ||
              (visualRailPosition ?? 0) > 0))
    )
    // 指令受理状态已在链式赋值里用 `operationStatusLabel` 写过（见上）；
    // 这里不再重复计算 —— 保留注释说明为什么没有第二个入口。
    // 开窗器：舞台在载荷里带 `windowNotice`（关联窗扇缺失 / 行程不可知）；没有就整行收起。
    windowNoticeElement.textContent = (viewModel.item?.windowOpener && viewModel.windowNotice) || ''
    windowNoticeElement.hidden = !windowNoticeElement.textContent
    // 开门器与门磁两组读数都明确且矛盾时才提示。
    doorContactNoticeElement.textContent =
      (isDoorOpenerItem &&
        doorContactMismatchNotice(
          doorPanelInput.doorOpen,
          doorPanelInput.contactOpen ?? null,
          doorPanelInput.momentary && doorPanelInput.waitingForReset,
        )) ||
      ''
    doorContactNoticeElement.hidden = !doorContactNoticeElement.textContent
    // 位置来自「记忆值」而不是设备回报时，滑杆标成 is-remembered，
    // 用户能一眼看出这是上次停的位置、不是实时读数。
    positionOutputElement.classList.toggle('is-remembered', rememberedPosition !== null)
    positionSliderElement.classList.toggle('is-remembered', rememberedPosition !== null)
    positionOutputElement.textContent =
      rememberedPosition !== null
        ? '上次\n' + Math.round(rememberedPosition) + '%'
        : displayPosition === null
          ? '未知'
          : Math.round(displayPosition) + '%'
    setValueTone(
      positionOutputElement,
      rememberedPosition !== null || displayPosition === null ? 'muted' : 'active',
      'number',
    )
    positionOutputElement.title = isAirerItem
      ? '晾杆升降位置，100%为最高'
      : isWindowOpenerItem
        ? '开窗器控制'
        : draftPosition !== null
          ? isDreamCover
            ? '目标整体开合位置预览'
            : '目标开合位置预览'
          : isDreamCover
            ? '整体轨道开合位置：0% 全关，100% 全开'
            : '整体开合位置'
    positionOutputElement.setAttribute(
      'aria-label',
      isAirerItem ? '当前升降位置' : isDreamCover ? '当前整体开合位置' : '当前开合位置',
    )
    positionSliderElement.disabled = !canAdjustSlider()
    !viewModel.editing &&
      deviceState.available &&
      presentation.estimated &&
      !presentation.moving &&
      !(isDreamCover && dreamStateLabel) &&
      (statusElement.textContent = '在线')
    isDreamCover &&
      !viewModel.editing &&
      deviceState.available &&
      !dreamStateLabel &&
      (!deviceState.overallFeedbackAvailable || presentation.awaitingArrival || presentation.estimated) &&
      !presentation.moving &&
      (statusElement.textContent = '在线')
    // 主滑杆只控制整体轨道：梦幻帘没有独立叶片通道时，用 title 说明叶片控制不可用的原因。
    positionSliderElement.title =
      isDreamCover && !hasNativeTiltCapability() ? '此设备未提供独立叶片角度通道，仅支持整体开合' : ''
    for (const { button: actionButton, service: actionService, capability: capability } of actionButtons) {
      actionButton.children[0].textContent =
        actionService === 'stop_cover'
          ? isDoorOpenerItem
            ? '停止'
            : '暂停'
          : isDoorOpenerItem
            ? actionService === 'open_cover'
              ? '开门'
              : '关门'
            : isAirerItem
              ? actionService === 'open_cover'
                ? '上升'
                : '下降'
              : isDreamCover
                ? actionService === 'open_cover'
                  ? '开启'
                  : '关闭'
                : actionService === 'open_cover'
                  ? '打开'
                  : '关闭'
      actionButton.hidden = isDoorOpenerItem && !(deviceState as any)[capability]
      actionButton.title = isDreamCover
        ? '整体' + actionButton.children[0].textContent
        : actionButton.children[0].textContent
      actionButton.setAttribute('aria-label', actionButton.title)
      actionButton.disabled = !canControl() || !(deviceState as any)[capability]
      const isActiveAction = !!(pendingIntent && !pendingIntent.confirmed && pendingIntent.service === actionService)
      actionButton.setAttribute('aria-busy', String(isActiveAction))
      actionButton.classList.toggle(
        'is-active',
        (actionService === 'open_cover' && presentation.opening) ||
          (actionService === 'close_cover' && presentation.closing),
      )
    }
    const pendingFeedback = airerPendingFeedbackMessage(),
      // 梦幻帘叶片通道说明已收进「叶片角度」分区内，底部反馈只保留错误 / 指令等待态。
      feedbackMessage = viewModel.error || errorText || pendingFeedback || ''
    feedbackElement.textContent = feedbackMessage
    feedbackElement.hidden = !feedbackMessage
    feedbackElement.classList.toggle('is-error', !!(viewModel.error || errorText))
    rootElement.setAttribute(
      'aria-busy',
      String(!!(viewModel.presentation ? viewModel.presentation.preview : pendingIntent && !pendingIntent.confirmed)),
    )
    syncSlider()
    syncTiltSection()
    const lightExtra =
        viewModel.item?.extraControls?.find(
          (extraControl: any) =>
            extraControl?.domain === 'light' || String(extraControl?.entityId || '').startsWith('light.'),
        ) || null,
      lightStateEntry = lightExtra?.entityId
        ? viewModel.states?.[lightExtra.entityId] ||
          (viewModel.states instanceof Map ? viewModel.states.get(lightExtra.entityId) : null)
        : null,
      lightStateValue = String(lightStateEntry?.newState?.state ?? lightStateEntry?.state ?? '').toLowerCase(),
      lightAttributes = lightStateEntry?.newState?.attributes ?? lightStateEntry?.attributes ?? null,
      lightKelvin = Number(lightAttributes?.color_temp_kelvin ?? lightAttributes?.color_temp),
      lightTemperatureRatio =
        Number.isFinite(lightKelvin) && lightKelvin > 0 ? Math.max(0, Math.min(1, (lightKelvin - 2000) / 4500)) : null
    lastVisualState = {
      kind: isAirerItem ? 'airer' : 'cover',
      dream: isDreamCover,
      on: visualOn,
      available: !!deviceState.available,
      disabled: !canControl(),
      interactive: canControl(),
      busy: !!(pendingIntent && !pendingIntent.confirmed) || !!viewModel.presentation?.preview,
      label: titleElement.textContent || (isAirerItem ? '晾衣架' : '窗帘'),
      position: visualRailPosition,
      tiltPosition: visualTiltPosition,
      moving: visualMoving,
      coverDirection: viewModel.item?.coverDirection || viewModel.item?.direction || 'split',
      lightOn: lightStateValue === 'on',
      lightTemperature: lightTemperatureRatio,
    }
    deviceVisual.sync(lastVisualState)
  }
  function update(nextViewModel: CoverPanelViewModel = {}) {
    if (isDisposed) return
    const nextEntityId = nextViewModel.item?.entityId || ''
    ;(nextEntityId !== deviceState.entityId || nextViewModel.item?.id !== viewModel.item?.id) &&
      (isDragging && onPreview(viewModel.item?.entityId, null, viewModel.item),
      instanceId++,
      (isRailUnconfirmed = false),
      clearPendingIntent(),
      purifierExtrasController.resetActions(),
      (doorSwitchPending = null),
      (draftPosition = null),
      (draftTiltPosition = null),
      (isDragging = false),
      (errorText = ''),
      (stateRevision = 0),
      (stateSignature = ''))
    ;(['switchMode', 'switchOpenState'].some(
      (switchKey) => nextViewModel.item?.[switchKey] !== viewModel.item?.[switchKey],
    ) ||
      nextViewModel.item?.doorOpener !== viewModel.item?.doorOpener ||
      nextViewModel.editing !== viewModel.editing ||
      nextViewModel.item?.modelAvailable !== viewModel.item?.modelAvailable) &&
      (doorSwitchPending = null)
    const previousState = deviceState
    viewModel = nextViewModel
    extrasPanelElement.hidden = !nextViewModel.item?.airer || !nextViewModel.item?.extraControls?.length
    purifierExtrasController.update({
      item: {
        ...nextViewModel.item,
        extraControls: nextViewModel.item?.airer ? nextViewModel.item.extraControls : [],
      },
      states: nextViewModel.states || {},
      editing: nextViewModel.editing,
      numberFormats: nextViewModel.numberFormats || {},
      catalogContext: popupCatalogContext(nextViewModel),
    })
    deviceState =
      nextViewModel.state?.entityId === nextEntityId && typeof nextViewModel.state?.positionKnown == 'boolean'
        ? nextViewModel.state
        : coverState(nextEntityId, nextViewModel.state, nextViewModel.item)
    nextViewModel.item?.airer && (deviceState = airerState(deviceState, nextViewModel.item))
    doorSwitchPending &&
      !doorSwitchPending.sending &&
      doorSwitchConfirmed(doorSwitchPending, readDoorSwitchStatus()) &&
      clearDoorSwitchPending()
    ;(errorText === AIRER_NO_FEEDBACK_MESSAGE || errorText === RANGE_NO_FEEDBACK_MESSAGE) &&
      deviceState.available &&
      (deviceState.moving || deviceState.position !== previousState.position) &&
      (errorText = '')
    deviceState.overallFeedbackAvailable &&
      (deviceState.position !== previousState.position || deviceState.state !== previousState.state) &&
      (isRailUnconfirmed = false)
    !canAdjustSlider() &&
      isDragging &&
      ((draftPosition = null), (isDragging = false), onPreview(nextEntityId, null, viewModel.item))
    const nextSignature = JSON.stringify([
      deviceState.state,
      deviceState.position,
      deviceState.raw.updatedAt ?? deviceState.raw.last_updated,
      deviceState.raw.lastChanged ?? deviceState.raw.last_changed,
    ])
    if (
      (stateSignature !== nextSignature && ((stateSignature = nextSignature), stateRevision++),
      canControl() || ((draftPosition = null), (isDragging = false), clearPendingIntent()),
      // 这里**不能**再要求「没有 presentation」：舞台恒传 presentation（用于补间），
      // 带上这个条件等于把「设备是否真的到位」的确认整条分支关掉。
      pendingIntent && stateRevision > pendingIntent.revision)
    ) {
      const reachedTarget =
          pendingIntent.target !== null &&
          deviceState.position !== null &&
          Math.abs(deviceState.position - pendingIntent.target) <= 0.5,
        stoppedConfirmed = pendingIntent.service === 'stop_cover' && !deviceState.moving,
        openedConfirmed =
          pendingIntent.service === 'open_cover' &&
          deviceState.position === null &&
          deviceState.state === 'open' &&
          pendingIntent.initialState !== 'open',
        settledAfterMove = pendingIntent.confirmed && pendingIntent.wasMoving && !deviceState.moving
      if (reachedTarget || stoppedConfirmed || openedConfirmed || settledAfterMove) clearPendingIntent()
      else {
        if (pendingIntent.target !== null) {
          const expectedDirection =
              pendingIntent.initialPosition === null
                ? pendingIntent.service === 'open_cover'
                  ? 1
                  : pendingIntent.service === 'close_cover'
                    ? -1
                    : 0
                : Math.sign(pendingIntent.target - pendingIntent.initialPosition),
            movedAlongDirection =
              expectedDirection !== 0 &&
              deviceState.position !== null &&
              pendingIntent.initialPosition !== null &&
              (deviceState.position - pendingIntent.initialPosition) * expectedDirection > 0.5,
            stateFlippedInDirection =
              deviceState.state !== pendingIntent.initialState &&
              ((expectedDirection > 0 && deviceState.opening) || (expectedDirection < 0 && deviceState.closing))
          ;(movedAlongDirection || stateFlippedInDirection) &&
            ((pendingIntent.confirmed = true),
            intentTimeoutId !== null && clearTimeout(intentTimeoutId),
            (intentTimeoutId = null))
          pendingIntent.confirmed && deviceState.moving && (pendingIntent.wasMoving = true)
        }
      }
    }
    isDragging || (draftPosition = null)
    render()
  }
  function dispose() {
    isDisposed ||
      ((isDisposed = true),
      isDragging && onPreview(viewModel.item?.entityId, null, viewModel.item),
      instanceId++,
      clearPendingIntent(),
      clearDoorSwitchPending(),
      releaseFeedback(),
      ownFeedbackSlot?.dispose?.(),
      purifierExtrasController.dispose(),
      deviceVisual.dispose(),
      replaceChildren(rootElement))
  }
  return (
    render(),
    {
      root: rootElement,
      update: update,
      dispose: dispose,
      setVisible(nextVisible: any) {
        purifierExtrasController.setVisible(!!nextVisible)
      },
      deactivate() {
        draftTiltPosition = null
        tiltTicketCounter++
        isDragging ? cancelPreview() : syncTiltSection()
      },
    }
  )
}
