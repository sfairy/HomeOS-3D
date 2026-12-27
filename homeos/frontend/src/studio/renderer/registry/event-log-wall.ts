import {
  EventLogWallBuffer,
  buildEventLogFingerprint,
  createEventLogEntry,
  eventLogWallDedupKeys,
  eventLogWallDeviceId,
  eventLogWallEntityName,
  isEventLogWallAutoEntity,
  resolveEntityStateChangeMessage,
  resolveStateSnapshot,
} from '../controls/event-log-runtime'
import { navigateInShell } from '@/studio/platform/shell-navigation'
import { clampNumberWithFallback, normalizeCssColor } from './contracts'
import { componentContentUnitsPx } from './contracts'

import { domElement } from '@/studio/shared/util/dom'
type ComponentControllerHooks = {
  pushEvent?: (...eventArgs: any[]) => any
}

export function renderEventLogWall(eventLogWallComponent: any, eventLogWallRenderEnvironment: any) {
  const eventLogWallProperties = eventLogWallComponent.properties || {},
    { height: eventLogWallUnitHeight } = componentContentUnitsPx(eventLogWallComponent, eventLogWallRenderEnvironment),
    eventLogWallEditable = !!eventLogWallRenderEnvironment.editable,
    eventLogWallMaxEntries = clampNumberWithFallback(eventLogWallProperties.maxEntries, 1, 200, 20),
    eventLogWallBuffer = new EventLogWallBuffer(eventLogWallMaxEntries),
    eventLogWallFontSizePx =
      clampNumberWithFallback(eventLogWallProperties.fontSize, 8, 200, 21) * eventLogWallUnitHeight,
    eventLogWallRootElement: HTMLDivElement & ComponentControllerHooks = document.createElement('div')
  eventLogWallRootElement.className = 'hb-event-log-wall'
  eventLogWallRootElement.style.setProperty('--hb-event-log-wall-font-size', eventLogWallFontSizePx + 'px')
  eventLogWallRootElement.style.setProperty(
    '--hb-event-log-wall-title-font-size',
    (eventLogWallFontSizePx * clampNumberWithFallback(eventLogWallProperties.titleSize, 40, 300, 72)) / 100 + 'px',
  )
  eventLogWallRootElement.style.setProperty(
    '--hb-event-log-wall-title-color',
    normalizeCssColor(eventLogWallProperties.titleColor, '#b8c2c8'),
  )
  eventLogWallRootElement.style.setProperty(
    '--hb-event-log-wall-title-align',
    ['left', 'center', 'right'].includes(String(eventLogWallProperties.titleAlign))
      ? { left: 'flex-start', center: 'center', right: 'flex-end' }[String(eventLogWallProperties.titleAlign)]!
      : 'flex-start'!,
  )
  eventLogWallRootElement.style.setProperty(
    '--hb-event-log-wall-bg-opacity',
    String(clampNumberWithFallback(eventLogWallProperties.panelBgOpacity, 0, 1, 0.3)),
  )
  eventLogWallRootElement.style.setProperty(
    '--hb-event-log-wall-blur',
    clampNumberWithFallback(eventLogWallProperties.panelBlur, 0, 40, 8) + 'px',
  )
  eventLogWallRootElement.style.setProperty(
    '--hb-event-log-wall-radius',
    clampNumberWithFallback(eventLogWallProperties.cornerRadius, 0, 50, 12) + 'px',
  )
  for (const [eventLogWallColorKey, eventLogWallColorFallback] of [
    ['on', '#ffa73a'],
    ['off', '#93c5fd'],
    ['attr', '#8ec5e4'],
    ['climate', '#67e8f9'],
    ['alert', '#f87171'],
    ['warning', '#ffb020'],
    ['success', '#5fd69a'],
    ['muted', '#9ca3af'],
  ] as const)
    eventLogWallRootElement.style.setProperty(
      '--hb-event-log-wall-' + eventLogWallColorKey + '-color',
      normalizeCssColor(
        eventLogWallProperties[
          'state' + eventLogWallColorKey[0].toUpperCase() + eventLogWallColorKey.slice(1) + 'Color'
        ],
        eventLogWallColorFallback,
      ),
    )

  const eventLogWallPanelElement = domElement(document, 'div', 'hb-event-log-wall__panel')

  const isEventLogWallTitleVisible = eventLogWallProperties.titleVisible === true
  if (isEventLogWallTitleVisible) {
    const eventLogWallTitleElement = domElement(document, 'div', 'hb-event-log-wall__title')
    const eventLogWallTitleTextElement = document.createElement('strong')
    eventLogWallTitleTextElement.textContent = String(
      eventLogWallProperties.title || eventLogWallProperties.instanceName || '即时消息墙',
    )
    eventLogWallTitleElement.append(eventLogWallTitleTextElement)
    eventLogWallPanelElement.append(eventLogWallTitleElement)
  }

  const eventLogWallScrollElement = domElement(document, 'div', 'hb-event-log-wall__scroll')
  const eventLogWallListElement = domElement(document, 'div', 'hb-event-log-wall__list')
  eventLogWallScrollElement.append(eventLogWallListElement)
  eventLogWallPanelElement.append(eventLogWallScrollElement)
  eventLogWallRootElement.append(eventLogWallPanelElement)

  if (eventLogWallProperties.showFooter === true) {
    const eventLogWallFooterElement = document.createElement('button')
    eventLogWallFooterElement.type = 'button'
    eventLogWallFooterElement.className = 'hb-event-log-wall__footer is-clickable'
    eventLogWallFooterElement.textContent = String(eventLogWallProperties.footerText || '查看全部事件历史')
    eventLogWallFooterElement.addEventListener('click', (event) => {
      event.stopPropagation()
      navigateInShell('/events')
    })
    eventLogWallPanelElement.append(eventLogWallFooterElement)
  }

  let eventLogWallHideTimer: ReturnType<typeof setTimeout> | null = null
  const clearEventLogWallHideTimer = () => {
    if (eventLogWallHideTimer != null) {
      clearTimeout(eventLogWallHideTimer)
      eventLogWallHideTimer = null
    }
  }
  const showEventLogWall = () => {
    eventLogWallRootElement.classList.add('is-visible')
    clearEventLogWallHideTimer()
    const eventLogWallDurationValue = Number(eventLogWallProperties.displayDuration)
    const eventLogWallDurationSeconds =
      Number.isFinite(eventLogWallDurationValue) && eventLogWallDurationValue > 0 ? eventLogWallDurationValue : 4
    eventLogWallHideTimer = setTimeout(() => {
      eventLogWallRootElement.classList.remove('is-visible')
      eventLogWallHideTimer = null
    }, eventLogWallDurationSeconds * 1000)
  }

  const createEventLogWallEntryElement = (eventLogWallEntry: any) => {
    const eventLogWallEntryElement = document.createElement('button')
    eventLogWallEntryElement.type = 'button'
    eventLogWallEntryElement.className = 'hb-event-log-wall__entry is-entering'
    const eventLogWallStateElement = document.createElement('span')
    eventLogWallStateElement.className =
      'hb-event-log-wall__state hb-event-log-wall__state--' + eventLogWallEntry.colorToken
    eventLogWallStateElement.textContent = '[' + eventLogWallEntry.state + ']'
    const eventLogWallTimeElement = domElement(document, 'span', 'hb-event-log-wall__time', eventLogWallEntry.timestamp)
    const eventLogWallNameElement = domElement(document, 'span', 'hb-event-log-wall__name', eventLogWallEntry.name)
    eventLogWallEntryElement.append(eventLogWallStateElement, eventLogWallTimeElement, eventLogWallNameElement)
    if (
      eventLogWallProperties.entryClickMode !== 'none' &&
      typeof eventLogWallRenderEnvironment.openEntityDetails === 'function'
    ) {
      eventLogWallEntryElement.classList.add('is-clickable')
      eventLogWallEntryElement.addEventListener('click', () =>
        eventLogWallRenderEnvironment.openEntityDetails(eventLogWallEntry.entityId),
      )
    }
    return eventLogWallEntryElement
  }

  let pendingEnteringEntries: HTMLElement[] = [],
    revealFrame: number | null = null
  const scheduleRevealEventLogWallEntry = (entryElement: HTMLElement) => {
    pendingEnteringEntries.push(entryElement)
    if (revealFrame !== null) return
    revealFrame = requestAnimationFrame(() => {
      revealFrame = null
      // 只清理本帧新插入的条目，不再全列表 querySelectorAll 扫描。
      for (const enteringEntry of pendingEnteringEntries) enteringEntry.classList.remove('is-entering')
      pendingEnteringEntries = []
    })
  }
  const cancelEventLogWallReveal = () => {
    if (revealFrame !== null) {
      cancelAnimationFrame(revealFrame)
      revealFrame = null
    }
    pendingEnteringEntries = []
  }

  eventLogWallRootElement.pushEvent = (
    eventLogWallPushedEntityId,
    eventLogWallPreviousStateEntry,
    eventLogWallNextStateEntry,
    eventLogWallPushOptions,
  ) => {
    if (eventLogWallProperties.enabled === false) return
    const eventLogWallResolvedEntityId = String(eventLogWallPushedEntityId || '')
    if (!eventLogWallResolvedEntityId) return
    const eventLogWallEntityMetadata =
        eventLogWallRenderEnvironment.entityMetadata?.get?.(eventLogWallResolvedEntityId),
      eventLogWallIsManual =
        eventLogWallPushOptions?.manual === true || String(eventLogWallProperties.watchScope || 'auto') === 'manual'
    // 自动模式只展示控制类设备（且排除基础设施噪声）；手动模式允许用户指定任意实体（含传感器）。
    if (!eventLogWallIsManual && !isEventLogWallAutoEntity(eventLogWallResolvedEntityId, eventLogWallEntityMetadata))
      return
    const eventLogWallPreviousSnapshot = resolveStateSnapshot(eventLogWallPreviousStateEntry),
      eventLogWallNextSnapshot = resolveStateSnapshot(eventLogWallNextStateEntry),
      eventLogWallResolvedChange = resolveEntityStateChangeMessage(
        eventLogWallResolvedEntityId,
        eventLogWallPreviousSnapshot,
        eventLogWallNextSnapshot,
        eventLogWallEntityMetadata,
        { manual: eventLogWallIsManual },
      )
    if (!eventLogWallResolvedChange) return
    const eventLogWallFingerprint = buildEventLogFingerprint(
        eventLogWallResolvedEntityId,
        eventLogWallPreviousSnapshot,
        eventLogWallNextSnapshot,
        eventLogWallResolvedChange,
      ),
      eventLogWallDisplayName = eventLogWallEntityName(
        eventLogWallResolvedEntityId,
        eventLogWallNextSnapshot,
        eventLogWallEntityMetadata,
      ),
      eventLogWallEntry = createEventLogEntry(
        eventLogWallResolvedEntityId,
        eventLogWallResolvedChange,
        eventLogWallDisplayName,
      )
    if (
      !eventLogWallBuffer.push(
        eventLogWallEntry,
        eventLogWallDedupKeys({
          entityId: eventLogWallResolvedEntityId,
          label: eventLogWallResolvedChange.label,
          fingerprint: eventLogWallFingerprint,
          deviceId: eventLogWallDeviceId(eventLogWallEntityMetadata),
        }),
      )
    )
      return
    const eventLogWallEntryElement = createEventLogWallEntryElement(eventLogWallEntry)
    eventLogWallListElement.prepend(eventLogWallEntryElement)
    while (eventLogWallListElement.children.length > eventLogWallMaxEntries)
      eventLogWallListElement.lastElementChild?.remove()
    eventLogWallScrollElement.scrollTop = 0
    scheduleRevealEventLogWallEntry(eventLogWallEntryElement)
    showEventLogWall()
  }

  if (eventLogWallEditable) eventLogWallRootElement.classList.add('is-visible', 'is-editing')
  eventLogWallRenderEnvironment.cleanup?.(clearEventLogWallHideTimer)
  eventLogWallRenderEnvironment.cleanup?.(cancelEventLogWallReveal)
  return eventLogWallRootElement
}
