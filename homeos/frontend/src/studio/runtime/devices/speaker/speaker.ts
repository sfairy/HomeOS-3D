import { televisionTime, televisionState } from '../television/television'
import { mediaContentKey } from '@/studio/renderer/media-playback'
import { subscribeSharedClock } from '@/studio/renderer/controls/date-time-runtime'
import { domElement } from '@/studio/shared/util/dom'
import { syncHtmlRangeProgress } from '@/studio/shared/util/range-progress'
import { resolveMediaStatusTone, setValueTone } from '@/studio/runtime/devices/device/semantic-resolver'
import { createStageDeviceVisual } from '../../core/stage-device-visual'
import { createPopupFeedback } from '@/studio/shared/util/popup-feedback'
import { enhancePopupSelects } from '@/studio/shared/util/select-picker'
import { DEVICE_STATUS_NORMAL_COLOR } from '../device/device-primitives'
import { buildBindingIndex } from '../../shared/binding-index'

/** 音响造型（`speaker-models.js`）。设备种类仍是 speaker，模型类型有三种。 */
const SPEAKER_MODELS = Object.freeze({
  speaker: Object.freeze({ label: '智能音响', height: 0.2336 }),
  soundbar: Object.freeze({ label: '长条音响', height: 0.08 }),
  'tower-speaker': Object.freeze({ label: '立式音响', height: 0.97 }),
})

type SpeakerModelType = keyof typeof SPEAKER_MODELS

export const SPEAKER_MODEL_TYPES: readonly SpeakerModelType[] = Object.freeze(
  Object.keys(SPEAKER_MODELS) as SpeakerModelType[],
)

export function speakerModelProfile(modelType: string | undefined) {
  if (!modelType || !Object.hasOwn(SPEAKER_MODELS, modelType)) return undefined
  return SPEAKER_MODELS[modelType as SpeakerModelType]
}

