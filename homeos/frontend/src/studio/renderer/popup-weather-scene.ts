/** 情景弹窗 + 天气预报/万年历切片（从 popups.ts 拆出，行为不变）。 */

import type { PanelRenderer } from './renderer-types'
import { weatherCalendarDialogSizing } from './renderer-primitives'
import { createSceneActionRequests } from './scene-mode'
import { gestureTarget, hasGestureTargets } from '../shared/independent-actions'
import { WEATHER_CALENDAR_LANDSCAPE } from '../shared/runtime-dialog-layout'
import { createTimeCalendar } from './controls/time-calendar'
import { createScenePopupView } from './scene-popup'
import { SCENE_POPUP_LAYOUT, scenePopupEnabled, scenePopupItems, scenePopupTitle } from './scene-popup-model'
import { createWeatherForecast, requestWeatherForecast } from './weather-forecast'
import { bindRuntimeDialogEscape, showRuntimeDialog } from './runtime-dialog-focus'

function scenePopupStateHandlerMap(
  scenePopupComponent: unknown,
  scenePopupView: { syncState: (entityId: string, nextState: unknown) => void },
) {
  const stateHandlers = new Map<string, ((nextState: any) => void)[]>()
  for (const popupItem of scenePopupItems(scenePopupComponent)) {
    const popupEntityId = popupItem.bindings?.entity?.entityId
    popupEntityId &&
      !stateHandlers.has(popupEntityId) &&
      stateHandlers.set(popupEntityId, [(nextState: any) => scenePopupView.syncState(popupEntityId, nextState)])
  }
  return stateHandlers
}

export function showScenePopup(
  this: PanelRenderer,
  scenePopupComponent: any,
  { preview: isScenePreview = this.options.editable === true } = {},
): HTMLDialogElement | null {
  if (!scenePopupEnabled(scenePopupComponent)) return null
  this.closeRuntimeDialog()
  this.sceneActionRequests ||= createSceneActionRequests()
  const scenePopupDialog = document.createElement('dialog')
  scenePopupDialog.className = 'hb-scene-popup-dialog'
  scenePopupDialog.dataset.componentId = String(scenePopupComponent.id || '')
  scenePopupDialog.setAttribute('aria-label', scenePopupTitle(scenePopupComponent))
  const sceneStyle = this.runtimeDialogTheme()
  const scenePopupView = createScenePopupView({
      component: scenePopupComponent,
      sceneStyle,
      editable: isScenePreview,
      onClose: () => scenePopupDialog.close(),
      context: {
        states: this.states,
        callEntityService: (...serviceCallArgs: [any, any, any, any?]) => this.callEntityService(...serviceCallArgs),
        sceneActionRequests: this.sceneActionRequests,
        sceneActionScope: this.document?.projectId,
        ...(hasGestureTargets(scenePopupComponent)
          ? {
              gestureContext: {
                bindSceneGestures: (sceneGestureHost: any, sceneGestureHandler: any) =>
                  this.bindRuntimeActions(sceneGestureHost, scenePopupComponent, sceneGestureHandler),
                hasTapOverride: !!gestureTarget(scenePopupComponent, 'tap'),
              },
            }
          : {}),
        onError: (sceneError: any) => this.options.onError?.(sceneError),
      },
    }),
    scenePopupOverlay = document.createElement('div')
  scenePopupOverlay.className = 'hb-renderer-runtime-dialog-layer hb-runtime-no-select'
  scenePopupOverlay.tabIndex = -1
  scenePopupOverlay.dataset.runtimeDialogTheme = sceneStyle
  scenePopupDialog.append(scenePopupView.card)
  scenePopupOverlay.append(scenePopupDialog)
  this.container.append(scenePopupOverlay)
  this.detailsDialog = scenePopupDialog
  // 每条情景的实体都要登记状态回调，否则弹窗里的「已开启 / 已关闭 / 不可用」永远停在打开时的快照。
  const scenePopupStateHandlers = scenePopupStateHandlerMap(scenePopupComponent, scenePopupView)
  this.detailsStateSync = {
    dialog: scenePopupDialog,
    handlers: scenePopupStateHandlers,
    reconcileSnapshot: () => {
      for (const snapshotEntityId of scenePopupStateHandlers.keys())
        scenePopupView.syncState(snapshotEntityId, this.states.get(snapshotEntityId) || { state: 'unavailable' })
    },
  }
  this.registerRuntimeDialogScale(
    scenePopupOverlay,
    scenePopupDialog,
    SCENE_POPUP_LAYOUT.width,
    SCENE_POPUP_LAYOUT.height,
  )
  this.bindRuntimeDialogOutsideDismiss(scenePopupOverlay, scenePopupDialog, scenePopupView.card)
  bindRuntimeDialogEscape(
    scenePopupDialog,
    () => scenePopupDialog.close(),
    () => this.detailsDialog === scenePopupDialog,
  )
  scenePopupDialog.addEventListener(
    'close',
    () => {
      scenePopupView.dispose(),
        this.clearRuntimeDialogScale(scenePopupDialog),
        this.detailsDialog === scenePopupDialog && (this.detailsDialog = null),
        this.detailsStateSync?.dialog === scenePopupDialog && (this.detailsStateSync = null),
        scenePopupOverlay.remove()
    },
    { once: true },
  )
  showRuntimeDialog(scenePopupDialog)
  return scenePopupDialog
}

