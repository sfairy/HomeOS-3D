import { isMediaDeviceKind, mediaDeviceProfile } from '@/studio/bridge/presets'
import { genericDeviceProfile, isGenericDeviceKind } from '../../devices/device/device'
import { coverState as coverStateImpl } from '../../devices/cover/cover'
import { climateState as climateStateImpl } from '../../devices/climate/climate'
import { postHostMessage } from './stage-shared'
import { createPopupExtras } from '../../panels/popup-extras'
import { documentIdOf } from './entry-id'
import { type StageHandlersHost } from './host'
import { setValueTone, type ValueTone } from '../../devices/device/semantic-resolver'

export function createUpdateDevicePanel(host: StageHandlersHost) {
  let panelExtras: ReturnType<typeof createPopupExtras> | null = null,
    panelExtrasBody: HTMLElement | null = null
  /** 弹窗目录上下文：设备目录名 + HA 来源 + 精度，随面板 update 传入给附加功能、窗帘、温控与通用设备面板。 */
  const catalogContext = () => ({
    haSource: host.haSource,
    popupCatalogSource: host.popupCatalogSource,
    popupDeviceNames: host.popupDeviceNames || {},
    linkedDeviceNames: host.linkedDeviceNames || {},
    numberFormats: host.numberFormats,
  })
  function resetMediaExtrasBusy() {
    host.speakerPanel?.setExtrasBusy?.(false)
    host.televisionPanel?.setExtrasBusy?.(false)
  }
  function syncPanelExtras(panelItem: any, bodyElement: HTMLElement | null) {
    if (panelExtrasBody !== bodyElement || !panelItem?.extraControls?.length) {
      panelExtras?.dispose?.()
      panelExtras = null
      panelExtrasBody = null
      resetMediaExtrasBusy()
    }
    if (!bodyElement || !panelItem?.extraControls?.length) return
    panelExtrasBody = bodyElement
    panelExtras ||= createPopupExtras({
      host: bodyElement,
      onPendingChange(snapshot: Record<string, any>) {
        const busy = Object.keys(snapshot || {}).some(
            (entityId) => snapshot[entityId]?.pending || snapshot[entityId]?.rangePending,
          ),
          activeItem = host.getFocusedEntry()
        if (activeItem?.deviceKind === 'speaker') host.speakerPanel?.setExtrasBusy?.(busy)
        else if (isMediaDeviceKind(activeItem?.deviceKind)) host.televisionPanel?.setExtrasBusy?.(busy)
      },
      onLayout(layoutItem: any, layout: unknown) {
        host.isEditing &&
          host.getFocusedEntry()?.id === layoutItem.id &&
          host.activeModule === layoutItem.deviceKind &&
          postHostMessage({
            type: 'edit',
            action: 'device-layout',
            id: documentIdOf(layoutItem),
            extraControls: layout,
          })
      },
      onRemove(layoutItem: any, entityId: string) {
        host.isEditing &&
          host.getFocusedEntry()?.id === layoutItem.id &&
          host.activeModule === layoutItem.deviceKind &&
          postHostMessage({
            type: 'edit',
            action: 'extra-control-remove',
            id: documentIdOf(layoutItem),
            entityId,
          })
      },
      onControl: (command: any, controlItem: any) =>
        new Promise((resolve, reject) => {
          const focusedItem = host.getFocusedEntry()
          if (
            !host.isControlReady ||
            host.isEditing ||
            host.isControlBusy ||
            focusedItem?.id !== controlItem.id ||
            !focusedItem.modelAvailable ||
            !host.lightPanelSection.classList.contains('is-open') ||
            !focusedItem.extraControls?.some((entry: any) => entry.entityId === command.entityId)
          ) {
            reject(new Error('当前附加功能不可控制。'))
            return
          }
          Promise.resolve(host.controlMediaDevice(command, focusedItem)).then(resolve, reject)
        }),
    })
    panelExtras.update({
      item: panelItem,
      states: host.deviceStates,
      haSource: host.haSource,
      catalogContext: catalogContext(),
      numberFormats: host.numberFormats,
      editing: host.isEditing || !host.isControlReady,
    })
  }
  return function updateDevicePanel() {
    host.lightPanelSection.classList.toggle('is-airer-panel', !!host.getFocusedEntry()?.airer)
    const panelItem = host.getFocusedEntry(),
      isLightCombinationPanel = !!panelItem?.isLightCombination
    host.lightPanelSection.classList.toggle('is-light-combination', isLightCombinationPanel)
    if (!isLightCombinationPanel) host.combinationPanel?.clear?.()
    if (!(panelItem?.deviceKind === 'lock')) host.lockPanel.hide()
    else {
      syncPanelExtras(null, null)
      host.lockPanel.root.hidden = false
      for (const panelRootElement of [
        host.lightPanelHeader,
        host.lightControlsElement,
        host.controlErrorElement,
        host.climatePanel.root,
        host.coverPanel.root,
        host.coverGroupPanel.root,
        host.nasPanel.root,
        host.televisionPanel.root,
        host.speakerPanel.root,
        host.devicePanel.root,
      ])
        panelRootElement.hidden = true
      host.lightPanelSection.classList.remove(
        'is-cover-panel',
        'is-climate-panel',
        'is-nas-panel',
        'is-television-panel',
        'has-light-controls',
      )
      host.lightPanelSection.setAttribute('aria-label', '门')
      host.lockPanel.update({
        item: panelItem,
        states: host.deviceStates,
        editing: host.isEditing || !host.isControlReady || !panelItem.modelAvailable,
        numberFormats: host.numberFormats,
        catalogContext: catalogContext(),
      })
      return
    }
    const isCurtainGroupKind = panelItem?.isCurtainGroup === true
    if (
      (typeof host.coverGroupPanel < 'u' && (host.coverGroupPanel.root.hidden = !isCurtainGroupKind),
      host.lightPanelSection.classList.toggle('is-cover-group-panel', isCurtainGroupKind),
      host.lightPanelSection.classList.toggle(
        'is-cover-group-vertical',
        isCurtainGroupKind && panelItem.panelLayout === 'vertical',
      ),
      !isCurtainGroupKind && typeof host.coverGroupPanel < 'u' && host.coverGroupPanel.deactivate(),
      ['vacuum', 'presence', 'camera'].includes(panelItem?.deviceKind))
    ) {
      host.lightPanelSection.classList.remove('is-open')
      host.lightPanelSection.setAttribute('inert', '')
      return
    }
    const isGenericDevice = isGenericDeviceKind(panelItem?.deviceKind)
    typeof host.devicePanel < 'u' && (host.devicePanel.root.hidden = !isGenericDevice)
    const isSpeakerDevice = panelItem?.deviceKind === 'speaker'
    !isSpeakerDevice || !host.lightPanelSection.classList.contains('is-open')
      ? host.speakerPanel.hide()
      : (host.speakerPanel.root.hidden = false)
    const isNasDevice = panelItem?.deviceKind === 'nas',
      isTelevisionDevice = isMediaDeviceKind(panelItem?.deviceKind),
      mediaLabel = mediaDeviceProfile(panelItem?.deviceKind)?.label || '电视'
    isSpeakerDevice || isTelevisionDevice
      ? host.lightPanelSection.classList.contains('is-open')
        ? syncPanelExtras(panelItem, isSpeakerDevice ? host.speakerPanel.body : host.televisionPanel.body)
        : syncPanelExtras(null, null)
      : syncPanelExtras(null, null)
    if (
      (!isTelevisionDevice || !host.lightPanelSection.classList.contains('is-open')
        ? host.televisionPanel.hide()
        : (host.televisionPanel.root.hidden = false),
      (host.nasPanel.root.hidden = !isNasDevice),
      host.lightPanelSection.classList.toggle('is-nas-panel', isNasDevice),
      host.lightPanelSection.classList.toggle('is-television-panel', isTelevisionDevice || isSpeakerDevice),
      isNasDevice || isTelevisionDevice || isSpeakerDevice || isGenericDevice)
    ) {
      host.lightPanelSection.classList.remove('is-cover-panel', 'is-climate-panel', 'has-light-controls', 'has-error')
      host.lightPanelSection.classList.toggle('is-climate-panel', isGenericDevice)
      host.lightPanelSection.setAttribute(
        'aria-label',
        isGenericDevice
          ? (panelItem.deviceLabel || genericDeviceProfile(panelItem.deviceKind)?.label || '设备') + '控制'
          : isSpeakerDevice
            ? '智能音响控制'
            : isTelevisionDevice
              ? mediaLabel + '状态'
              : 'NAS 状态',
      )
      panelItem.clickAction === 'focus' &&
        !host.isEditing &&
        (host.lightPanelSection.classList.remove('is-open'), host.lightPanelSection.setAttribute('inert', ''))
      host.climatePanel.root.hidden =
        host.coverPanel.root.hidden =
        host.lightPanelHeader.hidden =
        host.lightControlsElement.hidden =
        host.controlErrorElement.hidden =
          true
      isSpeakerDevice
        ? (host.isEditing || panelItem.clickAction !== 'focus') &&
          host.lightPanelSection.classList.contains('is-open') &&
          host.speakerPanel.update({
            item: panelItem,
            states: host.deviceStates,
            editing: host.isEditing || !host.isControlReady || !panelItem.modelAvailable,
            numberFormats: host.numberFormats,
            catalogContext: catalogContext(),
          })
        : isTelevisionDevice
          ? (host.isEditing || panelItem.clickAction !== 'focus') &&
            host.lightPanelSection.classList.contains('is-open') &&
            host.televisionPanel.update({
              item: panelItem,
              states: host.deviceStates,
              editing: host.isEditing || !host.isControlReady,
              numberFormats: host.numberFormats,
              catalogContext: catalogContext(),
            })
          : isGenericDevice && typeof host.devicePanel < 'u'
            ? host.devicePanel.update({
                item: panelItem,
                states: host.deviceStates,
                // 详情面板与 3D 指示灯共用同一份迟滞记忆，数值规则落在恢复区间时不会一边亮一边未知。
                statusResult: host.readDeviceStatus?.(panelItem, host.deviceStates),
                editing: host.isEditing || !host.isControlReady || !panelItem.modelAvailable,
                numberFormats: host.numberFormats,
                catalogContext: catalogContext(),
              })
            : host.nasPanel.update({
                item: panelItem,
                states: host.deviceStates,
                numberFormats: host.numberFormats,
                haSource: host.haSource,
                editing: host.isEditing,
                catalogContext: catalogContext(),
              })
      return
    }
    const isCoverDevice = panelItem?.deviceKind === 'cover',
      isClimateDevice = !!panelItem?.modelId && !isCoverDevice
    if (
      ((host.climatePanel.root.hidden = !isClimateDevice),
      (host.coverPanel.root.hidden = !isCoverDevice || isCurtainGroupKind),
      typeof host.coverGroupPanel < 'u' && (host.coverGroupPanel.root.hidden = !isCurtainGroupKind),
      (host.lightPanelHeader.hidden =
        host.lightControlsElement.hidden =
        host.controlErrorElement.hidden =
          isClimateDevice || isCoverDevice),
      host.lightPanelSection.classList.toggle('is-cover-panel', isCoverDevice),
      host.lightPanelSection.classList.toggle('is-climate-panel', isClimateDevice),
      host.lightPanelSection.setAttribute(
        'aria-label',
        isCoverDevice
          ? panelItem.airer
            ? '晾衣架控制'
            : '窗帘控制'
          : isClimateDevice
            ? panelItem.waterHeater
              ? '热水器控制'
              : panelItem.pedestalFan
                ? panelItem.ceilingFan
                  ? '吊扇控制'
                  : '电风扇控制'
                : panelItem.airPurifier
                  ? '空气净化器控制'
                  : '空调控制'
            : '灯光控制',
      ),
      !panelItem)
    )
      return host.exitFocusMode()
    if (isCoverDevice) {
      if ((host.lightPanelSection.classList.remove('has-light-controls', 'has-error'), isCurtainGroupKind)) {
        const coverStatesById = Object.fromEntries(
            panelItem.memberItems.map((coverMemberEntry: any) => [
              coverMemberEntry.id,
              coverStateImpl(
                coverMemberEntry.entityId,
                (host.deviceStates as any)[coverMemberEntry.entityId],
                coverMemberEntry,
              ),
            ]),
          ),
          coverPresentationsById = Object.fromEntries(
            panelItem.memberItems.map((presentationMemberEntry: any) => [
              presentationMemberEntry.id,
              host.readCoverFeedback(presentationMemberEntry, coverStatesById[presentationMemberEntry.id]),
            ]),
          )
        typeof host.coverGroupPanel < 'u' &&
          host.coverGroupPanel.update({
            item: panelItem,
            states: coverStatesById,
            presentations: coverPresentationsById,
            editing: host.isEditing || !host.isControlReady,
            errors: Object.fromEntries(
              panelItem.memberItems.map((errorMemberEntry: any) => [
                errorMemberEntry.id,
                errorMemberEntry.modelAvailable
                  ? coverPresentationsById[errorMemberEntry.id]?.error || ''
                  : '窗帘模型已移除，请重新配置。',
              ]),
            ),
          })
      } else if (panelItem.doorOpener && String(panelItem.entityId || '').startsWith('switch.')) {
        host.coverPanel.update({
          item: panelItem,
          state: (host.deviceStates as any)[panelItem.entityId] ?? null,
          states: host.deviceStates,
          presentation: null,
          editing: host.isEditing || !host.isControlReady,
          error: panelItem.modelAvailable ? '' : '关联门模型已移除，请重新配置。',
          windowNotice: '',
          numberFormats: host.numberFormats,
          catalogContext: catalogContext(),
        })
      } else {
        const coverState = coverStateImpl(panelItem.entityId, (host.deviceStates as any)[panelItem.entityId], panelItem)
        panelItem.modelAvailable || (coverState.available = false)
        const coverPresentation = host.readCoverFeedback(panelItem, coverState)
        host.coverPanel.update({
          item: panelItem,
          state: coverState,
          states: host.deviceStates,
          presentation: coverPresentation,
          editing: host.isEditing || !host.isControlReady,
          error: panelItem.modelAvailable
            ? coverPresentation.error || ''
            : panelItem.doorOpener
              ? '关联门模型已移除，请重新配置。'
              : panelItem.windowOpener
                ? '关联窗扇已移除，请重新配置。'
                : '窗帘模型已移除，请重新配置。',
          // 开窗器的提示单独一行：模型还在但窗扇/行程信息不全时也要说清楚。
          windowNotice: panelItem.windowOpener ? (panelItem.modelAvailable ? '' : '关联窗扇已移除，请重新配置。') : '',
          numberFormats: host.numberFormats,
          catalogContext: catalogContext(),
        })
      }
      return
    }
    if (isClimateDevice) {
      host.lightPanelSection.classList.remove('has-light-controls', 'has-error')
      const climateState = climateStateImpl(panelItem.entityId, (host.deviceStates as any)[panelItem.entityId])
      panelItem.modelAvailable || (climateState.available = false)
      host.climatePanel.update({
        item: panelItem,
        state: climateState,
        states: host.deviceStates,
        editing: host.isEditing || !host.isControlReady || !panelItem.modelAvailable,
        error: panelItem.modelAvailable ? '' : '设备模型已移除，请重新配置。',
        numberFormats: host.numberFormats,
        catalogContext: catalogContext(),
      })
      return
    }
    if (isLightCombinationPanel) {
      host.lightPanelHeader.hidden = host.lightControlsElement.hidden = host.controlErrorElement.hidden = true
      host.lightPanelSection.classList.remove('has-error', 'is-command-pending')
      host.lightPanelSection.classList.add('has-light-controls')
      host.lightPanelSection.setAttribute('aria-label', panelItem.label || '灯光组合')
      host.lightPanelSection.setAttribute('aria-busy', 'false')
      host.combinationPanel.update(panelItem)
      return
    }
    const panelLightState = host.resolveLightState(panelItem)
    host.lightTitleElement.textContent = panelItem.label || panelLightState.name
    host.deviceStatusElement.textContent = panelItem.entityId
      ? panelLightState.available
        ? panelLightState.on
          ? '已开启'
          : '已关闭'
        : '设备不可用'
      : '尚未绑定设备'
    const lightStatusTone: ValueTone = !panelItem.entityId
      ? 'muted'
      : !panelLightState.available
        ? 'muted'
        : panelLightState.on
          ? 'active'
          : 'muted'
    setValueTone(host.deviceStatusElement, lightStatusTone, 'state')
    host.lightTitleElement.title = host.lightTitleElement.textContent
    host.controlErrorElement.title = host.controlErrorElement.textContent
    host.deviceStatusElement.classList.toggle('is-on', panelLightState.available && panelLightState.on)
    const anyLightGroupBusy = [...host.lightGroupByKey.values()].some(
        (pendingLightCommand) => pendingLightCommand.entityId === panelItem.entityId,
      ),
      lampCommandPending = anyLightGroupBusy && panelLightState.available && !host.isEditing
    host.updateLampButton(panelLightState, { pending: lampCommandPending })
    host.lightPanelSection.classList.toggle('is-command-pending', lampCommandPending)
    host.lightPanelSection.setAttribute('aria-busy', String(anyLightGroupBusy))
    const colorSupported =
        panelLightState.brightnessSupported || panelLightState.temperatureSupported || panelLightState.colorSupported,
      colorModeName =
        panelLightState.colorMode === 'white'
          ? 'white'
          : panelLightState.colorMode === 'color_temp' && panelLightState.temperatureSupported
            ? 'temperature'
            : panelLightState.colorSupported
              ? 'color'
              : 'temperature',
      lightModeOptions = {
        color: panelLightState.colorSupported,
        temperature: panelLightState.temperatureSupported,
        white: panelLightState.colorModes?.includes('white'),
      }
    host.lightModeMenu.update({
      modes: lightModeOptions,
      value: colorModeName,
      disabled: host.isEditing || !panelLightState.available,
      entity: panelItem.entityId,
    })
    host.lightColorPicker.update({
      entityId: panelItem.entityId,
      hs: panelLightState.colorHs,
      visible: panelLightState.colorSupported && colorModeName === 'color',
      enabled: !host.isEditing && panelLightState.available,
    })
    host.lightPanelSection.classList.toggle('has-light-controls', colorSupported)
    host.lightPanelSection.classList.toggle(
      'has-color-controls',
      panelLightState.colorSupported && colorModeName === 'color',
    )
    host.lightPanelSection.classList.toggle('has-error', !!host.controlErrorElement.textContent)
    ;(host.isEditing || !panelLightState.available || !panelLightState.on) &&
      host.restoreFocusWithin(host.lightControlsElement, host.lightPanelSection)
    colorSupported
      ? host.lightControlsElement.removeAttribute('inert')
      : (host.restoreFocusWithin(host.lightControlsElement, host.lightPanelSection),
        host.lightControlsElement.setAttribute('inert', ''))
    host.lightControlsElement.removeAttribute('aria-hidden')
    host.powerButton.disabled = host.isEditing || !panelLightState.available || lampCommandPending
    // 亮度范围随能力/开关状态推导：关灯时允许停在 0 代表关闭态，开灯时最小为 1 避免 0 被误当成开启。
    host.brightnessSlider.input.min = panelLightState.brightnessSupported ? (panelLightState.on ? '1' : '0') : '0'
    host.brightnessSlider.input.max = '100'
    host.temperatureSlider.input.min = panelLightState.minimum
    host.temperatureSlider.input.max = panelLightState.maximum
    for (const [lightSliderControl, isSliderEnabled, sliderValue, sliderUnitSuffix] of [
      [host.brightnessSlider, panelLightState.brightnessSupported, panelLightState.brightness, '%'],
      [
        host.temperatureSlider,
        panelLightState.temperatureSupported && colorModeName === 'temperature',
        panelLightState.kelvin,
        ' K',
      ],
    ]) {
      lightSliderControl.root.hidden = !isSliderEnabled
      lightSliderControl.input.disabled = host.isEditing || !panelLightState.available
      const isOffBrightness = lightSliderControl === host.brightnessSlider && !panelLightState.on && isSliderEnabled
      if (isOffBrightness) lightSliderControl.input.value = '0'
      if (document.activeElement !== lightSliderControl.input) {
        lightSliderControl.input.value = isOffBrightness
          ? '0'
          : String(sliderValue ?? (lightSliderControl === host.brightnessSlider ? 100 : panelLightState.minimum))
        lightSliderControl.value.value = isOffBrightness
          ? '0%'
          : sliderValue === null
            ? '—'
            : '' + sliderValue + sliderUnitSuffix
        // 部分浏览器下 <output> 只读 value 展示不跟随 textContent，这里同步两者保证关闭态文案一致。
        lightSliderControl.value.textContent = lightSliderControl.value.value
      }
      setValueTone(
        lightSliderControl.value,
        sliderValue === null || !panelLightState.available ? 'muted' : panelLightState.on ? 'active' : 'neutral',
        'number',
      )
      lightSliderControl.syncProgress?.()
    }
    host.lightPresetsElement.hidden =
      panelLightState.colorSupported || (!panelLightState.brightnessSupported && !panelLightState.temperatureSupported)
    for (const lightPreset of host.lightPresetRecords) {
      const round = Math.round(
          panelLightState.minimum +
            ((panelLightState.maximum - panelLightState.minimum) * lightPreset.temperaturePercent) / 100,
        ),
        isPresetActive =
          panelLightState.on &&
          (!panelLightState.brightnessSupported ||
            Math.abs(panelLightState.brightness - lightPreset.brightness) <= 4) &&
          (!panelLightState.temperatureSupported ||
            Math.abs(panelLightState.kelvin - round) <=
              Math.max(50, (panelLightState.maximum - panelLightState.minimum) * 0.06))
      lightPreset.button.disabled = host.isEditing || !panelLightState.available || host.lightPresetsElement.hidden
      lightPreset.button.classList.toggle('is-active', isPresetActive)
      lightPreset.button.setAttribute('aria-pressed', String(isPresetActive))
      lightPreset.detail.textContent = panelLightState.brightnessSupported ? lightPreset.brightness + '%' : '开启'
      setValueTone(
        lightPreset.detail,
        !panelLightState.available ? 'muted' : isPresetActive ? 'active' : 'muted',
        panelLightState.brightnessSupported ? 'number' : 'state',
      )
    }
  }
}