export function createSpeakerPanel({
  onControl: sendCommand = async (_commandArgs: any) => {},
  fetchMedia: fetchMedia = (fetchUrl: any, fetchInit: any) => fetch(fetchUrl, fetchInit),
  /** 宿主已经装好的反馈聚合区（`createPopupFeedback` 实例）；缺省时面板自建。 */
  feedbackSlot: hostFeedbackSlot = undefined as any,
} = {}) {
  const createElement = (tagName: any, className = '', labelText = '') =>
      domElement(document, tagName, className, labelText),
    panelElement = createElement('div', 'i3d-television-panel i3d-speaker-panel')
  panelElement.hidden = true
  const headingElement = createElement('div', 'i3d-nas-heading i3d-popup-heading'),
    titleElement = createElement('h3'),
    statusElement = createElement('span', 'i3d-tv-status'),
    headingTextElement = createElement('div', 'i3d-popup-heading-text')
  const deviceVisual = createStageDeviceVisual({
    kind: 'speaker',
    onActivate: () => {
      if (!activeEntity || isDisposed) return
      const entityState = speakerState(activeEntity.item, activeEntity.states)
      if (!entityState.available) return
      const effectiveOn = draftPowerOn ?? !!entityState.on
      const targetService = effectiveOn ? 'turn_off' : 'turn_on'
      if (!entityState.supports(targetService)) return
      void executeCommand(targetService)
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
  const contentElement = createElement('div', 'i3d-tv-content'),
    artworkImage = createElement('img', 'i3d-tv-artwork'),
    detailsElement = createElement('div', 'i3d-tv-details'),
    trackTitleElement = createElement('strong'),
    artistElement = createElement('span'),
    albumElement = createElement('span'),
    timeElement = createElement('span', 'i3d-tv-time')
  artworkImage.alt = '正在播放的内容封面'
  artworkImage.hidden = true
  const progressElement = createElement('progress'),
    seekInput = createElement('input', 'hos-range-ui')
  seekInput.type = 'range'
  seekInput.min = '0'
  seekInput.step = '1'
  seekInput.setAttribute('aria-label', '播放进度')
  seekInput.addEventListener('input', () => {
    syncHtmlRangeProgress(seekInput)
    const duration = Number(seekInput.max),
      position = Number(seekInput.value)
    duration > 0 && syncDeviceVisual({ progress: Math.max(0, Math.min(1, position / duration)) })
  })
  detailsElement.append(trackTitleElement, artistElement, albumElement, progressElement, seekInput, timeElement)
  contentElement.append(artworkImage, detailsElement)
  const actionsElement = createElement('div', 'i3d-tv-actions i3d-speaker-actions'),
    settingsElement = createElement('div', 'i3d-speaker-settings'),
    errorElement = createElement('p', 'i3d-tv-error')
  errorElement.setAttribute('role', 'status')
  const bodyElement = createElement('div', 'i3d-popup-body')
  bodyElement.append(contentElement, actionsElement, settingsElement, errorElement)
  panelElement.append(headingElement, bodyElement)
  // 来源 / 音效 / 循环等原生长下拉在缩放弹窗里点不中，统一换成主题化 picker（`speaker-panel.js` 的 `select-picker`）。
  const popupSelects = enhancePopupSelects(panelElement)
  let activeEntity: any = null,
    revisionCount = 0,
    isDisposed = false,
    stopTimelineClock: (() => void) | null = null,
    browseAbortController: any = null,
    breadcrumbPath: any = [],
    artworkUrl = '',
    artworkRetryTimer: any = null,
    artworkFailedUrl = '',
    volumeDraftPercent: number | null = null,
    draftPowerOn: boolean | null = null,
    draftPlaying: boolean | null = null,
    draftTimeoutId: any = null,
    extrasBusy = false
  const clearArtworkRetry = () => {
      artworkRetryTimer !== null && clearTimeout(artworkRetryTimer)
      artworkRetryTimer = null
    },
    /** 以实体当前状态回写音量滑杆与读数；`force` 用于失败回滚即使滑杆仍聚焦也强制复位。 */
    syncVolumeFromEntity = (force = false) => {
      if (!activeEntity) return
      if (!force && document.activeElement === volumeInput) return
      const entityState = speakerState(activeEntity.item, activeEntity.states),
        volumeLevel = entityState.attributes.volume_level,
        volumePercent = Number.isFinite(volumeLevel) ? Math.round(Number(volumeLevel) * 100) : null
      volumeInput.value = String(volumePercent ?? 0)
      volumeDraftPercent = null
      syncHtmlRangeProgress(volumeInput)
      volumeValue.textContent = volumePercent === null ? '—' : volumePercent + '%'
      setValueTone(
        volumeValue,
        volumePercent === null ? 'muted' : entityState.attributes.is_volume_muted === true ? 'muted' : 'active',
        'number',
      )
      const draftVolume = Math.max(0, Math.min(1, (volumePercent ?? 0) / 100))
      syncDeviceVisual({
        volume: draftVolume,
        level: draftVolume,
        intensity: Math.max(0.25, draftVolume),
      })
    }
  // 媒体错误统一走弹窗反馈聚合区（`speaker-panel.js`）。
  const ownFeedbackSlot = hostFeedbackSlot ? null : createPopupFeedback({ element: panelElement }),
    feedbackSlot = hostFeedbackSlot || ownFeedbackSlot,
    releaseFeedback = feedbackSlot.attach(errorElement, {
      source: () => activeEntity?.item?.entityId || '',
      label: () => titleElement.textContent || '',
    })
  const SPEAKER_VOLUME_FEEDBACK_TIMEOUT_MS = 10_000
  let volumeFeedbackToken: Record<string, any> | null = null,
    volumeFeedbackTimer: any = null
  const clearVolumeFeedback = () => {
      volumeFeedbackTimer !== null && clearTimeout(volumeFeedbackTimer)
      volumeFeedbackTimer = null
      volumeFeedbackToken = null
    },
    commitVolumeFeedback = (percent: number, messageElement: any) => {
      clearVolumeFeedback()
      volumeFeedbackToken = { value: percent }
      volumeFeedbackTimer = setTimeout(() => {
        volumeFeedbackTimer = null
        if (isDisposed || volumeFeedbackToken === null) return
        volumeFeedbackToken = null
        messageElement.textContent = '设备未响应，请重试。'
        // 超时同样回滚未回显的草稿音量，避免滑杆永久停留在未生效值。
        volumeDraftPercent = null
        syncVolumeFromEntity(true)
      }, SPEAKER_VOLUME_FEEDBACK_TIMEOUT_MS)
    },
    readVolumeFeedback = (volumeLevel: any) => {
      if (
        volumeFeedbackToken &&
        Number.isFinite(volumeLevel) &&
        Math.abs(volumeLevel * 100 - volumeFeedbackToken.value) <= 1
      )
        clearVolumeFeedback()
    }
  const controlBindings: any = [],
    pendingCommandMap = new Map(),
    clearVisualDraft = () => {
      draftTimeoutId !== null && clearTimeout(draftTimeoutId)
      draftTimeoutId = null
      draftPowerOn = null
      draftPlaying = null
    },
    armVisualDraftTimeout = () => {
      draftTimeoutId !== null && clearTimeout(draftTimeoutId)
      draftTimeoutId = setTimeout(() => {
        draftTimeoutId = null
        draftPowerOn = null
        draftPlaying = null
        isDisposed || renderPanel()
      }, 8000)
    },
    resolveServiceGroup = (serviceName: any) =>
      ['media_play', 'media_pause', 'media_stop'].includes(serviceName)
        ? 'playback'
        : ['volume_set', 'volume_up', 'volume_down'].includes(serviceName)
          ? 'volume'
          : ['turn_on', 'turn_off'].includes(serviceName)
            ? 'power'
            : serviceName,
    isServicePending = (checkedService: any) => pendingCommandMap.has(resolveServiceGroup(checkedService)),
    visualBusyNow = () =>
      pendingCommandMap.size > 0 ||
      !!browseAbortController ||
      isServicePending('turn_on') ||
      isServicePending('turn_off') ||
      extrasBusy,
    isControlDisabled = (stateSnapshot: any, guardService: any = null) =>
      !activeEntity ||
      activeEntity.editing ||
      !stateSnapshot.available ||
      (guardService && isServicePending(guardService))
  async function executeCommand(
    targetService: any,
    serviceData: Record<string, any> = {},
    messageElement = errorElement,
  ) {
    if (!activeEntity || isDisposed || activeEntity.editing) return
    const serviceGroup = resolveServiceGroup(targetService)
    // 电源组允许反向连点；同向重复则忽略
    if (isServicePending(targetService)) {
      if (serviceGroup !== 'power') return
      const wantOn = targetService === 'turn_on'
      if (draftPowerOn !== null && draftPowerOn === wantOn) return
    }
    const commandSpec = speakerCommand(activeEntity.item, activeEntity.states, targetService, serviceData)
    if (!commandSpec.enabled) return
    const revisionAtStart = revisionCount,
      pendingToken: Record<string, any> = {}
    targetService === 'turn_on'
      ? ((draftPowerOn = true), armVisualDraftTimeout())
      : targetService === 'turn_off'
        ? ((draftPowerOn = false), (draftPlaying = false), armVisualDraftTimeout())
        : targetService === 'media_play'
          ? ((draftPlaying = true), (draftPowerOn = true), armVisualDraftTimeout())
          : (targetService === 'media_pause' || targetService === 'media_stop') &&
            ((draftPlaying = false), armVisualDraftTimeout())
    pendingCommandMap.set(serviceGroup, pendingToken)
    messageElement.textContent = ''
    targetService === 'volume_set' &&
      Number.isFinite(Number(serviceData.volume_level)) &&
      commitVolumeFeedback(Number(serviceData.volume_level) * 100, messageElement)
    renderPanel()
    try {
      return (await sendCommand(commandSpec.command), !isDisposed && revisionAtStart === revisionCount)
    } catch (controlError: any) {
      return (
        revisionAtStart === revisionCount &&
          !isDisposed &&
          (clearVisualDraft(),
          clearVolumeFeedback(),
          (messageElement.textContent = controlError?.message || '媒体控制失败，请重试。')),
        false
      )
    } finally {
      revisionAtStart === revisionCount &&
        !isDisposed &&
        (pendingCommandMap.get(serviceGroup) === pendingToken && pendingCommandMap.delete(serviceGroup), renderPanel())
    }
  }
  function createControlButton(
    buttonLabel: any,
    controlService: any,
    payloadBuilder: any = null,
    hostElement = actionsElement,
  ) {
    const controlButton = createElement('button', '', buttonLabel)
    return (
      (controlButton.type = 'button'),
      controlButton.addEventListener('click', () => {
        const buttonState = speakerState(activeEntity.item, activeEntity.states)
        executeCommand(
          typeof controlService == 'function' ? controlService(buttonState) : controlService,
          payloadBuilder ? payloadBuilder(buttonState) : {},
        )
      }),
      hostElement.append(controlButton),
      controlBindings.push({
        element: controlButton,
        service: controlService,
      }),
      controlButton
    )
  }
  const powerActionsElement = createElement('div', 'i3d-popup-power-actions is-visual-replaced')
  headingElement.append(powerActionsElement)
  createControlButton('开机', 'turn_on', null, powerActionsElement).className = 'i3d-tv-power'
  createControlButton('关机', 'turn_off', null, powerActionsElement).className = 'i3d-tv-power'
  createControlButton('上一首', 'media_previous_track')
  const playPauseButton = createControlButton('播放', (playbackState: any) =>
    playbackState.playing ? 'media_pause' : 'media_play',
  )
  createControlButton('下一首', 'media_next_track')
  createControlButton('停止', 'media_stop')
  const volumeContainer = createElement('div', 'i3d-speaker-volume'),
    volumeHead = createElement('div', 'i3d-volume-head'),
    volumeLabel = createElement('span', 'i3d-volume-label', '音量'),
    volumeValue = createElement('span', 'i3d-volume-value', ''),
    volumeControls = createElement('div', 'i3d-volume-controls')
  volumeHead.append(volumeLabel, volumeValue)
  volumeContainer.append(volumeHead, volumeControls)
  settingsElement.append(volumeContainer)
  const volumeField = createElement('label', 'i3d-speaker-field i3d-volume-slider'),
    volumeInput = createElement('input', 'i3d-control-range')
  volumeInput.type = 'range'
  volumeInput.min = '0'
  volumeInput.max = '100'
  volumeInput.step = '1'
  volumeInput.setAttribute('aria-label', '音量')
  volumeField.append(volumeInput)
  volumeControls.append(volumeField)
  controlBindings.push({
    element: volumeField,
    input: volumeInput,
    service: 'volume_set',
  })
  volumeInput.addEventListener('input', () => {
    volumeDraftPercent = Math.round(Number(volumeInput.value))
    syncHtmlRangeProgress(volumeInput), (volumeValue.textContent = volumeDraftPercent + '%')
    setValueTone(volumeValue, 'active', 'number')
    const draftVolume = Math.max(0, Math.min(1, (Number(volumeInput.value) || 0) / 100))
    syncDeviceVisual({
      volume: draftVolume,
      level: draftVolume,
      intensity: Math.max(0.25, draftVolume),
    })
  })
  // 聚焦期间实体回写由 update/renderPanel 暂缓；失焦且无未决草稿时重新对齐实体值。
  volumeInput.addEventListener('blur', () => {
    if (isServicePending('volume_set') || volumeDraftPercent !== null) return
    syncVolumeFromEntity(true)
    renderPanel()
  })
  volumeInput.addEventListener('change', () => {
    const targetPercent = Math.round(Number(volumeInput.value))
    volumeDraftPercent = targetPercent
    void executeCommand('volume_set', {
      volume_level: targetPercent / 100,
    }).then((succeeded) => {
      // 失败回滚：滑杆此时可能仍聚焦，强制写回实体音量，避免停在失败值。
      if (!succeeded && !isDisposed) {
        syncVolumeFromEntity(true)
        renderPanel()
      }
    })
  })
  seekInput.addEventListener(
    'change',
    () =>
      void executeCommand('media_seek', {
        seek_position: Number(seekInput.value),
      }),
  )
  const volumeActions = createElement('div', 'i3d-speaker-actions')
  volumeControls.append(volumeActions)
  const volumeDownButton = createControlButton('音量−', 'volume_down', null, volumeActions),
    volumeUpButton = createControlButton('音量＋', 'volume_up', null, volumeActions),
    muteButton = createControlButton(
      '静音',
      'volume_mute',
      (muteState: any) => ({
        is_volume_muted: muteState.attributes.is_volume_muted !== true,
      }),
      volumeControls,
    ),
    shuffleButton = createControlButton(
      '随机播放',
      'shuffle_set',
      (shuffleState: any) => ({
        shuffle: shuffleState.attributes.shuffle !== true,
      }),
      settingsElement,
    ),
    selectControls: any = []
  for (const [fieldLabel, fieldService, attributeName, choicesAttribute] of [
    ['来源', 'select_source', 'source', 'source_list'],
    ['音效', 'select_sound_mode', 'sound_mode', 'sound_mode_list'],
    ['循环', 'repeat_set', 'repeat', null],
  ]) {
    const controlField = createElement('label', 'i3d-speaker-field'),
      selectElement = createElement('select')
    controlField.append(createElement('span', '', fieldLabel!), selectElement)
    settingsElement.append(controlField)
    selectElement.setAttribute('aria-label', fieldLabel)
    selectElement.addEventListener(
      'change',
      () =>
        void executeCommand(fieldService, {
          [attributeName as string]: selectElement.value,
        }),
    )
    selectControls.push({
      select: selectElement,
      attribute: attributeName,
      choices: choicesAttribute,
      signature: '',
    })
    controlBindings.push({
      element: controlField,
      input: selectElement,
      service: fieldService,
    })
  }
  const browseButton = createElement('button', 'i3d-speaker-browse'),
    backButton = createElement('button', '', '返回上级'),
    libraryHeading = createElement('h3', '', '媒体库'),
    mediaListElement = createElement('div', 'i3d-speaker-media-list')
  browseButton.title = '浏览媒体'
  browseButton.setAttribute('aria-label', '浏览媒体')
  browseButton.innerHTML =
    '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5h10M4 10h10M4 15h5M17 18V5l4-1v4l-4 1"/><ellipse cx="14" cy="18" rx="3" ry="2.5"/></svg>'
  contentElement.append(browseButton)
  const mediaDialog = createElement('dialog', 'i3d-speaker-media-dialog'),
    mediaHeadingElement = createElement('div', 'i3d-speaker-media-heading'),
    closeButton = createElement('button', '', '关闭'),
    reloadButton = createElement('button', '', '重新加载'),
    playCurrentButton = createElement('button', '', '播放当前内容'),
    mediaToolbarElement = createElement('div', 'i3d-speaker-media-toolbar'),
    mediaErrorElement = createElement('p', 'i3d-tv-error')
  mediaDialog.setAttribute('aria-label', '选择播放媒体')
  mediaErrorElement.setAttribute('role', 'status')
  closeButton.setAttribute('aria-label', '关闭媒体库')
  for (const actionButton of [browseButton, backButton, closeButton, reloadButton, playCurrentButton])
    actionButton.type = 'button'
  backButton.hidden = playCurrentButton.hidden = true
  mediaHeadingElement.append(libraryHeading, closeButton)
  mediaToolbarElement.append(backButton, reloadButton, playCurrentButton)
  mediaDialog.append(mediaHeadingElement, mediaToolbarElement, mediaListElement, mediaErrorElement)
  panelElement.append(mediaDialog)
  let currentLibrary: any = null
  function closeLibrary() {
    abortBrowse()
    mediaDialog.open && mediaDialog.close()
    mediaListElement.replaceChildren()
    mediaErrorElement.textContent = ''
    activeEntity && !isDisposed && renderPanel()
  }
  closeButton.addEventListener('click', closeLibrary)
  mediaDialog.addEventListener('keydown', (keyEvent: any) => {
    keyEvent.key === 'Escape' && (keyEvent.preventDefault(), keyEvent.stopPropagation(), closeLibrary())
  })
  mediaDialog.addEventListener('cancel', (cancelEvent: any) => {
    cancelEvent.preventDefault(), closeLibrary()
  })
  mediaDialog.addEventListener('close', () => {
    mediaDialog.open || abortBrowse()
  })
  browseButton.addEventListener('click', () => {
    !activeEntity ||
      isDisposed ||
      activeEntity.editing ||
      !speakerState(activeEntity.item, activeEntity.states).available ||
      (mediaDialog.open || (mediaDialog.showModal(), mediaDialog.focus({ preventScroll: true })),
      loadMediaLibrary(null, []))
  })
  backButton.addEventListener('click', () => {
    const parentBreadcrumbPath = breadcrumbPath.slice(0, -1)
    loadMediaLibrary(parentBreadcrumbPath.at(-1) || null, parentBreadcrumbPath.slice(0, -1))
  })
  reloadButton.addEventListener(
    'click',
    () => void loadMediaLibrary(breadcrumbPath.at(-1) || null, breadcrumbPath.slice(0, -1)),
  )
  async function playMedia(mediaItem: any) {
    ;(await executeCommand(
      'play_media',
      {
        media_content_id: mediaItem.media_content_id,
        media_content_type: mediaItem.media_content_type,
      },
      mediaErrorElement,
    )) && closeLibrary()
  }
  playCurrentButton.addEventListener('click', () => {
    currentLibrary && playMedia(currentLibrary)
  })
  function abortBrowse() {
    browseAbortController?.abort()
    browseAbortController = null
  }
  async function loadMediaLibrary(folderItem: any, ancestorTrail: any) {
    if (
      !activeEntity ||
      isDisposed ||
      activeEntity.editing ||
      !speakerState(activeEntity.item, activeEntity.states).available
    )
      return
    abortBrowse()
    const abortController = new AbortController()
    browseAbortController = abortController
    const revisionBeforeLoad = revisionCount
    mediaErrorElement.textContent = ''
    mediaListElement.replaceChildren()
    libraryHeading.textContent = '正在加载…'
    playCurrentButton.hidden = true
    renderPanel()
    try {
      const response = await fetchMedia('/api/v1/ha/media/browse', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'content-type': 'application/json',
          },
          signal: abortController.signal,
          body: JSON.stringify({
            playerLibrary: true,
            entityId: activeEntity.item.entityId,
            mediaContentId: folderItem?.media_content_id || '',
            mediaContentType: folderItem?.media_content_type || '',
          }),
        }),
        responseBody = await response.json()
      if (!response.ok || responseBody.ok === false)
        throw new Error(responseBody.detail || responseBody.error || '媒体库加载失败')
      if (isDisposed || revisionBeforeLoad !== revisionCount || abortController.signal.aborted) return
      const libraryResult = responseBody.result || {}
      currentLibrary = libraryResult
      playCurrentButton.hidden =
        !libraryResult.can_play || !speakerState(activeEntity.item, activeEntity.states).supports('play_media')
      breadcrumbPath = folderItem ? [...ancestorTrail, folderItem] : []
      backButton.hidden = breadcrumbPath.length === 0
      libraryHeading.textContent = libraryResult.title || '媒体库'
      for (const libraryItem of libraryResult.children || []) {
        const mediaRow = createElement('div', 'i3d-speaker-media-row')
        if (
          (mediaRow.append(createElement('span', '', libraryItem.title || libraryItem.media_content_id || '媒体')),
          libraryItem.can_expand)
        ) {
          const openButton = createElement('button', '', '打开')
          openButton.type = 'button'
          openButton.onclick = () => void loadMediaLibrary(libraryItem, breadcrumbPath)
          mediaRow.append(openButton)
        }
        if (libraryItem.can_play && speakerState(activeEntity.item, activeEntity.states).supports('play_media')) {
          const libraryItemPlayButton = createElement('button', '', '播放')
          libraryItemPlayButton.type = 'button'
          libraryItemPlayButton.onclick = () => void playMedia(libraryItem)
          mediaRow.append(libraryItemPlayButton)
        }
        mediaListElement.append(mediaRow)
      }
      mediaListElement.childElementCount || mediaListElement.append(createElement('p', '', '暂无可浏览的媒体'))
    } catch (browseError: any) {
      revisionBeforeLoad === revisionCount &&
        !isDisposed &&
        !abortController.signal.aborted &&
        ((libraryHeading.textContent = '媒体库'),
        (mediaErrorElement.textContent = browseError?.message || '媒体库加载失败，请重试。'))
    } finally {
      browseAbortController === abortController && ((browseAbortController = null), activeEntity && renderPanel())
    }
  }
  /** 只刷新进度条与时间文本。播放时 ``position`` 是按 ``media_position_updated_at`` 推算的，必须每秒重算；但整面板 ``renderPanel`` 会把标题、封面、每个按钮、下拉选项都重写一遍 —— 每秒一次的定时器只需要走这一小段。 */
  function renderTimeline(entityState: any) {
    const hasTimeline = entityState.duration !== null && entityState.position !== null
    progressElement.hidden = !hasTimeline || entityState.supports('media_seek')
    seekInput.hidden = !hasTimeline || !entityState.supports('media_seek')
    timeElement.hidden = !hasTimeline
    progressElement.max = seekInput.max = entityState.duration || 1
    progressElement.value = entityState.position || 0
    document.activeElement !== seekInput && (seekInput.value = entityState.position || 0)
    syncHtmlRangeProgress(seekInput)
    seekInput.disabled = isControlDisabled(entityState, 'media_seek') || !entityState.on
    timeElement.textContent = televisionTime(entityState.position) + ' / ' + televisionTime(entityState.duration)
    setValueTone(timeElement, hasTimeline ? 'neutral' : 'muted', 'timestamp')
    const timelineProgress =
      hasTimeline && Number(entityState.duration) > 0
        ? Math.max(0, Math.min(1, (Number(entityState.position) || 0) / Number(entityState.duration)))
        : 0
    syncDeviceVisual({ progress: timelineProgress })
  }
  /** 定时器专用：只按当前实体重算时间轴（面板已隐藏或已销毁时直接跳过）。 */
  function renderTimelineTick() {
    if (!activeEntity || isDisposed || panelElement.hidden) return
    renderTimeline(speakerState(activeEntity.item, activeEntity.states))
  }
  function renderPanel() {
    if (!activeEntity || isDisposed) return
    const entityState = speakerState(activeEntity.item, activeEntity.states)
    panelElement.setAttribute('aria-busy', String(visualBusyNow()))
    if (
      ((titleElement.textContent = entityState.name),
      (titleElement.title = entityState.name),
      (statusElement.textContent = entityState.status),
      (statusElement.title = entityState.status),
      setValueTone(
        statusElement,
        resolveMediaStatusTone(String(entityState.status || ''), entityState.available, entityState.on),
        'state',
      ),
      (trackTitleElement.textContent = entityState.on ? entityState.title : entityState.status),
      (artistElement.textContent = entityState.artist),
      (albumElement.textContent = entityState.album),
      (artistElement.hidden = !entityState.artist),
      (albumElement.hidden = !entityState.album),
      artworkUrl !== entityState.artwork)
    ) {
      clearArtworkRetry()
      artworkFailedUrl = ''
      artworkUrl = entityState.artwork
      artworkImage.hidden = true
      const artworkRevision = revisionCount,
        artworkCandidate = entityState.artwork
      artworkImage.onload = () => {
        !isDisposed &&
          artworkRevision === revisionCount &&
          activeEntity &&
          artworkUrl === artworkCandidate &&
          (clearArtworkRetry(), (artworkFailedUrl = ''), (artworkImage.hidden = false))
      }
      artworkImage.onerror = () => {
        artworkImage.hidden = true
        if (isDisposed || artworkUrl !== artworkCandidate) return
        artworkFailedUrl = artworkCandidate
        clearArtworkRetry()
        // 封面失败不永久缓存该 URL：4s 后清空记录并重试，避免封面一次失败后永久消失。
        artworkRetryTimer = setTimeout(() => {
          artworkRetryTimer = null
          if (isDisposed || artworkFailedUrl !== artworkCandidate || artworkUrl !== artworkCandidate) return
          artworkUrl = ''
          artworkFailedUrl = ''
          if (!panelElement.hidden) renderPanel()
        }, 4000)
      }
      artworkCandidate ? (artworkImage.src = artworkCandidate) : artworkImage.removeAttribute('src')
    }
    playPauseButton.textContent = entityState.playing ? '暂停' : '播放'
    for (const controlBinding of controlBindings) {
      const resolvedService =
        typeof controlBinding.service == 'function' ? controlBinding.service(entityState) : controlBinding.service
      controlBinding.element.hidden = !entityState.supports(resolvedService)
      ;(controlBinding.input || controlBinding.element).setAttribute(
        'aria-busy',
        String(isServicePending(resolvedService)),
      )
      ;(controlBinding.input || controlBinding.element).disabled =
        isControlDisabled(entityState, resolvedService) ||
        !speakerCommand(activeEntity.item, activeEntity.states, resolvedService).enabled
    }
    volumeDownButton.hidden ||= entityState.supports('volume_set')
    volumeUpButton.hidden ||= entityState.supports('volume_set')
    volumeActions.hidden = volumeDownButton.hidden && volumeUpButton.hidden
    volumeHead.hidden = volumeField.hidden && volumeActions.hidden
    volumeContainer.hidden = volumeField.hidden && volumeActions.hidden && muteButton.hidden
    settingsElement.hidden = ![
      'volume_set',
      'volume_up',
      'volume_down',
      'volume_mute',
      'shuffle_set',
      'select_source',
      'select_sound_mode',
      'repeat_set',
    ].some((supportedService) => entityState.supports(supportedService))
    renderTimeline(entityState)
    const volumeLevel = entityState.attributes.volume_level
    readVolumeFeedback(volumeLevel)
    if (
      volumeDraftPercent !== null &&
      Number.isFinite(volumeLevel) &&
      Math.abs(Number(volumeLevel) * 100 - volumeDraftPercent) <= 1
    )
      volumeDraftPercent = null
    if (volumeDraftPercent === null && document.activeElement !== volumeInput) syncVolumeFromEntity(true)
    if (volumeDraftPercent === null) {
      volumeInput.value = Number.isFinite(volumeLevel) ? String(Math.round(Number(volumeLevel) * 100)) : '0'
      syncHtmlRangeProgress(volumeInput)
      volumeValue.textContent = Number.isFinite(volumeLevel) ? Math.round(Number(volumeLevel) * 100) + '%' : '—'
    }
    setValueTone(
      volumeValue,
      Number.isFinite(volumeLevel) ? (entityState.attributes.is_volume_muted === true ? 'muted' : 'active') : 'muted',
      'number',
    )
    muteButton.textContent = entityState.attributes.is_volume_muted === true ? '取消静音' : '静音'
    muteButton.setAttribute('aria-pressed', String(entityState.attributes.is_volume_muted === true))
    shuffleButton.setAttribute('aria-pressed', String(entityState.attributes.shuffle === true))
    for (const selectControl of selectControls) {
      const choiceValues = selectControl.choices
          ? entityState.attributes[selectControl.choices] || []
          : ['off', 'all', 'one'],
        choiceSignature = JSON.stringify(choiceValues)
      if (selectControl.signature !== choiceSignature) {
        selectControl.signature = choiceSignature
        selectControl.select.replaceChildren()
        for (const choiceValue of choiceValues) {
          if (typeof choiceValue != 'string') continue
          const optionElement = createElement(
            'option',
            '',
            selectControl.attribute === 'repeat'
              ? {
                  off: '关闭循环',
                  all: '列表循环',
                  one: '单曲循环',
                }[choiceValue]
              : choiceValue,
          )
          optionElement.value = choiceValue
          selectControl.select.append(optionElement)
        }
      }
      selectControl.select.value = entityState.attributes[selectControl.attribute] || ''
      selectControl.select.disabled ||= choiceValues.length === 0
    }
    browseButton.hidden = !entityState.supports('browse_media')
    browseButton.disabled = isControlDisabled(entityState) || !!browseAbortController
    !entityState.supports('browse_media') && mediaDialog.open && closeLibrary()
    for (const mediaButton of [backButton, reloadButton, ...mediaListElement.querySelectorAll('button')])
      mediaButton.disabled =
        isControlDisabled(entityState) ||
        !!browseAbortController ||
        (mediaButton.textContent === '播放' && isServicePending('play_media'))
    playCurrentButton.disabled = isControlDisabled(entityState, 'play_media') || !!browseAbortController
    mediaDialog.setAttribute('aria-busy', String(!!browseAbortController))
    !entityState.playing && stopTimelineClock !== null && (stopTimelineClock(), (stopTimelineClock = null))
    entityState.playing &&
      stopTimelineClock === null &&
      !panelElement.hidden &&
      (stopTimelineClock = subscribeSharedClock(renderTimelineTick, false))
    draftPowerOn !== null && entityState.on === draftPowerOn && (draftPowerOn = null)
    draftPlaying !== null && entityState.playing === draftPlaying && (draftPlaying = null)
    draftPowerOn === null &&
      draftPlaying === null &&
      draftTimeoutId !== null &&
      (clearTimeout(draftTimeoutId), (draftTimeoutId = null))
    const effectiveOn = draftPowerOn ?? !!entityState.on,
      effectivePlaying = draftPlaying ?? !!entityState.playing
    const canTogglePower =
      entityState.available &&
      !activeEntity.editing &&
      (entityState.supports('turn_on') || entityState.supports('turn_off'))
    const draftVolumeCandidate = Number(volumeInput.value) / 100,
      visualVolume = Number.isFinite(draftVolumeCandidate)
        ? Math.max(0, Math.min(1, draftVolumeCandidate))
        : Number.isFinite(volumeLevel)
          ? Math.max(0, Math.min(1, Number(volumeLevel)))
          : 0,
      visualProgress =
        entityState.duration !== null && entityState.position !== null && Number(entityState.duration) > 0
          ? Math.max(0, Math.min(1, (Number(entityState.position) || 0) / Number(entityState.duration)))
          : 0
    lastVisualState = {
      kind: 'speaker',
      on: effectiveOn,
      available: !!entityState.available,
      playing: effectivePlaying,
      busy: visualBusyNow(),
      status: !entityState.available ? 'unknown' : effectiveOn ? (effectivePlaying ? 'normal' : 'idle') : 'off',
      disabled: !canTogglePower,
      interactive: canTogglePower,
      label: entityState.name || '音响',
      artworkUrl: entityState.artwork || null,
      volume: visualVolume,
      level: visualVolume,
      progress: visualProgress,
      intensity: effectivePlaying ? 0.45 + visualVolume * 0.55 : effectiveOn ? 0.35 : 0,
    }
    deviceVisual.sync(lastVisualState)
    popupSelects.sync()
  }
  function resetPanel() {
    revisionCount++
    closeLibrary()
    currentLibrary = null
    pendingCommandMap.clear()
    clearVisualDraft()
    clearVolumeFeedback()
    stopTimelineClock !== null && stopTimelineClock()
    stopTimelineClock = null
    breadcrumbPath = []
    mediaListElement.replaceChildren()
    libraryHeading.textContent = ''
    backButton.hidden = true
    errorElement.textContent = ''
    clearArtworkRetry()
    artworkFailedUrl = ''
    volumeDraftPercent = null
    artworkUrl = ''
    artworkImage.removeAttribute('src')
    artworkImage.hidden = true
  }
  return {
    root: panelElement,
    body: bodyElement,
    update(nextEntity: any) {
      isDisposed ||
        ((activeEntity?.item.id !== nextEntity.item.id || activeEntity?.item.entityId !== nextEntity.item.entityId) &&
          resetPanel(),
        (activeEntity = nextEntity),
        renderPanel())
    },
    setExtrasBusy(nextBusy: any) {
      if (isDisposed) return
      const normalized = !!nextBusy
      if (extrasBusy === normalized) return
      extrasBusy = normalized
      if (!activeEntity) return
      const busy = visualBusyNow()
      panelElement.setAttribute('aria-busy', String(busy))
      syncDeviceVisual({ busy })
    },
    hide() {
      ;(!activeEntity && panelElement.hidden) ||
        ((panelElement.hidden = true),
        panelElement.setAttribute('aria-busy', 'false'),
        (extrasBusy = false),
        resetPanel(),
        (activeEntity = null))
    },
    dispose() {
      isDisposed ||
        (this.hide(),
        (isDisposed = true),
        clearVolumeFeedback(),
        releaseFeedback(),
        ownFeedbackSlot?.dispose?.(),
        popupSelects.dispose(),
        deviceVisual.dispose(),
        panelElement.remove())
    },
  }
}

function speakerRingFrame(playbackState: any, timeMs: any) {
  const breathRatio =
    playbackState === 'playing' ? Math.pow(0.5 - 0.5 * Math.cos((timeMs * Math.PI * 2) / 3200), 1.5) : 0
  return {
    visible: playbackState === 'playing' || playbackState === 'paused',
    brightness: playbackState === 'playing' ? 0.035 + 0.965 * breathRatio : playbackState === 'paused' ? 0.12 : 0,
    breath: breathRatio,
    rotation: (timeMs * Math.PI * 2) / 18000,
  }
}
export function createSpeakerRings({
  requestFrame: onRequestFrame = () => {},
  isVisible: isModelInView = (_target: any) => true,
}: {
  requestFrame?: (...args: any[]) => any
  isVisible?: (target: any) => boolean
} = {}) {
  let previousRoot: any,
    previousRevision: any,
    ringEntries: any = [],
    isDisposed = false,
    isAnimating = false
  const reducedMotionQuery =
      globalThis.matchMedia?.('(prefers-reduced-motion: reduce)') ??
      globalThis.window?.matchMedia?.('(prefers-reduced-motion: reduce)'),
    handleReducedMotionChange = () => {
      isDisposed || onRequestFrame()
    }
  reducedMotionQuery?.addEventListener?.('change', handleReducedMotionChange)
  const isModelVisible = (startObject: any) => {
      for (let ancestorObject = startObject; ancestorObject; ancestorObject = ancestorObject.parent) {
        if (ancestorObject.visible === false) return false
        if (ancestorObject === previousRoot) return isModelInView(startObject)
      }
      return false
    },
    hideEntryParts = (ringEntry: any) => {
      for (const entryPart of ringEntry.parts) entryPart.visible = false
    }
  return {
    sync({ root: rootObject, revision: revision, bindings: speakerBindings = [], states: speakerStates = {} }: any) {
      if (!isDisposed) {
        ;(previousRoot !== rootObject || previousRevision !== revision) &&
          (ringEntries.forEach(hideEntryParts),
          (ringEntries = []),
          (previousRoot = rootObject),
          (previousRevision = revision),
          previousRoot?.traverse((speakerModel: any) => {
            if (speakerModel.userData?.environmentModelType !== 'speaker') return
            const speakerParts: any = []
            speakerModel.traverse((ringPartMesh: any) => {
              ;(ringPartMesh.userData?.speakerRing || ringPartMesh.userData?.speakerHalo) &&
                speakerParts.push(ringPartMesh)
            })
            ringEntries.push({
              model: speakerModel,
              parts: speakerParts,
              state: 'off',
            })
          }))
        const findSpeakerBinding = buildBindingIndex(speakerBindings)
        for (const syncEntry of ringEntries) {
          const matchedBinding = findSpeakerBinding(
              syncEntry.model.userData.environmentFloorId,
              syncEntry.model.userData.environmentModelId,
            ),
            ringState =
              matchedBinding && matchedBinding.visible !== false
                ? speakerState(matchedBinding, speakerStates).ring
                : 'off'
          ringState !== syncEntry.state &&
            ((syncEntry.state = ringState), this.tick(performance.now()), onRequestFrame())
        }
      }
    },
    tick(nowMs: any) {
      if (isDisposed) return false
      const isReducedMotion = reducedMotionQuery?.matches === true
      isAnimating = false
      let isDirty = false
      for (const tickEntry of ringEntries) {
        if (!isModelVisible(tickEntry.model)) continue
        const ringFrame = speakerRingFrame(tickEntry.state, isReducedMotion ? 800 : nowMs)
        isAnimating ||= tickEntry.state === 'playing' && !isReducedMotion
        for (const speakerPart of tickEntry.parts) {
          if (
            (speakerPart.visible !== ringFrame.visible && (isDirty = true),
            (speakerPart.visible = ringFrame.visible),
            speakerPart.userData.speakerRing)
          ) {
            speakerPart.material.color.r !== ringFrame.brightness && (isDirty = true)
            speakerPart.material.color.setRGB(ringFrame.brightness, ringFrame.brightness, ringFrame.brightness)
          } else {
            const haloOpacity = speakerPart.userData.speakerHalo * ringFrame.breath
            speakerPart.material.opacity !== haloOpacity && (isDirty = true)
            speakerPart.material.opacity = haloOpacity
          }
          tickEntry.state === 'playing' &&
            !isReducedMotion &&
            (speakerPart.rotation.z !== ringFrame.rotation && (isDirty = true),
            (speakerPart.rotation.z = ringFrame.rotation))
        }
      }
      return ((isDirty || isAnimating) && onRequestFrame(), isAnimating)
    },
    nextDelay() {
      return isAnimating ? 1000 / 30 : Infinity
    },
    dispose() {
      isDisposed ||
        ((isDisposed = true),
        reducedMotionQuery?.removeEventListener?.('change', handleReducedMotionChange),
        ringEntries.forEach(hideEntryParts),
        (ringEntries = []),
        (previousRoot = null),
        (isAnimating = false))
    },
  }
}

import { SPEAKER_FEATURES } from '@/studio/renderer/media-playback'
export function speakerState(entity: any, sourceStates: Record<string, any> = {}, nowMs = Date.now()) {
  const rawState =
      sourceStates instanceof Map ? sourceStates.get(entity.entityId) : (sourceStates as any)[entity.entityId],
    entityState = rawState?.newState || rawState || {},
    attributes = entityState.attributes || {},
    tvState = televisionState(
      {
        ...entity,
        label: entity.label || attributes.friendly_name || '智能音响',
        powerEntityId: '',
      },
      sourceStates,
      nowMs,
    ),
    supportedFeatures = Number(attributes.supported_features) || 0,
    supports = (feature: any) => !!(supportedFeatures & (SPEAKER_FEATURES as any)[feature]),
    isAvailable = tvState.available && entity.modelAvailable !== false
  return {
    ...tvState,
    available: isAvailable,
    attributes: attributes,
    contentKey: mediaContentKey(attributes),
    supports: supports,
    album: String(attributes.media_album_name || ''),
    ring: isAvailable && tvState.playing ? 'playing' : isAvailable && tvState.state === 'paused' ? 'paused' : 'off',
    status: entity.modelAvailable === false ? '模型已失联' : tvState.status,
  }
}
/** 长条 / 立式音响的状态灯。圆形音响仍用灯环，不走这里。 */
export function speakerIndicator(entity: { visible?: boolean }, sourceStates: Parameters<typeof speakerState>[1] = {}) {
  const { ring } = speakerState(entity, sourceStates)
  const visible = entity.visible !== false && ring !== 'off'
  return {
    visible,
    status: visible ? 'normal' : 'off',
    steady: true,
    color: DEVICE_STATUS_NORMAL_COLOR,
    brightness: ring === 'paused' ? 0.25 : 1,
  }
}
function speakerCommand(commandEntity: any, commandStates: any, service: any, serviceData: Record<string, any> = {}) {
  const state = speakerState(commandEntity, commandStates)
  return {
    enabled: state.available && state.supports(service) && (state.on || ['turn_on', 'browse_media'].includes(service)),
    command: {
      deviceKind: 'speaker',
      domain: 'media_player',
      entityId: commandEntity.entityId,
      service: service,
      data: serviceData,
    },
  }
}