/** 天气预报 / 万年历弹窗接缝：共用同一套 760×540（及竖屏/矮横屏）缩放与弹窗生命周期。 */
export function showWeatherForecast(
  this: PanelRenderer,
  weatherDetailsComponent: any,
  // `preview` 只为调用方签名兼容保留：上游天气弹窗没有预览分支，一律挂在渲染器容器里。
  _options: { preview?: boolean } = {},
) {
  this.closeRuntimeDialog()
  const weatherEntityId = weatherDetailsComponent?.bindings?.entity?.entityId
  if (!/^weather\.[a-z0-9_]+$/.test(weatherEntityId || '')) throw new Error('请先为天气控件选择天气实体。')
  const weatherSceneTheme = this.runtimeDialogTheme(),
    weatherForecast = createWeatherForecast({
      component: weatherDetailsComponent,
      state: this.states.get(weatherEntityId),
      sceneStyle: weatherSceneTheme,
      fetchForecast: requestWeatherForecast,
    })
  showWeatherSizedDialog(
    this,
    weatherForecast,
    weatherSceneTheme,
    new Map([[weatherEntityId, [weatherForecast.syncState]]]),
  )
  void weatherForecast.load()
}

export function showTimeCalendar(
  this: PanelRenderer,
  _timeCalendarComponent: any,
  calendarTrigger?: HTMLElement | null,
  calendarActivation: 'keyboard' | 'pointer' = 'keyboard',
) {
  this.closeRuntimeDialog()
  const calendarSceneTheme = this.runtimeDialogTheme(),
    timeCalendar = createTimeCalendar({
      sceneStyle: calendarSceneTheme,
    })
  showWeatherSizedDialog(
    this,
    timeCalendar,
    calendarSceneTheme,
    undefined,
    calendarTrigger || undefined,
    calendarActivation,
  )
}

function showWeatherSizedDialog(
  self: PanelRenderer,
  weatherSizedHandle: {
    dialog: HTMLDialogElement
    card: HTMLElement
    setDismiss?: (handler: ((activation?: 'keyboard' | 'pointer') => void) | null) => void
    dispose: () => void
  },
  sceneStyle: string,
  stateHandlers?: Map<string, any>,
  calendarTrigger?: HTMLElement,
  calendarActivation?: 'keyboard' | 'pointer',
) {
  const { dialog: weatherDialog } = weatherSizedHandle,
    weatherOverlay = document.createElement('div')
  weatherOverlay.className = 'hb-renderer-runtime-dialog-layer hb-runtime-no-select'
  weatherOverlay.dataset.runtimeDialogTheme = sceneStyle
  if (!calendarTrigger) weatherOverlay.tabIndex = -1
  weatherOverlay.append(weatherDialog)
  self.container.append(weatherOverlay)
  self.detailsDialog = weatherDialog
  if (stateHandlers) {
    self.detailsStateSync = {
      dialog: weatherDialog,
      handlers: stateHandlers,
    }
  }
  self.registerRuntimeDialogScale(
    weatherOverlay,
    weatherDialog,
    WEATHER_CALENDAR_LANDSCAPE.designWidth,
    WEATHER_CALENDAR_LANDSCAPE.designHeight,
    weatherCalendarDialogSizing,
  )
  let closedByDismiss = false
  const blurPointerTrigger = () => {
      calendarTrigger &&
        calendarActivation === 'pointer' &&
        document.activeElement === calendarTrigger &&
        calendarTrigger.blur()
    },
    dismissDialog = () => {
      if (self.detailsDialog !== weatherDialog || !weatherDialog.open) return
      closedByDismiss = true
      weatherDialog.close()
      blurPointerTrigger()
    }
  weatherSizedHandle.setDismiss?.(dismissDialog)
  self.bindRuntimeDialogOutsideDismiss(weatherOverlay, weatherDialog, weatherDialog, dismissDialog)
  bindRuntimeDialogEscape(weatherDialog, dismissDialog, () => self.detailsDialog === weatherDialog)
  weatherDialog.addEventListener(
    'close',
    () => {
      weatherSizedHandle.dispose()
      self.clearRuntimeDialogScale(weatherDialog)
      const wasCurrentDialog = self.detailsDialog === weatherDialog
      if (wasCurrentDialog) self.detailsDialog = null
      if (self.detailsStateSync?.dialog === weatherDialog) self.detailsStateSync = null
      weatherOverlay.remove()
      if (
        wasCurrentDialog &&
        closedByDismiss &&
        calendarActivation === 'keyboard' &&
        !self.destroyed &&
        calendarTrigger?.isConnected &&
        self.container.contains(calendarTrigger)
      ) {
        calendarTrigger.focus({ preventScroll: true })
      }
      if (!self.detailsDialog) blurPointerTrigger()
    },
    { once: true },
  )
  blurPointerTrigger()
  showRuntimeDialog(weatherDialog)
}
